# Official Sirv MCP Server for the core platform (CDN + DAM + Image API + Spin)

Cloudinary launched its MCP server in June 2025 — Claude, Cursor and ChatGPT users can now manage their account, search assets, build transformations and move folders by voice or chat. That's a clear "AI-ready DAM" positioning. Sirv has MCP tools inside AI Studio, but there is no public, official `sirv-mcp` covering the whole service: the REST API (50+ methods), 360 spin upload, transformation URL builder, account/usage queries, fetch/optimize.

## Why this matters

- (a) It is arguably the only large-scale gap with CEO-level visibility in 2026.
- (b) Combined with the improved API documentation, it's a ready-made "AI-ready" story for PR.
- (c) Every developer who already uses MCP gets Sirv "for free" inside their workflow.

It can be shipped as an npm package `@sirv/mcp-server` + a remote-hosted endpoint + a landing page at sirv.com/ai. Bonus: list it on mcp.so and in the Claude/Cursor MCP registries — that generates organic traffic.

## What MCP is

**MCP (Model Context Protocol)** is an open standard from Anthropic that works like a "USB-C for AI assistants." It defines a universal way for Claude, Cursor, ChatGPT, Windsurf and other LLM clients to connect to external services and call their functions.

An **MCP server** is a small adapter that takes the API of some service (Sirv, GitHub, Notion, Slack…) and exposes its methods as a set of "tools" that the AI can call from a natural-language prompt.

## What it looks like for Sirv

You install `@sirv/mcp-server` once in Claude Desktop / Cursor / ChatGPT (or connect a remote endpoint hosted on sirv.com), provide an API key — and from there you simply write in chat in plain language. Claude figures out which Sirv method to call and executes it.

### Concrete examples of what a user does by voice or chat

> "Upload all photos from the folder `~/photoshoot-aw26` into the Sirv catalog `/products/aw26`, remove backgrounds, tag them `aw26`, and generate alt text in English and Ukrainian."

> "Find all product photos uploaded in the last week that don't have a 360 spin and give me a list of SKUs."

> "Show me the 10 assets that consumed the most bandwidth in the last month and suggest more aggressive crops/formats for them."

> "Build a Sirv URL for this image with a 1:1 crop, q=80, AVIF format and a watermark in the bottom-right corner."

Under the hood, the server simply maps these requests to calls against the Sirv REST API (50+ methods) + AI Studio + Spin upload + URL builder. In other words, **there is barely any new logic to write** — it's mostly a thin wrapper over what Sirv already has, with well-crafted parameter descriptions so the LLM knows when to call which method.

## The marketing angle

Every developer already living inside Cursor/Claude now gets Sirv "right in their editor" with no SDK, no docs and no onboarding to read — and that's a ready-made PR headline:

> "Sirv is now AI-native. Manage your media library from Claude with a single sentence."

Cloudinary has been playing this game since June 2025 — Sirv has the chance to do the same thing, but better and with stronger documentation (your strong suit).

---

Want me to draft, as the next step, which exact tools (methods) should ship in the MVP, how to organize the repo, and the listing copy for mcp.so / the Claude registry?

---

## Release rule: every version update is also published to npm

`@sirv/mcp-server` is public on npm (first published at 0.8.20 on 2026-12-18). Whenever the version changes, publish that version to npm as part of the same release. A version bump that is only committed, or only deployed to tools.sirv.com, is not a finished release.

- Bump the version in all four places together: `package.json`, `manifest.json`, `SERVER_VERSION` in `src/server.ts`, and a new `CHANGELOG.md` entry.
- Then: `npm run typecheck && npm test && npm run build`, `npm publish --dry-run`, `npm publish --access public`, and confirm with `npm view @sirv/mcp-server version`.
- A published version cannot be replaced, so publish only from a clean, pushed `main` after the checks pass. Never write an npm token to a file in this repo; use `npm login` or an `NPM_TOKEN` environment variable.
- Steps and caveats: `docs/testing.md`, section "Publish every release to npm".
- Downstream: the Railway template in `/Users/igor/Projects/Sirv/extensions/railway` pins an exact npm version, so it can only pick up a release after it is on npm.
