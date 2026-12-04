import { Injectable } from "@nestjs/common";
import { fromDbDateOrNull, toDbDateOrNull, type Prisma } from "@kebo/database";
import {
  ORDER_DOCUMENT_LABEL,
  appMakesDocument,
  type OrderDocumentInput,
  type OrderDocumentKind,
  type OrderDocumentUpdateInput,
} from "@kebo/shared";
import { DomainError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import type { SessionUser } from "../../common/auth/session-user";
import { onPrimaryShipment, SHIPMENT_ORDER } from "../orders/shipment-facts";
import { addDocument, changeDocument, removeDocument } from "../documents/api";
import { madeByTheApp } from "./flow-facts";
import { FlowService } from "./flow.service";

/** An order's document set: each paper recorded, changed or removed, with its shipment and file. */
@Injectable()
export class FlowDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flow: FlowService,
  ) {}

  private async checkDocumentLinks(
    tx: Tx,
    order: { id: string; inquiryId: string },
    shipmentId: string | null | undefined,
    attachmentId: string | null | undefined,
  ) {
    if (shipmentId && !(await tx.shipment.findFirst({ where: { id: shipmentId, orderId: order.id } })))
      throw new DomainError("That shipment is not on this order.");
    if (attachmentId) {
      const a = await tx.attachment.findFirst({ where: { id: attachmentId, inquiryId: order.inquiryId, deletedAt: null } });
      if (!a) throw new DomainError("That file is not on this deal. Upload it to the deal's files first.");
      if (a.supplierQuoteId) throw new DomainError("That file is a supplier offer's evidence; upload the document itself.");
    }
  }

  /**
   * A B/L or AWB row prints its shipment's number (that row's shipment, else Shipment 1): a number sent
   * with it is saved on the shipment when that has none yet; another number is changed on the shipment.
   * The row itself keeps none.
   */
  private async blOnShipment(
    tx: Tx,
    o: Awaited<ReturnType<FlowService["lockOrder"]>>,
    kind: OrderDocumentKind,
    shipmentId: string | null,
    number: string | null | undefined,
  ) {
    if ((kind !== "bill_of_lading" && kind !== "airway_bill") || !number) return;
    const s = shipmentId
      ? await tx.shipment.findFirstOrThrow({ where: { id: shipmentId, orderId: o.id } })
      : await tx.shipment.findFirst({ where: { orderId: o.id }, orderBy: SHIPMENT_ORDER });
    if (s?.blNo === number) return;
    if (s?.blNo)
      throw new DomainError(
        `The ${kind === "airway_bill" ? "AWB" : "B/L"} number is the shipment's (${s.blNo}): change it on the shipment, and this document prints it.`,
      );
    if (s) await tx.shipment.update({ where: { id: s.id }, data: { blNo: number } });
    else await onPrimaryShipment(tx, o, { blNo: number });
  }

  async addDocument(user: SessionUser, id: string, input: OrderDocumentInput) {
    await this.flow.must(user, "documents.manage", "bank_documents", "manage the documents");
    if (appMakesDocument(input.kind)) throw new DomainError(madeByTheApp(input.kind));
    if (input.kind === "other" && !input.title) throw new DomainError("Say what the document is.");
    if (input.status === "elsewhere" && !input.keptWhere) throw new DomainError("Say where it is kept, so anyone can find it.");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
      await this.checkDocumentLinks(tx, o, input.shipmentId, input.attachmentId);
      const bl = input.kind === "bill_of_lading" || input.kind === "airway_bill";
      await this.blOnShipment(tx, o, input.kind, input.shipmentId ?? null, input.number);
      await addDocument(tx, {
          orderId: id,
          kind: input.kind,
          title: input.title,
          number: bl ? null : input.number,
          issuedOn: toDbDateOrNull(input.issuedOn),
          status: input.status,
          shipmentId: input.shipmentId,
          attachmentId: input.attachmentId,
          note: input.note,
          keptWhere: input.status === "elsewhere" ? input.keptWhere : null,
      });
      await this.flow.log(
        tx,
        user,
        id,
        "document",
        `${o.refNo}: ${ORDER_DOCUMENT_LABEL[input.kind]} recorded (${input.status})`,
        undefined,
        input,
      );
    });
    return this.flow.get(user, id);
  }

  async updateDocument(user: SessionUser, docId: string, input: OrderDocumentUpdateInput) {
    await this.flow.must(user, "documents.manage", "bank_documents", "manage the documents");
    const orderId = await this.flow.orderOf("orderDocument", docId);
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, orderId);
      await this.checkDocumentLinks(tx, o, input.shipmentId, input.attachmentId);
      const before = await tx.orderDocument.findUniqueOrThrow({ where: { id: docId } });
      // The app's own papers: their number and state are the paper's; only a file (a signed copy) or a note is added.
      if (
        appMakesDocument(before.kind) &&
        ((input.number !== undefined && input.number !== before.number) ||
          (input.status !== undefined && input.status !== before.status) ||
          (input.title !== undefined && input.title !== before.title) ||
          (input.issuedOn !== undefined && input.issuedOn !== fromDbDateOrNull(before.issuedOn)) ||
          (input.keptWhere !== undefined && input.keptWhere !== before.keptWhere))
      )
        throw new DomainError(madeByTheApp(before.kind));
      const status = input.status ?? before.status;
      if (status === "elsewhere" && !(input.keptWhere !== undefined ? input.keptWhere : before.keptWhere))
        throw new DomainError("Say where it is kept, so anyone can find it.");
      const data: Prisma.OrderDocumentUncheckedUpdateInput = {};
      for (const k of ["title", "number", "status", "shipmentId", "attachmentId", "note", "keptWhere"] as const)
        if (input[k] !== undefined) (data as Record<string, unknown>)[k] = input[k];
      if (before.kind === "bill_of_lading" || before.kind === "airway_bill") {
        await this.blOnShipment(tx, o, before.kind, input.shipmentId !== undefined ? input.shipmentId : before.shipmentId, input.number);
        data.number = null;
      }
      if (input.issuedOn !== undefined) data.issuedOn = toDbDateOrNull(input.issuedOn);
      await changeDocument(tx, docId, data);
      await this.flow.log(
        tx,
        user,
        orderId,
        "document",
        `${o.refNo}: ${ORDER_DOCUMENT_LABEL[before.kind]} changed${input.status ? ` (${input.status})` : ""}`,
        { status: before.status, number: before.number },
        input,
      );
    });
    return this.flow.get(user, orderId);
  }

  async removeDocument(user: SessionUser, docId: string) {
    await this.flow.must(user, "documents.manage", "bank_documents", "manage the documents");
    const orderId = await this.flow.orderOf("orderDocument", docId);
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, orderId);
      const before = await tx.orderDocument.findUniqueOrThrow({ where: { id: docId } });
      await removeDocument(tx, docId);
      await this.flow.log(tx, user, orderId, "document", `${o.refNo}: ${ORDER_DOCUMENT_LABEL[before.kind]} removed`, before, undefined);
    });
    return this.flow.get(user, orderId);
  }
}
