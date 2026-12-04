import { Injectable } from "@nestjs/common";
import { fromDbDate, type Prisma } from "@kebo/database";
import { formatMinor, fromMinor, toMinor } from "@kebo/money";
import {
  can,
  orderNeeds,
  ORDER_STAGES,
  type OrderStage,
  orderWord,
  orderWordColumn,
} from "@kebo/shared";
import { dateIn } from "@kebo/utils";
import { PrismaService } from "../../database/prisma.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { SettingsService } from "../settings/settings.service";
import { ordersWithMoneyDue } from "../billing/api";
import { fxOf, positionOf } from "../billing/api";
import { LimitsService } from "../../common/company/limits.service";
import { chasesOf, supplierPlansFor } from "../billing/api";
import { shipFacts } from "./shipment-facts";
import { readyOnOf, wordFactsOf } from "@kebo/database";
import { orderInclude } from "./order-rows";
import { OrderViewService } from "./order-view.service";

/** Staff work on the deals they handle or created; managers see every deal. */
/** Orders whose number, customer or inquiry (number, title) has the words. */
export function orderSearch(term: string | undefined): Prisma.OrderWhereInput {
  const t = term?.trim();
  if (!t) return {};
  return {
    OR: [
      { refNo: { contains: t, mode: "insensitive" } },
      { customer: { name: { contains: t, mode: "insensitive" } } },
      { inquiry: { refNo: { contains: t, mode: "insensitive" } } },
      { inquiry: { title: { contains: t, mode: "insensitive" } } },
      { purchaseOrders: { some: { number: { contains: t, mode: "insensitive" } } } },
      { shipments: { some: { containerNo: { contains: t, mode: "insensitive" } } } },
    ],
  };
}

/** The orders as lists: the list and its pages, the counts, and my to-do. */
@Injectable()
export class OrdersListService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly limits: LimitsService,
    private readonly views: OrderViewService,
  ) {}

  /** How many orders there are with this status (mine, or all the person may see). */
  async count(user: SessionUser, filter: { mine?: boolean; status?: "open" | "closed" | "cancelled" }) {
    const count = await this.prisma.db.order.count({
      where: { ...orderAccess(user), status: filter.status ?? "open", ...(filter.mine ? { inquiry: { assigneeId: user.id } } : {}) },
    });
    return { count };
  }

  /**
   * Orders with their stage, money due and what each needs now.
   * status: open (the board: Confirmed, In production, Shipped), closed (Done) or cancelled.
   */
  async list(
    user: SessionUser,
    filter: {
      mine?: boolean;
      /** "all": every status. */
      status?: "open" | "closed" | "cancelled" | "all";
      stage?: OrderStage;
      lateOnly?: boolean;
      recent?: boolean;
      limit?: number;
      skip?: number;
      ids?: string[];
      /** A search (refNo, customer, inquiry). */
      q?: string;
      customerId?: string;
      /** Who handles the order's inquiry. */
      assigneeId?: string;
    },
  ) {
    const rows = await this.prisma.db.order.findMany({
      where: {
        ...orderAccess(user),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        ...(filter.assigneeId && !filter.mine ? { inquiry: { assigneeId: filter.assigneeId } } : {}),
        ...(filter.ids ? { id: { in: filter.ids } } : {}),
        ...(filter.status === "all" ? {} : { status: filter.status ?? "open" }),
        ...(filter.stage ? { stage: filter.stage } : {}),
        ...(filter.mine ? { inquiry: { assigneeId: user.id } } : {}),
        ...orderSearch(filter.q),
      },
      include: orderInclude,
      // Waiting longest first on the board; the latest first for Done.
      orderBy: [{ stageSince: filter.recent ? "desc" : "asc" }, { id: "asc" }],
      skip: filter.skip,
      // Every order asked for unless a limit is given: a silent 300 left the board, the Record payment list and
      // the export short (review 24 Nov: 300 of 532 open orders on the board, SO-2026-0512 not offered).
      take: filter.limit,
    });
    const settings = await this.settings.get();
    const days = settings.reminders;
    const fx = fxOf(settings, await this.limits.allows("expenses"));
    const today = this.clock.today();
    const features = await this.limits.features();
    const chases = await chasesOf(this.prisma.db, rows.map((o) => ({ id: o.id, settledMinor: positionOf(o, fx).settledMinor })), today);
    const items = rows.map((o) => {
      const p = positionOf(o, fx);
      return {
        id: o.id,
        refNo: o.refNo,
        status: o.status,
        stage: o.stage,
        /** Where it stands in one word (orderWord): what the lists, the board and the order's page all show. */
        word: orderWord(wordFactsOf(o), features),
        stageSince: dateIn(o.stageSince, this.clock.timeZone),
        customer: o.customer,
        inquiry: o.inquiry,
        orderedOn: fromDbDate(o.orderedOn),
        readyOn: readyOnOf(o),
        shippedOn: shipFacts(o.shipments).shippedOn,
        currency: o.currency,
        total: o.total.toFixed(2),
        received: fromMinor(p.settledMinor),
        charged: fromMinor(p.chargedMinor),
        due: fromMinor(p.dueMinor),
        next: this.views.nextOf(o),
        needs: orderNeeds(this.views.facts(o, fx, chases.get(o.id)), today, days),
      };
    });
    return filter.lateOnly ? items.filter((i) => i.needs?.late) : items;
  }

  /**
   * The orders list, a page at a time: ?status=open (the default) | late | closed | cancelled | all, with
   * mine and a search, and how many each status chip holds for the same search. Late is worked out from
   * what each open order needs (not stored), so the open orders are read for it; the open and late lists
   * show the late ones first, then by when the next thing is needed.
   */
  async page(
    user: SessionUser,
    q: {
      status: "open" | "late" | "closed" | "cancelled" | "all";
      stage?: OrderStage;
      customer?: string;
      assignee?: string;
      mine?: boolean;
      q?: string;
      page: number;
      pageSize: number;
      sort?: "order" | "date" | "total" | "due";
      dir?: "asc" | "desc";
    },
  ) {
    const where: Prisma.OrderWhereInput = {
      ...orderAccess(user),
      ...(q.mine ? { inquiry: { assigneeId: user.id } } : q.assignee ? { inquiry: { assigneeId: q.assignee } } : {}),
      ...(q.customer ? { customerId: q.customer } : {}),
      ...orderSearch(q.q),
    };
    const narrow = { mine: q.mine, q: q.q, customerId: q.customer, assigneeId: q.mine ? undefined : q.assignee };
    const [open, closed, cancelled, openRows] = await Promise.all([
      this.prisma.db.order.count({ where: { ...where, status: "open" } }),
      this.prisma.db.order.count({ where: { ...where, status: "closed" } }),
      this.prisma.db.order.count({ where: { ...where, status: "cancelled" } }),
      this.list(user, { ...narrow, status: "open", limit: 1000 }),
    ]);
    const late = openRows.filter((o) => o.needs?.late);
    // The chips count by the worked-out word (what each row shows), not the stored stage.
    const at = (o: (typeof openRows)[number]) => orderWordColumn(o.word);
    const stages = Object.fromEntries(ORDER_STAGES.map((st) => [st, openRows.filter((o) => at(o) === st).length])) as Record<OrderStage, number>;
    const counts = { open, late: late.length, closed, cancelled, all: open + closed + cancelled, ...stages, lateInProduction: openRows.filter((o) => at(o) === "in_production" && o.needs?.late).length };
    const skip = (q.page - 1) * q.pageSize;
    const urgentFirst = (a: (typeof openRows)[number], b: (typeof openRows)[number]) =>
      Number(!!b.needs?.late) - Number(!!a.needs?.late) || (a.needs?.due ?? "9999").localeCompare(b.needs?.due ?? "9999");
    const pick = q.status === "late" ? late : q.stage ? openRows.filter((o) => at(o) === q.stage) : openRows;
    // A column chosen: by it (ties by number), up or down; else the late first.
    const sign = q.dir === "desc" ? -1 : 1;
    const byColumn = (a: (typeof openRows)[number], b: (typeof openRows)[number]) =>
      sign *
        (q.sort === "order"
          ? a.refNo.localeCompare(b.refNo)
          : q.sort === "date"
            ? a.orderedOn.localeCompare(b.orderedOn)
            : q.sort === "total"
              ? Number(a.total) - Number(b.total)
              : Number(a.due) - Number(b.due)) || a.refNo.localeCompare(b.refNo);
    const rows =
      q.status === "open" || q.status === "late"
        ? pick.sort(q.sort ? byColumn : urgentFirst).slice(skip, skip + q.pageSize)
        : await this.list(user, { ...narrow, status: q.status, recent: true, skip, limit: q.pageSize });
    const total = q.status === "open" || q.status === "late" ? pick.length : counts[q.status];
    // Each row's purchase orders (PO-2026-0044), for the list's Purchase order column.
    const pos = await this.prisma.db.purchaseOrder.findMany({
      where: { orderId: { in: rows.map((r) => r.id) } },
      select: { orderId: true, number: true },
      orderBy: { number: "asc" },
    });
    const withPos = rows.map((r) => ({ ...r, purchaseOrders: pos.filter((p) => p.orderId === r.id).map((p) => p.number) }));
    return { rows: withPos, total, page: q.page, pageSize: q.pageSize, counts };
  }

  /** "My to-do": what each open order I handle needs, late ones first, then by date. */
  async todo(user: SessionUser) {
    // Closed orders appear only while money is still owed on them: the database picks those, so years
    // of finished orders are not read on every Home.
    const due = await ordersWithMoneyDue(this.prisma, fxOf(await this.settings.get(), await this.limits.allows("expenses")));
    const all = [...(await this.list(user, { mine: true })), ...(await this.list(user, { mine: true, status: "closed", ids: due }))];
    const today = this.clock.today();
    const soon = (await this.settings.get()).reminders.dueSoonDays;
    // A supplier's part (the advance, the balance on the ready date) due soon or late, for people who see supplier money.
    if (can(user, "sourcing.manage")) {
      const { sales } = await this.settings.get();
      const open = all.filter((x) => x.status === "open");
      // Every open order's payment plans in one read, not one read per order.
      const plans = await supplierPlansFor(this.prisma.db, open.map((i) => i.id), sales.supplierAdvancePercent, today, soon, fxOf(await this.settings.get(), await this.limits.allows("expenses")));
      for (const i of open) {
        for (const p of plans.get(i.id) ?? []) {
          const n = p.next;
          if (!n?.due || (n.status !== "due" && n.status !== "late")) continue;
          if (!i.needs || n.due < i.needs.due) i.needs = { title: `Pay ${p.supplier.name}: ${n.label} ${formatMinor(toMinor(n.open), p.currency)}`, due: n.due, late: n.due < today };
        }
      }
    }
    const items = all.filter((i) => i.needs);
    return items.sort((a, b) => Number(b.needs!.late) - Number(a.needs!.late) || a.needs!.due.localeCompare(b.needs!.due));
  }

  /* ---------------------------------------------------------------- moving */
}
