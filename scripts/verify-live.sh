#!/usr/bin/env bash
# Walk the whole hosted flow the way ChatGPT would: discover, register, connect
# with real Sirv credentials, exchange a PKCE code, then call actual tools.
#
# Credentials are read from the environment (never from argv, which would land
# in your shell history) and are only ever sent to the server under test.
#
#   export SIRV_CLIENT_ID=...
#   export SIRV_CLIENT_SECRET=...
#   ./scripts/verify-live.sh [base-url]
#
# Default base-url: https://tools.sirv.com/sirv-mcp
set -uo pipefail

B="${1:-https://tools.sirv.com/sirv-mcp}"
ORIGIN="$(printf %s "$B" | sed -E 's#(https?://[^/]+).*#\1#')"
BASE_PATH="${B#"$ORIGIN"}"

pass=0; fail=0
ok()   { printf "  \033[32mok\033[0m    %s\n" "$1"; pass=$((pass+1)); }
bad()  { printf "  \033[31mFAIL\033[0m  %s\n" "$1"; fail=$((fail+1)); }
step() { printf "\n\033[1m%s\033[0m\n" "$1"; }
json() { python3 -c "import sys,json;d=json.load(sys.stdin);print(d$1)" 2>/dev/null; }

if [ -z "${SIRV_CLIENT_ID:-}" ] || [ -z "${SIRV_CLIENT_SECRET:-}" ]; then
  echo "Set SIRV_CLIENT_ID and SIRV_CLIENT_SECRET first (Sirv dashboard -> Settings -> API)." >&2
  exit 2
fi

step "1. Health and version"
HEALTH=$(curl -sS --max-time 20 "$B/health")
VER=$(printf %s "$HEALTH" | json '["version"]')
[ -n "$VER" ] && ok "server is up, version $VER" || bad "no version in /health: $HEALTH"

step "2. OAuth discovery"
PRM_URL="$ORIGIN/.well-known/oauth-protected-resource$BASE_PATH/mcp"
AS_URL="$ORIGIN/.well-known/oauth-authorization-server$BASE_PATH"
PRM=$(curl -sS --max-time 20 "$PRM_URL")
AS=$(curl -sS --max-time 20 "$AS_URL")
MCP_URL=$(printf %s "$PRM" | json '["resource"]')
REG_EP=$(printf %s "$AS" | json '["registration_endpoint"]')
AUTH_EP=$(printf %s "$AS" | json '["authorization_endpoint"]')
TOK_EP=$(printf %s "$AS" | json '["token_endpoint"]')
[ -n "$MCP_URL" ] && ok "protected-resource metadata -> $MCP_URL" || bad "PRM missing at $PRM_URL"
[ -n "$TOK_EP" ]  && ok "authorization-server metadata -> $TOK_EP" || bad "AS metadata missing at $AS_URL"

step "3. Dynamic client registration"
CID=$(curl -sS --max-time 20 -X POST "$REG_EP" -H 'Content-Type: application/json' \
  -d '{"client_name":"verify-live.sh","redirect_uris":["http://localhost/callback"],"token_endpoint_auth_method":"none","grant_types":["authorization_code","refresh_token"],"response_types":["code"]}' \
  | json '["client_id"]')
[ -n "$CID" ] && ok "registered client $CID" || { bad "registration failed"; exit 1; }

step "4. Connect screen"
VERIFIER=$(openssl rand -hex 32)
CHALLENGE=$(printf %s "$VERIFIER" | openssl dgst -sha256 -binary | openssl base64 | tr '+/' '-_' | tr -d '=')
HTML=$(curl -sS --max-time 20 -G "$AUTH_EP" \
  --data-urlencode "client_id=$CID" --data-urlencode "response_type=code" \
  --data-urlencode "redirect_uri=http://localhost/callback" \
  --data-urlencode "code_challenge=$CHALLENGE" --data-urlencode "code_challenge_method=S256" \
  --data-urlencode "state=verify")
PENDING=$(printf %s "$HTML" | sed -n 's/.*name="pending_id" value="\([^"]*\)".*/\1/p' | head -1)
CONSENT=$(printf %s "$HTML" | sed -n 's/.*<form method="post" action="\([^"]*\)".*/\1/p' | head -1)
[ -n "$PENDING" ] && ok "connect form rendered" || { bad "no connect form"; exit 1; }

step "5. Submitting your Sirv credentials"
LOC=$(curl -sS --max-time 40 -o /tmp/verify-consent.html -D - -X POST "$ORIGIN$CONSENT" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "pending_id=$PENDING" \
  --data-urlencode "client_id=$SIRV_CLIENT_ID" \
  --data-urlencode "client_secret=$SIRV_CLIENT_SECRET" \
  | tr -d '\r' | sed -n 's/^[Ll]ocation: //p' | head -1)
CODE=$(printf %s "$LOC" | sed -n 's/.*[?&]code=\([^&]*\).*/\1/p')
if [ -z "$CODE" ]; then
  bad "Sirv rejected the credentials (check Settings -> API)"
  grep -o 'class="error">[^<]*' /tmp/verify-consent.html | sed 's/class="error">/        /'
  rm -f /tmp/verify-consent.html; exit 1
fi
rm -f /tmp/verify-consent.html
ok "credentials accepted, authorization code issued"

step "6. Token exchange (PKCE)"
TOKENS=$(curl -sS --max-time 20 -X POST "$TOK_EP" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=authorization_code" --data-urlencode "code=$CODE" \
  --data-urlencode "code_verifier=$VERIFIER" --data-urlencode "client_id=$CID" \
  --data-urlencode "redirect_uri=http://localhost/callback")
ACCESS=$(printf %s "$TOKENS" | json '["access_token"]')
[ -n "$ACCESS" ] && ok "access token issued" || { bad "token exchange failed: $TOKENS"; exit 1; }

rpc() {
  curl -sS --max-time 60 -X POST "$MCP_URL" \
    -H "Authorization: Bearer $ACCESS" -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' -d "$1" \
  | sed -n 's/^data: //p' | tail -1
}

step "7. Live MCP calls against your account"
INIT=$(rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}}')
SV=$(printf %s "$INIT" | json '["result"]["serverInfo"]["version"]')
[ "$SV" = "$VER" ] && ok "serverInfo version $SV matches /health" || bad "version mismatch: health=$VER serverInfo=$SV"

TOOLS=$(rpc '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
N=$(printf %s "$TOOLS" | json '["result"]["tools"].__len__()')
[ "${N:-0}" -ge 20 ] && ok "$N tools exposed" || bad "unexpected tool count: ${N:-none}"

WIDGET=$(printf %s "$TOOLS" | python3 -c '
import sys,json
t=[x for x in json.load(sys.stdin)["result"]["tools"] if x["name"]=="sirv_search_files"]
print((t[0].get("_meta") or {}).get("openai/outputTemplate","")) if t else print("")' 2>/dev/null)
[ "$WIDGET" = "ui://sirv/gallery.html" ] && ok "search tool advertises its UI component" || bad "widget metadata missing"

RES=$(rpc '{"jsonrpc":"2.0","id":3,"method":"resources/list"}')
RN=$(printf %s "$RES" | json '["result"]["resources"].__len__()')
[ "${RN:-0}" -eq 4 ] && ok "$RN UI components published" || bad "expected 4 UI components, got ${RN:-none}"

ACC=$(rpc '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"sirv_get_account_info","arguments":{}}}')
CDN=$(printf %s "$ACC" | python3 -c '
import sys,json
r=json.load(sys.stdin).get("result",{})
try:
    payload=json.loads(r["content"][0]["text"])
    print(payload.get("account",{}).get("cdnURL") or payload.get("cdnURL") or "")
except Exception:
    print("")' 2>/dev/null)
[ -n "$CDN" ] && ok "real API call succeeded, your CDN is $CDN" || bad "sirv_get_account_info failed: $(printf %s "$ACC" | head -c 200)"

SPIN=$(rpc '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"sirv_get_spin_embed_code","arguments":{"filename":"/example.spin"}}}')
if printf %s "$SPIN" | grep -q 'scripts.sirv.com/sirvjs/v3/sirv.js'; then
  ok "spin embed code uses the working viewer script (the 403 bug is fixed)"
else
  bad "spin embed code still points at the old 403 URL"
fi
if printf %s "$SPIN" | grep -q 'viewer_url'; then
  ok "spin tool offers a directly openable viewer_url"
else
  bad "spin tool no longer returns viewer_url"
fi

printf "\n\033[1m%d passed, %d failed\033[0m\n" "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
