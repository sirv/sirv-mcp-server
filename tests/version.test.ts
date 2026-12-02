import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "../src/server.js";

const root = join(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));

/**
 * The version lives in three places and they must never drift:
 *
 * - package.json     - what npm publishes
 * - manifest.json    - what the .mcpb extension declares, and the ONLY signal
 *                      Claude Desktop uses to decide an install is an update.
 *                      Ship new code under an unchanged version and the app can
 *                      keep serving the old extension.
 * - SERVER_VERSION   - what MCP clients see in initialize -> serverInfo
 */
describe("version", () => {
  const pkg = read("package.json");
  const manifest = read("manifest.json");

  it("is identical in package.json, manifest.json and SERVER_VERSION", () => {
    expect(manifest.version).toBe(pkg.version);
    expect(SERVER_VERSION).toBe(pkg.version);
  });

  it("is a plain semver triple", () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
