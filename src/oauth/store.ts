import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

/**
 * Storage behind the local OAuth authorization server. The default is in-memory,
 * which is correct for a single instance. A multi-instance deployment (several
 * containers behind a load balancer) must supply a shared implementation -
 * Redis, Cloudflare KV, Postgres - otherwise a token minted by one instance is
 * unknown to the next. Everything here is a plain async interface so swapping
 * the backend touches no other file.
 */

/** A consent request parked between rendering the form and the user submitting it. */
export interface PendingAuthorization {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes?: string[];
  resource?: string;
  expiresAt: number;
}

/** An issued authorization code, bound to sealed credentials and a PKCE challenge. */
export interface AuthorizationCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  sealedCredentials: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
}

/** An access or refresh token, bound to the sealed credentials it grants access to. */
export interface TokenRecord {
  clientId: string;
  sealedCredentials: string;
  scopes: string[];
  resource?: string;
  /** Links an access token to the refresh token it was minted alongside. */
  grantId: string;
  expiresAt: number;
}

export interface OAuthStore {
  getClient(clientId: string): Promise<OAuthClientInformationFull | undefined>;
  saveClient(client: OAuthClientInformationFull): Promise<void>;

  savePending(id: string, pending: PendingAuthorization): Promise<void>;
  takePending(id: string): Promise<PendingAuthorization | undefined>;

  saveCode(code: string, record: AuthorizationCode): Promise<void>;
  /** Non-consuming read, used for the PKCE challenge lookup. */
  peekCode(code: string): Promise<AuthorizationCode | undefined>;
  /** Single-use read: the code is invalid after this resolves. */
  takeCode(code: string): Promise<AuthorizationCode | undefined>;

  saveAccessToken(token: string, record: TokenRecord): Promise<void>;
  getAccessToken(token: string): Promise<TokenRecord | undefined>;

  saveRefreshToken(token: string, record: TokenRecord): Promise<void>;
  getRefreshToken(token: string): Promise<TokenRecord | undefined>;

  /** Atomically remove a grant's tokens. Only the first removal returns true. */
  revokeGrant(grantId: string): Promise<boolean>;
}

// Both built-in stores are single-process. No await may split lookup and removal.
export function removeGrant(grantId: string, ...maps: Map<string, TokenRecord>[]): boolean {
  let removed = false;
  for (const map of maps) {
    for (const [token, record] of map) {
      if (record.grantId !== grantId) continue;
      map.delete(token);
      removed = true;
    }
  }
  return removed;
}

interface Expiring {
  expiresAt: number;
}

/**
 * In-memory store with lazy expiry plus a periodic sweep, so a long-running
 * process does not accumulate dead codes and tokens. The sweep timer is
 * unref'd - it must never hold the process open on its own.
 */
export class MemoryOAuthStore implements OAuthStore {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  private readonly pending = new Map<string, PendingAuthorization>();
  private readonly codes = new Map<string, AuthorizationCode>();
  private readonly accessTokens = new Map<string, TokenRecord>();
  private readonly refreshTokens = new Map<string, TokenRecord>();

  constructor(sweepIntervalMs = 60_000) {
    const timer = setInterval(() => this.sweep(), sweepIntervalMs);
    timer.unref?.();
  }

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    return this.clients.get(clientId);
  }

  async saveClient(client: OAuthClientInformationFull): Promise<void> {
    this.clients.set(client.client_id, client);
  }

  async savePending(id: string, pending: PendingAuthorization): Promise<void> {
    this.pending.set(id, pending);
  }

  async takePending(id: string): Promise<PendingAuthorization | undefined> {
    return take(this.pending, id);
  }

  async saveCode(code: string, record: AuthorizationCode): Promise<void> {
    this.codes.set(code, record);
  }

  async peekCode(code: string): Promise<AuthorizationCode | undefined> {
    return live(this.codes.get(code));
  }

  async takeCode(code: string): Promise<AuthorizationCode | undefined> {
    return take(this.codes, code);
  }

  async saveAccessToken(token: string, record: TokenRecord): Promise<void> {
    this.accessTokens.set(token, record);
  }

  async getAccessToken(token: string): Promise<TokenRecord | undefined> {
    return live(this.accessTokens.get(token));
  }

  async saveRefreshToken(token: string, record: TokenRecord): Promise<void> {
    this.refreshTokens.set(token, record);
  }

  async getRefreshToken(token: string): Promise<TokenRecord | undefined> {
    return live(this.refreshTokens.get(token));
  }

  async revokeGrant(grantId: string): Promise<boolean> {
    return removeGrant(grantId, this.accessTokens, this.refreshTokens);
  }

  private sweep(): void {
    const now = Date.now();
    for (const map of [this.pending, this.codes, this.accessTokens, this.refreshTokens]) {
      for (const [key, value] of map as Map<string, Expiring>) {
        if (value.expiresAt <= now) map.delete(key);
      }
    }
  }
}

function live<T extends Expiring>(value: T | undefined): T | undefined {
  if (!value) return undefined;
  return value.expiresAt > Date.now() ? value : undefined;
}

function take<T extends Expiring>(map: Map<string, T>, key: string): T | undefined {
  const value = map.get(key);
  map.delete(key);
  return live(value);
}
