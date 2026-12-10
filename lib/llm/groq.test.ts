import { afterEach, describe, expect, it, vi } from "vitest";
import { GroqProvider } from "./groq";
import type { Usage } from "./provider";

const sse = (...events: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const e of events)
        c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
      c.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
      c.close();
    },
  });

afterEach(() => vi.unstubAllGlobals());

describe("GroqProvider", () => {
  it("reports the provider's token counts and caps output tokens", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        sse(
          { choices: [{ delta: { content: "Hallo" } }] },
          {
            choices: [{ delta: {} }],
            x_groq: { usage: { prompt_tokens: 120, completion_tokens: 30 } },
          },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    let usage: Usage | null = null;
    const out: string[] = [];
    for await (const t of new GroqProvider({ apiKey: "k" }).streamChat(
      "sys",
      [{ role: "user", content: "Hi" }],
      { maxOutputTokens: 500, onUsage: (u) => (usage = u) },
    ))
      out.push(t);
    expect(out).toEqual(["Hallo"]);
    expect(usage).toEqual({ inputTokens: 120, outputTokens: 30 });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(init.body as string).max_completion_tokens).toBe(500);
    expect(init.signal).toBeUndefined();
  });

  it("passes the abort signal to fetch", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      init.signal?.throwIfAborted();
      return new Response(sse());
    });
    vi.stubGlobal("fetch", fetchMock);
    const ctrl = new AbortController();
    ctrl.abort(new Error("client gone"));
    const run = async () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of new GroqProvider({ apiKey: "k" }).streamChat(
        "s",
        [{ role: "user", content: "x" }],
        { signal: ctrl.signal },
      ));
    };
    await expect(run()).rejects.toThrow("client gone");
  });
});
