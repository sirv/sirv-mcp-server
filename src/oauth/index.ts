import { ConfigError } from "../config.js";
import { logger } from "../logger.js";
import { createSealer } from "./crypto.js";
import { FileOAuthStore, defaultStatePath } from "./file-store.js";
import { DEFAULT_CONSENT_PATH, SirvOAuthProvider } from "./provider.js";
import { MemoryOAuthStore, type OAuthStore } from "./store.js";

/**
 * Persist OAuth state when a state directory is configured.
 *
 * Without it every restart drops all registered clients and tokens, so a
 * routine deploy disconnects every user - the client keeps presenting a
 * client_id the server has forgotten and the host reports a generic connect
 * failure. Hosted deployments should always set SIRV_MCP_STATE_DIR.
 */
function defaultStore(): OAuthStore {
  const path = defaultStatePath();
  if (path) return new FileOAuthStore(path);
  logger.warn(
    "SIRV_MCP_STATE_DIR is not set - OAuth clients and tokens are kept in memory only, so every restart forces all users to reconnect.",
  );
  return new MemoryOAuthStore();
}

export { DEFAULT_CONSENT_PATH, SirvOAuthProvider, credentialsFromAuth } from "./provider.js";
export { MemoryOAuthStore } from "./store.js";
export type { OAuthStore } from "./store.js";
export type { SirvCredentials } from "./crypto.js";

/**
 * How the hosted HTTP server authenticates callers.
 *
 * - `none`   - credentials come from request headers or the process env. Fine
 *              for local use and single-tenant deployments; ChatGPT and Claude
 *              web cannot use it, because they only speak OAuth.
 * - `oauth`  - this server is its own OAuth 2.1 authorization server and holds
 *              sealed Sirv API credentials (see provider.ts). Ship this now.
 * - `proxy`  - reserved for when Sirv operates a real authorization server;
 *              see docs/oauth.md for the contract it must implement.
 */
export type AuthMode = "none" | "oauth" | "proxy";

export interface AuthConfig {
  mode: AuthMode;
  /**
   * Public URL this server is reachable at. May include a path when the server
   * is mounted under one, e.g. https://tools.sirv.com/sirv-mcp.
   */
  publicUrl: URL;
  /**
   * Path prefix derived from publicUrl: "" at the origin root, otherwise
   * "/sirv-mcp" style with no trailing slash. Every route hangs off this.
   */
  basePath: string;
  tokenSecret: string;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig | undefined {
  const mode = (env.SIRV_MCP_AUTH_MODE?.trim() || "none").toLowerCase() as AuthMode;
  if (mode === "none") return undefined;

  if (mode === "proxy") {
    throw new ConfigError(
      "SIRV_MCP_AUTH_MODE=proxy is not available yet - it activates once Sirv operates its own OAuth authorization server. See docs/oauth.md. Use SIRV_MCP_AUTH_MODE=oauth in the meantime.",
    );
  }
  if (mode !== "oauth") {
    throw new ConfigError(
      `Unknown SIRV_MCP_AUTH_MODE '${mode}'. Valid values: none, oauth (proxy is reserved for the future Sirv authorization server).`,
    );
  }

  const rawUrl = env.SIRV_MCP_PUBLIC_URL?.trim();
  if (!rawUrl) {
    throw new ConfigError(
      "SIRV_MCP_AUTH_MODE=oauth requires SIRV_MCP_PUBLIC_URL - the public HTTPS origin clients reach this server at, e.g. https://tools.sirv.com.",
    );
  }

  let publicUrl: URL;
  try {
    publicUrl = new URL(rawUrl);
  } catch {
    throw new ConfigError(`SIRV_MCP_PUBLIC_URL is not a valid URL: ${rawUrl}`);
  }
  if (publicUrl.protocol !== "https:" && publicUrl.hostname !== "localhost") {
    throw new ConfigError(
      "SIRV_MCP_PUBLIC_URL must use https (http is only allowed for localhost during development).",
    );
  }

  if (publicUrl.search || publicUrl.hash) {
    throw new ConfigError(
      "SIRV_MCP_PUBLIC_URL must not carry a query string or fragment (RFC 8414 forbids it on an issuer).",
    );
  }

  const tokenSecret = env.SIRV_MCP_TOKEN_SECRET?.trim();
  if (!tokenSecret) {
    throw new ConfigError(
      "SIRV_MCP_AUTH_MODE=oauth requires SIRV_MCP_TOKEN_SECRET (>=32 chars) to encrypt stored credentials. Generate one with: openssl rand -hex 32",
    );
  }

  return { mode, publicUrl, basePath: normalizeBasePath(publicUrl.pathname), tokenSecret };
}

/** "/" -> "", "/sirv-mcp/" -> "/sirv-mcp". */
export function normalizeBasePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" || trimmed === "/" ? "" : trimmed;
}

/**
 * Build the authorization-server provider for the configured mode. This is the
 * single swap point for the eventual move to a Sirv-operated OAuth server:
 * return a ProxyOAuthServerProvider here and nothing else needs to change.
 */
export function createAuthProvider(
  auth: AuthConfig,
  apiBaseUrl: string,
  store: OAuthStore = defaultStore(),
): SirvOAuthProvider {
  return new SirvOAuthProvider({
    store,
    sealer: createSealer(auth.tokenSecret),
    apiBaseUrl,
    consentPath: `${auth.basePath}${DEFAULT_CONSENT_PATH}`,
  });
}
