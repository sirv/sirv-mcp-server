import type { SirvConfig } from "./config.js";
import { logger, registerSecret } from "./logger.js";

interface TokenResponse {
  token: string;
  expiresIn: number;
  scope?: string[];
}

/**
 * Manages the Sirv bearer token: fetches it from POST /token, caches it, and
 * refreshes proactively before expiry. Sirv tokens last ~20 min; we refresh
 * 60s early to avoid using one that dies mid-request. Concurrent callers share
 * a single in-flight refresh.
 */
export class TokenManager {
  private token?: string;
  private expiresAt = 0;
  private inflight?: Promise<string>;

  constructor(private readonly config: SirvConfig) {}

  async getToken(): Promise<string> {
    const now = Date.now();
    if (this.token && now < this.expiresAt) return this.token;
    if (this.inflight) return this.inflight;

    this.inflight = this.fetchToken().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  /** Force the next getToken() to re-issue (e.g. after a 401). */
  invalidate(): void {
    this.token = undefined;
    this.expiresAt = 0;
  }

  private async fetchToken(): Promise<string> {
    const res = await fetch(`${this.config.baseUrl}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: this.config.clientId,
        clientSecret: this.config.clientSecret,
      }),
    });

    if (!res.ok) {
      const detail = await safeText(res);
      throw new Error(
        `Failed to obtain Sirv token (HTTP ${res.status}). ` +
          `Check SIRV_CLIENT_ID/SIRV_CLIENT_SECRET. ${detail}`,
      );
    }

    const data = (await res.json()) as TokenResponse;
    if (!data.token || typeof data.expiresIn !== "number") {
      throw new Error("Unexpected /token response shape from Sirv.");
    }

    registerSecret(data.token);
    this.token = data.token;
    // Refresh 60s early; clamp so a tiny expiresIn can't make us refresh forever.
    this.expiresAt = Date.now() + Math.max(data.expiresIn - 60, 5) * 1000;
    logger.info("Issued Sirv bearer token", { expiresIn: data.expiresIn, scope: data.scope });
    return this.token;
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return "";
  }
}
