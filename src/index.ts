import { logger } from "./logger.js";
import { runStdio } from "./transports/stdio.js";

async function main(): Promise<void> {
  const transport = (process.env.SIRV_MCP_TRANSPORT ?? "stdio").toLowerCase();

  if (transport === "http" || transport === "sse") {
    // Imported lazily so the stdio path never pays for Express or the OAuth
    // stack. Credentials for HTTP come per-request (headers or OAuth token),
    // so there is no config to load at startup here.
    const { startHttp } = await import("./transports/http.js");
    await startHttp(Number(process.env.PORT ?? 3000));
    return;
  }

  await runStdio();
}

main().catch((error) => {
  logger.error("Fatal error starting Sirv MCP server", {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
