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
  body?: unknown;
}

/**
 * Thin typed wrapper over the Sirv REST API. Handles token injection, a single
 * retry on 401 (token may have just expired), and normalizes errors into a
 * { code, message, hint } shape. JSON responses are parsed; non-JSON bodies are
 * returned as a string (some endpoints, e.g. /account/limits, are typed loosely).
 */
export class SirvClient {
  private readonly tokens: TokenManager;

  constructor(private readonly config: SirvConfig) {
    this.tokens = new TokenManager(config);
  }

  async request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
    return this.send<T>(path, opts, false);
  }

  private async send<T>(path: string, opts: RequestOptions, isRetry: boolean): Promise<T> {
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const token = await this.tokens.getToken();
    const res = await fetch(url, {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

    if (res.status === 401 && !isRetry) {
      logger.warn("Got 401 from Sirv; refreshing token and retrying once");
      this.tokens.invalidate();
      return this.send<T>(path, opts, true);
    }

    if (!res.ok) {
      throw new SirvApiError(res.status, await toSirvError(res));
    }

    return parseBody<T>(res);
  }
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
      hint = "The API client lacks the scope for this action. Check its permissions in the Sirv dashboard.";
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
