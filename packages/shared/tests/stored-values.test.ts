import { describe, expect, it } from "vitest";
import {
  attachmentInput,
  ENUMS,
  expenseInput,
  orderFileAttachInput,
  orderTabPath,
  stageMoveInput,
  STEP_OF_ACTION,
  STORED,
  WRITES_NEW,
  claimUpdateInput,
  editCardLabel,
  followUpListQuery,
  FLOW_STEP_LABEL,
  LOST_REASON_LABEL,
  PLAN_FEATURES,
  PLAN_FEATURE_KEYS,
} from "../src";

/** R3c of the rename: the code says supplier and writes it, and that is all that is stored; old words still come
 *  from old phones and from history's saved JSON, so they are still read. */
describe("stored values: read both, write today's (R3b and later)", () => {
  it("is R3b or later: what is written is today's value", () => {
    expect(WRITES_NEW).toBe(true);
  });

  it("reads an old stored value as today's, and leaves every other value alone", () => {
    expect(STORED.bearer.read("factory")).toBe("supplier");
    expect(STORED.bearer.read("supplier")).toBe("supplier");
    expect(STORED.bearer.read("us")).toBe("us");
    expect(STORED.bearer.read(null)).toBeNull();
    expect(STORED.attachmentKind.read("factory_quote")).toBe("supplier_quote");
    expect(STORED.entityType.read("factory_quote")).toBe("supplier_quote");
    expect(STORED.entityType.read("factory")).toBe("supplier");
    expect(STORED.auditAction.read("flow.factory_order")).toBe("flow.supplier_order");
    expect(STORED.ledgerSource.read("fx_factory")).toBe("fx_supplier");
    expect(STORED.notificationKind.read("reminder.factoryLate")).toBe("reminder.supplierLate");
    expect(STORED.feature.read("factory_requests")).toBe("supplier_requests");
    expect(STORED.lostReason.read("factory_cannot_supply")).toBe("supplier_cannot_supply");
    expect(STORED.claimStatus.read("with_factory")).toBe("with_supplier");
    expect(STORED.stageCause.read("factory_price_added")).toBe("supplier_price_added");
    expect(STORED.section.read("factory_payments")).toBe("supplier_payments");
  });

  it("writes today's value; the old one only for an old phone app", () => {
    expect(STORED.bearer.write("supplier")).toBe("supplier");
    expect(STORED.step.write("supplier")).toBe("supplier");
    expect(STORED.claimStatus.write("with_supplier")).toBe("with_supplier");
    expect(STORED.feature.write("supplier_requests")).toBe("supplier_requests");
    expect(STORED.step.write(null)).toBeNull();
    expect(STORED.claimStatus.old("with_supplier")).toBe("with_factory");
    expect(STORED.lostReason.old("supplier_cannot_supply")).toBe("factory_cannot_supply");
  });

  it("filters on both forms", () => {
    expect(STORED.bearer.forms("supplier")).toEqual(["supplier", "factory"]);
    expect(STORED.bearer.forms("us")).toEqual(["us"]);
    expect(STORED.ledgerAccount.likes).toEqual(["supplier:%", "factory:%"]);
  });

  it("a ledger account keeps its id, and only the supplier's kind changes", () => {
    const id = "5b0c0a39-6d0e-4b5e-9a7c-2b1f0f8b9e11";
    expect(STORED.ledgerAccount.read(`factory:${id}`)).toBe(`supplier:${id}`);
    expect(STORED.ledgerAccount.write(`supplier:${id}`)).toBe(`supplier:${id}`);
    expect(STORED.ledgerAccount.read(`customer:${id}`)).toBe(`customer:${id}`);
    expect(STORED.ledgerAccount.read("sales")).toBe("sales");
  });

  it("an edit card: its first part is translated, its record kept", () => {
    expect(STORED.editCard.read("offer.factory")).toBe("offer.supplier");
    expect(STORED.editCard.read("factory:9")).toBe("supplier:9");
    expect(STORED.editCard.read("shipment:9")).toBe("shipment:9");
    expect(STORED.editCard.write("offer.supplier")).toBe("offer.supplier");
    expect(STORED.editCard.forms("offer.supplier")).toEqual(["offer.supplier", "offer.factory"]);
    expect(editCardLabel("offer.factory")).toBe("Supplier");
  });

  it("history saved before R3 finds its step", () => {
    expect(STEP_OF_ACTION("flow.factory_order")).toBe("supplier");
    expect(STEP_OF_ACTION("expense.create", { step: "factory" })).toBe("supplier");
    expect(STEP_OF_ACTION("card.edit", { card: "factory" })).toBe("supplier");
  });

  it("an old tab key still opens the supplier's page", () => {
    expect(orderTabPath("factory")).toBe("supplier");
    expect(orderTabPath("supplier")).toBe("supplier");
  });

  it("inputs from a phone app or a page from before read as today's", () => {
    expect(stageMoveInput.parse({ to: "lost", lostReason: "factory_cannot_supply" }).lostReason).toBe("supplier_cannot_supply");
    expect(attachmentInput.parse({ kind: "factory_quote" }).kind).toBe("supplier_quote");
    expect(claimUpdateInput.parse({ status: "with_factory", bearer: "factory" })).toMatchObject({
      status: "with_supplier",
      bearer: "supplier",
    });
    expect(orderFileAttachInput.parse({ to: "step", target: "factory" })).toEqual({ to: "step", target: "supplier" });
    expect(followUpListQuery.parse({ about: "factory" }).about).toBe("supplier");
    expect(expenseInput.shape.step.parse("factory")).toBe("supplier");
    expect(expenseInput.shape.borneBy.parse("factory")).toBe("supplier");
  });

  it("a table keyed by today's values answers to an old one, and lists today's only", () => {
    expect(FLOW_STEP_LABEL["factory" as keyof typeof FLOW_STEP_LABEL]).toBe("Purchase order");
    expect(LOST_REASON_LABEL["factory_cannot_supply" as keyof typeof LOST_REASON_LABEL]).toBe(LOST_REASON_LABEL.supplier_cannot_supply);
    expect(Object.keys(FLOW_STEP_LABEL)).not.toContain("factory");
    expect(PLAN_FEATURE_KEYS).toContain("supplier_requests");
    expect(PLAN_FEATURE_KEYS).not.toContain("factory_requests");
    expect(PLAN_FEATURES["factory_requests" as keyof typeof PLAN_FEATURES]).toBe(PLAN_FEATURES.supplier_requests);
  });

  it("the database's enums hold today's values only (R3c)", () => {
    expect(ENUMS.LostReason).toContain("supplier_cannot_supply");
    expect(ENUMS.LostReason).not.toContain("factory_cannot_supply");
    expect(ENUMS.ClaimStatus).toContain("with_supplier");
    expect(ENUMS.ClaimStatus).not.toContain("with_factory");
  });
});
