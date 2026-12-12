import { spawnSync } from "node:child_process";
import { expect } from "vitest";
import { call, it } from "./sirv-fixture.js";

// Replay Spock's shortest counterexample in both response orders. The second
// failure arrives only after the other request used the replacement token.
for (const late of ["account", "plan"]) {
  it(`a late 401 from ${late} cannot discard a newer token`, async ({ api, mcp }) => {
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const account = "GET /v2/account";
    const plan = "GET /v2/billing/plan";
    const original = "Bearer original-token";
    const fresh = "Bearer fresh-token";
    api.reply("POST /v2/token", { token: "original-token", expiresIn: 1200 });
    api.reply("POST /v2/token", { token: "fresh-token", expiresIn: 1200 });
    const [slowRoute, fastRoute] =
      late === "account" ? ([account, plan] as const) : ([plan, account] as const);
    const [slowTool, fastTool] =
      late === "account"
        ? (["sirv_get_account_info", "sirv_get_billing_plan"] as const)
        : (["sirv_get_billing_plan", "sirv_get_account_info"] as const);
    api.reply(
      slowRoute,
      delayed.then(() => ({ message: "Expired" })),
      401,
    );
    api.reply(fastRoute, { message: "Expired" }, 401);
    api.reply(account, { alias: "shop" });
    api.reply(plan, { name: "Free" });
    const slow = call(mcp, slowTool);
    try {
      await expect.poll(() => api.requests.at(-1)?.route).toBe(slowRoute);
      await call(mcp, fastTool);
    } finally {
      release();
    }
    await slow;
    if (process.env.SPOCK_BIN) {
      // Trace the responses in delivery order, including any unexpected refresh.
      let issued = 0;
      let denied = 0;
      const trace: string[] = [];
      for (const { route, status } of api.responses) {
        let action: string | undefined;
        if (route === "POST /v2/token") {
          if (++issued > 1) action = "refresh";
        } else if (status === 401) {
          ++denied;
          action = "reject_original";
        } else continue;
        trace.push(JSON.stringify({ action, state: { denied, issued } }));
      }
      const run = spawnSync(
        process.env.SPOCK_BIN,
        ["trace", "spec/refresh.spock", "-", "--model", "current", "--require-all-actions"],
        { encoding: "utf8", input: `${trace.join("\n")}\n` },
      );
      expect(run.status, run.stdout + run.stderr).toBe(0);
    }
    expect(api.requests.filter((r) => r.route.endsWith("/token"))).toHaveLength(2);
    expect(
      api.requests.filter((r) => r.route.startsWith("GET")).map((r) => r.headers.authorization),
    ).toEqual([original, original, fresh, fresh]);
  });
}
