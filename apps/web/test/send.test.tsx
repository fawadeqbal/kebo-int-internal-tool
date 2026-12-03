import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { EmailPanel, ShareButton, ShareNow, type Outgoing } from "@/components/send/send";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

const ci: Outgoing = { key: "commercial-invoice", name: "Commercial invoice CI-2026-0572.pdf", download: "/pdf/commercial-invoice/1", paper: "commercial-invoice" };
const pl: Outgoing = { key: "packing-list", name: "Packing list PL-2026-0572.pdf", download: "/pdf/packing-list/1", paper: "packing-list" };

/** Email and Share (design 26 Nov 2026): two buttons for everything that goes out, set by props. */
describe("Email and Share", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  });

  it("Email: from the app, or I'll send it myself (my mail app, or I sent it already: how and when)", () => {
    const emailAction = vi.fn(async () => ({ ok: true }));
    const markAction = vi.fn(async () => ({ ok: true }));
    render(
      <EmailPanel
        title="Email the commercial invoice"
        onClose={() => {}}
        items={[ci, pl]}
        to={{ name: "Ayesha Khan", email: "ayesha@vp.test", cc: "boss@vp.test" }}
        subject={(chosen) => (chosen.length > 1 ? "Documents" : "Commercial invoice")}
        message="Dear Ayesha"
        emailAction={emailAction}
        markAction={markAction}
        today="2026-11-26"
      />,
    );
    const w = screen.getByRole("dialog", { name: "Email the commercial invoice" });
    // From the app: who to, the copy, the subject; the order's other document offered, not ticked.
    expect(within(w).getByLabelText(/^To/)).toHaveProperty("value", "ayesha@vp.test");
    expect(within(w).getByLabelText(/^Copy/)).toHaveProperty("value", "boss@vp.test");
    expect(within(w).getByLabelText("Subject")).toHaveProperty("value", "Commercial invoice");
    const also = within(w).getByRole("checkbox", { name: /Packing list/ });
    expect(also).toHaveProperty("checked", false);
    fireEvent.click(also);
    expect(within(w).getByLabelText("Subject")).toHaveProperty("value", "Documents");
    expect(within(w).getByRole("button", { name: /Send 2/ })).toBeTruthy();
    // Myself: the mail app first; or it went already, how and when.
    fireEvent.click(within(w).getByText("I'll send it myself"));
    expect(within(w).getByRole("button", { name: /Open my mail app/ })).toBeTruthy();
    fireEvent.click(within(w).getByText("I sent it already"));
    expect(within(w).getByLabelText("How")).toBeTruthy();
    expect(within(w).getByLabelText(/Sent on/)).toBeTruthy();
    expect(within(w).getByRole("button", { name: /Note 2 as sent/ })).toBeTruthy();
  });

  it("Email without a place to note it offers only the mail app among the ways to send it yourself", () => {
    render(
      <EmailPanel title="Email statement" onClose={() => {}} items={[ci]} to={null} subject="Statement" message="" emailAction={async () => ({ ok: true })} today="2026-11-26" />,
    );
    fireEvent.click(screen.getByText("I'll send it myself"));
    expect(screen.queryByText("I sent it already")).toBeNull();
    expect(screen.getByRole("button", { name: /Open my mail app/ })).toBeTruthy();
  });

  it("Share: WhatsApp opens with the message to their number, the PDF downloads, and it is noted", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const noteAction = vi.fn(async () => ({ ok: true }));
    render(<ShareButton items={[ci]} message="Dear Ayesha, attached." to={{ name: "Ayesha Khan", phone: "+92 300 555 1234" }} noteAction={noteAction} />);
    fireEvent.click(screen.getByRole("button", { name: /^Share$/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /WhatsApp/ }));
    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    expect(open.mock.calls[0]![0]).toBe(`https://wa.me/923005551234?text=${encodeURIComponent("Dear Ayesha, attached.")}`);
    await vi.waitFor(() => expect(noteAction).toHaveBeenCalledWith("whatsapp"));
    open.mockRestore();
  });

  it("Share that marks something sent asks first", async () => {
    vi.spyOn(window, "open").mockImplementation(() => null);
    const noteAction = vi.fn(async () => ({ ok: true }));
    render(<ShareButton items={[ci]} message="Hi" noteAction={noteAction} ask={{ question: "Mark R1 as sent {via}?", confirmLabel: "Mark R1 as sent" }} />);
    fireEvent.click(screen.getByRole("button", { name: /^Share$/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /WhatsApp/ }));
    await vi.waitFor(() => expect(screen.getByText("Mark R1 as sent on WhatsApp?")).toBeTruthy());
    expect(noteAction).not.toHaveBeenCalled();
  });
});

/** A PDF the test hands over piece by piece: first nothing (being made), then its answer, then its bytes. */
function slowPdf(size = 4096) {
  let push!: (b: Uint8Array) => void;
  let end!: () => void;
  let answer!: (r: Response) => void;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      push = (b) => c.enqueue(b);
      end = () => c.close();
    },
  });
  const res = new Promise<Response>((r) => (answer = r));
  const fetch = vi.fn((_url: string, _init?: RequestInit) => res);
  return { fetch, answer: () => answer(new Response(body, { headers: { "content-type": "application/pdf", "content-length": String(size) } })), push, end };
}
const whole = (size = 4096) => vi.fn(async () => new Response(new Uint8Array(size), { headers: { "content-type": "application/pdf", "content-length": String(size) } }));

/** Share on a phone: the phone's own share sheet, after a window that shows the files being made and downloaded. */
describe("Share on a phone", () => {
  const set = (key: string, value: unknown) => Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
  const share = vi.fn(async (_d: ShareData) => {});
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }));
    share.mockReset().mockImplementation(async () => {});
    set("share", share);
    set("canShare", () => true);
  });
  afterEach(() => {
    for (const key of ["share", "canShare", "userActivation"]) delete (navigator as unknown as Record<string, unknown>)[key];
    vi.unstubAllGlobals();
  });
  const tapShare = () => fireEvent.click(screen.getByRole("button", { name: /^Share$/ }));

  it("shows the PDF being made, then downloading (how much of how much), then opens the share sheet with it", async () => {
    const pdf = slowPdf();
    vi.stubGlobal("fetch", pdf.fetch);
    const noteAction = vi.fn(async () => ({ ok: true }));
    render(<ShareButton items={[ci]} message="Dear Ayesha" noteAction={noteAction} />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "Getting it ready to share" });
    expect(within(w).getByText("Making the PDF…")).toBeTruthy();
    expect(within(w).getByRole("progressbar", { name: /being made/ })).toBeTruthy();
    expect(pdf.fetch.mock.calls[0]![0]).toBe(ci.download);
    pdf.answer();
    pdf.push(new Uint8Array(1024));
    await within(w).findByText("Downloading · 1 KB of 4 KB · 25%");
    expect(within(w).getByRole("progressbar", { name: /downloading/ }).getAttribute("aria-valuenow")).toBe("25");
    pdf.push(new Uint8Array(3072));
    pdf.end();
    // Still within the tap (no userActivation here): the share sheet opens by itself, with the file and the words.
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const sent = share.mock.calls[0]![0];
    expect(sent.files?.[0]?.name).toBe(ci.name);
    expect(sent.files?.[0]?.size).toBe(4096);
    expect(sent.text).toBe("Dear Ayesha");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(noteAction).toHaveBeenCalledWith("share");
  });

  it("once the tap no longer counts (a slow PDF), it says Ready and Share opens the sheet with one more tap", async () => {
    vi.stubGlobal("fetch", whole());
    set("userActivation", { isActive: false, hasBeenActive: true });
    render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "Ready to share" });
    expect(within(w).getByText("Ready · 4 KB")).toBeTruthy();
    expect(share).not.toHaveBeenCalled();
    fireEvent.click(within(w).getByRole("button", { name: /Share/ }));
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  });

  it("the share sheet closed without an app: it stays ready, and says so", async () => {
    vi.stubGlobal("fetch", whole());
    share.mockImplementation(async () => {
      throw new DOMException("Share canceled", "AbortError");
    });
    const noteAction = vi.fn(async () => ({ ok: true }));
    render(<ShareButton items={[ci]} message="Hi" noteAction={noteAction} />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "Ready to share" });
    expect(within(w).getByText("Not shared: no app was chosen.")).toBeTruthy();
    expect(within(w).getByRole("button", { name: /Share/ })).toBeTruthy();
    expect(noteAction).not.toHaveBeenCalled();
  });

  it("a PDF that could not be made says why, and Try again fetches only what failed", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(new Uint8Array(2048), { headers: { "content-length": "2048" } }))
      .mockResolvedValueOnce(new Response("down", { status: 502 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(1024), { headers: { "content-length": "1024" } }));
    vi.stubGlobal("fetch", fetch);
    render(<ShareButton items={[ci, pl]} message="Hi" />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "1 of 2 could not be got ready" });
    expect(within(w).getByText("Ready · 2 KB")).toBeTruthy();
    expect(within(w).getByText("The PDF could not be made (502).")).toBeTruthy();
    expect(share).not.toHaveBeenCalled();
    fireEvent.click(within(w).getByRole("button", { name: /Try again/ }));
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2]![0]).toBe(pl.download);
    expect(share.mock.calls[0]![0].files?.map((f) => f.name)).toEqual([ci.name, pl.name]);
  });

  it("no connection says so, not a code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "Could not get it ready" });
    expect(within(w).getByText("No connection: check it and try again.")).toBeTruthy();
  });

  it("a browser that cannot share these files offers Download (the file already fetched)", async () => {
    vi.stubGlobal("fetch", whole());
    set("canShare", (d?: ShareData) => !d?.files);
    // jsdom has no object URLs: the file fetched is saved through one.
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:pdf"), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "This browser cannot share files" });
    fireEvent.click(within(w).getByRole("button", { name: /Download/ }));
    expect(click).toHaveBeenCalledTimes(1);
    expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe(ci.name);
    expect(screen.queryByRole("dialog")).toBeNull();
    click.mockRestore();
  });

  it("a share started from a ⋯ menu (on mount) still comes through React's dev double mount", async () => {
    vi.stubGlobal("fetch", whole());
    render(
      <StrictMode>
        <ShareNow share={{ items: [ci], message: "Hi" }} at={() => document.body} />
      </StrictMode>,
    );
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  });

  it("Share tapped, and the phone refuses the files themselves: it says so and offers Download", async () => {
    vi.stubGlobal("fetch", whole());
    set("userActivation", { isActive: false, hasBeenActive: true });
    share.mockImplementation(async () => {
      throw new DOMException("Permission denied", "NotAllowedError");
    });
    render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Ready to share" })).getByRole("button", { name: /Share/ }));
    const w = await screen.findByRole("dialog", { name: "The phone would not share these" });
    expect(within(w).getByRole("button", { name: /Download/ })).toBeTruthy();
  });

  it("every file came but the share sheet did not open: it says so, and Try again opens it, not a new download", async () => {
    const fetch = whole();
    vi.stubGlobal("fetch", fetch);
    share.mockImplementationOnce(async () => {
      throw new DOMException("Share failed", "DataError");
    });
    render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "The share sheet did not open" });
    expect(within(w).getByText("The browser said: Share failed")).toBeTruthy();
    fireEvent.click(within(w).getByRole("button", { name: /Try again/ }));
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("the page left while the file comes: no share sheet opens for a window that is gone", async () => {
    vi.stubGlobal("fetch", whole());
    const { unmount } = render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    unmount();
    await new Promise((r) => setTimeout(r, 20));
    expect(share).not.toHaveBeenCalled();
  });

  it("Stop while it is being made stops the download and closes", async () => {
    const pdf = slowPdf();
    vi.stubGlobal("fetch", pdf.fetch);
    render(<ShareButton items={[ci]} message="Hi" />);
    tapShare();
    const w = await screen.findByRole("dialog", { name: "Getting it ready to share" });
    fireEvent.click(within(w).getByRole("button", { name: "Stop" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pdf.fetch.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    pdf.answer();
    pdf.end();
    await new Promise((r) => setTimeout(r, 0));
    expect(share).not.toHaveBeenCalled();
  });
});

