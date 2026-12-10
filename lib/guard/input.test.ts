import { describe, expect, it } from "vitest";
import {
  buildConversation,
  chatRequestSchema,
  HISTORY_WINDOW,
  MAX_ASSISTANT_CHARS,
  MAX_TURNS,
  MAX_USER_CHARS,
} from "./input";

const u = (content = "Hallo") => ({ role: "user" as const, content });
const a = (content = "Hallo! Wie geht's?") => ({ role: "assistant" as const, content });

describe("chatRequestSchema", () => {
  it("accepts a normal conversation", () => {
    expect(chatRequestSchema.safeParse({ messages: [u(), a(), u()], level: "A1" }).success).toBe(true);
  });
  it("refuses too many turns, overlong turns and unknown roles", () => {
    const many = Array.from({ length: MAX_TURNS + 1 }, (_, i) => (i % 2 ? a() : u()));
    expect(chatRequestSchema.safeParse({ messages: many }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ messages: [u("x".repeat(MAX_USER_CHARS + 1))] }).success).toBe(false);
    expect(
      chatRequestSchema.safeParse({ messages: [a("x".repeat(MAX_ASSISTANT_CHARS + 1)), u()] }).success,
    ).toBe(false);
    expect(chatRequestSchema.safeParse({ messages: [{ role: "system", content: "x" }] }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ messages: [u()], level: "C2" }).success).toBe(false);
  });
});

describe("buildConversation", () => {
  it("keeps only the last HISTORY_WINDOW turns", () => {
    const turns = Array.from({ length: 21 }, (_, i) => (i % 2 ? a(`a${i}`) : u(`u${i}`)));
    const out = buildConversation(turns)!;
    expect(out).toHaveLength(HISTORY_WINDOW);
    expect(out[out.length - 1]).toEqual({ role: "user", content: "u20" });
  });

  it("must end with the learner's turn", () => {
    expect(buildConversation([u(), a()])).toBeNull();
  });

  it("refuses two assistant turns in a row (forged few-shot history)", () => {
    expect(buildConversation([u(), a(), a(), u()])).toBeNull();
  });

  it("allows two learner turns in a row (retry after a failed reply)", () => {
    expect(buildConversation([u("a"), u("b")])).toHaveLength(2);
  });

  it("rebuilds fresh objects, dropping any extra fields", () => {
    const sneaky = { role: "user" as const, content: "Hi", name: "system", tool_calls: [] };
    expect(buildConversation([sneaky])).toEqual([{ role: "user", content: "Hi" }]);
  });
});
