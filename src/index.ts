import { ConfigError, loadConfig } from "./config.js";
import { logger } from "./logger.js";
import { createServer } from "./server.js";
import { startStdio } from "./transports/stdio.js";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const server = createServer(config);

  // Milestone 1 ships stdio only. HTTP/SSE transport comes later.
  await startStdio(server);
}

main().catch((error) => {
  logger.error("Fatal error starting Sirv MCP server", {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
