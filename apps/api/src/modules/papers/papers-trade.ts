import { asSupplierPayment, decimalToMinor, fromDbDate, fromDbDateOrNull, type Prisma, routeOf } from "@kebo/database";
import { supplierUnitCostMinor, formatMinor, fromMinor, multiplyMinor, toMinor } from "@kebo/money";
import {
  PAYMENT_ROUTE_SHORT,
  paperDateText,
  countText,
  SUPPLIER_DUE_RULE_LABEL,
  type SupplierDueRule,
  shipByVsLc,
  SHIP_MODE_LABEL,
} from "@kebo/shared";
import type { ISODate } from "@kebo/utils";
import { supplierPositionOf, fxOf } from "../billing/api";
import { supplierReadyOf } from "@kebo/database";
import { startingPlan } from "../billing/api";
import { supplierAgreed } from "../flow/supplier-terms";
import { type PaperOrder, type PaperCtx, type Built, has, money, qty, date, bullets, warrantyOf, check, COL, BANK_ROUTE, LC, lcWord, linesOf, positionOf, termsSentence, agreedOf, quotedTerms, shipOf, portsOf, detailsOf, itemRows, hsOf, buyerCheck, linesCheck, totalsOf } from "./paper-common";

export function salesContract(c: PaperCtx): Built {
  const hs = hsOf(c);
  const { pol, pod } = portsOf(c);
  const route = routeOf(c.o);
  const b = c.o.bankContract;
  // The lead time agreed (the order's copy; an older order: the accepted option's).
  const leadTime = agreedOf(c.o).leadTime;
  const shipBy = fromDbDateOrNull(c.o.shipBy);
  // With an LC: its latest shipment date beside ours, and a warning when ours is later (we keep our own).
  const lcLatest = LC(c) ? fromDbDateOrNull(b?.latestShipOn) : null;
  const vsLc = shipByVsLc(shipBy, lcLatest);
  const prices = c.options.prices !== false;
  const columns = [COL.no, COL.item, ...(hs.show ? [COL.hs] : []), COL.qty, ...(prices ? [COL.amount] : [])];
  // The LC / bank contract itself, once known (the sentence above already says how the balance is paid).
  const routeLine =
    route === "letter_of_credit" && (b?.customerBank || b?.number)
      ? `Letter of credit${b?.customerBank ? ` through ${b.customerBank}` : ""}${b?.number ? `, LC No. ${b.number}` : ""}.`
      : route === "bank_contract" && (b?.customerBank || b?.number)
        ? `Bank contract${b?.customerBank ? ` with ${b.customerBank}` : ""}${b?.number ? `, No. ${b.number}` : ""}.`
        : null;
  const mode = SHIP_MODE_LABEL[shipOf(c).primary?.mode ?? "sea"].toLowerCase();
  return {
    checks: [
      buyerCheck(c),
      linesCheck(c),
      check(
        "route",
        "Payment route",
        route ? PAYMENT_ROUTE_SHORT[route] : "not chosen yet",
        !!route,
        {
          required: true,
          href: "payment",
        },
      ),
      check(
        "shipment",
        "Incoterm and ports",
        [`${c.o.incoterm}${c.o.incotermPlace ? ` ${c.o.incotermPlace}` : ""}`, pol && pod ? `${pol} → ${pod}` : null]
          .filter(Boolean)
          .join(" · "),
        true,
      ),
      // Both shown; ours printed. Later than the LC's latest shipment: warned (a new date can be typed here).
      check(
        "shipBy",
        "Ship by",
        shipBy ? `${paperDateText(shipBy)}${lcLatest ? ` · LC latest ${paperDateText(lcLatest)}` : ""}` : lcLatest ? `not set · LC latest ${paperDateText(lcLatest)}` : "not set",
        !!shipBy && !vsLc?.late,
        { fix: "shipBy", warn: vsLc?.late ? `Ours is later than the LC allows: ship by ${paperDateText(lcLatest!)}, or ask for an amendment.` : null },
      ),
      hs.check,
      check("warranty", "Warranty", agreedOf(c.o).warranty ? "as agreed" : c.settings.sales.warrantyTerms ? "from Settings" : "not set", !!warrantyOf(c), {
        href: "/settings/sales",
      }),
    ],
    doc: {
      date: c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns,
      rows: itemRows(c).map((r) => r.cells),
      ...totalsOf(c),
      foot: null,
      boxTitle: "Terms",
      bullets: [
        // From the route, with the deposit as the plan asks for it (a plan edited to 50% says 50%).
        termsSentence(c),
        ...(routeLine ? [routeLine] : []),
        ...quotedTerms(c),
        `Shipment: by ${mode}${pol ? ` from ${pol}` : ""}${pod ? ` to ${pod}` : ""}, ${c.o.incoterm}${c.o.incotermPlace ? ` ${c.o.incotermPlace}` : ""}${shipBy ? `, latest ${paperDateText(shipBy)}` : ""}.`,
        ...(leadTime ? [`Delivery: ${leadTime}.`.replace(/\.\.$/, ".")] : []),
        has(c, "delivery_sat")
          ? "Inspection: FAT at the factory before shipment; SAT at the buyer's site."
          : "Inspection: FAT at the supplier before shipment.",
        ...bullets(warrantyOf(c)),
        ...bullets(agreedOf(c.o).deliveryConditions),
      ],
      bank: c.settings.company.bankDetails || null,
      signatures: { left: `For the seller · ${c.company.name}`, right: `For the buyer · ${c.customer.name}` },
      details: detailsOf(c, false),
    },
  };
}

export function commercialInvoice(c: PaperCtx): Built {
  const hs = hsOf(c);
  const ship = shipOf(c);
  const s = ship.primary;
  const { pol, pod } = portsOf(c);
  const blNo = ship.blNo;
  const vessel = s?.vessel ?? null;
  const b = c.o.bankContract;
  const lcNo = BANK_ROUTE(c) ? (b?.number ?? null) : null;
  const shipped = ship.shippedOn;
  const prices = c.options.prices !== false;
  const ships = has(c, "shipping");
  // What the customer already paid on the order (the deposit, any advance) comes off the invoice's total: the
  // invoice says what is left to pay, by the customer or under the LC. Never more than the invoice itself.
  const totals = totalsOf(c);
  const invoiceMinor = toMinor(totals.total.amount);
  const advanceMinor = Math.min(toMinor(positionOf(c).received), invoiceMinor);
  const under =
    c.options.advance !== false && prices && advanceMinor > 0
      ? [
          { label: "Less: deposit received", value: money(fromMinor(-advanceMinor), c.o.currency) },
          { label: "Balance payable", value: money(fromMinor(invoiceMinor - advanceMinor), c.o.currency) },
        ]
      : [];
  return {
    checks: [
      buyerCheck(c),
      linesCheck(c),
      hs.check,
      ...(BANK_ROUTE(c)
        ? [check("lc", LC(c) ? "LC number and clause" : "Bank contract number", lcNo ?? "needed", !!lcNo, { required: true, fix: "lcNo" })]
        : []),
      ...(ships
        ? [
            check(
              "vessel",
              "Vessel and ports",
              [vessel, pol && pod ? `${pol} → ${pod}` : (pol ?? pod)].filter(Boolean).join(" · ") || "needed",
              !!vessel,
              {
                required: true,
                fix: "vessel",
              },
            ),
          ]
        : []),
      check("blNo", s?.mode === "air" ? "AWB number" : "B/L number", blNo ?? "needed", !!blNo, { required: true, fix: "blNo" }),
    ],
    doc: {
      date: shipped ?? c.today,
      // The LC or contract number prints in the details' bank part, under the title; beside the date only while it
      // is missing, so the draft shows it is "needed" where the eye looks.
      meta: [
        ...(BANK_ROUTE(c) && !lcNo ? [{ label: `${lcWord(c)} No.`, value: null }] : []),
        { label: s?.mode === "air" ? "AWB No." : "B/L No.", value: blNo },
      ],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, ...(hs.show ? [COL.hs] : []), COL.qty, ...(prices ? [COL.amount] : [])],
      rows: itemRows(c).map((r) => r.cells),
      ...totals,
      under,
      foot: null,
      boxTitle: "Shipment and declaration",
      bullets: [
        `Shipped${vessel ? ` per ${vessel}` : ""}${pol ? ` from ${pol}` : ""}${pod ? ` to ${pod}` : ""}${shipped ? ` on ${paperDateText(shipped)}` : ""}.`,
        "Goods of Chinese origin.",
        c.options.lcStatement !== false && lcNo
          ? `We certify this invoice is true and correct and the goods are as per ${LC(c) ? "LC" : "contract"} ${lcNo}.`
          : "We certify this invoice is true and correct.",
      ],
      bank: null,
      signatures: null,
      details: detailsOf(c, true),
    },
  };
}

/** The suppliers of the order's lines, in the order they first appear. */
export function suppliersOf(o: PaperOrder) {
  return [...new Map(o.lines.flatMap((l) => (l.supplier ? [[l.supplier.id, l.supplier] as const] : []))).values()];
}

/**
 * A purchase order's tax, from the prices frozen on the order's lines: whether
 * they had the tax in them and at what %. Its total is what we owe the supplier
 * (supplierUnitCostMinor × quantity, as on the order's money); with tax added
 * on top, also the prices' own total. The sentence: "Prices include 13% tax.",
 * "Prices are without tax; 13% tax is added on top.", or none at 0%.
 */
export function poTax(lines: { supplierUnitPrice: Prisma.Decimal | null; supplierTaxRate: Prisma.Decimal | null; supplierTaxIncluded: boolean; quantity: Prisma.Decimal }[]) {
  const taxed = lines.filter((l) => l.supplierUnitPrice !== null && Number(l.supplierTaxRate ?? 0) > 0);
  const pricesMinor = lines.reduce((t, l) => t + multiplyMinor(decimalToMinor(l.supplierUnitPrice ?? 0), l.quantity.toString()), 0);
  const owedMinor = lines.reduce(
    (t, l) =>
      t + multiplyMinor(supplierUnitCostMinor(decimalToMinor(l.supplierUnitPrice ?? 0), l.supplierTaxRate?.toString() ?? 0, l.supplierTaxIncluded), l.quantity.toString()),
    0,
  );
  const rates = [...new Set(taxed.map((l) => Number(l.supplierTaxRate)))].sort((a, b) => a - b);
  const rate = rates.length === 1 ? rates[0]! : null;
  const pct = rate === null ? `${rates.join("% or ")}% (by item)` : `${rate}%`;
  const included = taxed.length > 0 && taxed.every((l) => l.supplierTaxIncluded);
  const added = taxed.some((l) => !l.supplierTaxIncluded);
  const sentence = !taxed.length ? null : included ? `Prices include ${pct} tax.` : `Prices are without tax; ${pct} tax is added on top.`;
  return { pricesMinor, owedMinor, rate, added, sentence };
}

/**
 * "Payment: Advance 30%, CNY 3,390.00, when we order; Balance 70%, CNY 7,910.00,
 * on the ready date." from the supplier's payment plan on the order (the
 * company's default until one is saved), as the plan card shows it.
 */
export function poPaymentTerms(c: PaperCtx, supplierId: string, currency: string, owedMinor: number): string | null {
  const stored = c.o.payables.filter((r) => r.supplierId === supplierId && r.currency === currency);
  const rows = stored.length
    ? stored.map((r) => ({
        label: r.label,
        percent: r.percent === null ? null : Number(r.percent),
        amountMinor: decimalToMinor(r.amount),
        dueRule: r.dueRule as SupplierDueRule,
        dueOn: fromDbDateOrNull(r.dueOn),
        dueDays: r.dueDays,
      }))
    : startingPlan(c.o.lines, supplierId, c.settings.sales.supplierAdvancePercent, owedMinor);
  if (!rows.length || owedMinor <= 0) return null;
  const when = (r: (typeof rows)[number]) =>
    r.dueRule === "on_order"
      ? "when we order"
      : r.dueRule === "on_ready"
        ? "on the ready date"
        : r.dueRule === "on_ship_plus_days"
          ? `${r.dueDays ?? 0} days after shipping`
          : r.dueOn
            ? `by ${paperDateText(r.dueOn)}`
            : SUPPLIER_DUE_RULE_LABEL[r.dueRule];
  const named = (r: (typeof rows)[number]) =>
    r.percent !== null && !/%/.test(r.label) ? `${r.label} ${Math.round(r.percent * 100) / 100}%` : r.label;
  return `Payment: ${rows.map((r) => `${named(r)}, ${formatMinor(r.amountMinor, currency)}, ${when(r)}`).join("; ")}.`;
}

/** What the supplier said in a PO paper's words: the lead time counts from our advance, our order, or the drawings. */
export const PO_LEAD_FROM: Record<string, string> = { after_payment: "after our deposit", after_order: "after our order", after_drawings: "after the drawings are approved" };

/**
 * What was agreed with the supplier, as its purchase order prints it (design "terms that travel", step 3): the offer
 * its lines were bought on ("Your offer", its number and day), the delivery basis, the lead time with the ready date,
 * the warranty, the payment note and our notes — the purchase order's own copy once sent, else the offer's. An offer
 * that says none of it prints as before.
 */
export function poOffer(c: PaperCtx, supplierId: string | null, lines: PaperCtx["o"]["lines"], readyOn: ISODate | null) {
  const q = lines.map((l) => l.quoteLine?.supplierQuoteLine?.supplierQuote).find((x) => !!x) ?? null;
  const po = c.o.purchaseOrders.find((p) => p.supplierId === supplierId) ?? null;
  if (!q && !po?.termsCopied) return null;
  const a = po ? supplierAgreed(po, q) : supplierAgreed({ termsCopied: false } as Parameters<typeof supplierAgreed>[0], q);
  const basis = a.basis ? `${a.basis}${a.basisPlace ? ` ${a.basisPlace}` : ""}` : null;
  const lead =
    a.leadDays !== null
      ? `ready ${a.leadDays} day${a.leadDays === 1 ? "" : "s"} ${PO_LEAD_FROM[a.leadFrom ?? "after_payment"] ?? PO_LEAD_FROM.after_payment}`
      : a.leadTime?.trim()
        ? `lead time ${a.leadTime.trim().replace(/[.;,\s]+$/, "")}`
        : null;
  const said = [basis, lead].filter(Boolean).join(", ");
  return {
    ref: q ? `${q.reference ? `${q.reference} of` : "dated"} ${paperDateText(fromDbDate(q.receivedOn))}` : null,
    delivery: said ? `Delivery: ${said}${readyOn ? `, by ${paperDateText(readyOn)}` : ""}.` : null,
    warranty: a.warrantyLine ? `Warranty: ${a.warrantyLine}` : null,
    note: a.paymentNote?.trim() || null,
    notes: a.notes?.trim() || null,
  };
}

export function purchaseOrder(c: PaperCtx): Built {
  const suppliers = suppliersOf(c.o);
  const f = suppliers.find((x) => x.id === c.ref) ?? suppliers[0] ?? null;
  const { lines } = linesOf(c);
  const mine = lines.filter((l) => f && l.supplierId === f.id);
  // The supplier's currency, frozen on its lines (never guessed).
  const currency = mine.find((l) => l.supplierCurrency)?.supplierCurrency ?? null;
  const priced = mine.filter((l) => l.supplierUnitPrice !== null);
  // This supplier's own ready date (one per supplier).
  const readyOn = supplierReadyOf(c.o, f?.id ?? null);
  const tax = poTax(priced);
  const paid = c.o.supplierPaid.map(asSupplierPayment).filter((p) => f && p.supplierId === f.id);
  // Where we stand with this supplier, as on the order's money (supplierPosition): paid, what it bears, still to pay.
  const position = f && currency ? (supplierPositionOf(c.o, fxOf(c.settings, has(c, "expenses"))).find((r) => r.key === `${f.id}:${currency}`) ?? null) : null;
  const borne = c.o.expenses.filter((e) => f && e.borneBy === "supplier" && e.supplierId === f.id);
  const terms = f && currency ? poPaymentTerms(c, f.id, currency, tax.owedMinor) : null;
  const offer = poOffer(c, f?.id ?? null, mine, readyOn);
  const poNumber = (f && c.o.purchaseOrders.find((p) => p.supplierId === f.id)?.number) || null;
  return {
    n: suppliers.length > 1 && f ? suppliers.indexOf(f) + 1 : null,
    checks: [
      check("supplier", "Supplier", f?.name ?? "no item has a supplier", !!f, { required: true, href: "supplier" }),
      check("lines", "Supplier items", `${mine.length} item${mine.length === 1 ? "" : "s"} from the order's item table`, mine.length > 0, {
        required: true,
      }),
      check(
        "prices",
        "Supplier prices",
        !currency ? "no currency on the items" : priced.length === mine.length ? `in ${currency}` : `${mine.length - priced.length} item(s) without a price`,
        mine.length > 0 && priced.length === mine.length && !!currency,
        {
          required: true,
          href: "supplier",
        },
      ),
      check("readyOn", "Ready date", readyOn ? paperDateText(readyOn) : "not set", !!readyOn, { fix: "readyOn" }),
    ],
    doc: {
      party: { name: f?.name ?? "Supplier", address: f?.address ?? null },
      date: fromDbDateOrNull(c.o.supplierOrderedOn) ?? c.today,
      meta: [
        // The purchase order's own number, with the sales order it is for (review 24 Nov: it asked the supplier to
        // quote the SO number).
        ...(poNumber ? [{ label: "PO No.", value: poNumber }] : []),
        { label: poNumber ? "For our order" : "Our order", value: c.o.refNo },
        ...(offer?.ref ? [{ label: "Your offer", value: offer.ref }] : []),
        { label: "Ready by", value: date(readyOn) ?? "to confirm" },
      ],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty, COL.price, COL.amount],
      rows: mine.map((l) => ({
        no: l.no,
        // The supplier reads Chinese: the item's Chinese prints under it on the order in English + 中文.
        item: { item: l.description, model: l.model, zh: l.descriptionZh },
        qty: qty(l.quantity, l.unit),
        price: l.supplierUnitPrice !== null && currency ? money(l.supplierUnitPrice.toString(), currency) : "",
        // Exact: price × quantity in minor units (as what we owe is worked out), not floating point.
        amount:
          l.supplierUnitPrice !== null && currency ? money(fromMinor(multiplyMinor(decimalToMinor(l.supplierUnitPrice), l.quantity.toString())), currency) : "",
      })),
      // Tax added on top: the prices' total, the tax and the total with tax (what we owe the supplier).
      sums:
        tax.added && currency
          ? [
              { label: "Total without tax", value: money(fromMinor(tax.pricesMinor), currency) },
              { label: tax.rate === null ? "Tax" : `Tax ${tax.rate}%`, value: money(fromMinor(tax.owedMinor - tax.pricesMinor), currency) },
            ]
          : [],
      total: currency ? { label: tax.added ? "Total with tax" : "Total", amount: fromMinor(tax.owedMinor), currency } : null,
      foot: null,
      boxTitle: "Terms",
      bullets: [
        offer?.delivery ?? (readyOn ? { label: "Ready by:", value: date(readyOn) } : "Ready date: to be confirmed by the supplier."),
        ...(tax.sentence ? [tax.sentence] : []),
        ...(terms ? [terms] : []),
        ...(offer?.note ? [offer.note] : []),
        ...(offer?.warranty ? [offer.warranty] : []),
        ...paid.map((p) => ({ label: `Paid on ${paperDateText(fromDbDate(p.paidOn))}:`, value: money(p.amount.toString(), p.currency) })),
        // Expenses the supplier bears come off what we owe it (as on the order's money).
        ...borne.map((e) => ({ label: `Charged to you on ${paperDateText(fromDbDate(e.spentOn))}:`, value: money(e.amount.toString(), e.currency) })),
        ...(position && (paid.length || borne.length) ? [{ label: "Still to pay:", value: money(fromMinor(position.toPayMinor), position.currency) }] : []),
        `Please quote our order number ${poNumber ?? c.o.refNo} on every document and on the packing.`,
        ...(c.o.shippingMarks ? [{ label: "Shipping marks:", value: `\n${c.o.shippingMarks}` }] : []),
        ...(offer?.notes ? [offer.notes] : []),
      ],
      bank: null,
      signatures: { left: `For the buyer · ${c.company.name}`, right: `For the supplier · ${f?.name ?? ""}` },
    },
  };
}

export const kg = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export const m3 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 3 });

export function shippingAdvice(c: PaperCtx): Built {
  const ship = shipOf(c);
  const s = ship.primary;
  const blNo = ship.blNo;
  // Once it has sailed, the day it left (as the commercial invoice says), not the booking's ETD (review 24 Nov:
  // "ETD: JAN 10, 2027" printed after the ship left on 24 Nov).
  const sailed = fromDbDateOrNull(s?.departedOn);
  const etd = sailed ?? fromDbDateOrNull(s?.etd);
  const eta = fromDbDateOrNull(s?.eta);
  const rows = itemRows(c, true);
  const goods = rows.map((r) => r.line);
  const sum = (f: (l: (typeof goods)[number]) => number) => goods.reduce((t, l) => t + f(l), 0);
  const air = s?.mode === "air";
  return {
    checks: [
      check("vessel", air ? "Flight" : "Vessel", s?.vessel ?? "needed", !!s?.vessel, { required: true, fix: "vessel" }),
      check("blNo", air ? "AWB number" : "B/L number", blNo ?? "needed", !!blNo, { required: true, fix: "blNo" }),
      check("etd", sailed ? "Left on" : "ETD", etd ? paperDateText(etd) : "needed", !!etd, { required: true, fix: "etd" }),
      check("eta", "ETA", eta ? paperDateText(eta) : "not known", !!eta, { fix: "eta" }),
      check("container", "Container", s?.containerNo ?? "not set", !!s?.containerNo, {
        href: "shipping#shipments",
      }),
      check(
        "packing",
        "Packages and weights",
        c.o.packedAt ? `${sum((l) => l.packages ?? 0)} packages` : "packing list not made",
        !!c.o.packedAt,
        { href: "shipping#packing" },
      ),
    ],
    doc: {
      date: c.today,
      meta: [
        { label: "Order No.", value: c.o.refNo },
        { label: air ? "AWB No." : "B/L No.", value: blNo },
      ],
      heading: c.o.documentTitle,
      columns: [
        COL.no,
        COL.item,
        COL.qty,
        { key: "packages", label: "Packages", width: 76, wrap: true },
        { key: "gross", label: "G.W. (kg)", width: 56, align: "right" },
        { key: "cbm", label: "CBM", width: 44, align: "right" },
      ],
      rows: rows.map(({ line: l, cells }) => ({
        no: cells.no!,
        item: cells.item!,
        qty: cells.qty!,
        packages: l.packages ? countText(l.packages, l.packageType) : "",
        gross: l.grossWeightKg !== null ? kg(Number(l.grossWeightKg)) : "",
        cbm: l.cbm !== null ? m3(Number(l.cbm)) : "",
      })),
      sums: [],
      total: null,
      foot: {
        label: `Total: ${goods.length} item${goods.length === 1 ? "" : "s"}`,
        cells: {
          packages: String(sum((l) => l.packages ?? 0) || ""),
          gross: sum((l) => Number(l.grossWeightKg ?? 0)) ? kg(sum((l) => Number(l.grossWeightKg ?? 0))) : "",
          cbm: sum((l) => Number(l.cbm ?? 0)) ? m3(sum((l) => Number(l.cbm ?? 0))) : "",
        },
      },
      boxTitle: "Shipment",
      bullets: [
        ...(s?.vessel ? [{ label: air ? "Flight:" : "Vessel:", value: s.vessel }] : []),
        ...(blNo ? [{ label: air ? "AWB No.:" : "B/L No.:", value: blNo }] : []),
        ...(s?.containerNo ? [{ label: "Container:", value: `${s.containerNo}${s.containerType ? ` (${s.containerType})` : ""}` }] : []),
        // The ports are in the details under the title.
        ...(etd ? [{ label: sailed ? (air ? "Departed:" : "Sailed on:") : "ETD:", value: date(etd) }] : []),
        ...(eta ? [{ label: "ETA:", value: date(eta) }] : []),
        ...(s?.forwarder ? [{ label: "Forwarder:", value: s.forwarder }] : []),
        ...(c.o.shippingMarks ? [{ label: "Shipping marks:", value: `\n${c.o.shippingMarks}` }] : []),
      ],
      bank: null,
      signatures: null,
      details: detailsOf(c, true),
    },
  };
}
