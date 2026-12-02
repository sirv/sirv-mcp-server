import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("throws ConfigError listing every missing variable", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    try {
      loadConfig({});
    } catch (e) {
      expect((e as Error).message).toContain("SIRV_CLIENT_ID");
      expect((e as Error).message).toContain("SIRV_CLIENT_SECRET");
    }
  });

  it("parses credentials and defaults the base URL", () => {
    const cfg = loadConfig({ SIRV_CLIENT_ID: "id", SIRV_CLIENT_SECRET: "secret" });
    expect(cfg.clientId).toBe("id");
    expect(cfg.clientSecret).toBe("secret");
    expect(cfg.baseUrl).toBe("https://api.sirv.com/v2");
    expect(cfg.accountAlias).toBeUndefined();
  });

  it("trims a custom base URL and reads the alias", () => {
    const cfg = loadConfig({
      SIRV_CLIENT_ID: "id",
      SIRV_CLIENT_SECRET: "secret",
      SIRV_ACCOUNT_ALIAS: "demo",
      SIRV_API_BASE_URL: "https://api.test.sirv.com/v2/",
    });
    expect(cfg.baseUrl).toBe("https://api.test.sirv.com/v2");
    expect(cfg.accountAlias).toBe("demo");
  });
});

describe("unsubstituted .mcpb placeholders", () => {
  // Claude Desktop passes `${user_config.x}` through verbatim when an optional
  // install field is left blank. Taken literally it leaked into every built URL
  // as https://${user_config.account_alias}.sirv.com/...
  it("treats a leftover placeholder as an unset alias", () => {
    const config = loadConfig({
      SIRV_CLIENT_ID: "id",
      SIRV_CLIENT_SECRET: "secret",
      SIRV_ACCOUNT_ALIAS: "${user_config.account_alias}",
    });
    expect(config.accountAlias).toBeUndefined();
  });

  it("falls back to the default API base when that is a placeholder too", () => {
    const config = loadConfig({
      SIRV_CLIENT_ID: "id",
      SIRV_CLIENT_SECRET: "secret",
      SIRV_API_BASE_URL: "${user_config.api_base}",
    });
    expect(config.baseUrl).toBe("https://api.sirv.com/v2");
  });

  it("still rejects a placeholder standing in for a required credential", () => {
    expect(() =>
      loadConfig({ SIRV_CLIENT_ID: "${user_config.client_id}", SIRV_CLIENT_SECRET: "secret" }),
    ).toThrow(/SIRV_CLIENT_ID/);
  });

  it("keeps a real alias that merely looks similar", () => {
    const config = loadConfig({
      SIRV_CLIENT_ID: "id",
      SIRV_CLIENT_SECRET: "secret",
      SIRV_ACCOUNT_ALIAS: "my-account",
    });
    expect(config.accountAlias).toBe("my-account");
  });
});

describe("JWT secret", () => {
  it("is read from the environment", () => {
    const config = loadConfig({
      SIRV_CLIENT_ID: "id",
      SIRV_CLIENT_SECRET: "secret",
      SIRV_JWT_SECRET: " folder-key ",
    });
    expect(config.jwtSecret).toBe("folder-key");
  });

  // The extension setting is optional, and a blank optional setting arrives as
  // the raw template.
  it("is absent when the extension setting was left blank", () => {
    const config = loadConfig({
      SIRV_CLIENT_ID: "id",
      SIRV_CLIENT_SECRET: "secret",
      SIRV_JWT_SECRET: "${user_config.jwt_secret}",
    });
    expect(config.jwtSecret).toBeUndefined();
  });
});
