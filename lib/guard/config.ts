/**
 * Every limit in one place, each overridable from the environment so the
 * owner can tighten or loosen them on Vercel without a code change.
 *
 * Rough sizing (Groq gpt-oss-120b, Dec 2026): one chat turn is ~1.5k input +
 * ~0.4k output tokens, the corrector call next to it about the same, so a
 * learner spends ~4k tokens per message and a 10-minute conversation ~80k.
 */

export interface LimitConfig {
  /** Requests per minute per identity (a turn is 2: chat + correct). */
  perIdentityPerMinute: number;
  /** Requests per minute per IP (allows a few people behind one NAT). */
  perIpPerMinute: number;
  /** New guest cookies per IP per hour. */
  guestIssuePerIpPerHour: number;
  /** Tokens (input + output) per identity per UTC day. */
  dailyTokensGuest: number;
  dailyTokensUser: number;
  /** Whole-site spend per UTC day, in micro-USD (1 USD = 1_000_000). */
  globalDailySpendMicroUsd: number;
  /** Price per million tokens, in micro-USD, used to turn tokens into spend. */
  inputPricePerMTokMicroUsd: number;
  outputPricePerMTokMicroUsd: number;
}

function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function limitConfig(
  env: Record<string, string | undefined> = process.env,
): LimitConfig {
  return {
    perIdentityPerMinute: num(env.LIMIT_PER_IDENTITY_PER_MINUTE, 20),
    perIpPerMinute: num(env.LIMIT_PER_IP_PER_MINUTE, 60),
    guestIssuePerIpPerHour: num(env.LIMIT_GUEST_ISSUE_PER_IP_PER_HOUR, 10),
    dailyTokensGuest: num(env.LIMIT_DAILY_TOKENS_GUEST, 60_000),
    dailyTokensUser: num(env.LIMIT_DAILY_TOKENS_USER, 250_000),
    globalDailySpendMicroUsd: Math.round(
      num(env.LIMIT_GLOBAL_DAILY_SPEND_USD, 2) * 1_000_000,
    ),
    // Groq's list price for openai/gpt-oss-120b: $0.15 in / $0.60 out per 1M.
    // Check https://groq.com/pricing when the model changes.
    inputPricePerMTokMicroUsd: Math.round(
      num(env.LLM_PRICE_INPUT_PER_MTOK_USD, 0.15) * 1_000_000,
    ),
    outputPricePerMTokMicroUsd: Math.round(
      num(env.LLM_PRICE_OUTPUT_PER_MTOK_USD, 0.6) * 1_000_000,
    ),
  };
}

/** Spend for one call, in micro-USD, rounded up so the cap is never under-counted. */
export function costMicroUsd(
  cfg: LimitConfig,
  inputTokens: number,
  outputTokens: number,
): number {
  return Math.ceil(
    (inputTokens * cfg.inputPricePerMTokMicroUsd +
      outputTokens * cfg.outputPricePerMTokMicroUsd) /
      1_000_000,
  );
}
