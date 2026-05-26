import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { filePath } from "../schemas.js";
import { fail, ok } from "./result.js";

export function registerFetchTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_fetch_url",
    {
      title: "Fetch a remote URL into Sirv",
      description: `Pull a file from a remote URL over HTTP and save it into the Sirv account at a destination path. Missing parent folders are created. Use this instead of sirv_upload_file when the source is already a URL - the bytes go straight from the origin to Sirv, not through this server.

USE THIS WHEN: "Fetch and cache https://images.example.com/hero.jpg into /imports/hero.jpg", "Import that image URL into my /assets folder".
DO NOT USE FOR: uploading a local file (use sirv_upload_file) or building a CDN URL for an existing file (use sirv_build_image_url).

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
