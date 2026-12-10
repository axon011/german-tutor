import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayProvider, parseSSE } from "./gateway";

const sse = (...blocks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      // Split mid-block so the reader has to buffer across chunks.
      const all = new TextEncoder().encode(blocks.join(""));
      c.enqueue(all.slice(0, 17));
      c.enqueue(all.slice(17));
      c.close();
    },
  });

const ev = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const collect = async (it: AsyncIterable<string>) => {
  const out: string[] = [];
  for await (const x of it) out.push(x);
  return out;
};

afterEach(() => vi.unstubAllGlobals());

describe("parseSSE", () => {
  it("reassembles events split across reads", async () => {
    const got = [];
    for await (const e of parseSSE(sse(ev("delta", { text: "Hal" }), ev("done", { usage: {} }))))
      got.push(e);
    expect(got).toEqual([
      { event: "delta", data: { text: "Hal" } },
      { event: "done", data: { usage: {} } },
    ]);
  });
});

describe("GatewayProvider", () => {
  it("streams deltas and sends route, model and sampling", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        sse(
          ev("delta", { text: "Guten " }),
          ev("delta", { text: "Tag" }),
          ev("done", { usage: { input_tokens: 9, output_tokens: 2, cost_usd: 0.0000026 } }),
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const p = new GatewayProvider({
      route: "tutor.reply",
      reasoningEffort: "low",
      url: "http://gw/",
      apiKey: "k",
    });
    let usage: unknown = null;
    const chunks = await collect(
      p.streamChat("sys", [{ role: "user", content: "Hi" }], {
        onUsage: (u) => (usage = u),
      }),
    );

    expect(chunks).toEqual(["Guten ", "Tag"]);
    expect(usage).toEqual({ inputTokens: 9, outputTokens: 2 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://gw/v1/chat/stream");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      route: "tutor.reply",
      model: "openai/gpt-oss-120b",
      reasoning_effort: "low",
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("throws on an upstream error event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(sse(ev("error", { status: 502, detail: "provider groq: 429" })))),
    );
    const p = new GatewayProvider({ route: "tutor.correct", url: "http://gw" });
    await expect(collect(p.streamChat("s", [{ role: "user", content: "x" }]))).rejects.toThrow(
      /502/,
    );
  });
});
