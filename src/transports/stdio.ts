import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, type SirvConfig, loadConfig } from "../config.js";
import { logger } from "../logger.js";
import { createServer } from "../server.js";

/** Connect the MCP server over stdio (Claude Desktop, Cursor, Windsurf). */
export async function startStdio(server: McpServer): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("Sirv MCP server running on stdio transport");
}

/**
 * Full stdio bootstrap: read credentials from the environment, build the
 * server, connect. Shared by the npm entrypoint and the .mcpb bundle entrypoint
 * so neither has to duplicate the config error handling.
 */
export async function runStdio(): Promise<void> {
  let config: SirvConfig;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  await startStdio(createServer(config));
}
