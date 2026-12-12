import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/*.oracle.test.ts", "tests/explain.test.ts"] },
});
