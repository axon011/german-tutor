/**
 * The Postgres LimitStore. neon-http has no interactive transactions, so
 * every operation is ONE statement; the counters are atomic because each is a
 * single INSERT ... ON CONFLICT DO UPDATE ... RETURNING, which Postgres runs
 * under a row lock — two concurrent hits can never both read the same count.
 */

import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db";
import { llmAuditLog, llmUsageDaily, rateLimitHits } from "../db/schema";
import {
  GLOBAL_IDENTITY,
  type AuditEntry,
  type LimitStore,
  type UsageDelta,
} from "./store";

/** Counter rows older than this are deleted by the occasional sweep. */
const SWEEP_AFTER_MS = 2 * 3600_000;

export class PgLimitStore implements LimitStore {
  constructor(
    private readonly db: Db,
    private readonly random: () => number = Math.random,
  ) {}

  async hit(key: string, windowStart: Date): Promise<number> {
    // shortcut: old windows are swept on ~1% of hits instead of by a job, so
    // the table can hold a few hours of stale rows. upgrade: if
    // rate_limit_hits passes ~1M rows, move the sweep to a Vercel schedule.
    if (this.random() < 0.01) {
      await this.db
        .delete(rateLimitHits)
        .where(lt(rateLimitHits.windowStart, new Date(Date.now() - SWEEP_AFTER_MS)))
        .catch(() => {});
    }
    const [row] = await this.db
      .insert(rateLimitHits)
      .values({ key, windowStart, count: 1 })
      .onConflictDoUpdate({
        target: [rateLimitHits.key, rateLimitHits.windowStart],
        set: { count: sql`${rateLimitHits.count} + 1` },
      })
      .returning({ count: rateLimitHits.count });
    return row.count;
  }

  async tokensOn(day: string, identity: string): Promise<number> {
    const [row] = await this.db
      .select({
        tokens: sql<number>`(${llmUsageDaily.inputTokens} + ${llmUsageDaily.outputTokens})::float8`,
      })
      .from(llmUsageDaily)
      .where(and(eq(llmUsageDaily.day, day), eq(llmUsageDaily.identity, identity)));
    return row ? Number(row.tokens) : 0;
  }

  async spendOn(day: string): Promise<number> {
    const [row] = await this.db
      .select({ cost: llmUsageDaily.costMicroUsd })
      .from(llmUsageDaily)
      .where(
        and(eq(llmUsageDaily.day, day), eq(llmUsageDaily.identity, GLOBAL_IDENTITY)),
      );
    return row ? Number(row.cost) : 0;
  }

  async addUsage(day: string, identity: string, d: UsageDelta): Promise<void> {
    // Both rows in one multi-row upsert: the identity and the global total
    // can never disagree because one was written and the other was not.
    await this.db
      .insert(llmUsageDaily)
      .values(
        [identity, GLOBAL_IDENTITY].map((id) => ({
          day,
          identity: id,
          requests: 1,
          inputTokens: d.inputTokens,
          outputTokens: d.outputTokens,
          costMicroUsd: d.costMicroUsd,
        })),
      )
      .onConflictDoUpdate({
        target: [llmUsageDaily.day, llmUsageDaily.identity],
        set: {
          requests: sql`${llmUsageDaily.requests} + 1`,
          inputTokens: sql`${llmUsageDaily.inputTokens} + excluded.input_tokens`,
          outputTokens: sql`${llmUsageDaily.outputTokens} + excluded.output_tokens`,
          costMicroUsd: sql`${llmUsageDaily.costMicroUsd} + excluded.cost_micro_usd`,
        },
      });
  }

  async audit(e: AuditEntry): Promise<void> {
    await this.db.insert(llmAuditLog).values({
      identity: e.identity,
      ipHash: e.ipHash,
      route: e.route,
      outcome: e.outcome,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      durationMs: e.durationMs,
    });
  }
}
