import vm from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatBytes, formatLimit } from "../src/format.js";
import { createServer } from "../src/server.js";
import { BOOTSTRAP_JS } from "../src/ui/shared.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

// Sirv counts sizes in decimal units. Dividing by 1024 anywhere makes the same
// file read "3.4 MB" in one place and "3.61 MB" in another.
describe("formatBytes", () => {
  it("writes sizes as the Sirv app does", () => {
    expect(formatBytes(3_610_000)).toBe("3.61 MB");
    expect(formatBytes(126_150_000)).toBe("126.15 MB");
    expect(formatBytes(500_000_000)).toBe("500 MB");
    expect(formatBytes(50_000_000)).toBe("50 MB");
    expect(formatBytes(1_500)).toBe("1.50 KB");
    expect(formatBytes(912)).toBe("912 B");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999_996)).toBe("1 MB");
  });

  it("gives nothing for a missing or invalid size", () => {
    for (const bad of [undefined, null, "12", Number.NaN, -1]) expect(formatBytes(bad)).toBe("");
  });

  // The widgets have the same function as browser JavaScript. Two copies once
  // drifted apart (1024 in one, 1000 in the other), so hold them together.
  it("agrees with the widgets' formatter on every value", () => {
    const context = vm.createContext({
      window: { addEventListener() {} },
      document: { readyState: "complete", getElementById: () => null, addEventListener() {} },
      setTimeout: () => 0,
    });
    vm.runInContext(BOOTSTRAP_JS, context);
    const values = [0, 1, 999, 1000, 1024, 1500, 14_320, 999_994, 999_996, 3_610_000];
    values.push(126_150_000, 500_000_000, 6_674_000_000, 2.5e12, 7e15, 3e18, -5, Number.NaN);
    for (const value of values) {
      const widget = vm.runInContext(`svBytes(${String(value)})`, context);
      expect(widget, String(value)).toBe(formatBytes(value));
    }
  });
});

describe("formatLimit", () => {
  it("names a binary-defined limit the way the plan does", () => {
    expect(formatLimit(33_554_432)).toBe("32 MB");
    expect(formatLimit(3_145_728)).toBe("3 MB");
    expect(formatLimit(2 * 1024 ** 3)).toBe("2 GB");
  });
  it("uses decimal units for anything that is not an exact binary multiple", () => {
    expect(formatLimit(50_000_000)).toBe("50 MB");
    expect(formatLimit(3_610_000)).toBe("3.61 MB");
    expect(formatLimit(undefined)).toBe("");
  });
});

describe("sizes the server writes itself", () => {
  it("states the account's file size limit as Sirv's plans name it", async () => {
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const path = new URL(String(input)).pathname.replace("/v2", "");
      const body =
        path === "/token"
          ? { token: "tok", expiresIn: 1200 }
          : { alias: "demo", cdnURL: "demo.sirv.com", fileSizeLimit: 33_554_432 };
      return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      });
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };
    await createServer(config).connect(serverSide);
    const mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(clientSide);
    const result = await mcp.callTool({ name: "sirv_get_account_info", arguments: {} });
    const instructions = mcp.getInstructions() ?? "";
    await mcp.close();
    const text = JSON.stringify(result.content);
    // The value a real account returns: 32 x 1024 x 1024. Sirv defines this
    // limit in binary units, so decimal units would say "33.55 MB".
    expect(text).toContain("file size limit 32 MB");
    expect(text).not.toContain("33.55");
    // The model converts the raw byte counts in listings itself.
    expect(instructions).toContain("1 MB = 1,000,000 bytes");
  });
});
