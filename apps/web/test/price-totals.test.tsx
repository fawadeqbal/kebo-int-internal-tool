import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// A quotation option's figures (PriceTotals): written once, drawn in the window's footer (a row, a minus before the
// discount) or under the sheet (a grid); cost, profit and margin only for people who see costs.
vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/inquiries/d1", useSearchParams: () => new URLSearchParams() }));

const { PriceTotals } = await import("@/features/deals/components/price-editor");

const offers = { currency: "USD", defaultMargin: 20, mainCurrency: "USD", rates: {}, offers: [], items: [{ id: "i1", no: 1, name: "Pump", quantity: "2", unit: "pcs" }] } as never;
const state = (options: number) =>
  ({
    currency: "USD",
    incoterm: "FOB",
    options: Array.from({ length: options }, (_, n) => ({ key: `k${n}`, supplierQuoteId: null, leadTime: "", leadDays: "", leadFrom: "after_payment", discount: "100", prices: { i1: "1500" }, charges: [], costs: {} })),
  }) as never;

function show(o: { inline?: boolean; showCosts?: boolean; options?: number }) {
  return render(<PriceTotals s={state(o.options ?? 1)} setS={() => {}} offers={offers} showCosts={o.showCosts ?? false} active={0} inline={o.inline} />).container;
}

describe("an option's figures", () => {
  it("in the footer: subtotal, a minus before the discount box, the total", () => {
    const box = show({});
    const figures = box.querySelector("dl")!;
    expect(figures.className).toContain("flex");
    expect(figures.textContent).toContain("Subtotal");
    expect(figures.textContent).toContain("−");
    expect((screen.getByLabelText("Discount") as HTMLInputElement).value).toBe("100.00");
    expect(figures.textContent).toContain("Total");
    expect(figures.textContent).not.toContain("Margin");
  });

  it("under the sheet: the same figures in a grid, no minus; with two options the total names the option", () => {
    const box = show({ inline: true, options: 2 });
    const figures = box.querySelector("dl")!;
    expect(figures.className).toContain("grid");
    expect(figures.textContent).not.toContain("−");
    expect(figures.textContent).toContain("Option A total");
  });

  it("cost, profit and margin for people who see costs", () => {
    const figures = show({ showCosts: true }).querySelector("dl")!;
    for (const label of ["Cost", "Profit", "Margin"]) expect(figures.textContent).toContain(label);
  });

  it("a discount typed in goes to the option it was typed for", () => {
    const setS = vi.fn();
    const s = state(2);
    render(<PriceTotals s={s} setS={setS} offers={offers} showCosts={false} active={1} />);
    fireEvent.change(screen.getByLabelText("Discount"), { target: { value: "250" } });
    const next = (setS.mock.calls.at(-1)![0] as (st: typeof s) => { options: { discount: string }[] })(s);
    expect(next.options.map((o) => o.discount)).toEqual(["100", "250"]);
  });
});
