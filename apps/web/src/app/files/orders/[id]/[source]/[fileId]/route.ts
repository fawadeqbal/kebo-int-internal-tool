import { sendUpload } from "@/lib/file-proxy";
import { UUID } from "@/lib/ids";

// "factory_payment": a link from before R3 of the rename.
const SOURCES = new Set(["attachment", "payment", "supplier_payment", "factory_payment", "expense"]);

/** Replace with a newer one (multipart: file). The deal's files keep the old one as an earlier version. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; source: string; fileId: string }> }) {
  const { id, source, fileId } = await params;
  if (!UUID.test(id) || !UUID.test(fileId) || !SOURCES.has(source)) return Response.json({ error: "Not found" }, { status: 404 });
  return sendUpload(req, `/orders/${id}/files/${source}/${fileId}/replace`, "Choose the newer file.");
}
