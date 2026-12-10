import { describe, expect, it } from "vitest";
import { guardDeps, post, SECRET, NOW } from "../routes/test-helpers";
import { readCookie, verifyGuest } from "./guest";
import { issueGuest } from "./issue";

const URL_ = "https://tutor.example/api/guest";

describe("POST /api/guest", () => {
  it("issues a signed, http-only cookie that the verifier accepts", async () => {
    const res = await issueGuest(post(URL_, {}, {}), guardDeps());
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    const value = readCookie(setCookie.split(";")[0], "tutor_guest");
    expect(verifyGuest(value, SECRET, NOW.getTime() / 1000)).not.toBeNull();
  });

  it("does not mint a new identity for a browser that has one", async () => {
    const res = await issueGuest(post(URL_, {}), guardDeps());
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("rate-limits new identities per IP (cookie clearing cannot reset budgets forever)", async () => {
    const deps = guardDeps({ cfg: { ...guardDeps().cfg, guestIssuePerIpPerHour: 2 } });
    for (let i = 0; i < 2; i++) expect((await issueGuest(post(URL_, {}, {}), deps)).status).toBe(200);
    expect((await issueGuest(post(URL_, {}, {}), deps)).status).toBe(429);
  });
});
