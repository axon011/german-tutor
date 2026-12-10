/**
 * POST /api/correct, as a plain function of (request, dependencies).
 *
 * Body: { message: string, level?: "A1"|"A2"|"B1"|"B2", context?: string }
 * → { errors: [...] }. Non-streaming: the client fires this alongside
 * /api/chat and annotates the learner's message whenever the answer arrives.
 *
 * `context` is the German part of the tutor's previous message, so the
 * Corrector can judge what the learner is answering. It is client-supplied
 * text that reaches the prompt, so it is capped (MAX_CONTEXT_CHARS) and the
 * corrector prompt marks it as context only.
 */

import { runCorrector, type CorrectionError } from "../corrector";
import { bodyErrorResponse, readJsonCapped } from "../guard/body";
import { estimateTokens, guardLlmRequest, type GuardDeps } from "../guard";
import { correctRequestSchema, CORRECT_MAX_BYTES } from "../guard/input";
import type { Outcome } from "../guard/store";
import type { LLMProvider, Usage } from "../llm/provider";

/**
 * Below this many words a message is not worth a model call ("Ja!", "danke",
 * "ok gut"). CLAUDE.md mandates a cheap gate in front of the Corrector; this
 * is it — free, local, and it covers the majority of skippable turns.
 */
const MIN_WORDS = 3;
export const CORRECT_TIMEOUT_MS = 45_000;
/** JSON list of ≤10 errors plus gpt-oss reasoning at its default effort. */
export const CORRECT_MAX_OUTPUT_TOKENS = 3_000;

export interface CorrectDeps {
  guard: GuardDeps;
  provider: () => LLMProvider;
  timeoutMs?: number;
}

export async function handleCorrect(req: Request, deps: CorrectDeps): Promise<Response> {
  const gate = await guardLlmRequest(req, "correct", deps.guard);
  if (gate instanceof Response) return gate;
  const zero = { inputTokens: 0, outputTokens: 0 };

  let raw: unknown;
  try {
    raw = await readJsonCapped(req, CORRECT_MAX_BYTES);
  } catch (err) {
    await gate.finish("bad_request", zero);
    return bodyErrorResponse(err);
  }
  const parsed = correctRequestSchema.safeParse(raw);
  if (!parsed.success) {
    await gate.finish("bad_request", zero);
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { message, context } = parsed.data;
  const level = parsed.data.level ?? "B1";

  if (message.trim().split(/\s+/).length < MIN_WORDS) {
    await gate.finish("ok", zero);
    return Response.json({ errors: [] as CorrectionError[] });
  }

  const timeout = AbortSignal.timeout(deps.timeoutMs ?? CORRECT_TIMEOUT_MS);
  const signal = AbortSignal.any([req.signal, timeout]);
  let usage: Usage | null = null;
  let failed = false;
  let outputChars = 0;
  const errors = await runCorrector(deps.provider(), level, message, context, {
    signal,
    maxOutputTokens: CORRECT_MAX_OUTPUT_TOKENS,
    onUsage: (u) => (usage = u),
    onFailure: () => (failed = true),
    onRaw: (raw) => (outputChars = raw.length),
  });
  const outcome: Outcome = timeout.aborted
    ? "timeout"
    : signal.aborted
      ? "aborted"
      : failed
        ? "error"
        : "ok";
  await gate.finish(
    outcome,
    usage ?? {
      // The corrector prompt is ~3k chars; count it with the learner's text.
      inputTokens: estimateTokens(3_000 + message.length + (context?.length ?? 0)),
      outputTokens: estimateTokens(outputChars),
    },
  );
  return Response.json({ errors });
}
