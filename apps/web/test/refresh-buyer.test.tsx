import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

// A paper's "Refresh from customer": the reason is asked in a window like every other (Modal), so it is named,
// says what happens, keeps the focus inside, closes on Escape and Cancel, and saves only with a reason.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/orders/o1/papers/sales-contract",
  useSearchParams: () => new URLSearchParams(),
}));

const { RefreshBuyer } = await import("@/features/orders/components/paper-checks");

const TITLE = "Refresh the buyer from the customer?";

function Host({ onSave, pending = false }: { onSave: (reason: string) => void; pending?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Refresh from customer
      </button>
      <RefreshBuyer open={open} onClose={() => setOpen(false)} onSave={onSave} pending={pending} changes={["address", "tax no."]} />
    </>
  );
}

function open(onSave = vi.fn(), pending = false) {
  render(<Host onSave={onSave} pending={pending} />);
  const button = screen.getByRole("button", { name: "Refresh from customer" });
  button.focus();
  fireEvent.click(button);
  return { button, onSave };
}

describe("Refresh from customer", () => {
  it("asks why in a named window that says what changed and what happens", () => {
    open();
    const window = screen.getByRole("dialog", { name: TITLE });
    expect(window.getAttribute("aria-modal")).toBe("true");
    expect(window.textContent).toContain("The customer's address, tax no. changed since the order was made.");
    expect(window.textContent).toContain("Documents already made final keep the buyer they were printed with.");
    expect(window.textContent).toContain("Kept in the order's history.");
    expect((screen.getByLabelText("Why?") as HTMLInputElement).maxLength).toBe(300);
  });

  it("puts the focus in the reason, and saves only once one is typed", async () => {
    const { onSave } = open();
    const reason = screen.getByLabelText("Why?") as HTMLInputElement;
    await vi.waitFor(() => expect(document.activeElement).toBe(reason));
    const save = screen.getByRole("button", { name: "Refresh the buyer" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(reason, { target: { value: "  new address  " } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith("new address");
  });

  it("closes on Escape and on Cancel, gives the focus back, and starts empty again", async () => {
    const { button } = open();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Why?")));
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog", { name: TITLE }), { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));

    fireEvent.click(button);
    const reason = screen.getByLabelText("Why?") as HTMLInputElement;
    expect(reason.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("stays open while it saves", () => {
    open(vi.fn(), true);
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog", { name: TITLE }), { key: "Escape" });
    });
    expect(screen.getByRole("dialog", { name: TITLE })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
