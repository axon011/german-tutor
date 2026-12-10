/**
 * The limiter: four checks run before any model call, cheapest-to-refuse
 * first. Each one stops a different abuse:
 *
 *   1. global daily spend cap  — a botnet of fresh identities and IPs still
 *      cannot run up the owner's bill past a fixed number per day
 *   2. per-IP request rate     — one machine minting many guest cookies
 *   3. per-identity rate       — one cookie or account scripting the API
 *   4. per-identity daily tokens — slow, steady use of the tutor as a free
 *      general-purpose LLM, which stays under any per-minute rate
 *
 * Rates use fixed one-minute windows (one atomic upsert per check). Token
 * and spend checks compare what was already recorded today against the cap.
 *
 * shortcut: budget checks read the total before the call and the call's
 * tokens are added after it, so N concurrent requests can overshoot a cap by
 * up to N × (max tokens per request). upgrade: if the global cap is ever
 * overshot by more than ~10%, reserve maxOutputTokens up front in the same
 * upsert and refund the unused part afterwards.
 */

import type { LimitConfig } from "./config";
import type { LimitStore, Outcome } from "./store";

export type Identity =
  | { kind: "user"; id: string }
  | { kind: "guest"; id: string };

/** The string identities are stored under: "u:<user id>" or "g:<guest id>". */
export function identityKey(who: Identity): string {
  return `${who.kind === "user" ? "u" : "g"}:${who.id}`;
}

export interface Refusal {
  outcome: Exclude<Outcome, "ok" | "error" | "aborted" | "timeout" | "bad_request">;
  status: 429;
  message: string;
  retryAfterS: number;
}

/** UTC calendar day, YYYY-MM-DD: the day every budget resets on. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function minuteWindow(now: Date): Date {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000);
}

function secondsToUtcMidnight(now: Date): number {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function secondsToNextMinute(now: Date): number {
  return Math.max(1, 60 - now.getUTCSeconds());
}

export async function checkLimits(
  store: LimitStore,
  cfg: LimitConfig,
  who: Identity,
  ipHash: string,
  now: Date,
): Promise<Refusal | null> {
  const day = utcDay(now);
  const key = identityKey(who);

  if ((await store.spendOn(day)) >= cfg.globalDailySpendMicroUsd) {
    return {
      outcome: "budget_global",
      status: 429,
      message:
        "The tutor has reached its daily limit for everyone. Please try again tomorrow.",
      retryAfterS: secondsToUtcMidnight(now),
    };
  }

  const window = minuteWindow(now);
  if ((await store.hit(`ip:${ipHash}`, window)) > cfg.perIpPerMinute) {
    return {
      outcome: "rate_limited_ip",
      status: 429,
      message: "Too many requests from your network. Wait a minute and try again.",
      retryAfterS: secondsToNextMinute(now),
    };
  }
  if ((await store.hit(`id:${key}`, window)) > cfg.perIdentityPerMinute) {
    return {
      outcome: "rate_limited_identity",
      status: 429,
      message: "You are sending messages very fast. Wait a minute and try again.",
      retryAfterS: secondsToNextMinute(now),
    };
  }

  const budget =
    who.kind === "user" ? cfg.dailyTokensUser : cfg.dailyTokensGuest;
  if ((await store.tokensOn(day, key)) >= budget) {
    return {
      outcome: "budget_identity",
      status: 429,
      message:
        who.kind === "guest"
          ? "You have used today's free practice. Try again tomorrow, or sign in for a larger daily limit."
          : "You have used today's practice limit. Please try again tomorrow.",
      retryAfterS: secondsToUtcMidnight(now),
    };
  }
  return null;
}

/** A 429 the client can show as-is. */
export function refusalResponse(r: Refusal): Response {
  return Response.json(
    { error: r.message, code: r.outcome },
    { status: r.status, headers: { "retry-after": String(r.retryAfterS) } },
  );
}
