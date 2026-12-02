import { defineConfig } from "tsup";

// Self-contained build for the Claude Desktop (.mcpb) bundle: inline every
// dependency into a single CJS file so the extension needs no node_modules.
//
// Entry is mcpb-entry.ts, not index.ts: the extension only ever runs stdio, and
// a stdio-only entry keeps Express and the OAuth authorization server out of
// the reachable graph entirely. Output is still index.cjs, which manifest.json
// and scripts/pack-mcpb.sh expect.
export default defineConfig({
  entry: { index: "src/mcpb-entry.ts" },
  format: ["cjs"],
  target: "node18",
  outDir: "bundle",
  clean: true,
  dts: false,
  sourcemap: false,
  noExternal: [/.*/],
  banner: { js: "#!/usr/bin/env node" },
});
