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

/** Explicit confirmation gate for destructive operations. */
export const confirm = z
  .boolean()
  .optional()
  .describe(
    "Must be set to true to actually perform this destructive action. Always confirm with the user first, then call again with confirm=true.",
  );

export const REQUIRE_CONFIRM = {
  code: "CONFIRMATION_REQUIRED",
  message:
    "This is a destructive action. Re-run with confirm=true once the user has explicitly approved it.",
} as const;
