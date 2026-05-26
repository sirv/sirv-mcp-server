import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SirvClient } from "../client.js";
import { fail, ok } from "./result.js";

interface AccountInfo {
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
