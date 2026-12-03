/**
 * R3 of the rename: values the database stores that said "factory" say "supplier" (docs: the project's
 * "supplier-rename-and-next-steps", section R3). In three steps, so that the version serving while a deploy
 * migrates, and the version a failed deploy starts again, always read what the other one wrote:
 *  - R3a: the code says the new value. A value read from the database may still be the old one: `read` makes it
 *    new. A value written is made old by `write`, so the version before R3a reads it. `forms` is every way a
 *    value may be stored, for a filter.
 *  - R3b: `WRITES_NEW` becomes true and a migration converts what is stored. The version before (R3a) reads both.
 *  - R3c: a migration converts what R3a's containers wrote during R3b's deploy; these helpers go, except where
 *    old values stay for good: history's saved JSON and old phone apps' inputs.
 * Each family is one column (or one kind of key); a value is translated only where that family is stored, so
 * a party whose kind was always "supplier" is never touched.
 */

/** On since R3b: what is written is the new value (R3a wrote the old one, for the version before it). */
export const WRITES_NEW = true;

export interface StoredFamily<New extends string> {
  /** A stored value, old or new, as the code says it now. Anything else comes back as it is. */
  read<V extends string | null | undefined>(value: V): V;
  /** What to store for a value the code says now: the old value in R3a, today's since R3b. */
  write<V extends string | null | undefined>(value: V): V;
  /** Every way a value may be stored (for a filter): the value, and its old form when it has one. */
  forms(value: New | (string & {})): string[];
  /** An input's value read as today's (for `z.preprocess`): old phone apps send the old value for good. */
  input(value: unknown): unknown;
  /** The old value, whatever the step: for an old phone app, which knows only it. */
  old(value: string): string;
}

function family<New extends string>(oldOf: Readonly<Record<New, string>>): StoredFamily<New> {
  const newOf = new Map(Object.entries<string>(oldOf).map(([now, old]) => [old, now]));
  const old = new Map(Object.entries<string>(oldOf));
  return {
    read: ((value: string | null | undefined) =>
      typeof value === "string" ? (newOf.get(value) ?? value) : value) as StoredFamily<New>["read"],
    write: ((value: string | null | undefined) =>
      WRITES_NEW || typeof value !== "string" ? value : (old.get(value) ?? value)) as StoredFamily<New>["write"],
    forms: (value: string) => (old.has(value) ? [value, old.get(value)!] : [value]),
    input: (value: unknown) => (typeof value === "string" ? (newOf.get(value) ?? value) : value),
    old: (value: string) => old.get(value) ?? value,
  };
}

/** A card key, maybe with its record after a colon (`offer.factory`, `factory:<id>`): its first part is translated. */
function cardKeys(oldOf: Readonly<Record<string, string>>) {
  const f = family(oldOf);
  const each = (card: string, one: (k: string) => string) => {
    const at = card.indexOf(":");
    return at < 0 ? one(card) : one(card.slice(0, at)) + card.slice(at);
  };
  return {
    read: <V extends string | null | undefined>(card: V): V => (typeof card === "string" ? each(card, (k) => f.read(k)) : card) as V,
    write: <V extends string | null | undefined>(card: V): V => (typeof card === "string" ? each(card, (k) => f.write(k)) : card) as V,
    forms: (card: string) => [...new Set([card, each(card, (k) => f.forms(k).at(-1)!)])],
  };
}

/** A key that starts with a stored kind: the ledger's accounts (`factory:<id>` → `supplier:<id>`). */
function prefixed(oldPrefix: string, newPrefix: string) {
  return {
    read: <V extends string | null | undefined>(value: V): V =>
      (typeof value === "string" && value.startsWith(oldPrefix) ? newPrefix + value.slice(oldPrefix.length) : value) as V,
    write: <V extends string | null | undefined>(value: V): V =>
      (!WRITES_NEW && typeof value === "string" && value.startsWith(newPrefix) ? oldPrefix + value.slice(newPrefix.length) : value) as V,
    /** Every way an account may be stored (for a filter): today's and, for the kind, its old form. */
    forms: (value: string): string[] => {
      const now = value.startsWith(oldPrefix) ? newPrefix + value.slice(oldPrefix.length) : value;
      return now.startsWith(newPrefix) ? [now, oldPrefix + now.slice(newPrefix.length)] : [now];
    },
    /** SQL LIKE patterns for every account of the kind, old and new. */
    likes: [`${newPrefix}%`, `${oldPrefix}%`] as const,
  };
}

/**
 * A table keyed by today's values that also answers to the old ones, for a value read from a store or an answer of
 * the version before. The old keys are not listed (Object.keys and for…of give today's only).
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
