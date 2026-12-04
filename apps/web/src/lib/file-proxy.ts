import { apiFetch } from "@/lib/api";
import { UUID } from "@/lib/ids";
import { bodyOf } from "@/lib/quiet";

/*
 * Files between the browser and the API, through this site: uploads (server actions cap bodies at 1 MB, so files
 * come through routes) and files the API sends (a stored file, a zip of a record's files). One place for the rules
 * every such route keeps: same site only for changes, one non-empty file, the file's headers passed on as they came.
 */

/** Same site only: a form post from another site cannot add or change files. */
export function sameSite(req: Request) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  return !!origin && !!host && new URL(origin).host === host;
}

/** The one non-empty `file` of a multipart form and the form, or the answer that says to choose one. */
export async function formFile(req: Request, choose: string): Promise<{ form: FormData; file: File } | Response> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: choose }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: choose }, { status: 400 });
  return { form, file };
}

/**
 * One file from this site's own pages sent on to the API at `apiPath`, with the named text fields of the form
 * (trimmed, the empty ones left out); the API checks who may add it. Its answer comes back as it was.
 */
export async function sendUpload(req: Request, apiPath: string, choose: string, fields: readonly string[] = []): Promise<Response> {
  if (!sameSite(req)) return Response.json({ error: "Not allowed" }, { status: 403 });
  const got = await formFile(req, choose);
  if (got instanceof Response) return got;
  const body = new FormData();
  body.set("file", got.file, got.file.name);
  for (const k of fields) {
    const v = got.form.get(k);
    if (typeof v === "string" && v.trim()) body.set(k, v.trim());
  }
  const res = await apiFetch(apiPath, { method: "POST", body });
  const json = (await bodyOf<unknown>(res)) ?? { error: `Upload failed (${res.status})` };
  return Response.json(json, { status: res.status });
}

/**
 * A route that uploads the file kept with a record (an expense's receipt, a payment's proof, a deal's document):
 * POST /files/<kind>/<id> sends it to `apiPath(id)`. Every stored file opens at /files/<id>.
 */
export function uploadRoute(apiPath: (id: string) => string, choose: string, fields: readonly string[] = []) {
  async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
    return sendUpload(req, apiPath(id), choose, fields);
  }

  return { POST };
}

/** The headers of a file the API sends that pass on to the browser: what it is, how big, its name, its caching. */
export function fileHeaders(res: Response): Headers {
  const headers = new Headers();
  for (const h of ["content-type", "content-length", "content-disposition", "x-content-type-options", "cache-control"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return headers;
}

/** A file the API sends (a zip of a record's files) passed on as it came, or its refusal in the API's words. */
export async function passFile(res: Response): Promise<Response> {
  if (!res.ok) {
    const body = await bodyOf(res);
    return new Response(body?.error ?? (res.status === 404 ? "Not found" : "Not allowed"), { status: res.status });
  }
  return new Response(res.body, { status: 200, headers: fileHeaders(res) });
}
