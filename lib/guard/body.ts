/**
 * Read a JSON body with a hard BYTE limit, enforced while reading.
 *
 * `await req.json()` buffers the whole body first, so a 500 MB POST costs
 * 500 MB of memory before any validation runs. Here a declared
 * Content-Length above the cap is refused without reading at all, and a body
 * that lies about its length (or is chunked) is cut off the moment the
 * running byte count passes the cap.
 */

export class BodyError extends Error {
  constructor(
    readonly status: 400 | 413,
    message: string,
  ) {
    super(message);
  }
}

export async function readJsonCapped(
  req: Request,
  maxBytes: number,
): Promise<unknown> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new BodyError(413, "Payload too large");
  }
  if (!req.body) throw new BodyError(400, "Empty body");

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await reader.read();
    } catch {
      throw new BodyError(400, "Unreadable body");
    }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new BodyError(413, "Payload too large");
    }
    chunks.push(step.value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new BodyError(400, "Invalid JSON");
  }
}

export function bodyErrorResponse(err: unknown): Response {
  if (err instanceof BodyError) {
    return Response.json({ error: err.message }, { status: err.status });
  }
  return Response.json({ error: "Invalid request body" }, { status: 400 });
}
