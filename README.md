# @sirv/mcp-server

Official [Model Context Protocol](https://modelcontextprotocol.io) server for
[Sirv](https://sirv.com). Manage your Sirv media library - DAM, image CDN, 360
spin and video - from Claude, Cursor, Windsurf and any other MCP client, in
plain language.

> **60-second pitch:** Point your AI assistant at your Sirv account and say what
> you want. "Find every PNG in /aw26 with no tags, remove their backgrounds, and
> tag them 'cutout'." No SDK, no dashboard clicking, no docs to read. The server
> is a thin, well-described wrapper over the Sirv REST API, so the assistant
> picks the right call and runs it.

## Requirements

- Node.js >= 18 (the project targets >= 20; 18 works locally)
- A Sirv account with an API client (Sirv dashboard -> **Settings -> API**),
  which gives you a **Client ID** and **Client Secret**.

## Create Sirv API credentials

1. Log in to [my.sirv.com](https://my.sirv.com).
2. Go to **Settings -> API**.
3. Click **Create API client**, give it a name, and grant the scopes you need.
4. Copy the **Client ID** and **Client Secret** - the secret is shown once.

## Install & build (local dev)

```bash
npm install
npm run build
```

## Configure your client

### Claude Desktop - one-click extension (.mcpb, recommended)

Build a self-contained Desktop Extension and install it through the app, so
your credentials are entered in editable fields (the secret stored in the OS
keychain) - no JSON editing:

```bash
npm install
npm run pack:mcpb     # produces sirv-mcp.mcpb
```

Then in Claude Desktop: **Settings -> Extensions -> Install Extension**, pick
`sirv-mcp.mcpb`, and fill in your **Client ID** and **Client Secret**. The
account alias field is optional (auto-detected).

### Claude Desktop - manual config

Alternatively, edit `~/Library/Application Support/Claude/claude_desktop_config.json`
(macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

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

For local development, replace `command`/`args` with
`"command": "node", "args": ["/abs/path/to/sirv-mcp/dist/index.js"]`.

> Use **either** the extension **or** a manual `mcpServers` entry, not both -
> two "sirv" servers would register duplicate tools.

### Cursor / Windsurf

Same shape - see [`examples/cursor.json`](examples/cursor.json) and
[`examples/windsurf.json`](examples/windsurf.json).

### Remote HTTP (hosted)

See [`examples/http-client.md`](examples/http-client.md). Run with
`SIRV_MCP_TRANSPORT=http PORT=3000 node dist/index.js`; pass credentials per
request via `x-sirv-client-id` / `x-sirv-client-secret` headers.

## Environment variables

| Variable              | Required | Description                                           |
| --------------------- | -------- | ----------------------------------------------------- |
| `SIRV_CLIENT_ID`      | yes\*    | API client ID                                         |
| `SIRV_CLIENT_SECRET`  | yes\*    | API client secret                                     |
| `SIRV_ACCOUNT_ALIAS`  | no       | Override the CDN domain for URL tools (auto-detected) |
| `SIRV_API_BASE_URL`   | no       | Override API base (default `https://api.sirv.com/v2`) |
| `SIRV_MCP_TRANSPORT`  | no       | `stdio` (default) or `http`                           |
| `PORT`                | no       | HTTP transport port (default 3000)                    |

\* In HTTP mode credentials may instead be supplied per request via headers.

## Tools

| Tool                       | Description                                                              |
| -------------------------- | ------------------------------------------------------------------------ |
| `sirv_get_account_info`    | Account name, CDN URL, file size limit. Doubles as an auth check.        |
| `sirv_search_files`        | Lucene-style search across the account (filename, tags, dates, size...). |
| `sirv_list_folder`         | List the immediate contents of one folder (paginated).                   |
| `sirv_get_file_info`       | Full info + metadata for one file.                                       |
| `sirv_upload_file`         | Upload a local file to Sirv.                                             |
| `sirv_move_file`           | Move or rename a file/folder.                                            |
| `sirv_copy_file`           | Copy a file, keeping the original.                                       |
| `sirv_delete_file`         | Delete one file (requires `confirm=true`).                               |
| `sirv_set_file_meta`       | Set tags, title, description (alt text), product metadata.               |
| `sirv_zip_files`           | Zip files/folders into a downloadable archive (async).                   |
| `sirv_get_signed_url`      | Generate a JWT-protected (signed) URL for a private file.                |
| `sirv_create_folder`       | Create an empty folder.                                                  |
| `sirv_delete_folder`       | Delete a folder and contents (async; requires `confirm=true`).           |
| `sirv_folder_options`      | Get/set folder options (spin scanning, listing).                         |
| `sirv_build_image_url`     | Build a Sirv CDN transformation URL (local, no API call).                |
| `sirv_explain_url`         | Parse a Sirv URL into human-readable transformations.                    |
| `sirv_video_to_spin`       | Create a 360 spin from a video.                                          |
| `sirv_spin_to_video`       | Render an MP4 from a 360 spin.                                           |
| `sirv_get_spin_embed_code` | Generate the HTML embed snippet for a spin (local).                      |
| `sirv_build_video_url`     | Build a Sirv CDN video URL (local).                                     |
| `sirv_export_spin_360`     | Export a spin as a marketplace-ready ZIP (Amazon, Walmart, etc.).        |
| `sirv_get_usage`           | Storage and/or data-transfer usage.                                      |
| `sirv_list_users`          | List account users and roles.                                           |
| `sirv_get_user`            | Look up one user's name/email by ID.                                     |
| `sirv_get_billing_plan`    | Subscription plan, price and allowances.                                 |
| `sirv_fetch_url`           | Pull a remote URL into Sirv.                                            |

## Example prompts

See [`examples/prompts.md`](examples/prompts.md) for a 27-prompt
tool-selection benchmark. A few to try:

- "Is my Sirv connection working? What's my CDN URL?"
- "Find all PNGs in /aw26 tagged 'hero' uploaded in the last 7 days."
- "Give me a 1080x1080 WebP of /products/shoe-01.jpg cropped to the shoe."
- "Tag everything in /aw26 with 'autumn' and 'menswear'."
- "How much storage am I using?"

## Safety

- Destructive tools (`sirv_delete_file`, `sirv_delete_folder`) refuse to act
  unless called with `confirm=true`, and their descriptions instruct the
  assistant to confirm with you first.
- Secrets are masked in all log/error output. Logs go to **stderr** only
  (stdout carries the MCP protocol). A CI test asserts no secret leaks.

## Troubleshooting

- **"Missing required environment variable(s)"** - set `SIRV_CLIENT_ID` and
  `SIRV_CLIENT_SECRET`.
- **HTTP 401** - bad client ID/secret, or the client was deleted. Re-create it.
- **HTTP 403** - the API client lacks the required scope; grant it.
- **HTTP 429** - rate limited; the client backs off and retries. Check
  remaining quota with a usage prompt.
- **"NO_CDN_DOMAIN"** from URL tools - the account CDN domain could not be
  detected; check credentials or pass `account_alias`.
- **File path errors** - paths must be absolute and start with `/`.

## Known limitations / follow-ups

- No AI tools (background removal/replace, upscale, alt-text generation) and no
  `purge_cache`. AI methods were intentionally excluded from this build. Alt
  text can still be set manually via `sirv_set_file_meta` description.
- `sirv_search_files` returns up to 1000 results; the scroll API for larger
  sets is not yet wrapped.
- Async jobs (zip, folder delete) are briefly polled; long-running jobs return a
  job id rather than blocking until completion.
- Still uncovered (lower-priority REST endpoints): account mutation (update,
  custom domains, sub-accounts, events), POI, 3D model->GLB, tus resumable
  upload, single-file download, and over-time stats (spins views, aggregated
  traffic).
- Image/video URL transformation params cover the common set plus an
  `extra_params` escape hatch; verify advanced params (e.g. watermark) against
  your account.

## Development

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest
npm run build       # tsup -> dist (ESM + CJS)
npm run lint        # biome
```

## Links

- Functionality overview & example prompts: [`docs/overview.md`](docs/overview.md)
- Sirv REST API docs: https://sirv.com/help/articles/sirv-rest-api/
- Sirv dynamic imaging (URL params): https://sirv.com/help/articles/dynamic-imaging/
- Internal API gotchas: [`docs/api-gotchas.md`](docs/api-gotchas.md)

## License

MIT
