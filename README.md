# @sirv/mcp-server

Official [Model Context Protocol](https://modelcontextprotocol.io) server for
[Sirv](https://sirv.com). Manage your Sirv media library - DAM, image CDN, 360
spin and video - from Claude, Cursor, Windsurf and any other MCP client, in
plain language.

> Try asking "Find the PNGs tagged 'hero' in /aw26 and give me a 600 px
> WebP link for each one."

## Requirements

- Node.js >= 18 (the project targets >= 20; 18 works locally)
- A Sirv account with an API client (Sirv app -> **Settings -> API access**),
  which gives you a **Client ID** and **Client Secret**.

## Create Sirv API credentials

1. Log in to the Sirv app.
2. Go to [**Settings -> API access**](https://app.sirv.com/settings/api)
   (in the classic app at my.sirv.com it is **Settings -> API**).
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

### Cursor - plugin (hosted, recommended)

This repository is a Cursor plugin: [`.cursor-plugin/plugin.json`](.cursor-plugin/plugin.json)
is the manifest and [`mcp.json`](mcp.json) points Cursor at the hosted server,
`https://tools.sirv.com/sirv-mcp/mcp`. Nothing runs on your machine and there
is no JSON to edit. The first time a Sirv tool is used, Cursor opens the Sirv
sign-in page, where you enter the **Client ID** and **Client Secret** of an API
client from the Sirv app (**Settings -> API access**). They are stored with the
connection, not in Cursor's config.

To add the hosted server by hand instead, put the contents of
[`mcp.json`](mcp.json) in `~/.cursor/mcp.json`.

### Cursor / Windsurf - local server

To run the server on your own machine (needed for uploading local files), use
the same shape as Claude Desktop - see [`examples/cursor.json`](examples/cursor.json)
and [`examples/windsurf.json`](examples/windsurf.json).

### Remote HTTP (hosted)

See [`examples/http-client.md`](examples/http-client.md). Run with
`SIRV_MCP_TRANSPORT=http PORT=3000 node dist/index.js`; pass credentials per
request via `x-sirv-client-id` / `x-sirv-client-secret` headers.

### ChatGPT / Claude web (OAuth) - hosted

ChatGPT and Claude on web and mobile cannot run a local process and do not send
custom headers - they need a public HTTPS endpoint speaking OAuth 2.1. One is
deployed:

```
https://tools.sirv.com/sirv-mcp/mcp
```

Add it as a custom MCP connector; the client discovers the OAuth endpoints and
shows a connect screen asking for your Sirv Client ID and Secret. Nothing else
to configure.

To run your own, see [`docs/oauth.md`](docs/oauth.md):

```bash
SIRV_MCP_TRANSPORT=http \
SIRV_MCP_AUTH_MODE=oauth \
SIRV_MCP_PUBLIC_URL=https://your-host.example.com/sirv-mcp \
SIRV_MCP_TOKEN_SECRET="$(openssl rand -hex 32)" \
node dist/index.js
```

Redeploy the hosted instance with [`scripts/deploy.sh`](scripts/deploy.sh).

## Inline UI (Apps SDK / MCP Apps)

Four tools ship a self-contained UI component that renders inline in hosts which
support it (ChatGPT and other MCP Apps clients):

| Tool                                       | Component                                                    |
| ------------------------------------------ | ------------------------------------------------------------ |
| `sirv_search_files`, `sirv_list_folder`     | Asset browser with a Grid / List toggle (thumbnails, or names with dates and sizes); click an asset to drill in |
| `sirv_build_image_url`                      | Live preview with width/quality/format/effect controls        |
| `sirv_get_spin_embed_code`                  | Interactive 360 viewer, falling back to the embed snippet     |
| `sirv_get_usage`                            | Storage donut and data-transfer chart                         |

Components are plain inline HTML with no external scripts or fonts, served as
`ui://sirv/*.html` resources. Hosts without UI support just show the text
result, so nothing depends on them. Set `SIRV_MCP_WIDGETS=off` to disable.

## Environment variables

| Variable                | Required | Description                                             |
| ----------------------- | -------- | ------------------------------------------------------- |
| `SIRV_CLIENT_ID`        | yes\*    | API client ID                                           |
| `SIRV_CLIENT_SECRET`    | yes\*    | API client secret                                       |
| `SIRV_ACCOUNT_ALIAS`    | no       | Override the CDN domain for URL tools (auto-detected)   |
| `SIRV_JWT_SECRET`       | no       | Secret of a JWT-protected folder, for `sirv_get_signed_url`. Kept here so it is never pasted into a chat |
| `SIRV_API_BASE_URL`     | no       | Override API base (default `https://api.sirv.com/v2`)   |
| `SIRV_MCP_TRANSPORT`    | no       | `stdio` (default) or `http`                             |
| `PORT`                  | no       | HTTP transport port (default 3000)                      |
| `SIRV_MCP_AUTH_MODE`    | no       | `none` (default) or `oauth` - see [docs/oauth.md](docs/oauth.md) |
| `SIRV_MCP_PUBLIC_URL`   | oauth    | Public HTTPS URL; may include a path to mount under it  |
| `SIRV_MCP_TOKEN_SECRET` | oauth    | >= 32 chars; encrypts stored credentials                |
| `SIRV_MCP_WIDGETS`      | no       | `off` disables the inline UI components                 |

\* In HTTP mode credentials may instead be supplied per request via headers, or
carried inside an OAuth access token.

## Tools

| Tool                       | Description                                                              |
| -------------------------- | ------------------------------------------------------------------------ |
| `sirv_get_account_info`    | Account name, CDN URL, file size limit. Doubles as an auth check.        |
| `sirv_get_profile`         | Identity of the connected account (stable id, alias, CDN host). ChatGPT uses it to label connected accounts. |
| `sirv_search_files`        | Lucene-style search across the account (filename, tags, dates, size...). |
| `sirv_list_folder`         | List the immediate contents of one folder (paginated).                   |
| `sirv_get_file_info`       | Full info + metadata for one file.                                       |
| `sirv_upload_file`         | Upload a file from this computer to Sirv. Local installs only: the hosted server cannot read your disk, so it does not offer this tool (use `sirv_fetch_url` or the Sirv app there). |
| `sirv_move_file`           | Move or rename a file/folder.                                            |
| `sirv_copy_file`           | Copy a file, keeping the original.                                       |
| `sirv_delete_file`         | Delete one file (requires `confirm=true`).                               |
| `sirv_set_file_meta`       | Set tags, title, description (alt text), product metadata.               |
| `sirv_zip_files`           | Zip files/folders into a downloadable archive (async).                   |
| `sirv_get_signed_url`      | Generate a JWT-protected (signed) URL for a private file.                |
| `sirv_create_folder`       | Create an empty folder.                                                  |
| `sirv_delete_folder`       | Delete a folder and contents (async; requires `confirm=true`).           |
| `sirv_folder_options`      | Get/set folder options (spin scanning, listing).                         |
| `sirv_build_image_url`     | Build an image URL. Check the file on the connected account.                |
| `sirv_explain_url`         | Parse a Sirv URL into human-readable transformations.                    |
| `sirv_video_to_spin`       | Create a 360 spin from a video.                                          |
| `sirv_spin_to_video`       | Render an MP4 from a 360 spin.                                           |
| `sirv_get_spin_embed_code` | Generate embed HTML and optionally fetch a preview.                      |
| `sirv_build_video_url`     | Build a video URL with a domain override or account lookup.                                     |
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

- Delete tools (`sirv_delete_file`, `sirv_delete_folder`) refuse to act
  unless called with `confirm=true`, and their descriptions instruct the
  assistant to confirm with you first, naming the account it would act on.
- Deleting is recoverable: files move to the account's Trash, where an Owner
  or Admin can restore them for a limited time (30 days on most plans).
- Secrets are masked in all log/error output. Logs go to **stderr** only
  (stdout carries the MCP protocol). A CI test asserts no secret leaks.

## Troubleshooting

- **"Missing required environment variable(s)"** - set `SIRV_CLIENT_ID` and
  `SIRV_CLIENT_SECRET`.
- **HTTP 401** - bad client ID/secret, or the client was deleted. Re-create it.
- **HTTP 403** - the API client lacks the required scope; grant it.
- **HTTP 429** - the client retries only when Sirv gives a short wait and
  the endpoint has a nonzero allowance. Check your account limits.
- **"NO_CDN_DOMAIN"** from URL tools - the account CDN domain could not be
  detected; check credentials or pass `account_alias`.
- **File path errors** - paths must be absolute and start with `/`.

## Known limitations / follow-ups

- No AI tools (background removal/replace, upscale, alt-text generation) and no
  `purge_cache`. AI methods were intentionally excluded from this build. Alt
  text can still be set manually via `sirv_set_file_meta` description.
- `sirv_search_files` returns up to 100 results per page. Use `from` and
  `size` to page through the first 1000 matches. Narrow larger searches.
- Spin exports check for existing files before rendering and again before
  a move. The API checks and writes are separate. Give simultaneous exports
  distinct source and destination paths to avoid overwriting files.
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

See [the regression test guide](docs/testing.md) for CLI and desktop
package checks, browser tests, Oracles and Spock.

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest
npm run build       # tsup -> dist (ESM + CJS)
npm run lint        # biome
```

## Links

- Release notes: [`CHANGELOG.md`](CHANGELOG.md)
- Functionality overview & example prompts: [`docs/overview.md`](docs/overview.md)
- Hosting with OAuth (ChatGPT / Claude web): [`docs/oauth.md`](docs/oauth.md)
- Sirv REST API docs: https://sirv.com/help/articles/sirv-rest-api/
- Sirv dynamic imaging (URL params): https://sirv.com/help/articles/dynamic-imaging/
- Internal API gotchas: [`docs/api-gotchas.md`](docs/api-gotchas.md)

## License

MIT
