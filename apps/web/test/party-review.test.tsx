import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { CustomerInput } from "@kebo/shared";

// Customers › Excel › a filled file: its rows are checked in a window like every other (Modal): named, Tab kept
// inside, Escape closes it except while adding, and what was added is said in the same window.
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh }),
  usePathname: () => "/customers",
  useSearchParams: () => new URLSearchParams(),
}));

const { PartyReview } = await import("@/components/sheets/party-excel");

const input = { name: "Kabul Medical" } as unknown as CustomerInput;
const read = {
  items: [
    { name: "Kabul Medical", detail: "Afghanistan · 1 contact", rows: [2], input, problem: null },
    { name: "No country", detail: "", rows: [3], input: null, problem: "Choose the country" },
  ],
  unused: ["Fax"],
  error: null,
};

function show(add = vi.fn(async () => ({ ok: true as const, result: { added: 1, skipped: [] } }))) {
  const onClose = vi.fn();
  render(<PartyReview file="customers.xlsx" read={read} one="customer" many="customers" add={add} onClose={onClose} />);
  return { add, onClose };
}

describe("the check of an uploaded customers file", () => {
  it("is a named window that lists the rows, says what is left out, and adds only the good ones", async () => {
    const { add } = show();
    const window = screen.getByRole("dialog", { name: "New customers from customers.xlsx" });
    expect(window.getAttribute("aria-modal")).toBe("true");
    expect(window.textContent).toContain("1 customer to add.");
    expect(window.textContent).toContain("1 customer with a problem is left out");
    expect(window.textContent).toContain("Not used: “Fax”.");
    expect(window.textContent).toContain("Row 3: Choose the country");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 1 customer" }));
    });
    expect(add).toHaveBeenCalledWith([input]);
    expect(screen.getByRole("dialog", { name: "1 customer added" })).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
    // ✕ at the top and Close at the bottom.
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Add 1 customer" })).toBeNull();
  });

  it("closes on Escape and Cancel, but not while adding", async () => {
    let finish: (v: { ok: true; result: { added: number; skipped: never[] } }) => void = () => {};
    const add = vi.fn(() => new Promise<{ ok: true; result: { added: number; skipped: never[] } }>((r) => (finish = r)));
    const { onClose } = show(add);
    const window = screen.getByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Add 1 customer" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish({ ok: true, result: { added: 1, skipped: [] } }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says why the adding failed, and stays open", async () => {
    const add = vi.fn(async () => ({ ok: false as const, message: "Could not add the customers." }));
    const { onClose } = show(add);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 1 customer" }));
    });
    expect(screen.getByRole("alert").textContent).toBe("Could not add the customers.");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
