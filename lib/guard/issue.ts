/**
 * POST /api/guest: hand a guest their signed identity cookie.
 *
 * Idempotent for a browser that already holds a valid cookie (or is signed
 * in). Issuing a NEW identity is rate-limited per IP, because a fresh guest
 * id is a fresh daily token budget: without this limit, clearing cookies in a
 * loop would reset the per-identity budget forever.
 */

import { guestSetCookie, newGuestId, signGuest } from "./guest";
import { clientIp, hashIp } from "./ip";
import { resolveIdentity, type GuardDeps } from "./index";

export async function issueGuest(req: Request, deps: GuardDeps): Promise<Response> {
  if (!deps.secret) {
    return Response.json({ error: "The tutor is not configured." }, { status: 503 });
  }
  const who = await resolveIdentity(req, deps);
  if (who) return Response.json({ kind: who.kind });

  const now = deps.now();
  const hour = new Date(Math.floor(now.getTime() / 3600_000) * 3600_000);
  const ipHash = hashIp(clientIp(req.headers), deps.secret);
  let count: number;
  try {
    count = await deps.store.hit(`guest-issue:${ipHash}`, hour);
  } catch (err) {
    console.error("guard: guest issue count failed:", err);
    return Response.json({ error: "Please try again in a moment." }, { status: 503 });
  }
  if (count > deps.cfg.guestIssuePerIpPerHour) {
    return Response.json(
      { error: "Too many new sessions from your network. Try again later.", code: "rate_limited_ip" },
      { status: 429, headers: { "retry-after": "3600" } },
    );
  }

  const value = signGuest(newGuestId(), Math.floor(now.getTime() / 1000), deps.secret);
  const secure = new URL(req.url).protocol === "https:";
  return Response.json(
    { kind: "guest" },
    { headers: { "set-cookie": guestSetCookie(value, secure) } },
  );
}
