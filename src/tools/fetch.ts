import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { DESTRUCTIVE, filePath } from "../schemas.js";
import { fail, ok } from "./result.js";

// The hosted connector has no upload-from-disk tool, so this description is
// where a user asking to upload a local file finds out why and what to do.
const LOCAL_FILE_GUIDANCE = {
  local: {
    intro:
      "Use this instead of sirv_upload_file when the source is already a URL - the bytes go straight from the origin to Sirv, not through this server.",
    notFor: "uploading a local file (use sirv_upload_file)",
  },
  hosted: {
    intro:
      "This is how files are added through this hosted connector: the bytes go straight from the origin to Sirv. The connector runs on Sirv's servers and CANNOT read files from the user's computer, so there is no upload-from-disk tool here.",
    notFor:
      "a file that exists only on the user's computer - say plainly that this hosted connector cannot read local files, and that they can upload it in the Sirv app (https://my.sirv.com) or install the Sirv desktop extension, which can upload from disk",
  },
};

export function registerFetchTools(
  server: McpServer,
  client: SirvClient,
  options: { localFiles: boolean },
): void {
  const guidance = options.localFiles ? LOCAL_FILE_GUIDANCE.local : LOCAL_FILE_GUIDANCE.hosted;
  server.registerTool(
    "sirv_fetch_url",
    {
      title: "Fetch a remote URL into Sirv",
      annotations: { ...DESTRUCTIVE, openWorldHint: true },
      description: `Pull a file from a remote URL over HTTP and save it into the Sirv account at a destination path. Missing parent folders are created. ${guidance.intro}

USE THIS WHEN: "Fetch and cache https://images.example.com/hero.jpg into /imports/hero.jpg", "Import that image URL into my /assets folder".
DO NOT USE FOR: ${guidance.notFor}; or building a CDN URL for an existing file (use sirv_build_image_url).

EXAMPLE PROMPTS: "Fetch https://example.com/photo.jpg into /imports/photo.jpg."`,
      inputSchema: {
        url: z.string().url().describe("Full URL of the remote file to fetch."),
        dest_path: filePath.describe("Destination path on Sirv, e.g. /imports/photo.jpg."),
      },
    },
    async ({ url, dest_path }) => {
      try {
        const result = await client.request<FetchReceipt[]>("/files/fetch", {
          method: "POST",
          body: [{ url, filename: dest_path }],
        });
        const file = Array.isArray(result) && result.length === 1 ? result[0] : undefined;
        const wrongPath = file?.filename !== undefined && file.filename !== dest_path;
        if (file?.success !== true || wrongPath) {
          const reason = wrongPath ? "the receipt names a different file" : fetchFailure(file);
          const retryAfter = wrongPath ? undefined : file?.retryAfter;
          return fail({
            code: "FETCH_FAILED",
            message: `Sirv could not confirm the import to ${dest_path}: ${reason}.`,
            hint: `Check that the source URL is accessible and verify the destination before retrying.${
              retryAfter
                ? ` Sirv keeps this result until ${retryAfter}: a retry before then is not attempted and returns the same answer.`
                : ""
            }`,
          });
        }
        return ok({ fetched: dest_path, from: url, result });
      } catch (error) {
        return fail(error);
      }
    },
  );
}

/** One entry of Sirv's answer to POST /files/fetch. */
interface FetchReceipt {
  filename?: string;
  success?: boolean;
  /** Set only for a rate limit or an error thrown before any attempt. */
  error?: unknown;
  attempted?: boolean;
  /** What happened on each try at the source; the reason lives in the last. */
  attempts?: Array<{ statusCode?: number; error?: unknown }>;
  retryAfter?: string;
}

/**
 * Why an import failed, in words. Sirv answers a failed fetch with HTTP 200
 * and success: false; the cause is in the last entry of "attempts" (the
 * source's status code and an error), not in a top-level "error". Reading only
 * the top level turned every ordinary failure into "missing success status".
 */
function fetchFailure(file: FetchReceipt | undefined): string {
  if (file?.success !== false) return "missing success status";
  const last = Array.isArray(file.attempts) ? file.attempts.at(-1) : undefined;
  const text = [file.error, last?.error]
    .map((error) =>
      typeof error === "string" ? error : (error as { message?: unknown } | null)?.message,
    )
    .find((message): message is string => typeof message === "string" && message.trim() !== "");
  const status =
    typeof last?.statusCode === "number" && Number.isFinite(last.statusCode)
      ? `the source answered HTTP ${last.statusCode}`
      : "";
  return (
    [text?.trim().replace(/\.$/, ""), status].filter(Boolean).join("; ") ||
    "Sirv reported the import as failed and gave no reason"
  );
}
