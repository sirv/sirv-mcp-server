import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { logger } from "../logger.js";
import {
  type AuthorizationCode,
  type OAuthStore,
  type PendingAuthorization,
  type TokenRecord,
  removeGrant,
} from "./store.js";

/**
 * Disk-backed OAuth state.
 *
 * The in-memory store loses every registered client and token when the process
 * restarts, which means an ordinary deploy silently disconnects everyone: the
 * client keeps sending a client_id the server no longer knows and the host just
 * reports "we couldn't connect your account". Persisting fixes that.
 *
 * Contents are already sealed (credentials are AES-256-GCM ciphertext, see
 * crypto.ts) but the file still holds live bearer tokens, so it is written 0600.
 *
 * Single-instance only, like the memory store: several processes would each
 * keep their own copy and clobber each other. A shared backend is still the
 * answer for horizontal scaling - this interface is the seam for it.
 */

interface Persisted {
  version: 1;
  clients: Array<[string, OAuthClientInformationFull]>;
  codes: Array<[string, AuthorizationCode]>;
  accessTokens: Array<[string, TokenRecord]>;
  refreshTokens: Array<[string, TokenRecord]>;
}

export class FileOAuthStore implements OAuthStore {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  // Pending consents are deliberately NOT persisted: they live for minutes and
  // a restart mid-consent is better restarted than resumed.
  private readonly pending = new Map<string, PendingAuthorization>();
  private readonly codes = new Map<string, AuthorizationCode>();
  private readonly accessTokens = new Map<string, TokenRecord>();
  private readonly refreshTokens = new Map<string, TokenRecord>();

  private saveTimer?: NodeJS.Timeout;

  constructor(
    private readonly file: string,
    sweepIntervalMs = 60_000,
  ) {
    this.load();
    const timer = setInterval(() => {
      if (this.sweep()) this.scheduleSave();
    }, sweepIntervalMs);
    timer.unref?.();
  }

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    return this.clients.get(clientId);
  }

  async saveClient(client: OAuthClientInformationFull): Promise<void> {
    this.clients.set(client.client_id, client);
    this.scheduleSave();
  }

  async savePending(id: string, pending: PendingAuthorization): Promise<void> {
    this.pending.set(id, pending);
  }

  async takePending(id: string): Promise<PendingAuthorization | undefined> {
    return take(this.pending, id);
  }

  async saveCode(code: string, record: AuthorizationCode): Promise<void> {
    this.codes.set(code, record);
    this.scheduleSave();
  }

  async peekCode(code: string): Promise<AuthorizationCode | undefined> {
    return live(this.codes.get(code));
  }

  async takeCode(code: string): Promise<AuthorizationCode | undefined> {
    const record = take(this.codes, code);
    this.scheduleSave();
    return record;
  }

  async saveAccessToken(token: string, record: TokenRecord): Promise<void> {
    this.accessTokens.set(token, record);
    this.scheduleSave();
  }

  async getAccessToken(token: string): Promise<TokenRecord | undefined> {
    return live(this.accessTokens.get(token));
  }

  async saveRefreshToken(token: string, record: TokenRecord): Promise<void> {
    this.refreshTokens.set(token, record);
    this.scheduleSave();
  }

  async getRefreshToken(token: string): Promise<TokenRecord | undefined> {
    return live(this.refreshTokens.get(token));
  }

  async revokeGrant(grantId: string): Promise<boolean> {
    const removed = removeGrant(grantId, this.accessTokens, this.refreshTokens);
    if (removed) this.scheduleSave();
    return removed;
  }

  private load(): void {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch {
      return; // First boot.
    }
    try {
      const data = JSON.parse(raw) as Persisted;
      for (const [id, client] of data.clients ?? []) this.clients.set(id, client);
      for (const [code, rec] of data.codes ?? []) this.codes.set(code, rec);
      for (const [t, rec] of data.accessTokens ?? []) this.accessTokens.set(t, rec);
      for (const [t, rec] of data.refreshTokens ?? []) this.refreshTokens.set(t, rec);
      this.sweep();
      logger.info("Loaded OAuth state", {
        clients: this.clients.size,
        accessTokens: this.accessTokens.size,
        refreshTokens: this.refreshTokens.size,
      });
    } catch {
      // A corrupt file must not stop the server booting - worst case everyone
      // reconnects, which is what would have happened without persistence.
      this.clients.clear();
      this.codes.clear();
      this.accessTokens.clear();
      this.refreshTokens.clear();
      // JSON parser errors can include a fragment of the token file.
      logger.warn("Could not parse OAuth state; starting empty");
    }
  }

  /** Coalesce bursts (a token exchange writes three times) into one write. */
  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, 250);
    this.saveTimer.unref?.();
  }

  private save(): void {
    const data: Persisted = {
      version: 1,
      clients: [...this.clients],
      codes: [...this.codes],
      accessTokens: [...this.accessTokens],
      refreshTokens: [...this.refreshTokens],
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      // Write-then-rename so a crash mid-write cannot leave a truncated file.
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (error) {
      logger.error("Could not persist OAuth state", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Drop expired entries. Returns true if anything was removed. */
  private sweep(): boolean {
    const now = Date.now();
    let changed = false;
    for (const map of [this.pending, this.codes, this.accessTokens, this.refreshTokens]) {
      for (const [key, value] of map as Map<string, { expiresAt: number }>) {
        if (value.expiresAt <= now) {
          map.delete(key);
          changed = true;
        }
      }
    }
    return changed;
  }
}

/** Default location, overridable with SIRV_MCP_STATE_DIR. */
export function defaultStatePath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = env.SIRV_MCP_STATE_DIR?.trim();
  return dir ? join(dir, "oauth-state.json") : undefined;
}

function live<T extends { expiresAt: number }>(value: T | undefined): T | undefined {
  if (!value) return undefined;
  return value.expiresAt > Date.now() ? value : undefined;
}

function take<T extends { expiresAt: number }>(map: Map<string, T>, key: string): T | undefined {
  const value = map.get(key);
  map.delete(key);
  return live(value);
}
