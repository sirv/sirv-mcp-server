import { setTimeout as sleep } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SirvApiError, type SirvClient } from "../client.js";
import { isJobFailure, jobProgress } from "../errors.js";
import {
  ADDITIVE,
  DESTRUCTIVE,
  TRASH_NOTE,
  confirm,
  confirmationRequired,
  dirPath,
} from "../schemas.js";
import { errorPayload, fail, ok } from "./result.js";

export function registerFolderTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_create_folder",
    {
      title: "Create a Sirv folder",
      annotations: ADDITIVE,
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
      annotations: DESTRUCTIVE,
      description: `Delete a folder and everything inside it. ${TRASH_NOTE}

The deletion has two steps. Called without confirm, the tool deletes nothing and answers with the folder and the Sirv account it would act on. Called with confirm=true, it deletes.

The result is the verified outcome rather than an acknowledgement: success is true only once the folder is confirmed gone. Otherwise the result states what happened instead - still in progress, partly done, or refused - with the number of files and folders removed.

USE THIS WHEN: the user wants a whole folder removed.
DO NOT USE FOR: deleting one file (use sirv_delete_file).

EXAMPLE PROMPTS: "Delete the folder /tmp/old-tests."`,
      inputSchema: {
        dirname: dirPath,
        confirm: confirm,
      },
    },
    async ({ dirname, confirm: confirmed }) => {
      const account = await client.getAccountAlias();
      if (!confirmed) {
        return fail(
          confirmationRequired(`the folder ${dirname} and everything inside it`, account),
        );
      }
      try {
        return ok(await deleteFolder(client, dirname, account));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_folder_options",
    {
      title: "Get or set Sirv folder options",
      annotations: ADDITIVE,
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
      const updated = Object.keys(body);
      if (updated.length) {
        try {
          await client.request("/files/options", {
            method: "POST",
            query: { filename: dirname },
            body,
          });
        } catch (error) {
          return fail(error);
        }
      }
      try {
        const options = await client.request("/files/options", { query: { filename: dirname } });
        return ok({ dirname, updated, options });
      } catch (error) {
        if (!updated.length) return fail(error);
        return ok({ dirname, updated, optionsError: errorPayload(error) });
      }
    },
  );
}

// A batch delete job is polled this many times, this far apart. Together with
// the calls around it that stays inside the ~30s we assume a hosted client
// allows a tool (unmeasured; see DEFAULT_TIMEOUT_MS in client.ts).
const DELETE_POLLS = 8;
const DELETE_POLL_MS = 2000;

interface BatchDeleteJob {
  progress: number;
  result?: { skipped?: string[]; notfound?: number; deleted?: { files?: number; dirs?: number } };
}

/**
 * This account's hourly allowance for batch deletes, or undefined when it
 * cannot be read. 0 means the plan does not include the operation at all.
 * Asked only after a refusal, so it must never throw or hide the refusal.
 */
async function batchDeleteLimit(client: SirvClient): Promise<number | undefined> {
  try {
    let limits = await client.request<unknown>("/account/limits");
    // The API docs type this body as a string; accept JSON arriving as text.
    if (typeof limits === "string") limits = JSON.parse(limits);
    return limitFor(limits, "rest:post:files:batch:delete");
  } catch {
    return undefined;
  }
}

/**
 * Find one endpoint's limit. The key is looked up both as a single property
 * ("rest:post:files:batch:delete") and as a path of nested objects
 * (rest > post > files > batch > delete), so either layout is understood.
 */
export function limitFor(limits: unknown, key: string): number | undefined {
  const limitOf = (node: unknown) => {
    const limit = (node as { limit?: unknown } | null | undefined)?.limit;
    return typeof limit === "number" ? limit : undefined;
  };
  const top = limits as Record<string, unknown> | null | undefined;
  const flat = limitOf(top?.[key]);
  if (flat !== undefined) return flat;
  let node: unknown = top;
  for (const part of key.split(":")) node = (node as Record<string, unknown> | null)?.[part];
  return limitOf(node);
}

/**
 * Delete a folder and report what actually happened.
 *
 * Sirv has two delete endpoints and neither is enough alone. /files/delete is
 * immediate but only takes a file or an EMPTY folder. /files/batch/delete takes
 * a tree but is an async job, and some plans do not include it at all (its
 * hourly limit is 0, so every call is a 429). Starting the job and returning
 * told users a folder was deleted when nothing had happened.
 */
async function deleteFolder(client: SirvClient, dirname: string, account: string | undefined) {
  const where = account ? ` on the Sirv account "${account}"` : "";
  const exists = async () => {
    try {
      const entry = await client.request<{ isDirectory?: boolean }>("/files/stat", {
        query: { filename: dirname },
      });
      if (typeof entry?.isDirectory !== "boolean") {
        throw new SirvApiError(502, {
          code: "FOLDER_STATUS_UNKNOWN",
          message: "Sirv did not return a file or folder status.",
        });
      }
      return entry;
    } catch (error) {
      if (error instanceof SirvApiError && error.status === 404) return undefined;
      throw error;
    }
  };
  const isEmpty = async () => {
    const listing = await client.request<{ contents?: unknown[]; continuation?: string }>(
      "/files/readdir",
      {
        query: { dirname },
      },
    );
    if (!Array.isArray(listing?.contents) || (!listing.contents.length && listing.continuation)) {
      throw new SirvApiError(502, {
        code: "FOLDER_LISTING_INCOMPLETE",
        message:
          "Sirv did not confirm whether this folder is empty. Check its contents before retrying.",
      });
    }
    return listing.contents.length === 0;
  };
  const removeEmpty = () =>
    client.request("/files/delete", { method: "POST", query: { filename: dirname } });

  const found = await exists();
  if (!found) {
    throw new SirvApiError(404, {
      code: "FOLDER_NOT_FOUND",
      message: `There is no folder ${dirname}${where}. Nothing was deleted.`,
      hint: "Check the path with sirv_list_folder, and that this is the account the user means.",
    });
  }
  if (!found.isDirectory) {
    throw new SirvApiError(400, {
      code: "NOT_A_FOLDER",
      message: `${dirname} is a file, not a folder. Nothing was deleted.`,
      hint: "Use sirv_delete_file for a single file.",
    });
  }

  // Only a 404 proves absence. After a write, distinguish a failed check
  // from a failed operation so the caller does not repeat it blindly.
  const verify = async (afterBatch: boolean) => {
    try {
      let current = await exists();
      if (afterBatch && current?.isDirectory && (await isEmpty())) {
        await removeEmpty();
        current = await exists();
      }
      if (!current) return { success: true, verifiedGone: true, deleted: dirname };
      return {
        success: false,
        verifiedGone: false,
        note: current.isDirectory
          ? `The folder ${dirname} still exists${where}.`
          : `A file now exists at ${dirname}${where}. It was left in place.`,
      };
    } catch (error) {
      return {
        success: false,
        verifiedGone: false,
        verificationError: errorPayload(error),
        note: `Could not verify deletion of ${dirname}${where}. Check the folder before retrying.`,
      };
    }
  };

  if (await isEmpty()) {
    await removeEmpty();
    return { account, filesDeleted: 0, ...(await verify(false)) };
  }

  let job: { id?: string };
  try {
    job = await client.request<{ id?: string }>("/files/batch/delete", {
      method: "POST",
      body: { filenames: [dirname] },
    });
  } catch (error) {
    if (error instanceof SirvApiError && error.status === 429) {
      // Sirv answers both cases with the same "stop sending requests until ...
      // then try again" text. On a plan whose limit is 0 that advice is wrong:
      // waiting changes nothing, so say what is actually the matter.
      if ((await batchDeleteLimit(client)) === 0) {
        throw new SirvApiError(429, {
          code: "BATCH_DELETE_NOT_IN_PLAN",
          message: `Nothing was deleted. The folder ${dirname}${where} has files in it, and deleting a folder together with its contents (batch delete) is not included in this account's Sirv plan.`,
          hint: "Waiting or retrying does not help: the plan has no batch delete. Two things do work: deleting the files one at a time with sirv_delete_file and then removing the empty folder with this tool, or upgrading the Sirv plan.",
        });
      }
      throw new SirvApiError(429, {
        code: "BATCH_DELETE_UNAVAILABLE",
        message: `Nothing was deleted. Sirv refused to delete the non-empty folder ${dirname}${where}: ${error.payload.message}`,
        hint: "Deleting a folder that has contents needs Sirv's batch delete, which is limited per hour. A retry before the time Sirv gives is refused as well. The files can also be deleted one at a time with sirv_delete_file, after which this tool can remove the empty folder.",
      });
    }
    throw error;
  }

  if (typeof job?.id !== "string" || !job.id.trim()) {
    throw new SirvApiError(502, {
      code: "MISSING_JOB_ID",
      message: "Sirv did not return a delete job ID. Check the folder before retrying.",
    });
  }
  const poll = async () => {
    const status = await client.request<BatchDeleteJob>("/files/batch/delete", {
      query: { id: job.id },
    });
    const progress = jobProgress(status);
    if (progress === undefined) {
      throw new SirvApiError(502, {
        code: "INVALID_JOB_STATUS",
        message: "Sirv did not return valid deletion progress.",
      });
    }
    return { ...status, progress };
  };
  let status: BatchDeleteJob;
  try {
    status = await poll();
    for (let i = 1; i < DELETE_POLLS && status.progress < 100; i++) {
      await sleep(DELETE_POLL_MS);
      status = await poll();
    }
  } catch (error) {
    // A 4xx here is Sirv saying the delete job failed. That is an answer, not
    // an unknown: pass it on as the error it is.
    if (isJobFailure(error)) throw error;
    return {
      account,
      jobId: job.id,
      success: false,
      verifiedGone: false,
      status: "unknown",
      verificationError: errorPayload(error),
      note: `Sirv accepted the deletion of ${dirname}${where}, but its status is unknown. Check the folder before retrying.`,
    };
  }

  const outcome = {
    account,
    jobId: job.id,
    filesDeleted: status.result?.deleted?.files,
    foldersDeleted: status.result?.deleted?.dirs,
    skipped: status.result?.skipped?.length ? status.result.skipped : undefined,
  };
  if (status.progress < 100) {
    return {
      success: false,
      status: "in_progress",
      ...outcome,
      progress: status.progress,
      note: `Sirv is still deleting ${dirname}${where}; it is not confirmed deleted yet. sirv_list_folder shows whether it has gone.`,
    };
  }

  const verification = await verify(true);
  return {
    ...outcome,
    ...verification,
    recovery: verification.verifiedGone ? TRASH_NOTE : undefined,
  };
}
