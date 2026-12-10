import { createHmac } from "node:crypto";

/**
 * The caller's IP. On Vercel the platform sets `x-real-ip` and overwrites
 * `x-forwarded-for` at its edge, so a client cannot spoof either there.
 *
 * shortcut: trusts proxy headers, which any client can set when the app runs
 * without Vercel in front. upgrade: if the app is ever served from another
 * host, read the IP from that host's trusted header or the socket instead.
 */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const fwd = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || "unknown";
}

/**
 * IPs are personal data, so storage only ever sees a keyed hash: enough to
 * count requests per address, useless for recovering the address.
 */
export function hashIp(ip: string, secret: string): string {
  return createHmac("sha256", secret).update(`ip:${ip}`).digest("hex").slice(0, 24);
}
