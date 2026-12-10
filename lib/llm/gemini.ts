import {
  tokenCount,
  type ChatMessage,
  type LLMProvider,
  type StreamOptions,
} from "./provider";

/**
 * Fallback provider: Gemini over plain HTTPS (no SDK dependency). The
 * deployment runs on Groq (groq.ts); this stays working behind the same
 * interface. Streams via the `streamGenerateContent?alt=sse` endpoint.
 */

export interface GeminiOptions {
  /** Default "gemini-2.0-flash" — fast and inside the free tier. */
  model?: string;
  /** Defaults to process.env.GEMINI_API_KEY. */
  apiKey?: string;
}

export class GeminiProvider implements LLMProvider {
  constructor(private readonly opts: GeminiOptions = {}) {}

  async *streamChat(
    system: string,
    messages: ChatMessage[],
    call: StreamOptions = {},
  ): AsyncIterable<string> {
    const apiKey = this.opts.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
    const model = this.opts.model ?? "gemini-2.0-flash";

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        signal: call.signal,
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: system }] },
          ...(call.maxOutputTokens
            ? { generationConfig: { maxOutputTokens: call.maxOutputTokens } }
            : {}),
          contents: messages.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: [{ text: m.content }],
          })),
        }),
      },
    );
    if (!res.ok || !res.body) {
      throw new Error(
        `Gemini API error ${res.status}: ${(await res.text()).slice(0, 500)}`,
      );
    }

    // SSE stream: each event is a `data: {json}` line with a partial candidate.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let usage: { inputTokens: number; outputTokens: number } | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        let ev: unknown;
        try {
          ev = JSON.parse(payload);
        } catch {
          continue;
        }
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const parts = (ev as any).candidates?.[0]?.content?.parts ?? [];
        // Every chunk repeats the running totals; the last one is the bill.
        const meta = (ev as any).usageMetadata;
        /* eslint-enable @typescript-eslint/no-explicit-any */
        if (meta) {
          usage = {
            inputTokens: tokenCount(meta.promptTokenCount),
            outputTokens: tokenCount(meta.candidatesTokenCount),
          };
        }
        for (const part of parts) {
          if (typeof part.text === "string" && part.text) yield part.text;
        }
      }
    }
    if (usage) call.onUsage?.(usage);
  }
}
