# @sirv/mcp-server

Official [Model Context Protocol](https://modelcontextprotocol.io) server for
[Sirv](https://sirv.com). Manage your Sirv media library - DAM, image CDN, 360
spin, video and AI Studio - from Claude, Cursor, Windsurf and any other MCP
client, in plain language.

> Status: **milestone 1 (skeleton)**. Ships stdio transport and one tool,
> `sirv_get_account_info`, which proves authentication end to end. More tools
> (files, folders, URL builder, spin, video, usage, AI Studio) land next.

## Requirements

- Node.js >= 18 (the project targets >= 20; 18 works locally)
- A Sirv account with an API client (Sirv dashboard -> **Settings -> API**),
  which gives you a **Client ID** and **Client Secret**.

## Install & build (local dev)

```bash
npm install
npm run build
```

## Configure Claude Desktop

Edit your Claude Desktop config:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Add the Sirv server. For local development point at the built file:

```json
{
  "mcpServers": {
    "sirv": {
      "command": "node",
      "args": ["/absolute/path/to/sirv-mcp/dist/index.js"],
      "env": {
        "SIRV_CLIENT_ID": "your-client-id",
        "SIRV_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

Once published to npm you'll be able to use the zero-install form in
[`examples/claude-desktop.json`](examples/claude-desktop.json):

```json
{
  "mcpServers": {
    "sirv": {
      "command": "npx",
      "args": ["-y", "@sirv/mcp-server"],
      "env": {
        "SIRV_CLIENT_ID": "your-client-id",
        "SIRV_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

Restart Claude Desktop. Then try:

> "Is my Sirv connection working? What's my CDN URL?"

Claude should call `sirv_get_account_info` and report your account alias and
delivery domain.

## Environment variables

| Variable             | Required | Description                                  |
| -------------------- | -------- | -------------------------------------------- |
| `SIRV_CLIENT_ID`     | yes      | API client ID from the Sirv dashboard        |
| `SIRV_CLIENT_SECRET` | yes      | API client secret                            |
| `SIRV_ACCOUNT_ALIAS` | no       | Account alias (multi-alias accounts)         |
| `SIRV_API_BASE_URL`  | no       | Override API base (default `https://api.sirv.com/v2`) |

## Tools

| Tool                    | Description                                              |
| ----------------------- | -------------------------------------------------------- |
| `sirv_get_account_info` | Account name, CDN URL, file size limit, creation date. Doubles as an auth/connectivity check. |

## Troubleshooting

- **"Missing required environment variable(s)"** - set `SIRV_CLIENT_ID` and
  `SIRV_CLIENT_SECRET` in the client's `env` block.
- **Auth failed (HTTP 401)** - the client ID/secret are wrong, or the API
  client was deleted. Re-create it in the Sirv dashboard.
- **403** - the API client lacks the required scope; grant it in the dashboard.
- Logs go to **stderr** only (stdout carries the MCP protocol). Secrets are
  masked in all log/error output.

## License

MIT
