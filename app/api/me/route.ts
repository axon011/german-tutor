import { requireUser } from "@/lib/api/http";
import { deleteAccount } from "@/lib/db/account";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DELETE → { ok: true } after deleting the signed-in account and every row
 * that belongs to it (see lib/db/account.ts). The client signs out next,
 * which clears the session cookie.
 */
export async function DELETE() {
  const userId = await requireUser();
  if (userId instanceof Response) return userId;
  await deleteAccount(userId);
  return Response.json({ ok: true });
}
