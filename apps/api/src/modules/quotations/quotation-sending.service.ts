import { Injectable } from "@nestjs/common";
import { toDbDate } from "@kebo/database";
import { formatMinor, toMinor } from "@kebo/money";
import {
  canAnswer,
  canMoveRevision,
  canQuote,
  draftsDiscardedBy,
  latestRevision,
  supersededBy,
  type RevisionStatus,
  type PaymentRoute,
  type SentVia,
  SENT_VIA_TEXT,
} from "@kebo/shared";
import { DomainError, GateError, NotFoundError, type ISODate } from "@kebo/utils";
import { PrismaService } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { EventBus, type DomainEvent } from "../../common/events/event-bus";
import type { SessionUser } from "../../common/auth/session-user";
import { companySnapshot, SettingsService } from "../settings/settings.service";
import { InquiriesService } from "../inquiries/inquiries.service";
import { StagesService } from "../inquiries/stages.service";
import { OrdersService } from "../orders/orders.service";
import { requireReason } from "../../common/audit/reason";
import { customerSnapshot } from "../orders/buyer";
import { CompanyMail } from "../../common/notify/company-mail";
import { type OptionRow } from "./quotation-rows";
import { QuotationsService } from "./quotations.service";

/** Sending a quotation and the customer's answer: emailed or marked sent, then accepted (the order is made from it), rejected or expired. */
@Injectable()
export class QuotationSendingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly events: EventBus,
    private readonly settings: SettingsService,
    private readonly inquiries: InquiriesService,
    private readonly stages: StagesService,
    private readonly orders: OrdersService,
    private readonly mail: CompanyMail,
    private readonly quotations: QuotationsService,
  ) {}

  /**
   * Emails the revision to the customer with its PDF (made by the web app from
   * the print page) and, while it is a draft, marks it sent "By email to …".
   */
  async email(user: SessionUser, revisionId: string, input: { to: string[]; cc: string[]; subject: string; message?: string | null; pdf?: string | null; fileName?: string | null }) {
    this.quotations.assertCan(user);
    const head = await this.prisma.db.quotationRevision.findFirst({ where: { id: revisionId, deletedAt: null }, include: { quotation: true } });
    if (!head) throw new NotFoundError("Quotation");
    const { r, inquiry } = await this.quotations.loadRevision(user, revisionId, this.prisma.db);
    await this.inquiries.findWorkable(user, inquiry.id, this.prisma.db);
    if (r.status !== "draft" && r.status !== "sent") throw new GateError(`A ${r.status} revision is not sent again.`, "revision_move");
    // The company's own email (Admin settings › Email sending), else the server's.
    const mailer = await this.mail.mailer();
    if (!mailer.enabled)
      throw new DomainError("Email is not set up yet (an admin sets it under Admin settings › Email sending). Download the PDF, send it yourself, then use “Sent another way — mark as sent”.");
    await mailer.send({
      to: input.to,
      cc: input.cc.length ? input.cc : undefined,
      subject: input.subject,
      text: input.message?.trim() || input.subject,
      replyTo: user.email ?? undefined,
      attachments: input.pdf ? [{ filename: input.fileName || `${head.quotation.refNo} R${r.number}.pdf`, content: Buffer.from(input.pdf, "base64"), contentType: "application/pdf" }] : undefined,
    });
    const how = `By email to ${input.to.join(", ")}`;
    if (r.status === "draft") return this.move(user, revisionId, "sent", null, how, null, { via: "email" });
    await this.audit.record(this.prisma.db, {
      userId: user.id,
      action: "update",
      entityType: "quotation",
      entityId: r.id,
      summary: `${head.quotation.refNo} R${r.number} emailed again to ${input.to.join(", ")}`,
    });
    return { ok: true };
  }

  /** Drafts of one inquiry to send together: each its quotation's newest, still a draft, with a price. */
  private async sendable(user: SessionUser, inquiryId: string, revisionIds: string[]) {
    this.quotations.assertCan(user);
    const inquiry = await this.inquiries.findWorkable(user, inquiryId);
    if (!canQuote(inquiry.stage)) throw new DomainError("This inquiry is closed. Reopen it to quote again.");
    const revs = await this.prisma.db.quotationRevision.findMany({
      where: { id: { in: revisionIds }, deletedAt: null, quotation: { inquiryId } },
      select: { id: true, number: true, status: true, quotation: { select: { refNo: true } }, options: { select: { total: true } } },
    });
    if (revs.length !== new Set(revisionIds).size) throw new DomainError("One of the quotations is no longer on this inquiry. Reload the page.");
    for (const r of revs) {
      if (r.status !== "draft") throw new GateError(`${r.quotation.refNo} R${r.number} was sent already.`, "revision_move");
      if (r.options.some((o) => !(Number(o.total) > 0))) throw new DomainError(`Price ${r.quotation.refNo} R${r.number} before sending: it comes to 0.`);
    }
    return revisionIds.map((id) => revs.find((r) => r.id === id)!);
  }

  /**
   * Several quotations in one email (design "one way, any number"): their PDFs attached (made by the web app,
   * in the same order), then each draft marked sent by email.
   */
  async emailMany(user: SessionUser, inquiryId: string, input: { revisionIds: string[]; to: string[]; cc: string[]; subject: string; message?: string | null }, pdfs: { buffer: Buffer }[]) {
    const revs = await this.sendable(user, inquiryId, input.revisionIds);
    const mailer = await this.mail.mailer();
    if (!mailer.enabled)
      throw new DomainError("Email is not set up yet (an admin sets it under Admin settings › Email sending). Download the PDFs, send them yourself, then use “I sent it myself”.");
    await mailer.send({
      to: input.to,
      cc: input.cc.length ? input.cc : undefined,
      subject: input.subject,
      text: input.message?.trim() || input.subject,
      replyTo: user.email ?? undefined,
      // Each PDF is named for its quotation here ("QUO-2026-0531-C R1.pdf"), whatever the file was called.
      attachments: pdfs.length
        ? revs.flatMap((r, i) => (pdfs[i] ? [{ filename: `${r.quotation.refNo} R${r.number}.pdf`, content: pdfs[i].buffer, contentType: "application/pdf" }] : []))
        : undefined,
    });
    const how = `By email to ${input.to.join(", ")}`;
    for (const r of revs) await this.move(user, r.id, "sent", null, how, null, { via: "email" });
    return { sent: revs.map((r) => `${r.quotation.refNo} R${r.number}`) };
  }

  /** Several drafts marked sent at once (sent another way). */
  async markManySent(user: SessionUser, inquiryId: string, input: { revisionIds: string[]; on?: ISODate | null; via?: SentVia }) {
    const revs = await this.sendable(user, inquiryId, input.revisionIds);
    const how = input.via ? `Sent ${SENT_VIA_TEXT[input.via]}` : null;
    for (const r of revs) await this.move(user, r.id, "sent", input.on ?? null, how, null, { via: input.via });
    return { sent: revs.map((r) => `${r.quotation.refNo} R${r.number}`) };
  }

  /**
   * Draft → sent (frozen, with who it was for and from), older sent revisions
   * superseded, the deal moves to Quoted. Then: accepted — exactly one option,
   * the others not chosen; the order is made from it and the deal is Won; the
   * deal's other quotations the customer has become Not chosen and their drafts
   * are put away — rejected, or expired; only on the newest sent revision.
   */
  async move(
    user: SessionUser,
    revisionId: string,
    to: Exclude<RevisionStatus, "draft" | "superseded" | "void">,
    on: ISODate | null,
    reasonInput?: string | null,
    optionId?: string | null,
    /** Accepted: the customer's PO or reference, and the payment route when it is not the one the terms imply. Sent: how it went. */
    accept: { customerRef?: string | null; route?: PaymentRoute; via?: SentVia } = {},
  ) {
    this.quotations.assertCan(user);
    const today = this.clock.today();
    const day = on ?? today;
    if (day > today) throw new DomainError("The date cannot be in the future.");
    const events: DomainEvent[] = [];
    await this.prisma.tx(async (tx) => {
      const head = await tx.quotationRevision.findFirst({ where: { id: revisionId, deletedAt: null }, include: { quotation: true } });
      if (!head) throw new NotFoundError("Quotation");
      // One change at a time per deal (sending R3 while someone accepts R2…).
      await tx.$queryRaw`select id from inquiries where id = ${head.quotation.inquiryId}::uuid for update`;
      const { r, inquiry } = await this.quotations.loadRevision(user, revisionId, tx);
      await this.inquiries.findWorkable(user, inquiry.id, tx);
      if (!canMoveRevision(r.status, to)) throw new GateError(`A ${r.status} revision cannot be marked ${to}.`, "revision_move");
      const reason =
        to === "rejected" || to === "expired" ? requireReason(reasonInput, "quoteAnswer", `the quotation is ${to}`) : reasonInput;
      const all = await tx.quotationRevision.findMany({
        where: { quotationId: r.quotationId, deletedAt: null },
        select: { id: true, number: true, status: true },
      });
      const refs = all.map((x) => ({ number: x.number, status: x.status }));
      let chosen: OptionRow | null = null;

      if (to === "sent") {
        if (r.number !== latestRevision(refs)!.number) throw new GateError("Only the newest revision can be sent.", "not_latest");
        if (r.options.some((o) => !(Number(o.total) > 0)))
          throw new DomainError(r.options.length > 1 ? "Price every option before sending: one of them comes to 0." : "Price the items before sending: the quotation comes to 0.");
        if (!canQuote(inquiry.stage)) throw new DomainError("This inquiry is closed. Reopen it to quote again.");
        const settings = await this.settings.get();
        await tx.quotationRevision.update({
          where: { id: r.id },
          data: {
            status: "sent",
            sentOn: toDbDate(day),
            sentVia: accept.via ?? null,
            customerSnapshot: await customerSnapshot(tx, inquiry.customerId, inquiry.contactId),
            companySnapshot: companySnapshot(settings),
          },
        });
        const older = supersededBy(refs, r.number);
        if (older.length)
          await tx.quotationRevision.updateMany({
            where: { quotationId: r.quotationId, number: { in: older } },
            data: { status: "superseded" },
          });
        const moved = await this.stages.after(tx, inquiry, "quotation_sent", user.id);
        if (moved) events.push(moved);
      } else {
        if (!canAnswer(refs, r.number)) throw new GateError("Answers are recorded on the newest revision the customer has.", "not_latest");
        if (to === "accepted") {
          // One quotation of the deal is accepted.
          const taken = await tx.quotationRevision.findFirst({
            where: { status: "accepted", deletedAt: null, quotation: { inquiryId: inquiry.id, id: { not: r.quotationId } } },
            select: { number: true, quotation: { select: { refNo: true } } },
          });
          if (taken)
            throw new GateError(`The customer already accepted ${taken.quotation.refNo} R${taken.number}. Cancel its order to accept another quotation.`, "revision_move");
          // Exactly one option: the one the customer chose (the only one, when there is one).
          chosen = optionId ? (r.options.find((o) => o.id === optionId) ?? null) : r.options.length === 1 ? r.options[0]! : null;
          if (!chosen)
            throw new DomainError(
              optionId ? "That option is not on this revision. Reload the page." : "Choose the option the customer accepted.",
            );
          await tx.quotationOption.update({ where: { id: chosen.id }, data: { status: "accepted" } });
          await tx.quotationOption.updateMany({ where: { revisionId: r.id, id: { not: chosen.id } }, data: { status: "not_chosen" } });
          await tx.quotationRevision.update({
            where: { id: r.id },
            data: { status: to, answeredOn: toDbDate(day) },
          });
          const drafts = draftsDiscardedBy(refs, r.number);
          if (drafts.length)
            await tx.quotationRevision.updateMany({
              where: { quotationId: r.quotationId, number: { in: drafts } },
              data: { deletedAt: new Date() },
            });
          const { event } = await this.orders.createFromRevision(tx, r.id, chosen.id, day, user.id, accept);
          events.push(event);
          // The deal's other quotations: what the customer has is Not chosen (kept exactly as sent), and their
          // drafts are put away. Answered ones (rejected, expired) stay as they are.
          const others = await tx.quotationRevision.findMany({
            where: { deletedAt: null, status: { in: ["sent", "draft"] }, quotation: { inquiryId: inquiry.id, id: { not: r.quotationId } } },
            select: { id: true, number: true, status: true, quotation: { select: { refNo: true } } },
          });
          const notChosen = others.filter((o) => o.status === "sent");
          if (notChosen.length)
            await tx.quotationRevision.updateMany({ where: { id: { in: notChosen.map((o) => o.id) } }, data: { status: "not_chosen", answeredOn: toDbDate(day) } });
          const putAway = others.filter((o) => o.status === "draft");
          if (putAway.length) await tx.quotationRevision.updateMany({ where: { id: { in: putAway.map((o) => o.id) } }, data: { deletedAt: new Date() } });
          for (const o of notChosen)
            await this.audit.record(tx, {
              userId: user.id,
              action: "status_change",
              entityType: "quotation",
              entityId: o.id,
              summary: `${o.quotation.refNo} R${o.number}: sent → not chosen (the customer accepted ${r.quotation.refNo} R${r.number})`,
              oldValues: { status: "sent" },
              newValues: { status: "not_chosen" },
            });
          for (const o of putAway)
            await this.audit.record(tx, {
              userId: user.id,
              action: "delete",
              entityType: "quotation",
              entityId: o.id,
              summary: `${o.quotation.refNo} R${o.number} draft put away (the customer accepted ${r.quotation.refNo} R${r.number})`,
            });
          const moved = await this.stages.after(tx, inquiry, "quotation_accepted", user.id);
          if (moved) events.push(moved);
        } else {
          await tx.quotationRevision.update({ where: { id: r.id }, data: { status: to, answeredOn: toDbDate(day) } });
        }
      }
      await this.audit.record(tx, {
        userId: user.id,
        action: "status_change",
        entityType: "quotation",
        entityId: r.id,
        summary: `${r.quotation.refNo} R${r.number}: ${r.status} → ${to}${chosen ? ` (Option ${chosen.letter}, ${formatMinor(toMinor(chosen.total), r.currency)})` : ""}`,
        oldValues: { status: r.status },
        newValues: { status: to, ...(chosen ? { option: chosen.letter } : {}) },
        reason,
      });
      events.unshift({
        type: "revision.statusChanged",
        inquiryId: inquiry.id,
        revisionId: r.id,
        reason: reason ?? null,
        refNo: `${r.quotation.refNo} R${r.number}`,
        revision: r.number,
        status: to,
        actorId: user.id,
        notify: [inquiry.assigneeId, inquiry.createdById, r.createdById].filter((v): v is string => !!v),
      });
    });
    await this.events.publish(...events);
    return this.quotations.revision(user, revisionId);
  }
}
