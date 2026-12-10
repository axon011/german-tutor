import { z } from "zod";
import type { LLMProvider, StreamOptions } from "./llm/provider";
import type { CefrLevel } from "./tutor-prompt";

/**
 * The Corrector agent. Runs in parallel with the Conversation agent and never
 * blocks it: the tutor's reply streams immediately, corrections annotate the
 * learner's message a second or two later.
 *
 * Contract with the UI: `span` must be an EXACT contiguous substring of the
 * learner's message, because the client highlights it by substring match. Any
 * error whose span doesn't literally occur is dropped here rather than
 * silently failing to render.
 *
 * The tutor's previous message rides along as context. Without it, "Ich habe
 * Aravind" (in reply to "Wie heißt du?") reads as a valid "I have Aravind",
 * and the model's verdict flips run to run. The context is for meaning only —
 * spans still come from the learner's message, which the substring filter
 * below enforces regardless of what the prompt says.
 *
 * Best-effort by design — a malformed model response yields no corrections,
 * never an exception. Grammar annotations are a bonus; the conversation is the
 * product.
 */

export const ERROR_TYPES = [
  "grammar",
  "vocabulary",
  "spelling",
  "word-order",
] as const;

const correctionErrorSchema = z.object({
  span: z.string().min(1),
  type: z.enum(ERROR_TYPES),
  correction: z.string(),
  explanation: z.string(),
});

export const correctorResponseSchema = z.object({
  errors: z.array(correctionErrorSchema).max(10),
});

export type CorrectionError = z.infer<typeof correctionErrorSchema>;

const BASE_PROMPT = `You are a precise German language error analyst working for a language tutor. You are given ONE message written by a learner. List the errors it contains. Sometimes the tutor's previous message is given first, as context.

Rules:
- Analyze ONLY the learner message. The tutor's message is context for meaning (what the learner is answering) — never take errors or spans from it.
- An answer that does not fit the tutor's question is an error, e.g. answering "Wie heißt du?" with "Ich habe Aravind" (→ "Ich heiße Aravind").
- "span" MUST be an EXACT contiguous substring copied character-for-character from the learner's message. It is used to highlight the error in the UI. If you cannot quote it exactly, omit that error entirely.
- "correction" is the fixed span only — not the whole sentence.
- Use the SHORTEST span that contains the error (a word or short phrase, not the whole sentence). Spans of different errors must not overlap each other.
- "type" is exactly one of:
  - "grammar": wrong verb form or conjugation (including a wrongly built past participle, e.g. "gelest" → "gelesen"), wrong auxiliary (haben/sein), wrong case, article, gender or adjective ending, wrong preposition.
  - "word-order": the right words in the wrong position (verb-second, verb-final in subordinate clauses).
  - "vocabulary": a real word that is the wrong choice for the meaning.
  - "spelling": typos, capitalization, ß/ss only — never a wrong grammatical form.
- Never return an error whose "correction" is identical to its "span".
- "explanation" is ONE short sentence.
- Do not invent errors. A correct message has an empty list, and an empty list is a perfectly good answer.
- List at most 10 errors, the most important ones first.

OUTPUT: STRICT JSON only, exactly {"errors":[{"span":"…","type":"…","correction":"…","explanation":"…"}]} with double quotes. No markdown fences, no prose, no commentary before or after.`;

/**
 * Shared by A1 and A2. These are the errors a beginner makes in the first
 * week and must hear about; "only errors that block understanding" alone let
 * the model wave through "Ich habe 25 Jahre" as understandable.
 */
const BEGINNER_MUST_CATCH = `ALWAYS flag these beginner errors, even when the meaning is guessable:
  - wrong verb for name, age or job (haben/sein/heißen): "Ich habe 25 Jahre" → "Ich bin 25 Jahre alt"; "Ich habe Aravind" (answering "Wie heißt du?") → "Ich heiße Aravind"; "Ich habe Ingenieur" → "Ich bin Ingenieur".
  - wrong verb conjugation ("ich bist", "du habe", "er gehen").
  - missing capitalization of nouns and of the first word of a sentence ("ich wohne in berlin" → "Ich", "Berlin").
  - verb not in second position in a main clause ("Heute ich gehe" → "Heute gehe ich").`;

const LEVEL_GUIDANCE: Record<CefrLevel, string> = {
  A1: `The learner is at A1. Write every "explanation" in English.
- Do NOT flag missing umlauts typed as ae/oe/ue (many learners have no German keyboard). Instead, give the properly spelled form inside "correction" and move on.
- ${BEGINNER_MUST_CATCH}
- Beyond those, flag only errors that block understanding. Ignore style.`,
  A2: `The learner is at A2. Write every "explanation" in English.
- Do NOT flag missing umlauts typed as ae/oe/ue (many learners have no German keyboard). Instead, give the properly spelled form inside "correction" and move on.
- ${BEGINNER_MUST_CATCH}
- Also focus on cases, verb forms and basic word order. Ignore style.`,
  B1: `The learner is at B1. Write every "explanation" in simple German.
- Focus on cases, verb position, tense and prepositions. Mention style only when it is clearly wrong.`,
  B2: `The learner is at B2. Write every "explanation" in simple German.
- Include idiomatic and register problems, not just hard grammar errors.`,
};

export function correctorSystemPrompt(level: CefrLevel): string {
  return `${BASE_PROMPT}\n\n${LEVEL_GUIDANCE[level]}`;
}

/**
 * Analyze one learner message, optionally with the tutor's previous message
 * as context (its German part only). Returns [] on any failure — parse error,
 * schema mismatch, provider crash — so callers never have to handle
 * correction errors.
 */
export async function runCorrector(
  provider: LLMProvider,
  level: CefrLevel,
  message: string,
  context?: string,
  call: StreamOptions & {
    /** Told when the call failed, so the caller can audit it as an error. */
    onFailure?: (err: unknown) => void;
    /** The raw model output, for usage estimates when none was reported. */
    onRaw?: (raw: string) => void;
  } = {},
): Promise<CorrectionError[]> {
  const { onFailure, onRaw, ...streamOpts } = call;
  const userTurn = context
    ? `Tutor's previous message (context only, do not analyze): "${context}"\n\nLearner message:\n${message}`
    : message;
  try {
    let raw = "";
    try {
      for await (const chunk of provider.streamChat(
        correctorSystemPrompt(level),
        [{ role: "user", content: userTurn }],
        streamOpts,
      )) {
        raw += chunk;
      }
    } finally {
      onRaw?.(raw);
    }

    // Validate per item, not per response: one error with an off-list `type`
    // must not throw away the valid ones next to it.
    const parsed = z
      .object({ errors: z.array(z.unknown()) })
      .safeParse(JSON.parse(stripFences(raw)));
    if (!parsed.success) return [];
    const errors = parsed.data.errors.flatMap((e) => {
      const item = correctionErrorSchema.safeParse(e);
      return item.success ? [item.data] : [];
    });

    // The UI highlights by substring match, so a span the model paraphrased
    // instead of quoting would render as nothing at all. Drop those.
    // Also drop no-ops: the model occasionally returns "Freundin → Freundin",
    // which would underline a correct word and be saved as a fake mistake.
    return errors
      .filter((e) => message.includes(e.span))
      .filter((e) => e.correction.trim() !== e.span.trim())
      .slice(0, 10);
  } catch (err) {
    onFailure?.(err);
    // A 429 (free-tier tokens/min, shared with the chat) is otherwise
    // indistinguishable from "no mistakes" — give it its own log line.
    if (err instanceof Error && err.message.includes("429")) {
      console.error("corrector rate-limited:", err.message);
    } else {
      console.error("corrector failed:", err);
    }
    return [];
  }
}

/** Models occasionally wrap JSON in ```json fences despite being told not to. */
function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fenced ? fenced[1] : trimmed;
}
