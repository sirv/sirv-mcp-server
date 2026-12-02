#!/usr/bin/env bash
# Build the self-contained bundle and package it as a Claude Desktop
# extension (sirv-mcp.mcpb). The .mcpb is just a zip containing manifest.json
# at the root plus the bundled server (index.cjs).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "Building self-contained bundle..."
npx tsup --config tsup.bundle.config.ts >/dev/null

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cp manifest.json "$STAGE/manifest.json"
cp bundle/index.cjs "$STAGE/index.cjs"
cp assets/icon.png "$STAGE/icon.png"

OUT="$ROOT/sirv-mcp.mcpb"
rm -f "$OUT"
( cd "$STAGE" && zip -q -r "$OUT" manifest.json index.cjs icon.png )

echo "Created $OUT"
unzip -l "$OUT"
