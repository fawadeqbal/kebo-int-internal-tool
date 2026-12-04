import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { OrderFile } from "@/lib/types-files";

// An order's file › Rename and Delete: windows like every other (the kit's Modal), so they are named, put the focus
// in them, close on Escape and Cancel and give the focus back, and cannot be closed while saving.
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh }),
  usePathname: () => "/orders/o1/files",
  useSearchParams: () => new URLSearchParams(),
}));
const fileUpdateAction = vi.fn();
const fileRemoveAction = vi.fn();
vi.mock("@/lib/file-actions", () => ({ fileUpdateAction, fileRemoveAction, fileAttachAction: vi.fn() }));
vi.mock("@/lib/send-actions", () => ({ emailOutAction: vi.fn(), noteSentAction: vi.fn(), noteSharedAction: vi.fn() }));

const { FileToolsProvider, useFileTools } = await import("@/components/files/file-tools");

const file = {
  id: "attachment:a1",
  source: "attachment",
  sourceId: "a1",
  name: "Packing list.pdf",
  size: 1000,
  type: "application/pdf",
  kind: "other",
  kindLabel: "Other",
  note: null,
  attachedTo: { link: "order", label: "SO-2026-0447", href: "/orders/o1" },
  step: null,
  stepLabel: "",
  section: null,
  sectionLabel: null,
  group: "documents",
  by: null,
  at: "2026-12-01T10:00:00Z",
  href: "/files/a1",
  viewHref: "/files/a1?view=1",
  version: 1,
  versions: [],
  can: { rename: true, describe: true, attach: true, replace: true, remove: true },
} as unknown as OrderFile;

function Opener({ kind }: { kind: "rename" | "delete" }) {
  const tools = useFileTools()!;
  return (
    <button type="button" onClick={() => tools.open(kind === "rename" ? { kind, file } : { kind, files: [file] })}>
      {kind}
    </button>
  );
}

function open(kind: "rename" | "delete") {
  render(
    <FileToolsProvider orderId="o1" files={[file]} targets={[]} share={{ refNo: "SO-2026-0447" } as never}>
      <Opener kind={kind} />
    </FileToolsProvider>,
  );
  const button = screen.getByRole("button", { name: kind });
  button.focus();
  fireEvent.click(button);
  return button;
}

describe("an order file's windows", () => {
  it("Rename: named, the name in focus without its type, Cancel then Rename; Escape closes and gives the focus back", async () => {
    const button = open("rename");
    const window = screen.getByRole("dialog", { name: "Rename" });
    expect(window.getAttribute("aria-modal")).toBe("true");
    expect(window.textContent).toContain("Keeps its type (.pdf).");
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    expect(name.value).toBe("Packing list");
    await vi.waitFor(() => expect(document.activeElement).toBe(name));
    const buttons = [...window.querySelectorAll("form button")].map((b) => b.textContent);
    expect(buttons).toEqual(["Cancel", "Rename"]);
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("Rename saves the new name and closes; a refusal is said and it stays open", async () => {
    fileUpdateAction.mockResolvedValueOnce({ ok: false, message: "That name is taken." }).mockResolvedValueOnce({ ok: true });
    open("rename");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Packing list v2" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    });
    expect(fileUpdateAction).toHaveBeenCalledWith("o1", "attachment", "a1", { name: "Packing list v2" });
    expect(screen.getByRole("dialog").textContent).toContain("That name is taken.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("Delete: cannot be closed while it is deleting", async () => {
    let finish: (v: { ok: true }) => void = () => {};
    fileRemoveAction.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    open("delete");
    const window = screen.getByRole("dialog", { name: "Delete Packing list.pdf?" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => finish({ ok: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Delete with none of the chosen files yours to delete: Delete cannot be pressed, Cancel can", () => {
    const theirs = { ...file, can: { ...file.can, remove: false } } as OrderFile;
    function Theirs() {
      const tools = useFileTools()!;
      return (
        <button type="button" onClick={() => tools.open({ kind: "delete", files: [theirs] })}>
          delete theirs
        </button>
      );
    }
    render(
      <FileToolsProvider orderId="o1" files={[theirs]} targets={[]} share={{ refNo: "SO-2026-0447" } as never}>
        <Theirs />
      </FileToolsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "delete theirs" }));
    const window = screen.getByRole("dialog", { name: "Delete 0 files?" });
    expect(window.textContent).toContain("1 of those chosen are not yours to delete and stay.");
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
    const cancel = screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
