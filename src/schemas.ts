import { z } from "zod";

/**
 * A new Sirv file path schema. Must be absolute (start with "/").
 *
 * Use this, not `filePath`, for a SECOND path in the same tool (the "to" of a
 * move, a watermark image). The JSON Schema generator writes a schema object
 * it has already seen as {"$ref": "#/properties/<first use>"}, which leaves the
 * parameter with no "type" of its own. Hosts that validate tool listings
 * reject that, and Claude's directory submission flagged it.
 */
export function newFilePath() {
  return z
    .string()
    .min(1)
    .refine((p) => p.startsWith("/"), {
      message: "Path must be absolute and start with '/' (e.g. /products/shoe-01.jpg).",
    })
    .describe("Absolute path to the file on Sirv, starting with '/' (e.g. /products/shoe-01.jpg).");
}

/** A Sirv file path. Must be absolute (start with "/"). */
export const filePath = newFilePath();

// Browsers resolve these before contacting the CDN, changing the requested file.
export const stableUrlPath = {
  check: (path: string) => !path.split("/").some((segment) => segment === "." || segment === ".."),
  message: "Remove . and .. dot segments from the file path.",
};
export const deliveryPath = filePath
  .refine(stableUrlPath.check, stableUrlPath.message)
  .describe(filePath.description ?? "Absolute file path on Sirv.");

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

/**
 * Explicit confirmation gate for destructive operations.
 *
 * Wording note for everything a write tool says (descriptions, parameter
 * texts, hints, notes): state what the tool does and returns, never tell the
 * model how to behave ("tell the user", "do not say", "only after they
 * approve"). ChatGPT shows its approval dialog for these tools and flags such
 * text as a "Suspicious Instruction" - it reads like a prompt injection.
 */
export const confirm = z
  .boolean()
  .optional()
  .describe(
    "Set to true to perform the deletion. Without it nothing is deleted: the tool only answers with what would be deleted and on which account.",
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
    message: `Nothing was deleted. Confirming would delete ${what}${where}. ${TRASH_NOTE}`,
    hint: "The deletion runs when this tool is called with confirm=true.",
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
