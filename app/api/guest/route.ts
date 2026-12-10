import { defaultGuardDeps } from "@/lib/guard";
import { issueGuest } from "@/lib/guard/issue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST → sets the signed guest cookie the LLM routes require (see lib/guard). */
export async function POST(req: Request) {
  return issueGuest(req, await defaultGuardDeps());
}
