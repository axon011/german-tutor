/**
 * The gate in front of every LLM call. A route calls `guardLlmRequest` first
 * and gets back either a ready-made refusal or an `LlmCall` it reports to
 * when the model call ends:
 *
 *   identity  session user, else a valid signed guest cookie, else 401
 *   limits    global spend → per-IP rate → per-identity rate → daily tokens
 *   finish()  records the provider's token counts and one audit row
 *
 * Dependencies come in through GuardDeps so the tests can drive the whole
 * gate with a fake clock, a memory store and no next-auth.
 */

import { costMicroUsd, limitConfig, type LimitConfig } from "./config";
import { GUEST_COOKIE, readCookie, verifyGuest } from "./guest";
import { clientIp, hashIp } from "./ip";
import {
  checkLimits,
  identityKey,
  refusalResponse,
  utcDay,
  type Identity,
} from "./limits";
import { MemoryLimitStore, type LimitStore, type Outcome } from "./store";

export interface GuardDeps {
  getUserId: () => Promise<string | null>;
  store: LimitStore;
  /** Guest-cookie and IP-hash secret; null means misconfigured production. */
  secret: string | null;
  cfg: LimitConfig;
  now: () => Date;
}

export interface CallUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmCall {
  who: Identity;
  /** Record usage and the audit row. Never throws. */
  finish(outcome: Outcome, usage: CallUsage): Promise<void>;
}

export async function resolveIdentity(
  req: Request,
  deps: Pick<GuardDeps, "getUserId" | "secret" | "now">,
): Promise<Identity | null> {
  const userId = await deps.getUserId();
  if (userId) return { kind: "user", id: userId };
  if (!deps.secret) return null;
  const guestId = verifyGuest(
    readCookie(req.headers.get("cookie"), GUEST_COOKIE),
    deps.secret,
    Math.floor(deps.now().getTime() / 1000),
  );
  return guestId ? { kind: "guest", id: guestId } : null;
}

export async function guardLlmRequest(
  req: Request,
  route: string,
  deps: GuardDeps,
): Promise<Response | LlmCall> {
  if (!deps.secret) {
    console.error("guard: no GUEST_COOKIE_SECRET or AUTH_SECRET in production");
    return Response.json(
      { error: "The tutor is not configured." },
      { status: 503 },
    );
  }
  const who = await resolveIdentity(req, deps);
  if (!who) {
    return Response.json(
      { error: "No session. Reload the page and try again.", code: "no_identity" },
      { status: 401 },
    );
  }

  const started = deps.now();
  const ipHash = hashIp(clientIp(req.headers), deps.secret);
  const key = identityKey(who);
  const audit = (outcome: Outcome, usage: CallUsage) =>
    deps.store
      .audit({
        identity: key,
        route,
        outcome,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        durationMs: Math.max(0, deps.now().getTime() - started.getTime()),
        ipHash,
      })
      .catch((err) => console.error("guard: audit write failed:", err));

  let refusal;
  try {
    refusal = await checkLimits(deps.store, deps.cfg, who, ipHash, started);
  } catch (err) {
    // Fail closed: if the limit store is down we cannot tell whether the
    // budget is spent, and an open LLM route is the thing being fixed here.
    console.error("guard: limit check failed:", err);
    return Response.json(
      { error: "The tutor is busy. Please try again in a moment." },
      { status: 503 },
    );
  }
  if (refusal) {
    await audit(refusal.outcome, { inputTokens: 0, outputTokens: 0 });
    return refusalResponse(refusal);
  }

  return {
    who,
    async finish(outcome, usage) {
      const tokens = usage.inputTokens + usage.outputTokens;
      if (tokens > 0) {
        await deps.store
          .addUsage(utcDay(started), key, {
            ...usage,
            costMicroUsd: costMicroUsd(deps.cfg, usage.inputTokens, usage.outputTokens),
          })
          .catch((err) => console.error("guard: usage write failed:", err));
      }
      await audit(outcome, usage);
    },
  };
}

/**
 * Token estimate for when a provider reports nothing (a call aborted before
 * its final usage chunk, or a provider without usage).
 *
 * shortcut: ~4 characters per token is a rough average for German and English
 * text and ignores reasoning tokens. upgrade: if the audit log shows more than
 * ~5% of rows estimated, count with the model's tokenizer instead.
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

let memoryStore: MemoryLimitStore | undefined;

/** Production wiring: Postgres when DATABASE_URL is set, else memory. */
export async function defaultGuardDeps(): Promise<GuardDeps> {
  const [{ getUserId }, { hasDb, getDb }, { PgLimitStore }, { guestSecret }] =
    await Promise.all([
      import("../auth"),
      import("../db"),
      import("./pg-store"),
      import("./guest"),
    ]);
  let store: LimitStore;
  if (hasDb()) {
    store = new PgLimitStore(getDb());
  } else {
    // shortcut: without DATABASE_URL limits live in this process's memory,
    // so each serverless instance counts separately and a restart resets
    // them. upgrade: never deploy without DATABASE_URL; this path is for
    // `npm run dev` with an empty .env.local.
    memoryStore ??= new MemoryLimitStore();
    store = memoryStore;
  }
  return {
    getUserId,
    store,
    secret: guestSecret(),
    cfg: limitConfig(),
    now: () => new Date(),
  };
}
