import { registerSecret } from "./logger.js";

export interface SirvConfig {
  clientId: string;
  clientSecret: string;
  /** Optional account alias, reserved for multi-alias accounts. */
  accountAlias?: string;
  /** API base URL. Overridable for testing; defaults to production. */
  baseUrl: string;
  /**
   * Secret key of the account's JWT-protected folder, for signing URLs. Lives
   * with the connection like the client secret, so it is never typed into a
   * chat.
   */
  jwtSecret?: string;
}

export class ConfigError extends Error {}

/**
 * Read one env var, treating an unsubstituted extension placeholder as absent.
 *
 * Claude Desktop fills the .mcpb manifest's `${user_config.x}` templates from
 * the install form, but when an OPTIONAL field is left blank it passes the raw
 * template through as the value rather than dropping the variable. Taken at
 * face value that produced URLs like `https://${user_config.account_alias}.sirv.com/x.jpg`
 * from every URL-building tool.
 */
function envValue(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value || /^\$\{.*\}$/.test(value)) return undefined;
  return value;
}

/**
 * Read credentials from the environment. Throws a ConfigError with an
 * actionable message if required vars are missing - the stdio entrypoint
 * turns that into a clean stderr message instead of a stack trace.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): SirvConfig {
  const clientId = envValue(env.SIRV_CLIENT_ID);
  const clientSecret = envValue(env.SIRV_CLIENT_SECRET);

  const missing: string[] = [];
  if (!clientId) missing.push("SIRV_CLIENT_ID");
  if (!clientSecret) missing.push("SIRV_CLIENT_SECRET");
  if (missing.length > 0) {
    throw new ConfigError(
      `Missing required environment variable(s): ${missing.join(", ")}. Create an API client in the Sirv app (Settings > API access) and set SIRV_CLIENT_ID and SIRV_CLIENT_SECRET.`,
    );
  }

  const jwtSecret = envValue(env.SIRV_JWT_SECRET);
  registerSecret(clientId);
  registerSecret(clientSecret);
  registerSecret(jwtSecret);

  return {
    clientId: clientId as string,
    clientSecret: clientSecret as string,
    accountAlias: envValue(env.SIRV_ACCOUNT_ALIAS),
    jwtSecret,
    baseUrl: (envValue(env.SIRV_API_BASE_URL) ?? "https://api.sirv.com/v2").replace(/\/+$/, ""),
  };
}
