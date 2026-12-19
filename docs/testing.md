# Sirv MCP regression tests

Use Node 22 or 24, npm, Bash, zip and unzip. Run these commands from the
repository root. No API key, account, OAuth client or public endpoint is needed.

```sh
npm ci
npm run typecheck
npm run lint
npm run test:coverage
npx playwright-core install --only-shell chromium
npm run test:browser
```

Use `npm test` for the same server tests without coverage. The coverage gate
includes every TypeScript source file under `src/`, including startup code.
It requires 94% lines, 93% statements, 95% functions and 84% branches.
Open `coverage/index.html` to inspect missed lines. The report measures the
server process. It does not measure the JavaScript inside widget HTML strings
or child processes. Run Chromium and both package checks separately.

The slow ZIP and folder tests exercise the real polling intervals against a
local server. They take about 30 seconds together. For a quick rerun, pass a
single file, for example `npm test -- tests/deletion.test.ts`.

## Find bugs with Oracles and Spock

The link oracles compare the summary, widget and parsed URL after overrides.
They also call `sirv_explain_url` directly. This covers bare flags, repeated
parameters, custom domains, missing results, non-web addresses and broken
percent escapes. A protocol error becomes an observation the law can reject.
The named-option check compares the meanings in the response with the
summary without importing the server's dictionary.

The [grant oracle](../tests/grants.oracle.test.ts) calls the OAuth provider
with one client, a second client and an independent grant. It checks which
tokens still work after rotation, revocation, scope changes and two simultaneous
refreshes. It also checks the replacement pair, resource and lifetime. Run
`npm test -- tests/grants.oracle.test.ts` to replay the histories.

The Chromium oracle checks the initial URL, control values and the URL
after a format change. The quality slider normally stops at 90. If a caller
requests a higher value, the slider must show it. The generated cases use
fixed and random seeds. Use the printed replay variables with the same test
command and config to reproduce a failure.

```sh
ORACLE_RUNS_MULTIPLIER=10 npm test -- tests/image.oracle.test.ts
ORACLE_RUNS_MULTIPLIER=10 npm run test:browser -- tests/image.oracle.browser.ts
npx oracle-gaps --package . --config vitest.oracle.config.ts --source src/tools/url-builder.ts --diff-base HEAD --contexts 3 --ordinary
```

For a committed branch, replace `HEAD` with the commit before the changes.
The mutation report distinguishes an Oracle assertion from an ordinary test
failure and from a crash. Check `testOutcome` in the JSON results for cases
that only the ordinary tests detect.

Spock checks three scenarios. Each includes the former behavior as an
expected counterexample. Check the final model count, since Spock prints
these violations even on a passing run.

- The [grant model](../spec/grant-rotation.spock) checks two successful reads
  of the same OAuth refresh token before either request removes it. The
  grant oracle and [disk test](../tests/grant-store.test.ts) exercise that
  race with the provider. Only one request can obtain a new pair.
- The refresh model checks two Sirv API requests sharing an expired bearer.
- The folder model checks when a direct delete is permitted and what proves
  the folder is gone.

Set `SPOCK_BIN` to replay HTTP refresh and folder deletion traces. The OAuth
grant model is checked separately by `spock check`.

```sh
npm exec --yes --package=spock-cli@0.16.0 -- spock check --workers 2
SPOCK_BIN=spock npm exec --yes --package=spock-cli@0.16.0 -- npm test -- tests/refresh.test.ts tests/deletion.test.ts
```

## Check an actual release

Run the same workflows against each build before asking the team to retest.
Use only trusted packages. These commands execute the supplied Node program.

```sh
npm run build
SIRV_TEST_ENTRY=dist/index.js npm run test:workflows
npm run pack:mcpb
npm run test:mcpb
SIRV_TEST_ENTRY=bundle/index.cjs npm run test:browser

# Check a previously downloaded package without installing it or rebuilding it.
npm run test:mcpb -- /path/to/sirv-mcp.mcpb

# Limit a rerun to media workflows.
npm run test:mcpb -- /path/to/sirv-mcp.mcpb tests/media.test.ts
```

The package check prints the version from the manifest, extracts the entry
point to a temporary directory and launches it over stdio. Check the build
number first. A desktop package, a Git checkout and the deployed HTTP service
can all be different versions. A failure against an older version can also
mean that it lacks a feature added to the current suite.

## Publish every release to npm

`@sirv/mcp-server` is public on npm (first published at 0.8.20). Every version
bump must also be published, otherwise `npx -y @sirv/mcp-server`, the README
install instructions and the Railway template (which pins an exact npm version)
fall behind the Git repo and the hosted instance.

A version lives in five places. Bump them together: `package.json`,
`manifest.json`, `.cursor-plugin/plugin.json`, `SERVER_VERSION` in
`src/server.ts`, and a new `CHANGELOG.md` entry.

```sh
npm run typecheck && npm test && npm run build   # publish ships dist/ as built
npm publish --dry-run                            # expect 12 files: dist/*, README.md, package.json
npm publish --access public
npm view @sirv/mcp-server version                # must print the new version
```

- Publish from a clean `main` that is pushed, so the npm version matches a commit.
- A published version cannot be replaced. If something is wrong, bump and publish again.
- A new version can take a minute or two to show up on the registry. Do not publish twice.
- Authenticate with `npm login` or an `NPM_TOKEN` environment variable. Never put a token in the repo or in `.npmrc` here.
- `scripts/deploy.sh` (hosted instance) and `npm publish` are separate steps. A release is done when both are.

## What the tests exercise

| Scenario | What the tests check |
| --- | --- |
| [Tool errors](../tests/failures.test.ts) | Match the advertised desktop tools to failure cases. Check error codes, missing fields, write failures and readback errors. |
| [Delete verification](../tests/deletion.test.ts) | Check account confirmation, incomplete listings, job IDs, failed checks and a file replacing a folder. |
| [Jobs](../tests/jobs.test.ts) | Check slow jobs, refused writes, export conflicts and the request and ZIP path for each of six retailers. |
| [Usage](../tests/usage.test.ts) | Generate sparse daily records across a leap month. Check totals, the requested dates, ordering and malformed responses. |
| [URL parser](../tests/explain.test.ts) | Check URL and path validation, spin preview links, combined resizes, unknown options and invalid encoding. |
| [File workflows](../tests/workflows.test.ts) | Check the uploaded bytes, metadata, pagination, import result, confirmation, delete verification and asynchronous job IDs. |
| [Media workflows](../tests/media.test.ts) | Check video MIME searches, usage buckets, CDN recovery, signed paths, conversion settings, measured dimensions, export collisions, unconfirmed outputs and preview fallback. |
| [Account workflows](../tests/account.test.ts) | Check profile identity, user data, plan, token refresh, retry limits and partial usage results. |
| [Hosted transport](../tests/http.test.ts) | Check OAuth discovery, registration, consent retries, PKCE, token rotation, revocation, partial credentials, account isolation and the absence of local upload. |
| [Grant store](../tests/grant-store.test.ts) | Check grant ownership, single-use codes, concurrent refresh, disk persistence and redacted recovery diagnostics. |
| [OAuth state](../tests/oauth.test.ts) | Reload temporary state files and verify consumed codes, revoked grants, expired tokens and recovery from incomplete files. |
| [Chromium](../tests/widgets.browser.ts) | Check the HTML served by MCP resources, usage and file sizes, delayed iframe results, gallery navigation and clipboard behavior with and without permission. |

The workflow tests call the tools through the MCP SDK. The default transport
is in memory. A local HTTP fixture stands in for the Sirv API and preview CDN.
Tests inspect the requests and fail on unexpected routes or unused responses.
Add a failing workflow with a sanitized response before fixing a reported bug.
Keep account details, credentials, signed links and customer media out of fixtures.

## What still needs a host check

For a release candidate, record the server version, client, prompt, selected
tool, arguments and observed result. Use a dedicated test account and disposable
media for writes. Remove secrets before sharing the evidence.

- In ChatGPT and Claude, reconnect, then ask for an image, spin, gallery and
  usage. Check the host loads the cards and forwards button actions. Record
  any host warning separately from the returned tool error.
- Search for MP4 videos. Check that the host sends a content type filter and
  that the account returns matching files.
- Convert a square spin and compare the downloaded MP4 dimensions with the
  reported dimensions. Repeat with a different destination and check which
  files remain. The local fixture does not encode video or verify the live
  service's overwrite behavior.
- On a plan without batch deletion, verify the refusal leaves the folder
  intact. Stop if the host suggests deleting individual files automatically.
