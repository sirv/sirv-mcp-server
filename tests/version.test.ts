import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "../src/server.js";

const root = join(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));

/**
 * The version lives in these places and they must never drift:
 *
 * - package.json     - what npm publishes
 * - manifest.json    - what the .mcpb extension declares, and the ONLY signal
 *                      Claude Desktop uses to decide an install is an update.
 *                      Ship new code under an unchanged version and the app can
 *                      keep serving the old extension.
 * - SERVER_VERSION   - what MCP clients see in initialize -> serverInfo
 * - .cursor-plugin/plugin.json - what the Cursor Marketplace lists
 */
describe("version", () => {
  const pkg = read("package.json");
  const manifest = read("manifest.json");

  it("is identical in package.json, manifest.json and SERVER_VERSION", () => {
    expect(manifest.version).toBe(pkg.version);
    expect(SERVER_VERSION).toBe(pkg.version);
  });

  it("is the same in the Cursor plugin manifest", () => {
    expect(read(".cursor-plugin/plugin.json").version).toBe(pkg.version);
  });

  it("is a plain semver triple", () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

// What the Cursor Marketplace reads from this repository. Format:
// https://cursor.com/docs/reference/plugins
describe("Cursor plugin", () => {
  const plugin = read(".cursor-plugin/plugin.json");
  const pkg = read("package.json");

  it("has a valid name and the manifest fields the listing shows", () => {
    // Lowercase kebab-case, starting and ending with a letter or digit.
    expect(plugin.name).toMatch(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/);
    expect(plugin.description.length).toBeGreaterThan(20);
    expect(plugin.author).toEqual({ name: "Sirv" });
    expect(plugin.license).toBe(pkg.license);
    expect(plugin.repository).toBe("https://github.com/sirv/sirv-mcp-server");
    // The documentation link is the help article, never a personal repository.
    expect(plugin.homepage).toBe("https://sirv.com/help/articles/sirv-mcp-server/");
  });

  it("uses only relative paths that exist in the repository", () => {
    expect(plugin.logo).not.toMatch(/^\/|\.\./);
    expect(existsSync(join(root, plugin.logo))).toBe(true);
    expect(existsSync(join(root, "LICENSE"))).toBe(true);
  });

  // mcp.json at the plugin root is what Cursor discovers. It must hold the
  // hosted server only: no command to run and no credentials.
  it("points Cursor at the hosted server and nothing else", () => {
    expect(read("mcp.json")).toEqual({
      mcpServers: { sirv: { url: "https://tools.sirv.com/sirv-mcp/mcp" } },
    });
  });
});
