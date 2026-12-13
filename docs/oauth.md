# Hosting the Sirv MCP server with OAuth

ChatGPT and Claude on web/mobile cannot spawn a local process, and they do not
send custom headers. To connect from them, the server must be reachable at a
public HTTPS URL **and** speak OAuth 2.1 with Dynamic Client Registration.

This document covers the shipping setup (`AUTH_MODE=oauth`) and the migration to
a Sirv-operated authorization server when that lands.

## Modes

`SIRV_MCP_AUTH_MODE` picks how the HTTP transport authenticates callers.

| Mode    | Who it is for                                       | Status        |
| ------- | --------------------------------------------------- | ------------- |
| `none`  | Local use, scripts, single-tenant self-hosting       | default       |
| `oauth` | ChatGPT, Claude web/mobile, Claude Connectors        | **ship this** |
| `proxy` | Once Sirv runs its own authorization server          | not live yet  |

In `none` mode, credentials come from `x-sirv-client-id` /
`x-sirv-client-secret` request headers, falling back to the process env.

## How `oauth` mode works

Sirv has no user-facing OAuth login: it issues Client ID / Client Secret pairs
from the dashboard. So this server acts as its own OAuth 2.1 authorization
server and holds those credentials on the user's behalf.

```
ChatGPT                     tools.sirv.com                    api.sirv.com
   |                              |                                |
   |-- GET /.well-known/... ----->|                                |
   |-- POST /register ----------->|  dynamic client registration   |
   |-- GET /authorize ----------->|  renders the connect form      |
   |                              |                                |
   |     user enters Client ID + Secret                            |
   |                              |-- POST /token (verify) ------->|
   |                              |<-- 200 -----------------------|
   |<-- 302 ?code=... ------------|  credentials sealed (AES-GCM)  |
   |-- POST /token (PKCE) ------->|                                |
   |<-- access + refresh token ---|                                |
   |-- POST /mcp (Bearer) ------->|-- Sirv REST calls ------------>|
```

Properties worth knowing:

- **Credentials are never stored in plaintext.** They are sealed with
  AES-256-GCM under a key derived from `SIRV_MCP_TOKEN_SECRET`.
- **Credentials are verified before a code is minted.** A typo fails on the
  connect screen, not on the first tool call.
- **PKCE (S256) is mandatory**, authorization codes are single-use with a 60s
  TTL, and refreshing rotates the pair (the old access token stops working).
- Access tokens live 1 hour, refresh tokens 30 days.

## Configuration

| Variable                | Required | Notes                                                                   |
| ----------------------- | -------- | ----------------------------------------------------------------------- |
| `SIRV_MCP_AUTH_MODE`    | yes      | `oauth`                                                                  |
| `SIRV_MCP_PUBLIC_URL`   | yes      | Public URL. https, no query/fragment. **May include a path** (see below). |
| `SIRV_MCP_TOKEN_SECRET` | yes      | >= 32 chars. Stable across restarts and instances.                       |
| `SIRV_API_BASE_URL`     | no       | Defaults to `https://api.sirv.com/v2`.                                   |

### Mounting under a path

`SIRV_MCP_PUBLIC_URL` may carry a path, e.g. `https://tools.sirv.com/sirv-mcp`.
Everything then hangs off that prefix, which matters on a shared host: the SDK's
own `mcpAuthRouter` hardcodes `/authorize`, `/token`, `/register` and `/revoke`
at the origin root, so this server composes those handlers itself instead.

Only the two discovery documents stay at the root - RFC 8414 and RFC 9728 pin
them there, with the resource path appended:

| Path                                                        | What                        |
| ----------------------------------------------------------- | --------------------------- |
| `/.well-known/oauth-authorization-server{base}`               | AS metadata (RFC 8414)      |
| `/.well-known/oauth-authorization-server`                     | Same doc, root fallback     |
| `/.well-known/oauth-protected-resource{base}/mcp`             | PRM (RFC 9728)              |
| `{base}/mcp`                                                  | MCP endpoint, bearer-protected |
| `{base}/authorize`, `{base}/authorize/consent`                | Connect screen              |
| `{base}/token`, `{base}/register`, `{base}/revoke`            | OAuth 2.1                   |
| `{base}/health`                                               | Liveness                    |

The root fallback exists because some clients only ever probe the bare
`/.well-known/oauth-authorization-server` rather than the path-inserted form.

## The tools.sirv.com deployment

Live at **`https://tools.sirv.com/sirv-mcp/mcp`**.

| Piece         | Where                                                     |
| ------------- | --------------------------------------------------------- |
| App           | `/home/vhosts/tools.sirv.com/http/sirv-mcp` (`dist` + prod deps) |
| Service       | `sirv-mcp.service`, runs as `www-data` on `127.0.0.1:8795` |
| Config/secret | `/etc/sirv-mcp.env`, root-owned `0640`                     |
| Reverse proxy | `/usr/local/nginx/conf/sites.d/tools.sirv.com`             |
| Redeploy      | `./scripts/deploy.sh`                                      |

The nginx locations proxy without rewriting the path (`proxy_pass` has no
trailing slash) because the app builds its OAuth URLs from the prefix. Those
locations also shadow the directory, so `dist`, `node_modules` and
`package.json` are never served - verified with a 404 on each.

```bash
sudo systemctl status sirv-mcp        # state
sudo journalctl -u sirv-mcp -f        # logs
curl https://tools.sirv.com/sirv-mcp/health
```

### Verifying a deployment

`scripts/verify-live.sh` walks the entire flow the way a real client would -
discovery, dynamic registration, the connect screen, a PKCE token exchange, then
actual tool calls against your account. Credentials come from the environment so
they never reach your shell history:

```bash
export SIRV_CLIENT_ID=...
export SIRV_CLIENT_SECRET=...
./scripts/verify-live.sh
```

It exits non-zero on the first real problem and prints Sirv's own error if the
credentials are rejected. Pass a different base URL as `$1` to check another
deployment.

> Note on this host: `include /usr/local/nginx/conf/sites.d/*;` has no extension
> filter, so every `tools.sirv.com.bak-*` file in that directory is loaded as
> live config - which is where the "conflicting server name" warnings in
> `nginx -t` come from. Pre-existing, and benign because the real file sorts
> first and wins, but new backups belong outside `sites.d`.

### Three operational caveats

1. **Set `SIRV_MCP_STATE_DIR`, or every restart disconnects everyone.** Without
   it, registered clients and tokens live only in memory: a deploy erases them,
   the client keeps presenting a `client_id` the server has forgotten, and the
   host shows a generic "we couldn't connect your account". With it set, state
   is written to `<dir>/oauth-state.json` (`0600`) and reloaded on boot. The
   systemd unit uses `StateDirectory=sirv-mcp`, so the path is
   `/var/lib/sirv-mcp`.
2. **Still single-instance.** The file store is per-process; two instances would
   each keep their own copy and overwrite each other. Behind a load balancer,
   implement `OAuthStore` ([`src/oauth/store.ts`](../src/oauth/store.ts)) against
   Redis / KV / Postgres and pass it to `createAuthProvider()`.
   A custom store must atomically remove both tokens in `revokeGrant` and return
   `true` only if it removed the grant. Return `false` if another request already
   removed it. This prevents two simultaneous refreshes from both issuing a pair.
   Implementations that returned `void` must update this method.
3. **Rotating `SIRV_MCP_TOKEN_SECRET` invalidates every stored credential.**
   All users have to reconnect. Treat it as a long-lived deployment secret.

### Behind a reverse proxy

Set `SIRV_MCP_TRUST_PROXY` to the number of proxy hops (default 1). It must
match reality: too low and the rate limiters throw on the `X-Forwarded-For`
header and key every caller to the proxy; too high (or `true`) and a caller can
forge its own address to evade them.

## Migration to a Sirv-operated authorization server (`proxy`)

When Sirv ships real OAuth, `proxy` mode replaces the local authorization server
with the SDK's `ProxyOAuthServerProvider`. The swap point is a single function,
`createAuthProvider()` in [`src/oauth/index.ts`](../src/oauth/index.ts) - no tool,
transport or widget code changes.

For that to work, the Sirv platform needs to expose:

| Requirement                                          | Why                                              |
| ---------------------------------------------------- | ------------------------------------------------ |
| Authorization endpoint with login + consent UI        | The "Sign in with Sirv" button                    |
| Token endpoint (`authorization_code` + `refresh_token`) | Standard OAuth 2.1 exchange                     |
| PKCE S256 support                                     | Required by MCP clients; public clients have no secret |
| Dynamic Client Registration (RFC 7591)                | ChatGPT/Claude register themselves; no manual provisioning |
| Token introspection (RFC 7662) or a JWT with a public JWKS | So this server can validate a token it did not issue |
| Scopes mapping to Sirv API permissions                | e.g. `sirv:read`, `sirv:write`                    |
| A way to call the REST API with the issued token      | Today `SirvClient` exchanges clientId/secret at `POST /token`; in proxy mode it would carry the user's token directly |

The last row is the only one that touches this codebase beyond the swap point:
`TokenManager` ([`src/auth.ts`](../src/auth.ts)) would gain a branch that uses a
supplied bearer token instead of exchanging credentials.

Until all of that exists, `SIRV_MCP_AUTH_MODE=proxy` fails fast with a message
pointing here, rather than half-working.

## Submitting to the ChatGPT app directory

Beyond a working OAuth endpoint you will need: app name, logo, description,
company and privacy-policy URLs, MCP endpoint and tool descriptions, test
prompts with expected responses, and a demo recording made in ChatGPT's
Developer Mode that covers **both web and mobile** - web-only recordings are
rejected.
