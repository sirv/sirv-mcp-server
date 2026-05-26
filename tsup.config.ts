import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  target: "node18",
  clean: true,
  dts: true,
  sourcemap: true,
  banner: { js: "#!/usr/bin/env node" },
});
