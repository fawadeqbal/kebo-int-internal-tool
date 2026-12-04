import { Injectable } from "@nestjs/common";
import { fromDbDate, fromDbDateOrNull, toDbDate, toDbDateOrNull, type Prisma } from "@kebo/database";
import {
  CLAIM_STATUS_LABEL,
  DEFAULT_SAT_CHECKS,
  type ClaimStatus,
  type ClaimInput,
  type ClaimUpdateInput,
  type DeliveryAllGoodInput,
  type DeliveryInput,
  type SatAllPassedInput,
  type SatInput,
} from "@kebo/shared";
import { DomainError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { FlowService } from "./flow.service";

/** After shipping: the delivery, the site acceptance test and claims, and their one-tap shortcuts. */
@Injectable()
export class FlowDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly flow: FlowService,
  ) {}

  /** The order's delivery row: made with the first thing recorded, then changed (order_deliveries, owned here). */
  private async setDelivery(tx: Tx, orderId: string, data: Prisma.OrderDeliveryUncheckedUpdateInput) {
    await tx.orderDelivery.upsert({
      where: { orderId },
      create: { ...(data as Prisma.OrderDeliveryUncheckedCreateInput), orderId },
      update: data,
    });
  }

  /** A delivery day against the shipments: still on the way, or before the last one arrived (asked first). */
  private async deliverySeen(tx: Tx, orderId: string, deliveredOn: string | null): Promise<string[]> {
    if (!deliveredOn) return [];
    const ships = await tx.shipment.findMany({ where: { orderId }, select: { arrivedOn: true, departedOn: true, eta: true } });
    const arrived = ships.map((x) => fromDbDateOrNull(x.arrivedOn)).filter((x): x is string => !!x).sort();
    if (ships.length && arrived.length < ships.length) {
      const eta = ships.map((x) => fromDbDateOrNull(x.eta)).filter((x): x is string => !!x).sort().at(-1);
      return [`Delivered on ${deliveredOn}, but the shipment has not arrived yet${eta ? ` (expected ${eta})` : ""}.`];
    }
    if (arrived.length && deliveredOn < arrived.at(-1)!) return [`Delivered on ${deliveredOn}, before the shipment arrived on ${arrived.at(-1)}.`];
    return [];
  }

  async saveDelivery(user: SessionUser, id: string, input: DeliveryInput) {
    await this.flow.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const today = this.clock.today();
    if ((input.deliveredOn && input.deliveredOn > today) || (input.satDoneOn && input.satDoneOn > today))
      throw new DomainError("A date that has happened cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      if (input.satEngineerId && !(await tx.user.findFirst({ where: { id: input.satEngineerId, isActive: true } })))
        throw new DomainError("Choose an active person as the engineer.");
      const was = await tx.orderDelivery.findUnique({ where: { orderId: id } });
      const delivered = input.deliveredOn !== undefined ? input.deliveredOn : fromDbDateOrNull(was?.deliveredOn);
      const satDone = input.satDoneOn !== undefined ? input.satDoneOn : fromDbDateOrNull(was?.satDoneOn);
      if (satDone && !delivered) throw new DomainError("Record the delivery before signing off the SAT.");
      // Delivered while the goods are, by the shipments, still on the way (or before they arrived): ask first.
      const went = this.flow.checked(
        await this.deliverySeen(tx, id, input.deliveredOn && input.deliveredOn !== fromDbDateOrNull(was?.deliveredOn) ? input.deliveredOn : null),
        input,
      );
      if (satDone && delivered && satDone < delivered) throw new DomainError("The SAT cannot be signed off before the delivery.");
      if (satDone && input.satDoneOn) {
        const failed = await tx.satCheck.count({ where: { orderId: id, result: { in: ["fail", "pending"] } } });
        if (failed) throw new DomainError("Every SAT point must pass (or be N/A) before signing off.");
      }
      const data: Prisma.OrderDeliveryUncheckedUpdateInput = {};
      if (input.deliveredOn !== undefined) data.deliveredOn = toDbDateOrNull(input.deliveredOn);
      if (input.deliveryNote !== undefined) data.note = input.deliveryNote;
      if (input.deliveryReceivedBy !== undefined) data.receivedBy = input.deliveryReceivedBy;
      if (input.satEngineerId !== undefined) data.satEngineerId = input.satEngineerId;
      if (input.satPlannedOn !== undefined) data.satPlannedOn = toDbDateOrNull(input.satPlannedOn);
      if (input.satDoneOn !== undefined) data.satDoneOn = toDbDateOrNull(input.satDoneOn);
      if (input.satSignedBy !== undefined) data.satSignedBy = input.satSignedBy;
      if (input.installedOn !== undefined) data.installedOn = toDbDateOrNull(input.installedOn);
      if (input.warrantyMonths !== undefined) data.warrantyMonths = input.warrantyMonths;
      await this.setDelivery(tx, id, data);
      const what = input.satDoneOn
        ? "SAT signed off"
        : input.deliveredOn
          ? `delivered on ${input.deliveredOn}`
          : "delivery and SAT details changed";
      await this.flow.log(
        tx,
        user,
        id,
        "delivery",
        `${o.refNo}: ${what}${went}`,
        { deliveredOn: fromDbDateOrNull(was?.deliveredOn), satDoneOn: fromDbDateOrNull(was?.satDoneOn) },
        input,
      );
    });
    return this.flow.get(user, id);
  }

  async saveSat(user: SessionUser, id: string, input: SatInput) {
    await this.flow.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      const signed = (await tx.orderDelivery.findUnique({ where: { orderId: id }, select: { satDoneOn: true } }))?.satDoneOn;
      if (signed && input.checks.some((c) => c.result === "fail" || c.result === "pending"))
        throw new DomainError("The SAT is signed off. Clear the sign-off date before reopening a point.");
      const existing = await tx.satCheck.findMany({ where: { orderId: id } });
      await this.replaceList(
        tx,
        existing.map((e) => e.id),
        input.checks,
        (c, i) => ({ item: c.item, result: c.result, note: c.note, sortOrder: i }),
        {
          remove: (ids) => tx.satCheck.deleteMany({ where: { id: { in: ids }, orderId: id } }),
          update: (rowId, data) => tx.satCheck.update({ where: { id: rowId }, data }),
          create: (data) => tx.satCheck.create({ data: { ...data, orderId: id } }),
        },
        "SAT point",
      );
      const passed = input.checks.filter((c) => c.result === "pass").length;
      await this.flow.log(tx, user, id, "sat", `${o.refNo}: SAT points saved (${passed} of ${input.checks.length} passed)`, undefined, input);
    });
    return this.flow.get(user, id);
  }

  async addClaim(user: SessionUser, id: string, input: ClaimInput) {
    await this.flow.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    if (input.openedOn && input.openedOn > this.clock.today()) throw new DomainError("The date cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      await tx.orderClaim.create({
        data: {
          orderId: id,
          title: input.title,
          detail: input.detail,
          openedOn: toDbDate(input.openedOn ?? this.clock.today()),
          amount: input.amount ?? null,
          currency: input.amount !== null && input.amount !== undefined ? o.currency : null,
          bearer: input.bearer ?? null,
        },
      });
      await this.flow.log(tx, user, id, "claim", `${o.refNo}: claim opened: ${input.title}`, undefined, input);
    });
    return this.flow.get(user, id);
  }

  async updateClaim(user: SessionUser, claimId: string, input: ClaimUpdateInput) {
    await this.flow.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const orderId = await this.flow.orderOf("orderClaim", claimId);
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, orderId);
      const before = await tx.orderClaim.findUniqueOrThrow({ where: { id: claimId } });
      const status = input.status ?? (before.status as ClaimStatus);
      const closing = (status === "resolved" || status === "rejected") && before.status !== status;
      const resolution = input.resolution !== undefined ? input.resolution : before.resolution;
      if (closing && !resolution) throw new DomainError("Say how the claim was settled.");
      const resolvedOn =
        input.resolvedOn !== undefined
          ? input.resolvedOn
          : closing
            ? this.clock.today()
            : status === "open" || status === "with_supplier"
              ? null
              : fromDbDateOrNull(before.resolvedOn);
      if (resolvedOn && resolvedOn < fromDbDate(before.openedOn)) throw new DomainError("A claim cannot be settled before it was opened.");
      await tx.orderClaim.update({
        where: { id: claimId },
        data: {
          ...(input.title !== undefined && { title: input.title }),
          ...(input.detail !== undefined && { detail: input.detail }),
          ...(input.amount !== undefined && { amount: input.amount, currency: input.amount === null ? null : (before.currency ?? o.currency) }),
          ...(input.bearer !== undefined && { bearer: input.bearer }),
          status,
          resolution,
          resolvedOn: toDbDateOrNull(resolvedOn),
        },
      });
      await this.flow.log(
        tx,
        user,
        orderId,
        "claim",
        `${o.refNo}: claim "${before.title}" ${CLAIM_STATUS_LABEL[status].toLowerCase()}`,
        { status: before.status },
        input,
      );
    });
    return this.flow.get(user, orderId);
  }
  /* ---------------------------------------------------------------- one tap */

  /**
   * POST /orders/:id/delivery/all-good — "All delivered OK": every goods line
   * delivered in full and in good condition, and the delivery dated (today
   * unless a day is sent; a date already recorded stays). One history entry.
   */
  async deliveryAllGood(user: SessionUser, id: string, input: DeliveryAllGoodInput) {
    await this.flow.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const on = input.deliveredOn ?? this.clock.today();
    if (on > this.clock.today()) throw new DomainError("A date that has happened cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      const lines = await tx.orderLine.findMany({ where: { orderId: id, type: "goods" }, select: { id: true, quantity: true } });
      for (const l of lines)
        await tx.orderLine.update({ where: { id: l.id }, data: { deliveredQty: l.quantity, deliveredCondition: "good" } });
      const was = await tx.orderDelivery.findUnique({ where: { orderId: id } });
      const deliveredOn = fromDbDateOrNull(was?.deliveredOn) ?? on;
      // Delivered before the shipment arrived (or while it is still on the way): asked first, as Delivery's own save does.
      const went = this.flow.checked(await this.deliverySeen(tx, id, was ? null : deliveredOn), input);
      await this.setDelivery(tx, id, { deliveredOn: toDbDate(deliveredOn) });
      await this.flow.log(
        tx,
        user,
        id,
        "delivery",
        `${o.refNo}: all delivered in good condition on ${deliveredOn} (${lines.length} item${lines.length === 1 ? "" : "s"})${went}`,
        { deliveredOn: fromDbDateOrNull(was?.deliveredOn) },
        { deliveredOn, condition: "good", lines: lines.length, allGood: true },
      );
    });
    return this.flow.get(user, id);
  }

  /**
   * POST /orders/:id/sat/all-passed — "All passed": every SAT point not marked
   * N/A passes (none yet: the usual points, passed) and the SAT is signed off
   * (today unless a day is sent) by the person named. Needs the delivery.
   */
  async satAllPassed(user: SessionUser, id: string, input: SatAllPassedInput) {
    await this.flow.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const on = input.satDoneOn ?? this.clock.today();
    if (on > this.clock.today()) throw new DomainError("A date that has happened cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      const was = await tx.orderDelivery.findUnique({ where: { orderId: id } });
      const delivered = fromDbDateOrNull(was?.deliveredOn);
      if (!delivered) throw new DomainError("Record the delivery before signing off the SAT.");
      if (on < delivered) throw new DomainError("The SAT cannot be signed off before the delivery.");
      const checks = await tx.satCheck.findMany({ where: { orderId: id } });
      if (checks.length)
        await tx.satCheck.updateMany({ where: { orderId: id, result: { in: ["pending", "fail"] } }, data: { result: "pass" } });
      else
        await tx.satCheck.createMany({
          data: DEFAULT_SAT_CHECKS.map((item, i) => ({ orderId: id, item, result: "pass" as const, sortOrder: i })),
        });
      const signedBy = input.satSignedBy !== undefined ? input.satSignedBy : (was?.satSignedBy ?? null);
      await this.setDelivery(tx, id, { satDoneOn: toDbDate(on), satSignedBy: signedBy });
      const points = checks.length || DEFAULT_SAT_CHECKS.length;
      await this.flow.log(
        tx,
        user,
        id,
        "sat",
        `${o.refNo}: SAT all passed (${points} point${points === 1 ? "" : "s"}), signed off on ${on}${signedBy ? ` by ${signedBy}` : ""}`,
        { satDoneOn: fromDbDateOrNull(was?.satDoneOn), satSignedBy: was?.satSignedBy ?? null },
        { satDoneOn: on, satSignedBy: signedBy, allPassed: true },
      );
    });
    return this.flow.get(user, id);
  }

  /** Keeps rows sent with their id (changed), adds the rest, removes the ones not sent. */
  private async replaceList<I extends { id: string | null }, D>(
    _tx: Tx,
    existingIds: string[],
    items: I[],
    data: (item: I, index: number) => D,
    ops: {
      remove: (ids: string[]) => Promise<unknown>;
      update: (id: string, d: D) => Promise<unknown>;
      create: (d: D) => Promise<unknown>;
    },
    what: string,
  ) {
    for (const item of items)
      if (item.id && !existingIds.includes(item.id))
        throw new DomainError(`That ${what} is not on this order any more. Reload and try again.`);
    const keep = new Set(items.map((i) => i.id).filter(Boolean) as string[]);
    const gone = existingIds.filter((x) => !keep.has(x));
    if (gone.length) await ops.remove(gone);
    for (const [i, item] of items.entries()) {
      if (item.id) await ops.update(item.id, data(item, i));
      else await ops.create(data(item, i));
    }
  }
}
