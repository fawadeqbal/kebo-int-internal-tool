import { apiFetch } from "@/lib/api";
import { passFile, uploadRoute } from "@/lib/file-proxy";
import { UUID } from "@/lib/ids";

/** All of a deal's URS & documents in one zip (the API checks the person may see the deal). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  return passFile(await apiFetch(`/inquiries/${id}/files.zip`));
}

/**
 * One file for the deal (multipart: file, kind, note, supplierQuoteId), sent from the browser with upload progress.
 * Only from this site's own pages.
 */
export const { POST } = uploadRoute((id) => `/inquiries/${id}/files`, "Choose a file to upload.", ["kind", "note", "supplierQuoteId"]);
