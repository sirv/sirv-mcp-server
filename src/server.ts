import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SirvClient } from "./client.js";
import type { SirvConfig } from "./config.js";
import { registerAccountTools } from "./tools/account.js";
import { registerFetchTools } from "./tools/fetch.js";
import { registerFileTools } from "./tools/files.js";
import { registerFolderTools } from "./tools/folders.js";
import { registerSpinVideoTools } from "./tools/spin-video.js";
import { registerUrlBuilderTools } from "./tools/url-builder.js";
import { registerUsageTools } from "./tools/usage.js";
import { registerWidgets } from "./ui/index.js";

export const SERVER_NAME = "sirv-mcp-server";
export const SERVER_VERSION = "0.7.0";

/**
 * Where clients fetch the logo from. Overridable so a self-hosted deployment
 * can serve its own copy instead of pointing at ours.
 */
export const ICON_BASE = (
  process.env.SIRV_MCP_ICON_BASE?.trim() || "https://tools.sirv.com/sirv-mcp/icons"
).replace(/\/+$/, "");

/**
 * One icon, the "S" mark - the same asset the domain serves as its favicon.
 *
 * Deliberately not the wordmark: it is wide, so it shrinks to an illegible
 * smudge in a square tile, and it carries no background, so on a dark surface
 * its dark ink all but vanished in Claude's extension list. The mark is a white
 * rounded tile with a dark letter, which reads at any size on any background
 * and needs no light/dark pair. PNG because the MCP spec only requires clients
 * to support PNG and JPEG.
 */
const ICONS = [
  { src: `${ICON_BASE}/sirv-mark-180.png`, mimeType: "image/png", sizes: ["180x180"] },
];

export interface ServerOptions {
  /**
   * Whether the server runs on the user's own machine and can read their
   * files. True for stdio (desktop extension, npx); false for the hosted HTTP
   * server, where a path like /Users/me/photo.jpg names nothing it can open.
   */
  localFiles?: boolean;
}

/** Build the MCP server and register all Sirv tools against a Sirv client. */
export function createServer(config: SirvConfig, options: ServerOptions = {}): McpServer {
  const localFiles = options.localFiles ?? true;
  const server = new McpServer({
    name: SERVER_NAME,
    title: "Sirv",
    version: SERVER_VERSION,
    websiteUrl: "https://sirv.com",
    icons: ICONS,
  });
  const client = new SirvClient(config);

  registerAccountTools(server, client);
  registerFileTools(server, client, config, { localFiles });
  registerFolderTools(server, client);
  registerUrlBuilderTools(server, client, config);
  registerSpinVideoTools(server, client, config);
  registerUsageTools(server, client);
  registerFetchTools(server, client, { localFiles });

  // Inline UI components for the tools that have one (Apps SDK / MCP Apps).
  registerWidgets(server);

  return server;
}
