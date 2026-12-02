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
        const result = await client.request("/files/fetch", {
          method: "POST",
          body: [{ url, filename: dest_path }],
        });
        return ok({ fetched: dest_path, from: url, result });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
