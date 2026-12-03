import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { zipSync } from "fflate";
import { fromDbDateOrNull, nextReference, toDbDateOrNull, type Prisma, isCustomer } from "@kebo/database";
import { canHold, can, isOpen, lineNumbers, OPEN_STAGES, type InquiryInput, type InquiryListQuery, type SplitItemInput, type StageMoveInput, STORED } from "@kebo/shared";
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { EventBus, type DomainEvent } from "../../common/events/event-bus";
import { StorageService, safeFileName } from "../../common/storage/storage.service";
import type { SessionUser } from "../../common/auth/session-user";
import { requireReason } from "../../common/audit/reason";
import { SettingsService } from "../settings/settings.service";
import { StagesService } from "./stages.service";
import { dealQuotations, optionFigures, revisionRow } from "../quotations/revision-figures";
import { LOST_NOTE } from "../notes/auto-follow-ups.service";

/** Staff see the deals they handle or created; managers see all. */
export function inquiryAccess(user: SessionUser): Prisma.InquiryWhereInput {
  if (can(user, "inquiries.viewAll")) return {};
  return { OR: [{ assigneeId: user.id }, { createdById: user.id }] };
}

/** The handler, its creator while nobody handles it, or a manager may change a deal. */
export function canWorkOn(user: SessionUser, i: { assigneeId: string | null; createdById: string }) {
  return can(user, "inquiries.updateAny") || i.assigneeId === user.id || (i.assigneeId === null && i.createdById === user.id);
}

/** "Tablet press + 2 more" when no title is typed; without items, the first line of the requirement. */
export function titleFromItems(items: { description: string }[], category: string, requirements?: string | null) {
  const first = items[0]?.description.split("\n")[0].trim();
  if (!first) {
    const need = requirements?.split("\n").find((l) => l.trim())?.trim();
    if (!need) return `${category} inquiry`;
    return need.length > 120 ? `${need.slice(0, 117)}…` : need;
  }
  const head = first.length > 120 ? `${first.slice(0, 117)}…` : first;
  return items.length > 1 ? `${head} + ${items.length - 1} more` : head;
}

const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 } as const;

@Injectable()
export class InquiriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly events: EventBus,
    private readonly storage: StorageService,
    private readonly settings: SettingsService,
    private readonly stages: StagesService,
  ) {}

  /* ---------------------------------------------------------------- reading */

  private where(user: SessionUser, q: Partial<InquiryListQuery>): Prisma.InquiryWhereInput {
    const today = new Date(`${this.clock.today()}T00:00:00Z`);
    const and: Prisma.InquiryWhereInput[] = [{ deletedAt: null }, inquiryAccess(user)];
    if (q.stage === "open") and.push({ stage: { in: [...OPEN_STAGES] } });
    else if (q.stage === "overdue") and.push({ stage: { in: [...OPEN_STAGES] }, requiredBy: { lt: today } });
    else if (q.stage === "on_hold") and.push({ onHold: true, stage: { in: [...OPEN_STAGES] } });
    // A stage of an open inquiry lists the ones going on; those on hold are under On hold, as on the board
    // (review 24 Nov, S-22: On hold looked like its own tab but was counted inside Sourcing).
    else if (q.stage && q.stage !== "all") and.push({ stage: q.stage, ...((OPEN_STAGES as readonly string[]).includes(q.stage) ? { onHold: false } : {}) });
    if (q.assignee === "me") and.push({ assigneeId: user.id });
    else if (q.assignee === "unassigned") and.push({ assigneeId: null });
    else if (q.assignee) and.push({ assigneeId: q.assignee });
    if (q.customerId) and.push({ customerId: q.customerId });
    if (q.ids?.length) and.push({ id: { in: q.ids } });
    if (q.held === "no") and.push({ onHold: false });
    if (q.priority) and.push({ priority: q.priority });
    if (q.channel) and.push({ channel: q.channel });
    if (q.category) and.push({ category: { equals: q.category, mode: "insensitive" } });
    if (q.q) {
      const term = q.q.trim();
      and.push({
        OR: [
          { refNo: { contains: term, mode: "insensitive" } },
          { title: { contains: term, mode: "insensitive" } },
          { category: { contains: term, mode: "insensitive" } },
          { customer: { name: { contains: term, mode: "insensitive" } } },
          {
            items: {
              some: { OR: [{ description: { contains: term, mode: "insensitive" } }, { model: { contains: term, mode: "insensitive" } }] },
            },
          },
        ],
      });
    }
    return { AND: and };
  }

  async list(user: SessionUser, q: InquiryListQuery) {
    const where = this.where(user, q);
    const orderBy: Prisma.InquiryOrderByWithRelationInput[] =
      q.sort === "oldest"
        ? [{ createdAt: "asc" }]
        : q.sort === "required"
          ? [{ requiredBy: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }]
          : q.sort === "updated"
            ? [{ updatedAt: "desc" }]
            : [{ createdAt: "desc" }];
    const [rows, total, byStage, overdue, onHold, lateFollowUps] = await Promise.all([
      this.prisma.db.inquiry.findMany({
        where,
        orderBy,
        skip: q.sort === "priority" ? 0 : (q.page - 1) * q.pageSize,
        take: q.sort === "priority" ? 500 : q.pageSize,
        include: {
          customer: { select: { id: true, name: true, country: true } },
          assignee: { select: { id: true, name: true } },
          _count: { select: { items: true, supplierQuotes: { where: { deletedAt: null } }, supplierRequests: true } },
          quotations: {
            select: {
              refNo: true,
              letter: true,
              revisions: {
                where: { deletedAt: null },
                orderBy: { number: "desc" },
                select: { number: true, status: true, currency: true, sentOn: true, ...optionFigures },
              },
            },
          },
          orders: { where: { status: { not: "cancelled" } }, select: { id: true, refNo: true, status: true } },
          // The next follow-up still to do (the list's Next follow-up column, design "list pages" 18 Nov).
          followUps: { where: { doneAt: null }, orderBy: [{ dueOn: "asc" }, { dueAt: "asc" }], take: 1, select: { dueOn: true, dueAt: true, title: true } },
        },
      }),
      this.prisma.db.inquiry.count({ where }),
      this.prisma.db.inquiry.groupBy({ by: ["stage"], where: { AND: [this.where(user, { ...q, stage: undefined }), { OR: [{ onHold: false }, { stage: { notIn: [...OPEN_STAGES] } }] }] }, _count: true }),
      // The list's two other chips (past needed-by, on hold), for the same search.
      this.prisma.db.inquiry.count({ where: this.where(user, { ...q, stage: "overdue" }) }),
      this.prisma.db.inquiry.count({ where: this.where(user, { ...q, stage: "on_hold" }) }),
      // Open inquiries whose next follow-up is past (the list's facts line), for the same search.
      this.prisma.db.inquiry.count({
        where: { AND: [this.where(user, { ...q, stage: "open" }), { followUps: { some: { doneAt: null, dueOn: { lt: new Date(`${this.clock.today()}T00:00:00Z`) } } } }] },
      }),
    ]);
    const { sales } = await this.settings.get();
    const sorted =
      q.sort === "priority"
        ? rows.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]).slice((q.page - 1) * q.pageSize, q.page * q.pageSize)
        : rows;
    const today = this.clock.today();
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      /** By stage, and `overdue` / `on_hold` (open ones past their needed-by date / on hold). */
      counts: { ...Object.fromEntries(byStage.map((g) => [g.stage, g._count])), overdue, on_hold: onHold, late_follow_ups: lateFollowUps } as Record<string, number>,
      rows: sorted.map((i) => {
        const deal = dealQuotations(i.quotations, sales.currency, sales.exchangeRates).deal;
        return {
          id: i.id,
          refNo: i.refNo,
          title: i.title,
          category: i.category,
          channel: i.channel,
          priority: i.priority,
          stage: i.stage,
          onHold: i.onHold,
          lostReason: i.lostReason,
          requiredBy: fromDbDateOrNull(i.requiredBy),
          overdue: isOpen(i.stage) && !!i.requiredBy && fromDbDateOrNull(i.requiredBy)! < today,
          customer: i.customer,
          assignee: i.assignee,
          items: i._count.items,
          /** Suppliers asked for prices, and the offers in. */
          asked: i._count.supplierRequests,
          offers: i._count.supplierQuotes,
          /** The quotation that speaks for the deal (accepted, else the lowest still waiting…), with its newest revision. */
          quotation: deal ? { refNo: deal.refNo, latest: deal.revisions[0] ? revisionRow(deal.revisions[0]) : null } : null,
          /** How many quotations the deal has. */
          quotations: i.quotations.length,
          order: i.orders[0] ?? null,
          /** The next follow-up still to do: its day, and whether that is today or already past (the company's day). */
          nextFollowUp: i.followUps[0]
            ? (() => {
                const due = fromDbDateOrNull(i.followUps[0].dueOn)!;
                return { dueOn: due, dueAt: i.followUps[0].dueAt, title: i.followUps[0].title, today: due === today, late: due < today };
              })()
            : null,
          createdAt: i.createdAt,
          updatedAt: i.updatedAt,
        };
      }),
    };
  }

  /** A deal the person may see, or 404. */
  async find(user: SessionUser, id: string, db: Tx | PrismaService["db"] = this.prisma.db) {
    const i = await db.inquiry.findFirst({ where: { id, deletedAt: null, ...inquiryAccess(user) } });
    if (!i) throw new NotFoundError("Inquiry");
    return i;
  }

  /** A deal the person may change, or 403/404. */
  async findWorkable(user: SessionUser, id: string, db: Tx | PrismaService["db"] = this.prisma.db) {
    const i = await this.find(user, id, db);
    if (!canWorkOn(user, i)) throw new ForbiddenError("Only the person handling this inquiry or a manager can change it.");
    return i;
  }

  async get(user: SessionUser, id: string) {
    await this.find(user, id);
    const seeCosts = can(user, "sourcing.manage");
    const i = await this.prisma.db.inquiry.findUniqueOrThrow({
      where: { id },
      include: {
        customer: { include: { contacts: { where: { deletedAt: null }, orderBy: [{ isPrimary: "desc" }, { name: "asc" }] } } },
        contact: true,
        assignee: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
        items: { orderBy: { sortOrder: "asc" } },
        notes: { orderBy: { createdAt: "desc" } },
        attachments: { where: { deletedAt: null, supplierQuoteId: null, replacedById: null }, orderBy: { createdAt: "desc" } },
        stageChanges: { orderBy: { changedAt: "asc" } },
        assignments: { orderBy: { assignedAt: "asc" } },
        quotations: {
          include: {
            revisions: {
              where: { deletedAt: null },
              orderBy: { number: "desc" },
              select: {
                id: true,
                number: true,
                status: true,
                currency: true,
                ...optionFigures,
                validUntil: true,
                sentOn: true,
                answeredOn: true,
                createdAt: true,
              },
            },
          },
        },
        orders: {
          orderBy: { createdAt: "desc" },
          // paymentTerms: how the customer pays, chosen when the quotation was accepted (its page shows it).
          select: { id: true, refNo: true, status: true, orderedOn: true, total: true, currency: true, customerRef: true, paymentTerms: { select: { route: true } } },
        },
        ...(seeCosts
          ? {
              supplierQuotes: {
                where: { deletedAt: null },
                include: { supplier: { select: { id: true, name: true } }, lines: { orderBy: { sortOrder: "asc" } } },
                orderBy: { receivedOn: "desc" },
              },
            }
          : {}),
      },
    });
    // Names for the people mentioned in notes, files and history, in one query.
    const ids = new Set<string>(
      [
        ...i.notes.map((n) => n.authorId),
        ...i.attachments.map((a) => a.uploadedById),
        ...i.stageChanges.map((s) => s.changedById),
        ...i.assignments.flatMap((a) => [a.assignedById, a.assigneeId]),
      ].filter((v): v is string => !!v),
    );
    const people = Object.fromEntries(
      (await this.prisma.db.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } })).map((u) => [
        u.id,
        u.name,
      ]),
    );
    const priced = new Set(
      (
        await this.prisma.db.supplierQuoteLine.findMany({
          where: { supplierQuote: { inquiryId: id, deletedAt: null }, requestedItemId: { not: null } },
          select: { requestedItemId: true },
        })
      ).map((l) => l.requestedItemId!),
    );
    const numbers = lineNumbers(i.items.map((it) => ({ key: it.id, parentKey: it.parentId })));
    const { sales } = await this.settings.get();
    const { all, deal } = dealQuotations(i.quotations, sales.currency, sales.exchangeRates);
    const withRows = <Q extends (typeof all)[number]>(q: Q) => ({ ...q, revisions: q.revisions.map(revisionRow) });
    const { quotations: _quotations, ...rest } = i;
    return {
      ...rest,
      /** The quotation that speaks for the deal (accepted, else the lowest still waiting…; while all are drafts, A). */
      quotation: deal ? withRows(deal) : null,
      /** Every quotation, A, B, C…, each with its revisions (newest first). */
      quotations: all.map(withRows),
      /** Items in order, parts right after their item: "3", "3.1"; `priced` once a supplier has priced it (changing it then needs a reason). */
      items: i.items.map((it, n) => ({ ...it, no: numbers[n], priced: priced.has(it.id) })),
      requiredBy: fromDbDateOrNull(i.requiredBy),
      people,
      canWork: canWorkOn(user, i),
      allowed: {
        edit: canWorkOn(user, i) && isOpen(i.stage),
        quote: canWorkOn(user, i) && isOpen(i.stage) && can(user, "quotations.manage"),
        source: canWorkOn(user, i) && can(user, "sourcing.manage"),
        assign: can(user, "inquiries.assign") || (i.assigneeId === null && can(user, "inquiries.create")),
        hold: canWorkOn(user, i) && canHold(i.stage),
        reopen: i.stage === "lost" && can(user, "inquiries.reopen"),
      },
    };
  }

  /* ---------------------------------------------------------------- creating and editing */

  private async canonicalCategory(category: string) {
    const known = (await this.settings.get()).sales.categories;
    return known.find((c) => c.toLowerCase() === category.toLowerCase()) ?? category;
  }

  private async assertAssignable(user: SessionUser, assigneeId: string | null | undefined) {
    if (!assigneeId) return;
    if (!can(user, "inquiries.assign") && assigneeId !== user.id) throw new ForbiddenError("You can only assign work to yourself.");
    const a = await this.prisma.db.user.findFirst({ where: { id: assigneeId, isActive: true, isSystem: false } });
    if (!a) throw new DomainError("The selected person is not an active user.");
  }

  private async assertContact(customerId: string, contactId: string | null | undefined) {
    if (!contactId) return;
    const c = await this.prisma.db.contact.findFirst({ where: { id: contactId, partyId: customerId, deletedAt: null } });
    if (!c) throw new DomainError("That contact does not belong to this customer.");
  }

  /**
   * Requested items keep their ids (quotation lines and supplier prices point at them).
   * A part (parentId) stays right after its item; parts of a removed item go with it.
   */
  private async writeItems(tx: Tx, inquiryId: string, items: InquiryInput["items"]) {
    const existing = new Map(
      (await tx.requestedItem.findMany({ where: { inquiryId }, select: { id: true, parentId: true } })).map((r) => [r.id, r]),
    );
    // Each item's parent by position: a saved parent by id, a new one by its place in the list.
    const parentOf = items.map((item) => {
      if (item.partOf !== null && item.partOf !== undefined) return item.partOf;
      if (!item.parentId) return null;
      const at = items.findIndex((i) => i.id && i.id === item.parentId);
      return at < 0 ? -1 : at;
    });
    for (const [n, item] of items.entries()) {
      const p = parentOf[n];
      if (p === null) continue;
      if (p === -1 || p === n || p >= items.length || parentOf[p] !== null)
        throw new DomainError(`"${item.description.split("\n")[0]}" is a part of an item that is not on this inquiry any more. Remove the part or keep its item.`);
    }
    const order = items.map((_, n) => n).filter((n) => parentOf[n] === null).flatMap((t) => [t, ...items.map((_, n) => n).filter((n) => parentOf[n] === t)]);
    const keep = items.map((i) => i.id).filter((id): id is string => !!id && existing.has(id));
    await tx.requestedItem.deleteMany({ where: { inquiryId, id: { notIn: keep } } });
    const ids = new Map<number, string>();
    for (const [sortOrder, n] of order.entries()) {
      const item = items[n]!;
      const row = {
        description: item.description,
        model: item.model,
        quantity: item.quantity,
        unit: item.unit,
        targetPrice: item.targetPrice ?? null,
        sortOrder,
        parentId: parentOf[n] === null ? null : ids.get(parentOf[n]!)!,
      };
      const saved = item.id && existing.has(item.id) ? await tx.requestedItem.update({ where: { id: item.id }, data: row }) : await tx.requestedItem.create({ data: { ...row, inquiryId } });
      ids.set(n, saved.id);
    }
  }

  /** What changes on the items a supplier has priced (removed, quantity or unit changed): changing them needs a reason. */
  private async pricedItemChanges(inquiryId: string, items: InquiryInput["items"]) {
    const before = await this.prisma.db.requestedItem.findMany({
      where: { inquiryId, supplierLines: { some: { supplierQuote: { deletedAt: null } } } },
      select: { id: true, description: true, quantity: true, unit: true },
    });
    const changes: string[] = [];
    for (const b of before) {
      const name = b.description.split("\n")[0]!.slice(0, 60);
      const now = items.find((i) => i.id === b.id);
      if (!now) changes.push(`removed "${name}"`);
      else if (Number(b.quantity) !== Number(now.quantity) || b.unit !== now.unit)
        changes.push(`"${name}": ${Number(b.quantity)} ${b.unit} → ${Number(now.quantity)} ${now.unit}`);
    }
    return changes;
  }

  /**
   * The one place a deal is created (staff form and website form): reference
   * number, stage history, assignment record, audit, and events.
   */
  async createRecord(tx: Tx, actorId: string, input: InquiryInput, opts: { channelNote?: string } = {}) {
    const category = await this.canonicalCategory(input.category);
    const refNo = await nextReference(tx, "inquiry", Number(this.clock.today().slice(0, 4)));
    const inquiry = await tx.inquiry.create({
      data: {
        refNo,
        customerId: input.customerId,
        contactId: input.contactId,
        channel: input.channel,
        category,
        title: input.title || titleFromItems(input.items, category, input.requirements),
        requirements: [input.requirements, opts.channelNote].filter(Boolean).join("\n\n") || null,
        priority: input.priority,
        requiredBy: toDbDateOrNull(input.requiredBy),
        assigneeId: input.assigneeId,
        createdById: actorId,
        stageChanges: { create: { toStage: "new", cause: "created", changedById: actorId } },
        ...(input.assigneeId ? { assignments: { create: { assigneeId: input.assigneeId, assignedById: actorId } } } : {}),
      },
    });
    await this.writeItems(tx, inquiry.id, input.items);
    await this.audit.record(tx, {
      userId: actorId,
      action: "create",
      entityType: "inquiry",
      entityId: inquiry.id,
      summary: `Created inquiry ${refNo}: ${inquiry.title}`,
    });
    const events: DomainEvent[] = [
      { type: "inquiry.created", inquiryId: inquiry.id, refNo, title: inquiry.title, channel: inquiry.channel, actorId },
    ];
    if (input.assigneeId) {
      events.push({ type: "inquiry.assigned", inquiryId: inquiry.id, refNo, title: inquiry.title, assigneeId: input.assigneeId, actorId });
      const moved = await this.stages.after(tx, inquiry, "assigned", actorId);
      if (moved) events.push(moved);
    }
    return { inquiry, events };
  }

  async create(user: SessionUser, input: InquiryInput) {
    if (!can(user, "inquiries.create")) throw new ForbiddenError();
    await this.assertAssignable(user, input.assigneeId);
    const customer = await this.prisma.db.party.findFirst({ where: { ...isCustomer, id: input.customerId, deletedAt: null } });
    if (!customer) throw new DomainError("The selected customer no longer exists.");
    await this.assertContact(input.customerId, input.contactId);
    const { inquiry, events } = await this.prisma.tx((tx) => this.createRecord(tx, user.id, input));
    await this.events.publish(...events);
    return inquiry;
  }

  async update(user: SessionUser, id: string, input: InquiryInput) {
    const existing = await this.findWorkable(user, id);
    if (!isOpen(existing.stage)) throw new DomainError("This inquiry is closed. Reopen it to change the details.");
    const changes: string[] = [];
    if (input.customerId !== existing.customerId) {
      const sent = await this.prisma.db.quotationRevision.count({
        where: { quotation: { inquiryId: id }, status: { not: "draft" }, deletedAt: null },
      });
      if (sent) throw new DomainError("A quotation was already sent to this customer, so the inquiry cannot move to another customer.");
      if (await this.prisma.db.supplierQuote.count({ where: { inquiryId: id, deletedAt: null } })) changes.push("moved to another customer");
    }
    changes.push(...(await this.pricedItemChanges(id, input.items)));
    const reason = changes.length
      ? requireReason(
          input.reason,
          changes[0] === "moved to another customer" ? "customer" : "items",
          "these items change after a supplier priced them",
        )
      : (input.reason ?? null);
    await this.assertContact(input.customerId, input.contactId);
    const category = await this.canonicalCategory(input.category);
    return this.prisma.tx(async (tx) => {
      const updated = await tx.inquiry.update({
        where: { id },
        data: {
          customerId: input.customerId,
          contactId: input.contactId,
          channel: input.channel,
          category,
          title: input.title || titleFromItems(input.items, category, input.requirements),
          requirements: input.requirements,
          priority: input.priority,
          requiredBy: toDbDateOrNull(input.requiredBy),
        },
      });
      await this.writeItems(tx, id, input.items);
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "inquiry",
        entityId: id,
        summary: `Edited inquiry ${existing.refNo}${changes.length ? `: ${changes.join("; ")}` : ""}`,
        oldValues: {
          customerId: existing.customerId,
          title: existing.title,
          category: existing.category,
          priority: existing.priority,
          requiredBy: fromDbDateOrNull(existing.requiredBy),
        },
        newValues: { customerId: input.customerId, title: updated.title, category, priority: input.priority, requiredBy: input.requiredBy },
        reason,
      });
      return updated;
    });
  }

  /* ---------------------------------------------------------------- stage, hold, assignment, notes */

  /** The note's Undo after "Mark as lost": back to the stage it had (see StagesService.undoLost). */
  async undoLost(user: SessionUser, id: string) {
    const event = await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from inquiries where id = ${id}::uuid for update`;
      const i = await this.findWorkable(user, id, tx);
      const { event, since } = await this.stages.undoLost(tx, i, user.id, this.clock.now());
      // The system's own follow-ups that "Mark as lost" ended are open again, as they were.
      await tx.followUp.updateMany({
        where: { inquiryId: id, auto: { not: null }, doneNote: LOST_NOTE, doneAt: { gte: since } },
        data: { doneAt: null, doneById: null, doneNote: null },
      });
      return event;
    });
    await this.events.publish(event);
    return this.get(user, id);
  }

  async move(user: SessionUser, id: string, input: StageMoveInput) {
    const event = await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from inquiries where id = ${id}::uuid for update`;
      const i = await this.findWorkable(user, id, tx);
      const reason =
        i.stage === "lost" && input.to !== "lost"
          ? requireReason(input.reason ?? input.note, "reopen", "the inquiry is reopened")
          : (input.reason ?? null);
      return this.stages.manual(
        tx,
        i,
        input.to,
        { lostReason: input.lostReason, note: input.note, reason },
        { id: user.id, canReopen: can(user, "inquiries.reopen") },
      );
    });
    await this.events.publish(event);
    return this.get(user, id);
  }

  async hold(user: SessionUser, id: string, input: { onHold: boolean; note: string | null; reason?: string | null }) {
    await this.prisma.tx(async (tx) => {
      const i = await this.findWorkable(user, id, tx);
      if (input.onHold && !canHold(i.stage)) throw new DomainError("Only an open inquiry can be put on hold.");
      if (i.onHold === input.onHold) return;
      const reason = input.onHold
        ? requireReason(input.reason ?? input.note, "hold", "the inquiry goes on hold")
        : (input.reason ?? input.note ?? null);
      await tx.inquiry.update({ where: { id }, data: { onHold: input.onHold } });
      if (input.note)
        await tx.note.create({
          data: { inquiryId: id, authorId: user.id, body: `${input.onHold ? "On hold" : "Resumed"}: ${input.note}` },
        });
      await this.audit.record(tx, {
        userId: user.id,
        action: input.onHold ? "hold" : "resume",
        entityType: "inquiry",
        entityId: id,
        summary: `${i.refNo}: ${input.onHold ? "put on hold" : "resumed"}`,
        oldValues: { onHold: i.onHold },
        newValues: { onHold: input.onHold },
        reason,
      });
    });
    return this.get(user, id);
  }

  /** Managers assign anyone; staff may only pick up unassigned work for themselves. Assigning starts sourcing. */
  async assign(user: SessionUser, id: string, assigneeId: string | null, reasonInput?: string | null) {
    const events = await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from inquiries where id = ${id}::uuid for update`;
      const i = await this.find(user, id, tx);
      if (!can(user, "inquiries.assign") && !(i.assigneeId === null && assigneeId === user.id))
        throw new ForbiddenError("Only a manager can assign or reassign work.");
      await this.assertAssignable(user, assigneeId);
      if (i.assigneeId === assigneeId) return [];
      // Taking work over from someone needs a reason; first assignment does not.
      const reason = i.assigneeId ? requireReason(reasonInput, "reassign", "the work moves to another person") : (reasonInput ?? null);
      await tx.inquiry.update({ where: { id }, data: { assigneeId } });
      await tx.inquiryAssignment.create({ data: { inquiryId: id, assigneeId, assignedById: user.id } });
      await this.audit.record(tx, {
        userId: user.id,
        action: "assign",
        entityType: "inquiry",
        entityId: id,
        summary: `${i.refNo}: ${assigneeId ? "assigned" : "unassigned"}`,
        oldValues: { assigneeId: i.assigneeId },
        newValues: { assigneeId },
        reason,
      });
      const out: DomainEvent[] = [
        { type: "inquiry.assigned", inquiryId: id, refNo: i.refNo, title: i.title, assigneeId, actorId: user.id },
      ];
      if (assigneeId) {
        const moved = await this.stages.after(tx, { ...i, assigneeId }, "assigned", user.id);
        if (moved) out.push(moved);
      }
      return out;
    });
    await this.events.publish(...events);
    return this.get(user, id);
  }

  /**
   * Split an item into parts (when a supplier quotes it in parts): each part is
   * an item of its own, kept right after it and numbered under it (3.1, 3.2).
   * Splitting an item a supplier has already priced needs a reason.
   */
  async split(user: SessionUser, id: string, itemId: string, input: SplitItemInput) {
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from inquiries where id = ${id}::uuid for update`;
      const i = await this.findWorkable(user, id, tx);
      if (!isOpen(i.stage)) throw new DomainError("This inquiry is closed. Reopen it to change its items.");
      const item = await tx.requestedItem.findFirst({
        where: { id: itemId, inquiryId: id },
        include: { _count: { select: { supplierLines: { where: { supplierQuote: { deletedAt: null } } } } } },
      });
      if (!item) throw new NotFoundError("Item");
      if (item.parentId) throw new DomainError("This is already a part of another item. Split that item instead.");
      const reason = item._count.supplierLines
        ? requireReason(input.reason, "split", "an item a supplier has priced is split")
        : (input.reason ?? null);
      const all = await tx.requestedItem.findMany({
        where: { inquiryId: id },
        orderBy: { sortOrder: "asc" },
        select: { id: true, parentId: true },
      });
      for (const p of input.parts)
        await tx.requestedItem.create({
          data: {
            inquiryId: id,
            parentId: itemId,
            description: p.description,
            model: p.model,
            quantity: p.quantity,
            unit: p.unit,
            sortOrder: 100000,
          },
        });
      // Keep each item's parts right after it (older parts first, then the new ones).
      const parts = await tx.requestedItem.findMany({
        where: { inquiryId: id, parentId: { not: null } },
        orderBy: [{ sortOrder: "asc" }],
        select: { id: true, parentId: true },
      });
      const ordered = all.filter((r) => !r.parentId).flatMap((t) => [t.id, ...parts.filter((p) => p.parentId === t.id).map((p) => p.id)]);
      for (const [n, rid] of ordered.entries()) await tx.requestedItem.update({ where: { id: rid }, data: { sortOrder: n } });
      const name = item.description.split("\n")[0]!.slice(0, 60);
      await this.audit.record(tx, {
        userId: user.id,
        action: "split",
        entityType: "inquiry",
        entityId: id,
        summary: `${i.refNo}: split "${name}" into ${input.parts.length} part${input.parts.length === 1 ? "" : "s"}: ${input.parts.map((p) => `${p.description.split("\n")[0]!.slice(0, 40)} (${p.quantity} ${p.unit})`).join(", ")}`,
        reason,
      });
      await tx.inquiry.update({ where: { id }, data: { updatedAt: new Date() } });
    });
    return this.get(user, id);
  }

  /** Soft delete; never for a deal that has an order. */
  async remove(user: SessionUser, id: string) {
    if (!can(user, "inquiries.delete")) throw new ForbiddenError();
    const i = await this.find(user, id);
    if (await this.prisma.db.order.count({ where: { inquiryId: id } }))
      throw new ConflictError("This inquiry has an order, so it cannot be removed.");
    await this.prisma.tx(async (tx) => {
      await tx.inquiry.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.record(tx, {
        userId: user.id,
        action: "delete",
        entityType: "inquiry",
        entityId: id,
        summary: `Removed inquiry ${i.refNo}`,
      });
    });
  }

  /* ---------------------------------------------------------------- files */

  async upload(
    user: SessionUser,
    id: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
    meta: { kind: string; note: string | null; supplierQuoteId?: string | null } = { kind: "other", note: null },
  ) {
    await this.find(user, id);
    // Evidence for a supplier offer: only for people who see supplier prices, and only that deal's offers.
    if (meta.supplierQuoteId) {
      if (!can(user, "sourcing.manage")) throw new ForbiddenError("You cannot see supplier prices.");
      const q = await this.prisma.db.supplierQuote.findFirst({ where: { id: meta.supplierQuoteId, inquiryId: id, deletedAt: null } });
      if (!q) throw new DomainError("That supplier offer is not on this inquiry any more.");
    }
    if (!this.storage.isAllowed(file.originalname))
      throw new DomainError("This kind of file is not allowed. Use PDF, Office, images, CAD drawings or zip files.");
    if (file.size > this.storage.maxBytes)
      throw new DomainError(`Files can be up to ${Math.round(this.storage.maxBytes / 1024 / 1024)} MB.`);
    const name = safeFileName(file.originalname);
    const key = this.storage.keyFor(`inquiries/${id}/${meta.supplierQuoteId ? `offers/${meta.supplierQuoteId}/` : ""}${randomUUID()}-${name}`);
    await this.storage.put(key, file.buffer, file.mimetype);
    try {
      return await this.prisma.tx(async (tx) => {
        const row = await tx.attachment.create({
          data: {
            inquiryId: id,
            fileName: name,
            mimeType: file.mimetype || "application/octet-stream",
            size: file.size,
            storageKey: key,
            // Stored the old way until R3b of the rename ("factory_quote").
            kind: STORED.attachmentKind.write(meta.kind),
            note: meta.note,
            supplierQuoteId: meta.supplierQuoteId ?? null,
            uploadedById: user.id,
          },
        });
        await this.audit.record(tx, {
          userId: user.id,
          action: "upload",
          entityType: "attachment",
          entityId: row.id,
          summary: meta.supplierQuoteId ? `Uploaded ${name} to a supplier offer` : `Uploaded ${name}`,
        });
        return row;
      });
    } catch (error) {
      await this.storage.delete(key).catch(() => undefined); // no orphan file when the record could not be saved
      throw error;
    }
  }

  /** A file the person may see: a supplier offer's files only for people who see supplier prices. */
  private async fileFor(user: SessionUser, attachmentId: string) {
    // A deal's file (a proof is on its own record, opened there).
    const a = await this.prisma.db.attachment.findFirst({ where: { id: attachmentId, deletedAt: null, inquiryId: { not: null } } });
    if (!a || (a.supplierQuoteId && !can(user, "sourcing.manage"))) throw new NotFoundError("File");
    return { ...a, inquiryId: a.inquiryId! };
  }

  /** Whether the person may open a deal's file: they see the deal (a supplier offer's file: those who see costs). */
  async mayOpenFile(user: SessionUser, attachmentId: string) {
    const a = await this.fileFor(user, attachmentId);
    await this.find(user, a.inquiryId);
  }

  /** A file's type (URS, drawing…) and note. The uploader, the deal's handler or a manager may change them. */
  async describeFile(user: SessionUser, attachmentId: string, input: { kind: string; note: string | null }) {
    const a = await this.fileFor(user, attachmentId);
    const i = await this.find(user, a.inquiryId);
    if (!(canWorkOn(user, i) || a.uploadedById === user.id))
      throw new ForbiddenError("Only the uploader, the person handling the inquiry or a manager can change this file.");
    return this.prisma.tx(async (tx) => {
      const row = await tx.attachment.update({ where: { id: attachmentId }, data: { kind: STORED.attachmentKind.write(input.kind), note: input.note ?? null } });
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "attachment",
        entityId: attachmentId,
        summary: `${i.refNo}: ${a.fileName} described`,
        oldValues: { kind: a.kind, note: a.note },
        newValues: { kind: input.kind, note: input.note },
      });
      return row;
    });
  }

  /** Every file on a deal in one zip (names made unique; URS first), for "Download all". */
  async zipFiles(user: SessionUser, id: string): Promise<{ data: Uint8Array; fileName: string }> {
    const i = await this.find(user, id);
    // The deal's own documents; supplier offers' files stay on Supplier prices.
    const files = await this.prisma.db.attachment.findMany({ where: { inquiryId: id, deletedAt: null, supplierQuoteId: null, replacedById: null }, orderBy: [{ createdAt: "asc" }] });
    if (!files.length) throw new DomainError("There are no files on this inquiry yet.");
    const total = files.reduce((t, f) => t + f.size, 0);
    if (total > 300 * 1024 * 1024) throw new DomainError("These files are over 300 MB together. Download them one by one.");
    const used = new Set<string>();
    const entries: Record<string, Uint8Array> = {};
    for (const f of files.sort((a, b) => Number(b.kind === "urs") - Number(a.kind === "urs"))) {
      const chunks: Buffer[] = [];
      for await (const c of await this.storage.get(f.storageKey)) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
      let name = f.fileName;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = f.fileName.replace(/(\.[^.]*)?$/, (ext) => ` (${n})${ext}`);
      used.add(name.toLowerCase());
      entries[name] = new Uint8Array(Buffer.concat(chunks));
    }
    // Files are stored as they are (PDFs, images and Office files are compressed already).
    return { data: zipSync(entries, { level: 0 }), fileName: `${i.refNo} documents.zip` };
  }

  async removeFile(user: SessionUser, attachmentId: string) {
    const a = await this.fileFor(user, attachmentId);
    const i = await this.find(user, a.inquiryId);
    if (!(canWorkOn(user, i) || a.uploadedById === user.id))
      throw new ForbiddenError("Only the uploader, the person handling the inquiry or a manager can remove this file.");
    await this.prisma.tx(async (tx) => {
      await tx.attachment.update({ where: { id: attachmentId }, data: { deletedAt: new Date() } });
      await this.audit.record(tx, {
        userId: user.id,
        action: "delete",
        entityType: "attachment",
        entityId: attachmentId,
        summary: `Removed ${a.fileName} from ${i.refNo}`,
      });
    });
  }
}
