import { apiFetch } from "@/lib/api";
import { passFile, uploadRoute } from "@/lib/file-proxy";
import { UUID } from "@/lib/ids";

// factory_payment: a link from before R3 of the rename.
const REF = /^(attachment|payment|supplier_payment|factory_payment|expense):[0-9a-f-]{36}$/i;

/** Some files of an order (?files=attachment:<id>,…), or all of them, in one zip; the API checks who may see each. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  const files = (new URL(req.url).searchParams.get("files") ?? "").split(",").filter((f) => REF.test(f));
  return passFile(await apiFetch(`/orders/${id}/files/zip`, { query: files.length ? { files: files.join(",") } : undefined }));
}

/** A file added on the order (multipart: file, step or section, kind, note, attachTo, packageNo), sent from the browser. */
export const { POST } = uploadRoute((id) => `/orders/${id}/files`, "Choose a file to upload.", ["step", "section", "kind", "note", "attachTo", "packageNo"]);
