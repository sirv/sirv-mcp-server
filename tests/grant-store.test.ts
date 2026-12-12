import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { maskSecrets } from "../src/logger.js";
import { createSealer } from "../src/oauth/crypto.js";
import { FileOAuthStore } from "../src/oauth/file-store.js";
import {
  MemoryOAuthStore,
  type OAuthStore,
  SirvOAuthProvider,
  createAuthProvider,
  credentialsFromAuth,
} from "../src/oauth/index.js";

const client = { client_id: "app", redirect_uris: ["https://app.example/callback"] };
const redirect = "https://app.example/callback";
const sealer = createSealer("q".repeat(40));
const credentials = {
  clientId: "account-123",
  clientSecret: "fixture-key-9",
  jwtSecret: "signed-folder-7",
  accountAlias: "demo",
};
function code() {
  return {
    clientId: client.client_id,
    redirectUri: redirect,
    codeChallenge: "challenge",
    resource: "https://tools.example/mcp",
    scopes: ["sirv:read", "sirv:write"],
    sealedCredentials: sealer.seal(credentials),
    expiresAt: Date.now() + 60_000,
  };
}
function session(store: OAuthStore) {
  return new SirvOAuthProvider({ store, sealer, apiBaseUrl: "http://127.0.0.1:1" });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("preserves the authorized resource, sealed account and advertised token lifetimes", async () => {
  const start = Date.UTC(2026, 0, 1);
  const accessExpiry = start + 3600_000;
  const refreshExpiry = start + 30 * 86400_000;
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const store = new MemoryOAuthStore();
  const provider = session(store);
  await store.saveCode("code", code());
  expect(await provider.challengeForAuthorizationCode(client, "code")).toBe("challenge");
  const pair = await provider.exchangeAuthorizationCode(client, "code");
  expect(pair).toMatchObject({
    token_type: "Bearer",
    expires_in: 3600,
    scope: "sirv:read sirv:write",
  });
  const auth = await provider.verifyAccessToken(pair.access_token);
  expect(auth.expiresAt).toBe(accessExpiry / 1000);
  expect(auth.resource?.href).toBe("https://tools.example/mcp");
  expect(credentialsFromAuth(auth)).toEqual(credentials);
  expect(
    maskSecrets([credentials.clientId, credentials.clientSecret, credentials.jwtSecret].join(" ")),
  ).toBe("*** *** ***");
  vi.setSystemTime(accessExpiry - 1);
  await expect(provider.verifyAccessToken(pair.access_token)).resolves.toMatchObject({
    clientId: "app",
  });
  vi.setSystemTime(accessExpiry);
  await expect(provider.verifyAccessToken(pair.access_token)).rejects.toMatchObject({
    errorCode: "invalid_token",
    message: expect.stringMatching(/expired/),
  });
  const token = pair.refresh_token;
  if (!token) throw Error("Expected a refresh token");
  vi.setSystemTime(refreshExpiry - 1);
  expect(await store.getRefreshToken(token)).toMatchObject({ clientId: "app" });
  vi.setSystemTime(refreshExpiry);
  await expect(provider.exchangeRefreshToken(client, token)).rejects.toMatchObject({
    errorCode: "invalid_grant",
    message: expect.stringMatching(/expired/),
  });
});

it("rejects incomplete Sirv identities and unreadable sealed records", async () => {
  const store = new MemoryOAuthStore();
  const provider = session(store);
  expect(credentialsFromAuth(undefined)).toBeUndefined();
  for (const sirv of [undefined, { clientId: "name" }, { clientSecret: "password" }]) {
    expect(
      credentialsFromAuth({ clientId: "app", scopes: [], token: "token", extra: { sirv } }),
    ).toBeUndefined();
  }
  await store.saveAccessToken("old", {
    ...code(),
    grantId: "old-grant",
    sealedCredentials: "unreadable",
  });
  await expect(provider.verifyAccessToken("old")).rejects.toMatchObject({
    errorCode: "invalid_token",
    message: expect.stringMatching(/reconnect/i),
  });
});

for (const [scenario, caller, uri] of [
  ["different client", { ...client, client_id: "other" }, redirect],
  ["different callback", client, "https://other.example/cb"],
] as const) {
  it(`refuses a ${scenario} and consumes the code once`, async () => {
    const store = new MemoryOAuthStore();
    const provider = session(store);
    await store.saveCode("code", code());
    await expect(
      provider.exchangeAuthorizationCode(caller, "code", undefined, uri),
    ).rejects.toMatchObject({
      errorCode: "invalid_grant",
      message: expect.stringMatching(scenario === "different client" ? /client/i : /redirect/i),
    });
    await expect(provider.challengeForAuthorizationCode(client, "code")).rejects.toMatchObject({
      errorCode: "invalid_grant",
      message: expect.stringMatching(/code/i),
    });
    await expect(provider.exchangeAuthorizationCode(client, "code")).rejects.toMatchObject({
      errorCode: "invalid_grant",
      message: expect.stringMatching(/code/i),
    });
  });
}

it("keeps a single replacement across concurrent disk-backed refresh and restart", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "grant-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  vi.useFakeTimers();
  const store = new FileOAuthStore(path);
  const flush = () => vi.advanceTimersByTime(300);
  const reopen = () => new FileOAuthStore(path);
  await store.saveClient(client);
  flush();
  expect(await reopen().getClient("app")).toEqual(client);
  await store.saveCode("code", code());
  flush();
  expect(await reopen().peekCode("code")).toBeDefined();
  await store.takeCode("code");
  flush();
  expect(await reopen().peekCode("code")).toBeUndefined();
  const record = { ...code(), grantId: "grant" };
  await store.saveAccessToken("access", record);
  flush();
  expect(await reopen().getAccessToken("access")).toEqual(record);
  await store.saveRefreshToken("refresh", record);
  flush();
  expect(await reopen().getRefreshToken("refresh")).toEqual(record);
  const provider = session(store);
  await expect(
    provider.revokeToken({ ...client, client_id: "other" }, { token: "access" }),
  ).rejects.toMatchObject({ errorCode: "invalid_grant" });
  const results = await Promise.allSettled([
    provider.exchangeRefreshToken(client, "refresh"),
    provider.exchangeRefreshToken(client, "refresh"),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const winner = results.find((r) => r.status === "fulfilled");
  if (!winner || !winner.value.refresh_token) throw Error("Missing replacement");
  flush();
  const output = vi.spyOn(process.stderr, "write");
  const restarted = session(reopen());
  const log = output.mock.calls.flat().join("");
  expect(log).toMatch(/Loaded OAuth state.*"clients":1.*"accessTokens":1.*"refreshTokens":1/);
  expect(log).not.toContain(winner.value.access_token);
  expect(log).not.toContain(winner.value.refresh_token);
  await expect(restarted.verifyAccessToken("access")).rejects.toMatchObject({
    errorCode: "invalid_token",
  });
  await expect(restarted.exchangeRefreshToken(client, "refresh")).rejects.toMatchObject({
    errorCode: "invalid_grant",
  });
  expect(credentialsFromAuth(await restarted.verifyAccessToken(winner.value.access_token))).toEqual(
    credentials,
  );
  await restarted.revokeToken(client, { token: winner.value.refresh_token });
  flush();
  expect(await reopen().getAccessToken(winner.value.access_token)).toBeUndefined();
  expect(await reopen().getRefreshToken(winner.value.refresh_token)).toBeUndefined();
});

it("expires disk entries at the boundary before the next sweep and removes them on disk", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "expiry-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  const store = new FileOAuthStore(path, 1000);
  const record = { ...code(), grantId: "grant", expiresAt: Date.now() + 2000 };
  await store.saveCode("code", record);
  await store.saveAccessToken("access", record);
  await store.saveRefreshToken("refresh", record);
  vi.advanceTimersByTime(1999);
  expect(await store.getAccessToken("access")).toBeDefined();
  vi.setSystemTime(record.expiresAt);
  expect(await store.peekCode("code")).toBeUndefined();
  expect(await store.getAccessToken("access")).toBeUndefined();
  expect(await store.getRefreshToken("refresh")).toBeUndefined();
  vi.setSystemTime(record.expiresAt - 1);
  vi.advanceTimersByTime(301);
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    codes: [],
    accessTokens: [],
    refreshTokens: [],
  });
});

it("persists client registration only when a state directory is configured", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "oauth-config-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv("SIRV_MCP_STATE_DIR", dir);
  const open = () =>
    createAuthProvider(
      {
        mode: "oauth",
        basePath: "",
        publicUrl: new URL("https://tools.example"),
        tokenSecret: "a".repeat(32),
      },
      "http://127.0.0.1:1",
    );
  const first = open();
  if (!first.clientsStore.registerClient) throw Error("Missing dynamic registration");
  await first.clientsStore.registerClient(client);
  vi.advanceTimersByTime(300);
  expect(await open().clientsStore.getClient(client.client_id)).toEqual(client);
  const output = vi.spyOn(process.stderr, "write");
  vi.stubEnv("SIRV_MCP_STATE_DIR", "");
  const transient = open();
  expect(output.mock.calls.flat().join("")).toMatch(/SIRV_MCP_STATE_DIR.*memory/);
  expect(await transient.clientsStore.getClient(client.client_id)).toBeUndefined();
  if (!transient.clientsStore.registerClient) throw Error("Missing registration");
  await transient.clientsStore.registerClient(client);
  vi.advanceTimersByTime(300);
  expect(await open().clientsStore.getClient(client.client_id)).toBeUndefined();
});

it("does not revive swept grants when the clock is corrected", async () => {
  vi.useFakeTimers();
  const now = Date.now();
  const store = new MemoryOAuthStore(1000);
  const expired = { ...code(), grantId: "retired", expiresAt: now + 1000 };
  await store.saveAccessToken("old", expired);
  await store.saveRefreshToken("old", expired);
  await store.saveAccessToken("current", { ...expired, grantId: "valid", expiresAt: now + 2000 });
  vi.advanceTimersByTime(1000);
  vi.setSystemTime(now);
  expect(await store.getAccessToken("old")).toBeUndefined();
  expect(await store.getRefreshToken("old")).toBeUndefined();
  expect(await store.getAccessToken("current")).toMatchObject({ grantId: "valid" });
});

it("drops expired grants on restart even if the clock then moves backwards", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "reload-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  const now = Date.now();
  const first = new FileOAuthStore(path);
  await first.saveAccessToken("stored", { ...code(), grantId: "old", expiresAt: now + 500 });
  vi.advanceTimersByTime(500);
  const second = new FileOAuthStore(path);
  vi.setSystemTime(now);
  expect(await second.getAccessToken("stored")).toBeUndefined();
});

it("preserves legacy snapshots with absent collections and avoids rewriting idle state", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "legacy-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  writeFileSync(path, JSON.stringify({ version: 1 }));
  const store = new FileOAuthStore(path, 1000);
  await store.saveClient(client);
  // A second update inside the write window must share the first flush.
  vi.advanceTimersByTime(100);
  await store.saveClient({ ...client, client_name: "shipping" });
  vi.advanceTimersByTime(160);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    version: 1,
    clients: [["app", { ...client, client_name: "shipping" }]],
    codes: [],
    accessTokens: [],
    refreshTokens: [],
  });
  // Atomic rename changes the inode. Neither a second flush, an unknown grant nor an idle sweep
  // should trigger a replacement while the registered client remains unchanged.
  const original = statSync(path).ino;
  expect(await store.revokeGrant("absent")).toBe(false);
  vi.advanceTimersByTime(300);
  expect(statSync(path).ino).toBe(original);
  vi.advanceTimersByTime(700);
  expect(statSync(path).ino).toBe(original);
});

it("warns about an unwritable location without printing token contents", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "blocked-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "file");
  writeFileSync(file, "existing");
  const output = vi.spyOn(process.stderr, "write");
  const store = new FileOAuthStore(join(file, "state.json"));
  await store.saveAccessToken("synthetic-access-token", { ...code(), grantId: "grant" });
  vi.advanceTimersByTime(300);
  const log = output.mock.calls.flat().join("");
  expect(log).toMatch(/could not persist OAuth state.*message/i);
  expect(log).not.toContain("synthetic-access-token");
  expect(readFileSync(file, "utf8")).toBe("existing");
});

it("distinguishes first boot from corrupt state without logging the unreadable data", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "corrupt-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "state.json");
  const output = vi.spyOn(process.stderr, "write");
  expect(await new FileOAuthStore(file).getClient(client.client_id)).toBeUndefined();
  expect(output.mock.calls.flat().join("")).not.toMatch(/could not parse/i);
  writeFileSync(file, "fixture-token-902");
  expect(await new FileOAuthStore(file).getClient(client.client_id)).toBeUndefined();
  const warning = output.mock.calls.flat().join("");
  expect(warning).toMatch(/could not parse OAuth state.*starting empty/i);
  expect(warning).not.toContain("fixture-token");
});
