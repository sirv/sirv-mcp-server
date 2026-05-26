import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SirvClient } from "./client.js";
import type { SirvConfig } from "./config.js";
import { registerAccountTools } from "./tools/account.js";

export const SERVER_NAME = "sirv-mcp-server";
export const SERVER_VERSION = "0.1.0";

/** Build the MCP server and register all Sirv tools against a Sirv client. */
export function createServer(config: SirvConfig): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  const client = new SirvClient(config);

  registerAccountTools(server, client);

  return server;
}
