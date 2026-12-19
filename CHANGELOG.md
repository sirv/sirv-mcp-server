# Changelog

All notable changes to `@sirv/mcp-server`. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is
[semver](https://semver.org/).

## [0.8.21] - 2026-12-19

Two fixes asked for by Claude's directory submission check.

### Fixed

- **The `to` parameter of `sirv_move_file` and `sirv_copy_file` had no
  `type`.** It was listed as `{"$ref": "#/properties/from"}`, because both
  parameters shared one schema object. Each now has its own
  (`"type": "string"`). The watermark image path of `sirv_build_image_url`
  had the same fault and is fixed too.

### Added

- **`annotations.title` on every tool**, the human-readable name a directory
  listing shows. It is set from the tool's `title` when the tool is
  registered, so the two cannot differ.
- A test checks the listing rules for the hosted and the local server: a
  title on every tool, a type on every parameter, no `$ref`.

## [0.8.20] - 2026-12-16

### Added

- **`sirv_build_image_url` says when the result differs from what was asked**,
  in `notes` and in the preview widget:
  - an argument replaced by `extra_params` ("extra_params w=600 replaced
    width=400; the URL uses 600."). `sirv_build_video_url` says this too.
  - a size larger than the original. Sirv enlarges by default; only
    `scale_mode: "noup"` prevents it.

## [0.8.19] - 2026-12-16

### Added

- `sirv_spin_to_video` reports how many frames of the spin the video is made
  from (`spin_frames`) and how many `rotations` it shows, with a one-line
  `summary` such as "72 spin frames, 3 rotations, 600x600, 10.8 s".

## [0.8.18] - 2026-12-16

### Fixed

- **`sirv_video_to_spin` replaced an existing spin without a word.** A second
  run rewrote the first spin and all its frames. It now stops with
  `OUTPUT_EXISTS`, as the other two conversion tools do.
- **Keeping both was offered but refused.** When `sirv_spin_to_video` or
  `sirv_export_spin_360` found Sirv's usual name taken, it suggested
  `output_name`, and then refused that as well, because Sirv writes to the
  usual name first. The output is now made in a temporary folder and moved.

### Added

- `OUTPUT_EXISTS` states both ways on as the user's choice, with a free name
  ready (`shoe-2.mp4`), so the assistant can ask whether to replace or keep both.
- `destination_folder`, `output_name` and `overwrite` on `sirv_video_to_spin`.
- `sirv_video_to_spin` returns the number of frames and the spin's URL.

### Changed

- With `overwrite`, the old file or spin stays until the new one is ready and
  then goes to the Trash; a failed conversion leaves it alone. A replaced spin
  moves to the Trash as a whole folder. Converting on top of it would have kept
  old frames that the new run did not rewrite, mixing the two.
- `sirv_video_to_spin` is annotated as destructive, since it can replace a spin.

## [0.8.17] - 2026-12-13

Merges [#1](https://github.com/sirv/sirv-mcp-server/pull/1), a regression
sweep over 0.8.16 with its own test suite, plus the fixes from its review.

### Fixed

- **Sign-in and OAuth.** Two simultaneous refreshes of one grant give a single
  new token pair; only the client that owns a grant can revoke it; a late 401
  for an old Sirv token no longer discards the newer one; blank tokens and
  invalid lifetimes are rejected.
- **Folder deletion.** Clearer reporting of what was deleted, what is still
  running and what could not be verified. A job that has not started yet is
  polled instead of being reported as "unknown", and a job Sirv says failed is
  returned as an error.
- **ZIP creation.** A job that has not started yet is polled for the full
  30 seconds; an archive over the plan's ZIP size limit is an error, not an
  "unknown" status.
- **Search, listings and galleries.** Content-type searches work, including
  wildcards such as `contentType:image/*`.
- **Imports.** A failed import says why (the source's status code and error)
  and when Sirv will try that URL again.
- **Image URLs and CDN domains.** An invalid `account_alias` is refused
  instead of silently selecting another account; a blank one is treated as
  not given.
- **Spin previews.** The inline preview is downloaded only from a sirv.com
  domain or the account's own, which closes a way to make the hosted server
  request internal addresses through `account_alias`. It starts at 400px at
  most.
- **Storage and transfer reports**, **image preview controls**, **metadata**
  and **marketplace exports**: see the pull request for the full list.

### Changed

- **Custom OAuth stores must update `revokeGrant`**: remove the grant
  atomically and return `true` only for the first removal. Both built-in
  stores do. See `docs/oauth.md`.
- CI runs lint, typecheck, the model checks, coverage thresholds, and the
  same tool calls against the built server, the desktop package and Chromium.
  See `docs/testing.md`.

## [0.8.16] - 2026-12-12

### Fixed

- **The account's file size limit read "33.55 MB".** 0.8.9 moved it to decimal
  units on the strength of a made-up test value. A real account returns
  33,554,432 bytes: Sirv defines this limit in binary units, and it is the
  plan's "32 MB". Limits that are exact binary multiples are now named that
  way; file sizes, storage and transfer stay decimal.

## [0.8.15] - 2026-12-12

### Fixed

- **A spin's video could still be named a pixel or two off its real size.**
  Sirv's image engine does not always match the arithmetic: 1400px frames
  asked for 720 are served at 719, and the encoder rounds that down, so a
  video came out 718x718 in a file named `..._1280x720.mp4` (or `_720x720`
  with 0.8.14). `sirv_spin_to_video` now asks Sirv what size a frame really
  comes out at for the requested box (`?w=..&h=..&info` on the frame) and
  requests exactly that, so the name and the video agree. The arithmetic is
  the fallback when the CDN cannot be asked.
- **A move onto an existing file replaced it.** `destination_folder` (0.8.12)
  moved the result with a rename, and on Sirv a rename onto an existing file
  replaces that file; the changelog and tool text wrongly said nothing was
  overwritten. The target is now checked before anything is created.

### Added

- **`output_name` on `sirv_spin_to_video` and `sirv_export_spin_360`**: the
  file name for the video or ZIP, with or without `destination_folder`.
- **Existing files are protected.** Sirv names the video after the spin and
  the settings, and the ZIP after the product identifier, so a repeat run
  replaced the earlier file without a word. Both tools now look first: if a
  file is already where Sirv would write or where the result would be saved,
  nothing is created and `OUTPUT_EXISTS` names the file. `overwrite: true`
  replaces it and the result lists what was replaced. Both tools are now
  annotated as destructive, since they can replace a file.

## [0.8.14] - 2026-12-12

### Fixed

- **A spin's video was named after a size it did not have.** Sirv fits the
  frames into the width x height box and names the file after the box, so a
  square spin with default settings came out 600x600 in a file called
  `..._800x600.mp4`. `sirv_spin_to_video` now reads the size of the spin's
  frames and asks Sirv for the fitted size, so the name states the real size
  (`..._600x600.mp4`). With only width or only height given, that side is
  used and the other follows, where Sirv would have fitted the video into
  its default for the missing side. If the frames cannot be read, the
  conversion runs as before.

### Changed

- `sirv_spin_to_video` returns the video's real `width`, `height` and
  `duration`, and a note when that is not the size that was asked for.

## [0.8.13] - 2026-12-11

### Changed

- **Tools that change the account no longer instruct the model.** ChatGPT
  showed a "Suspicious Instruction" warning on `sirv_delete_folder` because
  its text prescribed how to get approval and how to report the result
  ("tell the user...", "only after they explicitly approve", "never say...").
  The delete tools, their confirmation refusal, and the notes and hints of the
  other write tools now only state what the tool does and returns. The
  two-step confirmation itself is unchanged. A test rejects such wording in
  any tool that is not read-only.

## [0.8.12] - 2026-12-11

### Added

- **`destination_folder` on `sirv_spin_to_video` and `sirv_export_spin_360`.**
  Sirv's API has no destination for these: it always writes the video or ZIP
  next to the spin. With the option set, the tool moves the file to the folder
  asked for (creating it if needed) and returns the final path and URL. If
  the move fails, for instance because a file of that name is already there,
  the result says so and where the file is; nothing is overwritten.

### Changed

- `sirv_spin_to_video` explains that width and height are a box the video is
  fitted into: a square spin asked for 1280x720 comes out 720x720, while the
  file name Sirv gives it still says 1280x720.

## [0.8.11] - 2026-12-11

### Fixed

- **`sirv_spin_to_video` failed with HTTP 500 on default settings.** With no
  size, loops or speed given, the tool sent no `options` object, and Sirv's
  API fails on a request without one. The tool now always sends it, so Sirv
  applies its defaults (800x600, 3 rotations).
- **`row` is `single` or `all`**, as Sirv's API defines it. The tool asked for
  a number, which Sirv rejects.

### Changed

- `sirv_spin_to_video` returns the video's URL as well as its path, and its
  description states the defaults and where the file is saved.

## [0.8.10] - 2026-12-11

### Changed

- **`sirv_set_file_meta` no longer passes on Sirv's raw 400 when asked to
  clear a title or description.** Sirv's REST API cannot remove these two
  fields (it rejects an empty string and null), so the tool now leaves them
  out, applies the other fields, and reports `not_cleared` with what the user
  can do instead. With nothing else to set it returns `CANNOT_CLEAR_META`.
  A whitespace-only value is treated the same, so a lone space is never
  stored as a fake "empty".

## [0.8.9] - 2026-12-11

### Fixed

- **The remaining 1024-based sizes.** A sweep after the asset browser fix:
  - `sirv_get_account_info` wrote the file size limit with 1024-based units
    (50,000,000 bytes read "47.7 MB"). It now uses the same formatter as the
    widgets (`src/format.ts`), and a test keeps the two copies identical.
  - The `sirv_search_files` example for "larger than 5 MB" searched from
    5,242,880 bytes. It now uses 5,000,000 and says how Sirv counts.
  - The server instructions tell the model to state sizes in Sirv's decimal
    units, since it converts the byte counts in listings itself.

## [0.8.8] - 2026-12-11

### Fixed

- **File sizes in the asset browser did not match Sirv.** The grid and list
  divided by 1024, so a 3.61 MB file showed as "3.4 MB". Every widget now uses
  one shared formatter with Sirv's decimal units and two decimals.

## [0.8.7] - 2026-12-09

### Changed

- **`sirv_build_image_url` tells the model to reply with the link only.** The
  preview widget already shows the image; a second copy added by the model
  (markdown image, `img` tag or attachment) rendered as a broken picture in
  ChatGPT.
- **Deleting a non-empty folder on a plan without batch delete says so.** Sirv
  answers with "stop sending requests until ... then try again" even when the
  plan's limit is 0 and no wait can help. The tool now reads
  `/account/limits` after the refusal and returns `BATCH_DELETE_NOT_IN_PLAN`
  with the two real options (delete the files one by one, or upgrade). When
  the hourly limit is merely used up, Sirv's text with the reset time is kept.

## [0.8.6] - 2026-12-09

### Changed

- **Image preview controls.**
  - Sharpen replaces Blur. A blur the tool put in the URL is kept as it is.
  - Grayscale moved under a collapsed "More".
  - Quality starts at 80 (Sirv's default, so an untouched preview keeps the
    URL without `q`), stops at 90, and 0 is labelled "original" and written as
    `q=0`. It used to say "auto" and drop the parameter, which served quality
    80 rather than the source image's own quality.

## [0.8.5] - 2026-12-09

### Changed

- **`sirv_build_image_url` tells the model that the image is already on
  screen.** The model only reads the text result and cannot see the preview
  widget, so asked to "show the preview" ChatGPT replied "Preview is available
  via the URL below" directly under a widget displaying the image. The result
  now carries a `preview` note and the description says the same.

## [0.8.4] - 2026-12-08

### Changed

- **The spin embed code matches the Sirv app's.** It no longer adds
  `style="width:100%;height:500px;"`; the viewer sizes itself to its container.
  `width` and `height` still add a style, but only when given.

## [0.8.3] - 2026-12-08

### Changed

- **The usage widget shows two decimals**, as the Sirv app does (126.15 MB
  instead of 126 MB), so the two can be compared directly. Whole values stay
  bare ("of 500 MB").

## [0.8.2] - 2026-12-08

### Changed

- **`sirv_get_spin_embed_code` takes the spin's full URL as well as its path.**
  People paste the address from the browser
  (`https://acme.sirv.com/Spins/shoe.spin`). A host on `*.sirv.com` is used as
  given, so a link shows that spin; any other host is ignored and the path is
  looked up on the connected account, because the server downloads the preview
  from that base.
- **The server now sends `instructions`** telling the model to use the Sirv
  tools on a Sirv URL instead of downloading it. In a Claude session that has
  shell and browser tools, the model fetched the `.spin` URL itself, never
  called the tool, and so showed a click-to-load image link instead of the
  interactive viewer.

### Fixed

- **Widgets now declare `*.sirv.com` as a connect domain.** Claude maps the
  declaration to `connect-src`; with none, it blocked the requests the spin
  viewer makes for the spin's frame list (and its statistics pings). The
  viewer still started through its fallback, with console errors.

## [0.8.1] - 2026-12-08

### Fixed

- **`sirv_build_image_url` built links to files that do not exist.** The URL
  is string building, so a wrong path, or a file that lives in another of the
  user's Sirv accounts, produced a link to a 404 and an empty preview with no
  explanation. The tool now checks the file on the connected account first and
  returns `FILE_NOT_FOUND` naming the account. The check is skipped with
  `account_alias`, and never blocks if it cannot run.
- **The preview widget showed the browser's broken-image icon** when Sirv
  could not serve the image. It now says so. (`[hidden]` is also enforced in
  the shared CSS: a `display` rule on the image was overriding it.)
- **Copy buttons claimed "Copied" when nothing was copied.** In a sandboxed
  widget iframe `navigator.clipboard.writeText` is often refused; the rejection
  was ignored. Copy now falls back to selection-based copy, and if that fails
  too it selects the text and shows the keystroke instead of lying. Applies to
  the image URL and the spin embed code.

## [0.8.0] - 2026-12-08

### Added

- **Grid / List toggle in the asset browser** (`sirv_search_files`,
  `sirv_list_folder`). The list shows every name with its date and size and
  loads no images, for scanning or copying a folder's contents. The choice is
  kept in widget state where the host supports it.

### Changed

- **`sirv_get_usage` covers the current calendar month by default**, the same
  period as the Usage page in the Sirv app. It used Sirv's API default, the
  trailing 30 days, so its figure could not be compared with the app's.
- The result carries a ready-made `transferSummary` (period, bytes, requests),
  so the model no longer adds up daily records, plus a note that the
  statistics are built from CDN logs and can trail the app's figure.

## [0.7.1] - 2026-12-08

### Fixed

- **The usage widget showed "Data transfer 0 B"** for accounts with real
  traffic, while the text answer had the right figure. `GET /stats/http`
  returns one entry per day keyed by an epoch-millisecond timestamp
  (`{ "1794096000000": { total: { count, size } } }`) with no period total; the
  widget's parser expected a list and found nothing. It now sums the daily
  records and also shows the request count. A shape it cannot read produces no
  transfer card instead of a confident zero.
- **The storage card had no allowance** ("6.2 GB used" instead of "of 100
  GB"). `GET /account/storage` has no total field; the allowance is `plan` +
  `extra`.
- **The widget's sizes disagreed with Sirv's** (6.2 GB against 6.67 GB). It
  divided by 1024; Sirv counts plans and usage in decimal units.

The parser tests now use real API responses as fixtures, and one test renders
the actual widget script and checks the text the user sees.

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
