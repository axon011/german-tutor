import { defaultGuardDeps } from "@/lib/guard";
import { getProvider } from "@/lib/llm";
import { handleCorrect } from "@/lib/routes/correct";

// Node runtime is required: ClaudeCodeProvider spawns a child process.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** See lib/routes/correct.ts for the contract and lib/guard for the checks. */
export async function POST(req: Request) {
  return handleCorrect(req, {
    guard: await defaultGuardDeps(),
    provider: () => getProvider("corrector"),
  });
}
