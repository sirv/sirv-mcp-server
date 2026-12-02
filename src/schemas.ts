import { z } from "zod";

/** A Sirv file path. Must be absolute (start with "/"). */
export const filePath = z
  .string()
  .min(1)
  .refine((p) => p.startsWith("/"), {
    message: "Path must be absolute and start with '/' (e.g. /products/shoe-01.jpg).",
  })
  .describe("Absolute path to the file on Sirv, starting with '/' (e.g. /products/shoe-01.jpg).");

/** A Sirv folder path. Must be absolute (start with "/"). */
export const dirPath = z
  .string()
  .min(1)
  .refine((p) => p.startsWith("/"), {
    message: "Folder path must be absolute and start with '/' (e.g. /campaigns/aw26).",
  })
  .describe("Absolute path to the folder on Sirv, starting with '/' (e.g. /campaigns/aw26).");

/**
 * What deleting means on Sirv, said the same way everywhere. Deletion is not
 * erasure: files move to the account's Trash and stay restorable for a while,
 * so calling it "permanent" or "cannot be undone" would mislead the user.
 */
export const TRASH_NOTE =
  "Deleted files are moved to the account's Trash, not erased. An account Owner or Admin can restore them from the Trash in the Sirv app for a limited time (30 days on most plans); after that they are removed permanently.";

/** Explicit confirmation gate for destructive operations. */
export const confirm = z
  .boolean()
  .optional()
  .describe(
    "Must be set to true to actually perform the deletion. Always confirm with the user first, then call again with confirm=true.",
  );

/**
 * The refusal a destructive tool returns until it is called with confirm=true.
 * It names the account as well as the target: someone with more than one Sirv
 * account has no other way to see which one the connector is about to change.
 */
export function confirmationRequired(what: string, account: string | undefined) {
  const where = account ? ` on the Sirv account "${account}"` : "";
  return {
    code: "CONFIRMATION_REQUIRED",
    message: `Nothing was deleted. This would delete ${what}${where}. ${TRASH_NOTE}`,
    hint: `Tell the user exactly what would be deleted${account ? " and on which account" : ""}, and that it can be restored from the Trash for a limited time - do not call it permanent or irreversible. Call again with confirm=true only after they explicitly approve.`,
  };
}

/**
 * MCP tool annotations. Hosts use them to decide what needs the user's
 * confirmation, and app-store reviews check that every tool declares them.
 * They describe the worst a tool can do, not what it usually does.
 */
/** Changes nothing in the account. */
export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** Adds something new; nothing that exists is changed or removed. */
export const ADDITIVE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** Can remove, move or overwrite something that is already there. */
export const DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;
