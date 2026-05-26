import { ConfigError, type SirvConfig, loadConfig } from "./config.js";
import { logger } from "./logger.js";
import { createServer } from "./server.js";
import { startHttp } from "./transports/http.js";
import { startStdio } from "./transports/stdio.js";

async function main(): Promise<void> {
  const transport = (process.env.SIRV_MCP_TRANSPORT ?? "stdio").toLowerCase();

  if (transport === "http" || transport === "sse") {
    // Credentials are supplied per-request via headers (or env as fallback),
    // so we do not load config at startup here.
    const port = Number(process.env.PORT ?? 3000);
    await startHttp(port);
    return;
  }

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

  const server = createServer(config);
  await startStdio(server);
}

main().catch((error) => {
  logger.error("Fatal error starting Sirv MCP server", {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
