/**
 * Compare-and-set for read-modify-write without transactions.
 *
 * neon-http runs one statement per request, so "SELECT the card, compute the
 * next SM-2 state, UPDATE it" is two round trips with a gap between them.
 * Two reviews of the same card in that gap (double tap, two tabs) would both
 * read the same state and the second write would silently drop the first.
 *
 * The fix: the UPDATE only applies if the row still holds the version that
 * was read (`WHERE ... AND reps = <read reps> AND due_at = <read due_at>`).
 * If another write got there first, zero rows change and we re-read and
 * recompute against the new state.
 */

export type CasResult = "applied" | "missing" | "conflict";

export async function compareAndSet<Row>(
  load: () => Promise<Row | undefined>,
  /** Write the next state IF the row still equals `seen`; true when a row changed. */
  write: (seen: Row) => Promise<boolean>,
  attempts = 3,
): Promise<CasResult> {
  for (let i = 0; i < attempts; i++) {
    const row = await load();
    if (!row) return "missing";
    if (await write(row)) return "applied";
  }
  return "conflict";
}
