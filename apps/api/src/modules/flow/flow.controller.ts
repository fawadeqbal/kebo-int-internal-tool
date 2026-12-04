import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import {
  BANK_STEP_KINDS,
  bankContractInput,
  bankStepInput,
  claimInput,
  claimUpdateInput,
  deliveryAllGoodInput,
  deliveryInput,
  satAllPassedInput,
  supplierOrderInput,
  supplierRequestsInput,
  supplierRequestUpdateInput,
  orderDocumentInput,
  orderDocumentUpdateInput,
  paymentRouteInput,
  satInput,
  sendPurchaseOrderInput,
  supplierTermsInput,
  type SupplierTermsInput,
  shipmentInput,
  shipmentUpdateInput,
  type BankContractInput,
  type BankStepInput,
  type BankStepKind,
  type ClaimInput,
  type ClaimUpdateInput,
  type DeliveryAllGoodInput,
  type DeliveryInput,
  type SatAllPassedInput,
  type SupplierOrderInput,
  type SupplierRequestsInput,
  type SupplierRequestUpdateInput,
  type OrderDocumentInput,
  type OrderDocumentUpdateInput,
  type PaymentRouteInput,
  type SatInput,
  type SendPurchaseOrderInput,
  type ShipmentInput,
  type ShipmentUpdateInput,
} from "@kebo/shared";
import { Validate } from "../../common/http/zod.pipe";
import { CurrentUser, RequireFeature, RequirePermissions, SignedIn } from "../../common/auth/decorators";
import type { SessionUser } from "../../common/auth/session-user";
import { FlowService } from "./flow.service";
import { FlowSupplierOrdersService } from "./supplier-orders.service";
import { FlowShipmentsService } from "./shipments.service";
import { FlowDocumentsService } from "./flow-documents.service";
import { FlowDeliveryService } from "./delivery.service";
import { SupplierRequestsService } from "./supplier-requests.service";

const uuid = new ParseUUIDPipe();
const stepParam = Validate(z.enum(BANK_STEP_KINDS));

/**
 * The order after the customer accepts. Every change answers with the whole
 * flow again (GET /orders/:id/flow), so a screen redraws from one reply.
 */
@ApiTags("order flow")
@Controller("orders")
export class OrderFlowController {
  constructor(
    private readonly flow: FlowService,
    private readonly supplierOrders: FlowSupplierOrdersService,
    private readonly shipments: FlowShipmentsService,
    private readonly documents: FlowDocumentsService,
    private readonly deliveries: FlowDeliveryService,
  ) {}

  /** The steps (payment → supplier → production → shipping → documents & bank → delivery & SAT) and each module's data. */
  @SignedIn("anyone signed in to the company")
  @Get(":id/flow")
  get(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.flow.get(user, id);
  }

  /**
   * What a step's row fills in from earlier orders and the quote (nothing is saved): the forwarder of the last
   * order on this route, the banks of this customer's last LC, the quote's lead time and the supplier's price basis.
   */
  @SignedIn("checked inside: sourcing.manage")
  @Get(":id/defaults")
  defaults(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.flow.defaults(user, id);
  }

  /** { route: informal | bank_contract | letter_of_credit | null } */
  @Patch(":id/route")
  @RequirePermissions("orders.update")
  route(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(paymentRouteInput)) body: PaymentRouteInput) {
    return this.flow.setRoute(user, id, body);
  }

  @Put(":id/bank-contract")
  @RequirePermissions("orders.update")
  @RequireFeature("bank_contracts")
  bankContract(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(bankContractInput)) body: BankContractInput) {
    return this.flow.saveBankContract(user, id, body);
  }

  /** { supplierOrderedOn } — when we ordered from the supplier (empty: not yet). */
  @Patch(":id/supplier-order")
  @RequirePermissions("orders.update")
  supplierOrder(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(supplierOrderInput)) body: SupplierOrderInput) {
    return this.supplierOrders.setSupplierOrder(user, id, body);
  }

  /** The order's purchase orders: one per supplier on its lines, with its number and whether it was sent. */
  @SignedIn("checked inside: sourcing.manage")
  @Get(":id/purchase-orders")
  purchaseOrders(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.supplierOrders.purchaseOrders(user, id);
  }

  /** { sentOn, supplierRef?, how?, reason? } — send one purchase order (before the deposit is verified: with a reason). */
  @Post(":id/purchase-orders/:poId/send")
  @HttpCode(200)
  @RequirePermissions("orders.update")
  sendPurchaseOrder(
    @CurrentUser() user: SessionUser,
    @Param("id", uuid) id: string,
    @Param("poId", uuid) poId: string,
    @Body(Validate(sendPurchaseOrderInput)) body: SendPurchaseOrderInput,
  ) {
    return this.supplierOrders.sendPurchaseOrder(user, id, poId, body);
  }

  /** What was agreed with the purchase order's supplier (design "terms that travel"): a change from its offer asks why once sent. */
  @SignedIn("checked inside: orders.update")
  @Patch(":id/purchase-orders/:poId/terms")
  supplierTerms(
    @CurrentUser() user: SessionUser,
    @Param("id", uuid) id: string,
    @Param("poId", uuid) poId: string,
    @Body(Validate(supplierTermsInput)) body: SupplierTermsInput,
  ) {
    return this.supplierOrders.setSupplierTerms(user, id, poId, body);
  }

  @Post(":id/shipments")
  @RequirePermissions("shipping.manage")
  @RequireFeature("shipping")
  addShipment(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(shipmentInput)) body: ShipmentInput) {
    return this.shipments.addShipment(user, id, body);
  }

  /** One paper of the document set: { kind, status, number?, issuedOn?, shipmentId?, attachmentId?, title?, note? }. */
  @Post(":id/document-set")
  @RequirePermissions("documents.manage")
  @RequireFeature("bank_documents")
  addDocument(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(orderDocumentInput)) body: OrderDocumentInput) {
    return this.documents.addDocument(user, id, body);
  }

  /** { doneOn, courier?, reference?, note? } — a step of the documents' trip through the banks. */
  @Put(":id/bank-steps/:step")
  @RequirePermissions("documents.manage")
  @RequireFeature("bank_documents")
  bankStep(
    @CurrentUser() user: SessionUser,
    @Param("id", uuid) id: string,
    @Param("step", stepParam) step: BankStepKind,
    @Body(Validate(bankStepInput)) body: BankStepInput,
  ) {
    return this.flow.setBankStep(user, id, step, body);
  }

  @Delete(":id/bank-steps/:step")
  @HttpCode(200)
  @RequirePermissions("documents.manage")
  @RequireFeature("bank_documents")
  clearBankStep(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Param("step", stepParam) step: BankStepKind) {
    return this.flow.clearBankStep(user, id, step);
  }

  /** Delivery date and condition, the SAT engineer, dates and who signed. Only the fields sent change. */
  @Patch(":id/delivery")
  @RequirePermissions("delivery.manage")
  @RequireFeature("delivery_sat")
  delivery(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(deliveryInput)) body: DeliveryInput) {
    return this.deliveries.saveDelivery(user, id, body);
  }

  /** { deliveredOn? } — "All delivered OK": every goods line in full and in good condition (today unless a day is sent). */
  @Post(":id/delivery/all-good")
  @HttpCode(200)
  @RequirePermissions("delivery.manage")
  @RequireFeature("delivery_sat")
  deliveryAllGood(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(deliveryAllGoodInput)) body: DeliveryAllGoodInput) {
    return this.deliveries.deliveryAllGood(user, id, body);
  }

  /** { satDoneOn?, satSignedBy? } — "All passed": every open SAT point passes and the SAT is signed off. */
  @Post(":id/sat/all-passed")
  @HttpCode(200)
  @RequirePermissions("delivery.manage")
  @RequireFeature("delivery_sat")
  satAllPassed(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(satAllPassedInput)) body: SatAllPassedInput) {
    return this.deliveries.satAllPassed(user, id, body);
  }

  /** { checks: [{ id?, item, result, note? }] } — every SAT point, in order. */
  @Put(":id/sat")
  @RequirePermissions("delivery.manage")
  @RequireFeature("delivery_sat")
  sat(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(satInput)) body: SatInput) {
    return this.deliveries.saveSat(user, id, body);
  }

  @Post(":id/claims")
  @RequirePermissions("delivery.manage")
  @RequireFeature("delivery_sat")
  addClaim(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(claimInput)) body: ClaimInput) {
    return this.deliveries.addClaim(user, id, body);
  }
}

@ApiTags("order flow")
@Controller("shipments")
export class ShipmentsController {
  constructor(private readonly shipments: FlowShipmentsService) {}

  @Patch(":id")
  @RequirePermissions("shipping.manage")
  @RequireFeature("shipping")
  update(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(shipmentUpdateInput)) body: ShipmentUpdateInput) {
    return this.shipments.updateShipment(user, id, body);
  }

  @Delete(":id")
  @HttpCode(200)
  @RequirePermissions("shipping.manage")
  @RequireFeature("shipping")
  remove(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.shipments.removeShipment(user, id);
  }
}

@ApiTags("order flow")
@Controller("order-documents")
export class OrderDocumentsController {
  constructor(private readonly documents: FlowDocumentsService) {}

  @Patch(":id")
  @RequirePermissions("documents.manage")
  @RequireFeature("bank_documents")
  update(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(orderDocumentUpdateInput)) body: OrderDocumentUpdateInput) {
    return this.documents.updateDocument(user, id, body);
  }

  @Delete(":id")
  @HttpCode(200)
  @RequirePermissions("documents.manage")
  @RequireFeature("bank_documents")
  remove(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.documents.removeDocument(user, id);
  }
}

@ApiTags("order flow")
@Controller("claims")
export class ClaimsController {
  constructor(private readonly deliveries: FlowDeliveryService) {}

  /** { title?, detail?, status?, resolution?, resolvedOn? } — closing a claim asks how it was settled. */
  @Patch(":id")
  @RequirePermissions("delivery.manage")
  @RequireFeature("delivery_sat")
  update(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(claimUpdateInput)) body: ClaimUpdateInput) {
    return this.deliveries.updateClaim(user, id, body);
  }
}

@ApiTags("sourcing")
@Controller()
export class SupplierRequestsController {
  constructor(private readonly requests: SupplierRequestsService) {}

  /** The suppliers asked for a price on this inquiry, and who answered. */
  @Get("inquiries/:id/supplier-requests")
  @RequirePermissions("sourcing.manage")
  @RequireFeature("supplier_requests")
  list(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.requests.list(user, id);
  }

  /** { supplierIds, sentOn?, replyBy?, note? } — send the spec to these suppliers. */
  @Post("inquiries/:id/supplier-requests")
  @RequirePermissions("sourcing.manage")
  @RequireFeature("supplier_requests")
  ask(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(supplierRequestsInput)) body: SupplierRequestsInput) {
    return this.requests.ask(user, id, body);
  }

  @Patch("supplier-requests/:id")
  @RequirePermissions("sourcing.manage")
  @RequireFeature("supplier_requests")
  update(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string, @Body(Validate(supplierRequestUpdateInput)) body: SupplierRequestUpdateInput) {
    return this.requests.update(user, id, body);
  }

  @Delete("supplier-requests/:id")
  @HttpCode(200)
  @RequirePermissions("sourcing.manage")
  @RequireFeature("supplier_requests")
  remove(@CurrentUser() user: SessionUser, @Param("id", uuid) id: string) {
    return this.requests.remove(user, id);
  }
}

@ApiTags("order flow")
@Controller("order-board")
export class OrderBoardController {
  constructor(private readonly flow: FlowService) {}

  /** ?mine=true — each open order's current step, for the board's columns. */
  @SignedIn("anyone signed in to the company")
  @Get()
  @RequireFeature("orders_board")
  board(@CurrentUser() user: SessionUser, @Query(Validate(z.object({ mine: z.enum(["true", "false"]).optional() }))) q: { mine?: "true" | "false" }) {
    return this.flow.board(user, q.mine === "true");
  }
}
