import { setTimeout as sleep } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { filePath } from "../schemas.js";
import { fail, ok } from "./result.js";

export function registerAiFetchTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_ai_remove_background",
    {
      title: "AI: remove image background",
      description: `Remove the background from an image using Sirv's AI. Runs as an async job; this tool starts it and polls briefly for completion, returning the result (or the job id if it is still processing). By default it writes a new file and leaves the original untouched - pass overwrite=true to replace the original.

USE THIS WHEN: "Remove the background from /products/shoe-01.jpg", "Cut out the subject in /aw26/raw/jacket.jpg".
DO NOT USE FOR: replacing a background with a new scene, upscaling, or generating alt text - those are not available in the Sirv REST API yet.

EXAMPLE PROMPTS: "Remove the background from /products/shoe-01.jpg.", "Make a transparent-background PNG of /hero.jpg."`,
      inputSchema: {
        filename: filePath.describe("Path to the image on Sirv."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Overwrite the original instead of creating a new file (default false)."),
        format: z
          .enum(["png", "jpg", "original"])
          .optional()
          .describe("Output format (default original)."),
        wait: z
          .boolean()
          .optional()
          .describe("Poll for the result before returning (default true)."),
      },
    },
    async ({ filename, overwrite, format, wait }) => {
      try {
        const started = await client.request<{ id?: string }>("/files/removeBackground", {
          method: "POST",
          body: { filename, overwrite, ...(format ? { format } : {}) },
        });
        const id = started?.id;
        if (!id || wait === false) {
          return ok({ jobId: id, status: "processing", filename });
        }
        // Poll briefly: up to ~30s.
        for (let i = 0; i < 15; i++) {
          await sleep(2000);
          const job = await client.request<{ progress?: number }>("/files/removeBackground", {
            query: { id },
          });
          if (typeof job?.progress === "number" && job.progress >= 100) {
            return ok({ jobId: id, status: "completed", filename, result: job });
          }
        }
        return ok({
          jobId: id,
          status: "processing",
          filename,
          note: "Still processing after 30s. Background removal continues server-side.",
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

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
