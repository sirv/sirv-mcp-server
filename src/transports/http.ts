import { authorizationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import { clientRegistrationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/register.js";
import { revocationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/revoke.js";
import { tokenHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/token.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import cors from "cors";
import express, { type Request, type Response } from "express";
import { ConfigError, type SirvConfig, loadConfig } from "../config.js";
import { logger, registerSecret } from "../logger.js";
import {
  type AuthConfig,
  DEFAULT_CONSENT_PATH,
  createAuthProvider,
  credentialsFromAuth,
  loadAuthConfig,
} from "../oauth/index.js";
import { SERVER_VERSION, createServer } from "../server.js";

const MCP_PATH = "/mcp";
const SCOPES = ["sirv:read", "sirv:write"];
const DOCS_URL = "https://sirv.com/help/articles/sirv-mcp-server/";

/**
 * Stateless Streamable HTTP transport for the hosted server (tools.sirv.com).
 *
 * Two authentication modes, chosen with SIRV_MCP_AUTH_MODE:
 *
 * - `none`  - credentials per request via x-sirv-client-id / x-sirv-client-secret
 *             headers, falling back to the process env. Simple, and enough for
 *             single-tenant or scripted use.
 * - `oauth` - full OAuth 2.1 with Dynamic Client Registration, which is what
 *             ChatGPT and Claude web require. Credentials are collected once on
 *             a connect screen and carried inside sealed access tokens.
 *
 * Either way each request gets a fresh MCP server and transport, so tenants can
 * never share a Sirv client.
 */
export async function startHttp(port: number): Promise<void> {
  const auth = loadAuthConfig();
  const app = createHttpApp(auth);
  const base = auth?.basePath ?? "";
  await new Promise<void>((resolve) => {
    app.listen(port, () => {
      logger.info(`Sirv MCP server listening on http://0.0.0.0:${port}${base}${MCP_PATH}`, {
        authMode: auth?.mode ?? "none",
      });
      resolve();
    });
  });
}

export function createHttpApp(auth?: AuthConfig) {
  const base = auth?.basePath ?? "";
  const app = express();

  app.disable("x-powered-by");
  // One reverse proxy in front (nginx). Without this Express ignores
  // X-Forwarded-For, and the SDK's rate limiters throw
  // ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on every request while keying every
  // caller to the same proxy IP. Set the hop count rather than `true`, which
  // would let a client spoof its own address.
  app.set("trust proxy", Number(process.env.SIRV_MCP_TRUST_PROXY ?? 1));
  app.use(cors({ origin: true, exposedHeaders: ["WWW-Authenticate"] }));

  // The logo advertised in serverInfo.icons. Long cache: the files are
  // versioned by name and change about never.
  // Bundled output lives in dist/, so assets/ is one level up - not two.
  app.use(
    `${base}/icons`,
    express.static(new URL("../assets", import.meta.url).pathname, {
      maxAge: "30d",
      immutable: true,
    }),
  );

  // Reports the version too: without it there is no way to tell which build is
  // live short of shelling into the box.
  app.get([`${base}/health`, "/health"], (_req, res) => {
    res.json({
      status: "ok",
      version: SERVER_VERSION,
      authMode: auth?.mode ?? "none",
      basePath: base || "/",
    });
  });

  if (auth) {
    mountOAuth(app, auth);
  } else {
    app.post(MCP_PATH, express.json({ limit: "4mb" }), (req, res) => {
      void handleMcp(req, res, () => configFromRequest(req));
    });
  }

  // Streamable HTTP is POST-only in stateless mode; be explicit rather than 404.
  app.all(`${base}${MCP_PATH}`, (_req, res) => {
    res.set("Allow", "POST").status(405).json(rpcError(-32000, "Method not allowed. Use POST."));
  });

  return app;
}

/**
 * Mount the OAuth 2.1 authorization server.
 *
 * The SDK's mcpAuthRouter is deliberately NOT used here: it hardcodes
 * /authorize, /token, /register and /revoke at the origin root, which on a
 * shared host like tools.sirv.com would claim four generic top-level paths.
 * Composing the same handlers by hand keeps everything under the deployment's
 * base path, leaving only the two /.well-known/ documents at the root - which
 * is exactly what that namespace exists for.
 */
function mountOAuth(app: express.Express, auth: AuthConfig): void {
  const apiBaseUrl = (process.env.SIRV_API_BASE_URL?.trim() || "https://api.sirv.com/v2").replace(
    /\/+$/,
    "",
  );
  const provider = createAuthProvider(auth, apiBaseUrl);
  const base = auth.basePath;
  const origin = auth.publicUrl.origin;
  const abs = (path: string) => `${origin}${base}${path}`;

  const oauthMetadata = {
    issuer: `${origin}${base || "/"}`,
    authorization_endpoint: abs("/authorize"),
    token_endpoint: abs("/token"),
    registration_endpoint: abs("/register"),
    revocation_endpoint: abs("/revoke"),
    service_documentation: DOCS_URL,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
    revocation_endpoint_auth_methods_supported: ["client_secret_post", "none"],
    scopes_supported: SCOPES,
  };

  const resourceMetadata = {
    resource: abs(MCP_PATH),
    authorization_servers: [oauthMetadata.issuer],
    scopes_supported: SCOPES,
    resource_name: "Sirv",
    resource_documentation: DOCS_URL,
  };

  // RFC 9728 / RFC 8414 put both documents at the origin root, with the
  // resource path appended. Discovery is the one thing a base path cannot move.
  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${base}${MCP_PATH}`;
  app.use(
    `/.well-known/oauth-protected-resource${base}${MCP_PATH}`,
    metadataHandler(resourceMetadata),
  );
  app.use(`/.well-known/oauth-authorization-server${base}`, metadataHandler(oauthMetadata));
  if (base) {
    // Belt and braces: clients that predate the RFC 8414 path-insertion rule
    // only ever probe the bare root. Nothing else claims this path.
    app.use("/.well-known/oauth-authorization-server", metadataHandler(oauthMetadata));
  }

  // Registered before /authorize so the nested consent path is not swallowed.
  app.post(
    `${base}${DEFAULT_CONSENT_PATH}`,
    express.urlencoded({ extended: false }),
    provider.consentHandler(),
  );

  app.use(`${base}/authorize`, authorizationHandler({ provider }));
  app.use(`${base}/token`, tokenHandler({ provider }));
  app.use(`${base}/register`, clientRegistrationHandler({ clientsStore: provider.clientsStore }));
  app.use(`${base}/revoke`, revocationHandler({ provider }));

  const requireAuth = requireBearerAuth({ verifier: provider, resourceMetadataUrl });

  app.post(`${base}${MCP_PATH}`, requireAuth, express.json({ limit: "4mb" }), (req, res) => {
    void handleMcp(req, res, () => {
      const credentials = credentialsFromAuth(req.auth);
      if (!credentials) {
        throw new ConfigError("Access token does not carry Sirv credentials. Please reconnect.");
      }
      return {
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
        accountAlias: credentials.accountAlias,
        jwtSecret: credentials.jwtSecret,
        baseUrl: apiBaseUrl,
      };
    });
  });
}

/** Run one JSON-RPC request against a freshly built, single-use MCP server. */
async function handleMcp(
  req: Request,
  res: Response,
  resolveConfig: () => SirvConfig,
): Promise<void> {
  let config: SirvConfig;
  try {
    config = resolveConfig();
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : "Invalid credentials";
    res.status(401).json(rpcError(-32001, message));
    return;
  }

  // Stateless: no session id, fresh server per request.
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = createServer(config, { localFiles: false });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    logger.error("HTTP request handling failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    if (!res.headersSent) {
      res.status(500).json(rpcError(-32603, "Internal error"));
    }
  }
}

function configFromRequest(req: Request): SirvConfig {
  const clientId = header(req, "x-sirv-client-id");
  const clientSecret = header(req, "x-sirv-client-secret");
  const accountAlias = header(req, "x-sirv-account-alias");
  const jwtSecret = header(req, "x-sirv-jwt-secret");

  if (clientId !== undefined || clientSecret !== undefined) {
    if (!clientId?.trim() || !clientSecret?.trim()) {
      throw new ConfigError("Send both X-Sirv-Client-Id and X-Sirv-Client-Secret.");
    }
    registerSecret(clientId);
    registerSecret(clientSecret);
    registerSecret(jwtSecret);
    return {
      clientId,
      clientSecret,
      accountAlias,
      jwtSecret,
      baseUrl: (process.env.SIRV_API_BASE_URL?.trim() || "https://api.sirv.com/v2").replace(
        /\/+$/,
        "",
      ),
    };
  }
  // Fall back to env for single-tenant hosting.
  return loadConfig();
}

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function rpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}
