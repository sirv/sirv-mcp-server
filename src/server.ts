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
export const SERVER_VERSION = "0.8.21";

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

/**
 * Guidance a host passes to the model along with the tool list. Its one job is
 * the case the tool descriptions cannot reach: a model that is handed a Sirv
 * URL and fetches it with a browser or shell tool instead of looking for a
 * Sirv tool, which loses the inline viewer and shows a click-to-load link.
 */
export const SERVER_INSTRUCTIONS =
  "These tools manage and display media in the user's connected Sirv account (files, folders, images, 360 spins, videos, usage). When the user gives a Sirv address (https://<account>.sirv.com/...), use these tools on it instead of downloading the URL yourself. To show a 360 spin (.spin) call sirv_get_spin_embed_code with the path or the full URL: it displays an interactive viewer. To show or transform an image call sirv_build_image_url. To browse files call sirv_list_folder or sirv_search_files. Sizes come back in bytes: when you state them, use decimal units as Sirv does (1 KB = 1,000 bytes, 1 MB = 1,000,000 bytes), with two decimals (3,610,000 bytes is 3.61 MB), never 1024-based units.";

/**
 * Give every tool its human-readable name in `annotations.title` as well as in
 * the top-level `title`.
 *
 * The MCP spec has both fields. Newer clients read the top-level one, but
 * directory listings (Claude's submission check among them) read
 * `annotations.title` and reject a tool without it. Done here once, on
 * registration, so the two can never disagree and a new tool cannot forget it.
 */
function titleInAnnotations(server: McpServer): void {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  server.registerTool = ((name: string, tool: ToolConfig, handler: unknown) =>
    register(
      name,
      { ...tool, annotations: { title: tool.title, ...tool.annotations } },
      handler,
    )) as typeof server.registerTool;
}

interface ToolConfig {
  title?: string;
  annotations?: Record<string, unknown>;
}

/** Build the MCP server and register all Sirv tools against a Sirv client. */
export function createServer(config: SirvConfig, options: ServerOptions = {}): McpServer {
  const localFiles = options.localFiles ?? true;
  const server = new McpServer(
    {
      name: SERVER_NAME,
      title: "Sirv",
      version: SERVER_VERSION,
      websiteUrl: "https://sirv.com",
      icons: ICONS,
    },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const client = new SirvClient(config);
  titleInAnnotations(server);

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
