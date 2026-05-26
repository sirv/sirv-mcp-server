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
  let out = input;
  for (const secret of secrets) {
    out = out.split(secret).join("***");
  }
  // Belt-and-braces: redact bearer tokens we may not have registered yet.
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, "$1***");
  return out;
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
