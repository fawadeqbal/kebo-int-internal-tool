import { orderAccess } from "../../common/auth/order-access";
import { customerOnly } from "./fields";
import { Injectable } from "@nestjs/common";
import { fromDbDateOrNull, type Prisma, isSupplier, newSupplier } from "@kebo/database";
import { can, type SupplierImport, type SupplierInput, type ImportResult, type ListQuery } from "@kebo/shared";
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import type { SessionUser } from "../../common/auth/session-user";
import { requireReason } from "../../common/audit/reason";

const ownerSelect = { select: { id: true, name: true } } as const;

/** A supplier's main contact: its primary person (contacts for every party), shown as before on the supplier. */
const mainContact = {
  where: { deletedAt: null },
  orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
  take: 1,
  select: { id: true, name: true, phone: true, wechat: true, email: true },
} satisfies Prisma.Party$contactsArgs;

type MainContactRow = { name: string; phone: string | null; wechat: string | null; email: string | null };

/** The supplier with its main contact's name, phone, WeChat and email beside its own fields (the view stays as it was). */
function withContact<T extends { contacts: MainContactRow[] }>(f: T) {
  const { contacts, ...rest } = f;
  const c = contacts[0];
  return { ...rest, contactPerson: c?.name ?? null, phone: c?.phone ?? null, wechat: c?.wechat ?? null, email: c?.email ?? null };
}

/** A last part that is the country or a postcode, not the city ("…, Ningbo, Zhejiang 315000, China"). */
const NOT_CITY = /^(p\.?\s?r\.?\s?)?china$|^prc$|^people'?s republic of china$|^\d[\d\s-]*$/i;

/**
 * "No. 18 Gongye Rd, Licheng, Jinan" → "Jinan": the last part of an address, its city. A country or postcode at
 * the end is passed over (e2e 20 Nov: "…, China" made China a city), and a postcode after the city is dropped.
 */
export function cityOf(address: string | null | undefined): string | null {
  const parts = (address ?? "").split(/[,，\n]/).map((p) => p.replace(/\s+\d{4,}$/, "").trim()).filter((p) => p && !NOT_CITY.test(p));
  return parts.length ? parts[parts.length - 1]!.slice(0, 60) : null;
}

type ContactFields = Pick<SupplierInput, "contactPerson" | "phone" | "wechat" | "email">;

/**
 * Suppliers are shared by the whole team (staff source from them); only
 * managers remove one. Each may have one person who looks after it ("My
 * factories"), who is also the default for paying it.
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(user: SessionUser, q: ListQuery & { mine?: boolean; owner?: string; city?: string; status?: "offers" | "none" }) {
    const term = q.q?.trim();
    // The same search for every tab; a tab only changes offers or mine (so its count is what it lists).
    const whereFor = (t: { mine?: boolean; status?: "offers" | "none" }): Prisma.PartyWhereInput => ({
      ...isSupplier,
      deletedAt: null,
      ...(t.mine ? { ownerId: user.id } : q.owner === "none" ? { ownerId: null } : q.owner ? { ownerId: q.owner } : {}),
      ...(q.city ? { address: { contains: q.city, mode: "insensitive" } } : {}),
      ...(t.status === "offers" ? { quotes: { some: { deletedAt: null } } } : t.status === "none" ? { quotes: { none: { deletedAt: null } } } : {}),
      ...(term
        ? {
            OR: [
              { name: { contains: term, mode: "insensitive" } },
              { supplierCode: { equals: term, mode: "insensitive" } },
              {
                contacts: {
                  some: {
                    deletedAt: null,
                    OR: [{ name: { contains: term, mode: "insensitive" } }, { wechat: { contains: term, mode: "insensitive" } }, { email: { contains: term, mode: "insensitive" } }, { phone: { contains: term } }],
                  },
                },
              },
            ],
          }
        : {}),
    });
    const where = whereFor({ mine: q.mine, status: q.status });
    const [rows, total, places, waiting, all, offers, none, mine] = await Promise.all([
      this.prisma.db.party.findMany({
        where,
        omit: customerOnly,
        include: { owner: ownerSelect, contacts: mainContact, _count: { select: { quotes: { where: { deletedAt: null } } } } },
        orderBy: { name: "asc" },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.db.party.count({ where }),
      // The cities to choose from: the last part of every supplier's address.
      this.prisma.db.party.findMany({ where: { ...isSupplier, deletedAt: null, address: { not: null } }, select: { address: true } }),
      // Asked for a price and not answered yet (the "Offers waiting" figure).
      this.prisma.db.supplierRequest.count({ where: { status: "sent", supplier: { deletedAt: null } } }),
      this.prisma.db.party.count({ where: whereFor({}) }),
      this.prisma.db.party.count({ where: whereFor({ status: "offers" }) }),
      this.prisma.db.party.count({ where: whereFor({ status: "none" }) }),
      this.prisma.db.party.count({ where: whereFor({ mine: true }) }),
    ]);
    const cities = [...new Set(places.map((p) => cityOf(p.address)).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b));
    return { total, page: q.page, pageSize: q.pageSize, cities, waiting, counts: { all, offers, none, mine }, rows: rows.map((r) => ({ ...withContact(r), city: cityOf(r.address) })) };
  }

  async get(id: string, user?: SessionUser) {
    const f = await this.prisma.db.party.findFirst({
      where: { ...isSupplier, id, deletedAt: null },
      omit: customerOnly,
      include: {
        owner: ownerSelect,
        contacts: mainContact,
        quotes: {
          where: { deletedAt: null },
          select: {
            id: true,
            receivedOn: true,
            validUntil: true,
            currency: true,
            reference: true,
            basis: true,
            basisPlace: true,
            leadTime: true,
            inquiry: { select: { id: true, refNo: true, title: true, stage: true, lostReason: true } },
            lines: { where: { parentId: null }, select: { quantity: true, unitPrice: true, description: true, model: true } },
            options: { select: { revision: { select: { number: true, status: true, quotation: { select: { refNo: true } } } } } },
            _count: { select: { lines: true } },
          },
          orderBy: { receivedOn: "desc" },
          take: 50,
        },
      },
    });
    if (!f) throw new NotFoundError("Supplier");
    const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
    const quotes = f.quotes.map(({ lines, options, ...q }) => {
      // Where the offer went: the quotation that used it (won when the customer accepted that revision).
      const used = [...options].sort((a, b) => (a.revision.status === "accepted" ? -1 : 0) - (b.revision.status === "accepted" ? -1 : 0) || b.revision.number - a.revision.number)[0];
      return {
        ...q,
        receivedOn: day(q.receivedOn),
        validUntil: day(q.validUntil),
        total: lines.reduce((t, l) => t + Number(l.quantity) * Number(l.unitPrice), 0).toFixed(2),
        /** Models and descriptions of its lines, for searching. */
        words: lines.map((l) => [l.model, l.description].filter(Boolean).join(" ")).join(" · ").slice(0, 500),
        usedIn: used ? { refNo: used.revision.quotation.refNo, revision: used.revision.number, accepted: used.revision.status === "accepted" } : null,
      };
    });
    return { ...withContact(f), quotes, record: await this.record(id, user) };
  }

  /**
   * How the supplier works with us: how often it answers when asked for a price
   * (and how fast), and the orders it is making now, with how many are late (ready date passed, goods not all in).
   */
  private async record(id: string, user?: SessionUser) {
    const db = this.prisma.db;
    const [requests, quotes, orders, late, every] = await Promise.all([
      db.supplierRequest.findMany({ where: { supplierId: id }, select: { inquiryId: true, status: true, sentOn: true } }),
      db.supplierQuote.findMany({ where: { supplierId: id, deletedAt: null }, select: { inquiryId: true, receivedOn: true } }),
      db.order.findMany({ where: { status: "open", lines: { some: { supplierId: id } }, ...(user ? orderAccess(user) : { id: { in: [] } }) }, select: { id: true, refNo: true, suppliers: { where: { supplierId: id }, select: { readyOn: true } }, customer: { select: { name: true } } }, orderBy: { orderedOn: "desc" } }),
      // Late: the ready date it gave has passed and not every line of its goods has come in.
      db.orderSupplier.findMany({
        where: { supplierId: id, readyOn: { lt: new Date() }, order: { status: "open" } },
        select: { order: { select: { lines: { where: { supplierId: id, type: "goods" }, select: { quantity: true, receivedQty: true } } } } },
      }),
      // Every order it made for us, not only the ones it is making (review 24 Nov, O-38: the Orders tab showed those only).
      user
        ? db.order.findMany({
            where: { status: { not: "cancelled" }, lines: { some: { supplierId: id } }, ...orderAccess(user) },
            select: { id: true, refNo: true, status: true, stage: true, suppliers: { where: { supplierId: id }, select: { readyOn: true } }, customer: { select: { name: true } } },
            orderBy: { orderedOn: "desc" },
          })
        : Promise.resolve([]),
    ]);
    const lateSteps = late.filter((f) => f.order.lines.some((l) => Number(l.receivedQty) < Number(l.quantity))).length;
    const answered = requests.filter((r) => r.status === "quoted" || quotes.some((q) => q.inquiryId === r.inquiryId));
    const days = answered
      .map((r) => {
        const q = quotes.find((x) => x.inquiryId === r.inquiryId);
        return q ? Math.max(0, Math.round((q.receivedOn.getTime() - r.sentOn.getTime()) / 86_400_000)) : null;
      })
      .filter((d): d is number => d !== null);
    return {
      asked: requests.length,
      answered: answered.length,
      declined: requests.filter((r) => r.status === "declined").length,
      noReply: requests.filter((r) => r.status === "no_reply").length,
      avgDaysToAnswer: days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null,
      openOrders: orders.map((o) => ({ id: o.id, refNo: o.refNo, customer: o.customer.name, readyOn: fromDbDateOrNull(o.suppliers[0]?.readyOn ?? null) })), // this supplier's own ready date
      orders: every.map((o) => ({ id: o.id, refNo: o.refNo, customer: o.customer.name, status: o.status, stage: o.stage, readyOn: fromDbDateOrNull(o.suppliers[0]?.readyOn ?? null) })),
      lateSteps,
    };
  }

  private async assertUniqueName(name: string, exceptId?: string) {
    const clash = await this.prisma.db.party.findFirst({ where: { ...isSupplier, deletedAt: null, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (clash) throw new ConflictError(`A supplier called "${clash.name}" already exists.`);
  }

  /** The person must be an active member of the team. */
  private async assertOwner(ownerId: string | null | undefined) {
    if (!ownerId) return;
    const u = await this.prisma.db.user.findFirst({ where: { id: ownerId, isActive: true } });
    if (!u) throw new DomainError("Choose an active person to look after this supplier.");
  }

  private fields(input: SupplierInput) {
    const { reason: _reason, contactPerson: _person, phone: _phone, wechat: _wechat, email: _email, ...fields } = input;
    return { ...fields, ownerId: input.ownerId ?? null };
  }

  /**
   * The supplier's main contact from the form: its primary person is updated, or made when something is typed
   * (named after the supplier when only a number or an address is given).
   */
  private async setMainContact(tx: Tx, partyId: string, partyName: string, c: ContactFields) {
    const data = { phone: c.phone ?? null, wechat: c.wechat ?? null, email: c.email ?? null };
    const main = await tx.contact.findFirst({ where: { partyId, deletedAt: null }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] });
    if (main) await tx.contact.update({ where: { id: main.id }, data: { ...data, name: c.contactPerson || main.name, isPrimary: true } });
    else if (c.contactPerson || c.phone || c.wechat || c.email)
      await tx.contact.create({ data: { ...data, partyId, name: c.contactPerson || partyName, isPrimary: true } });
  }

  async create(user: SessionUser, input: SupplierInput) {
    await this.assertUniqueName(input.name);
    await this.assertOwner(input.ownerId);
    return this.prisma.tx(async (tx) => {
      const made = await tx.party.create({ data: newSupplier({ ...this.fields(input), createdById: user.id }), omit: customerOnly });
      await this.setMainContact(tx, made.id, made.name, input);
      await this.audit.record(tx, { userId: user.id, action: "create", entityType: "supplier", entityId: made.id, summary: `Added supplier ${made.name}` });
      return withContact(await tx.party.findUniqueOrThrow({ where: { id: made.id }, omit: customerOnly, include: { contacts: mainContact } }));
    });
  }

  /** Suppliers from an uploaded file: a name already known is left out; the rest are added together, or none are. */
  async importMany(user: SessionUser, input: SupplierImport): Promise<ImportResult> {
    const known = new Set(
      (await this.prisma.db.party.findMany({ where: { ...isSupplier, deletedAt: null }, select: { name: true } })).map((f) => f.name.trim().toLowerCase()),
    );
    const skipped: ImportResult["skipped"] = [];
    const fresh: SupplierInput[] = [];
    for (const f of input.factories) {
      const key = f.name.trim().toLowerCase();
      if (known.has(key)) {
        skipped.push({ name: f.name, reason: "already a supplier" });
        continue;
      }
      known.add(key);
      fresh.push({ ...f, ownerId: null });
    }
    const from = input.fileName ? ` from ${input.fileName}` : " from a file";
    await this.prisma.tx(async (tx) => {
      for (const f of fresh) {
        const row = await tx.party.create({ data: newSupplier({ ...this.fields(f), createdById: user.id }) });
        await this.setMainContact(tx, row.id, row.name, f);
        await this.audit.record(tx, { userId: user.id, action: "create", entityType: "supplier", entityId: row.id, summary: `Added supplier ${row.name}${from}` });
      }
    });
    return { added: fresh.length, skipped };
  }

  async update(user: SessionUser, id: string, input: SupplierInput) {
    const before = await this.get(id);
    await this.assertUniqueName(input.name, id);
    await this.assertOwner(input.ownerId);
    const ownerId = input.ownerId ?? null;
    // Renaming, or handing the supplier from one person to another, says why.
    const renamed = before.name !== input.name;
    const handedOver = before.ownerId !== null && before.ownerId !== ownerId;
    const reason = renamed || handedOver ? requireReason(input.reason, "supplierDetails", renamed ? "the supplier's name changes" : "another person looks after this supplier") : input.reason;
    return this.prisma.tx(async (tx) => {
      const saved = await tx.party.update({ where: { ...isSupplier, id }, data: this.fields(input), omit: customerOnly, include: { owner: ownerSelect } });
      await this.setMainContact(tx, id, saved.name, input);
      const f = withContact(await tx.party.findUniqueOrThrow({ where: { id }, omit: customerOnly, include: { owner: ownerSelect, contacts: mainContact } }));
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "supplier",
        entityId: id,
        summary: `Edited supplier ${f.name}`,
        oldValues: { name: before.name, contactPerson: before.contactPerson, phone: before.phone, wechat: before.wechat, email: before.email, address: before.address, bankDetails: before.bankDetails, lookedAfterBy: before.owner?.name ?? null },
        newValues: { name: f.name, contactPerson: f.contactPerson, phone: f.phone, wechat: f.wechat, email: f.email, address: f.address, bankDetails: f.bankDetails, lookedAfterBy: f.owner?.name ?? null },
        reason,
      });
      return f;
    });
  }

  /** Hidden from lists and pickers; its past prices stay on their deals. */
  async remove(user: SessionUser, id: string) {
    if (!can(user, "inquiries.updateAny")) throw new ForbiddenError("Only a manager can remove a supplier.");
    const f = await this.get(id);
    await this.prisma.tx(async (tx) => {
      await tx.party.update({ where: { ...isSupplier, id }, data: { deletedAt: new Date() } });
      await this.audit.record(tx, { userId: user.id, action: "delete", entityType: "supplier", entityId: id, summary: `Removed supplier ${f.name}` });
    });
  }
}
