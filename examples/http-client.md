# Remote HTTP transport

Run the server in HTTP mode (for a hosted deployment like `tools.sirv.com`):

```bash
SIRV_MCP_TRANSPORT=http PORT=3000 node dist/index.js
```

It exposes:

- `GET /health` -> `{ "status": "ok", "authMode": "none" }`
- `POST /mcp` -> MCP Streamable HTTP endpoint

> This page covers header-based auth (`SIRV_MCP_AUTH_MODE=none`, the default),
> which suits scripts and single-tenant hosting. **ChatGPT and Claude web/mobile
> cannot use it** - they require OAuth. See [`../docs/oauth.md`](../docs/oauth.md).

Credentials are passed **per request** via headers (so one deployment can serve
many tenants):

| Header                   | Purpose                          |
| ------------------------ | -------------------------------- |
| `x-sirv-client-id`       | API client ID                    |
| `x-sirv-client-secret`   | API client secret                |
| `x-sirv-account-alias`   | Optional account alias           |
| `x-sirv-jwt-secret`      | Optional JWT secret, for signed URLs |

If the headers are absent, the server falls back to `SIRV_CLIENT_ID` /
`SIRV_CLIENT_SECRET` from the environment (single-tenant mode).

Example `initialize` call:

```bash
curl -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'x-sirv-client-id: YOUR_ID' \
  -H 'x-sirv-client-secret: YOUR_SECRET' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

Client config (MCP clients that support remote HTTP servers):

```json
{
  "mcpServers": {
    "sirv": {
      "url": "https://tools.sirv.com/mcp",
      "headers": {
        "x-sirv-client-id": "your-client-id",
        "x-sirv-client-secret": "your-client-secret"
      }
    }
  }
}
```

## OAuth mode

With `SIRV_MCP_AUTH_MODE=oauth` the header path is replaced by bearer tokens and
the server additionally exposes the OAuth 2.1 endpoints:

```
GET  /.well-known/oauth-protected-resource/mcp
GET  /.well-known/oauth-authorization-server
POST /register          (dynamic client registration)
GET  /authorize         (connect screen)
POST /authorize/consent (credential submission)
POST /token
POST /revoke
```

Clients that speak OAuth need no configuration beyond the URL:

```json
{
  "mcpServers": {
    "sirv": { "url": "https://tools.sirv.com/mcp" }
  }
}
```
