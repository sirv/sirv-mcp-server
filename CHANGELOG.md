# Changelog

All notable changes to `@sirv/mcp-server`. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is
[semver](https://semver.org/).

## [0.7.0] - 2026-12-02

### Added

- **Every tool declares MCP annotations** (`readOnlyHint`, `destructiveHint`,
  `openWorldHint`). Hosts use them to decide what needs confirmation and store
  reviews check for them; none were declared before. Tools that can overwrite
  (upload, copy, move, fetch, set metadata) are marked destructive along with
  the two deletes, and `sirv_fetch_url` is the one open-world tool.
- **`sirv_get_profile`**, marked `_meta["openai/profile"]`, so ChatGPT can
  label a connected account by its Sirv alias instead of "<First name>'s Sirv
  account". The id is derived from the account's creation timestamp because
  the Sirv API exposes no account id.
- **The JWT secret is stored with the connection**: an optional field on the
  hosted connect screen (sealed with the credentials), an optional setting in
  the desktop extension, or `SIRV_JWT_SECRET`. `sirv_get_signed_url` no longer
  takes a `key` argument, so the secret is never pasted into a chat. One secret
  per connection.
- `sirv_export_spin_360` returns a download `url`, not only the path of the
  ZIP it saved.

### Fixed

- **Widgets timed out in ChatGPT** ("Couldn't open ... / Sirv timed out").
  The widget opened the MCP Apps handshake with core MCP's field names
  (`clientInfo`, `capabilities`) where `ui/initialize` requires `appInfo`. A
  host that validates the request rejected it and never sent the result. The
  widget now also reports its height and answers host requests.
- **The spin widget reloaded forever.** Every host event re-rendered the
  widget from scratch; with height reporting that became a loop. It now
  renders only when its data changes.
- **`sirv_delete_folder` reported success for a delete that had not
  happened.** It started Sirv's batch-delete job and returned. It now checks
  the folder exists, deletes an empty folder through the plain delete endpoint
  (batch delete has an hourly limit of 0 on some plans), polls the job
  otherwise, and reports a verified outcome.
- **Delete confirmations name the account** they would act on, and no longer
  call a deletion permanent: deleted files go to the account's Trash and can be
  restored for a limited time.
- **Tools' own refusals reached the model as `INTERNAL_ERROR: [object
  Object]`**, including the delete confirmation. Wrong credentials now report
  `AUTH_FAILED`, a dropped connection `NETWORK_ERROR`, and Sirv validation
  errors keep the field that failed. Sirv's stray `undefined:` prefix is
  dropped, and a zip that fails names the paths that do not exist.
- **A 429 is no longer retried on a guess.** Sirv's limits are hourly and its
  error says failed attempts extend the wait, so a retry happens only when Sirv
  names a wait of 5 seconds or less.
- **Sirv API calls could hang until the host gave up.** Each call now times
  out (15s; 60s for spin conversion and export, which finish before Sirv
  answers), and `sirv_get_usage` fetches storage and transfer in parallel and
  returns whichever succeeded.
- **The spin poster URL was rejected by Sirv.** Spins take `?thumb&w=`, not
  the `?thumbnail=` form videos use. Spin tools also refuse a path that is not
  a `.spin` instead of returning embed code for a JPEG.

### Security

- **`sirv_upload_file` is no longer offered by the hosted server.** It reads a
  path from the disk of the machine running the server, which on the hosted
  server is the server's own disk: it could not reach the user's file, and
  would read server files on behalf of any connected user. It remains in local
  installs. `sirv_fetch_url` explains what to do instead on the hosted server.

### Changed

- The connect screen and all hints point to the current app's
  **Settings -> API access** (`app.sirv.com/settings/api`), with the classic
  app's Settings -> API alongside.
- Documentation links (extension manifest, OAuth metadata) point to
  `sirv.com/help/articles/sirv-mcp-server/`.

## [0.6.2] - 2026-08-03

### Changed

- **The logo is now the Sirv "S" mark everywhere** - the same asset the domain
  serves as its favicon - replacing the wordmark shipped in 0.6.0. Two reasons:
  a wordmark shrinks to an illegible smudge in a square tile, and it has no
  background, so in Claude's extension list its dark ink sat on a dark surface
  and all but vanished. The mark is a white rounded tile with a dark letter, so
  it needs no light/dark pair and reads on any background. `serverInfo.icons`
  now carries that single entry and the light/dark wordmark variants are gone.

## [0.6.1] - 2026-08-03

### Fixed

- **The widget CSP was declared to `resources/list` only.** `_meta.ui.csp` rode
  the resource registration, so it appeared in the listing entry but not on the
  `contents[]` item returned by `resources/read` - which is where the MCP Apps
  docs put it and where hosts read the sandbox declaration off the very resource
  they are about to render. A host that only looks at the read response saw no
  declared domains and sandboxed the widget with the restrictive default. The
  same `_meta` now rides both, covered by a test that drives a real client over
  an in-memory transport.
- The declaration is also emitted flat on `ui` (`resourceDomains`,
  `connectDomains`, …) alongside the nested `ui.csp`, matching the Apps SDK docs.

### Added

- The domain now serves a favicon. Connector UIs, ChatGPT included, take an
  integration's icon from the origin favicon rather than from
  `serverInfo.icons` - verified by log: ChatGPT (`openai-mcp/1.0.0`) never
  fetched the advertised icons, while Cloudinary's MCP origin serves a favicon
  and ours returned 404, which is why the Sirv connector showed a blank tile.
  `tools.sirv.com/favicon.ico` and `/apple-touch-icon.png` now serve the Sirv
  "S" mark. Nginx-side change, outside this package.

### Note

ChatGPT's **"CSP off" badge on a widget header is host behaviour for connectors
in developer mode**, not a server-side defect: ChatGPT only enforces and
reflects a declared widget CSP once the app is published/verified, so the badge
stays regardless of what the server sends. Nothing above removes it.

## [0.6.0] - 2026-08-03

### Added

- **Sirv logo**, advertised through `serverInfo.icons` (MCP `Implementation.icons`)
  and served from `{base}/icons`. Light and dark variants at 256px, 512px and as
  SVG. PNG is listed first because the spec only requires clients to support
  PNG and JPEG - SVG is a "SHOULD".
  - The supplied artwork used `fill="currentColor"` and
    `fill="var(--color-primary)"`, neither of which resolves outside Sirv's own
    pages, so the accent stroke would have rendered black or not at all. The
    assets bake in the resolved brand colour (`#1b6fec`, from
    `--color-primary` → `--color-blue-500`) and an explicit ink per theme.
  - `serverInfo` also gained `title: "Sirv"` and `websiteUrl`.
  - `SIRV_MCP_ICON_BASE` overrides the location for self-hosted deployments.
- The Claude Desktop extension carries the same icon (`manifest.json` `icon`,
  packaged into the `.mcpb`).

## [0.5.0] - 2026-08-03

### Fixed

- **Every restart disconnected every user.** OAuth clients and tokens lived only
  in memory, so a routine deploy erased them: the client went on presenting a
  `client_id` the server had forgotten, and the host reported a bare "We
  couldn't connect your account". A new `FileOAuthStore` persists registrations,
  codes and tokens to disk (atomic write-then-rename, `0600`, expired entries
  swept on load), selected by setting `SIRV_MCP_STATE_DIR`. Without it the server
  keeps the old in-memory behaviour and now warns at startup. Pending consents
  are deliberately not persisted - they last minutes and are better restarted.
- **`trust proxy` was unset behind nginx**, so `express-rate-limit` raised
  `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` on every request to a rate-limited route
  and keyed all callers to the proxy's own address. Set to one hop, overridable
  with `SIRV_MCP_TRUST_PROXY`. A hop count rather than `true`, which would let a
  caller forge its own address and evade the limiter.

### Deployment

The service now uses systemd `StateDirectory=sirv-mcp`, giving it
`/var/lib/sirv-mcp` to write to despite `ProtectSystem=strict`.

## [0.4.2] - 2026-08-03

### Fixed

Gallery component, from feedback on the first ChatGPT run:

- **Name and size ran together on one line** (".Trashfolder", "1.html42 KB").
  They were inline `<span>`s, so `display`, `overflow` and `text-overflow` had
  nothing to apply to. Now block-level, which also makes the clamping below work.
- **Long names spilled out of the tile.** They now clamp to two lines with
  `overflow-wrap: anywhere` for unbroken strings, and the full path is on the
  tile's `title` for hover.
- **Folder icon** replaced with Sirv's own SVG, inheriting `currentColor` so it
  follows the theme.
- **Items were in no particular order.** Sirv returns readdir in its own order,
  and search hits routinely share an identical relevance score, so the grid
  looked shuffled. Entries are now sorted folders-first then naturally
  alphabetical ("file2" before "file10", case-insensitive). An explicit `sort`
  argument to `sirv_search_files` still wins.

## [0.4.1] - 2026-08-03

### Changed

- **Adopted Sirv's canonical preview URL forms.** Spins now use
  `?w=&h=&image=<frames>&q=50` and video / 3D models use `?thumbnail=&q=50`,
  replacing the ad-hoc `?image&w=` and `?thumb&w=` that had been reverse
  engineered from behaviour.
- **`image=<frames>` turns out to be the weight lever**, not just an on switch:
  bytes scale linearly with the frame count, clamped to however many the spin
  actually has (`image=5` → 60 KB, `image=24` → 272 KB, `image=37` → 402 KB at
  256px; higher values saturate). The inline preview now walks a width ladder
  (400 → 320 → 256 → 200) and keeps the first size that fits the host's ~1 MB
  content cap, instead of being pinned to 300px. In practice that means a 320px
  rotation where before it was 300px, and it adapts to spins with more frames.
- `q` is a JPEG-only knob - it halves the video poster (7.3 KB → 4.3 KB) and
  does nothing for the GIF or the PNG model render. Applied where it helps.

### Added

- The gallery component now shows real previews for videos, 3D models and PDFs
  instead of a text extension badge, falling back to the badge if the preview
  does not load.

## [0.4.0] - 2026-08-03

### Added

- **The spin is now attached to the tool result as real image bytes**, so it
  displays without the user clicking anything. Returning a markdown image URL
  was never going to work: hosts do not fetch remote hosts on the user's behalf,
  so Claude Desktop showed a "Show Image" placeholder instead of the rotation.
  An MCP image content block travels through the MCP channel and is rendered
  directly. Verified end to end: a looping 71-frame GIF89a arrives as
  `image/gif`, 546 KB decoded / 728 KB base64.
  - Claude Desktop caps tool content at ~1 MB and base64 inflates by 4/3, so the
    inline copy is capped at 300px (350px already breaks the cap). The
    separately requestable `animated_preview_url` keeps honouring
    `preview_width` for larger sizes.
  - If the animation does not fit or the CDN call fails, the still poster frame
    is attached instead; if that fails too the result is simply text.
  - `inline_preview: false` turns the attachment off. Note that with it on the
    tool now makes a CDN request, where before it was purely local.

## [0.3.1] - 2026-08-03

### Changed

- **`sirv_search_files` returns a compact list instead of the raw Elasticsearch
  envelope.** Every hit carried `_index`, `_type`, `_id`, `_score`, `_routing`
  and `sort` around a nested `_source` - roughly 4.5x the useful bytes, and
  ~3.4x more text for the model to read on a 10-hit page. It now returns
  `{ total, returned, files: [{path, name, isDirectory, size, contentType, mtime}], query }`.
- **Deleted files are excluded from search by default.** `/.Trash` results
  otherwise sit alongside live ones, and an assistant that notices it is being
  handed deleted paths simply searches again with a narrower query - which is
  where repeated `sirv_search_files` calls for one request came from. Pass
  `include_trash=true` to get the old behaviour.

## [0.3.0] - 2026-08-03

### Fixed

- **UI components spoke the wrong protocol, so MCP hosts rendered empty boxes.**
  They only implemented the OpenAI Apps SDK convention (`window.openai.toolOutput`
  plus an `openai:set_globals` event). MCP Apps / SEP-1865 - the official
  extension, and what Claude uses - instead runs JSON-RPC 2.0 over postMessage:
  the view sends `ui/initialize`, the host answers, the view confirms with
  `ui/notifications/initialized`, and only then does the host push
  `ui/notifications/tool-result` carrying `structuredContent`. Never having done
  the handshake, the components were never sent any data and drew nothing. Both
  transports are now supported; `ui/message` and `ui/open-link` back the
  follow-up and link actions where the OpenAI globals are absent.
- **`_meta.ui.csp` used the wrong field names.** MCP Apps spells them
  `connectDomains` / `resourceDomains` / `frameDomains` / `baseUriDomains`; the
  OpenAI snake_case spelling was sent instead, so hosts could not read the
  declared domains and fell back to the restrictive default (`img-src 'self'
  data:`) - which blocks every thumbnail and spin GIF loaded from the Sirv CDN.
  Both spellings are now emitted.
- A component that never receives data no longer sits blank: it shows a loading
  state, and after five seconds says the data never arrived and points at the
  message text. Status messages no longer clobber the component's own markup,
  which previously turned a slow render into a hard failure.

### Note

Some Claude builds are reported not to mount the component iframe at all after
`resources/read` succeeds ([ext-apps#482](https://github.com/modelcontextprotocol/ext-apps/issues/482),
[claude-ai-mcp#165](https://github.com/anthropics/claude-ai-mcp/issues/165)).
Where that happens the box stays empty regardless of what the server sends -
this release makes sure the server side is correct and the failure is legible.

## [0.2.3] - 2026-08-03

### Added

- **`sirv_get_spin_embed_code` now returns an `animated_preview_url`** - Sirv
  renders a `.spin` as a looping animated GIF via `?image`, so a spin can be
  shown inline as a plain markdown image in any client that displays images. A
  static `poster_url` (`?thumb`) comes along with it, and `preview_width`
  controls the GIF's weight (300px ~0.5 MB, 400px default ~0.9 MB, 600px ~1.6 MB).
  Previously the only ways to see a spin were a link or an embed snippet, so
  "show me a spin" could not actually show anything inside a chat.
- The spin UI component now falls back to that GIF when the interactive viewer
  script is blocked, instead of dropping to the embed snippet alone.

## [0.2.2] - 2026-08-03

### Changed

- **`sirv_get_spin_embed_code` now leads with a `viewer_url`.** Sirv already
  serves the `.spin` URL itself as a complete hosted viewer page, but the tool
  only returned an embed snippet - so when asked to "show me a spin", assistants
  pasted that snippet into a generated HTML file and produced an empty box. The
  snippet loads a script from `scripts.sirv.com`, and chat sandboxes block
  third-party scripts, so it can only ever work on a real web page. The tool now
  returns `viewer_url` plus a `note`, and the description tells the model to
  hand over the link rather than build a preview that cannot render.

## [0.2.1] - 2026-08-03

### Fixed

- **Unsubstituted `.mcpb` placeholders leaked into every generated URL.** Claude
  Desktop passes a manifest template such as `${user_config.account_alias}`
  through verbatim when the matching optional field is left blank at install
  time, instead of omitting the variable. The server took that literally, so
  `sirv_build_image_url`, `sirv_build_video_url` and `sirv_get_spin_embed_code`
  all emitted unusable links like
  `https://${user_config.account_alias}.sirv.com/photo.jpg`. Any value shaped
  like `${...}` is now treated as unset. Required credentials still fail loudly
  rather than silently falling back.
- **`cdnURL` from `GET /account` has no scheme.** The API returns
  `igor.sirv.com`, not `https://igor.sirv.com`, and the URL builders used it
  as-is - producing relative-looking, broken links whenever the CDN base was
  resolved from the account rather than from `SIRV_ACCOUNT_ALIAS`. A new
  `normalizeCdnBase()` accepts an alias, a bare host, a protocol-relative host
  or a full URL and always returns an absolute origin.

Both bugs were present in 0.1.0 and only surface with a real account, so they
were invisible to the existing tests. Regression tests cover both.

## [0.2.0] - 2026-08-03

### Added

- **OAuth 2.1 authorization server**, which is what ChatGPT and Claude on
  web/mobile require - neither can spawn a local process or send custom headers.
  Enabled with `SIRV_MCP_AUTH_MODE=oauth`.
  - Dynamic Client Registration (RFC 7591), so clients register themselves.
  - Mandatory PKCE (S256); authorization codes are single-use with a 60s TTL.
  - Refresh rotation: issuing a new pair revokes the old one.
  - A connect screen collects the Sirv Client ID and Secret once and verifies
    them against Sirv before minting a code, so a typo fails on the form rather
    than on the first tool call.
  - Credentials are sealed with AES-256-GCM under a key derived from
    `SIRV_MCP_TOKEN_SECRET` and never stored in plaintext.
  - Designed to be swapped: when Sirv operates its own authorization server,
    `createAuthProvider()` is the single point that changes. See
    [`docs/oauth.md`](docs/oauth.md) for the contract that server must implement.
- **Inline UI components** (Apps SDK / MCP Apps) for four tools - an asset
  gallery, a live image-transformation preview, a 360 spin viewer and a usage
  chart. Published as `ui://sirv/*.html` resources; self-contained HTML with no
  external scripts or fonts. Hosts without UI support fall back to the text
  result, so no tool depends on them. Disable with `SIRV_MCP_WIDGETS=off`.
- **Path-prefixed hosting.** `SIRV_MCP_PUBLIC_URL` may include a path, e.g.
  `https://tools.sirv.com/sirv-mcp`, and every route hangs off it. The SDK's own
  `mcpAuthRouter` is not used because it pins `/authorize`, `/token`, `/register`
  and `/revoke` to the origin root, which would claim four generic top-level
  paths on a shared host. Only the two `/.well-known/` discovery documents stay
  at the root, where RFC 8414 and RFC 9728 require them.
- `version` in the `/health` response, so the live build is identifiable without
  shell access.
- [`scripts/deploy.sh`](scripts/deploy.sh) - verify, ship, restart, health-check.
- [`scripts/verify-live.sh`](scripts/verify-live.sh) - walks the whole hosted
  flow the way a real client would, ending in real tool calls against your
  account. Credentials come from the environment, never argv.
- [`docs/oauth.md`](docs/oauth.md) - hosting guide and the migration contract.

### Fixed

- **`sirv_get_spin_embed_code` generated a snippet that could not work.** It
  pointed at `https://<alias>.sirv.com/static/js/sirv.js`, which answers **403**.
  The viewer is served from the shared script host,
  `https://scripts.sirv.com/sirvjs/v3/sirv.js`. Present since 0.1.0, so every
  embed snippet handed to a user was broken.

### Changed

- HTTP transport moved from raw `node:http` to Express, which the SDK's OAuth
  handlers require.
- The Claude Desktop extension builds from a stdio-only entry point
  (`src/mcpb-entry.ts`). Bundling the HTTP and OAuth stack into an extension
  that only ever runs stdio had grown the inlined JS to 2.17 MB; it is now
  **796 KB** (159 KB zipped as `.mcpb`), smaller than the 0.1.0 bundle despite
  the added widgets.
- Access tokens that are expired or revoked now answer `401` with a
  `WWW-Authenticate` header instead of `400`, which is the signal clients use to
  refresh or reconnect.
- The version is asserted identical across `package.json`, `manifest.json` and
  `SERVER_VERSION` by a test. `manifest.json` is the only signal Claude Desktop
  uses to decide an install is an update, so shipping new code under an
  unchanged version can silently leave the old extension in place.

### Deployment

Hosted endpoint live at **`https://tools.sirv.com/sirv-mcp/mcp`**, running as
`sirv-mcp.service` behind nginx. Add it as a custom MCP connector; the client
discovers the OAuth endpoints and shows the connect screen.

## [0.1.0]

Initial release: 26 tools over the Sirv REST API, stdio and HTTP transports, the
dynamic-imaging URL builder, and the Claude Desktop `.mcpb` extension.
