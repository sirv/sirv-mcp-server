import { SirvApiError } from "../client.js";
import { maskSecrets } from "../logger.js";

type ImageBlock = { type: "image"; data: string; mimeType: string };
type ContentBlock = { type: "text"; text: string } | ImageBlock;

interface ToolResult {
  [key: string]: unknown;
  content: ContentBlock[];
  isError?: boolean;
}

/** Wrap a successful payload as MCP text content (pretty JSON). */
export function ok(payload: unknown): ToolResult {
  return { content: [{ type: "text", text: maskSecrets(JSON.stringify(payload, null, 2)) }] };
}

/**
 * Same as ok(), plus structuredContent for hosts that render an inline UI
 * component (see src/ui). The text content is still the full payload, so a host
 * without widget support - and the model itself - loses nothing.
 */
export function okUi(payload: unknown, widgetData: Record<string, unknown>): ToolResult {
  return { ...ok(payload), structuredContent: widgetData };
}

/**
 * Attach a real MCP image block to a result.
 *
 * A markdown image URL in the text is only ever a link - Claude Desktop shows a
 * "Show Image" placeholder the user has to click, since it will not fetch a
 * remote host on its own. An image content block travels through the MCP
 * channel instead and is displayed directly.
 */
export function withImage(result: ToolResult, image: ImageBlock): ToolResult {
  return { ...result, content: [image, ...result.content] };
}

/**
 * Normalize any thrown error into a structured { code, message, hint } result
 * with isError set, so the model gets something actionable instead of a stack
 * trace. Secrets are masked defensively.
 */
export function fail(error: unknown): ToolResult {
  return {
    content: [
      { type: "text", text: maskSecrets(JSON.stringify({ error: errorPayload(error) }, null, 2)) },
    ],
    isError: true,
  };
}

/** The { code, message, hint } shape for any thrown value. */
export function errorPayload(error: unknown): { code: string; message: string; hint?: string } {
  if (error instanceof SirvApiError) return error.payload;
  // Tools also pass a ready-made { code, message, hint } for their own refusals.
  if (isErrorShape(error)) return error;
  return {
    code: "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

function isErrorShape(value: unknown): value is { code: string; message: string; hint?: string } {
  if (typeof value !== "object" || value === null || value instanceof Error) return false;
  const v = value as Record<string, unknown>;
  return typeof v.code === "string" && typeof v.message === "string";
}
