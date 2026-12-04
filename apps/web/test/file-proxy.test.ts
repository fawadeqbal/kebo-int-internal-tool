// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// The file routes' shared rules (lib/file-proxy.ts): same site only for uploads, one non-empty file, the named
// fields passed on trimmed, the API's answer and a file's headers passed back as they came.
vi.mock("server-only", () => ({}));
const apiFetch = vi.fn<(path: string, init?: { method?: string; body?: FormData; query?: unknown }) => Promise<Response>>();
vi.mock("@/lib/api", () => ({ apiFetch }));

const { fileHeaders, formFile, passFile, sameSite, sendUpload, uploadRoute } = await import("@/lib/file-proxy");

const ID = "0b9f8a52-3c1e-4d7a-9f0e-2a6b1c4d5e6f";

function upload(fields: Record<string, string | File>, origin: string | null = "https://desk.example.com") {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const headers: Record<string, string> = { host: "desk.example.com" };
  if (origin) headers.origin = origin;
  return new Request("https://desk.example.com/files/x", { method: "POST", body: form, headers });
}
const pdf = () => new File(["%PDF-1.4"], "slip.pdf", { type: "application/pdf" });

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(Response.json({ id: "f1" }, { status: 201 }));
});

describe("file routes", () => {
  it("takes uploads from this site only", () => {
    expect(sameSite(upload({}, "https://desk.example.com"))).toBe(true);
    expect(sameSite(upload({}, "https://elsewhere.example.com"))).toBe(false);
    expect(sameSite(upload({}, null))).toBe(false);
  });

  it("wants one non-empty file, and says so in the route's words", async () => {
    const none = await formFile(upload({ note: "x" }), "Choose the receipt.");
    expect(none).toBeInstanceOf(Response);
    expect(await (none as Response).json()).toEqual({ error: "Choose the receipt." });
    const empty = await formFile(upload({ file: new File([], "empty.pdf") }), "Choose the receipt.");
    expect((empty as Response).status).toBe(400);
    const got = await formFile(upload({ file: pdf() }), "Choose the receipt.");
    expect(got).not.toBeInstanceOf(Response);
  });

  it("sends the file and only the named fields, trimmed, and passes the API's answer back", async () => {
    const res = await sendUpload(upload({ file: pdf(), kind: " urs ", note: "", other: "dropped" }), "/inquiries/1/files", "Choose a file.", ["kind", "note"]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "f1" });
    const [path, init] = apiFetch.mock.calls[0]!;
    expect(path).toBe("/inquiries/1/files");
    expect(init?.method).toBe("POST");
    const body = init!.body!;
    expect((body.get("file") as File).name).toBe("slip.pdf");
    expect(body.get("kind")).toBe("urs");
    expect(body.has("note")).toBe(false);
    expect(body.has("other")).toBe(false);
  });

  it("refuses another site's post before reading it", async () => {
    const res = await sendUpload(upload({ file: pdf() }, "https://elsewhere.example.com"), "/orders/1/files", "Choose a file.");
    expect(res.status).toBe(403);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("an upload route checks the id, then sends to the record's path with its fields", async () => {
    const { POST } = uploadRoute((id) => `/orders/${id}/files`, "Choose a file.", ["packageNo"]);
    const bad = await POST(upload({ file: pdf() }), { params: Promise.resolve({ id: "not-an-id" }) });
    expect(bad.status).toBe(404);
    const ok = await POST(upload({ file: pdf(), packageNo: "3" }), { params: Promise.resolve({ id: ID }) });
    expect(ok.status).toBe(201);
    expect(apiFetch.mock.calls[0]![0]).toBe(`/orders/${ID}/files`);
    expect(apiFetch.mock.calls[0]![1]!.body!.get("packageNo")).toBe("3");
  });

  it("passes a file's own headers on, and a refusal in the API's words", async () => {
    const zip = new Response("PK", {
      headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="files.zip"', "set-cookie": "a=b", "x-content-type-options": "nosniff" },
    });
    const h = fileHeaders(zip);
    expect(h.get("content-type")).toBe("application/zip");
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("set-cookie")).toBeNull();
    const passed = await passFile(zip);
    expect(passed.status).toBe(200);
    expect(await passed.text()).toBe("PK");
    const refused = await passFile(Response.json({ error: "You may not see this order." }, { status: 403 }));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe("You may not see this order.");
    expect(await (await passFile(new Response("", { status: 404 }))).text()).toBe("Not found");
  });
});
