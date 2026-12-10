/** Shared fakes for the route tests: no network, no database, no next-auth. */

import { limitConfig } from "../guard/config";
import { signGuest } from "../guard/guest";
import type { GuardDeps } from "../guard";
import { MemoryLimitStore } from "../guard/store";
import type { ChatMessage, LLMProvider, StreamOptions } from "../llm/provider";

export const SECRET = "test-secret";
export const GUEST_ID = "0b9f0c3e-2f43-4c1b-9a51-6f8d2a1e7c10";
export const NOW = new Date("2026-12-10T12:00:00Z");

export function guardDeps(over: Partial<GuardDeps> = {}): GuardDeps & { store: MemoryLimitStore } {
  return {
    getUserId: async () => null,
    store: new MemoryLimitStore(),
    secret: SECRET,
    cfg: limitConfig({}),
    now: () => NOW,
    ...over,
  } as GuardDeps & { store: MemoryLimitStore };
}

export function guestCookie(): string {
  return `tutor_guest=${signGuest(GUEST_ID, Math.floor(NOW.getTime() / 1000), SECRET)}`;
}

export function post(
  url: string,
  body: unknown,
  headers: Record<string, string> = { cookie: guestCookie() },
  signal?: AbortSignal,
): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });
}

/** A provider that replays fixed chunks and records what it was asked. */
export class FakeProvider implements LLMProvider {
  calls: { system: string; messages: ChatMessage[]; opts?: StreamOptions }[] = [];
  constructor(
    private readonly chunks: string[],
    private readonly usage: { inputTokens: number; outputTokens: number } | null = {
      inputTokens: 100,
      outputTokens: 20,
    },
    private readonly gate?: Promise<void>,
  ) {}
  async *streamChat(system: string, messages: ChatMessage[], opts?: StreamOptions) {
    this.calls.push({ system, messages, opts });
    for (const c of this.chunks) {
      if (this.gate) await Promise.race([this.gate, abortOf(opts?.signal)]);
      opts?.signal?.throwIfAborted();
      yield c;
    }
    if (this.usage) opts?.onUsage?.(this.usage);
  }
}

function abortOf(signal?: AbortSignal): Promise<void> {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

export async function readAll(res: Response): Promise<string> {
  return await res.text();
}
