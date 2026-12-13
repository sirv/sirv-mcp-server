#!/usr/bin/env bash
# Run the same tool calls through the stdio entry in a trusted desktop package.
set -euo pipefail
package=${1:-sirv-mcp.mcpb}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

unzip -p "$package" manifest.json > "$work/manifest.json"
unzip -p "$package" index.cjs > "$work/index.cjs"
node -e 'console.log("Testing Sirv MCP desktop", require(process.argv[1]).version)' "$work/manifest.json"
export SIRV_TEST_ENTRY="$work/index.cjs"
if (( $# > 1 )); then
  shift
  npm test -- "$@"
else
  npm run test:workflows
fi
