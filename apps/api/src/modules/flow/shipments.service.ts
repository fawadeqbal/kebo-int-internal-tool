import { Injectable } from "@nestjs/common";
import { fromDbDateOrNull, toDbDate, toDbDateOrNull, type Prisma } from "@kebo/database";
import {
  portsOf,
  type ShipmentStatus,
  type ShipmentInput,
  type ShipmentUpdateInput,
  shipmentLeft,
} from "@kebo/shared";
import { daysBetween, DomainError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { OrdersService } from "../orders/orders.service";
import type { DomainEvent } from "../../common/events/event-bus";
import { ShipmentCosts } from "../money/shipment-costs.service";
import { FlowService } from "./flow.service";

/** An order's shipments: added, changed, removed, and what each one moving means for the order. */
@Injectable()
export class FlowShipmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly orders: OrdersService,
    private readonly shipmentCosts: ShipmentCosts,
    private readonly flow: FlowService,
  ) {}

  /** A shipment's dates against each other and the order's ship-by date. */
  private shipmentSeen(
    next: { departedOn?: string | null; arrivedOn?: string | null; clearedOn?: string | null },
    shipBy: string | null,
    changed: { departedOn: boolean; arrivedOn: boolean; clearedOn?: boolean },
  ): string[] {
    const seen: string[] = [];
    if ((changed.arrivedOn || changed.departedOn) && next.arrivedOn && next.departedOn && next.arrivedOn < next.departedOn)
      seen.push(`It arrived on ${next.arrivedOn}, before it sailed on ${next.departedOn}.`);
    // Customs clear goods that have come in (review 24 Nov: cleared before it arrived, and before it sailed, was kept).
    const came = next.arrivedOn ?? next.departedOn;
    if ((changed.clearedOn || changed.arrivedOn || changed.departedOn) && next.clearedOn && came && next.clearedOn < came)
      seen.push(`Customs cleared it on ${next.clearedOn}, before it ${next.arrivedOn ? "arrived" : "sailed"} on ${came}.`);
    if (changed.departedOn && next.departedOn && shipBy && next.departedOn > shipBy) {
      const days = daysBetween(shipBy, next.departedOn);
      seen.push(`It sails ${days} day${days === 1 ? "" : "s"} after the ship-by date (${shipBy}).`);
    }
    return seen;
  }

  /** A shipment's days that record what happened (loaded, left, arrived, cleared) are not in the future; ETD and ETA are plans. */
  private happened(input: { loadedOn?: string | null; departedOn?: string | null; arrivedOn?: string | null; clearedOn?: string | null }) {
    const today = this.clock.today();
    for (const k of ["loadedOn", "departedOn", "arrivedOn", "clearedOn"] as const)
      if (input[k] && input[k]! > today) throw new DomainError("A date that has happened cannot be in the future: use ETD or ETA for a plan.");
  }

  async addShipment(user: SessionUser, id: string, input: ShipmentInput) {
    await this.flow.must(user, "shipping.manage", "shipping", "manage shipping");
    this.happened(input);
    const event = await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      // Ports not sent: from the order's terms (E/F terms load at the Incoterm place, C/D terms discharge there).
      const ports = portsOf(o);
      const order = await tx.order.findUniqueOrThrow({ where: { id }, select: { shipBy: true } });
      const went = this.flow.checked(this.shipmentSeen(input, fromDbDateOrNull(order.shipBy), { departedOn: !!input.departedOn, arrivedOn: !!input.arrivedOn, clearedOn: !!input.clearedOn }), input);
      const s = await tx.shipment.create({
        data: {
          orderId: id,
          ...this.shipmentData(input),
          portOfLoading: input.portOfLoading === undefined ? ports.portOfLoading : input.portOfLoading,
          portOfDischarge: input.portOfDischarge === undefined ? ports.portOfDischarge : input.portOfDischarge,
        },
      });
      await this.flow.log(
        tx,
        user,
        id,
        "shipment",
        `${o.refNo}: shipment added (${input.mode}${input.blNo ? `, B/L ${input.blNo}` : ""})${went}`,
        undefined,
        { shipmentId: s.id, ...input },
      );
      await this.shipmentCosts.sync(tx, user, o);
      return this.shipped(tx, user, id, s.id, input.status, input.departedOn);
    });
    await this.orders.announce(event);
    return this.flow.get(user, id);
  }

  async updateShipment(user: SessionUser, shipmentId: string, input: ShipmentUpdateInput) {
    this.happened(input);
    await this.flow.must(user, "shipping.manage", "shipping", "manage shipping");
    const orderId = await this.flow.orderOf("shipment", shipmentId);
    const event = await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, orderId);
      const before = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
      const next = { etd: fromDbDateOrNull(before.etd), eta: fromDbDateOrNull(before.eta), ...input };
      if (next.etd && next.eta && next.eta < next.etd)
        throw new DomainError("The arrival date (ETA) cannot be before the departure date (ETD).");
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { shipBy: true } });
      const was = { departedOn: fromDbDateOrNull(before.departedOn), arrivedOn: fromDbDateOrNull(before.arrivedOn), clearedOn: fromDbDateOrNull(before.clearedOn) };
      const went = this.flow.checked(
        this.shipmentSeen({ ...was, ...input }, fromDbDateOrNull(order.shipBy), {
          departedOn: input.departedOn !== undefined && input.departedOn !== was.departedOn,
          arrivedOn: input.arrivedOn !== undefined && input.arrivedOn !== was.arrivedOn,
          clearedOn: input.clearedOn !== undefined && input.clearedOn !== was.clearedOn,
        }),
        input,
      );
      await tx.shipment.update({ where: { id: shipmentId }, data: this.shipmentData(input) });
      await this.flow.log(
        tx,
        user,
        orderId,
        "shipment",
        `${o.refNo}: shipment changed${input.status ? ` (${input.status})` : ""}${went}`,
        { status: before.status, blNo: before.blNo },
        input,
      );
      await this.shipmentCosts.sync(tx, user, o);
      return this.shipped(
        tx,
        user,
        orderId,
        shipmentId,
        input.status ?? before.status,
        input.departedOn !== undefined ? input.departedOn : fromDbDateOrNull(before.departedOn),
      );
    });
    await this.orders.announce(event);
    return this.flow.get(user, orderId);
  }

  async removeShipment(user: SessionUser, shipmentId: string) {
    await this.flow.must(user, "shipping.manage", "shipping", "manage shipping");
    const orderId = await this.flow.orderOf("shipment", shipmentId);
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, orderId);
      const before = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
      await tx.shipment.delete({ where: { id: shipmentId } });
      await this.flow.log(
        tx,
        user,
        orderId,
        "shipment",
        `${o.refNo}: shipment removed${before.blNo ? ` (B/L ${before.blNo})` : ""}`,
        before,
        undefined,
      );
      await this.shipmentCosts.sync(tx, user, o);
    });
    return this.flow.get(user, orderId);
  }

  /**
   * A shipment that has left moves the order to Shipped (nothing is copied: the date and B/L stay on the
   * shipment). Left without a date while no shipment of the order has one: it left today.
   */
  private async shipped(
    tx: Tx,
    user: SessionUser,
    orderId: string,
    shipmentId: string,
    status: ShipmentStatus,
    departedOn: string | null | undefined,
  ): Promise<DomainEvent | null> {
    if (!shipmentLeft(status)) return null;
    if (!departedOn && !(await tx.shipment.findFirst({ where: { orderId, departedOn: { not: null } }, select: { id: true } })))
      await tx.shipment.update({ where: { id: shipmentId }, data: { departedOn: toDbDate(this.clock.today()) } });
    return this.orders.followFlow(tx, user, orderId, "shipped", "a shipment left");
  }

  private shipmentData(input: Partial<ShipmentInput>) {
    const d: Prisma.ShipmentUncheckedUpdateInput = {};
    for (const k of [
      "mode",
      "status",
      "forwarder",
      "bookingNo",
      "blNo",
      "vessel",
      "portOfLoading",
      "portOfDischarge",
      "containerNo",
      "containerType",
      "sealNo",
      "vgmKg",
      "note",
      "forwarderContact",
      "forwarderPhone",
      "customsBroker",
      "trackingNo",
      "freightAmount",
      "freightCurrency",
      "insurer",
      "insurancePolicyNo",
      "freightTerms",
      "insuredValue",
      "insurancePremium",
      "insuranceCurrency",
      "customsDeclarationNo",
    ] as const) {
      if (input[k] !== undefined) (d as Record<string, unknown>)[k] = input[k];
    }
    for (const k of ["loadedOn", "etd", "eta", "departedOn", "arrivedOn", "clearedOn"] as const) if (input[k] !== undefined) d[k] = toDbDateOrNull(input[k]);
    return d as Prisma.ShipmentUncheckedCreateWithoutOrderInput;
  }
}
