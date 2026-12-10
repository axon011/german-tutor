import {
  tokenCount,
  type ChatMessage,
  type LLMProvider,
  type StreamOptions,
} from "./provider";

/**
 * Routes every call through llm-gateway (github.com/axon011/llm-gateway),
 * which forwards to Groq, traces the call in Langfuse and prices it from the
 * provider's own token counts. The tutor stays unaware of cost; the gateway's
 * GET /v1/usage answers "what does a chat session cost".
 *
 * Wire format: POST {GATEWAY_URL}/v1/chat/stream answers with SSE events —
 * `delta` ({text}) per chunk, then one `done` (usage, cost) or `error`.
 */

export interface GatewayOptions {
  /** Ledger label, e.g. "tutor.reply" / "tutor.correct". */
  route: string;
  /** Defaults to "openai/gpt-oss-120b", the model the groq provider uses. */
  model?: string;
  temperature?: number;
  reasoningEffort?: "low" | "medium" | "high";
  /** Defaults to process.env.GATEWAY_URL. */
  url?: string;
  /** Defaults to process.env.GATEWAY_API_KEY (sent as a bearer token if set). */
  apiKey?: string;
}

export class GatewayProvider implements LLMProvider {
  constructor(private readonly opts: GatewayOptions) {}

  async *streamChat(
    system: string,
    messages: ChatMessage[],
    call: StreamOptions = {},
  ): AsyncIterable<string> {
    const base = this.opts.url ?? process.env.GATEWAY_URL;
    if (!base) throw new Error("GATEWAY_URL is not set");
    const apiKey = this.opts.apiKey ?? process.env.GATEWAY_API_KEY;
    const { route, temperature, reasoningEffort } = this.opts;

    const res = await fetch(`${base.replace(/\/$/, "")}/v1/chat/stream`, {
      method: "POST",
      signal: call.signal,
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        route,
        model: this.opts.model ?? "openai/gpt-oss-120b",
        // Only sent when set, so unset options keep the provider's defaults.
        ...(temperature !== undefined ? { temperature } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        ...(call.maxOutputTokens ? { max_tokens: call.maxOutputTokens } : {}),
        messages: [
          { role: "system", content: system },
          ...messages.map((m) => ({ role: m.role, content: m.content })),
        ],
      }),
    });
    if (!res.ok || !res.body) {
      throw new Error(
        `Gateway error ${res.status}: ${(await res.text()).slice(0, 500)}`,
      );
    }

    for await (const ev of parseSSE(res.body)) {
      if (ev.event === "delta") {
        const text = (ev.data as { text?: unknown }).text;
        if (typeof text === "string" && text) yield text;
      } else if (ev.event === "error") {
        const { status, detail } = ev.data as { status?: number; detail?: string };
        throw new Error(`Gateway upstream error ${status}: ${detail}`);
      } else if (ev.event === "done") {
        // `done` carries usage + cost; the gateway ledgers it too, and the
        // tutor's own spend cap counts the same tokens.
        const usage = (ev.data as { usage?: Record<string, unknown> }).usage;
        if (usage) {
          call.onUsage?.({
            inputTokens: tokenCount(usage.input_tokens),
            outputTokens: tokenCount(usage.output_tokens),
          });
        }
      }
    }
  }
}

interface SSEEvent {
  event: string;
  data: unknown;
}

/** Minimal SSE reader: blank-line separated blocks of `event:` / `data:` lines. */
export async function* parseSSE(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<SSEEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffered += decoder.decode(value, { stream: !done });
    const blocks = buffered.split("\n\n");
    buffered = done ? "" : (blocks.pop() ?? "");
    for (const block of blocks) {
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        yield { event, data: JSON.parse(data) };
      } catch {
        // A malformed block is skipped, like the groq provider does.
      }
    }
    if (done) break;
  }
}
