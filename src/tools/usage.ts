import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { fail, ok } from "./result.js";

export function registerUsageTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_get_usage",
    {
      title: "Get Sirv usage (storage / transfer)",
      description: `Get account usage figures: current storage (used/remaining/file count) and/or data-transfer (bandwidth) over a date range. Pick what to fetch with 'metric'. Dates are ISO (YYYY-MM-DD); transfer defaults to the last month.

USE THIS WHEN: "What's my bandwidth usage this month?", "How much storage am I using?", "Show data transfer from 2026-05-01 to 2026-05-26."
DO NOT USE FOR: per-file bandwidth ranking (combine sirv_get_usage with sirv_search_files), or account name/CDN URL (use sirv_get_account_info).

EXAMPLE PROMPTS: "How much storage do I have left?", "What was my data transfer in May?"`,
      inputSchema: {
        metric: z
          .enum(["storage", "transfer", "both"])
          .optional()
          .describe(
            "Which figures to fetch (default 'both'). 'transfer' = bandwidth over the date range.",
          ),
        from: z
          .string()
          .optional()
          .describe("Start date (YYYY-MM-DD). Transfer only. Default: 1 month ago."),
        to: z.string().optional().describe("End date (YYYY-MM-DD). Transfer only. Default: now."),
      },
    },
    async ({ metric, from, to }) => {
      const want = metric ?? "both";
      const out: Record<string, unknown> = {};
      try {
        if (want === "storage" || want === "both") {
          out.storage = await client.request("/account/storage");
        }
        if (want === "transfer" || want === "both") {
          out.transfer = await client.request("/stats/http", { query: { from, to } });
        }
        return ok(out);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_list_users",
    {
      title: "List Sirv account users",
      description: `List the users (team members) on the account, with their user IDs and roles (owner, admin, user, etc.). Admin-level information.

USE THIS WHEN: "How many team members are on my account?", "Who has access to this Sirv account?"
DO NOT USE FOR: account-level info like CDN URL (use sirv_get_account_info).

EXAMPLE PROMPTS: "List the users on my Sirv account.", "How many people are on the team?"`,
      inputSchema: {},
    },
    async () => {
      try {
        const users =
          await client.request<Array<{ userId?: string; role?: string }>>("/account/users");
        const count = Array.isArray(users) ? users.length : undefined;
        return ok({ count, users });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
