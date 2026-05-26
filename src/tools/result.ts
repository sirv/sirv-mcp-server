import { SirvApiError } from "../client.js";
import { maskSecrets } from "../logger.js";

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

/** Wrap a successful payload as MCP text content (pretty JSON). */
export function ok(payload: unknown): ToolResult {
  return { content: [{ type: "text", text: maskSecrets(JSON.stringify(payload, null, 2)) }] };
}

/**
 * Normalize any thrown error into a structured { code, message, hint } result
 * with isError set, so the model gets something actionable instead of a stack
 * trace. Secrets are masked defensively.
 */
export function fail(error: unknown): ToolResult {
  let payload: { code: string; message: string; hint?: string };
  if (error instanceof SirvApiError) {
    payload = error.payload;
  } else {
    payload = {
      code: "INTERNAL_ERROR",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    content: [{ type: "text", text: maskSecrets(JSON.stringify({ error: payload }, null, 2)) }],
    isError: true,
  };
}
