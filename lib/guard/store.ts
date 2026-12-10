/**
 * Where limit counters and the audit log live. Production uses Postgres
 * (pg-store.ts); tests and a database-less `npm run dev` use the in-memory
 * twin below. Both implement the same contract, so the limiter logic in
 * limits.ts is tested once against the memory store.
 */

export type Outcome =
  | "ok"
  | "error"
  | "aborted"
  | "timeout"
  | "rate_limited_ip"
  | "rate_limited_identity"
  | "budget_identity"
  | "budget_global"
  | "bad_request";

export interface AuditEntry {
  identity: string;
  route: string;
  outcome: Outcome;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  ipHash: string;
}

export interface UsageDelta {
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

/** The key the whole site's totals are stored under in the usage table. */
export const GLOBAL_IDENTITY = "*";

export interface LimitStore {
  /**
   * Count one hit in a fixed window and return the count INCLUDING this hit.
   * Must be atomic: two concurrent hits never both see the same count.
   */
  hit(key: string, windowStart: Date): Promise<number>;
  /** Tokens (input + output) an identity used on a UTC day. */
  tokensOn(day: string, identity: string): Promise<number>;
  /** Whole-site spend on a UTC day, micro-USD. */
  spendOn(day: string): Promise<number>;
  /** Add one call's usage to the identity's row and to the global row. */
  addUsage(day: string, identity: string, d: UsageDelta): Promise<void>;
  audit(entry: AuditEntry): Promise<void>;
}

export class MemoryLimitStore implements LimitStore {
  hits = new Map<string, number>();
  usage = new Map<string, { tokens: number; cost: number }>();
  auditLog: (AuditEntry & { ts: Date })[] = [];

  async hit(key: string, windowStart: Date): Promise<number> {
    const k = `${key}@${windowStart.toISOString()}`;
    const n = (this.hits.get(k) ?? 0) + 1;
    this.hits.set(k, n);
    return n;
  }
  async tokensOn(day: string, identity: string): Promise<number> {
    return this.usage.get(`${day}|${identity}`)?.tokens ?? 0;
  }
  async spendOn(day: string): Promise<number> {
    return this.usage.get(`${day}|${GLOBAL_IDENTITY}`)?.cost ?? 0;
  }
  async addUsage(day: string, identity: string, d: UsageDelta): Promise<void> {
    for (const id of [identity, GLOBAL_IDENTITY]) {
      const k = `${day}|${id}`;
      const row = this.usage.get(k) ?? { tokens: 0, cost: 0 };
      row.tokens += d.inputTokens + d.outputTokens;
      row.cost += d.costMicroUsd;
      this.usage.set(k, row);
    }
  }
  async audit(entry: AuditEntry): Promise<void> {
    this.auditLog.push({ ...entry, ts: new Date() });
  }
}
