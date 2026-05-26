import { TokenManager } from "./auth.js";
import type { SirvConfig } from "./config.js";
import { logger } from "./logger.js";

export interface SirvError {
  code: string;
  message: string;
  hint?: string;
}

/** Thrown for any non-2xx Sirv response; carries an LLM-actionable shape. */
export class SirvApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: SirvError,
  ) {
    super(payload.message);
    this.name = "SirvApiError";
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON body. Mutually exclusive with rawBody. */
  body?: unknown;
  /** Raw bytes (e.g. file upload). Sent as-is with the given contentType. */
  rawBody?: Uint8Array | Buffer | string;
  /** Content-Type for rawBody. Defaults to application/octet-stream. */
  contentType?: string;
}

/**
 * Thin typed wrapper over the Sirv REST API. Handles token injection, a single
 * retry on 401 (token may have just expired), and normalizes errors into a
 * { code, message, hint } shape. JSON responses are parsed; non-JSON bodies are
 * returned as a string (some endpoints, e.g. /account/limits, are typed loosely).
 */
export class SirvClient {
  private readonly tokens: TokenManager;
  private cdnUrlPromise?: Promise<string | undefined>;

  constructor(private readonly config: SirvConfig) {
    this.tokens = new TokenManager(config);
  }

  async request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
    return this.send<T>(path, opts, false, 0);
  }

  /**
   * Resolve the account's CDN delivery base (e.g. https://demo.sirv.com) for
   * the local URL-builder tools. Fetched once from GET /account and cached.
   * Returns undefined if the call fails (caller falls back to env/override).
   */
  async getCdnUrl(): Promise<string | undefined> {
    if (!this.cdnUrlPromise) {
      this.cdnUrlPromise = this.request<{ cdnURL?: string }>("/account")
        .then((a) => a?.cdnURL?.replace(/\/+$/, ""))
        .catch(() => undefined);
    }
    return this.cdnUrlPromise;
  }

  private async send<T>(
    path: string,
    opts: RequestOptions,
    didAuthRetry: boolean,
    rateLimitAttempt: number,
  ): Promise<T> {
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const token = await this.tokens.getToken();
    const isRaw = opts.rawBody !== undefined;
    const res = await fetch(url, {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": isRaw
          ? (opts.contentType ?? "application/octet-stream")
          : "application/json",
      },
      body: isRaw ? opts.rawBody : opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

    if (res.status === 401 && !didAuthRetry) {
      logger.warn("Got 401 from Sirv; refreshing token and retrying once");
      this.tokens.invalidate();
      return this.send<T>(path, opts, true, rateLimitAttempt);
    }

    if (res.status === 429 && rateLimitAttempt < MAX_RATE_LIMIT_RETRIES) {
      const waitMs = retryAfterMs(res, rateLimitAttempt);
      logger.warn(`Rate limited by Sirv (429); backing off ${waitMs}ms`, {
        attempt: rateLimitAttempt + 1,
      });
      await delay(waitMs);
      return this.send<T>(path, opts, didAuthRetry, rateLimitAttempt + 1);
    }

    if (!res.ok) {
      throw new SirvApiError(res.status, await toSirvError(res));
    }

    return parseBody<T>(res);
  }
}

const MAX_RATE_LIMIT_RETRIES = 3;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Honor Retry-After if present, else exponential backoff (1s, 2s, 4s) + jitter. */
function retryAfterMs(res: Response, attempt: number): number {
  const header = res.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 30_000);
  }
  return 2 ** attempt * 1000 + Math.floor(Math.random() * 250);
}

async function parseBody<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

async function toSirvError(res: Response): Promise<SirvError> {
  let raw = "";
  try {
    raw = await res.text();
  } catch {
    // ignore
  }

  let message = raw;
  try {
    const parsed = JSON.parse(raw);
    message = parsed.message ?? parsed.error ?? raw;
  } catch {
    // raw stays as-is
  }

  const code = `HTTP_${res.status}`;
  let hint: string | undefined;
  switch (res.status) {
    case 401:
      hint = "Authentication failed - check SIRV_CLIENT_ID / SIRV_CLIENT_SECRET.";
      break;
    case 403:
      hint =
        "The API client lacks the scope for this action. Check its permissions in the Sirv dashboard.";
      break;
    case 404:
      hint = "The resource or file path was not found. Verify the path starts with '/'.";
      break;
    case 429:
      hint = "Rate limit hit. Wait and retry; see remaining quota via GET /account/limits.";
      break;
  }

  return { code, message: message || `Request failed with status ${res.status}`, hint };
}
