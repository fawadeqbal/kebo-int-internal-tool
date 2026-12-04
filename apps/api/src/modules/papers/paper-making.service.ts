import { Injectable } from "@nestjs/common";
import { fromDbDateOrNull, type Prisma } from "@kebo/database";
import { fxOf, positionOf as orderPositionOf } from "../billing/api";
import {
  bankContractInput,
  can,
  documentDone,
  inSentence,
  planStatus,
  orderDetailsInput,
  PAPER_DOCUMENT,
  PAPER_LABEL,
  primaryShipment,
  PAPER_STEP,
  shipmentInput,
  shipmentUpdateInput,
  type PaperDraftInput,
  type PaperFixInput,
  type PaperKind,
  type PaperOptions,
  type SendRequestInput,
  HS_CODE,
  HS_CODE_HINT,
} from "@kebo/shared";
import { DomainError, ForbiddenError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { LimitsService } from "../../common/company/limits.service";
import type { SessionUser } from "../../common/auth/session-user";
import { deleteDraft, keepAsSent, makeAgain, makeFinal, paperReady, saveDraft, startDraft } from "../documents/api";
import { requireReason } from "../../common/audit/reason";
import { OrdersService } from "../orders/orders.service";
import { FlowService } from "../flow/flow.service";
import { FlowShipmentsService } from "../flow/shipments.service";
import {
  livePlanOfPaper,
} from "./papers-data";
import { asOptions, PapersService } from "./papers.service";

/** Making a paper and changing it: a draft, the final, made again, removed, a field fixed, and a request sent for one. */
@Injectable()
export class PaperMakingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly limits: LimitsService,
    private readonly orders: OrdersService,
    private readonly flow: FlowService,
    private readonly shipments: FlowShipmentsService,
    private readonly papers: PapersService,
  ) {}

  /** The order, locked for the change, if the person may see it. */
  private async lock(tx: Tx, user: SessionUser, id: string) {
    await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
    return this.papers.order(user, id, tx);
  }

  private log(
    tx: Tx,
    user: SessionUser,
    o: { id: string; refNo: string },
    action: "draft" | "final" | "again" | "hs" | "delete",
    kind: PaperKind,
    summary: string,
    values: Record<string, unknown>,
  ) {
    return this.audit.record(tx, {
      userId: user.id,
      action: `paper.${action}`,
      entityType: "order",
      entityId: o.id,
      summary: `${o.refNo}: ${summary}`,
      newValues: { kind, ...values, step: PAPER_STEP[kind] },
    });
  }

  /**
   * POST /orders/:id/requests/send — the payment request of a plan row is sent: exactly what it prints now is
   * kept (its number, the amount, the due date, the account so far, our bank details), and the row shows Sent.
   * Sent again (the amount or the date changed, or a new copy was asked for): the next revision (R2…), with
   * why; the first copy stays as it was. "balance": the rest due on an order that has no plan.
   */
  async sendRequest(user: SessionUser, orderId: string, input: SendRequestInput) {
    if (!can(user, "orders.update") && !can(user, "documents.manage")) throw new ForbiddenError("You cannot send payment requests.");
    const kind = "payment-request" as const;
    return this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, user, orderId);
      await this.papers.mayRead(user, kind, o);
      if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
      const items = livePlanOfPaper(o);
      const item = items.find((x) => x.id === input.ref) ?? null;
      if (!item && !(input.ref === "balance" && !o.receivables.length)) throw new NotFoundError("Payment request");
      const rows = this.papers.rowsOf(o, kind, input.ref);
      const before = this.papers.revisionOf(rows);
      const reason = before ? requireReason(input.reason, "requestAgain", "the request is sent again") : null;
      const c = await this.papers.ctx(user, o, kind, this.papers.optionsOf(kind, o, null, null), input.ref);
      if (item) {
        const settled = orderPositionOf(o, fxOf(c.settings, !c.features || c.features.includes("expenses"))).settledMinor;
        const row = planStatus(items, settled, c.today, 0).find((x) => x.id === item.id)!;
        if (row.openMinor <= 0) throw new DomainError(`${item.label} is already paid: there is nothing to ask for.`);
      }
      const { doc, checks } = this.papers.build(kind, { ...c, revision: before });
      const missing = checks.filter((x) => x.required && !x.ok);
      if (missing.length) throw new DomainError(`Still needed before it is sent: ${missing.map((x) => inSentence(x.label)).join(", ")}.`);
      const amount = doc.total?.amount ?? "0.00";
      const version = await keepAsSent(tx, {
        orderId: o.id,
        kind,
        ref: input.ref,
        number: doc.number,
        byId: user.id,
        snapshot: doc as unknown as Prisma.InputJsonValue,
        // What it asked for: the row shows "changed since it was sent" when it no longer says the same.
        options: { amount, dueOn: item?.dueOn ?? null, label: item?.label ?? "Balance due on the order" },
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: "paper.sent",
        entityType: "order",
        entityId: o.id,
        summary: `${o.refNo}: ${PAPER_LABEL[kind]} ${doc.number} sent${version > 1 ? ` again (R${version})` : ""}: ${o.currency} ${amount}${item?.dueOn ? `, due ${item.dueOn}` : ""}`,
        newValues: { kind, number: doc.number, version, ref: input.ref, amount, dueOn: item?.dueOn ?? null, step: PAPER_STEP[kind] },
        reason,
      });
      return { orderId: o.id, ref: input.ref, number: doc.number, revision: version };
    });
  }

  /** POST /orders/:id/papers/:kind — save as draft (version 1, or the open draft's options). */
  async draft(user: SessionUser, orderId: string, kind: PaperKind, input: PaperDraftInput) {
    const before = await this.papers.order(user, orderId);
    await this.papers.mayMake(user, kind, before);
    const ref = this.papers.refOf(kind, before, input.ref);
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, user, orderId);
      const latest = this.papers.rowsOf(o, kind, ref).at(-1);
      if (latest?.status === "final") throw new DomainError(`Version ${latest.version} is final. Use Make again for a new version.`);
      const options = this.papers.optionsOf(kind, o, latest ? asOptions(latest.options) : null, input.options);
      if (latest) {
        await saveDraft(tx, latest, options);
        await this.log(tx, user, o, "draft", kind, `${PAPER_LABEL[kind]} ${latest.number} draft saved`, {
          number: latest.number,
          version: latest.version,
          options,
        });
      } else {
        const { doc } = this.papers.build(kind, await this.papers.ctx(user, o, kind, options, ref));
        await startDraft(tx, { orderId, kind, ref, number: doc.number, options, byId: user.id });
        await this.log(tx, user, o, "draft", kind, `${PAPER_LABEL[kind]} ${doc.number} started as a draft`, {
          number: doc.number,
          version: 1,
          options,
        });
      }
    });
    return this.papers.checks(user, orderId, kind, ref);
  }

  /**
   * POST /papers/:id/final — every needed check must pass. Keeps the snapshot,
   * locks the number, sets the document set's paper to ready (it ticks
   * `doc:<kind>`) and ticks the order's own Make / Send items for this paper.
   */
  async final(user: SessionUser, paperId: string, input: { options?: PaperOptions }) {
    const p = await this.prisma.db.orderPaper.findUnique({ where: { id: paperId } });
    if (!p) throw new NotFoundError("Document");
    const kind = p.kind as PaperKind;
    const before = await this.papers.order(user, p.orderId);
    await this.papers.mayMake(user, kind, before);
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, user, p.orderId);
      const row = o.papers.find((x) => x.id === paperId)!;
      const latest = this.papers.rowsOf(o, kind, row.ref).at(-1)!;
      if (row.status === "final") throw new DomainError(`Version ${row.version} is already final.`);
      if (latest.id !== row.id) throw new DomainError("A newer version exists.");
      const options = this.papers.optionsOf(kind, o, asOptions(row.options), input.options ?? null);
      const { doc, checks } = this.papers.build(kind, await this.papers.ctx(user, o, kind, options, row.ref));
      const missing = checks.filter((x) => x.required && !x.ok);
      if (missing.length) throw new DomainError(`Still needed before it is final: ${missing.map((x) => inSentence(x.label)).join(", ")}.`);
      const snapshot = { ...doc, number: row.number } as unknown as Prisma.InputJsonValue;
      await makeFinal(tx, row, { orderId: o.id, kind, ref: row.ref, number: row.number, byId: user.id, snapshot, options });
      // The document set's paper is ready, made by the app.
      const docKind = PAPER_DOCUMENT[kind];
      if (docKind) {
        const existing = o.documents.find((d) => d.kind === docKind && (d.paperId !== null || !documentDone(d.status))) ?? null;
        await paperReady(tx, { orderId: o.id, kind: docKind, rowId: existing?.id ?? null, paperId: row.id, number: row.number, today: this.clock.today() });
      }
      await this.log(tx, user, o, "final", kind, `${PAPER_LABEL[kind]} ${row.number} made final (version ${row.version})`, {
        number: row.number,
        version: row.version,
      });
    });
    return this.papers.checks(user, p.orderId, kind, p.ref);
  }

  /** POST /orders/:id/papers/:kind/again — a new version as a draft; the final one stays as it was printed. */
  async again(user: SessionUser, orderId: string, kind: PaperKind, refIn?: string | null) {
    const before = await this.papers.order(user, orderId);
    await this.papers.mayMake(user, kind, before);
    const ref = this.papers.refOf(kind, before, refIn);
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, user, orderId);
      const latest = this.papers.rowsOf(o, kind, ref).at(-1);
      if (!latest) throw new DomainError("Make the document first.");
      if (latest.status !== "final") throw new DomainError(`Version ${latest.version} is still a draft: change it and make it final.`);
      await makeAgain(tx, latest, user.id);
      await this.log(tx, user, o, "again", kind, `${PAPER_LABEL[kind]} ${latest.number} made again (version ${latest.version + 1})`, {
        number: latest.number,
        version: latest.version + 1,
      });
    });
    return this.papers.checks(user, orderId, kind, ref);
  }

  /** DELETE /papers/:id — a draft only (a final version stays as it was printed); the earlier final version, if any, is the paper again. */
  async removeDraft(user: SessionUser, paperId: string) {
    const p = await this.prisma.db.orderPaper.findUnique({ where: { id: paperId } });
    if (!p) throw new NotFoundError("Document");
    const kind = p.kind as PaperKind;
    const before = await this.papers.order(user, p.orderId);
    await this.papers.mayMake(user, kind, before);
    await this.prisma.tx(async (tx) => {
      const o = await this.lock(tx, user, p.orderId);
      const row = o.papers.find((x) => x.id === paperId);
      if (!row) throw new NotFoundError("Document");
      if (row.status !== "draft")
        throw new DomainError(`Version ${row.version} is final: it stays as it was printed. Make it again for a new version.`);
      await deleteDraft(tx, row);
      await this.log(tx, user, o, "delete", kind, `${PAPER_LABEL[kind]} ${row.number} draft deleted (version ${row.version})`, {
        number: row.number,
        version: row.version,
      });
    });
    return { ok: true };
  }

  /**
   * POST /orders/:id/papers/:kind/fix — missing data typed on the Make page,
   * saved where it belongs by the same services (and rules) as their own forms:
   * the shipment, the bank contract, the order's details, an order line's HS code.
   */
  async fix(user: SessionUser, orderId: string, kind: PaperKind, input: PaperFixInput, refIn?: string) {
    const o = await this.papers.order(user, orderId);
    await this.papers.mayRead(user, kind, o);
    const v = input.value.trim();
    // Shipment 1: the shipment the papers print.
    const ship = primaryShipment(o.shipments);
    const features = await this.limits.features();
    const shipping = !features || features.includes("shipping");
    switch (input.field) {
      case "blNo":
      case "vessel":
      case "etd":
      case "eta": {
        if (ship && shipping) await this.shipments.updateShipment(user, ship.id, shipmentUpdateInput.parse({ [input.field]: v }));
        // Without the shipping module (or with no shipment yet): the B/L is saved on Shipment 1 as the Details card does.
        else if (input.field === "blNo") await this.orders.setDetails(user, orderId, orderDetailsInput.parse({ blNo: v }));
        // A new shipment: its ports from the order's terms (not sent: the API fills them).
        else await this.shipments.addShipment(user, orderId, shipmentInput.parse({ mode: "sea", [input.field]: v }));
        break;
      }
      case "lcNo":
      case "ourBank":
      case "customerBank": {
        const b = o.bankContract;
        const key = input.field === "lcNo" ? "number" : input.field;
        await this.flow.saveBankContract(
          user,
          orderId,
          bankContractInput.parse({
            number: b?.number ?? "",
            status: b?.status ?? "draft",
            customerBank: b?.customerBank ?? "",
            customerBankAddress: b?.customerBankAddress ?? "",
            ourBank: b?.ourBank ?? "",
            reference: b?.reference ?? "",
            amount: b?.amount?.toFixed(2) ?? "",
            currency: b?.currency ?? "",
            openedOn: fromDbDateOrNull(b?.openedOn) ?? "",
            latestShipOn: fromDbDateOrNull(b?.latestShipOn) ?? "",
            expiresOn: fromDbDateOrNull(b?.expiresOn) ?? "",
            note: b?.note ?? "",
            [key]: v,
          }),
        );
        break;
      }
      case "readyOn": {
        // A purchase order's ready date is its supplier's own (one per supplier); elsewhere, every supplier's.
        const supplierId = kind === "purchase-order" ? (refIn ?? o.lines.find((l) => l.supplierId)?.supplierId ?? null) : null;
        await this.orders.setDetails(
          user,
          orderId,
          orderDetailsInput.parse(supplierId ? { readyBy: [{ supplierId, readyOn: v }] } : { readyOn: v }),
        );
        break;
      }
      case "shipBy":
      case "portOfDischarge":
        await this.orders.setDetails(user, orderId, orderDetailsInput.parse({ [input.field]: v }));
        break;
      case "hs": {
        if (!can(user, "documents.manage")) throw new ForbiddenError("You cannot make documents.");
        if (v && !HS_CODE.test(v)) throw new DomainError(HS_CODE_HINT);
        await this.prisma.tx(async (tx) => {
          const locked = await this.lock(tx, user, orderId);
          if (locked.status === "cancelled") throw new DomainError("This order is cancelled.");
          const line = locked.lines.find((l) => l.id === input.lineId);
          if (!line) throw new NotFoundError("Item");
          await tx.orderLine.update({ where: { id: line.id }, data: { hsCode: v || null } });
          await this.log(tx, user, locked, "hs", kind, `HS code of "${line.description.split(/\r?\n/)[0]}" set to ${v || "none"}`, {
            lineId: line.id,
            hsCode: v || null,
            was: line.hsCode,
          });
        });
        break;
      }
    }
    return this.papers.checks(user, orderId, kind, refIn);
  }
}
