import { asPayment, fromDbDate, fromDbDateOrNull, routeOf } from "@kebo/database";
import { formatMinor, fromMinor, spreadPayments, toMinor } from "@kebo/money";
import {
  ORDER_DOCUMENT_LABEL,
  PAYMENT_KIND_LABEL,
  PAYMENT_METHOD_LABEL,
  paperDateText,
  paperMoneyText,
  paperNumber,
  paperWordsText,
  planStatus,
  documentDone,
  documentsInUse,
  packingListNo,
  type OrderDocumentKind,
  type PaperCheck,
  type PaperKind,
} from "@kebo/shared";
import { lcBalanceMinor } from "../billing/api";
import { livePlanOfOrder } from "../billing/api";
import { type PaperOrder, type PaperCtx, type Built, money, date, bullets, check, COL, LC, lcWord, positionOf, chargedLine, termsSentence, quotedTerms, shipOf, detailsOf, itemRows } from "./paper-common";

/** What a receipt is kept with: when any of it differs from the payment now, the payment was corrected and the receipt is kept again. */
export const receiptMark = (p: { amount: { toString(): string }; bankCharges: { toString(): string }; paidOn: Date; method: string; reference: string | null }) => ({
  amount: Number(p.amount.toString()).toFixed(2),
  bankCharges: Number(p.bankCharges.toString()).toFixed(2),
  paidOn: fromDbDate(p.paidOn),
  method: p.method,
  reference: p.reference ?? "",
});

export function paymentReceipt(c: PaperCtx): Built {
  const list = c.o.allocations.map(asPayment);
  const p = c.ref ? list.find((x) => x.id === c.ref) : list.at(-1);
  const live = positionOf(c);
  // The account as it stood once this payment counted (the payments up to it, in date order), not as it stands
  // today: a receipt says the same whenever it is printed.
  const settledMinor = (p ? list.slice(0, list.indexOf(p) + 1) : list).reduce((t, x) => t + toMinor(x.amount.toString()) + toMinor(x.bankCharges.toString()), 0);
  const pos = { ...live, received: fromMinor(settledMinor), due: fromMinor(Math.max(live.owedMinor - settledMinor, 0)) };
  // The payment requests it paid: money pays the earliest row of the plan first.
  const plan = livePlanOfPaper(c.o);
  const paid = p
    ? (spreadPayments(
        plan,
        list.map((x) => ({ id: x.id, minor: toMinor(x.amount.toString()) + toMinor(x.bankCharges.toString()) })),
      ).get(p.id) ?? [])
    : [];
  const rowsPaid = paid.map((x) => ({ label: plan[x.index]!.label, number: paperNumber(c.o.refNo, "payment-request", plan[x.index]!.requestNo ?? x.index + 1) }));
  return {
    // Given when the payment was recorded: voiding or back-dating another payment never moves it.
    n: p ? (p.receiptNo ?? list.indexOf(p) + 1) : null,
    checks: [
      check(
        "payment",
        "Payment",
        p ? `${paperMoneyText(p.amount.toString(), p.currency)} on ${paperDateText(fromDbDate(p.paidOn))}` : "no payment recorded",
        !!p,
        { required: true, href: "payment" },
      ),
    ],
    doc: {
      date: p ? fromDbDate(p.paidOn) : c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: null,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "item", label: "For" },
        { key: "ref", label: "Reference", width: 120, wrap: true },
        COL.amount,
      ],
      rows: p
        ? [
            {
              no: "1",
              item: { item: `${rowsPaid.length ? rowsPaid.map((r) => r.label).join(" and ") : PAYMENT_KIND_LABEL[p.kind]} for order ${c.o.refNo}` },
              ref: p.reference ?? "",
              amount: money(p.amount.toString(), p.currency),
            },
            ...(Number(p.bankCharges)
              ? [
                  {
                    no: "2",
                    item: { item: "Bank charges on the way (counted as paid)" },
                    ref: "",
                    amount: money(p.bankCharges.toString(), p.currency),
                  },
                ]
              : []),
          ]
        : [],
      sums: [],
      total: p ? { label: "Received", amount: (Number(p.amount) + Number(p.bankCharges)).toFixed(2), currency: p.currency } : null,
      foot: null,
      boxTitle: "Account",
      bullets: p
        ? [
            `Received with thanks by ${PAYMENT_METHOD_LABEL[p.method]} on ${paperDateText(fromDbDate(p.paidOn))}.`,
            ...(rowsPaid.length ? [`Against payment request${rowsPaid.length > 1 ? "s" : ""} ${rowsPaid.map((r) => r.number).join(" and ")}.`] : []),
            { label: "Order total:", value: money(pos.total, c.o.currency) },
            ...(pos.chargedMinor > 0 ? [{ label: "Charged to you:", value: money(pos.charged, c.o.currency) }] : []),
            { label: "Received so far:", value: money(pos.received, c.o.currency) },
            { label: "Still due:", value: money(pos.due, c.o.currency) },
          ]
        : [],
      bank: null,
      signatures: null,
    },
  };
}

/** The order's plan as it stands now: each instalment named from its amount and dated from its rule. */
export function livePlanOfPaper(o: PaperOrder) {
  return livePlanOfOrder(o).items;
}

export function paymentRequest(c: PaperCtx): Built {
  const items = livePlanOfPaper(c.o);
  const pos = positionOf(c);
  const item = items.find((x) => x.id === c.ref) ?? null;
  // What is still open on this part after the money received (the earliest part first): a paid part asks for
  // nothing (review 24 Nov: a paid order's request said "Amount due USD 6,600" beside "Received USD 22,000").
  const row = item ? (planStatus(items, toMinor(pos.received), c.today, 0).find((x) => x.id === item.id) ?? null) : null;
  const amount = item ? fromMinor(row ? row.openMinor : item.amountMinor) : pos.due;
  const partPaid = row ? row.paidMinor : 0;
  const label = item ? item.label : "Balance due on the order";
  const due = item ? item.dueOn : null;
  // Its number was given when the plan row was made (never moved by a void, a back-date or a rebuilt plan);
  // the balance asked for without a plan has the order's own (PR-2026-0031).
  const n = item ? (item.requestNo ?? items.indexOf(item) + 1) : null;
  const number = paperNumber(c.o.refNo, "payment-request", n);
  return {
    n,
    checks: [
      check("amount", "Amount", paperMoneyText(amount, c.o.currency), Number(amount) > 0, { required: true }),
      check("bank", "Our bank details", c.settings.company.bankDetails ? "from Settings" : "not set", !!c.settings.company.bankDetails, {
        required: true,
        href: "/settings/company",
      }),
    ],
    doc: {
      date: c.today,
      meta: [
        { label: "Order No.", value: c.o.refNo },
        { label: "Due by", value: date(due) ?? "on receipt" },
        ...(c.revision ? [{ label: "Revision", value: `R${c.revision.n}` }] : []),
      ],
      heading: null,
      columns: [{ key: "no", label: "No.", width: 32 }, { key: "item", label: "For" }, { key: "due", label: "Due", width: 90 }, COL.amount],
      rows: [
        {
          no: "1",
          item: { item: `${label} · order ${c.o.refNo}` },
          due: date(due) ?? "on receipt",
          amount: money(item ? fromMinor(item.amountMinor) : amount, c.o.currency),
        },
      ],
      sums: [
        { label: "Order total", value: money(pos.total, c.o.currency) },
        ...(pos.chargedMinor > 0 ? [{ label: "Charged to you (expenses)", value: money(pos.charged, c.o.currency) }] : []),
        { label: "Received so far", value: money(pos.received, c.o.currency) },
        ...(partPaid > 0 ? [{ label: "Paid on this part", value: money(fromMinor(partPaid), c.o.currency) }] : []),
      ],
      total: { label: Number(amount) > 0 ? "Amount due" : "Paid in full", amount: Number(amount).toFixed(2), currency: c.o.currency },
      foot: null,
      boxTitle: "Payment",
      bullets: [
        Number(amount) > 0
          ? `Please pay ${paperMoneyText(amount, c.o.currency)}${due ? ` by ${paperDateText(due)}` : ""} to the account below.`
          : "This part is paid in full. Thank you.",
        // The balance asked for includes what was charged to them (an instalment of the plan does not).
        ...(item ? [] : chargedLine(pos.chargedMinor, c.o.currency)),
        `Please quote ${number} with the payment.`,
        ...(c.revision ? [`This replaces the request sent on ${paperDateText(c.revision.replaces)}.`] : []),
        termsSentence(c),
        ...quotedTerms(c),
      ],
      bank: c.settings.company.bankDetails || null,
      signatures: null,
    },
  };
}

/** The LC's checks shared by the bank papers. */
export function lcChecks(c: PaperCtx, need: ("lcNo" | "customerBank" | "ourBank")[]) {
  const b = c.o.bankContract;
  const out: PaperCheck[] = [
    check("lcNo", LC(c) ? "LC number" : "Contract number", b?.number ?? "needed", !!b?.number, {
      required: need.includes("lcNo"),
      fix: "lcNo",
    }),
    check("customerBank", "Customer's bank", b?.customerBank ?? "needed", !!b?.customerBank, {
      required: need.includes("customerBank"),
      fix: "customerBank",
    }),
    check("ourBank", "Our bank", b?.ourBank ?? "needed", !!b?.ourBank, { required: need.includes("ourBank"), fix: "ourBank" }),
  ];
  return out;
}

/**
 * What the bank papers draw: the LC balance (the plan's LC part, else the order
 * less its deposit), never more; less when the LC is for less. Never the whole
 * order total. In the LC's currency when it has one (else the order's).
 */
export function lcAmount(c: PaperCtx) {
  const b = c.o.bankContract;
  const balanceMinor = lcBalanceMinor(c.o);
  const lcMinor = b?.amount !== null && b?.amount !== undefined ? toMinor(b.amount.toString()) : null;
  return {
    amount: fromMinor(lcMinor === null ? balanceMinor : Math.min(lcMinor, balanceMinor)),
    currency: b?.currency ?? c.o.currency,
    lcMinor,
    balanceMinor,
  };
}

/** The LC's own amount against the LC balance, when both are known: a check on the Make page when they differ. */
export function lcAmountCheck(c: PaperCtx): PaperCheck[] {
  const a = lcAmount(c);
  if (a.lcMinor === null) return [];
  const currency = a.currency;
  return [
    // Not ok: the paper still draws no more than the balance; the LC (or the plan) needs a look.
    check(
      "lcAmount",
      `${lcWord(c)} amount`,
      a.lcMinor === a.balanceMinor && currency === c.o.currency
        ? `${formatMinor(a.lcMinor, currency)}, the ${lcWord(c)} balance`
        : `${formatMinor(a.lcMinor, currency)}, balance ${formatMinor(a.balanceMinor, c.o.currency)}`,
      a.lcMinor === a.balanceMinor && currency === c.o.currency,
    ),
  ];
}

export function billOfExchange(c: PaperCtx): Built {
  const b = c.o.bankContract;
  const a = lcAmount(c);
  const opened = fromDbDateOrNull(b?.openedOn);
  const ci = paperNumber(c.o.refNo, "commercial-invoice");
  return {
    checks: [
      ...lcChecks(c, ["lcNo", "customerBank"]),
      check("amount", "Amount", paperMoneyText(a.amount, a.currency), Number(a.amount) > 0, { required: true }),
      ...lcAmountCheck(c),
    ],
    doc: {
      party: { name: b?.customerBank ?? "The issuing bank" },
      date: c.today,
      meta: [
        { label: "LC No.", value: b?.number ?? null },
        { label: "Order No.", value: c.o.refNo },
      ],
      heading: null,
      columns: [COL.no, COL.item, COL.qty],
      rows: itemRows(c).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty! })),
      sums: [],
      total: { label: "Exchange for", amount: Number(a.amount).toFixed(2), currency: a.currency },
      foot: null,
      boxTitle: "Exchange",
      bullets: [
        `At ______ sight of this FIRST of Exchange (SECOND of the same tenor and date being unpaid) pay to the order of ${b?.ourBank ?? "our bank"} the sum of ${paperWordsText(a.amount, a.currency)}.`,
        `Drawn under ${b?.customerBank ?? "the issuing bank"} letter of credit No. ${b?.number ?? "______"}${opened ? ` dated ${paperDateText(opened)}` : ""}.`,
        `Value received, as per our commercial invoice ${ci}.`,
      ],
      bank: null,
      // Only we sign it: one signature block, ours.
      signatures: { left: `For and on behalf of · ${c.company.name}`, right: "" },
    },
  };
}

export function beneficiaryCertificate(c: PaperCtx): Built {
  const b = c.o.bankContract;
  const clauses = bullets(b?.note);
  return {
    checks: [
      ...lcChecks(c, ["lcNo"]),
      check(
        "clauses",
        "What the LC asks us to certify",
        clauses.length ? `${clauses.length} from the LC's note` : "the usual statements (none in the LC's note)",
        clauses.length > 0,
        { href: "payment" },
      ),
    ],
    doc: {
      date: c.today,
      // The LC number prints in the details' bank part; beside the date only while it is missing ("needed").
      meta: [
        ...(b?.number ? [] : [{ label: "LC No.", value: null }]),
        { label: "Invoice No.", value: paperNumber(c.o.refNo, "commercial-invoice") },
      ],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty],
      rows: itemRows(c).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty! })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "We certify that",
      bullets: clauses.length
        ? clauses
        : [
            "One full set of non-negotiable shipping documents has been sent to the applicant after shipment.",
            "The goods are brand new, made in China, and as per the contract and the LC.",
            `The goods were shipped under LC No. ${b?.number ?? "______"}${b?.customerBank ? ` issued by ${b.customerBank}` : ""}.`,
          ],
      bank: null,
      // Only we sign it: one signature block, ours.
      signatures: { left: `For and on behalf of · ${c.company.name}`, right: "" },
      details: detailsOf(c, true),
    },
  };
}

/** How many originals and copies of each paper go to the bank. */
export const SETS: Partial<Record<OrderDocumentKind | PaperKind, [number, number]>> = {
  bill_of_lading: [3, 3],
  airway_bill: [1, 2],
  commercial_invoice: [3, 3],
  packing_list: [3, 3],
  certificate_of_origin: [1, 2],
  insurance: [2, 1],
  proforma_invoice: [1, 1],
  sales_contract: [1, 1],
  inspection: [1, 2],
  "bill-of-exchange": [2, 0],
  "beneficiary-certificate": [1, 1],
};

export function coverLetter(c: PaperCtx): Built {
  const b = c.o.bankContract;
  const mode = shipOf(c).primary?.mode ?? "sea";
  // The papers enclosed: the set the shipment needs that the company uses (Settings › Papers we use), and any already in.
  const set = documentsInUse(routeOf(c.o), mode, c.settings.papers.off, (k) =>
    k === "proforma_invoice" ? !!c.o.proformaNo : k === "packing_list" ? !!c.o.packedAt : c.o.documents.some((d) => d.kind === k && documentDone(d.status)),
  );
  const numberOf = (kind: OrderDocumentKind) => {
    // The B/L or AWB is the shipment's number (its row's shipment, else Shipment 1): the row keeps none of its own.
    if (kind === "bill_of_lading" || kind === "airway_bill") {
      const row = c.o.documents.find((d) => d.kind === kind && d.shipmentId);
      return (c.o.shipments.find((x) => x.id === row?.shipmentId) ?? shipOf(c).primary)?.blNo ?? null;
    }
    const row = c.o.documents.find((d) => d.kind === kind && d.number);
    if (row) return row.number;
    if (kind === "proforma_invoice") return c.o.proformaNo;
    if (kind === "packing_list") return packingListNo(c.o.refNo);
    return null;
  };
  const papers: { label: string; number: string | null; set: [number, number] }[] = [
    ...set.map((k) => ({ label: ORDER_DOCUMENT_LABEL[k], number: numberOf(k), set: SETS[k] ?? [1, 1] })),
    ...(LC(c)
      ? (["bill-of-exchange", "beneficiary-certificate"] as const).map((k) => ({
          label: k === "bill-of-exchange" ? "Bill of exchange" : "Beneficiary certificate",
          number: paperNumber(c.o.refNo, k),
          set: SETS[k]!,
        }))
      : []),
  ];
  const a = lcAmount(c);
  return {
    checks: [...lcChecks(c, ["lcNo", "ourBank"]), ...lcAmountCheck(c), check("set", "The document set", `${papers.length} documents`, papers.length > 0)],
    doc: {
      party: { name: b?.ourBank ?? "Our bank" },
      date: c.today,
      meta: [
        { label: `${lcWord(c)} No.`, value: b?.number ?? null },
        { label: "Order No.", value: c.o.refNo },
      ],
      heading: null,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "item", label: "Document" },
        { key: "number", label: "Number", width: 120, wrap: true },
        { key: "originals", label: "Originals", width: 60, align: "right" },
        { key: "copies", label: "Copies", width: 50, align: "right" },
      ],
      rows: papers.map((p, i) => ({
        no: String(i + 1),
        item: p.label,
        number: p.number ?? "",
        originals: String(p.set[0]),
        copies: String(p.set[1]),
      })),
      sums: [],
      total: { label: LC(c) ? "Amount drawn" : "Amount", amount: Number(a.amount).toFixed(2), currency: a.currency },
      foot: null,
      boxTitle: "Please",
      bullets: [
        `Present these documents to ${b?.customerBank ?? "the customer's bank"} under ${LC(c) ? "letter of credit" : "contract"} No. ${b?.number ?? "______"}, for ${paperMoneyText(a.amount, a.currency)}.`,
        "Send them by courier and credit the proceeds to our account below.",
        `Customer: ${c.customer.name}.`,
      ],
      bank: c.settings.company.bankDetails || null,
      // Only we sign it: one signature block, ours.
      signatures: { left: `For and on behalf of · ${c.company.name}`, right: "" },
    },
  };
}

export function customerStatement(c: PaperCtx): Built {
  const s = c.statement ?? { orders: [], payments: [] };
  const mine = s.orders.filter((x) => x.currency === c.o.currency);
  const due = mine.reduce((t, x) => t + toMinor(x.due), 0) / 100;
  const chargedMinor = mine.reduce((t, x) => t + toMinor(x.charged), 0);
  const anyCharged = s.orders.some((x) => toMinor(x.charged) > 0);
  return {
    checks: [
      check(
        "orders",
        "Orders",
        `${s.orders.length} order${s.orders.length === 1 ? "" : "s"} · ${s.payments.length} payment${s.payments.length === 1 ? "" : "s"}`,
        s.orders.length > 0,
        { required: true },
      ),
    ],
    doc: {
      date: c.today,
      meta: [{ label: "Currency", value: c.o.currency }],
      heading: null,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "item", label: "Order" },
        { key: "date", label: "Date", width: 76 },
        { key: "total", label: "Total", width: 84, align: "right" },
        // Expenses charged to the customer are part of what they owe: shown when there are any.
        ...(anyCharged ? [{ key: "charged", label: "Charged", width: 76, align: "right" as const }] : []),
        { key: "received", label: "Received", width: 84, align: "right" },
        { key: "due", label: "Due", width: 84, align: "right" },
      ],
      rows: s.orders.map((x, i) => ({
        no: String(i + 1),
        item: x.refNo,
        date: date(x.orderedOn),
        total: money(x.total, x.currency),
        ...(anyCharged ? { charged: money(x.charged, x.currency) } : {}),
        received: money(x.received, x.currency),
        due: money(x.due, x.currency),
      })),
      sums: [],
      total: {
        label: chargedMinor > 0 ? `Balance due (incl. ${formatMinor(chargedMinor, c.o.currency)} charged)` : `Balance due`,
        amount: due.toFixed(2),
        currency: c.o.currency,
      },
      foot: null,
      boxTitle: "Payments received",
      bullets: s.payments.length
        ? s.payments.slice(-15).map((p) => ({
            label: `${paperDateText(p.paidOn)} · ${p.refNo}:`,
            value: Number(p.bankCharges)
              ? `${paperMoneyText(p.amount, p.currency)} + ${paperMoneyText(p.bankCharges, p.currency)} bank charges`
              : money(p.amount, p.currency),
          }))
        : ["No payments yet."],
      bank: c.settings.company.bankDetails || null,
      signatures: null,
    },
  };
}
