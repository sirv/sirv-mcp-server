import { logger } from "./logger.js";
import { runStdio } from "./transports/stdio.js";

/**
 * Entry point for the Claude Desktop extension (.mcpb) only.
 *
 * Deliberately does NOT reach the HTTP transport: the extension always runs
 * over stdio, and the bundle inlines every dependency it can reach, so pulling
 * in Express and the OAuth authorization server would roughly triple the
 * extension for code it can never execute. The npm entrypoint (src/index.ts)
 * is the one that supports both transports.
 */
runStdio().catch((error) => {
  logger.error("Fatal error starting Sirv MCP server", {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
