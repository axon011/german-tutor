import { describe, expect, it } from "vitest";
import { compareAndSet } from "./cas";

describe("compareAndSet", () => {
  it("re-reads and applies on top of a concurrent write instead of overwriting it", async () => {
    // The stored row; `reps` is the version the conditional UPDATE checks.
    let stored = { reps: 1 };
    let concurrentWrites = 1; // another tab reviews the card between our read and write
    const result = await compareAndSet(
      async () => ({ ...stored }),
      async (seen) => {
        if (concurrentWrites-- > 0) stored = { reps: stored.reps + 1 };
        if (stored.reps !== seen.reps) return false; // WHERE reps = seen.reps matched nothing
        stored = { reps: seen.reps + 1 };
        return true;
      },
    );
    expect(result).toBe("applied");
    expect(stored.reps).toBe(3); // both reviews counted, none lost
  });

  it("reports a missing row and gives up after repeated conflicts", async () => {
    expect(await compareAndSet(async () => undefined, async () => true)).toBe("missing");
    expect(await compareAndSet(async () => ({}), async () => false, 2)).toBe("conflict");
  });
});

describe("draftsWithinCap", () => {
  it("never lets a learner's cards pass the cap", async () => {
    const { draftsWithinCap } = await import("./progress");
    expect(draftsWithinCap([1, 2, 3], 0, 10)).toEqual([1, 2, 3]);
    expect(draftsWithinCap([1, 2, 3], 9, 10)).toEqual([1]);
    expect(draftsWithinCap([1, 2, 3], 12, 10)).toEqual([]);
  });
});
