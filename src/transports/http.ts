import {
  type IncomingMessage,
  type ServerResponse,
  createServer as createHttpServer,
} from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ConfigError, type SirvConfig, loadConfig } from "../config.js";
import { logger, registerSecret } from "../logger.js";
import { createServer } from "../server.js";

/**
 * Stateless Streamable HTTP transport for the hosted server (e.g. mcp.sirv.com).
 * Credentials are taken per-request from headers (x-sirv-client-id /
 * x-sirv-client-secret), falling back to the process env for single-tenant
 * deployments. Each request gets a fresh MCP server + transport so tenants
 * never share a Sirv client.
 */
export async function startHttp(port: number): Promise<void> {
  const httpServer = createHttpServer((req, res) => {
    void handle(req, res);
  });

  httpServer.listen(port, () => {
    logger.info(`Sirv MCP server listening on http://0.0.0.0:${port}/mcp`);
  });
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }

  if (req.url !== "/mcp") {
    res.writeHead(404).end();
    return;
  }

  let config: SirvConfig;
  try {
    config = configFromRequest(req);
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : "Invalid credentials";
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }));
    return;
  }

  const body = await readJson(req);
  // Stateless: no session id, fresh server per request.
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = createServer(config);
  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    logger.error("HTTP request handling failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal error" },
          id: null,
        }),
      );
    }
  }
}

function configFromRequest(req: IncomingMessage): SirvConfig {
  const clientId = header(req, "x-sirv-client-id");
  const clientSecret = header(req, "x-sirv-client-secret");
  const accountAlias = header(req, "x-sirv-account-alias");

  if (clientId && clientSecret) {
    registerSecret(clientId);
    registerSecret(clientSecret);
    return {
      clientId,
      clientSecret,
      accountAlias,
      baseUrl: (process.env.SIRV_API_BASE_URL?.trim() || "https://api.sirv.com/v2").replace(
        /\/+$/,
        "",
      ),
    };
  }
  // Fall back to env for single-tenant hosting.
  return loadConfig();
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(undefined);
      }
    });
    req.on("error", () => resolve(undefined));
  });
}
