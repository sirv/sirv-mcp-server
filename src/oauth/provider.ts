import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Request, RequestHandler, Response } from "express";
import { TokenManager } from "../auth.js";
import type { SirvConfig } from "../config.js";
import { SirvApiError } from "../errors.js";
import { logger, registerSecret } from "../logger.js";
import { renderConsentPage, renderErrorPage } from "./consent.js";
import { type Sealer, type SirvCredentials, randomId } from "./crypto.js";
import type { OAuthStore } from "./store.js";

/** Where the connect form posts back to, when the server is mounted at the root. */
export const DEFAULT_CONSENT_PATH = "/authorize/consent";

const PENDING_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 60 * 1000;
const ACCESS_TTL_SEC = 60 * 60;
const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
const DEFAULT_SCOPES = ["sirv:read", "sirv:write"];

export interface SirvOAuthProviderOptions {
  store: OAuthStore;
  sealer: Sealer;
  /** Sirv REST base, used to verify the credentials the user submits. */
  apiBaseUrl: string;
  /**
   * Absolute path the connect form posts to. Carries the deployment's base path
   * when the server is mounted under one (e.g. /sirv-mcp/authorize/consent).
   */
  consentPath?: string;
}

/**
 * A self-contained OAuth 2.1 authorization server that fronts Sirv API client
 * credentials. Remote MCP clients (ChatGPT, Claude web) only speak OAuth, but
 * Sirv issues clientId/clientSecret pairs from its dashboard - so the connect
 * step collects that pair once, verifies it against Sirv, and exchanges it for
 * standard OAuth tokens that this server can later unseal.
 *
 * This is deliberately swappable: when Sirv ships a real authorization server,
 * AUTH_MODE=proxy replaces this class with the SDK's ProxyOAuthServerProvider
 * and nothing else in the codebase changes.
 */
export class SirvOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: OAuthRegisteredClientsStore;
  private readonly consentPath: string;

  constructor(private readonly options: SirvOAuthProviderOptions) {
    this.consentPath = options.consentPath ?? DEFAULT_CONSENT_PATH;
    const store = options.store;
    this.clientsStore = {
      getClient: (clientId: string) => store.getClient(clientId),
      // Dynamic Client Registration: ChatGPT and Claude both register themselves
      // on first connect, so there is no manual client provisioning step.
      registerClient: async (
        client: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">,
      ) => {
        const full = client as OAuthClientInformationFull;
        await store.saveClient(full);
        logger.info("Registered OAuth client", {
          clientId: full.client_id,
          name: full.client_name,
        });
        return full;
      },
    };
  }

  /**
   * Step 1 of the flow: park the request and show the connect form. The actual
   * redirect back to the MCP client happens in consentHandler() once we have
   * verified credentials - an authorization code must never be minted before
   * we know the credentials work.
   */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    const pendingId = randomId(24);
    await this.options.store.savePending(pendingId, {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      scopes: params.scopes,
      resource: params.resource?.href,
      expiresAt: Date.now() + PENDING_TTL_MS,
    });

    res
      .set("Cache-Control", "no-store")
      .type("html")
      .send(
        renderConsentPage({
          pendingId,
          clientName: client.client_name ?? "An MCP client",
          action: this.consentPath,
        }),
      );
  }

  /**
   * Express handler for the connect form. Verifies the submitted Sirv
   * credentials by actually issuing a Sirv token, then mints the authorization
   * code and redirects back to the MCP client.
   */
  consentHandler(): RequestHandler {
    return async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const pendingId = str(body.pending_id);
      const clientId = str(body.client_id)?.trim();
      const clientSecret = str(body.client_secret)?.trim();
      const accountAlias = str(body.account_alias)?.trim() || undefined;
      const jwtSecret = str(body.jwt_secret)?.trim() || undefined;

      const pending = pendingId ? await this.options.store.takePending(pendingId) : undefined;
      if (!pending) {
        res
          .status(400)
          .type("html")
          .send(
            renderErrorPage(
              "This connect link has expired",
              "Close this window and start the connection again from your MCP client.",
            ),
          );
        return;
      }

      const client = await this.options.store.getClient(pending.clientId);
      const clientName = client?.client_name ?? "An MCP client";

      const rerender = async (error: string) => {
        // Put the request back so the user can correct a typo without
        // restarting the whole OAuth dance.
        await this.options.store.savePending(pendingId as string, pending);
        res
          .status(400)
          .type("html")
          .send(
            renderConsentPage({
              pendingId: pendingId as string,
              clientName,
              action: this.consentPath,
              error,
              clientId,
              accountAlias,
            }),
          );
      };

      if (!clientId || !clientSecret) {
        await rerender("Enter both the Client ID and the Client secret.");
        return;
      }

      const credentials: SirvCredentials = { clientId, clientSecret, accountAlias, jwtSecret };
      const verification = await this.verifyCredentials(credentials);
      if (!verification.ok) {
        await rerender(verification.message);
        return;
      }

      const code = randomId();
      await this.options.store.saveCode(code, {
        clientId: pending.clientId,
        redirectUri: pending.redirectUri,
        codeChallenge: pending.codeChallenge,
        sealedCredentials: this.options.sealer.seal(credentials),
        scopes: pending.scopes?.length ? pending.scopes : DEFAULT_SCOPES,
        resource: pending.resource,
        expiresAt: Date.now() + CODE_TTL_MS,
      });

      const redirect = new URL(pending.redirectUri);
      redirect.searchParams.set("code", code);
      if (pending.state !== undefined) redirect.searchParams.set("state", pending.state);
      logger.info("Authorized Sirv credentials for OAuth client", { clientId: pending.clientId });
      res.redirect(302, redirect.href);
    };
  }

  async challengeForAuthorizationCode(
    _client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    const record = await this.options.store.peekCode(authorizationCode);
    if (!record) throw new InvalidGrantError("Authorization code is invalid or expired.");
    return record.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    // Single-use: the code is gone whether or not the rest of this succeeds.
    const record = await this.options.store.takeCode(authorizationCode);
    if (!record) throw new InvalidGrantError("Authorization code is invalid or expired.");
    if (record.clientId !== client.client_id) {
      throw new InvalidGrantError("Authorization code was issued to a different client.");
    }
    if (redirectUri !== undefined && redirectUri !== record.redirectUri) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request.");
    }

    return this.issueTokens({
      clientId: client.client_id,
      sealedCredentials: record.sealedCredentials,
      scopes: record.scopes,
      resource: record.resource,
      grantId: randomId(16),
    });
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
  ): Promise<OAuthTokens> {
    const record = await this.options.store.getRefreshToken(refreshToken);
    if (!record) throw new InvalidGrantError("Refresh token is invalid or expired.");
    if (record.clientId !== client.client_id) {
      throw new InvalidGrantError("Refresh token was issued to a different client.");
    }
    // Narrowing only: a refresh must never widen the granted scope set.
    const granted = scopes?.length
      ? scopes.filter((scope) => record.scopes.includes(scope))
      : record.scopes;
    if (scopes?.length && granted.length !== scopes.length) {
      throw new InvalidRequestError("Requested scope exceeds the original grant.");
    }

    // Rotate: the old grant's tokens are revoked as the new pair is issued.
    // The store decides which concurrent refresh consumed the old pair.
    if (!(await this.options.store.revokeGrant(record.grantId))) {
      throw new InvalidGrantError("Refresh token is invalid or expired.");
    }
    return this.issueTokens({
      clientId: client.client_id,
      sealedCredentials: record.sealedCredentials,
      scopes: granted,
      resource: record.resource,
      grantId: randomId(16),
    });
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    // Must be InvalidTokenError, not InvalidGrantError: only that one makes the
    // bearer middleware answer 401 + WWW-Authenticate, which is the signal that
    // tells a client to refresh or reconnect. Anything else reads as a client
    // bug and the connection just dies.
    const record = await this.options.store.getAccessToken(token);
    if (!record) throw new InvalidTokenError("Access token is invalid or expired.");

    let credentials: SirvCredentials;
    try {
      credentials = this.options.sealer.unseal(record.sealedCredentials);
    } catch {
      // Almost always a rotated SIRV_MCP_TOKEN_SECRET. Nothing the client can
      // do but reconnect, so surface it as an invalid token rather than a 500.
      throw new InvalidTokenError("Stored credentials could not be decrypted. Please reconnect.");
    }

    // Make sure these never appear in a log line if something later stringifies them.
    registerSecret(credentials.clientId);
    registerSecret(credentials.clientSecret);
    registerSecret(credentials.jwtSecret);

    return {
      token,
      clientId: record.clientId,
      scopes: record.scopes,
      expiresAt: Math.floor(record.expiresAt / 1000),
      resource: record.resource ? new URL(record.resource) : undefined,
      extra: { sirv: credentials },
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    const record =
      (await this.options.store.getAccessToken(request.token)) ??
      (await this.options.store.getRefreshToken(request.token));
    // Per RFC 7009 an unknown token is not an error.
    if (!record) return;
    if (record.clientId !== client.client_id) {
      throw new InvalidGrantError("Token was issued to a different client.");
    }
    await this.options.store.revokeGrant(record.grantId);
  }

  private async issueTokens(grant: {
    clientId: string;
    sealedCredentials: string;
    scopes: string[];
    resource?: string;
    grantId: string;
  }): Promise<OAuthTokens> {
    const accessToken = randomId();
    const refreshToken = randomId();
    const now = Date.now();

    await this.options.store.saveAccessToken(accessToken, {
      ...grant,
      expiresAt: now + ACCESS_TTL_SEC * 1000,
    });
    await this.options.store.saveRefreshToken(refreshToken, {
      ...grant,
      expiresAt: now + REFRESH_TTL_SEC * 1000,
    });

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SEC,
      refresh_token: refreshToken,
      scope: grant.scopes.join(" "),
    };
  }

  /**
   * Prove the submitted credentials work before we store them, so a typo fails
   * on the connect screen instead of on every later tool call.
   */
  private async verifyCredentials(
    credentials: SirvCredentials,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const config: SirvConfig = {
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      accountAlias: credentials.accountAlias,
      baseUrl: this.options.apiBaseUrl,
    };
    try {
      await new TokenManager(config).getToken();
      return { ok: true };
    } catch (error) {
      logger.warn("Could not verify Sirv credentials during OAuth connect", {
        message: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        message:
          error instanceof SirvApiError && error.payload.code === "AUTH_FAILED"
            ? "Sirv rejected these credentials. Check the Client ID and secret in the Sirv app under Settings > API access."
            : "Sirv sign-in is temporarily unavailable. Try again shortly.",
      };
    }
  }
}

/** Read the Sirv credentials that verifyAccessToken() attached to the request. */
export function credentialsFromAuth(auth: AuthInfo | undefined): SirvCredentials | undefined {
  const sirv = auth?.extra?.sirv as SirvCredentials | undefined;
  return sirv?.clientId && sirv.clientSecret ? sirv : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
