/**
 * Logging for the stdio transport. stdout is reserved for JSON-RPC frames, so
 * every diagnostic line MUST go to stderr. We also scrub anything that looks
 * like a Sirv credential before it is written, so secrets can't leak into logs
 * or error output.
 */

const secrets = new Set<string>();

/** Register a value (clientId/clientSecret/token) to be masked everywhere. */
export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 4) secrets.add(value);
}

export function maskSecrets(input: string): string {
  // Find matches in the original input so one replacement cannot break another.
  let hidden: Uint8Array | undefined;
  for (const secret of secrets) {
    for (let i = input.indexOf(secret); i !== -1; i = input.indexOf(secret, i + 1)) {
      hidden ??= new Uint8Array(input.length);
      hidden.fill(1, i, i + secret.length);
    }
  }
  for (const token of input.matchAll(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi)) {
    hidden ??= new Uint8Array(input.length);
    hidden.fill(1, token.index + (token[1]?.length ?? 0), token.index + token[0].length);
  }
  if (!hidden) return input;

  let out = "";
  let end = 0;
  for (let start = hidden.indexOf(1); start !== -1; start = hidden.indexOf(1, end)) {
    out += `${input.slice(end, start)}***`;
    end = hidden.indexOf(0, start);
    if (end === -1) return out;
  }
  return out + input.slice(end);
}

function write(level: string, msg: string, meta?: unknown): void {
  const line = meta === undefined ? msg : `${msg} ${safeStringify(meta)}`;
  process.stderr.write(`[sirv-mcp] ${level}: ${maskSecrets(line)}\n`);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const logger = {
  info: (msg: string, meta?: unknown) => write("info", msg, meta),
  warn: (msg: string, meta?: unknown) => write("warn", msg, meta),
  error: (msg: string, meta?: unknown) => write("error", msg, meta),
};
