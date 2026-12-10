import { describe, expect, it } from "vitest";
import { BodyError, readJsonCapped } from "./body";

function streamReq(chunks: string[], headers: Record<string, string> = {}): Request {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (pulled < chunks.length) c.enqueue(new TextEncoder().encode(chunks[pulled++]));
      else c.close();
    },
  });
  return new Request("http://x/api", {
    method: "POST",
    body,
    headers,
    // @ts-expect-error Node's fetch needs duplex for a streamed body
    duplex: "half",
  });
}

describe("readJsonCapped", () => {
  it("parses a body under the cap", async () => {
    expect(await readJsonCapped(streamReq(['{"a":', "1}"]), 100)).toEqual({ a: 1 });
  });

  it("refuses a declared Content-Length over the cap without reading", async () => {
    const req = streamReq(["{}"], { "content-length": "5000" });
    await expect(readJsonCapped(req, 100)).rejects.toMatchObject({ status: 413 });
    expect(req.bodyUsed).toBe(false);
  });

  it("cuts off a body that exceeds the cap while streaming", async () => {
    const big = Array.from({ length: 100 }, () => "x".repeat(50));
    await expect(readJsonCapped(streamReq(big), 1_000)).rejects.toMatchObject({ status: 413 });
  });

  it("counts bytes, not characters", async () => {
    // 40 × "ä" is 40 characters but 80 bytes of UTF-8.
    const body = JSON.stringify("ä".repeat(40));
    expect(body.length).toBeLessThan(60);
    await expect(readJsonCapped(streamReq([body]), 60)).rejects.toBeInstanceOf(BodyError);
  });

  it("rejects invalid JSON with 400", async () => {
    await expect(readJsonCapped(streamReq(["{nope"]), 100)).rejects.toMatchObject({ status: 400 });
  });
});
