/**
 * Limits the browser needs too. No imports, so client components can use
 * them without pulling server code into the bundle.
 */

/** Turns the model sees; the client sends no more than this. */
export const HISTORY_WINDOW = 10;
/** Longest learner message, in characters (the chat input's maxLength). */
export const MAX_USER_CHARS = 2_000;
/**
 * Longest assistant turn the server accepts back in the history. Tutor
 * replies are 2–4 sentences; the client trims any longer one before sending.
 */
export const MAX_ASSISTANT_CHARS = 1_500;
