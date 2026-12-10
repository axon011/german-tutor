/**
 * The LLM seam. Every model call in the app goes through this interface —
 * route handlers and agents never import a concrete provider directly.
 *
 * Implementations: groq.ts (the deployed provider), gateway.ts (Groq through
 * llm-gateway), claude-code.ts (local dev, spawns the `claude` CLI) and
 * gemini.ts (kept working as a fallback). Selected by LLM_PROVIDER.
 */

export type Role = "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

/** Token counts as the provider reported them for one call. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface StreamOptions {
  /**
   * Aborts the upstream call: the route wires the client's disconnect and an
   * upstream timeout into it, so a closed tab stops the model from billing.
   */
  signal?: AbortSignal;
  /** Upper bound on generated tokens, so one request has a bounded cost. */
  maxOutputTokens?: number;
  /**
   * Called once with the provider's own token counts when the call finishes.
   * Providers that report nothing never call it; the caller then estimates.
   */
  onUsage?: (usage: Usage) => void;
}

export interface LLMProvider {
  /**
   * Stream one completion. `messages` is the windowed conversation history
   * (providers are stateless — history travels in every call). Yields text
   * chunks as they arrive; the concatenation of all chunks is the reply.
   */
  streamChat(
    system: string,
    messages: ChatMessage[],
    opts?: StreamOptions,
  ): AsyncIterable<string>;
}

/** Read a non-negative integer field, or 0. Providers name these differently. */
export function tokenCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}
