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
