import { Injectable } from "@nestjs/common";
import { can, FAT_RESULT_LABEL, ORDER_FLOW_STAGES, orderSteps, REQUEST_CHANNEL_LABEL, stageStands, type SupplierFactsInput, type FatResult, type RequestChannel, type SectionFacts } from "@kebo/shared";
import { fromDbDateOrNull, toDbDateOrNull } from "@kebo/database";
import { DomainError, ForbiddenError, NotFoundError } from "@kebo/utils";
import { PrismaService } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { LimitsService } from "../../common/company/limits.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { OrderMoneyService } from "../money/order-money.service";
import { SettingsService } from "../settings/settings.service";
import { fxOf } from "../billing/api";
import { factsInclude, orderFactsOf } from "./order-facts";

/** The order's money as OrderMoneyService reads it for one person. */
type OrderMoney = Awaited<ReturnType<OrderMoneyService["forOrder"]>>;

/**
 * The order without checklists: where each stage of an order stands, read from
 * what is stored (see @kebo/shared workflows/order-sections). Nothing is kept
 * here and nothing is ticked: the words follow the data.
 */
@Injectable()
export class SectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly limits: LimitsService,
    private readonly money: OrderMoneyService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * What the suppliers are owed and paid, for people who may see supplier money (null otherwise). `money`: the
   * order's money when the caller has read it already for this person (the order page's one read), not read twice.
   */
  private async suppliersOf(user: SessionUser, orderId: string, money?: OrderMoney): Promise<SectionFacts["suppliers"]> {
    if (!can(user, "sourcing.manage")) return null;
    const m = money ?? (await this.money.forOrder(user, orderId));
    return m.suppliers ? m.suppliers.rows.map((r) => ({ name: r.supplier.name, currency: r.currency, owed: r.owed, paid: r.paid, toPay: r.toPay })) : [];
  }

  /** The order's facts: what every section's word is read from. */
  async facts(user: SessionUser, id: string, given: { money?: OrderMoney } = {}): Promise<{ status: string; facts: SectionFacts }> {
    const o = await this.prisma.db.order.findFirst({ where: { id, ...orderAccess(user) }, include: factsInclude });
    if (!o) throw new NotFoundError("Order");
    const [suppliers, settings, expenses] = await Promise.all([this.suppliersOf(user, o.id, given.money), this.settings.get(), this.limits.allows("expenses")]);
    const facts = { ...orderFactsOf(o, suppliers, this.clock.timeZone, fxOf(settings, expenses), settings.reminders.lcCourierDays), papersOff: settings.papers.off };
    return { status: o.status, facts };
  }

  /**
   * GET /orders/:id/sections — "Where it stands": one line per stage in the tabs' order (its word, a
   * sentence of facts, what is still empty), and the small word beside each tab. A stage whose module
   * the company has switched off is left out.
   */
  async view(user: SessionUser, id: string, given: { money?: OrderMoney } = {}) {
    const [{ status, facts }, features, production] = await Promise.all([this.facts(user, id, given), this.limits.features(), this.production(id)]);
    const on = orderSteps(features);
    const stands = stageStands(facts, this.clock.today(), this.clock.style.date).filter((s) => on.includes(s.stage));
    return {
      orderId: id,
      status,
      stages: ORDER_FLOW_STAGES.filter((s) => on.includes(s)),
      stands,
      tabs: Object.fromEntries(stands.map((s) => [s.stage, s.tab])) as Record<string, string>,
      production,
    };
  }

  /**
   * Production, per supplier of the order (one row, supplier null, when the lines name none): its ready
   * date with when and how it was told, its factory test, where its goods were received.
   */
  private async production(orderId: string) {
    const [rows, lines] = await Promise.all([
      this.prisma.db.orderSupplier.findMany({ where: { orderId }, include: { supplier: { select: { id: true, name: true } }, fatAttendedBy: { select: { id: true, name: true } } } }),
      this.prisma.db.orderLine.findMany({ where: { orderId, type: "goods" }, select: { supplierId: true, supplier: { select: { id: true, name: true } } } }),
    ]);
    const suppliers = [...new Map(lines.flatMap((l) => (l.supplier ? [[l.supplier.id, l.supplier] as const] : []))).values()];
    const slots: ({ id: string; name: string } | null)[] = suppliers.length ? suppliers : [null];
    return slots.map((f) => {
      const r = rows.find((x) => x.supplierId === (f?.id ?? null));
      return {
        supplier: f,
        readyOn: fromDbDateOrNull(r?.readyOn ?? null),
        readyToldOn: fromDbDateOrNull(r?.readyToldOn ?? null),
        readyToldVia: (r?.readyToldVia as RequestChannel | null) ?? null,
        readyNote: r?.readyNote ?? null,
        fat: {
          plannedOn: fromDbDateOrNull(r?.fatPlannedOn ?? null),
          attendedBy: r?.fatAttendedBy ?? null,
          doneOn: fromDbDateOrNull(r?.fatDoneOn ?? null),
          result: (r?.fatResult as FatResult | null) ?? null,
          remarks: r?.fatRemarks ?? null,
        },
        goodsReceivedAt: r?.goodsReceivedAt ?? null,
      };
    });
  }

  /**
   * PUT /orders/:id/supplier-facts — what Production's windows keep for one supplier of the order (only the
   * fields sent change). The ready date itself is the order's own (its plans follow it); this keeps when
   * and how it was told, the factory test, and where the goods were received.
   */
  async saveSupplierFacts(user: SessionUser, id: string, input: SupplierFactsInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change this order.");
    const o = await this.prisma.db.order.findFirst({
      where: { id, ...orderAccess(user) },
      select: { id: true, refNo: true, status: true, lines: { where: { type: "goods" }, select: { supplierId: true, supplier: { select: { name: true } } } } },
    });
    if (!o) throw new NotFoundError("Order");
    if (o.status !== "open") throw new DomainError(o.status === "closed" ? "This order is closed." : "This order is cancelled.");
    const ids = [...new Set(o.lines.flatMap((l) => (l.supplierId ? [l.supplierId] : [])))];
    const supplierId = input.supplierId ?? (ids.length === 1 ? ids[0]! : null);
    if (supplierId ? !ids.includes(supplierId) : ids.length > 0) throw new DomainError("Choose a supplier of this order.");
    if (input.fatAttendedById && !(await this.prisma.db.user.findFirst({ where: { id: input.fatAttendedById }, select: { id: true } }))) throw new DomainError("Choose a person of the company.");
    const name = o.lines.find((l) => l.supplierId === supplierId)?.supplier?.name ?? null;
    // A test that has a result has been done: not on a day still to come (review 24 Nov: a future day was kept as Passed).
    if (input.fatDoneOn && input.fatDoneOn > this.clock.today())
      throw new DomainError("The factory test cannot be done on a day still to come: plan it with the planned day.");

    const data: Record<string, unknown> = {};
    for (const k of ["readyToldVia", "readyNote", "fatAttendedById", "fatResult", "fatRemarks", "goodsReceivedAt"] as const) if (input[k] !== undefined) data[k] = input[k];
    for (const k of ["readyToldOn", "fatPlannedOn", "fatDoneOn"] as const) if (input[k] !== undefined) data[k] = toDbDateOrNull(input[k]);
    if (!Object.keys(data).length) return this.view(user, id);

    await this.prisma.tx(async (tx) => {
      const row = await tx.orderSupplier.findFirst({ where: { orderId: id, supplierId } });
      if (row) await tx.orderSupplier.update({ where: { id: row.id }, data });
      else await tx.orderSupplier.create({ data: { orderId: id, supplierId, ...data } });
      // The history says what changed, in words.
      const said: string[] = [];
      if (input.fatDoneOn !== undefined || input.fatResult !== undefined) {
        const result = (input.fatResult ?? (row?.fatResult as FatResult | null)) || null;
        const done = input.fatDoneOn !== undefined ? input.fatDoneOn : fromDbDateOrNull(row?.fatDoneOn ?? null);
        said.push(done ? `factory test ${result ? FAT_RESULT_LABEL[result].toLowerCase() : "done"} on ${done}` : "factory test result cleared");
      } else if (input.fatPlannedOn !== undefined) said.push(input.fatPlannedOn ? `factory test planned for ${input.fatPlannedOn}` : "factory test plan cleared");
      if (input.readyToldOn !== undefined || input.readyToldVia !== undefined)
        said.push(`ready date told${input.readyToldOn ? ` on ${input.readyToldOn}` : ""}${input.readyToldVia ? ` by ${REQUEST_CHANNEL_LABEL[input.readyToldVia as RequestChannel]}` : ""}`);
      if (input.goodsReceivedAt !== undefined) said.push(input.goodsReceivedAt ? `goods received at ${input.goodsReceivedAt}` : "place of receipt cleared");
      if (!said.length) said.push("production notes changed");
      await this.audit.record(tx, {
        userId: user.id,
        action: "flow.production",
        entityType: "order",
        entityId: id,
        summary: `${o.refNo}: ${said.join(", ")}${name ? ` (${name})` : ""}`,
        newValues: { ...input, supplierId } as Record<string, unknown>,
      });
    });
    return this.view(user, id);
  }
}
