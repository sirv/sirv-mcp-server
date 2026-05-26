import { defineConfig } from "tsup";

// Self-contained build for the Claude Desktop (.mcpb) bundle: inline every
// dependency into a single CJS file so the extension needs no node_modules.
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["cjs"],
  target: "node18",
  outDir: "bundle",
  clean: true,
  dts: false,
  sourcemap: false,
  noExternal: [/.*/],
  banner: { js: "#!/usr/bin/env node" },
});
