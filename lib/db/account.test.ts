import { getTableName, type Table } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

const deleted: string[] = [];
vi.mock("./index", () => ({
  getDb: () => ({
    delete: (table: Table) => ({
      where: async () => {
        deleted.push(getTableName(table));
      },
    }),
  }),
}));

describe("deleteAccount", () => {
  it("deletes the identity-keyed LLM rows, then the user (which cascades), in that order", async () => {
    const { deleteAccount } = await import("./account");
    await deleteAccount("user-1");
    expect(deleted).toEqual(["llm_audit_log", "llm_usage_daily", "user"]);
  });
});
