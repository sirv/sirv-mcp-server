import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SirvApiError, type SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import { isJobFailure, jobProgress } from "../errors.js";
import {
  ADDITIVE,
  DESTRUCTIVE,
  READ_ONLY,
  TRASH_NOTE,
  confirm,
  confirmationRequired,
  dirPath,
  filePath,
  newFilePath,
} from "../schemas.js";
import { widgetMeta } from "../ui/index.js";
import { galleryFromReaddir, galleryFromSearch } from "../ui/payloads.js";
import { encodePath, resolveCdnBase } from "../url.js";
import { errorPayload, fail, ok, okUi } from "./result.js";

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
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const type = CONTENT_TYPES[ext];
  return typeof type === "string" ? type : "application/octet-stream";
}

const CANNOT_CLEAR_NOTE =
  "A title or description cannot be removed through Sirv's API: it accepts only non-empty text for these two fields, so they were left as they are.";
const CANNOT_CLEAR_HINT =
  "It can be replaced with new text here, or cleared by hand in the Sirv app (open the file and empty the field). An empty string or a space is refused the same way.";

export function registerFileTools(
  server: McpServer,
  client: SirvClient,
  config: SirvConfig,
  options: { localFiles: boolean },
): void {
  // Reading a path only makes sense on the user's own machine. On the hosted
  // server it could never find their file - and would instead read the
  // server's disk on behalf of whoever asked.
  if (options.localFiles) registerUploadTool(server, client);

  server.registerTool(
    "sirv_search_files",
    {
      _meta: widgetMeta("gallery"),
      title: "Search Sirv files",
      annotations: READ_ONLY,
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
- "Which files in /products are larger than 5 MB?" -> query: dirname:\\/products AND size:[5000000 TO *] (size is in bytes; Sirv counts 1 MB as 1,000,000 bytes, not 1,048,576)

Use dirname.raw for the immediate folder and dirname.paths for its whole subtree. Deleted files in /.Trash are EXCLUDED by default - pass include_trash=true to see them.

Returns a compact list: { total, returned, files: [{path, name, isDirectory, size, contentType, mtime}], query }. Up to 100 results per call. Page through the first 1000 matches with from and size. For very large result sets, the scroll API exists but is not yet exposed as a tool.`,
      inputSchema: {
        query: z
          .string()
          .describe(
            "Lucene-style query, e.g. `extension:.jpg AND mtime:[now-30d TO now] AND -dirname.paths:\\/.Trash`. Escape leading slashes in paths as \\/.",
          ),
        from: z
          .number()
          .int()
          .min(0)
          .max(999)
          .optional()
          .describe("Offset of the first result (0-999)."),
        size: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Page size (1-100). Defaults to 100 or the rest of the 1000-result window."),
        sort: z
          .record(z.enum(["asc", "desc"]))
          .optional()
          .describe('Sort order, e.g. {"filename.raw":"asc"} or {"mtime":"desc"}.'),
        include_trash: z
          .boolean()
          .optional()
          .describe(
            "Include files in /.Trash (deleted). Default false - deleted files are hidden, because they are rarely what the user means and they crowd out live results.",
          ),
      },
    },
    async ({ query, from, size, sort, include_trash }) => {
      const remaining = 1000 - (from ?? 0);
      if (size !== undefined && size > remaining) {
        return fail({
          code: "SEARCH_WINDOW_EXCEEDED",
          message: `Only the first 1000 matches are available. Use size <= ${remaining} or narrow the query.`,
        });
      }
      // A slash starts a Lucene regular expression. Leave quoted phrases intact.
      // An exact type is quoted. A wildcard (image/*) cannot be, because a
      // quoted phrase takes * literally, so its slash is escaped instead.
      const normalized = query.replace(
        /"(?:\\.|[^"\\])*"|((?:^|[\s(])[+-]?)contentType:([\w.+*?-]+\/[\w.+*?-]+)(?=$|[\s)])/g,
        (match, prefix, mime) => {
          if (!mime) return match;
          return /[*?]/.test(mime)
            ? `${prefix}contentType:${mime.replace("/", "\\/")}`
            : `${prefix}contentType:"${mime}"`;
        },
      );
      // Match the Trash subtree only. A wildcard also hid products in folders like "Trash cans".
      const effectiveQuery = include_trash
        ? normalized
        : `(${normalized}) AND NOT dirname.paths:\\/.Trash`;
      try {
        const result = await client.request("/files/search", {
          method: "POST",
          body: { query: effectiveQuery, from, size: size ?? Math.min(100, remaining), sort },
        });
        const base = await resolveCdnBase(client, config);
        // An explicit sort request wins; otherwise order alphabetically, since
        // Sirv hands back ties on relevance in no meaningful order.
        const gallery = galleryFromSearch(result, base, query, { sorted: sort === undefined });
        // The raw response is an Elasticsearch envelope - _index, _score,
        // _routing and sort keys on every hit, ~4.5x the useful payload. The
        // model only needs the file facts.
        return okUi(
          {
            total: gallery.total,
            returned: gallery.items.length,
            files: gallery.items,
            query: effectiveQuery,
            ...(include_trash
              ? {}
              : {
                  note: "Deleted files (/.Trash) excluded. Pass include_trash=true to include them.",
                }),
          },
          gallery,
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_list_folder",
    {
      _meta: widgetMeta("gallery"),
      title: "List Sirv folder contents",
      annotations: READ_ONLY,
      description: `List the immediate contents (files and sub-folders) of one folder on Sirv. Returns filename, content type, size, modified time and whether each entry is a directory. Paginated at 100 entries per page via a continuation token.

USE THIS WHEN:
- The user names a specific folder and wants to see what is in it ("show me everything in /aw26").
- You need to browse the folder tree one level at a time.

DO NOT USE FOR:
- Searching across the whole account by criteria (use sirv_search_files).
- Reading one file's full metadata (use sirv_get_file_info).

EXAMPLE PROMPTS: "Show me everything in the /aw26 folder.", "What's inside /products/raw?"`,
      inputSchema: {
        dirname: dirPath
          .default("/")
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
        const base = await resolveCdnBase(client, config);
        return okUi(result, galleryFromReaddir(result, base, dirname));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_get_file_info",
    {
      title: "Get Sirv file info & metadata",
      annotations: READ_ONLY,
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
          } catch (error) {
            return ok({ filename, stat, meta: null, metaError: errorPayload(error) });
          }
        }
        return ok({ filename, stat, meta });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_move_file",
    {
      title: "Move or rename a Sirv file/folder",
      annotations: DESTRUCTIVE,
      description: `Move or rename a file or folder within the Sirv account. Renaming and moving are the same operation: provide the current path ('from') and the new path ('to'). Works for both files and folders.

USE THIS WHEN:
- "Rename /a/old.jpg to /a/new.jpg", "Move /tmp/x.jpg to /archive/x.jpg".

DO NOT USE FOR:
- Duplicating a file while keeping the original (use sirv_copy_file).

EXAMPLE PROMPTS: "Move /tmp/report.pdf into /archive/.", "Rename /aw26/jaket.jpg to /aw26/jacket.jpg."`,
      inputSchema: {
        from: filePath.describe("Current path."),
        to: newFilePath().describe("New path."),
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
      annotations: DESTRUCTIVE,
      description: `Copy a single file to a new path, keeping the original in place.

USE THIS WHEN: "Duplicate /a/x.jpg to /b/x.jpg", "Make a copy of /hero.jpg as /hero-backup.jpg".
DO NOT USE FOR: moving/renaming (use sirv_move_file).

EXAMPLE PROMPTS: "Copy /products/shoe-01.jpg to /products/shoe-01-backup.jpg."`,
      inputSchema: {
        from: filePath.describe("Source file path."),
        to: newFilePath().describe("Destination file path."),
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
      annotations: DESTRUCTIVE,
      description: `Delete a single file (or an empty folder). ${TRASH_NOTE}

The deletion has two steps. Called without confirm, the tool deletes nothing and answers with the file and the Sirv account it would act on. Called with confirm=true, it deletes. A folder that has contents is deleted with sirv_delete_folder.

USE THIS WHEN: the user wants one specific file removed.
DO NOT USE FOR: deleting many files at once, or non-empty folders (use sirv_delete_folder).

EXAMPLE PROMPTS: "Delete /tmp/old-draft.png".`,
      inputSchema: {
        filename: filePath,
        confirm: confirm,
      },
    },
    async ({ filename, confirm: confirmed }) => {
      const account = await client.getAccountAlias();
      if (!confirmed) return fail(confirmationRequired(`the file ${filename}`, account));
      try {
        await client.request("/files/delete", { method: "POST", query: { filename } });
        return ok({ success: true, account, deleted: filename, recovery: TRASH_NOTE });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_set_file_meta",
    {
      title: "Set Sirv file metadata",
      annotations: DESTRUCTIVE,
      description: `Set or update metadata on a file in a single call: tags (keywords), title, description (also used as image alt text), and product fields (id, name, brand, categories). Only the fields you pass are changed. Tags passed here REPLACE the existing tag set for the file.

USE THIS WHEN:
- "Tag /aw26/x.jpg with autumn and menswear", "Set the alt text / description on /hero.jpg", "Give /shoe.jpg the title 'Blue Runner' and brand 'Acme'".

CLEARING: tags can be removed (pass the tags to keep, or [] for none). A title or description cannot be removed through Sirv's API, which accepts only non-empty text for them, so an empty or blank value is refused. They can be replaced here, or cleared by hand in the Sirv app.

DO NOT USE FOR:
- Reading current metadata (use sirv_get_file_info).

EXAMPLE PROMPTS: "Add tags 'autumn' and 'menswear' to /aw26/jacket.jpg.", "Set alt text 'Blue lake at dawn' on /hero.jpg."`,
      inputSchema: {
        filename: filePath,
        tags: z
          .array(z.string())
          .optional()
          .describe("Full set of meta tags (replaces existing tags)."),
        title: z
          .string()
          .max(256)
          .optional()
          .describe("Title metadata. Can be replaced but not removed: an empty value is refused."),
        description: z
          .string()
          .max(1024)
          .optional()
          .describe(
            "Description metadata. For images this is used as the alt text. Can be replaced but not removed: an empty value is refused.",
          ),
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
      // Sirv's REST API has no way to remove a title or description: both
      // endpoints reject an empty string with HTTP 400 ("'title' is not
      // allowed to be empty"), and null likewise. Sending it only earns that
      // raw error, so leave the field out and say plainly what is possible.
      // Whitespace counts as empty: the API would store a lone space, which
      // looks cleared and is not.
      const blank = (value: string | undefined) => value !== undefined && value.trim() === "";
      const notCleared = [blank(title) && "title", blank(description) && "description"].filter(
        (name): name is string => Boolean(name),
      );

      const body: Record<string, unknown> = {};
      if (tags !== undefined) body.tags = tags;
      if (title !== undefined && !blank(title)) body.title = title;
      if (description !== undefined && !blank(description)) body.description = description;
      if (product && Object.keys(product).length) body.product = product;
      if (Object.keys(body).length === 0) {
        return fail(
          notCleared.length
            ? {
                code: "CANNOT_CLEAR_META",
                message: `Nothing was changed. ${CANNOT_CLEAR_NOTE}`,
                hint: CANNOT_CLEAR_HINT,
              }
            : { code: "NO_FIELDS", message: "Provide at least one metadata field to set." },
        );
      }
      try {
        await client.request("/files/meta", { method: "POST", query: { filename }, body });
        return ok({
          success: true,
          filename,
          set: Object.keys(body),
          ...(notCleared.length
            ? { not_cleared: notCleared, note: `${CANNOT_CLEAR_NOTE} ${CANNOT_CLEAR_HINT}` }
            : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_zip_files",
    {
      title: "Zip Sirv files into a downloadable archive",
      annotations: ADDITIVE,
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
      let id: string | undefined;
      try {
        const started = await client.request<{ id?: string }>("/files/zip", {
          method: "POST",
          body: { filenames, ...(zip_filename ? { zipFilename: zip_filename } : {}) },
        });
        id = started?.id;
        if (typeof id !== "string" || !id.trim()) {
          return fail({
            code: "ZIP_JOB_UNKNOWN",
            message: "Sirv returned no ZIP job ID. Check the destination before trying again.",
          });
        }
        for (let i = 0; i < 15; i++) {
          await sleep(2000);
          const job = await client.request<{ progress?: number; result?: unknown }>("/files/zip", {
            query: { id },
          });
          const progress = jobProgress(job);
          if (progress === undefined) {
            throw new SirvApiError(502, {
              code: "INVALID_JOB_STATUS",
              message: "Sirv did not return valid ZIP progress.",
            });
          }
          if (progress === 100) {
            const result = job.result;
            const hasOutput =
              typeof result === "string"
                ? result.trim().length > 0
                : result !== null && typeof result === "object" && Object.keys(result).length > 0;
            if (!hasOutput) {
              throw new SirvApiError(502, {
                code: "MISSING_ZIP_RESULT",
                message: "Sirv returned no archive for the finished ZIP job.",
              });
            }
            return ok({ status: "completed", jobId: id, result });
          }
        }
        return ok({ status: "processing", jobId: id, note: "Still zipping after 30s." });
      } catch (error) {
        // A 4xx from the status endpoint is the job's own failure (400, or 429
        // when the archive is over the plan's ZIP size limit): report it as an
        // error. Only a timeout, network error or 5xx leaves the job unknown.
        if (id && !isJobFailure(error))
          return ok({
            status: "unknown",
            jobId: id,
            verificationError: errorPayload(error),
            note: "Sirv accepted the ZIP job but its output could not be confirmed. Check the destination before retrying.",
          });
        return fail(await explainZipFailure(client, filenames, error));
      }
    },
  );

  server.registerTool(
    "sirv_get_signed_url",
    {
      title: "Get a JWT-protected (signed) Sirv URL",
      annotations: READ_ONLY,
      description: `Create a time-limited signed link to a file in a JWT-protected folder, to give someone temporary access to a private file.

JWT protection is a paid-plan Sirv feature that is switched on PER FOLDER (in the Sirv app's domain settings), and each protected folder has its own secret key. This tool signs with the JWT secret saved with this connection - it takes no key, and you must NEVER ask the user to paste a JWT secret into the chat. If no secret is saved, the tool says how to add one.

USE THIS WHEN: "Give me a signed link to /private/contract.pdf that expires in 1 hour."
DO NOT USE FOR: public files (use sirv_build_image_url), or turning JWT protection on for a folder (done in the Sirv app). A signed link only matters for files inside a protected folder; for any other file the plain URL already works.

EXAMPLE PROMPTS: "Create a 3600-second signed URL for /private/report.pdf."`,
      inputSchema: {
        filename: filePath,
        expires_in: z.number().int().positive().describe("How long the link works, in seconds."),
        alias: z
          .string()
          .optional()
          .describe("Account alias, if the account has multiple aliases."),
      },
    },
    async ({ filename, expires_in, alias }) => {
      if (!config.jwtSecret) return fail(JWT_SECRET_MISSING);
      try {
        const result = await client.request<{ url?: string }>("/files/jwt", {
          method: "POST",
          body: {
            filename,
            key: config.jwtSecret,
            expiresIn: expires_in,
            ...(alias ? { alias } : {}),
          },
        });
        // The API appends the JWT to the raw filename, which may itself contain ? or #.
        // Leave already escaped paths and the signed query untouched.
        let url = result?.url;
        if (typeof url !== "string" || !url.trim()) {
          return fail({
            code: "MISSING_SIGNED_URL",
            message: "Sirv did not return a signed link.",
          });
        }
        const jwt = url.lastIndexOf("?jwt=");
        if (jwt > 0 && url.slice(0, jwt).endsWith(filename)) {
          url = url.slice(0, jwt - filename.length) + encodePath(filename) + url.slice(jwt);
        }
        return ok({
          filename,
          url,
          expires_in,
          note: "The link works only while the file's folder has JWT protection with the same secret that is saved with this connection.",
        });
      } catch (error) {
        return fail(error);
      }
    },
  );
}

function registerUploadTool(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_upload_file",
    {
      title: "Upload a local file to Sirv",
      annotations: DESTRUCTIVE,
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
      let data: Buffer;
      try {
        data = await readFile(local_path);
      } catch (error) {
        return fail(unreadableLocalFile(local_path, error));
      }
      try {
        const filename = dest_path.endsWith("/") ? dest_path + basename(local_path) : dest_path;
        await client.request("/files/upload", {
          method: "POST",
          query: { filename },
          rawBody: data,
          contentType: guessContentType(filename),
          // Local (stdio) only, so no hosted time budget applies; size dominates.
          timeoutMs: 120_000,
        });
        return ok({ success: true, filename, bytes: data.byteLength });
      } catch (error) {
        return fail(error);
      }
    },
  );
}

/** A local path that could not be read, said in terms of what the user can fix. */
function unreadableLocalFile(localPath: string, error: unknown) {
  const reason = (error as NodeJS.ErrnoException)?.code;
  if (reason === "ENOENT") {
    return {
      code: "LOCAL_FILE_NOT_FOUND",
      message: `There is no file at ${localPath} on the computer running this server. Nothing was uploaded.`,
      hint: "Use the full absolute path of an existing file (e.g. /Users/me/Desktop/photo.jpg). A file attached to the chat is not on this computer's disk.",
    };
  }
  return {
    code: "LOCAL_FILE_UNREADABLE",
    message: `Could not read ${localPath}${reason ? ` (${reason})` : ""}. Nothing was uploaded.`,
    hint:
      reason === "EISDIR"
        ? "That path is a folder. Upload files one at a time."
        : "Check that the path is a file this program has permission to read.",
  };
}

// Enough to diagnose a typical request without spending the stat quota on a
// very long list.
const ZIP_DIAGNOSE_MAX = 25;

/**
 * Sirv accepts a zip request naming a file that does not exist, then fails the
 * job with only "Supplied data is not valid". Work out which paths are missing
 * so the user is told what to fix.
 */
async function explainZipFailure(client: SirvClient, filenames: string[], error: unknown) {
  if (!(error instanceof SirvApiError) || error.status !== 400) return error;
  const checked = filenames.slice(0, ZIP_DIAGNOSE_MAX);
  const missing: string[] = [];
  // One at a time, in the order given. In parallel the answers arrive in
  // whatever order the connections happen to finish, which made the outcome
  // of this diagnosis depend on timing (and its test fail on some machines).
  for (const filename of checked) {
    try {
      await client.request("/files/stat", { query: { filename } });
    } catch (statError) {
      if (statError instanceof SirvApiError && statError.status === 404) missing.push(filename);
    }
  }
  if (missing.length === 0) return error;
  return new SirvApiError(400, {
    code: "ZIP_SOURCE_NOT_FOUND",
    message: `No archive was created: ${missing.length === 1 ? "this path does" : "these paths do"} not exist on the account: ${missing.sort().join(", ")}.`,
    hint: "Check the paths with sirv_list_folder or sirv_search_files (they are case-sensitive), then try again with only existing files and folders.",
  });
}

// A secret pasted into a chat stays in the chat history, so the tool has no
// parameter for it; this is the only way the user learns where it goes instead.
const JWT_SECRET_MISSING = {
  code: "JWT_SECRET_NOT_CONFIGURED",
  message:
    "No JWT secret is saved with this Sirv connection, so a signed link cannot be created. Nothing was changed.",
  hint: "Do NOT ask the user to paste the secret into the chat. Tell them to add it to the connection instead: on the hosted connector, disconnect and reconnect Sirv and fill in the optional 'JWT secret' field; in the desktop extension, enter it in the extension's settings; on a manual install, set the SIRV_JWT_SECRET environment variable. The secret is the key of the JWT-protected folder, shown where JWT protection is set up for that folder in the Sirv app (a paid-plan feature).",
};
