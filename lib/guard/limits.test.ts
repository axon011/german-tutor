import { describe, expect, it } from "vitest";
import { costMicroUsd, limitConfig } from "./config";
import { checkLimits, identityKey, utcDay, type Identity } from "./limits";
import { MemoryLimitStore } from "./store";

const cfg = {
  ...limitConfig({}),
  perIdentityPerMinute: 3,
  perIpPerMinute: 5,
  dailyTokensGuest: 1_000,
  dailyTokensUser: 5_000,
  globalDailySpendMicroUsd: 100,
};
const guest: Identity = { kind: "guest", id: "g1" };
const user: Identity = { kind: "user", id: "u1" };
const NOW = new Date("2026-12-10T12:00:30Z");

describe("checkLimits", () => {
  it("allows up to the per-identity rate, then refuses until the next minute", async () => {
    const store = new MemoryLimitStore();
    for (let i = 0; i < 3; i++)
      expect(await checkLimits(store, cfg, guest, "ip1", NOW)).toBeNull();
    const r = await checkLimits(store, cfg, guest, "ip1", NOW);
    expect(r?.outcome).toBe("rate_limited_identity");
    expect(r?.retryAfterS).toBe(30);
    const nextMinute = new Date("2026-12-10T12:01:00Z");
    expect(await checkLimits(store, cfg, guest, "ip1", nextMinute)).toBeNull();
  });

  it("limits one IP across many identities", async () => {
    const store = new MemoryLimitStore();
    for (let i = 0; i < 5; i++) {
      const who: Identity = { kind: "guest", id: `g${i}` };
      expect(await checkLimits(store, cfg, who, "ip1", NOW)).toBeNull();
    }
    const r = await checkLimits(store, cfg, { kind: "guest", id: "g9" }, "ip1", NOW);
    expect(r?.outcome).toBe("rate_limited_ip");
    expect(await checkLimits(store, cfg, { kind: "guest", id: "g9" }, "ip2", NOW)).toBeNull();
  });

  it("enforces the daily token budget, larger for signed-in users", async () => {
    const store = new MemoryLimitStore();
    const day = utcDay(NOW);
    await store.addUsage(day, identityKey(guest), { inputTokens: 900, outputTokens: 100, costMicroUsd: 1 });
    await store.addUsage(day, identityKey(user), { inputTokens: 900, outputTokens: 100, costMicroUsd: 1 });
    const r = await checkLimits(store, cfg, guest, "ip1", NOW);
    expect(r?.outcome).toBe("budget_identity");
    expect(r?.message).toMatch(/sign in/);
    expect(await checkLimits(store, cfg, user, "ip2", NOW)).toBeNull();
    // A new UTC day starts a new budget.
    expect(await checkLimits(store, cfg, guest, "ip1", new Date("2026-12-11T00:00:01Z"))).toBeNull();
  });

  it("refuses everyone once the global spend cap is reached, with try-again-tomorrow", async () => {
    const store = new MemoryLimitStore();
    await store.addUsage(utcDay(NOW), "g:someone-else", { inputTokens: 1, outputTokens: 1, costMicroUsd: 100 });
    const r = await checkLimits(store, cfg, user, "ip9", NOW);
    expect(r?.outcome).toBe("budget_global");
    expect(r?.message).toMatch(/tomorrow/);
    expect(r?.retryAfterS).toBe(12 * 3600 - 30);
  });
});

describe("costMicroUsd", () => {
  it("prices tokens at the configured rate and rounds up", () => {
    const c = limitConfig({ LLM_PRICE_INPUT_PER_MTOK_USD: "0.15", LLM_PRICE_OUTPUT_PER_MTOK_USD: "0.6" });
    expect(costMicroUsd(c, 1_000_000, 0)).toBe(150_000);
    expect(costMicroUsd(c, 0, 1_000_000)).toBe(600_000);
    expect(costMicroUsd(c, 1, 0)).toBe(1);
  });
  it("reads limits from the environment and ignores junk", () => {
    expect(limitConfig({ LIMIT_GLOBAL_DAILY_SPEND_USD: "5" }).globalDailySpendMicroUsd).toBe(5_000_000);
    expect(limitConfig({ LIMIT_PER_IP_PER_MINUTE: "abc" }).perIpPerMinute).toBe(60);
  });
});
