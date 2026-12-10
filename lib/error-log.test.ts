import { describe, expect, it } from "vitest";
import { computeFocus, HALF_LIFE_DAYS, recencyWeight, type ErrorRecord } from "./error-log";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10);

function rec(type: ErrorRecord["type"], daysAgo: number, span = "x"): ErrorRecord {
  return {
    ts: NOW - daysAgo * DAY,
    level: "A1",
    message: `msg ${span}`,
    span,
    type,
    correction: "y",
    explanation: "e",
  };
}

describe("recencyWeight", () => {
  it("is a true 7-day half-life", () => {
    expect(recencyWeight(0)).toBe(1);
    expect(recencyWeight(HALF_LIFE_DAYS)).toBeCloseTo(0.5, 12);
    expect(recencyWeight(2 * HALF_LIFE_DAYS)).toBeCloseTo(0.25, 12);
  });
});

describe("computeFocus", () => {
  it("returns null below three records", () => {
    expect(computeFocus([rec("grammar", 0), rec("grammar", 1)], NOW)).toBeNull();
  });

  it("one recent mistake outranks an old one of another type", () => {
    const f = computeFocus(
      [rec("spelling", 30), rec("spelling", 31), rec("grammar", 0)],
      NOW,
    )!;
    expect(f.type).toBe("grammar");
    expect(f.count).toBe(1);
  });

  it("frequency wins when ages are equal, and the share is the decayed fraction", () => {
    const f = computeFocus(
      [rec("vocabulary", 7), rec("vocabulary", 7), rec("grammar", 7)],
      NOW,
    )!;
    expect(f.type).toBe("vocabulary");
    expect(f.share).toBeCloseTo(2 / 3, 12);
  });

  it("two mistakes a week old weigh exactly as much as one from today", () => {
    // 2 × 0.5 = 1 × 1: a tie, so whichever type the map saw first wins.
    const f = computeFocus(
      [rec("word-order", 7), rec("word-order", 7), rec("grammar", 0)],
      NOW,
    )!;
    expect(f.share).toBeCloseTo(0.5, 12);
  });

  it("gives the two newest examples of the focus type, newest first", () => {
    const f = computeFocus(
      [rec("grammar", 3, "a"), rec("grammar", 1, "b"), rec("grammar", 2, "c")],
      NOW,
    )!;
    expect(f.examples.map((e) => e.span)).toEqual(["b", "c"]);
  });

  it("treats a timestamp in the future as today, not as a heavier weight", () => {
    const f = computeFocus([rec("grammar", -5), rec("spelling", 0), rec("spelling", 0)], NOW)!;
    expect(f.type).toBe("spelling");
  });
});
