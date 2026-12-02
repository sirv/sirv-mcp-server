#!/usr/bin/env bash
# Deploy the HTTP/OAuth server to tools.sirv.com.
#
# Ships only the build output plus the manifests, then installs production
# dependencies on the host - the source, dev deps and .git never go up. The
# token secret lives in /etc/sirv-mcp.env on the server and is never touched
# here, so a redeploy cannot invalidate anyone's stored credentials.
#
# Usage: ./scripts/deploy.sh [ssh-host]
set -euo pipefail

HOST="${1:-tools.sirv.com}"
REMOTE_DIR=/home/vhosts/tools.sirv.com/http/sirv-mcp
SERVICE=sirv-mcp.service
HEALTH_URL=https://tools.sirv.com/sirv-mcp/health

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> Verifying before shipping"
npm run typecheck
npm test
npm run build

echo "==> Uploading to $HOST:$REMOTE_DIR"
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude bundle --exclude '*.mcpb' --exclude .DS_Store \
  ./dist ./assets ./package.json ./package-lock.json ./README.md ./docs \
  "$HOST:$REMOTE_DIR/"

echo "==> Installing production dependencies and restarting"
# The app directory stays owned by the deploying user and group-readable by
# www-data. The service never writes to it (state is in memory, logs go to
# journald), so read-only is both sufficient and safer - and it keeps rsync
# working on the next deploy.
# shellcheck disable=SC2029  # remote expansion of $REMOTE_DIR is intended
ssh "$HOST" "cd $REMOTE_DIR \
  && npm ci --omit=dev --silent \
  && sudo chgrp -R www-data $REMOTE_DIR \
  && sudo chmod -R g+rX $REMOTE_DIR \
  && sudo systemctl restart $SERVICE \
  && sleep 2 \
  && sudo systemctl is-active $SERVICE"

echo "==> Health check"
curl -fsS --max-time 20 "$HEALTH_URL" && echo
echo "Deployed."
