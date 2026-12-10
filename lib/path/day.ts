/**
 * The learner's LOCAL calendar day as YYYY-MM-DD. Built from local date
 * parts on purpose: toISOString() is UTC and would roll the day over at the
 * wrong hour for anyone away from UTC, breaking streaks near midnight.
 */
export function localDay(d: Date = new Date()): string {
  const y = String(d.getFullYear()).padStart(4, "0");
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const HOUR = 3_600_000;

/**
 * A client-sent "local day" checked against the server clock. Somewhere on
 * Earth it is `today` only between UTC-12 and UTC+14, so any day outside
 * [UTC day at now-12h, UTC day at now+14h] is a wrong clock or a forged
 * request. Those are clamped to the server's UTC day rather than refused:
 * a learner with a broken clock still gets their review counted, but nobody
 * can write activity rows for arbitrary dates (or backfill a streak).
 */
export function plausibleDay(day: string, now: number): string {
  const utc = (t: number) => new Date(t).toISOString().slice(0, 10);
  const earliest = utc(now - 12 * HOUR);
  const latest = utc(now + 14 * HOUR);
  return day >= earliest && day <= latest ? day : utc(now);
}
