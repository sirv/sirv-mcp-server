import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError } from "../src/config.js";
import { renderConsentPage } from "../src/oauth/consent.js";
import { createSealer, randomId } from "../src/oauth/crypto.js";
import { FileOAuthStore, defaultStatePath } from "../src/oauth/file-store.js";
import { loadAuthConfig, normalizeBasePath } from "../src/oauth/index.js";
import { MemoryOAuthStore } from "../src/oauth/store.js";

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

describe("credential sealing", () => {
  it("round-trips credentials", () => {
    const sealer = createSealer(SECRET);
    const creds = { clientId: "abc", clientSecret: "s3cret", accountAlias: "demo" };
    expect(sealer.unseal(sealer.seal(creds))).toEqual(creds);
  });

  it("never leaves the secret readable in the sealed blob", () => {
    const sealed = createSealer(SECRET).seal({
      clientId: "synthetic-client-id",
      clientSecret: "test-secret-never-plaintext",
    });
    expect(sealed).not.toContain("test-secret-never-plaintext");
    expect(sealed).not.toContain("synthetic-client-id");
    expect(sealed.startsWith("v1.")).toBe(true);
  });

  it("opens a v1 credential saved before this release patch", () => {
    // Fixed synthetic example from 0.8.16. A new seal/unseal round trip cannot catch key derivation drift.
    const old =
      "v1.XLZPMzjg86ATQKjO.cuvzr8ViYT6OGqifVQ5PvQ.rjRg6UdKSG8L1DnJ108r5J8lx72WWSYKn5xDSP1F2W2_MPa9Pa97zfqpsC8L3k_hfJN9vzxX_Q5Ayg";
    expect(createSealer(SECRET).unseal(old)).toEqual({
      clientId: "old-client",
      clientSecret: "example-only-ä",
    });
  });

  it("rejects a blob sealed under a different secret", () => {
    const sealed = createSealer(SECRET).seal({ clientId: "a", clientSecret: "b" });
    const other = createSealer(`${SECRET}-rotated`);
    expect(() => other.unseal(sealed)).toThrow(/could not decrypt/i);
  });

  it("rejects a tampered blob", () => {
    const sealer = createSealer(SECRET);
    const sealed = sealer.seal({ clientId: "a", clientSecret: "b" });
    const parts = sealed.split(".");
    const flipped = Buffer.from(parts[3] as string, "base64url");
    flipped[0] = (flipped[0] as number) ^ 0xff;
    parts[3] = flipped.toString("base64url");
    expect(() => sealer.unseal(parts.join("."))).toThrow();
  });

  it("rejects malformed input instead of throwing something opaque", () => {
    const sealer = createSealer(SECRET);
    expect(() => sealer.unseal("not-a-blob")).toThrow(/malformed/i);
    expect(() => sealer.unseal("v2.a.b.c")).toThrow(/malformed/i);
  });

  it("accepts the documented minimum deployment secret length", () => {
    expect(() => createSealer("q".repeat(32))).not.toThrow();
    expect(() => createSealer("q".repeat(31))).toThrow(/32/);
  });

  it("refuses a weak deployment secret", () => {
    expect(() => createSealer("too-short")).toThrow(/at least 32 characters/i);
  });

  it("mints unique, url-safe ids", () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("auth config", () => {
  it("defaults to no auth", () => {
    expect(loadAuthConfig({})).toBeUndefined();
    expect(loadAuthConfig({ SIRV_MCP_AUTH_MODE: "none" })).toBeUndefined();
  });

  it("accepts a valid oauth setup", () => {
    const config = loadAuthConfig({
      SIRV_MCP_AUTH_MODE: "oauth",
      SIRV_MCP_PUBLIC_URL: "https://tools.sirv.com",
      SIRV_MCP_TOKEN_SECRET: SECRET,
    });
    expect(config?.mode).toBe("oauth");
    expect(config?.publicUrl.href).toBe("https://tools.sirv.com/");
  });

  it("requires a public URL and a token secret", () => {
    expect(() => loadAuthConfig({ SIRV_MCP_AUTH_MODE: "oauth" })).toThrow(ConfigError);
    expect(() =>
      loadAuthConfig({
        SIRV_MCP_AUTH_MODE: "oauth",
        SIRV_MCP_PUBLIC_URL: "https://tools.sirv.com",
      }),
    ).toThrow(/SIRV_MCP_TOKEN_SECRET/);
  });

  it("refuses plain http except on localhost", () => {
    expect(() =>
      loadAuthConfig({
        SIRV_MCP_AUTH_MODE: "oauth",
        SIRV_MCP_PUBLIC_URL: "http://tools.sirv.com",
        SIRV_MCP_TOKEN_SECRET: SECRET,
      }),
    ).toThrow(/must use https/i);

    expect(
      loadAuthConfig({
        SIRV_MCP_AUTH_MODE: "oauth",
        SIRV_MCP_PUBLIC_URL: "http://localhost:3000",
        SIRV_MCP_TOKEN_SECRET: SECRET,
      })?.mode,
    ).toBe("oauth");
  });

  it("explains that proxy mode is not live yet", () => {
    expect(() => loadAuthConfig({ SIRV_MCP_AUTH_MODE: "proxy" })).toThrow(/not available yet/i);
  });

  it("rejects an issuer with a query string or fragment", () => {
    for (const url of ["https://tools.sirv.com/x?a=1", "https://tools.sirv.com/x#f"]) {
      expect(() =>
        loadAuthConfig({
          SIRV_MCP_AUTH_MODE: "oauth",
          SIRV_MCP_PUBLIC_URL: url,
          SIRV_MCP_TOKEN_SECRET: SECRET,
        }),
      ).toThrow(/query string or fragment/i);
    }
  });
});

describe("base path", () => {
  it("collapses root forms to an empty prefix", () => {
    expect(normalizeBasePath("/")).toBe("");
    expect(normalizeBasePath("")).toBe("");
  });

  it("strips trailing slashes but keeps the prefix", () => {
    expect(normalizeBasePath("/sirv-mcp")).toBe("/sirv-mcp");
    expect(normalizeBasePath("/sirv-mcp/")).toBe("/sirv-mcp");
    expect(normalizeBasePath("/a/b//")).toBe("/a/b");
  });

  it("is derived from the public URL", () => {
    const mounted = loadAuthConfig({
      SIRV_MCP_AUTH_MODE: "oauth",
      SIRV_MCP_PUBLIC_URL: "https://tools.sirv.com/sirv-mcp",
      SIRV_MCP_TOKEN_SECRET: SECRET,
    });
    expect(mounted?.basePath).toBe("/sirv-mcp");
    expect(mounted?.publicUrl.origin).toBe("https://tools.sirv.com");

    const root = loadAuthConfig({
      SIRV_MCP_AUTH_MODE: "oauth",
      SIRV_MCP_PUBLIC_URL: "https://mcp.sirv.com",
      SIRV_MCP_TOKEN_SECRET: SECRET,
    });
    expect(root?.basePath).toBe("");
  });
});

describe("memory store", () => {
  it("treats authorization codes as single use", async () => {
    const store = new MemoryOAuthStore();
    const record = {
      clientId: "c",
      redirectUri: "https://example.com/cb",
      codeChallenge: "chal",
      sealedCredentials: "sealed",
      scopes: ["sirv:read"],
      expiresAt: Date.now() + 60_000,
    };
    await store.saveCode("code-1", record);

    expect(await store.peekCode("code-1")).toEqual(record);
    expect(await store.takeCode("code-1")).toEqual(record);
    expect(await store.takeCode("code-1")).toBeUndefined();
  });

  it("does not return expired records", async () => {
    const store = new MemoryOAuthStore();
    await store.saveAccessToken("t", {
      clientId: "c",
      sealedCredentials: "sealed",
      scopes: [],
      grantId: "g",
      expiresAt: Date.now() - 1,
    });
    expect(await store.getAccessToken("t")).toBeUndefined();
  });

  it("revoking a grant kills both tokens minted under it", async () => {
    const store = new MemoryOAuthStore();
    const base = {
      clientId: "c",
      sealedCredentials: "sealed",
      scopes: [],
      grantId: "grant-1",
      expiresAt: Date.now() + 60_000,
    };
    await store.saveAccessToken("access", base);
    await store.saveRefreshToken("refresh", base);
    await store.saveAccessToken("other", { ...base, grantId: "grant-2" });

    await store.revokeGrant("grant-1");

    expect(await store.getAccessToken("access")).toBeUndefined();
    expect(await store.getRefreshToken("refresh")).toBeUndefined();
    expect(await store.getAccessToken("other")).toBeDefined();
  });
});

describe("persistent store", () => {
  // The whole point: state must survive a restart, otherwise every deploy
  // disconnects every user.
  const dir = mkdtempSync(join(tmpdir(), "sirv-oauth-"));
  const file = join(dir, "state.json");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const grant = {
    clientId: "client-1",
    sealedCredentials: "sealed",
    scopes: ["sirv:read"],
    grantId: "grant-1",
    expiresAt: Date.now() + 60_000,
  };

  it("recovers codes once, drops pending forms and preserves revocations across restarts", async () => {
    const path = join(dir, "restart.json");
    const store = new FileOAuthStore(path);
    const request = {
      clientId: grant.clientId,
      redirectUri: "https://example.org/cb",
      codeChallenge: "challenge",
      expiresAt: grant.expiresAt,
    };
    const code = { ...request, sealedCredentials: grant.sealedCredentials, scopes: grant.scopes };
    await store.savePending("consent", request);
    await store.savePending("other", request);
    expect(await store.takePending("other")).toEqual(request);
    expect(await store.takePending("other")).toBeUndefined();
    await store.saveCode("code", code);
    await store.saveAccessToken("access", grant);
    await store.saveRefreshToken("refresh", grant);
    await store.saveAccessToken("other", { ...grant, grantId: "other" });
    await expect.poll(() => readFileSync(path, "utf8")).toContain("challenge");
    const reopened = new FileOAuthStore(path);
    expect(await reopened.takePending("consent")).toBeUndefined();
    expect(await reopened.peekCode("code")).toEqual(code);
    expect(await reopened.takeCode("code")).toEqual(code);
    expect(await reopened.takeCode("code")).toBeUndefined();
    await reopened.revokeGrant(grant.grantId);
    await expect.poll(() => readFileSync(path, "utf8")).not.toContain("challenge");
    const last = new FileOAuthStore(path);
    expect(await last.peekCode("code")).toBeUndefined();
    expect(await last.getAccessToken("access")).toBeUndefined();
    expect(await last.getRefreshToken("refresh")).toBeUndefined();
    expect(await last.getAccessToken("other")).toMatchObject({ grantId: "other" });
  });

  it("discards the whole snapshot if a later collection is unreadable", async () => {
    const bad = join(dir, "incomplete.json");
    writeFileSync(
      bad,
      JSON.stringify({
        version: 1,
        clients: [["old", { client_id: "old" }]],
        codes: [
          ["code", { ...grant, codeChallenge: "challenge", redirectUri: "https://example.org/cb" }],
        ],
        accessTokens: [["access", grant]],
        refreshTokens: [["refresh", grant], null],
      }),
    );
    const store = new FileOAuthStore(bad);
    expect(await store.getClient("old")).toBeUndefined();
    expect(await store.peekCode("code")).toBeUndefined();
    expect(await store.getRefreshToken("refresh")).toBeUndefined();
    expect(await store.getAccessToken("access")).toBeUndefined();
  });

  it("reloads clients and tokens from disk", async () => {
    const first = new FileOAuthStore(file, 10_000);
    await first.saveClient({ client_id: "client-1", redirect_uris: ["https://x/cb"] } as never);
    await first.saveAccessToken("access-1", grant);
    await first.saveRefreshToken("refresh-1", grant);
    await new Promise((r) => setTimeout(r, 400));

    const reopened = new FileOAuthStore(file, 10_000);
    expect((await reopened.getClient("client-1"))?.client_id).toBe("client-1");
    expect(await reopened.getAccessToken("access-1")).toMatchObject({ grantId: "grant-1" });
    expect(await reopened.getRefreshToken("refresh-1")).toMatchObject({ grantId: "grant-1" });
  });

  it("does not resurrect expired tokens", async () => {
    const store = new FileOAuthStore(join(dir, "expired.json"), 10_000);
    await store.saveAccessToken("old", { ...grant, expiresAt: Date.now() - 1 });
    await new Promise((r) => setTimeout(r, 400));
    expect(
      await new FileOAuthStore(join(dir, "expired.json"), 10_000).getAccessToken("old"),
    ).toBeUndefined();
  });

  it("writes the file readable only by its owner", async () => {
    const store = new FileOAuthStore(join(dir, "perm.json"), 10_000);
    await store.saveAccessToken("t", grant);
    await new Promise((r) => setTimeout(r, 400));
    expect(statSync(join(dir, "perm.json")).mode & 0o777).toBe(0o600);
  });

  it("starts empty rather than crashing on a corrupt file", () => {
    const bad = join(dir, "corrupt.json");
    writeFileSync(bad, "{not json");
    expect(() => new FileOAuthStore(bad, 10_000)).not.toThrow();
  });

  it("only persists when a state dir is configured", () => {
    expect(defaultStatePath({})).toBeUndefined();
    expect(defaultStatePath({ SIRV_MCP_STATE_DIR: "/var/lib/sirv-mcp" })).toBe(
      "/var/lib/sirv-mcp/oauth-state.json",
    );
  });
});

describe("JWT secret on the connect screen", () => {
  it("is sealed with the credentials, and older connections without one still open", () => {
    const sealer = createSealer(SECRET);
    const withJwt = { clientId: "abc", clientSecret: "s3cret", jwtSecret: "folder-key-123" };
    const sealed = sealer.seal(withJwt);
    expect(sealed).not.toContain("folder-key-123");
    expect(sealer.unseal(sealed)).toEqual(withJwt);
    const older = sealer.seal({ clientId: "abc", clientSecret: "s3cret" });
    expect(sealer.unseal(older).jwtSecret).toBeUndefined();
  });

  it("is an optional masked field, and the page links the current app's API settings", () => {
    const html = renderConsentPage({ pendingId: "p1", clientName: "ChatGPT", action: "/consent" });
    expect(html).toMatch(/<input id="jwt_secret" name="jwt_secret" type="password"/);
    expect(html).not.toMatch(/name="jwt_secret"[^>]*required/);
    expect(html).toContain('href="https://app.sirv.com/settings/api"');
    expect(html).toContain("Settings &rarr; API access");
  });
});

it("diagnoses invalid HTTP authorization settings before startup", () => {
  expect(() => loadAuthConfig({ SIRV_MCP_AUTH_MODE: "invalid" })).toThrow(/unknown/i);
  for (const url of ["no URL", "ftp://localhost"]) {
    expect(() =>
      loadAuthConfig({
        SIRV_MCP_AUTH_MODE: "oauth",
        SIRV_MCP_PUBLIC_URL: url,
        SIRV_MCP_TOKEN_SECRET: SECRET,
      }),
    ).toThrow(/SIRV_MCP_PUBLIC_URL/);
  }
});

it("normalizes deployment settings and names a missing issuer", () => {
  const env = { SIRV_MCP_AUTH_MODE: " OAUTH ", SIRV_MCP_TOKEN_SECRET: ` ${SECRET} ` };
  expect(() => loadAuthConfig({ ...env, SIRV_MCP_PUBLIC_URL: " " })).toThrow(
    /requires SIRV_MCP_PUBLIC_URL/,
  );
  expect(
    loadAuthConfig({ ...env, SIRV_MCP_PUBLIC_URL: " https://example.org " })?.tokenSecret,
  ).toBe(SECRET);
  expect(defaultStatePath({ SIRV_MCP_STATE_DIR: "   " })).toBeUndefined();
});

it("preserves client names and field values as escaped text and leaves optional inputs blank", () => {
  const options = { pendingId: "first", clientName: `A&B <"Sam's">`, action: "/consent" };
  const page = renderConsentPage(options);
  expect(page).toContain("<strong>A&amp;B &lt;&quot;Sam&#39;s&quot;&gt;</strong>");
  expect(page).toContain('name="client_id" value=""');
  expect(page).toContain('name="account_alias" value=""');
  expect(page).toMatch(/media library\.<\/p>\s*<form/);
});
