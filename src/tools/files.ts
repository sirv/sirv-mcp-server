import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { REQUIRE_CONFIRM, confirm, filePath } from "../schemas.js";
import { fail, ok } from "./result.js";

const CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  pdf: "application/pdf",
};

function guessContentType(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

export function registerFileTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_search_files",
    {
      title: "Search Sirv files",
      description: `Search the Sirv account for files and folders using a Lucene-style query string. This is the right tool for any "find / show me all files that match X" request, including filters by filename, extension, folder, content type, size, created/modified date, tags, title, description and product metadata.

USE THIS WHEN:
- The user wants to find files across the account by some criteria ("all PNGs tagged 'hero' uploaded last week", "everything in /tmp older than 30 days").
- You need a list of matching paths before a bulk operation (move/tag/delete/background-removal).

DO NOT USE FOR:
- Listing the immediate contents of one known folder (use sirv_list_folder - cheaper, ordered, no query needed).
- Reading metadata of a single known file (use sirv_get_file_info).

QUERY SYNTAX (Lucene): field:value, AND/OR/NOT, ranges with [now-30d TO now], negation with a leading '-'. Searchable fields include: filename, dirname, extension, basename, ctime, mtime, size, contentType, isDirectory, meta.tags, meta.title, meta.description, meta.product.id/name/brand/category1/category2, meta.width, meta.height, meta.format, meta.duration, EXIF/IPTC/XMP fields.

EXAMPLE PROMPTS THAT SHOULD TRIGGER THIS:
- "Find all PNGs uploaded last week tagged 'hero'." -> query: extension:.png AND meta.tags:hero AND ctime:[now-7d TO now]
- "Which files in /products are larger than 5 MB?" -> query: dirname:\\/products AND size:[5242880 TO *]

Returns up to 1000 results per call (use 'from'/'size' to page). For very large result sets, the scroll API exists but is not yet exposed as a tool.`,
      inputSchema: {
        query: z
          .string()
          .describe(
            "Lucene-style query, e.g. `extension:.jpg AND mtime:[now-30d TO now] AND -dirname:\\/.Trash`. Escape leading slashes in paths as \\/.",
          ),
        from: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Offset of the first result (pagination)."),
        size: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe("Max results to return (1-1000, default 100)."),
        sort: z
          .record(z.enum(["asc", "desc"]))
          .optional()
          .describe('Sort order, e.g. {"filename.raw":"asc"} or {"mtime":"desc"}.'),
      },
    },
    async ({ query, from, size, sort }) => {
      try {
        const result = await client.request("/files/search", {
          method: "POST",
          body: { query, from, size: size ?? 100, sort },
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_list_folder",
    {
      title: "List Sirv folder contents",
      description: `List the immediate contents (files and sub-folders) of one folder on Sirv. Returns filename, content type, size, modified time and whether each entry is a directory. Paginated at 100 entries per page via a continuation token.

USE THIS WHEN:
- The user names a specific folder and wants to see what is in it ("show me everything in /aw26").
- You need to browse the folder tree one level at a time.

DO NOT USE FOR:
- Searching across the whole account by criteria (use sirv_search_files).
- Reading one file's full metadata (use sirv_get_file_info).

EXAMPLE PROMPTS: "Show me everything in the /aw26 folder.", "What's inside /products/raw?"`,
      inputSchema: {
        dirname: z
          .string()
          .min(1)
          .describe("Absolute folder path, e.g. /aw26 (defaults to '/' for the root)."),
        continuation: z
          .string()
          .optional()
          .describe("Continuation token from a previous call, to fetch the next page."),
      },
    },
    async ({ dirname, continuation }) => {
      try {
        const result = await client.request("/files/readdir", {
          query: { dirname, continuation },
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_get_file_info",
    {
      title: "Get Sirv file info & metadata",
      description: `Get full information about a single known file: size, content type, created/modified time, plus its metadata (tags, title, description, product fields, approval). Use when the user references one specific file by path.

USE THIS WHEN:
- "What metadata is on /products/shoe-01.jpg?", "How big is /hero.jpg and when was it modified?"

DO NOT USE FOR:
- Finding files (use sirv_search_files) or listing a folder (use sirv_list_folder).

EXAMPLE PROMPTS: "What metadata is set on /products/shoe-01.jpg?", "Show details for /aw26/jacket-blue.jpg."`,
      inputSchema: {
        filename: filePath,
        include_meta: z
          .boolean()
          .optional()
          .describe("Also fetch tags/title/description/product metadata (default true)."),
      },
    },
    async ({ filename, include_meta }) => {
      try {
        const stat = await client.request("/files/stat", { query: { filename } });
        let meta: unknown;
        if (include_meta !== false) {
          try {
            meta = await client.request("/files/meta", { query: { filename } });
          } catch {
            meta = null;
          }
        }
        return ok({ filename, stat, meta });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_upload_file",
    {
      title: "Upload a local file to Sirv",
      description: `Upload a single local file (from a path on the machine running this server) to a destination path in the Sirv account. Missing parent folders are created automatically. Use for images, videos and other assets. To pull a file from a remote URL instead, use sirv_fetch_url.

USE THIS WHEN:
- The user wants to upload a file they have locally ("upload ~/Desktop/shoe.jpg to /aw26/raw/shoe.jpg").

DO NOT USE FOR:
- Importing a file from a public/remote URL (use sirv_fetch_url - it doesn't tunnel bytes through this server).
- Building a transformation URL of an already-uploaded image (use sirv_build_image_url).

EXAMPLE PROMPTS: "Upload ~/photos/hero.jpg into /aw26/raw/.", "Put /tmp/demo.mp4 in my Sirv /videos folder."`,
      inputSchema: {
        local_path: z
          .string()
          .min(1)
          .describe("Path to the file on the local machine, e.g. /Users/me/photo.jpg."),
        dest_path: filePath.describe(
          "Destination path on Sirv, starting with '/'. If it ends with '/', the local filename is appended.",
        ),
      },
    },
    async ({ local_path, dest_path }) => {
      try {
        const data = await readFile(local_path);
        const filename = dest_path.endsWith("/") ? dest_path + basename(local_path) : dest_path;
        await client.request("/files/upload", {
          method: "POST",
          query: { filename },
          rawBody: data,
          contentType: guessContentType(filename),
        });
        return ok({ success: true, filename, bytes: data.byteLength });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_move_file",
    {
      title: "Move or rename a Sirv file/folder",
      description: `Move or rename a file or folder within the Sirv account. Renaming and moving are the same operation: provide the current path ('from') and the new path ('to'). Works for both files and folders.

USE THIS WHEN:
- "Rename /a/old.jpg to /a/new.jpg", "Move /tmp/x.jpg to /archive/x.jpg".

DO NOT USE FOR:
- Duplicating a file while keeping the original (use sirv_copy_file).

EXAMPLE PROMPTS: "Move /tmp/report.pdf into /archive/.", "Rename /aw26/jaket.jpg to /aw26/jacket.jpg."`,
      inputSchema: {
        from: filePath.describe("Current path."),
        to: filePath.describe("New path."),
      },
    },
    async ({ from, to }) => {
      try {
        await client.request("/files/rename", { method: "POST", query: { from, to } });
        return ok({ success: true, from, to });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_copy_file",
    {
      title: "Copy a Sirv file",
      description: `Copy a single file to a new path, keeping the original in place.

USE THIS WHEN: "Duplicate /a/x.jpg to /b/x.jpg", "Make a copy of /hero.jpg as /hero-backup.jpg".
DO NOT USE FOR: moving/renaming (use sirv_move_file).

EXAMPLE PROMPTS: "Copy /products/shoe-01.jpg to /products/shoe-01-backup.jpg."`,
      inputSchema: {
        from: filePath.describe("Source file path."),
        to: filePath.describe("Destination file path."),
      },
    },
    async ({ from, to }) => {
      try {
        await client.request("/files/copy", { method: "POST", query: { from, to } });
        return ok({ success: true, from, to });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_delete_file",
    {
      title: "Delete a Sirv file",
      description: `Permanently delete a single file (or an empty folder). DESTRUCTIVE - this cannot be undone. The tool refuses to act unless confirm=true, so always describe what will be deleted, get the user's explicit approval, then call again with confirm=true. For deleting a folder and all its contents, use sirv_delete_folder.

USE THIS WHEN: the user clearly wants one specific file removed and has confirmed.
DO NOT USE FOR: deleting many files at once, or non-empty folders (use sirv_delete_folder).

EXAMPLE PROMPTS: "Delete /tmp/old-draft.png" (then confirm).`,
      inputSchema: {
        filename: filePath,
        confirm: confirm,
      },
    },
    async ({ filename, confirm: confirmed }) => {
      if (!confirmed) return fail(REQUIRE_CONFIRM);
      try {
        await client.request("/files/delete", { method: "POST", query: { filename } });
        return ok({ success: true, deleted: filename });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_set_file_meta",
    {
      title: "Set Sirv file metadata",
      description: `Set or update metadata on a file in a single call: tags (keywords), title, description (also used as image alt text), and product fields (id, name, brand, categories). Only the fields you pass are changed. Tags passed here REPLACE the existing tag set for the file.

USE THIS WHEN:
- "Tag /aw26/x.jpg with autumn and menswear", "Set the alt text / description on /hero.jpg", "Give /shoe.jpg the title 'Blue Runner' and brand 'Acme'".

DO NOT USE FOR:
- Reading current metadata (use sirv_get_file_info).

EXAMPLE PROMPTS: "Add tags 'autumn' and 'menswear' to /aw26/jacket.jpg.", "Set alt text 'Blue lake at dawn' on /hero.jpg."`,
      inputSchema: {
        filename: filePath,
        tags: z
          .array(z.string())
          .optional()
          .describe("Full set of meta tags (replaces existing tags)."),
        title: z.string().max(256).optional().describe("Title metadata."),
        description: z
          .string()
          .max(1024)
          .optional()
          .describe("Description metadata. For images this is used as the alt text."),
        product: z
          .object({
            id: z.string().optional(),
            name: z.string().optional(),
            brand: z.string().optional(),
            category1: z.string().optional(),
            category2: z.string().optional(),
          })
          .optional()
          .describe("Product metadata fields."),
      },
    },
    async ({ filename, tags, title, description, product }) => {
      const body: Record<string, unknown> = {};
      if (tags !== undefined) body.tags = tags;
      if (title !== undefined) body.title = title;
      if (description !== undefined) body.description = description;
      if (product !== undefined) body.product = product;
      if (Object.keys(body).length === 0) {
        return fail({ code: "NO_FIELDS", message: "Provide at least one metadata field to set." });
      }
      try {
        await client.request("/files/meta", { method: "POST", query: { filename }, body });
        return ok({ success: true, filename, set: Object.keys(body) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_zip_files",
    {
      title: "Zip Sirv files into a downloadable archive",
      description: `Create a ZIP archive from a list of files and/or folders in the account and get a download URL. Runs as an async job; this tool starts it and polls briefly for the result.

USE THIS WHEN: "Zip up everything in /aw26/final and give me a download link", "Bundle these three images into a zip".
DO NOT USE FOR: downloading a single file, or deleting files (use sirv_delete_file / sirv_delete_folder).

EXAMPLE PROMPTS: "Create a zip of /aw26/hero.jpg and /aw26/jacket.jpg.", "Zip the folder /campaigns/bf2026."`,
      inputSchema: {
        filenames: z
          .array(filePath)
          .min(1)
          .describe("Absolute paths of files and/or folders to include in the archive."),
        zip_filename: z
          .string()
          .optional()
          .describe("Optional name/path for the resulting .zip file."),
      },
    },
    async ({ filenames, zip_filename }) => {
      try {
        const started = await client.request<{ id?: string }>("/files/zip", {
          method: "POST",
          body: { filenames, ...(zip_filename ? { zipFilename: zip_filename } : {}) },
        });
        const id = started?.id;
        if (!id) return ok({ status: "processing", note: "No job id returned." });
        for (let i = 0; i < 15; i++) {
          await sleep(2000);
          const job = await client.request<{ progress?: number; result?: unknown }>("/files/zip", {
            query: { id },
          });
          if (typeof job?.progress === "number" && job.progress >= 100) {
            return ok({ status: "completed", jobId: id, result: job.result });
          }
        }
        return ok({ status: "processing", jobId: id, note: "Still zipping after 30s." });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_get_signed_url",
    {
      title: "Get a JWT-protected (signed) Sirv URL",
      description: `Generate a time-limited, signed URL token for a file in a JWT-protected folder. Use to grant temporary access to a private file. Requires JWT folder protection to already be enabled on the account and the matching JWT secret key.

USE THIS WHEN: "Give me a signed link to /private/contract.pdf that expires in 1 hour."
DO NOT USE FOR: public files (use sirv_build_image_url), or enabling JWT protection (done in the dashboard).

EXAMPLE PROMPTS: "Create a 3600-second signed URL for /private/report.pdf."`,
      inputSchema: {
        filename: filePath,
        key: z.string().min(1).describe("The JWT secret key configured for the protected folder."),
        expires_in: z.number().int().positive().describe("Token lifetime in seconds."),
        alias: z
          .string()
          .optional()
          .describe("Account alias, if the account has multiple aliases."),
      },
    },
    async ({ filename, key, expires_in, alias }) => {
      try {
        const result = await client.request("/files/jwt", {
          method: "POST",
          body: { filename, key, expiresIn: expires_in, ...(alias ? { alias } : {}) },
        });
        return ok({ filename, token: result });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
