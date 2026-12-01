import type { ComponentProps } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { docFootCell, KeboDoc } from "@/components/print/kebo-doc";

// Where a paper may go on to the next page (30 Nov 2026). The column names repeat on every page, so a total that
// went over alone printed under them with no items between ("Item · Description · Amount", then the total). The
// total stays with the last item: when it does not fit, that item goes over with it.

type Line = { no: string; name: string };
type More = Partial<ComponentProps<typeof KeboDoc<Line>>>;

const TOTAL = { label: "Total FOB Price :", words: "USD One Hundred Eight Thousand only", amount: "USD 108,000.00" };

const sheet = (more: More) =>
  render(
    <KeboDoc<Line>
      company={{ name: "Shandong Kebo International Trade Co., Ltd.", stamp: null } as never}
      customer={{ name: "Example Pharma (Pvt.) Ltd.", country: "PK" } as never}
      title="COMMERCIAL  INVOICE"
      numberLabel="Invoice No."
      number="CI-2026-0031"
      date="2027-02-18"
      columns={[
        { label: "Item", render: (l) => l.no },
        { label: "Description", render: (l) => l.name },
      ]}
      rows={[
        { no: "1", name: "Vial filling machine" },
        { no: "2", name: "Spare parts kit" },
      ]}
      bullets={[]}
      {...more}
    />,
  );

describe("a paper going on to the next page", () => {
  it("the total stays with the last item, and is never cut in two", () => {
    sheet({ total: TOTAL });
    const row = screen.getByText("USD 108,000.00").closest("tr")!;
    expect(row.style.breakBefore).toBe("avoid");
    expect(row.style.breakInside).toBe("avoid");
  });

  it("a quotation's options: each option's total stays with that option's last item", () => {
    sheet({
      rows: [],
      groups: [
        { heading: "OPTION A", rows: [{ no: "1", name: "Vial filling machine" }], total: { ...TOTAL, amount: "USD 68,000.00" } },
        { heading: "OPTION B", rows: [{ no: "1", name: "Vial capping machine" }], total: { ...TOTAL, amount: "USD 24,500.00" } },
      ],
    });
    for (const amount of ["USD 68,000.00", "USD 24,500.00"])
      expect(screen.getByText(amount).closest("tr")!.style.breakBefore).toBe("avoid");
  });

  it("a totals row a page gives (the packing list's Total) stays with the last item too: the table's last row never starts a page", () => {
    const { container } = sheet({
      foot: (
        <tr>
          <td colSpan={2} style={docFootCell()}>
            Total
          </td>
        </tr>
      ),
    });
    expect(screen.getByText("Total").closest("tr")).toBe(container.querySelector(".kebo-doc table > tbody > tr:last-child"));
    expect(container.querySelector("style")!.textContent).toMatch(/\.kebo-doc table > tbody > tr:last-child \{ break-before: avoid; \}/);
  });
});
