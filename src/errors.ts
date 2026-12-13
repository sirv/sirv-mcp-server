export interface SirvError {
  code: string;
  message: string;
  hint?: string;
}

/** Thrown for any failed Sirv call; carries an LLM-actionable shape. */
export class SirvApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: SirvError,
  ) {
    super(payload.message);
    this.name = "SirvApiError";
  }
}

// Written for both ways the server runs: locally the credentials are env vars,
// on the hosted connector they were typed into the connect screen.
const CREDENTIALS_HINT =
  "Check the API client in the Sirv app under Settings > API access. On a local install, update SIRV_CLIENT_ID and SIRV_CLIENT_SECRET; on the hosted connector, disconnect and reconnect the Sirv account.";

/** Sirv refused the Client ID / Client Secret themselves. */
export function credentialsRejected(status: number): SirvApiError {
  return new SirvApiError(status, {
    code: "AUTH_FAILED",
    message: `Sirv rejected the API credentials (HTTP ${status}). The Client ID or Client Secret is wrong, or the API client was deleted or disabled.`,
    hint: CREDENTIALS_HINT,
  });
}

export function timeoutError(what: string, timeoutMs: number): SirvApiError {
  return new SirvApiError(504, {
    code: "TIMEOUT",
    message: `Sirv API did not respond within ${Math.round(timeoutMs / 1000)}s (${what}).`,
    hint: "Sirv may be slow right now. Retry shortly; if the request covers a lot (a long date range, many files), narrow it.",
  });
}

/** The request never got an HTTP answer: DNS, refused connection, dropped socket. */
export function networkError(error: unknown): SirvApiError {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new SirvApiError(502, {
    code: "NETWORK_ERROR",
    message: `Could not reach the Sirv API (${detail}).`,
    hint: "This is a connection problem, not a problem with the request. Retry shortly.",
  });
}

/**
 * True when Sirv answered a job-status request with a 4xx. That is how Sirv
 * reports a job that FAILED: the status endpoint turns the job's own error into
 * HTTP 400 (429 for a ZIP over the plan's size limit). It is an outcome to pass
 * on, unlike a timeout, a network error or a 5xx, after which the job's state
 * really is unknown.
 */
export function isJobFailure(error: unknown): boolean {
  return error instanceof SirvApiError && error.status >= 400 && error.status < 500;
}

/**
 * The progress of an async Sirv job, 0-100.
 *
 * A job record has no "progress" at all until a worker picks the job up, and
 * the first poll usually arrives before that, so a missing value means "not
 * started yet" and is 0. A value that is present and is not a number in range,
 * or an answer that is not a job record at all, is malformed: that returns
 * undefined.
 */
export function jobProgress(job: unknown): number | undefined {
  // The answer has to be a job record at all: an empty body or array is not one.
  if (job === null || typeof job !== "object" || Array.isArray(job)) return undefined;
  const progress = (job as { progress?: unknown }).progress;
  if (progress === undefined) return 0;
  return typeof progress === "number" && progress >= 0 && progress <= 100 ? progress : undefined;
}

export function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

interface SirvErrorBody {
  message?: unknown;
  error?: unknown;
  validationErrors?: Array<{ message?: unknown; params?: { properties?: unknown } }>;
}

/**
 * Turn a non-2xx Sirv response into { code, message, hint }.
 *
 * Sirv's own text is kept, but two things about it are fixed up: some
 * endpoints prefix the message with a literal "undefined: ", and validation
 * failures put the useful part (which field) in a separate validationErrors
 * array that would otherwise be dropped.
 */
export function describeHttpError(status: number, raw: string): SirvError {
  let message = raw;
  try {
    const body = JSON.parse(raw) as SirvErrorBody;
    message = String(body.message ?? body.error ?? raw);
    const details = (body.validationErrors ?? [])
      .map((v) => {
        const fields = Array.isArray(v.params?.properties) ? v.params.properties.join(", ") : "";
        return [v.message, fields].filter(Boolean).join(": ");
      })
      .filter(Boolean);
    if (details.length > 0) message += ` (${details.join("; ")})`;
  } catch {
    // Not JSON: the raw text is the message.
  }
  message = message.replace(/^undefined:\s*/, "").trim();

  return {
    code: status === 401 ? "AUTH_FAILED" : `HTTP_${status}`,
    message: message || `Request failed with status ${status}`,
    hint: HINTS[status],
  };
}

const HINTS: Record<number, string> = {
  400: "Sirv rejected the request as invalid. Check that every path exists and starts with '/', and that the file is the right type for this operation.",
  401: CREDENTIALS_HINT,
  403: "The API client lacks the permission for this action. Check its scopes in the Sirv app under Settings > API access.",
  404: "No file or folder exists at that path on this account. Paths are case-sensitive and start with '/'.",
  429: "Sirv limits each endpoint per hour; the message says when it resets. A retry before then is refused too, and failed attempts extend the wait. If the limit for this endpoint is 0, the account's plan does not include the operation.",
};
