import { registerSecret } from "./logger.js";

export interface SirvConfig {
  clientId: string;
  clientSecret: string;
  /** Optional account alias, reserved for multi-alias accounts. */
  accountAlias?: string;
  /** API base URL. Overridable for testing; defaults to production. */
  baseUrl: string;
}

export class ConfigError extends Error {}

/**
 * Read credentials from the environment. Throws a ConfigError with an
 * actionable message if required vars are missing - the stdio entrypoint
 * turns that into a clean stderr message instead of a stack trace.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): SirvConfig {
  const clientId = env.SIRV_CLIENT_ID?.trim();
  const clientSecret = env.SIRV_CLIENT_SECRET?.trim();

  const missing: string[] = [];
  if (!clientId) missing.push("SIRV_CLIENT_ID");
  if (!clientSecret) missing.push("SIRV_CLIENT_SECRET");
  if (missing.length > 0) {
    throw new ConfigError(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        "Create an API client in the Sirv dashboard (Settings -> API) and set " +
        "SIRV_CLIENT_ID and SIRV_CLIENT_SECRET.",
    );
  }

  registerSecret(clientId);
  registerSecret(clientSecret);

  return {
    clientId: clientId as string,
    clientSecret: clientSecret as string,
    accountAlias: env.SIRV_ACCOUNT_ALIAS?.trim() || undefined,
    baseUrl: (env.SIRV_API_BASE_URL?.trim() || "https://api.sirv.com/v2").replace(/\/+$/, ""),
  };
}
