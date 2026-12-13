# Sirv REST API - gotchas (internal)

Notes gathered while reading `/Users/igor/www/sirv/sirv/rest-api/docs-next/dist/`
(`llms.txt`, `llms-full.txt`, `openapi.3.json`, the `md/` tree). These are the
things that bite you that the prose docs don't make obvious. Ground truth is the
OpenAPI spec; the `md/*.md` files are thinner and a couple of their curl examples
are misleading (see auth).

## Base URL & versioning

- Single server: `https://api.sirv.com/v2`. Every path below is relative to it.
- There is no other version in the spec. Hardcoding `/v2` is fine.

## Dynamic imaging (CDN URL transforms) - NOT the REST API

- Image/video transformations are query params on the CDN delivery URL
  (`https://<alias>.sirv.com/path?...`), applied at the edge - no REST call, no
  token. Reference: https://sirv.com/help/articles/dynamic-imaging/
- Param names that matter (verified live against demo.sirv.com/look.jpg):
  resize `w`/`h`/`s`/`thumbnail`; `scale.option` = fit|fill|ignore|noup
  (`fill` COVERS the box, it does not crop to exact size); crop `cw`/`ch`/`cx`/
  `cy` + `crop.type` = trim|poi|face; `format` = optimal|webp|png|jpg|original.
  By DEFAULT (no format param) Sirv serves AVIF to modern browsers, then WebP,
  else JPEG - pure Accept-header negotiation. There is no `avif` value
  (`format=avif` is ignored and returns JPEG); forcing `webp`/`jpg` downgrades
  from AVIF. Verified: Chrome-like Accept -> image/avif, no Accept -> image/jpeg.
  `q`; `grayscale=true`; `colortone`; `brightness`/`contrast`/`saturation`/`hue`;
  `blur`/`sharpen`/`rotate`/`flip=yes`/`flop=yes`; watermark uses `watermark`
  (the path) + `watermark.position`/`watermark.scale.width`/`.scale.height`/
  `.opacity`/`.rotate`. There is NO DPR param (use srcset/sirv.js).

## Authentication (the important one)

- Get a token: `POST /token` with a JSON body `{ "clientId", "clientSecret", "expiresIn"? }`.
  - `clientId` + `clientSecret` are required. `expiresIn` is optional, in seconds,
    min 5, max 604800 (7 days). Omit it to get the default.
  - Response: `{ "token": string, "expiresIn": number, "scope"?: string[] }`.
- GOTCHA: the `md/Authentication/postV2Token.md` curl example is wrong - it shows
  `-H "Authorization: Bearer $SIRV_TOKEN"` and no body. That's copy-paste noise.
  The real request sends NO auth header and DOES send the credentials JSON body.
  (The OpenAPI `x-codeSamples` has the correct `-d '{"clientId":...}'` form.)
- Tokens expire after ~20 minutes (1200s) by default. Every API response carries
  an `expiresIn` (seconds remaining) you can use to refresh proactively.
- All OTHER endpoints authenticate with `Authorization: Bearer <token>` +
  `Content-Type: application/json`.
- Scopes exist (e.g. `account:read account:write`). A token only carries the
  scopes the API client was granted, so a 401/403 can mean "wrong scope", not
  "bad token".

## Request shape quirks

- `Content-Type: application/json` is expected on basically everything, even GETs.
- Several POST endpoints take their inputs as QUERY params, not a JSON body:
  - `POST /files/copy` and `POST /files/rename` -> `from` & `to` in the query string.
  - `POST /files/delete`, `POST /files/mkdir`, `POST /files/upload`,
    `POST /files/options`, `POST /files/meta*` -> `filename`/`dirname` in the query,
    body (if any) carries the payload.
  So the client can't assume "POST == JSON body". Pass query params explicitly.
- File uploads: `POST /files/upload?filename=/path/x.jpg` with the raw binary as
  the body. Use binary encoding, NOT base64. Set the real content-type.

## File path conventions

- Paths are absolute within the account and start with `/` (e.g. `/products/x.jpg`).
- URL-encode non-ASCII / spaces when putting a path in a query string.
- `filename` is used for both files and folders depending on the endpoint;
  `dirname` is used by `readdir` and `mkdir`.

## Pagination & search

- `GET /files/readdir?dirname=/x` returns up to 100 entries per page. Follow the
  `continuation` token to page through the rest.
- `POST /files/search` allows at most 100 results per page and `from + size <= 1000`. For
  more, start a scrolling search (`scroll: true`) and call `POST /files/search/scroll`
  with the returned `scrollId`. The scroll snapshot is kept alive only 30s between
  calls and is a point-in-time view (may go stale if files change).
- MCP design implication: auto-paginate to a cap (~500) then hand back a cursor;
  never dump a whole account into the model context.

## Async job pattern (poll-by-id)

These return a job id from the POST, then you GET the same path with `?id=` to
poll for progress/result:
- `POST /files/removeBackground` -> `GET /files/removeBackground?id=`
- `POST /files/zip` -> `GET /files/zip?id=`
- `POST /files/3d/model2GLB` -> `GET /files/3d/model2GLB?id=`
- `POST /files/batch/delete` -> `GET /files/batch/delete?id=`
(So background removal, zipping, GLB conversion and batch delete are all async.
The single-file `POST /files/delete` is synchronous.)

## Stats / usage

- `GET /stats/http`, `/stats/storage`, `/stats/http/agg/traffic` take `from`/`to`
  (default: last month -> now, rounded to day boundaries).
- `GET /stats/spins/views` is limited to a 5-day range and defaults to last 1 day.
- `GET /account/limits` reports allowed vs used API requests in the last 60 min -
  use this to surface remaining quota and to reason about 429s.

## Rate limits

- Per-account API request budget over a rolling 60-minute window (see
  `/account/limits`). Expect HTTP 429 when exceeded; back off exponentially.

## Response normalization notes

- `GET /account` returns: `dateCreated`, `alias`, `isPartner`, `fileSizeLimit`
  (bytes), `customRedirectUrl`, `extraDataTransfer` (bytes), `extraStorage`
  (bytes), `cdnURL`, `cdnTempURL`, plus `fetching`/`minify`/`aliases`/`status`
  objects. `cdnURL` is the one to surface for "what's my delivery domain".
- Some endpoints (e.g. `/account/limits`) are typed as plain `string` in the spec
  with no real schema - treat their bodies defensively (could be JSON-as-string).

## Secrets hygiene (for this server)

- `clientId`/`clientSecret`/`token` must never hit stdout (stdio transport uses
  stdout for JSON-RPC) or appear in error messages. Log only to stderr and mask.
