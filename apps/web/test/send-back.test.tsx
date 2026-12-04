import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

// Approvals › Send back…: the reason is asked in a window like every other (Modal), so it is named, keeps the
// focus inside, closes on Escape and gives the focus back to the button.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/approvals",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/undo-actions", () => ({ undoAction: vi.fn() }));

const { ApproveButtons } = await import("@/components/money/approval-actions");

const WHAT = "money received · SO-2026-0447 · USD 1,000.00";
const ok = vi.fn(async () => ({ ok: true }));

function open() {
  render(<ApproveButtons approve={ok} sendBack={ok} what={WHAT} />);
  const button = screen.getByRole("button", { name: `Send back ${WHAT}` });
  button.focus();
  fireEvent.click(button);
  return button;
}

describe("Send back…", () => {
  it("asks why in a named window that says what happens", () => {
    open();
    const window = screen.getByRole("dialog", { name: "Send it back" });
    expect(window.getAttribute("aria-modal")).toBe("true");
    expect(window.textContent).toContain("Nothing is recorded");
    const reason = screen.getByLabelText(/Why\?/) as HTMLTextAreaElement;
    expect(reason.required).toBe(true);
    expect(reason.maxLength).toBe(500);
    expect(screen.getByRole("button", { name: "Send back" })).toBeTruthy();
  });

  it("puts the focus in the reason once it is open", async () => {
    open();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Why\?/)));
  });

  it("closes on Escape and on Cancel, and gives the focus back to the button", async () => {
    const button = open();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Why\?/)));
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog", { name: "Send it back" }), { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));

    fireEvent.click(button);
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Why\?/)));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
  });
});
