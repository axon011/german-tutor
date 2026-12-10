/**
 * Input rules for the two LLM routes. The client is not trusted to shape the
 * prompt: the server validates every field, then REBUILDS the conversation it
 * sends to the model from fresh objects, so nothing beyond `role` and
 * `content` of a bounded window ever reaches the provider.
 *
 * Why assistant turns matter: the browser keeps the chat history, so it can
 * send "assistant" turns the tutor never said. A long forged history is how
 * you few-shot a model into ignoring its system prompt and acting as a free
 * general-purpose assistant. The rules below bound what a forgery can do:
 *   - at most MAX_TURNS turns accepted, only the last HISTORY_WINDOW used
 *   - every turn length-capped (assistant turns tighter: tutor replies are
 *     2–4 sentences, so a 1,500-char "assistant" turn is not one of ours)
 *   - the window must end with the learner's message, and two assistant
 *     turns in a row are refused (the tutor never sends two replies)
 */

import { z } from "zod";
import type { ChatMessage } from "../llm/provider";
import { CEFR_LEVELS } from "../tutor-prompt";
import { HISTORY_WINDOW, MAX_ASSISTANT_CHARS, MAX_USER_CHARS } from "./shared";

export { HISTORY_WINDOW, MAX_ASSISTANT_CHARS, MAX_USER_CHARS };

/** Request body cap, in bytes, for /api/chat. 40 turns × 1.5k chars fits. */
export const CHAT_MAX_BYTES = 64_000;
/** Request body cap, in bytes, for /api/correct. */
export const CORRECT_MAX_BYTES = 8_000;
/** Turns the client may send at all; more is refused, not truncated. */
export const MAX_TURNS = 40;
/** The corrector's context: the tutor's previous message, German part. */
export const MAX_CONTEXT_CHARS = 600;

const turn = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string().min(1).max(MAX_USER_CHARS) }),
  z.object({
    role: z.literal("assistant"),
    content: z.string().min(1).max(MAX_ASSISTANT_CHARS),
  }),
]);

export const chatRequestSchema = z.object({
  messages: z.array(turn).min(1).max(MAX_TURNS),
  level: z.enum(CEFR_LEVELS).optional(),
  lessonId: z.string().min(1).max(80).nullish(),
});

export const correctRequestSchema = z.object({
  message: z.string().min(1).max(MAX_USER_CHARS),
  level: z.enum(CEFR_LEVELS).optional(),
  context: z.string().max(MAX_CONTEXT_CHARS).optional(),
});

/**
 * The window the model sees, rebuilt from validated turns. Returns null when
 * the history breaks a rule (see the module comment). Consecutive learner
 * turns are allowed: the client keeps the learner's message when a reply
 * fails, so "user, user" is a normal retry, not an attack.
 */
export function buildConversation(
  turns: { role: "user" | "assistant"; content: string }[],
): ChatMessage[] | null {
  const window = turns.slice(-HISTORY_WINDOW);
  if (window[window.length - 1]?.role !== "user") return null;
  for (let i = 1; i < window.length; i++) {
    if (window[i].role === "assistant" && window[i - 1].role === "assistant")
      return null;
  }
  return window.map((t) => ({ role: t.role, content: t.content }));
}
