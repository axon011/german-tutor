/**
 * Delete-my-data. Removing the `user` row cascades (ON DELETE CASCADE) to
 * accounts (incl. the stored GitHub OAuth tokens), sessions, error records,
 * lesson progress, SRS cards, word cards and daily activity. The LLM usage
 * and audit rows are keyed by identity string rather than a foreign key, so
 * they are deleted explicitly first.
 *
 * neon-http has no transactions, so the three deletes run in order and the
 * user row goes last: if a step fails, a retry finds the account still there
 * and finishes the job.
 */

import { eq } from "drizzle-orm";
import { identityKey } from "../guard/limits";
import { getDb } from "./index";
import { llmAuditLog, llmUsageDaily, users } from "./schema";

export async function deleteAccount(userId: string): Promise<void> {
  const db = getDb();
  const key = identityKey({ kind: "user", id: userId });
  await db.delete(llmAuditLog).where(eq(llmAuditLog.identity, key));
  await db.delete(llmUsageDaily).where(eq(llmUsageDaily.identity, key));
  await db.delete(users).where(eq(users.id, userId));
}
