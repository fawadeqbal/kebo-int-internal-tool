import { describe, expect, it } from "vitest";
import { checkSummary, differenceLines, type LedgerCheck, type LedgerDifference } from "../src/modules/ledger/check";

// The deploy prints the ledger check in GitHub Actions' log, which a public repository shows to anyone: there it says
// how many of each kind differ, never a company's names or figures. On the server, the full lines.
const d = (kind: LedgerDifference["kind"], key: string, currency: string, ledger: string, expected: string): LedgerDifference => ({ kind, key, currency, ledger, expected });
const differences = [
  d("account", "Cash", "USD", "141482.30", "147800.30"),
  d("order", "ORD-0042", "USD", "100.00", "90.00"),
  d("order", "ORD-0043", "USD", "5.00", "0.00"),
  d("credit", "Acme Trading", "EUR", "10.00", "0.00"),
];

describe("the ledger check's lines", () => {
  it("with amounts: each difference, whose, and both figures", () => {
    expect(differenceLines(differences, true)).toEqual([
      "  account Cash (USD): ledger 141482.30, today's figures 147800.30",
      "  order ORD-0042 (USD): ledger 100.00, today's figures 90.00",
      "  order ORD-0043 (USD): ledger 5.00, today's figures 0.00",
      "  credit Acme Trading (EUR): ledger 10.00, today's figures 0.00",
    ]);
  });

  it("without: how many of each kind in each currency, and no name or figure", () => {
    const lines = differenceLines(differences, false);
    expect(lines).toEqual(["  1 × account (USD)", "  2 × order (USD)", "  1 × credit (EUR)"]);
    for (const secret of ["Cash", "ORD-0042", "Acme", "141482", "147800", "100.00"]) expect(lines.join("\n")).not.toContain(secret);
  });

  it("at most 30 lines with amounts; none when nothing differs", () => {
    expect(differenceLines(Array.from({ length: 40 }, (_, i) => d("order", `ORD-${i}`, "USD", "1.00", "0.00")), true)).toHaveLength(30);
    expect(differenceLines([], false)).toEqual([]);
  });

  it("every company's check in a few lines, no slug, name or figure", () => {
    const check = (diffs: LedgerDifference[]): LedgerCheck => ({ checked: { orders: 18, supplierParts: 18, accounts: 1, staff: 0, credits: 3, groups: 82 }, differences: diffs });
    expect(checkSummary([check([]), check(differences.slice(0, 2)), check(differences.slice(2))])).toEqual([
      "the ledger of 3 companies checked: 2 with differences",
      "  1 × account (USD)",
      "  2 × order (USD)",
      "  1 × credit (EUR)",
    ]);
    expect(checkSummary([check([])])).toEqual(["the ledger of 1 company checked: no difference"]);
  });
});
