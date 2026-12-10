/**
 * Guest identity: a signed, http-only cookie the server issues.
 *
 * Guests have no account, but every LLM request still needs a stable "who"
 * so limits can be counted per person. The cookie holds a random id plus the
 * time it was issued, signed with HMAC-SHA256 under a server secret:
 *
 *   tutor_guest = v1.<uuid>.<issuedAtSeconds>.<base64url signature>
 *
 * The browser cannot read it (httpOnly) and cannot mint or alter one without
 * the secret, so "a new id per request" is not free: a fresh id only comes
 * from POST /api/guest, which is itself rate-limited per IP.
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const GUEST_COOKIE = "tutor_guest";
/** Cookie lifetime, and the oldest issue time a signature is accepted for. */
export const GUEST_MAX_AGE_S = 30 * 24 * 3600;

const VERSION = "v1";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function signGuest(
  id: string,
  issuedAtS: number,
  secret: string,
): string {
  const payload = `${VERSION}.${id}.${issuedAtS}`;
  return `${payload}.${sign(payload, secret)}`;
}

/**
 * The guest id inside a valid cookie value, or null. Rejects a wrong version,
 * a malformed id, a bad signature (compared in constant time), an issue time
 * in the future, and a cookie older than GUEST_MAX_AGE_S.
 */
export function verifyGuest(
  value: string | undefined,
  secret: string,
  nowS: number,
): string | null {
  if (!value || value.length > 200) return null;
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  const [, id, issued, sig] = parts;
  if (!UUID_RE.test(id) || !/^\d{1,12}$/.test(issued)) return null;
  const expected = Buffer.from(sign(`${VERSION}.${id}.${issued}`, secret));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return null;
  const issuedAtS = Number(issued);
  if (issuedAtS > nowS + 60 || nowS - issuedAtS > GUEST_MAX_AGE_S) return null;
  return id;
}

export function newGuestId(): string {
  return randomUUID();
}

/** The Set-Cookie header value for a freshly issued guest cookie. */
export function guestSetCookie(value: string, secure: boolean): string {
  return [
    `${GUEST_COOKIE}=${value}`,
    "Path=/api",
    `Max-Age=${GUEST_MAX_AGE_S}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/** One cookie's value from a raw Cookie header. */
export function readCookie(
  header: string | null,
  name: string,
): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * The signing secret: GUEST_COOKIE_SECRET, else AUTH_SECRET (already set
 * wherever sign-in works). Outside production a fixed dev secret keeps
 * `npm run dev` working with an empty .env; in production a missing secret
 * returns null and the LLM routes refuse to run rather than accept forgeries.
 */
export function guestSecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const s = env.GUEST_COOKIE_SECRET || env.AUTH_SECRET;
  if (s) return s;
  return env.NODE_ENV === "production" ? null : "dev-only-guest-secret";
}
