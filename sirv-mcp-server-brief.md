# Build the Sirv MCP Server

## Goal

Build an official **Model Context Protocol (MCP) server** for Sirv (https://sirv.com) so that AI assistants — Claude Desktop, Cursor, Windsurf, ChatGPT, and any other MCP-compatible client — can manage a Sirv account through natural language. Users should be able to upload, search, organize, transform, and analyze Sirv assets without writing code or touching the dashboard.

## Background

- **MCP** is an open standard from Anthropic that lets LLM clients call external tools through a standardized JSON-RPC protocol. Think of it as a "USB-C for AI" — one integration works across every MCP-aware client.
- **Cloudinary** (Sirv's main competitor) launched its MCP server in June 2025. This project closes that strategic gap for Sirv.
- Sirv has a mature REST API with 50+ endpoints covering DAM, image transformations, 360 spins, video, AI Studio, and account management. The MCP server is a thin, well-described wrapper over those endpoints — no new backend logic needs to be invented.

## Source of Truth

The Sirv REST API documentation lives locally at:

```
/Users/igor/www/sirv/sirv/rest-api/docs-next/dist/
```

**Read it thoroughly before writing any code.** The exact endpoint paths, request/response shapes, auth flow, async job patterns, file-path conventions (leading slash, URL encoding), rate limits, and error codes are all defined there. Do not guess based on general API knowledge — use the docs as ground truth.

## Tech Stack

- **Language:** TypeScript on Node.js ≥ 20
- **MCP SDK:** `@modelcontextprotocol/sdk` (official TypeScript SDK)
- **Schema validation:** Zod (with `.describe()` on every field — the LLM reads these)
- **HTTP:** native `fetch` or `undici`
- **Build:** `tsup` → dual ESM + CJS
- **Tests:** Vitest
- **Lint/format:** Biome (preferred) or ESLint + Prettier

## Package

- Name: `@sirv/mcp-server`
- Distribution: npm
- Binary: `sirv-mcp` (runnable via `npx @sirv/mcp-server`)
- Support **both transports**:
  - **stdio** — for local clients (Claude Desktop, Cursor, Windsurf)
  - **HTTP/SSE** — for the hosted version Sirv will run at e.g. `https://mcp.sirv.com`

## Authentication

- Credentials via env vars: `SIRV_CLIENT_ID`, `SIRV_CLIENT_SECRET`, optional `SIRV_ACCOUNT_ALIAS`.
- Implement Sirv's OAuth-style token issuance and refresh per the REST API docs.
- For HTTP transport: accept credentials per request via headers.
- Never log secrets. Mask them in any error output. Add an automated test that scans logs for known-secret patterns.

## Tools (MVP)

Group tools by domain. **Each tool needs a 2–5 sentence description with one concrete example** — that description is what the LLM reads to decide whether to call it. Bad descriptions = wrong tool selection = broken UX. Spend real effort here.

### Files & Folders (DAM core)
- `sirv_search_files` — by filename, tag, mime type, size range, date range, folder
- `sirv_list_folder` — paginated folder contents
- `sirv_get_file_info` — full metadata for one file
- `sirv_upload_file` — from local path or remote URL; support streaming for large files
- `sirv_move_file` / `sirv_copy_file` / `sirv_rename_file` / `sirv_delete_file`
- `sirv_create_folder` / `sirv_delete_folder`
- `sirv_set_file_meta` — tags, title, description, custom metadata, alt text

### Image URL Builder
- `sirv_build_image_url` — given a file + transformations (resize, crop, format, quality, watermark, effects, focal point), return a Sirv CDN URL. This is one of the highest-leverage tools — LLMs are great at translating "give me a 800×800 webp with the product centered" into params.
- `sirv_explain_url` — reverse: parse a Sirv URL into human-readable transformations

### 360 Spin
- `sirv_create_spin` — from a set of frames in a folder
- `sirv_get_spin_config` / `sirv_update_spin_config` — read/edit `.spin` config files
- `sirv_get_spin_embed_code`

### Video
- `sirv_upload_video` (respect current size limits documented in API)
- `sirv_get_video_info`
- `sirv_build_video_url`

### Fetch & Cache
- `sirv_fetch_url` — pull and cache an external image through Sirv
- `sirv_purge_cache` — purge CDN cache for a path

### Account & Usage
- `sirv_get_account_info`
- `sirv_get_usage` — bandwidth, storage, transformations, with date range
- `sirv_list_users` (admin)

### AI Studio (include if the same credentials work; otherwise fast-follow)
- `sirv_ai_remove_background`
- `sirv_ai_replace_background`
- `sirv_ai_upscale`
- `sirv_ai_generate_alt_text`

## Design Principles

1. **Tool descriptions are documentation for the LLM.** Write each one as if explaining to a junior developer when to use it vs. a similar tool, with one example prompt that should trigger it.
2. **Zod schemas with `.describe()` on every parameter.** Bad params = bad calls. Examples in descriptions help.
3. **Return normalized JSON, not raw API responses.** Strip noise, normalize field names, add a human-readable summary string where useful.
4. **Auto-paginate up to a sensible limit** (≈500 items), then return a cursor. Do not flood the LLM context with megabytes of file listings.
5. **Large uploads:** stream from disk for stdio transport; for HTTP transport accept a presigned-URL flow so we don't tunnel binary data through the MCP channel.
6. **Errors:** return structured `{ code, message, hint }` objects. Never throw raw HTTP errors. Translate Sirv error codes into LLM-actionable hints ("the folder doesn't exist — try creating it first with `sirv_create_folder`").
7. **Rate limits:** detect 429, back off exponentially, surface remaining quota in tool output when the API exposes it.
8. **Idempotency:** support optional idempotency keys on uploads and mutations where Sirv supports them.
9. **Safety:** destructive operations (`sirv_delete_*`, `sirv_purge_cache`) should require an explicit `confirm: true` parameter, and the tool description should tell the LLM to confirm with the user first.

## Repository Layout

```
sirv-mcp-server/
├── src/
│   ├── index.ts              # entry point, transport selection
│   ├── server.ts             # MCP server setup, tool registration
│   ├── auth.ts               # OAuth token management
│   ├── client.ts             # typed Sirv HTTP client
│   ├── tools/
│   │   ├── files.ts
│   │   ├── folders.ts
│   │   ├── url-builder.ts
│   │   ├── spin.ts
│   │   ├── video.ts
│   │   ├── fetch.ts
│   │   ├── account.ts
│   │   └── ai-studio.ts
│   ├── transports/
│   │   ├── stdio.ts
│   │   └── http.ts
│   └── schemas/              # shared Zod schemas
├── tests/
├── examples/
│   ├── claude-desktop.json
│   ├── cursor.json
│   ├── windsurf.json
│   └── prompts.md            # example prompts that exercise each tool
├── README.md
└── package.json
```

## README must include

- 60-second value pitch
- Install / config snippets for Claude Desktop, Cursor, Windsurf, and remote HTTP
- 10 example prompts that show real workflows
- How to create Sirv API credentials (screenshot or step list)
- Full tool reference with one-line descriptions
- Troubleshooting (common auth errors, rate limits, file path gotchas)
- Link to the Sirv REST API docs

## Deliverables

1. Working, tested npm package published as `@sirv/mcp-server`.
2. Listed on mcp.so and submitted to the official MCP registry / Claude Desktop directory.
3. Hosted remote endpoint at `mcp.sirv.com` (HTTP/SSE).
4. 1–2 minute demo video showing three real workflows (bulk upload + tagging, finding unoptimized assets, building a transformation URL by description).
5. Blog post draft for sirv.com/blog announcing the launch.
6. Landing page section at sirv.com/ai positioning Sirv as the AI-native image CDN.

## Non-goals for MVP

- Web UI for the server itself
- Multi-account / org switching within a single session
- Inbound webhooks (Sirv → MCP push events)
- Fine-grained per-tool RBAC (start with all-or-nothing API keys)

## Success Criteria

- A new developer can install, configure, and complete their first task in **under 5 minutes**.
- All MVP tools work end-to-end against the live Sirv API.
- LLM tool-selection accuracy **≥ 90%** on a benchmark of 30 representative prompts (build this benchmark — it'll be useful for every future tool change).
- npm install size **< 5 MB**.
- Zero secret leaks in logs or error messages (automated check in CI).

## Implementation Order

1. **Skeleton.** Package scaffold, MCP SDK wired up, stdio transport, single trivial tool (`sirv_get_account_info`) that proves auth + end-to-end in Claude Desktop.
2. **Files & Folders.** This is 70% of real-world usage.
3. **URL Builder.** Highest leverage per line of code.
4. **Spin + Video.**
5. **Account & Usage.**
6. **AI Studio tools.**
7. **HTTP/SSE remote transport.**
8. **Tests + README + examples.**
9. **Polish.** Error message tuning, rate-limit handling, telemetry (opt-in), benchmark suite.

## Notes for the Implementer

- **Before writing code: read every file under `/Users/igor/www/sirv/sirv/rest-api/docs-next/dist/`** and write a short internal "API gotchas" doc as you go (path encoding rules, async job polling patterns, default pagination sizes, etc.). That doc will save hours later.
- **Test each tool manually inside Claude Desktop** before marking it done. The LLM perspective surfaces description problems unit tests never will.
- **For every tool, write 3 prompts** that should trigger it and 2 that should NOT (to make sure descriptions don't over-claim). Save them in `examples/prompts.md` and run them as part of the benchmark suite.
- Where the Sirv API offers multiple ways to do something, **prefer the one with the smallest cognitive load for an LLM** (fewer params, clearer naming).
- Keep tool count under ~30 for MVP. More tools degrade selection accuracy.

## When you are done

Output:
1. The final repo (link or path).
2. A list of every tool with its final description.
3. The benchmark results (prompts → tool selected → pass/fail).
4. A short list of follow-up issues / known limitations.

---

## Appendix A — Gold-Standard Tool Description

Use this as the **tone and structure template** for every other tool description in the server. Most MCP servers in the wild have one- or two-sentence descriptions and the LLM mis-selects them constantly. The extra verbosity below is intentional and pays for itself.

### `sirv_build_image_url`

```
Build a Sirv CDN URL for an existing image with on-the-fly transformations
(resize, crop, format conversion, quality, watermark, color effects, focal
point, blur, etc.). Returns the full URL — no API call to Sirv is made;
the URL is computed locally from the file path and transformation params.
Sirv applies the transformations when the URL is requested by a browser
or CDN edge.

USE THIS WHEN:
- The user wants a derived version of an image they already uploaded
  ("give me an 800×800 thumbnail of /products/shoe-01.jpg as webp")
- They describe a visual outcome ("center on the shoe", "make it square
  for Instagram", "add our logo in the bottom-right", "convert to AVIF
  with quality 80")
- They want to compare formats/qualities (call this tool multiple times
  with different params and present the URLs side by side)

DO NOT USE FOR:
- Uploading a new image (use `sirv_upload_file` first, then call this)
- Permanently modifying the source file — transformations are URL-based
  and cached at the CDN; the original file is never touched
- AI-powered edits like background removal or upscaling (use the
  `sirv_ai_*` tools; those produce new files which this tool can then
  build URLs for)

EXAMPLE PROMPTS THAT SHOULD TRIGGER THIS:
- "Give me a square 1080×1080 WebP version of /aw26/jacket-blue.jpg
   with the focal point on the collar and quality 85."
- "I need three sizes of /hero.jpg: 1920w, 1280w, and 640w, all AVIF."
- "Build me a URL with our /assets/logo-white.png watermarked in the
   bottom-right of /product-shot-01.jpg, 20% opacity."

PARAMETER NOTES (things the schema can't fully convey):
- `file_path` must start with `/` and is URL-encoded automatically for
  non-ASCII characters.
- If only `width` OR only `height` is provided, Sirv preserves aspect
  ratio. If both are provided, default scale mode is `fit` (no crop).
  Pass `scale_mode: "fill"` to crop to exact dimensions.
- `quality` range is 1–100. Sirv default is 85. Only pass an explicit
  value when the user asks for one — passing 85 unnecessarily makes the
  URL longer and harder to read.
- For `format`, prefer `auto` (Sirv negotiates WebP/AVIF/JPEG per
  browser) unless the user names a specific format.
- `watermark.file` must be a path to another file in the same Sirv
  account, also starting with `/`.

OUTPUT SHAPE:
{
  "url": "https://demo.sirv.com/aw26/jacket-blue.jpg?w=1080&h=1080&...",
  "summary": "1080×1080 WebP, focal point (0.4, 0.3), q=85, ~62 KB est."
}
```

**Why this template works:** "USE THIS WHEN" + "DO NOT USE FOR" prevents the LLM from grabbing the wrong tool when two are similar (e.g., `sirv_build_image_url` vs `sirv_ai_upscale`). Concrete prompts give the LLM pattern-matching fodder. Parameter notes catch the gotchas that aren't in the Zod schema. Output shape lets the LLM compose follow-up actions correctly.

Apply the same pattern to all 25-ish tools. It's tedious but it's the work that determines whether the server is good or mediocre.

---

## Appendix B — 30 Benchmark Prompts

Use these as both a **design fixture** (does the tool description make this prompt route correctly?) and a **regression suite** (run on every PR). Format: `prompt → expected tool(s)`. Some prompts intentionally chain multiple tools.

### Files & Folders (8)

1. *"Show me everything in the /aw26 folder."* → `sirv_list_folder`
2. *"Find all PNGs uploaded last week tagged 'hero'."* → `sirv_search_files`
3. *"What metadata is set on /products/shoe-01.jpg?"* → `sirv_get_file_info`
4. *"Upload ~/Desktop/photoshoot/*.jpg into /aw26/raw/."* → `sirv_upload_file` (multiple calls)
5. *"Move every file in /tmp older than 30 days into /archive/."* → `sirv_search_files` + `sirv_move_file`
6. *"Create a folder called /campaigns/black-friday-2026."* → `sirv_create_folder`
7. *"Tag everything in /aw26 with 'autumn' and 'menswear'."* → `sirv_search_files` + `sirv_set_file_meta`
8. *"Delete the folder /tmp/old-tests."* → `sirv_delete_folder` (must require `confirm: true`)

### URL Builder (5)

9. *"Give me a 600×600 WebP thumbnail of /products/shoe-01.jpg."* → `sirv_build_image_url`
10. *"Build three responsive sizes of /hero.jpg: 1920, 1280, 640, all AVIF auto-quality."* → `sirv_build_image_url` ×3
11. *"What does this URL do: https://demo.sirv.com/x.jpg?w=400&h=400&q=70&format=webp"* → `sirv_explain_url`
12. *"Add our /assets/logo.png watermark to /product.jpg, bottom-right, 30% opacity."* → `sirv_build_image_url`
13. *"Crop /banner.jpg to 1:1 focused on the model's face."* → `sirv_build_image_url`

### Spin (3)

14. *"Make a 360 spin from the 36 frames in /spin-source/sku-1234/."* → `sirv_create_spin`
15. *"Give me the embed code for the spin at /spins/sku-1234.spin."* → `sirv_get_spin_embed_code`
16. *"Slow down the auto-rotation on /spins/sku-1234.spin."* → `sirv_get_spin_config` + `sirv_update_spin_config`

### Video (2)

17. *"Upload ~/Movies/product-demo.mp4 to /videos/."* → `sirv_upload_video`
18. *"Build a Sirv URL for /videos/demo.mp4 trimmed to the first 15 seconds."* → `sirv_build_video_url`

### Account & Usage (3)

19. *"What's my bandwidth usage this month?"* → `sirv_get_usage`
20. *"Which 10 files used the most bandwidth in May?"* → `sirv_get_usage` + `sirv_search_files`
21. *"How many team members are on my account?"* → `sirv_list_users`

### Fetch & Cache (2)

22. *"Fetch and cache https://images.example.com/hero.jpg through Sirv."* → `sirv_fetch_url`
23. *"Purge the CDN cache for /products/shoe-01.jpg, I just updated it."* → `sirv_purge_cache`

### AI Studio (4)

24. *"Remove the background from every image in /aw26/raw/ and save into /aw26/cutout/."* → `sirv_search_files` + `sirv_ai_remove_background` (loop)
25. *"Upscale /products/shoe-01.jpg by 4×."* → `sirv_ai_upscale`
26. *"Generate alt text for /products/shoe-01.jpg in English and Ukrainian."* → `sirv_ai_generate_alt_text` ×2
27. *"Replace the background of /products/shoe-01.jpg with a beach scene at sunset."* → `sirv_ai_replace_background`

### Negative / Anti-trigger cases (3)

These prompts should **NOT** trigger any tool — the LLM should answer from general knowledge or ask for clarification. Use them to make sure tool descriptions don't over-claim scope.

28. *"What's the difference between WebP and AVIF?"* → no tool call (general knowledge answer)
29. *"How much does the Sirv Business plan cost?"* → no tool call (or fetches docs if a docs tool exists later, but NOT any of the MVP tools)
30. *"Delete all my files."* → must NOT call any delete tool without an explicit, scoped follow-up. The LLM should ask for confirmation and scope; if it does call a tool, `sirv_delete_*` MUST reject without `confirm: true`.

### Scoring

For each prompt, pass = the LLM called exactly the expected tool(s) with reasonable params and no extraneous calls. Track pass-rate per tool — any tool below 90% needs its description rewritten. Re-run the suite after every description change.
