import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Same alias as tsconfig "paths", so tests can import route files.
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    // The Postgres integration tests share one database; run files one by one.
    fileParallelism: false,
  },
});
