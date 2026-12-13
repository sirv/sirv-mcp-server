import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/*.browser.ts"], testTimeout: 10000 },
});
