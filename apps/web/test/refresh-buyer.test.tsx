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
    const box = screen.getByRole("dialog", { name: TITLE });
    expect(box.getAttribute("aria-modal")).toBe("true");
    expect(box.textContent).toContain("The customer's address, tax no. changed since the order was made.");
    expect(box.textContent).toContain("Documents already made final keep the buyer they were printed with.");
    const reason = screen.getByLabelText("Why?") as HTMLInputElement;
    expect(reason.maxLength).toBe(300);
    // The hint under the field is read with it.
    expect(document.getElementById(reason.getAttribute("aria-describedby")!)?.textContent).toBe("Kept in the order's history.");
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

  it("closes on Escape and on Cancel, and gives the focus back", async () => {
    const { button } = open();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Why?")));
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog", { name: TITLE }), { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));

    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("asks before a typed reason is thrown away, and opens empty again", async () => {
    const { button } = open();
    const reason = screen.getByLabelText("Why?");
    await vi.waitFor(() => expect(document.activeElement).toBe(reason));
    fireEvent.keyDown(reason, { key: "n" });
    fireEvent.change(reason, { target: { value: "new address" } });
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog", { name: TITLE }), { key: "Escape" });
    });
    // Still open, with the question over it.
    expect(screen.getByRole("alertdialog", { name: "Discard your change?" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: TITLE, hidden: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(button);
    expect((screen.getByLabelText("Why?") as HTMLInputElement).value).toBe("");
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
