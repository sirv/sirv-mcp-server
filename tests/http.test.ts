import { createHash } from "node:crypto";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";
import { afterEach, expect, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { MemoryOAuthStore, createAuthProvider, loadAuthConfig } from "../src/oauth/index.js";
import { createHttpApp } from "../src/transports/http.js";
import { type Api, call, it } from "./sirv-fixture.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const issuer = "https://tools.example/sirv-mcp";

async function host(api: Api, oauth = false) {
  vi.stubEnv("SIRV_API_BASE_URL", `${api.url}/v2`);
  vi.stubEnv("SIRV_MCP_STATE_DIR", "");
  const auth = oauth
    ? loadAuthConfig({
        SIRV_MCP_AUTH_MODE: "oauth",
        SIRV_MCP_PUBLIC_URL: issuer,
        SIRV_MCP_TOKEN_SECRET: "test-only-encryption-key".repeat(2),
      })
    : undefined;
  return listen(createHttpApp(auth));
}

async function listen(app: express.Express) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing address");
  return `http://127.0.0.1:${address.port}`;
}

async function connect(url: string, headers: Record<string, string>) {
  const client = new Client({ name: "hosted-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  return client;
}

it("isolates simultaneous hosted connections and offers only remote upload", async ({
  api,
  mcp,
}) => {
  const base = await host(api);
  const local = (await mcp.listTools()).tools.map((tool) => tool.name);
  expect(local).toContain("sirv_upload_file");
  const get = await fetch(`${base}/mcp`);
  expect(get.status).toBe(405);
  expect(get.headers.get("allow")).toBe("POST");
  for (const alias of ["blue", "red"]) {
    api.reply("POST /v2/token", { token: `${alias}-temporary-token`, expiresIn: 1200 });
    api.reply("GET /v2/files/stat", { size: 1 });
  }
  await Promise.all(
    ["blue", "red"].map(async (alias) => {
      const client = await connect(`${base}/mcp`, {
        "x-sirv-client-id": `${alias}-id`,
        "x-sirv-client-secret": `${alias}-secret`,
        "x-sirv-account-alias": alias,
      });
      try {
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name).sort()).toEqual(
          local.filter((name) => name !== "sirv_upload_file").sort(),
        );
        expect(tools.find((t) => t.name === "sirv_fetch_url")?.description).toContain(
          "cannot read local files",
        );
        const { body } = await call(client, "sirv_build_image_url", { file_path: "/shoe.jpg" });
        expect(body.url).toBe(`https://${alias}.sirv.com/shoe.jpg`);
      } finally {
        await client.close();
      }
    }),
  );
  expect(
    api.requests.filter((r) => r.route.endsWith("/stat")).map((r) => r.query.filename),
  ).toEqual(["/shoe.jpg", "/shoe.jpg"]);
  expect(api.requests.filter((r) => r.route.endsWith("/token")).map((r) => r.body)).toEqual(
    expect.arrayContaining(
      ["red", "blue"].map((alias) => ({
        clientId: `${alias}-id`,
        clientSecret: `${alias}-secret`,
      })),
    ),
  );
});

it("discovers the hosted path, connects via OAuth with PKCE and reads the linked account", async ({
  api,
}) => {
  const origin = await host(api, true);
  const base = `${origin}/sirv-mcp`;
  const health = await fetch(`${base}/health`);
  expect(await health.json()).toMatchObject({
    status: "ok",
    authMode: "oauth",
    basePath: "/sirv-mcp",
  });
  const anonymous = await fetch(`${base}/mcp`, { method: "POST" });
  expect(anonymous.status).toBe(401);
  const metadata = "/.well-known/oauth-protected-resource/sirv-mcp/mcp";
  expect(anonymous.headers.get("www-authenticate")).toContain(metadata);
  expect(await (await fetch(origin + metadata)).json()).toMatchObject({
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
  });
  const discovery = await fetch(`${origin}/.well-known/oauth-authorization-server/sirv-mcp`);
  expect(await discovery.json()).toMatchObject({
    issuer,
    token_endpoint: `${issuer}/token`,
    authorization_endpoint: `${issuer}/authorize`,
    registration_endpoint: `${issuer}/register`,
  });

  const { client_id, code_verifier, redirect_uri, pending_id } = await beginConsent(base);
  const consent = await consentRequest(`${base}/authorize/consent`, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({
      pending_id,
      client_id: "  shop-id ",
      client_secret: " shop-secret ",
      account_alias: " blue-shop ",
      jwt_secret: " test-signing-key ",
    }),
  });
  expect(consent.status).toBe(302);
  const callback = new URL(consent.headers.get("location") ?? "");
  expect(callback.searchParams.get("state")).toBe("test-state");
  const code = callback.searchParams.get("code");
  if (!code) throw new Error("Missing code");
  const response = await fetch(`${base}/token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id,
      code,
      redirect_uri,
      code_verifier,
      grant_type: "authorization_code",
    }),
  });
  expect(response.status).toBe(200);
  const tokens = await response.json();
  expect(tokens).toMatchObject({
    token_type: "Bearer",
    expires_in: 3600,
    scope: "sirv:read sirv:write",
  });
  const { access_token, refresh_token } = z
    .object({ access_token: z.string().min(1), refresh_token: z.string().min(1) })
    .parse(tokens);
  api.reply("GET /v2/account", { alias: "shop" });
  const client = await connect(`${base}/mcp`, { Authorization: `Bearer ${access_token}` });
  try {
    expect((await call(client, "sirv_get_account_info")).body.account.alias).toBe("shop");
    expect(api.requests.filter((r) => r.route.endsWith("/token")).map((r) => r.body)).toEqual(
      Array(2).fill({ clientId: "shop-id", clientSecret: "shop-secret" }),
    );
    api.reply("GET /v2/files/stat", { size: 1 });
    const link = await call(client, "sirv_build_image_url", { file_path: "/a.jpg" });
    expect(link.body.url).toBe("https://blue-shop.sirv.com/a.jpg");
    api.reply("POST /v2/files/jwt", { url: "https://blue-shop.sirv.com/a.jpg?jwt=fixture" });
    await call(client, "sirv_get_signed_url", { filename: "/a.jpg", expires_in: 90 });
    expect(api.requests.at(-1)?.body).toEqual({
      filename: "/a.jpg",
      expiresIn: 90,
      key: "test-signing-key",
    });
  } finally {
    await client.close();
  }

  const exchange = (token: string, scope: string) =>
    fetch(`${base}/token`, {
      method: "POST",
      body: new URLSearchParams({
        client_id,
        refresh_token: token,
        grant_type: "refresh_token",
        scope,
      }),
    });
  const refresh = await exchange(refresh_token, "sirv:read");
  expect(refresh.status).toBe(200);
  const next = z
    .object({ access_token: z.string(), refresh_token: z.string(), scope: z.string() })
    .parse(await refresh.json());
  expect(next.scope).toBe("sirv:read");
  expect(next.access_token).not.toBe(access_token);
  expect(next.refresh_token).not.toBe(refresh_token);
  // Rejected scope changes must leave the narrowed pair usable.
  expect((await exchange(next.refresh_token, "sirv:read sirv:write")).status).toBe(400);
  const status = async (token: string) =>
    (await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}` } }))
      .status;
  expect(await status(access_token)).toBe(401);
  expect((await exchange(refresh_token, "sirv:read")).status).toBe(400);
  const rotated = await connect(`${base}/mcp`, { Authorization: `Bearer ${next.access_token}` });
  try {
    expect((await rotated.listTools()).tools.some((t) => t.name === "sirv_get_profile")).toBe(true);
  } finally {
    await rotated.close();
  }
  const revoked = await fetch(`${base}/revoke`, {
    method: "POST",
    body: new URLSearchParams({ client_id, token: next.refresh_token }),
  });
  expect(revoked.status).toBe(200);
  expect(await status(next.access_token)).toBe(401);
  expect((await exchange(next.refresh_token, "sirv:read")).status).toBe(400);
});

it("rejects partial account headers even when an environment account is configured", async ({
  api,
}) => {
  vi.stubEnv("SIRV_CLIENT_ID", "server-account");
  vi.stubEnv("SIRV_CLIENT_SECRET", "server-secret");
  const base = await host(api);
  for (const header of ["x-sirv-client-id", "x-sirv-client-secret"]) {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        [header]: "other-account",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  }
  const client = await connect(`${base}/mcp`, {});
  try {
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  } finally {
    await client.close();
  }
});

it("rejects a connection without credentials before making an account request", async ({ api }) => {
  vi.stubEnv("SIRV_CLIENT_ID", undefined);
  vi.stubEnv("SIRV_CLIENT_SECRET", undefined);
  const base = await host(api);
  const res = await fetch(`${base}/mcp`, { method: "POST" });
  expect(res.status).toBe(401);
  expect(await res.json()).toMatchObject({ error: { code: -32001 } });
  expect(api.requests).toHaveLength(0);
});

// A stalled consent handler should fail the request and let the test clean up its server.
function consentRequest(url: string, options?: RequestInit) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(3000) });
}

async function beginConsent(base: string, state = true, name = "local test") {
  const redirect_uri = "http://localhost/callback";
  const registration = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(name ? { client_name: name } : {}),
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(registration.status).toBe(201);
  const { client_id } = z.object({ client_id: z.string().min(1) }).parse(await registration.json());
  const code_verifier = "testing".repeat(8);
  const auth = new URLSearchParams({
    client_id,
    response_type: "code",
    redirect_uri,
    code_challenge: createHash("sha256").update(code_verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...(state ? { state: "test-state" } : {}),
  });
  const response = await consentRequest(`${base}/authorize?${auth}`);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("content-type")).toContain("text/html");
  const html = await response.text();
  expect(html).toContain('action="/sirv-mcp/authorize/consent"');
  expect(html).toContain(`<strong>${name || "An MCP client"}</strong>`);
  const pending_id = html.match(/name="pending_id" value="([^"]+)"/)?.[1];
  if (!pending_id) throw new Error("Missing consent form");
  return { pending_id, client_id, redirect_uri, code_verifier };
}

it("keeps the connect form usable after a typo or Sirv downtime, and expires it on success", async ({
  api,
}) => {
  const base = `${await host(api, true)}/sirv-mcp`;
  const output = vi.spyOn(process.stderr, "write");
  const { pending_id, client_id } = await beginConsent(base);
  const submit = (secret: string) =>
    consentRequest(`${base}/authorize/consent`, {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({ pending_id, client_id: "test-account", client_secret: secret }),
    });
  const duplicate = new URLSearchParams({ pending_id, client_id: "shop", client_secret: "first" });
  duplicate.append("client_secret", "second");
  const invalid = await consentRequest(`${base}/authorize/consent`, {
    method: "POST",
    body: duplicate,
    redirect: "manual",
  });
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).toContain("Enter both");
  expect(api.requests).toEqual([]);
  const incomplete = await submit("");
  expect(incomplete.status).toBe(400);
  expect(await incomplete.text()).toContain("Enter both");
  api.reply("POST /v2/token", { message: "Rejected" }, 403);
  const typo = await submit("synthetic-wrong-secret");
  const page = await typo.text();
  expect(page).toContain("Sirv rejected");
  expect(page).toContain("<strong>local test</strong>");
  expect(page).not.toContain("synthetic-wrong-secret");
  api.reply("POST /v2/token", { message: "Unavailable" }, 503);
  const down = await submit("synthetic-correct-secret");
  const message = await down.text();
  expect(message).toMatch(/temporarily|unavailable/i);
  expect(message).not.toContain("synthetic-correct-secret");
  expect((await submit("synthetic-correct-secret")).status).toBe(302);
  const expired = await submit("synthetic-correct-secret");
  expect(expired.status).toBe(400);
  expect(expired.headers.get("content-type")).toContain("text/html");
  expect(await expired.text()).toMatch(/expired[\s\S]*start the connection again/);
  // Correlate failures and success with the registered MCP app without
  // recording the account secret or the single-use form ID.
  const log = output.mock.calls.flat().join("");
  const events = log.split("\n");
  expect(events.find((line) => line.includes("Registered OAuth client"))).toContain(client_id);
  expect(events.find((line) => line.includes("Authorized Sirv credentials"))).toContain(client_id);
  expect(log).toMatch(/Could not verify Sirv credentials.*Unavailable/i);
  expect(log).not.toContain(pending_id);
  expect(log).not.toMatch(/synthetic-(wrong|correct)-secret/);
});

it("expires the form at ten minutes and the code at sixty seconds without inventing state", async ({
  api,
}) => {
  const base = `${await host(api, true)}/sirv-mcp`;
  const start = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const first = await beginConsent(base, false);
  const last = await beginConsent(base, false, "");
  const submit = (pending_id: string, fields: Record<string, string>) =>
    consentRequest(`${base}/authorize/consent`, {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({ pending_id, ...fields }),
    });
  for (const key of ["client_secret", "client_id"]) {
    const retry = await submit(first.pending_id, { [key]: "test" });
    expect(retry.status).toBe(400);
    expect(await retry.text()).toContain("Enter both");
  }
  const namelessRetry = await submit(last.pending_id, { account_alias: "  demo  " });
  const retryHtml = await namelessRetry.text();
  expect(retryHtml).toContain("<strong>An MCP client</strong>");
  expect(retryHtml).toContain('name="account_alias" value="demo"');
  const fields = { client_id: "shop-id", client_secret: "shop-secret" };
  vi.setSystemTime(start + 599999);
  const accepted = await submit(first.pending_id, fields);
  expect(accepted.status).toBe(302);
  const callback = new URL(accepted.headers.get("location") ?? "");
  expect(callback.searchParams.has("state")).toBe(false);
  const code = callback.searchParams.get("code");
  if (!code) throw Error("No authorization code");
  vi.setSystemTime(start + 600000);
  expect((await submit(last.pending_id, fields)).status).toBe(400);
  expect(api.requests).toHaveLength(1);
  vi.setSystemTime(start + 659999);
  const denied = await fetch(`${base}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: first.client_id,
      redirect_uri: first.redirect_uri,
      code_verifier: first.code_verifier,
      code,
    }),
  });
  expect(denied.status).toBe(400);
  expect(await denied.json()).toMatchObject({ error: "invalid_grant" });
});

it("can retry consent without a client display record and uses default scopes if omitted", async ({
  api,
}) => {
  const store = new MemoryOAuthStore();
  const provider = createAuthProvider(
    {
      mode: "oauth",
      publicUrl: new URL(issuer),
      basePath: "/sirv-mcp",
      tokenSecret: "synthetic".repeat(4),
    },
    `${api.url}/v2`,
    store,
  );
  await store.savePending("form", {
    clientId: "app",
    redirectUri: "https://client.example/cb",
    codeChallenge: "challenge",
    expiresAt: Date.now() + 60_000,
  });
  const app = express();
  app.post(
    "/sirv-mcp/authorize/consent",
    express.urlencoded({ extended: false }),
    provider.consentHandler(),
  );
  const base = await listen(app);
  const submit = (secret: string) =>
    consentRequest(`${base}/sirv-mcp/authorize/consent`, {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({
        pending_id: "form",
        client_id: "test-account",
        client_secret: secret,
      }),
    });
  const retry = await submit("");
  expect(retry.status).toBe(400);
  expect(retry.headers.get("content-type")).toContain("text/html");
  expect(await retry.text()).toContain("<strong>An MCP client</strong>");
  await store.saveClient({ client_id: "app", redirect_uris: ["https://client.example/cb"] });
  const accepted = await submit("synthetic-secret");
  expect(accepted.status).toBe(302);
  const code = new URL(accepted.headers.get("location") ?? "").searchParams.get("code");
  expect(await store.peekCode(code ?? "")).toMatchObject({
    clientId: "app",
    scopes: ["sirv:read", "sirv:write"],
  });
});

it("blocks server-side CDN fetches to untrusted X-Sirv-Account-Alias hosts in spin tools", async ({
  api,
}) => {
  const base = await host(api);
  const client = await connect(`${base}/mcp`, {
    "x-sirv-client-id": "ssrf-id",
    "x-sirv-client-secret": "ssrf-secret",
    "x-sirv-account-alias": api.url,
  });
  try {
    api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
    const embed = await call(client, "sirv_get_spin_embed_code", { filename: "/shoe.spin" });
    expect(embed.content.map((b) => b.type)).toEqual(["text"]);
    expect(embed.body.note).toContain("No preview image is attached");
    expect(api.requests.some((r) => r.route === "GET /shoe.spin")).toBe(false);

    // sirv_spin_to_video also fetches ?info from CDN when a spin frame is found;
    // an untrusted X-Sirv-Account-Alias must not trigger a server-side fetch.
    api.reply("GET /v2/files/download", { layers: { "0": { "0": "01.jpg" } } });
    api.reply("GET /v2/files/stat", { meta: { width: 1000, height: 1000 } });
    api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
    api.reply("GET /v2/files/stat", {}, 404);
    api.reply("POST /v2/files/spin2video", { filename: "/shoe_single_600x600.mp4" });
    api.reply("GET /v2/files/stat", { meta: { width: 600, height: 600, duration: 3 } });
    const video = await call(client, "sirv_spin_to_video", { filename: "/shoe.spin" });
    expect(video.body.filename).toBe("/shoe_single_600x600.mp4");
    expect(api.requests.some((r) => r.route === "GET /01.jpg")).toBe(false);
  } finally {
    await client.close();
  }
});
