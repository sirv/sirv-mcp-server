# Remote HTTP transport

Run the server in HTTP mode (for a hosted deployment like `mcp.sirv.com`):

```bash
SIRV_MCP_TRANSPORT=http PORT=3000 node dist/index.js
```

It exposes:

- `GET /health` -> `{ "status": "ok" }`
- `POST /mcp` -> MCP Streamable HTTP endpoint

Credentials are passed **per request** via headers (so one deployment can serve
many tenants):

| Header                   | Purpose                          |
| ------------------------ | -------------------------------- |
| `x-sirv-client-id`       | API client ID                    |
| `x-sirv-client-secret`   | API client secret                |
| `x-sirv-account-alias`   | Optional account alias           |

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
      "url": "https://mcp.sirv.com/mcp",
      "headers": {
        "x-sirv-client-id": "your-client-id",
        "x-sirv-client-secret": "your-client-secret"
      }
    }
  }
}
```
