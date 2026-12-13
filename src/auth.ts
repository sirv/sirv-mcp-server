import type { SirvConfig } from "./config.js";
import {
  SirvApiError,
  credentialsRejected,
  describeHttpError,
  isTimeout,
  networkError,
  timeoutError,
} from "./errors.js";
import { logger, registerSecret } from "./logger.js";

const TOKEN_TIMEOUT_MS = 10_000;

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

  /** A late 401 for an old bearer must not evict its replacement. */
  invalidate(rejectedToken: string): void {
    if (this.token !== rejectedToken) return;
    this.token = undefined;
    this.expiresAt = 0;
  }

  private async fetchToken(): Promise<string> {
    let res: Response;
    try {
      res = await fetch(`${this.config.baseUrl}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: this.config.clientId,
          clientSecret: this.config.clientSecret,
        }),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      });
    } catch (error) {
      throw isTimeout(error)
        ? timeoutError("issuing an access token", TOKEN_TIMEOUT_MS)
        : networkError(error);
    }

    // A wrong key is the user's to fix, so it must not surface as an internal
    // error: it gets its own code and says where the credentials live.
    if (res.status === 401 || res.status === 403) throw credentialsRejected(res.status);
    if (!res.ok) {
      throw new SirvApiError(res.status, describeHttpError(res.status, await safeText(res)));
    }

    const data = (await res.json().catch(() => undefined)) as TokenResponse | undefined;
    if (
      typeof data?.token !== "string" ||
      !data.token.trim() ||
      !Number.isFinite(data.expiresIn) ||
      data.expiresIn <= 0
    ) {
      throw new SirvApiError(502, {
        code: "BAD_TOKEN_RESPONSE",
        message: "Sirv answered the sign-in request with something that is not an access token.",
        hint: "This is a problem on the Sirv side. Retry shortly.",
      });
    }

    registerSecret(data.token);
    this.token = data.token;
    // Refresh 60s early; clamp so a tiny expiresIn can't make us refresh forever.
    this.expiresAt = Date.now() + Math.min(data.expiresIn, Math.max(data.expiresIn - 60, 5)) * 1000;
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
