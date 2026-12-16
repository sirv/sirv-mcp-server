import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { CONVERSION_TIMEOUT_MS, SirvApiError, type SirvClient } from "../client.js";
import { dirPath } from "../schemas.js";
import { errorPayload } from "./result.js";

/**
 * Where generated files go: spins, videos and marketplace ZIPs.
 *
 * Sirv's conversion endpoints take no destination and no name. Each writes to
 * a path fixed by its input, and replaces whatever is there without asking.
 * Everything a user can choose (folder, name, replace or keep both) is
 * therefore done here, around the call.
 */

export const DESTINATION = dirPath.optional();
export const OUTPUT_NAME = z
  .string()
  .min(1)
  .max(200)
  .refine((name) => !/[\\/]/.test(name) && name !== "." && name !== "..", {
    message: "Give a file name only, without a folder (destination_folder sets the folder).",
  })
  .optional();
export const OVERWRITE = z
  .boolean()
  .optional()
  .describe(
    "Replace what is already where the output would be saved. Without it nothing is created when something is in the way.",
  );

/** The folder part of an account path ("" for a file in the root). */
export function dirOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}
export function baseOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
export function withExtension(name: string, extension: string): string {
  return name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`;
}

export interface OutputPlan {
  /** Where Sirv writes the file if it is left alone. */
  sirvPath: string;
  folder?: string;
  name?: string;
}

/** Where a file that Sirv wrote at `path` should finally be. */
export function finalPath(plan: OutputPlan, path: string = plan.sirvPath): string {
  const folder = (plan.folder ?? dirOf(path)).replace(/\/+$/, "");
  return `${folder}/${plan.name ?? baseOf(path)}`;
}

export async function pathExists(client: SirvClient, path: string): Promise<boolean> {
  try {
    await client.request("/files/stat", { query: { filename: path } });
    return true;
  } catch (error) {
    if (error instanceof SirvApiError && error.status === 404) return false;
    throw error;
  }
}

/** What is already at the final path, and at the path Sirv itself writes to. */
export async function occupied(client: SirvClient, plan: OutputPlan) {
  const target = finalPath(plan);
  const [atTarget, atSirvPath] = await Promise.all(
    [...new Set([target, plan.sirvPath])].map((path) => pathExists(client, path)),
  );
  return {
    target: atTarget === true,
    sirvPath: target === plan.sirvPath ? atTarget === true : atSirvPath === true,
  };
}

/**
 * A path next to `target` that is free: shoe-2.mp4, shoe-3.mp4... Undefined
 * when none of the first few is, or when it cannot be checked; the refusal it
 * is for must not fail over a suggestion.
 */
export async function freePath(client: SirvClient, target: string): Promise<string | undefined> {
  const extension = posix.extname(target);
  const stem = extension ? target.slice(0, -extension.length) : target;
  try {
    for (let n = 2; n <= 6; n++) {
      const candidate = `${stem}-${n}${extension}`;
      if (!(await pathExists(client, candidate))) return candidate;
    }
  } catch {
    // Fall through: the refusal is still complete without a suggestion.
  }
  return undefined;
}

/**
 * The refusal when the output already exists. The tool cannot ask the user
 * itself: that needs MCP elicitation, which the hosts in use do not offer and
 * the stateless hosted transport cannot carry. So it stops before creating
 * anything and states both ways on, with a free name ready, which is what lets
 * the model put the choice to the user and run the answer.
 */
export function outputExists(existing: string, suggestion: string | undefined) {
  const name = suggestion ? `output_name="${baseOf(suggestion)}"` : "output_name";
  return {
    code: "OUTPUT_EXISTS",
    message: `Nothing was created, so nothing was replaced. ${existing}`,
    hint: `Replacing it or keeping both is the user's choice. overwrite=true replaces it; the old version goes to the Trash. ${name} saves the new one under another name${suggestion ? ", which is free," : ""} and keeps both, as does another destination_folder.`,
  };
}

/** True when Sirv may still be working: it gave no answer, rather than a no. */
export function isUnsettled(error: unknown): boolean {
  return error instanceof SirvApiError && [502, 503, 504].includes(error.status);
}

/**
 * A folder of our own next to `beside`, for outputs whose usual path is taken.
 * Its name is random, so nothing of the user's can be in it.
 */
export function workFolder(beside: string): string {
  return `${dirOf(beside)}/mcp-work-${randomBytes(5).toString("hex")}`;
}

/**
 * Remove the working files and their folder. Deleting on Sirv moves to the
 * Trash, where a copy of a large video would go on taking up space, so the
 * copies are removed from there as well; their random folder makes the path
 * certain. Best effort: the output is already safe, and the folder is only
 * removed once empty, so nothing that could not be moved is lost.
 */
export async function cleanUp(client: SirvClient, folder: string, files: string[]): Promise<void> {
  for (const path of [
    ...files.flatMap((file) => [file, `/.Trash${file}`]),
    `/.Trash${folder}`,
    folder,
  ]) {
    await client
      .request("/files/delete", { method: "POST", query: { filename: path } })
      .catch(() => undefined);
  }
}

export async function move(client: SirvClient, from: string, to: string): Promise<void> {
  await client.request("/files/rename", {
    method: "POST",
    query: { from, to },
    // A folder is moved file by file before Sirv answers.
    timeoutMs: CONVERSION_TIMEOUT_MS,
  });
}

/**
 * Move a folder to the Trash, where Sirv's own deletes put things: the same
 * path under /.Trash. Returns where it went. Deleting it through the API would
 * need batch delete, which not every plan has.
 */
export async function moveToTrash(client: SirvClient, folder: string): Promise<string> {
  const base = `/.Trash${folder}`;
  let target = base;
  for (let n = 1; await pathExists(client, target); n++) target = `${base}.${n}`;
  await move(client, folder, target);
  return target;
}

/**
 * Move a file Sirv has just generated to where the user asked for it. The move
 * is a rename, which creates the folder when it is missing. A file already at
 * the target is replaced and goes to the Trash - hence the checks before it.
 *
 * A failed move is not a failed conversion: the file exists, so say where it
 * is and why it stayed there.
 */
export async function settleOutput(
  client: SirvClient,
  created: string,
  target: string,
  overwrite: boolean,
): Promise<{ path: string; moved?: boolean; note?: string }> {
  if (target === created) return { path: created };
  try {
    // A file may have appeared while Sirv was rendering or exporting.
    if (!overwrite && (await pathExists(client, target))) {
      return {
        path: created,
        moved: false,
        note: `The file was created at ${created}. It was not moved to ${target}, because a file is already there.`,
      };
    }
    await move(client, created, target);
    return { path: target, moved: true, note: `Saved as ${target}.` };
  } catch (error) {
    return {
      path: created,
      moved: false,
      note: `The file was created, but could not be moved to ${target}: ${errorPayload(error).message} It is at ${created}.`,
    };
  }
}
