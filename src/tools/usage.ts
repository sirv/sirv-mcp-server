import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import { READ_ONLY } from "../schemas.js";
import { widgetMeta } from "../ui/index.js";
import { usagePayload } from "../ui/payloads.js";
import { errorPayload, fail, ok, okUi } from "./result.js";

function calendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isEmptyReport(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

export function registerUsageTools(server: McpServer, client: SirvClient): void {
  server.registerTool(
    "sirv_get_usage",
    {
      _meta: widgetMeta("usage"),
      title: "Get Sirv usage (storage / transfer)",
      annotations: READ_ONLY,
      description: `Get account usage figures: current storage (used, allowance, file count) and/or data transfer (bandwidth) over a date range. Pick what to fetch with 'metric'. Dates are ISO (YYYY-MM-DD). With no dates, transfer covers the CURRENT CALENDAR MONTH so far - the same period the Sirv app's Usage page shows.

Report the figures in 'transferSummary' (period, total bytes, requests) rather than adding up the daily records yourself, and use decimal units as Sirv does (1 MB = 1,000,000 bytes). Always pass on 'transferSummary.note': the statistics are built from CDN logs, so very recent traffic may be missing and the Sirv app can show a slightly higher number.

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
          .describe(
            "Start date (YYYY-MM-DD). Transfer only. Default: the first day of the current month.",
          ),
        to: z.string().optional().describe("End date (YYYY-MM-DD). Transfer only. Default: today."),
      },
    },
    async ({ metric, from, to }) => {
      const want = metric ?? "both";
      const period = transferPeriod(from, to);
      if (
        want !== "storage" &&
        (!calendarDate(period.from) || !calendarDate(period.to) || period.from > period.to)
      ) {
        return fail({
          code: "INVALID_PERIOD",
          message: "Use valid YYYY-MM-DD dates with the start on or before the end.",
        });
      }
      // In parallel, and each may fail on its own: transfer stats aggregate a
      // month of logs and can be slow, which must not cost the user the
      // storage figures that came back fine.
      const [storage, transfer] = await Promise.allSettled([
        want === "transfer" ? undefined : client.request("/account/storage"),
        want === "storage" ? undefined : client.request("/stats/http", { query: period }),
      ]);

      const storageData = storage.status === "fulfilled" ? storage.value : undefined;
      const transferData = transfer.status === "fulfilled" ? transfer.value : undefined;
      const widget = usagePayload(storageData, transferData, period);
      const out: Record<string, unknown> = {};
      if (want !== "transfer") {
        if (widget.storage) out.storage = storageData;
        else
          out.storageError =
            storage.status === "rejected"
              ? errorPayload(storage.reason)
              : {
                  code: "INVALID_STORAGE_DATA",
                  message: "Sirv did not return a valid storage measurement.",
                };
      }
      if (want !== "storage") {
        if (widget.transfer || isEmptyReport(transferData)) out.transfer = transferData;
        else
          out.transferError =
            transfer.status === "rejected"
              ? errorPayload(transfer.reason)
              : {
                  code: "INVALID_TRANSFER_DATA",
                  message:
                    "Sirv returned incomplete daily transfer records. No total is available.",
                };
      }
      if (!out.storage && !out.transfer) return fail(out.storageError ?? out.transferError);
      if (widget.transfer) {
        out.transferSummary = {
          from: period.from,
          to: period.to,
          bytes: widget.transfer.total,
          requests: widget.transfer.requests,
          note: TRANSFER_FRESHNESS_NOTE,
        };
      }
      return okUi(out, widget);
    },
  );

  server.registerTool(
    "sirv_list_users",
    {
      title: "List Sirv account users",
      annotations: READ_ONLY,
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

  server.registerTool(
    "sirv_get_user",
    {
      title: "Get a Sirv user's details",
      annotations: READ_ONLY,
      description: `Look up one user's name and email by their user ID (the IDs come from sirv_list_users). Use this to turn a user ID into a human-readable name/email.

USE THIS WHEN: "What's the email of user WkGP3hjfklYgN6?", "Who is the owner of this account?" (after listing users).
DO NOT USE FOR: listing all users (use sirv_list_users first to get IDs).

EXAMPLE PROMPTS: "Get details for user WkGP3hjfklYgN6."`,
      inputSchema: {
        user_id: z.string().min(1).describe("The user ID (from sirv_list_users)."),
      },
    },
    async ({ user_id }) => {
      try {
        const user = await client.request<Record<string, unknown>>("/user", {
          query: { userId: user_id },
        });
        // Never surface the user's S3 secret.
        const { s3Secret, ...safe } = user ?? {};
        void s3Secret;
        return ok({ userId: user_id, ...safe });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_get_billing_plan",
    {
      title: "Get Sirv billing plan",
      annotations: READ_ONLY,
      description: `Get the account's subscription/billing plan: plan name, price (monthly/quarterly/yearly), storage allowance and data-transfer limit.

USE THIS WHEN: "What plan am I on?", "What's my Sirv storage/transfer allowance?", "How much does my current plan cost?"
DO NOT USE FOR: current usage figures (use sirv_get_usage) or pricing of plans you are not on.

EXAMPLE PROMPTS: "What Sirv plan am I on and what does it include?"`,
      inputSchema: {},
    },
    async () => {
      try {
        const plan = await client.request("/billing/plan");
        return ok(plan);
      } catch (error) {
        return fail(error);
      }
    },
  );
}

// Sirv's transfer statistics are aggregated from CDN logs into hourly buckets,
// while the Usage page in the Sirv app is more current. Without saying so, a
// figure a little below the app's reads as an error.
export const TRANSFER_FRESHNESS_NOTE =
  "These statistics are built from Sirv's CDN logs, so the most recent traffic may not be counted yet. The Usage page in the Sirv app can show a slightly higher figure for the same period.";

/**
 * The dates to ask Sirv for. With none given this is the current calendar
 * month to date, because that is what the Sirv app's Usage page shows and what
 * the plan's transfer allowance is measured against. Sirv's own default (the
 * trailing 30 days) gave a figure that could not be compared with the app.
 */
export function transferPeriod(
  from: string | undefined,
  to: string | undefined,
  now: Date = new Date(),
): { from: string; to: string } {
  const end = to ?? now.toISOString().slice(0, 10);
  return { from: from ?? `${end.slice(0, 7)}-01`, to: end };
}
