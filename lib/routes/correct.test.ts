import { describe, expect, it } from "vitest";
import { handleCorrect } from "./correct";
import { FakeProvider, guardDeps, post } from "./test-helpers";

const URL_ = "http://localhost/api/correct";
const reply = JSON.stringify({
  errors: [{ span: "habe", type: "grammar", correction: "bin", explanation: "Age uses sein." }],
});

describe("POST /api/correct", () => {
  it("refuses without identity", async () => {
    const provider = new FakeProvider([reply]);
    const res = await handleCorrect(post(URL_, { message: "Ich habe 25 Jahre" }, {}), {
      guard: guardDeps(),
      provider: () => provider,
    });
    expect(res.status).toBe(401);
    expect(provider.calls).toHaveLength(0);
  });

  it("returns corrections and records usage", async () => {
    const deps = guardDeps();
    const res = await handleCorrect(post(URL_, { message: "Ich habe 25 Jahre", level: "A1" }), {
      guard: deps,
      provider: () => new FakeProvider([reply], { inputTokens: 900, outputTokens: 80 }),
    });
    expect((await res.json()).errors).toHaveLength(1);
    expect(deps.store.auditLog[0]).toMatchObject({ route: "correct", outcome: "ok", inputTokens: 900 });
  });

  it("skips the model for trivial messages", async () => {
    const provider = new FakeProvider([reply]);
    const res = await handleCorrect(post(URL_, { message: "Ja!" }), { guard: guardDeps(), provider: () => provider });
    expect((await res.json()).errors).toEqual([]);
    expect(provider.calls).toHaveLength(0);
  });

  it("caps the client-supplied context", async () => {
    const res = await handleCorrect(
      post(URL_, { message: "Ich habe 25 Jahre", context: "x".repeat(601) }),
      { guard: guardDeps(), provider: () => new FakeProvider([reply]) },
    );
    expect(res.status).toBe(400);
  });

  it("audits a provider failure as an error", async () => {
    const deps = guardDeps();
    const failing = {
      async *streamChat(): AsyncIterable<string> {
        throw new Error("Groq API error 500");
      },
    };
    const res = await handleCorrect(post(URL_, { message: "Ich habe 25 Jahre" }), {
      guard: deps,
      provider: () => failing,
    });
    expect((await res.json()).errors).toEqual([]);
    expect(deps.store.auditLog[0].outcome).toBe("error");
  });
});
