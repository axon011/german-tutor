/**
 * POST /api/chat, as a plain function of (request, dependencies) so the
 * tests can run the whole route with a fake provider and a memory store.
 *
 * Body: { messages: ChatMessage[], level?: "A1"|"A2"|"B1"|"B2", lessonId?: string }
 * → SSE. Events: `data: {"text": "..."}` per chunk, `data: [DONE]` at the
 * end, `data: {"error": "..."}` if the provider fails mid-stream.
 *
 * The client sends only an *id* for the lesson or grammar topic; the German
 * instruction that steers the tutor lives server-side (lib/focus.ts), so no
 * prompt text ever crosses the wire from the browser.
 */

import { getFocusEntry } from "../focus";
import { bodyErrorResponse, readJsonCapped } from "../guard/body";
import { estimateTokens, guardLlmRequest, type GuardDeps } from "../guard";
import {
  buildConversation,
  CHAT_MAX_BYTES,
  chatRequestSchema,
} from "../guard/input";
import type { Outcome } from "../guard/store";
import type { LLMProvider, Usage } from "../llm/provider";
import { tutorSystemPrompt } from "../tutor-prompt";

/** Give up on the upstream model after this long. */
export const CHAT_TIMEOUT_MS = 60_000;
/** Replies are 2–4 sentences; this also bounds gpt-oss's low-effort reasoning. */
export const CHAT_MAX_OUTPUT_TOKENS = 1_200;

export interface ChatDeps {
  guard: GuardDeps;
  provider: () => LLMProvider;
  timeoutMs?: number;
}

const badRequest = () =>
  Response.json({ error: "Invalid request body" }, { status: 400 });

export async function handleChat(req: Request, deps: ChatDeps): Promise<Response> {
  const gate = await guardLlmRequest(req, "chat", deps.guard);
  if (gate instanceof Response) return gate;
  const zero = { inputTokens: 0, outputTokens: 0 };

  let raw: unknown;
  try {
    raw = await readJsonCapped(req, CHAT_MAX_BYTES);
  } catch (err) {
    await gate.finish("bad_request", zero);
    return bodyErrorResponse(err);
  }
  const parsed = chatRequestSchema.safeParse(raw);
  const conversation = parsed.success ? buildConversation(parsed.data.messages) : null;
  const focusEntry =
    parsed.success && parsed.data.lessonId ? getFocusEntry(parsed.data.lessonId) : undefined;
  // A lesson id must resolve to a topic that can steer the tutor.
  const badLesson = parsed.success && parsed.data.lessonId && !focusEntry?.focus;
  if (!parsed.success || !conversation || badLesson) {
    await gate.finish("bad_request", zero);
    return badRequest();
  }

  const level = parsed.data.level ?? "B1";
  // The focus instruction goes after the level block so the cacheable static
  // half of the prompt stays at the front.
  const system = focusEntry?.focus
    ? `${tutorSystemPrompt(level)}\n\n${focusEntry.focus}`
    : tutorSystemPrompt(level);
  const inputChars =
    system.length + conversation.reduce((n, m) => n + m.content.length, 0);

  // Three ways the upstream call ends early: the client hangs up (the
  // request signal, or the response stream being cancelled) or it runs past
  // the timeout. Any of them aborts the provider's fetch, so a closed tab
  // stops generating — and billing — within one chunk.
  const hangup = new AbortController();
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? CHAT_TIMEOUT_MS);
  const signal = AbortSignal.any([hangup.signal, req.signal, timeout]);
  const provider = deps.provider();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (data: string) => {
        try {
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        } catch {
          hangup.abort(); // stream already closed by the client
        }
      };
      let reply = "";
      let usage: Usage | null = null;
      let outcome: Outcome = "ok";
      try {
        for await (const chunk of provider.streamChat(system, conversation, {
          signal,
          maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
          onUsage: (u) => (usage = u),
        })) {
          reply += chunk;
          send(JSON.stringify({ text: chunk }));
        }
        send("[DONE]");
      } catch (err) {
        outcome = timeout.aborted ? "timeout" : signal.aborted ? "aborted" : "error";
        if (outcome !== "aborted") {
          console.error("chat stream failed:", err);
          send(JSON.stringify({ error: "Der Tutor ist gerade nicht erreichbar." }));
        }
      } finally {
        await gate.finish(
          outcome,
          usage ?? {
            inputTokens: estimateTokens(inputChars),
            outputTokens: estimateTokens(reply.length),
          },
        );
        try {
          controller.close();
        } catch {
          // already cancelled
        }
      }
    },
    cancel() {
      hangup.abort(new Error("client disconnected"));
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
