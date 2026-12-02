import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { READ_ONLY } from "../schemas.js";
import { fail, ok } from "./result.js";

export interface AccountInfo {
  alias?: string;
  cdnURL?: string;
  cdnTempURL?: string;
  dateCreated?: string;
  isPartner?: boolean;
  fileSizeLimit?: number;
  extraStorage?: number;
  extraDataTransfer?: number;
  customRedirectUrl?: string;
  [key: string]: unknown;
}

const DESCRIPTION = `Get high-level information about the connected Sirv account: its delivery domain (cdnURL), account name (alias), creation date, per-file upload size limit, and extra storage/transfer allowances. Makes one live call to the Sirv REST API (GET /account), so it also serves as a connectivity + credentials check - if this succeeds, authentication is working end to end.

USE THIS WHEN:
- The user asks "what's my Sirv account?", "what's my CDN/delivery URL?", "is my Sirv connection working?", or "what's my upload size limit?".
- You need the account's base CDN domain to construct or explain delivery URLs.

DO NOT USE FOR:
- Usage/billing numbers like bandwidth or storage consumed over time (those are separate stats/usage tools, added later).
- Listing team members (that is a separate users tool).

EXAMPLE PROMPTS THAT SHOULD TRIGGER THIS:
- "Is my Sirv MCP connection set up correctly?"
- "What's the CDN URL for my Sirv account?"
- "What's the max file size I can upload to Sirv?"

OUTPUT SHAPE:
{ "summary": "Account \"my-account\" - CDN https://my-account.sirv.com ...", "account": { ...normalized fields... } }`;

export function registerAccountTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_get_account_info",
    {
      title: "Get Sirv account info",
      annotations: READ_ONLY,
      description: DESCRIPTION,
      inputSchema: {},
    },
    async () => {
      try {
        const account = await client.request<AccountInfo>("/account");
        return ok({ summary: summarize(account), account });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_get_profile",
    {
      title: "Identify the connected Sirv account",
      annotations: READ_ONLY,
      description: `Return the identity of the Sirv account this connection is authenticated as: a stable id, the account name (alias) and its CDN host. It exists so the host application can label a connected account and tell several connected Sirv accounts apart. Takes no arguments.

USE THIS WHEN: the host or the user needs to know WHICH Sirv account this connection is ("which Sirv account am I connected to?").
DO NOT USE FOR: account details such as upload limits or creation date (use sirv_get_account_info), or usage figures (use sirv_get_usage).`,
      inputSchema: z.object({}).strict(),
      outputSchema: PROFILE_SHAPE,
      _meta: {
        // Designates this tool as ChatGPT's source of connected-account
        // identity. Without one, ChatGPT labels every connection with the
        // ChatGPT user's own name ("<First name>'s Sirv account"), whichever
        // Sirv account was actually connected.
        "openai/profile": true,
        securitySchemes: [{ type: "oauth2", scopes: [] }],
      },
    },
    async () => {
      try {
        const profile = profileOf(await client.request<AccountInfo>("/account"));
        // A made-up id is worse than none: the host matches accounts on it.
        if (!profile)
          return fail({ code: "PROFILE_UNAVAILABLE", message: "Profile identity unavailable." });
        return {
          structuredContent: profile,
          content: [{ type: "text", text: JSON.stringify(profile) }],
        };
      } catch (error) {
        return fail(error);
      }
    },
  );
}

const PROFILE_SHAPE = {
  id: z.string().min(1).regex(/\S/).describe("Stable, opaque identifier of the Sirv account."),
  name: z.string().optional().describe("Sirv account name (alias)."),
  nickname: z
    .string()
    .optional()
    .describe("A useful label that helps users distinguish connected accounts: the CDN host."),
};

export interface SirvProfile {
  id: string;
  name?: string;
  nickname?: string;
}

/**
 * The connected account as a host-facing profile, or undefined when the account
 * has nothing stable to identify it by.
 *
 * Sirv's API exposes no account id, and the id must survive a rename, so it is
 * derived from the creation timestamp: fixed for the life of the account,
 * different for every account, and the same whichever API client is used. The
 * alias is display data only.
 */
export function profileOf(account: AccountInfo | undefined): SirvProfile | undefined {
  const created = account?.dateCreated?.trim();
  if (!created) return undefined;
  const id = `sirv_${createHash("sha256").update(`sirv-account:${created}`).digest("hex").slice(0, 32)}`;
  const host = account?.cdnURL?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return {
    id,
    ...(account?.alias ? { name: account.alias } : {}),
    ...(host ? { nickname: host } : {}),
  };
}

function summarize(a: AccountInfo): string {
  const parts: string[] = [];
  parts.push(`Account "${a.alias ?? "unknown"}"`);
  if (a.cdnURL) parts.push(`CDN ${a.cdnURL}`);
  if (typeof a.fileSizeLimit === "number") {
    parts.push(`file size limit ${formatBytes(a.fileSizeLimit)}`);
  }
  if (a.dateCreated) parts.push(`created ${a.dateCreated.slice(0, 10)}`);
  return parts.join(" - ");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let i = -1;
  do {
    value /= 1024;
    i++;
  } while (value >= 1024 && i < units.length - 1);
  return `${value.toFixed(1)} ${units[i]}`;
}
