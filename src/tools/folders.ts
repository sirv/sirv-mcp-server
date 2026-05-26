import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { REQUIRE_CONFIRM, confirm, dirPath } from "../schemas.js";
import { fail, ok } from "./result.js";

export function registerFolderTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_create_folder",
    {
      title: "Create a Sirv folder",
      description: `Create a new empty folder at the given path. Parent folders are created as needed.

USE THIS WHEN: "Create a folder /campaigns/black-friday-2026."
DO NOT USE FOR: uploading files (folders are auto-created on upload anyway).

EXAMPLE PROMPTS: "Make a folder called /campaigns/black-friday-2026.", "Create /aw26/cutout."`,
      inputSchema: { dirname: dirPath },
    },
    async ({ dirname }) => {
      try {
        await client.request("/files/mkdir", { method: "POST", query: { dirname } });
        return ok({ success: true, created: dirname });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_delete_folder",
    {
      title: "Delete a Sirv folder (and contents)",
      description: `Delete a folder and everything inside it. DESTRUCTIVE and irreversible - this runs an async batch delete of all files and sub-folders under the path. The tool refuses to act unless confirm=true; always state exactly which folder will be wiped, get explicit user approval, then call again with confirm=true. To remove a single file, use sirv_delete_file.

USE THIS WHEN: the user wants a whole folder removed and has confirmed.
DO NOT USE FOR: deleting one file (use sirv_delete_file).

EXAMPLE PROMPTS: "Delete the folder /tmp/old-tests." (then confirm).`,
      inputSchema: {
        dirname: dirPath,
        confirm: confirm,
      },
    },
    async ({ dirname, confirm: confirmed }) => {
      if (!confirmed) return fail(REQUIRE_CONFIRM);
      try {
        // Batch delete handles non-empty folders; returns a job id to poll.
        const job = await client.request<{ id?: string }>("/files/batch/delete", {
          method: "POST",
          body: { filenames: [dirname] },
        });
        return ok({
          success: true,
          deleting: dirname,
          jobId: job?.id,
          note: "Batch delete runs asynchronously. Poll GET /files/batch/delete?id=<jobId> for progress (not yet exposed as a tool).",
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_folder_options",
    {
      title: "Get or set Sirv folder options",
      description: `Read a folder's options, or change them. Options: spin scanning (auto-detect 360 spins from numbered frames), spin naming after the folder, and public directory listing. Call with only 'dirname' to read; include any of the boolean fields to update them (and read back the result).

USE THIS WHEN: "Enable 360 spin scanning on /products/sku-1234", "Is public listing on for /aw26?", "Stop naming spins after the folder in /spins".
DO NOT USE FOR: creating/deleting folders (use sirv_create_folder / sirv_delete_folder).

EXAMPLE PROMPTS: "Turn on spin scanning for /products/raw.", "Show the folder options for /aw26."`,
      inputSchema: {
        dirname: dirPath,
        scan_spins: z.boolean().optional().describe("Enable/disable auto spin scanning."),
        name_spins_after_folder: z
          .boolean()
          .optional()
          .describe("Name detected spins after the folder."),
        allow_listing: z.boolean().optional().describe("Allow public directory listing."),
      },
    },
    async ({ dirname, scan_spins, name_spins_after_folder, allow_listing }) => {
      const body: Record<string, boolean> = {};
      if (scan_spins !== undefined) body.scanSpins = scan_spins;
      if (name_spins_after_folder !== undefined)
        body.nameSpinsAfterFolder = name_spins_after_folder;
      if (allow_listing !== undefined) body.allowListing = allow_listing;
      try {
        if (Object.keys(body).length > 0) {
          await client.request("/files/options", {
            method: "POST",
            query: { filename: dirname },
            body,
          });
        }
        const options = await client.request("/files/options", { query: { filename: dirname } });
        return ok({ dirname, updated: Object.keys(body), options });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
