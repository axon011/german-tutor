import { describe, expect, it } from "vitest";
import { pathCheckSchema } from "../api/schemas";
import { plausibleDay } from "./day";

describe("plausibleDay", () => {
  const noonUtc = Date.UTC(2026, 11, 10, 12);
  it("accepts yesterday, today and tomorrow when a timezone can have them", () => {
    // At 12:00 UTC, UTC-12 is at 00:00 on the 10th and UTC+14 at 02:00 on the 11th.
    expect(plausibleDay("2026-12-10", noonUtc)).toBe("2026-12-10");
    expect(plausibleDay("2026-12-11", noonUtc)).toBe("2026-12-11");
    const earlyUtc = Date.UTC(2026, 11, 10, 3);
    expect(plausibleDay("2026-12-09", earlyUtc)).toBe("2026-12-09");
  });
  it("clamps days no timezone can have to the server's UTC day", () => {
    expect(plausibleDay("2026-12-09", noonUtc)).toBe("2026-12-10");
    expect(plausibleDay("2030-01-01", noonUtc)).toBe("2026-12-10");
    expect(plausibleDay("1999-01-01", noonUtc)).toBe("2026-12-10");
  });
});

describe("pathCheckSchema", () => {
  const base = { lessonId: "a1-01-introduce-yourself", day: "2026-12-10" };
  it("refuses more right answers than questions and a wrong question count", () => {
    expect(pathCheckSchema.safeParse({ ...base, correct: 3, total: 2 }).success).toBe(false);
    expect(pathCheckSchema.safeParse({ ...base, correct: 3, total: 10 }).success).toBe(false);
    expect(pathCheckSchema.safeParse({ ...base, correct: 4, total: 3 }).success).toBe(false);
  });
  it("accepts an honest score", () => {
    expect(pathCheckSchema.safeParse({ ...base, correct: 2, total: 3 }).success).toBe(true);
  });
});
