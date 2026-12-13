import { TokenManager } from "./auth.js";
import type { SirvConfig } from "./config.js";
import {
  SirvApiError,
  describeHttpError,
  isTimeout,
  networkError,
  timeoutError,
} from "./errors.js";
import { logger } from "./logger.js";

export { SirvApiError, type SirvError } from "./errors.js";

interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON body. Mutually exclusive with rawBody. */
  body?: unknown;
  /** Raw bytes (e.g. file upload). Sent as-is with the given contentType. */
  rawBody?: Uint8Array | Buffer | string;
  /** Content-Type for rawBody. Defaults to application/octet-stream. */
  contentType?: string;
  /** Abort the call after this many ms. Defaults to DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
}

// Hosted clients (ChatGPT, Claude web) stop waiting for a tool call at some
// point; how long is NOT measured - budgets here assume about 30s. Without a
// cap, one slow Sirv endpoint holds the call open until the host gives up and
// the user sees only a generic timeout, never our error or any partial result.
export const DEFAULT_TIMEOUT_MS = 15_000;

// Converting or exporting a spin is done before Sirv answers, and a large one
// takes well over the default. Cutting those off would report failure for work
// that then completes on Sirv anyway.
export const CONVERSION_TIMEOUT_MS = 60_000;

/**
 * Thin typed wrapper over the Sirv REST API. Handles token injection, a single
 * retry on 401 (token may have just expired), and normalizes errors into a
 * { code, message, hint } shape. JSON responses are parsed; non-JSON bodies are
 * returned as a string (some endpoints, e.g. /account/limits, are typed loosely).
 */
export class SirvClient {
  private readonly tokens: TokenManager;
  private accountPromise?: Promise<{ alias?: string; cdnURL?: string } | undefined>;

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
    return (await this.account())?.cdnURL?.replace(/\/+$/, "");
  }

  /**
   * The account these credentials belong to (e.g. "demo"), or undefined if it
   * cannot be read. Destructive tools name it, because a user with several
   * Sirv accounts cannot otherwise tell which one a connector is acting on.
   */
  async getAccountAlias(): Promise<string | undefined> {
    return (await this.account())?.alias;
  }

  private account() {
    if (!this.accountPromise) {
      this.accountPromise = this.request<{ alias?: string; cdnURL?: string }>("/account").catch(
        () => {
          this.accountPromise = undefined;
          return undefined;
        },
      );
    }
    return this.accountPromise;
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
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let res: Response;
    try {
      res = await fetch(url, {
        method: opts.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": isRaw
            ? (opts.contentType ?? "application/octet-stream")
            : "application/json",
        },
        body: isRaw
          ? opts.rawBody
          : opts.body === undefined
            ? undefined
            : JSON.stringify(opts.body),
        // Covers reading the body too, since it shares the fetch's signal.
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw isTimeout(error) ? timeoutError(path, timeoutMs) : networkError(error);
    }

    if (res.status === 401 && !didAuthRetry) {
      logger.warn("Got 401 from Sirv; retrying once with a fresh token");
      this.tokens.invalidate(token);
      return this.send<T>(path, opts, true, rateLimitAttempt);
    }

    const waitMs = res.status === 429 ? shortRetryAfterMs(res) : undefined;
    if (waitMs !== undefined && rateLimitAttempt < MAX_RATE_LIMIT_RETRIES) {
      logger.warn(`Rate limited by Sirv (429); retrying in ${waitMs}ms as instructed`, {
        attempt: rateLimitAttempt + 1,
      });
      await delay(waitMs);
      return this.send<T>(path, opts, didAuthRetry, rateLimitAttempt + 1);
    }

    try {
      if (!res.ok) {
        throw new SirvApiError(res.status, describeHttpError(res.status, await res.text()));
      }
      return await parseBody<T>(res);
    } catch (error) {
      throw isTimeout(error) ? timeoutError(path, timeoutMs) : error;
    }
  }
}

const MAX_RATE_LIMIT_RETRIES = 3;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Longest wait worth sitting through inside one tool call (see the assumed
// host budget at DEFAULT_TIMEOUT_MS).
const MAX_RETRY_WAIT_MS = 5_000;

/**
 * How long to wait before retrying a 429, or undefined to not retry at all.
 *
 * Sirv's limits are per endpoint per hour, and its 429 says further failed
 * requests lengthen the wait. So a retry is only right when the server itself
 * names a wait short enough to sit through; guessing a backoff just burns the
 * user's quota and, on an endpoint whose limit is 0, can never succeed.
 */
function shortRetryAfterMs(res: Response): number | undefined {
  if (res.headers.get("x-ratelimit-limit")?.trim() === "0") return undefined;
  const raw = res.headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  const ms = seconds * 1000;
  return ms <= MAX_RETRY_WAIT_MS ? ms : undefined;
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
