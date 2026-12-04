import { fromDbDateOrNull } from "@kebo/database";
import {
  DELIVERY_CONDITION_LABEL,
  deliveryConditionOf,
  LINE_CONDITION_LABEL,
  paperDateText,
  SAT_RESULT_LABEL,
  type LineCondition,
} from "@kebo/shared";
import { type PaperOrder, type PaperCtx, type Built, qty, date, bullets, warrantyOf, check, COL, agreedOf, itemRows, linesCheck } from "./paper-common";

/** The factory test kept on Production: the one done, else the one planned. */
export function fatOf(c: { o: PaperOrder }) {
  return c.o.suppliers.find((f) => f.fatDoneOn || f.fatResult) ?? c.o.suppliers.find((f) => f.fatPlannedOn) ?? null;
}

export const FAT_WORD: Record<string, string> = { passed: "Passed", passed_with_remarks: "Passed with remarks", failed: "Failed" };

/** The FAT report from Production's Factory test section. */
export function fatReport(c: PaperCtx, t: NonNullable<ReturnType<typeof fatOf>>): Built {
  const day = fromDbDateOrNull(t.fatDoneOn);
  const result = t.fatResult ? (FAT_WORD[t.fatResult] ?? t.fatResult) : null;
  return {
    checks: [
      check("item", "The factory test", t.supplier?.name ? `at ${t.supplier.name}` : "on Production", true, { required: true, href: "production" }),
      check("done", "Recorded", day ? [`Done ${day}`, result].filter(Boolean).join(" · ") : "no result yet", !!day, { required: true, href: "production" }),
    ],
    doc: {
      date: day ?? c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }, ...(result ? [{ label: "Result", value: result }] : [])],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty, { key: "result", label: "Result", width: 90, wrap: true }],
      rows: itemRows(c, true).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty!, result: result ?? "" })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Factory acceptance test",
      bullets: [
        ...(day ? [{ label: "Date:", value: date(day) }] : []),
        ...(t.supplier?.name ? [{ label: "Supplier:", value: t.supplier.name }] : []),
        ...(t.fatAttendedBy ? [{ label: "Attended by:", value: t.fatAttendedBy.name }] : []),
        ...(t.fatRemarks ? [t.fatRemarks] : []),
      ],
      bank: null,
      signatures: { left: "Tested by", right: "Witnessed by" },
    },
  };
}

/** The FAT report; without a factory test on Production there is nothing to print yet. */
export function report(c: PaperCtx): Built {
  const test = fatOf(c);
  if (test) return fatReport(c, test);
  return {
    checks: [check("item", "The factory test", "no factory test on Production yet", false, { required: true, href: "production" })],
    doc: {
      date: c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty],
      rows: itemRows(c, true).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty! })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Factory acceptance test",
      bullets: [],
      bank: null,
      signatures: { left: "Tested by", right: "Witnessed by" },
    },
  };
}

export function deliveryNote(c: PaperCtx): Built {
  const on = fromDbDateOrNull(c.o.delivery?.deliveredOn);
  // Worked out from the goods lines (the worst of them): the only place a condition is recorded.
  const worked = deliveryConditionOf(c.o.lines.filter((l) => l.type === "goods"));
  const condition = worked ? DELIVERY_CONDITION_LABEL[worked] : null;
  return {
    checks: [
      check("delivered", "Delivered on", on ? paperDateText(on) : "not recorded", !!on, { required: true, href: "delivery" }),
      check("condition", "Condition", condition ? `${condition} (from the items)` : "not recorded on the items", !!condition, { href: "delivery" }),
      linesCheck(c, c.o.lines.filter((l) => l.type === "goods").length),
    ],
    doc: {
      date: on ?? c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns: [
        COL.no,
        COL.item,
        COL.qty,
        { key: "delivered", label: "Delivered", width: 62 },
        { key: "condition", label: "Condition", width: 82, wrap: true },
      ],
      // What reached the customer line by line (the line table's Delivered columns).
      rows: itemRows(c, true).map(({ line: l, cells }) => {
        const got = Number(l.deliveredQty);
        const cond = l.deliveredCondition ? LINE_CONDITION_LABEL[l.deliveredCondition as LineCondition] : null;
        return {
          no: cells.no!,
          item: cells.item!,
          qty: cells.qty!,
          delivered: got > 0 ? qty(l.deliveredQty, l.unit) : on && !l.deliveredCondition ? cells.qty! : "",
          condition: [cond, l.deliveryNote].filter(Boolean).join(" · "),
        };
      }),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Delivery",
      bullets: [
        ...(on ? [{ label: "Delivered on:", value: date(on) }] : []),
        ...(condition ? [{ label: "Condition:", value: condition }] : []),
        ...bullets(c.o.delivery?.note ?? null),
        "Received the goods above in the condition stated.",
      ],
      bank: null,
      signatures: { left: `Delivered by · ${c.company.name}`, right: `Received by · ${c.customer.name}` },
    },
  };
}

export function satCertificate(c: PaperCtx): Built {
  const checks = c.o.satChecks;
  const passed = checks.filter((x) => x.result === "pass" || x.result === "not_applicable").length;
  const failed = checks.filter((x) => x.result === "fail").length;
  const on = fromDbDateOrNull(c.o.delivery?.satDoneOn);
  return {
    checks: [
      check(
        "checks",
        "SAT checks",
        checks.length ? `${passed} of ${checks.length} passed${failed ? `, ${failed} failed` : ""}` : "no SAT list yet",
        checks.length > 0 && passed === checks.length,
        {
          required: true,
          href: "delivery",
        },
      ),
      check("done", "Signed off on", on ? paperDateText(on) : "not yet", !!on, { required: true, href: "delivery" }),
      check("by", "Signed by", c.o.delivery?.satSignedBy ?? "not recorded", !!c.o.delivery?.satSignedBy, { href: "delivery" }),
      check("warranty", "Warranty", agreedOf(c.o).warranty ? "as agreed" : c.settings.sales.warrantyTerms ? "from Settings" : "not set", !!warrantyOf(c), {
        href: "/settings/sales",
      }),
    ],
    doc: {
      date: on ?? c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "check", label: "Check" },
        { key: "result", label: "Result", width: 62 },
        { key: "note", label: "Note", width: 130, wrap: true },
      ],
      rows: checks.map((x, i) => ({ no: String(i + 1), check: x.item, result: SAT_RESULT_LABEL[x.result], note: x.note ?? "" })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Result",
      bullets: [
        ...(on ? [`Machine accepted by the customer on ${paperDateText(on)}.`] : []),
        ...(on ? [{ label: "Warranty starts:", value: date(on) }] : []),
        ...bullets(warrantyOf(c)),
        ...(c.o.delivery?.satSignedBy ? [{ label: "Signed for the customer:", value: c.o.delivery.satSignedBy }] : []),
        ...(c.o.delivery?.satEngineer ? [{ label: "Our engineer:", value: c.o.delivery.satEngineer.name }] : []),
      ],
      bank: null,
      signatures: { left: `For the seller · ${c.company.name}`, right: `For the buyer · ${c.customer.name}` },
    },
  };
}
