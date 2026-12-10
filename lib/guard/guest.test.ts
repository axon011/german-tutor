import { describe, expect, it } from "vitest";
import {
  GUEST_MAX_AGE_S,
  guestSecret,
  guestSetCookie,
  readCookie,
  signGuest,
  verifyGuest,
} from "./guest";

const SECRET = "test-secret";
const ID = "0b9f0c3e-2f43-4c1b-9a51-6f8d2a1e7c10";
const NOW = 1_800_000_000;

describe("guest cookie", () => {
  it("round-trips a signed id", () => {
    expect(verifyGuest(signGuest(ID, NOW, SECRET), SECRET, NOW)).toBe(ID);
  });

  it("rejects a cookie signed with another secret", () => {
    expect(verifyGuest(signGuest(ID, NOW, "other"), SECRET, NOW)).toBeNull();
  });

  it("rejects a swapped id (the signature covers the id)", () => {
    const forged = signGuest(ID, NOW, SECRET).replace(ID, ID.replace("0b9f", "1b9f"));
    expect(verifyGuest(forged, SECRET, NOW)).toBeNull();
  });

  it("rejects a cookie past its max age and one issued in the future", () => {
    const v = signGuest(ID, NOW, SECRET);
    expect(verifyGuest(v, SECRET, NOW + GUEST_MAX_AGE_S + 1)).toBeNull();
    expect(verifyGuest(signGuest(ID, NOW + 3600, SECRET), SECRET, NOW)).toBeNull();
  });

  it("rejects garbage", () => {
    for (const v of [undefined, "", "v1.x.1.y", "v2." + ID + ".1.abc", "a".repeat(500)])
      expect(verifyGuest(v, SECRET, NOW)).toBeNull();
  });

  it("is http-only, scoped to /api, Secure on https", () => {
    const c = guestSetCookie("v", true);
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Path=/api");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain("Secure");
    expect(guestSetCookie("v", false)).not.toContain("Secure");
  });

  it("reads one cookie out of a header", () => {
    expect(readCookie("a=1; tutor_guest=v1.x; b=2", "tutor_guest")).toBe("v1.x");
    expect(readCookie(null, "tutor_guest")).toBeUndefined();
  });
});

describe("guestSecret", () => {
  it("prefers GUEST_COOKIE_SECRET, then AUTH_SECRET", () => {
    expect(guestSecret({ GUEST_COOKIE_SECRET: "g", AUTH_SECRET: "a" })).toBe("g");
    expect(guestSecret({ AUTH_SECRET: "a", NODE_ENV: "production" })).toBe("a");
  });
  it("fails closed in production without a secret", () => {
    expect(guestSecret({ NODE_ENV: "production" })).toBeNull();
    expect(guestSecret({ NODE_ENV: "development" })).toBe("dev-only-guest-secret");
  });
});
