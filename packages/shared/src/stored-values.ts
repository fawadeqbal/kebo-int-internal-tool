/**
 * R3 of the rename: values the database stored as "factory" say "supplier" (docs: the project's
 * "supplier-rename-and-next-steps", section R3). Since R3c the database holds and takes only today's values, and the
 * code reads and writes them as they are. The old values live on, for good, in two places, and only these helpers
 * read them:
 *  - history's saved JSON (an audit row's old and new values, the platform's log of a company's modules): `read`
 *    (and `forms` for an edit card, to find history rows by it);
 *  - old phone apps, which know only the old values: what they send is read with `input` (for `z.preprocess`, also
 *    an address or a filter kept from before), and answers to them are given the old value with `old`
 *    (`withOldStoredValues` in the API).
 * Each family is one column (or one kind of key); a value is translated only where that family is stored, so a party
 * whose kind was always "supplier" is never touched.
 */

export interface StoredFamily<New extends string> {
  /** A value saved in history (or kept from before R3), old or new, as the code says it now. Anything else comes
   *  back as it is. */
  read<V extends string | null | undefined>(value: V): V;
  /** An input's value read as today's (for `z.preprocess`): old phone apps send the old value for good. */
  input(value: unknown): unknown;
  /** The old value: for an old phone app, which knows only it. */
  old(value: New | (string & {})): string;
}

function family<New extends string>(oldOf: Readonly<Record<New, string>>): StoredFamily<New> {
  const newOf = new Map(Object.entries<string>(oldOf).map(([now, old]) => [old, now]));
  const old = new Map(Object.entries<string>(oldOf));
  return {
    read: ((value: string | null | undefined) =>
      typeof value === "string" ? (newOf.get(value) ?? value) : value) as StoredFamily<New>["read"],
    input: (value: unknown) => (typeof value === "string" ? (newOf.get(value) ?? value) : value),
    old: (value: string) => old.get(value) ?? value,
  };
}

/** A card key, maybe with its record after a colon (`offer.factory`, `factory:<id>`): its first part is translated.
 *  Only history's saved JSON holds them. */
function cardKeys(oldOf: Readonly<Record<string, string>>) {
  const newOf = new Map(Object.entries(oldOf).map(([now, old]) => [old, now]));
  const old = new Map(Object.entries(oldOf));
  const each = (card: string, one: (k: string) => string) => {
    const at = card.indexOf(":");
    return at < 0 ? one(card) : one(card.slice(0, at)) + card.slice(at);
  };
  return {
    read: <V extends string | null | undefined>(card: V): V =>
      (typeof card === "string" ? each(card, (k) => newOf.get(k) ?? k) : card) as V,
    /** Every way a card may be saved in history (for a filter): today's key and its old form. */
    forms: (card: string) => [...new Set([card, each(card, (k) => old.get(k) ?? k)])],
  };
}

/** A key that starts with a stored kind: the ledger's accounts (`factory:<id>` → `supplier:<id>`), for an address or
 *  a filter kept from before R3. */
function prefixed(oldPrefix: string, newPrefix: string) {
  return {
    read: <V extends string | null | undefined>(value: V): V =>
      (typeof value === "string" && value.startsWith(oldPrefix) ? newPrefix + value.slice(oldPrefix.length) : value) as V,
  };
}

/**
 * A table keyed by today's values that also answers to the old ones, for a value from history's saved JSON. The old
 * keys are not listed (Object.keys and for…of give today's only).
 */
export function withOldKeys<T extends object>(table: T, family: { old(value: string): string }): T {
  for (const key of Object.keys(table)) {
    const was = family.old(key);
    if (was !== key && !Object.hasOwn(table, was))
      Object.defineProperty(table, was, { value: (table as Record<string, unknown>)[key], enumerable: false });
  }
  return table;
}

export const STORED = {
  /** A key that is today's word and was "factory" (a tab, a file group): passed between the API and the web. */
  word: family({ supplier: "factory" }),
  /** `expenses.borne_by`, `order_claims.bearer`: who bears it. */
  bearer: family({ supplier: "factory" }),
  /** `expenses.step`, `attachments.step`: the order's step (FlowStep). */
  step: family({ supplier: "factory" }),
  /** `attachments.section`: the section of the order's page a file is kept in. */
  section: family({ supplier_payments: "factory_payments" }),
  /** A file's source in an order's files (an address and an answer, not stored): a supplier payment's proof. */
  fileSource: family({ supplier_payment: "factory_payment" }),
  /** `attachments.kind`. */
  attachmentKind: family({ supplier_quote: "factory_quote" }),
  /** `audit_logs.entity_type`: what a history row is about. */
  entityType: family({ supplier: "factory", supplier_quote: "factory_quote" }),
  /** `audit_logs.action`. */
  auditAction: family({ "flow.supplier_order": "flow.factory_order" }),
  /** `inquiry_stage_changes.cause`: the event that moved a deal. */
  stageCause: family({ supplier_price_added: "factory_price_added" }),
  /** The card of a "card.edit" history row (`audit_logs.new_values.card`): the offer's supplier part, the purchase order. */
  editCard: cardKeys({ "offer.supplier": "offer.factory", supplier: "factory" }),
  /** `ledger_entries.source_type`. */
  ledgerSource: family({ fx_supplier: "fx_factory" }),
  /** `ledger_entries.account`: `supplier:<id>`. */
  ledgerAccount: prefixed("factory:", "supplier:"),
  /** `notifications.type` and the kind in its message. */
  notificationKind: family({
    "reminder.supplierLate": "reminder.factoryLate",
    "reminder.supplierDue": "reminder.factoryDue",
    "mention.supplier": "mention.factory",
  }),
  /** `plans.features`, a company's modules switched off. */
  feature: family({ supplier_requests: "factory_requests" }),
  /** The enum `LostReason`. */
  lostReason: family({ supplier_cannot_supply: "factory_cannot_supply" }),
  /** The enum `ClaimStatus`. */
  claimStatus: family({ with_supplier: "with_factory" }),
} as const;
