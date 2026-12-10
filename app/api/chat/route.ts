import { defaultGuardDeps } from "@/lib/guard";
import { getProvider } from "@/lib/llm";
import { handleChat } from "@/lib/routes/chat";

// Node runtime is required: ClaudeCodeProvider spawns a child process.
export const runtime = "nodejs";
// Streaming responses must never be statically cached.
export const dynamic = "force-dynamic";

/** See lib/routes/chat.ts for the contract and lib/guard for the checks. */
export async function POST(req: Request) {
  return handleChat(req, {
    guard: await defaultGuardDeps(),
    provider: () => getProvider("conversation"),
  });
}
