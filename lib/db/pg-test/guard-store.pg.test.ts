/**
 * The Postgres-backed guard store and progress queries against a real
 * Postgres (see setup.ts). Skipped unless TEST_DATABASE_URL is set.
 */

import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../index";
import { connect, createUser, hasTestDb, truncateAll } from "./setup";

// Every query module calls getDb(); point it at the test database.
const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../index", () => ({
  getDb: () => state.db,
  hasDb: () => true,
}));
// DELETE /api/me asks Auth.js who is signed in; the test decides instead.
const who = vi.hoisted(() => ({ userId: "alice" as string | null }));
vi.mock("@/lib/api/http", () => ({
  requireUser: async () =>
    who.userId ?? Response.json({ error: "Not signed in" }, { status: 401 }),
}));

const { limitConfig } = await import("../../guard/config");
const { guardLlmRequest } = await import("../../guard");
const { issueGuest } = await import("../../guard/issue");
const { checkLimits, identityKey, minuteWindow, utcDay } = await import("../../guard/limits");
const { PgLimitStore } = await import("../../guard/pg-store");
const progress = await import("../progress");
const path = await import("../path");

const NOW = new Date("2026-12-10T12:00:30Z");
const DAY = utcDay(NOW);

describe.skipIf(!hasTestDb)("Postgres guard store", () => {
  let db: Db;
  let pool: Pool;

  beforeAll(() => {
    ({ db, pool } = connect());
    state.db = db;
  });
  afterAll(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    await truncateAll(pool);
  });

  it("counts 20 concurrent hits as exactly 1..20", async () => {
    const store = new PgLimitStore(db, () => 1);
    const counts = await Promise.all(
      Array.from({ length: 20 }, () => store.hit("id:g:x", minuteWindow(NOW))),
    );
    expect(counts.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const { rows } = await pool.query("SELECT count FROM rate_limit_hits WHERE key = 'id:g:x'");
    expect(rows).toEqual([{ count: 20 }]);
  });

  it("trips the per-identity limit at exactly request limit + 1 under concurrency", async () => {
    const store = new PgLimitStore(db, () => 1);
    const cfg = { ...limitConfig({}), perIdentityPerMinute: 15, perIpPerMinute: 1_000 };
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        checkLimits(store, cfg, { kind: "guest", id: "g1" }, "ip1", NOW),
      ),
    );
    expect(results.filter((r) => r === null)).toHaveLength(15);
    expect(results.filter((r) => r?.outcome === "rate_limited_identity")).toHaveLength(5);
  });

  it("sweeps windows older than two hours", async () => {
    const store = new PgLimitStore(db, () => 0); // always sweep
    await pool.query(
      `INSERT INTO rate_limit_hits (key, window_start, count) VALUES ('old', now() - interval '3 hours', 5)`,
    );
    await store.hit("new", minuteWindow(new Date()));
    const { rows } = await pool.query("SELECT key FROM rate_limit_hits ORDER BY key");
    expect(rows.map((r) => r.key)).toEqual(["new"]);
  });

  it("adds usage to the identity and the global row, and enforces the daily token budget", async () => {
    const store = new PgLimitStore(db, () => 1);
    const cfg = { ...limitConfig({}), dailyTokensGuest: 1_000 };
    const guest = { kind: "guest" as const, id: "g1" };
    const key = identityKey(guest);
    await Promise.all([
      store.addUsage(DAY, key, { inputTokens: 400, outputTokens: 100, costMicroUsd: 7 }),
      store.addUsage(DAY, key, { inputTokens: 300, outputTokens: 100, costMicroUsd: 5 }),
      store.addUsage(DAY, "g:other", { inputTokens: 10, outputTokens: 10, costMicroUsd: 1 }),
    ]);
    expect(await store.tokensOn(DAY, key)).toBe(900);
    expect(await store.spendOn(DAY)).toBe(13);
    const { rows } = await pool.query(
      `SELECT identity, requests FROM llm_usage_daily WHERE day = $1 ORDER BY identity`,
      [DAY],
    );
    expect(rows).toEqual([
      { identity: "*", requests: 3 },
      { identity: "g:g1", requests: 2 },
      { identity: "g:other", requests: 1 },
    ]);
    expect(await checkLimits(store, cfg, guest, "ip1", NOW)).toBeNull();
    await store.addUsage(DAY, key, { inputTokens: 100, outputTokens: 0, costMicroUsd: 1 });
    expect((await checkLimits(store, cfg, guest, "ip1", NOW))?.outcome).toBe("budget_identity");
    // Tomorrow is a new budget.
    expect(await checkLimits(store, cfg, guest, "ip1", new Date("2026-12-11T00:00:01Z"))).toBeNull();
  });

  it("refuses everyone once the global spend cap is reached", async () => {
    const store = new PgLimitStore(db, () => 1);
    const cfg = { ...limitConfig({}), globalDailySpendMicroUsd: 1_000 };
    await store.addUsage(DAY, "g:big", { inputTokens: 1, outputTokens: 1, costMicroUsd: 1_000 });
    const r = await checkLimits(store, cfg, { kind: "user", id: "u1" }, "ip9", NOW);
    expect(r?.outcome).toBe("budget_global");
    expect(r?.message).toMatch(/try again tomorrow/i);
  });

  it("writes one audit row per call, with no message text column", async () => {
    const store = new PgLimitStore(db, () => 1);
    const gate = await guardLlmRequest(
      new Request("http://x/api/chat", {
        method: "POST",
        headers: { "x-real-ip": "203.0.113.7" },
      }),
      "chat",
      {
        getUserId: async () => "alice",
        store,
        secret: "s",
        cfg: limitConfig({}),
        now: () => NOW,
      },
    );
    if (gate instanceof Response) throw new Error(`refused: ${gate.status}`);
    await gate.finish("ok", { inputTokens: 321, outputTokens: 12 });
    const { rows } = await pool.query("SELECT * FROM llm_audit_log");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      identity: "u:alice",
      route: "chat",
      outcome: "ok",
      input_tokens: 321,
      output_tokens: 12,
    });
    expect(rows[0].ip_hash).not.toContain("203.0.113.7");
    const cols = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'llm_audit_log' ORDER BY column_name`,
    );
    expect(cols.rows.map((c) => c.column_name)).toEqual([
      "duration_ms",
      "id",
      "identity",
      "input_tokens",
      "ip_hash",
      "outcome",
      "output_tokens",
      "route",
      "ts",
    ]);
    expect(await store.tokensOn(DAY, "u:alice")).toBe(333);
  });
});

describe.skipIf(!hasTestDb)("Postgres progress queries", () => {
  let db: Db;
  let pool: Pool;

  beforeAll(() => {
    ({ db, pool } = connect());
    state.db = db;
  });
  afterAll(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    await truncateAll(pool);
    await createUser(pool, "alice");
    await createUser(pool, "bob");
  });

  const mistake = (ts: number, span = "habe") => ({
    ts,
    level: "A1" as const,
    message: `Ich ${span} 25 Jahre ${ts}`,
    span,
    type: "grammar" as const,
    correction: "bin",
    explanation: "Age uses sein.",
  });

  it("derives cards when errors are written, and reading the due list never writes", async () => {
    await progress.appendErrors("alice", [mistake(1), mistake(2)], Date.now());
    const before = await pool.query("SELECT count(*)::int AS n FROM srs_cards");
    expect(before.rows[0].n).toBe(2);
    await pool.query("DELETE FROM srs_cards");
    const due = await progress.listDueCards("alice", Date.now());
    expect(due).toEqual([]);
    const after = await pool.query("SELECT count(*)::int AS n FROM srs_cards");
    expect(after.rows[0].n).toBe(0);
  });

  it("trims a learner's error log to the newest MAX_ERRORS_PER_USER rows", async () => {
    const extra = 5;
    const rows = Array.from({ length: progress.MAX_ERRORS_PER_USER + extra }, (_, i) =>
      mistake(1_000_000 + i, "x"),
    );
    // Insert in chunks the way a long-lived account accumulates them.
    for (let i = 0; i < rows.length; i += 500)
      await progress.appendErrors("alice", rows.slice(i, i + 500), Date.now());
    await progress.appendErrors("bob", [mistake(5)], Date.now());
    const { rows: counts } = await pool.query(
      `SELECT user_id, count(*)::int AS n, min(ts) AS oldest FROM error_records GROUP BY user_id ORDER BY user_id`,
    );
    expect(counts[0]).toMatchObject({ user_id: "alice", n: progress.MAX_ERRORS_PER_USER });
    expect(new Date(counts[0].oldest).getTime()).toBe(1_000_000 + extra);
    expect(counts[1]).toMatchObject({ user_id: "bob", n: 1 });
  });

  it("applies two concurrent reviews of one card instead of losing one (compare-and-set)", async () => {
    await progress.appendErrors("alice", [mistake(1)], Date.now());
    const {
      rows: [card],
    } = await pool.query("SELECT id FROM srs_cards");
    const results = await Promise.all([
      progress.reviewCard("alice", card.id, 5, Date.now()),
      progress.reviewCard("alice", card.id, 5, Date.now()),
    ]);
    expect(results).toEqual([true, true]);
    const { rows } = await pool.query("SELECT reps FROM srs_cards WHERE id = $1", [card.id]);
    expect(rows[0].reps).toBe(2);
    // Someone else's card is "missing", not reviewable.
    expect(await progress.reviewCard("bob", card.id, 5, Date.now())).toBe(false);
  });

  it("applies two concurrent word reviews and counts both in today's activity", async () => {
    await path.recordCheck("alice", "a1-01-introduce-yourself", 3, DAY);
    const {
      rows: [word],
    } = await pool.query("SELECT id FROM word_cards LIMIT 1");
    await Promise.all([
      path.reviewWord("alice", word.id, 5, Date.now(), DAY),
      path.reviewWord("alice", word.id, 5, Date.now(), DAY),
    ]);
    const { rows } = await pool.query("SELECT reps FROM word_cards WHERE id = $1", [word.id]);
    expect(rows[0].reps).toBe(2);
    const act = await pool.query("SELECT reviews, checks FROM daily_activity WHERE user_id = 'alice'");
    expect(act.rows[0]).toEqual({ reviews: 2, checks: 1 });
  });

  it("DELETE /api/me removes every row of that user and nobody else's", async () => {
    for (const user of ["alice", "bob"]) {
      await progress.appendErrors(user, [mistake(1)], Date.now());
      await progress.startLesson(user, "a1-01-introduce-yourself");
      await path.recordCheck(user, "a1-01-introduce-yourself", 2, DAY);
      await pool.query(
        `INSERT INTO account ("userId", type, provider, "providerAccountId", access_token)
         VALUES ($1, 'oauth', 'github', $1, 'secret-token')`,
        [user],
      );
      const store = new PgLimitStore(db, () => 1);
      await store.addUsage(DAY, `u:${user}`, { inputTokens: 1, outputTokens: 1, costMicroUsd: 1 });
      await store.audit({
        identity: `u:${user}`,
        route: "chat",
        outcome: "ok",
        inputTokens: 1,
        outputTokens: 1,
        durationMs: 1,
        ipHash: "h",
      });
    }

    who.userId = "alice";
    const { DELETE } = await import("@/app/api/me/route");
    const res = await DELETE();
    expect(res.status).toBe(200);

    const tables: [string, string][] = [
      ['"user"', "id"],
      ["account", '"userId"'],
      ["error_records", "user_id"],
      ["lesson_progress", "user_id"],
      ["srs_cards", "user_id"],
      ["word_cards", "user_id"],
      ["daily_activity", "user_id"],
    ];
    for (const [table, col] of tables) {
      const { rows } = await pool.query(
        `SELECT ${col} AS owner, count(*)::int AS n FROM ${table} GROUP BY ${col} ORDER BY 1`,
      );
      expect(rows, table).toEqual([{ owner: "bob", n: expect.any(Number) }]);
    }
    for (const table of ["llm_audit_log", "llm_usage_daily"]) {
      const { rows } = await pool.query(
        `SELECT identity FROM ${table} WHERE identity <> '*' ORDER BY 1`,
      );
      expect(rows.map((r) => r.identity), table).toEqual(["u:bob"]);
    }

    who.userId = null;
    expect((await DELETE()).status).toBe(401);
  });
});

describe.skipIf(!hasTestDb)("fail closed when the guard tables are missing", () => {
  let pool: Pool;
  let db: Db;

  beforeAll(async () => {
    // A schema with no tables: what production looks like if the migration
    // was not run before deploying.
    const admin = connect();
    await admin.pool.query("DROP SCHEMA IF EXISTS unmigrated CASCADE; CREATE SCHEMA unmigrated");
    await admin.pool.end();
    ({ db, pool } = connect({ searchPath: "unmigrated" }));
  });
  afterAll(async () => {
    await pool?.end();
  });

  const deps = () => ({
    getUserId: async () => null,
    store: new PgLimitStore(db, () => 1),
    secret: "s",
    cfg: limitConfig({}),
    now: () => NOW,
  });

  it("refuses LLM calls with 503 instead of running unmetered", async () => {
    const res = await guardLlmRequest(
      new Request("http://x/api/chat", { method: "POST" }),
      "chat",
      { ...deps(), getUserId: async () => "alice" },
    );
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(503);
  });

  it("refuses to issue guest cookies with 503", async () => {
    const res = await issueGuest(new Request("http://x/api/guest", { method: "POST" }), deps());
    expect(res.status).toBe(503);
  });
});
