import { Injectable } from "@nestjs/common";
import { fromDbDateOrNull, toDbDate, toDbDateOrNull } from "@kebo/database";
import {
  can,
  type OrderLineInput,
  type PackingInput,
  type LineCasesInput,
  caseTotals,
  type ReceiptInput,
  type LineCondition,
  LINE_CONDITION_LABEL,
  hsDigits,
} from "@kebo/shared";
import { rememberZh } from "../translations/translations.service";
import { DomainError, ForbiddenError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { caseRowOf, rowsFromTotals, setLineCases, settlePackages } from "./line-cases";
import { LimitsService } from "../../common/company/limits.service";
import { onPrimaryShipment, shipFacts } from "./shipment-facts";
import { orderLineNumbers, qty, trimQty, lineView, goodsSummary } from "./order-rows";
import { OrderViewService } from "./order-view.service";
import { OrdersService } from "./orders.service";

/** An order's goods: receiving, packing and cases, and a line's own facts. */
@Injectable()
export class OrderGoodsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly limits: LimitsService,
    private readonly orders: OrdersService,
    private readonly views: OrderViewService,
  ) {}

  /** The goods lines of an order the person may change (not cancelled), locked for this transaction. */
  private async goodsLinesFor(tx: Tx, user: SessionUser, id: string, lineIds: string[]) {
    await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
    const o = await this.orders.load(user, id, tx);
    if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
    const byId = new Map(o.lines.filter((l) => l.type === "goods").map((l) => [l.id, l]));
    for (const lineId of lineIds)
      if (!byId.has(lineId)) throw new DomainError("Only the items of this order can be received or packed.");
    if (new Set(lineIds).size !== lineIds.length) throw new DomainError("Each item can appear only once.");
    return { o, byId };
  }

  /** How many of each goods line came in from the supplier so far (totals, not additions). */
  async recordReceipt(user: SessionUser, id: string, input: ReceiptInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    const today = this.clock.today();
    const on = input.on ?? today;
    if (on > today) throw new DomainError("The date cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const { o, byId } = await this.goodsLinesFor(
        tx,
        user,
        id,
        input.lines.map((l) => l.lineId),
      );
      const changes: string[] = [];
      for (const r of input.lines) {
        const line = byId.get(r.lineId)!;
        if (r.receivedQty > qty(line.quantity))
          throw new DomainError(
            `${line.description.split("\n")[0]}: ${r.receivedQty} is more than the ${trimQty(line.quantity)} ${line.unit} ordered.`,
          );
        if (r.receivedQty === qty(line.receivedQty)) continue;
        await tx.orderLine.update({
          where: { id: line.id },
          data: { receivedQty: r.receivedQty, receivedOn: r.receivedQty > 0 ? toDbDate(on) : null },
        });
        changes.push(`${line.description.split("\n")[0]!.slice(0, 40)} ${trimQty(line.receivedQty)} → ${r.receivedQty}`);
      }
      if (changes.length)
        await this.audit.record(tx, {
          userId: user.id,
          action: "goods_received",
          entityType: "order",
          entityId: o.id,
          summary: `${o.refNo}: received from the supplier (${on}): ${changes.join("; ")}`,
        });
    });
    return this.orders.get(user, id);
  }

  /** The packing list: packages, weights and volume per goods line, the container and the shipping marks. */
  async savePacking(user: SessionUser, id: string, input: PackingInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    await this.prisma.tx(async (tx) => {
      const { o, byId } = await this.goodsLinesFor(
        tx,
        user,
        id,
        input.lines.map((l) => l.lineId),
      );
      for (const p of input.lines) {
        if (p.netWeightKg !== null && p.grossWeightKg !== null && p.netWeightKg > p.grossWeightKg)
          throw new DomainError(`${byId.get(p.lineId)!.description.split("\n")[0]}: the net weight cannot be more than the gross weight.`);
        // Given as the item's totals: its rows (with their sizes) stay when the totals are what they add up to.
        const rows = rowsFromTotals(byId.get(p.lineId)!.cases.map(caseRowOf), p);
        if (rows) await setLineCases(tx, p.lineId, rows);
      }
      const complete = await this.packedNow(tx, o);
      await tx.order.update({ where: { id: o.id }, data: { shippingMarks: input.shippingMarks } });
      // The container is the shipment's: sent here (older clients), it is saved on Shipment 1.
      if (input.containerNo !== undefined && input.containerNo !== shipFacts(o.shipments).containerNo)
        await onPrimaryShipment(tx, o, { containerNo: input.containerNo });
      await this.orders.freezePacking(tx, o.id, user.id);
      await this.audit.record(tx, {
        userId: user.id,
        action: "packing_list",
        entityType: "order",
        entityId: o.id,
        summary: `${o.refNo}: packing list ${complete ? "saved" : "saved (not complete: some items have no packages)"}`,
      });
    });
    return this.orders.get(user, id);
  }

  /**
   * The packing case by case (PUT /orders/:id/cases): for each item sent, its rows as the packing list prints
   * them (case number, how many, packed in, each case's size in mm, weights; the volume worked out from the
   * size). The items' totals follow; the other items stay as they are.
   */
  async saveCases(user: SessionUser, id: string, input: LineCasesInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    await this.prisma.tx(async (tx) => {
      const { o, byId } = await this.goodsLinesFor(
        tx,
        user,
        id,
        input.lines.map((l) => l.lineId),
      );
      // A package goes only in one of this order's shipments.
      const given = [...new Set(input.lines.flatMap((l) => l.cases.map((c) => c.shipmentId).filter((s): s is string => !!s)))];
      if (given.length) {
        const found = await tx.shipment.count({ where: { orderId: o.id, id: { in: given } } });
        if (found !== given.length) throw new DomainError("A package is in a shipment of another order.");
      }
      const said: string[] = [];
      for (const l of input.lines) {
        const line = byId.get(l.lineId)!;
        const before = caseTotals(line.cases.map(caseRowOf));
        const t = await setLineCases(tx, l.lineId, l.cases);
        const name = line.description.split("\n")[0]!.slice(0, 40);
        const sum = (x: typeof t) =>
          [`${x.packages ?? 0} package${x.packages === 1 ? "" : "s"}`, x.cbm !== null ? `${x.cbm} m³` : null, x.grossWeightKg !== null ? `${x.grossWeightKg} kg` : null]
            .filter(Boolean)
            .join(" · ");
        said.push(`${name}: ${sum(before)} → ${sum(t)}`);
      }
      const complete = await this.packedNow(tx, o);
      await this.orders.freezePacking(tx, o.id, user.id);
      await this.audit.record(tx, {
        userId: user.id,
        action: "packing_list",
        entityType: "order",
        entityId: o.id,
        summary: `${o.refNo}: packing list package by package, ${said.join("; ")}${complete ? "" : " (not complete: some items have no packages)"}`,
      });
    });
    return this.orders.get(user, id);
  }

  /**
   * The order is packed once every goods line has its packages counted (or is inside another's package); answers
   * whether it is. Packages inside others are checked here, after every change to the packing.
   */
  private async packedNow(tx: Tx, o: { id: string; packedAt: Date | null }) {
    const complete = await settlePackages(tx, o.id);
    await tx.order.update({ where: { id: o.id }, data: { packedAt: complete ? (o.packedAt ?? new Date()) : null } });
    return complete;
  }

  /**
   * One goods line, changed in a step's line table: what came in from the
   * supplier (Production), its packing (Shipping) or what reached the customer
   * (Delivery & SAT). Only the fields sent change. Same rules and history as
   * the whole-list saves (PUT receipt / packing); answers the line and the
   * order's goods summary.
   */
  async editLine(user: SessionUser, lineId: string, input: OrderLineInput) {
    if (input.set === "delivered") {
      await this.limits.require("delivery_sat");
      if (!can(user, "delivery.manage")) throw new ForbiddenError("You cannot manage delivery and SAT.");
    } else if (input.set === "customs") {
      if (!can(user, "documents.manage")) throw new ForbiddenError("You cannot make documents.");
    } else if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    const today = this.clock.today();
    const orderId = await this.prisma.tx(async (tx) => {
      // Another company's line, or a line that does not exist, is not found (row-level security).
      const found = await tx.orderLine.findFirst({ where: { id: lineId }, select: { orderId: true } });
      if (!found) throw new NotFoundError("Item");
      const { o, byId } = await this.goodsLinesFor(tx, user, found.orderId, [lineId]);
      const line = byId.get(lineId)!;
      const name = line.description.split("\n")[0]!.slice(0, 40);
      const of = qty(line.quantity);
      const more = (n: number) =>
        new DomainError(`${line.description.split("\n")[0]}: ${n} is more than the ${trimQty(line.quantity)} ${line.unit} ordered.`);
      const record = (action: string, summary: string, oldValues: Record<string, unknown>, newValues: Record<string, unknown>) =>
        this.audit.record(tx, { userId: user.id, action, entityType: "order", entityId: o.id, summary, oldValues, newValues });

      if (input.set === "received") {
        const was = { receivedQty: qty(line.receivedQty), receivedOn: fromDbDateOrNull(line.receivedOn) };
        const got = input.receivedQty ?? was.receivedQty;
        if (got > of) throw more(got);
        if (input.receivedOn && input.receivedOn > today) throw new DomainError("The date cannot be in the future.");
        if (input.receivedOn && got === 0) throw new DomainError("Enter how many came in before the date.");
        // A new quantity is dated today unless a date comes with it; nothing in, no date.
        let on = input.receivedOn !== undefined ? input.receivedOn : got !== was.receivedQty ? today : was.receivedOn;
        if (got === 0) on = null;
        else on ??= today;
        if (got === was.receivedQty && on === was.receivedOn) return o.id;
        await tx.orderLine.update({ where: { id: line.id }, data: { receivedQty: got, receivedOn: toDbDateOrNull(on) } });
        const what =
          got !== was.receivedQty ? `${name} ${trimQty(line.receivedQty)} → ${got}` : `${name} received on ${was.receivedOn ?? "—"} → ${on}`;
        await record("goods_received", `${o.refNo}: received from the supplier (${on ?? "nothing in"}): ${what}`, { lineId, ...was }, { lineId, receivedQty: got, receivedOn: on });
        return o.id;
      }

      if (input.set === "customs") {
        const was = { hsCode: line.hsCode, hsCodeCn: line.hsCodeCn, descriptionZh: line.descriptionZh };
        const next = { ...was };
        for (const k of ["hsCode", "hsCodeCn", "descriptionZh"] as const) if (input[k] !== undefined) next[k] = input[k];
        // China's the same as the customer's: kept empty (it follows the customer's).
        if (next.hsCodeCn && next.hsCode && hsDigits(next.hsCodeCn) === hsDigits(next.hsCode)) next.hsCodeCn = null;
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== was[k]);
        if (!changed.length) return o.id;
        // Chinese typed or changed here is staff's (checked); cleared, nobody's.
        const zhBy = changed.includes("descriptionZh") ? (next.descriptionZh ? "staff" : null) : undefined;
        await tx.orderLine.update({ where: { id: line.id }, data: { ...next, ...(zhBy !== undefined ? { zhBy } : {}) } });
        // Kept for the translator too: the same item on the next order gets this Chinese.
        if (zhBy === "staff" && next.descriptionZh) await rememberZh(tx, line.description, next.descriptionZh, user.id);
        const label: Record<keyof typeof next, string> = { hsCode: "HS code", hsCodeCn: "China's HS code", descriptionZh: "Chinese name" };
        const said = (k: keyof typeof next, v: string | null) => (k === "descriptionZh" ? (v ? `"${v.split("\n")[0]!.slice(0, 40)}"` : "—") : (v ?? "—"));
        await record(
          "customs_names",
          `${o.refNo}: ${name}: ${changed.map((k) => `${label[k]} ${said(k, was[k])} → ${said(k, next[k])}`).join(", ")}`,
          { lineId, ...Object.fromEntries(changed.map((k) => [k, was[k]])) },
          { lineId, step: "documents", ...Object.fromEntries(changed.map((k) => [k, next[k]])) },
        );
        return o.id;
      }

      if (input.set === "packing") {
        const num = (d: { toString(): string } | null) => (d === null ? null : Number(d.toString()));
        const was = {
          packages: line.packages,
          packageType: line.packageType,
          netWeightKg: num(line.netWeightKg),
          grossWeightKg: num(line.grossWeightKg),
          cbm: num(line.cbm),
        };
        const next = { ...was };
        for (const k of ["packages", "packageType", "netWeightKg", "grossWeightKg", "cbm"] as const)
          if (input[k] !== undefined) (next as Record<string, unknown>)[k] = input[k];
        // As on the whole packing list: packages without a type are cartons.
        if (next.packages && !next.packageType) next.packageType = "Carton";
        if (next.netWeightKg !== null && next.grossWeightKg !== null && next.netWeightKg > next.grossWeightKg)
          throw new DomainError(`${line.description.split("\n")[0]}: the net weight cannot be more than the gross weight.`);
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== was[k]);
        if (!changed.length) return o.id;
        // Kept as rows (the item's totals follow them).
        const rows = rowsFromTotals(line.cases.map(caseRowOf), next);
        if (rows) await setLineCases(tx, line.id, rows);
        const complete = await this.packedNow(tx, o);
        const label: Record<keyof typeof next, string> = {
          packages: "packages",
          packageType: "packed in",
          netWeightKg: "net kg",
          grossWeightKg: "gross kg",
          cbm: "CBM",
        };
        await record(
          "packing_list",
          `${o.refNo}: packing list, ${name}: ${changed.map((k) => `${label[k]} ${was[k] ?? "—"} → ${next[k] ?? "—"}`).join(", ")}${complete ? "" : " (not complete: some items have no packages)"}`,
          { lineId, ...Object.fromEntries(changed.map((k) => [k, was[k]])) },
          { lineId, ...Object.fromEntries(changed.map((k) => [k, next[k]])) },
        );
        return o.id;
      }

      const was = {
        deliveredQty: qty(line.deliveredQty),
        condition: (line.deliveredCondition as LineCondition | null) ?? null,
        note: line.deliveryNote,
      };
      const next = {
        deliveredQty: input.deliveredQty ?? was.deliveredQty,
        condition: input.condition !== undefined ? input.condition : was.condition,
        note: input.note !== undefined ? input.note : was.note,
      };
      if (next.deliveredQty > of) throw more(next.deliveredQty);
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== was[k]);
      if (!changed.length) return o.id;
      await tx.orderLine.update({
        where: { id: line.id },
        data: { deliveredQty: next.deliveredQty, deliveredCondition: next.condition, deliveryNote: next.note },
      });
      const parts = [
        `${next.deliveredQty} of ${trimQty(line.quantity)} ${line.unit}`,
        next.condition ? LINE_CONDITION_LABEL[next.condition].toLowerCase() : null,
        changed.includes("note") ? (next.note ? `note "${next.note}"` : "note cleared") : null,
      ].filter(Boolean);
      await record(
        "delivered",
        `${o.refNo}: delivered, ${name}: ${parts.join(", ")}`,
        { lineId, ...Object.fromEntries(changed.map((k) => [k, was[k]])) },
        { lineId, step: "delivery", ...Object.fromEntries(changed.map((k) => [k, next[k]])) },
      );
      return o.id;
    });
    const o = await this.orders.load(user, orderId);
    const numbers = orderLineNumbers(o.lines);
    const at = o.lines.findIndex((l) => l.id === lineId);
    return { line: lineView(o.lines[at]!, numbers[at]!, await this.views.lineShows(user)), goods: goodsSummary(o) };
  }
}
