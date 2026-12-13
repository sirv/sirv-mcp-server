import { expect, vi } from "vitest";
import { TokenManager } from "../src/auth.js";
import { call, it } from "./sirv-fixture.js";

const account = { alias: "shop", cdnURL: "shop.sirv.com", dateCreated: "2020-01-02T03:04:05Z" };

it("links the same account after a rename and shares one token across concurrent requests", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", account);
  api.reply("GET /v2/account", account);
  const [info, profile] = await Promise.all([
    call(mcp, "sirv_get_account_info"),
    call(mcp, "sirv_get_profile"),
  ]);
  expect(info.body.account).toMatchObject(account);
  expect(profile.ui).toMatchObject({ name: account.alias, nickname: account.cdnURL });
  api.reply("GET /v2/account", { ...account, alias: "renamed" });
  const renamed = await call(mcp, "sirv_get_profile");
  expect(renamed.body).toMatchObject({ id: profile.body.id, name: "renamed" });
  expect(api.requests.filter((r) => r.route.endsWith("/token"))).toHaveLength(1);
});

it("resolves a listed owner without exposing the S3 secret", async ({ api, mcp }) => {
  const owner = { userId: "owner+1", role: "Owner" };
  api.reply("GET /v2/account/users", [owner]);
  api.reply("GET /v2/user", { email: "user@example.org", s3Secret: "private-value" });
  const list = await call(mcp, "sirv_list_users");
  expect(list.body).toMatchObject({ count: 1, users: [owner] });
  const user = await call(mcp, "sirv_get_user", { user_id: list.body.users[0].userId });
  expect(api.requests.at(-1)?.query).toEqual({ userId: owner.userId });
  expect(user.body).toEqual({ userId: owner.userId, email: "user@example.org" });
  expect(JSON.stringify(user)).not.toContain("private-value");
});

it("refreshes an expired token once and uses the new token on the next request", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/token", { token: "original-token", expiresIn: 1200 });
  api.reply("POST /v2/token", { token: "replacement-token", expiresIn: 1200 });
  api.reply("GET /v2/billing/plan", { message: "Expired" }, 401);
  api.reply("GET /v2/billing/plan", { name: "Free" });
  api.reply("GET /v2/account", account);
  expect((await call(mcp, "sirv_get_billing_plan")).body.name).toBe("Free");
  await call(mcp, "sirv_get_account_info");
  expect(
    api.requests.filter((r) => r.route.startsWith("GET")).map((r) => r.headers.authorization),
  ).toEqual(["Bearer original-token", "Bearer replacement-token", "Bearer replacement-token"]);
});

it("returns actionable sign-in guidance and recovers on the next call", async ({ api, mcp }) => {
  api.reply("POST /v2/token", { message: "rejected fixture-secret" }, 403);
  const failure = await call(mcp, "sirv_get_account_info", {}, true);
  expect(failure.body.error).toMatchObject({ code: "AUTH_FAILED", hint: expect.any(String) });
  expect(JSON.stringify(failure)).not.toContain("fixture-secret");
  expect(api.requests).toHaveLength(1);
  api.reply("GET /v2/account", account);
  expect((await call(mcp, "sirv_get_account_info")).body.account.alias).toBe("shop");
});

it("honors a short Retry-After but returns storage if transfer remains unavailable", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account/storage", { used: 123, plan: 500 });
  api.reply("GET /v2/stats/http", {}, 429, { "Retry-After": "0" });
  api.reply("GET /v2/stats/http", { message: "Too many requests" }, 429, { "Retry-After": "3600" });
  const { body, ui } = await call(mcp, "sirv_get_usage");
  expect(body.transferError.code).toBe("HTTP_429");
  expect(ui).toMatchObject({ storage: { used: 123 }, transfer: null });
});

for (const [expiresIn, refreshMs] of [
  [1200, 1140000],
  [30, 5000],
  [2, 2000],
] as const) {
  it(`renews a ${expiresIn}s token at the cache boundary without an HTTP denial`, async ({
    api,
  }) => {
    const manager = new TokenManager({
      clientId: "fixture-id",
      clientSecret: "fixture-secret",
      baseUrl: `${api.url}/v2`,
    });
    api.reply("POST /v2/token", { token: "first-credential", expiresIn });
    api.reply("POST /v2/token", { token: "next-credential", expiresIn });
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      expect(await manager.getToken()).toBe("first-credential");
      vi.setSystemTime(start + refreshMs - 1);
      expect(await manager.getToken()).toBe("first-credential");
      vi.setSystemTime(start + refreshMs);
      expect(await manager.getToken()).toBe("next-credential");
      expect(api.requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
}

for (const [label, reply] of [
  ["a blank token", { token: "   ", expiresIn: 1200 }],
  ["an empty sign-in response", null],
] as const) {
  it(`rejects ${label} before trying the account endpoint`, async ({ api, mcp }) => {
    api.reply("POST /v2/token", reply);
    const { body } = await call(mcp, "sirv_get_account_info", {}, true);
    expect(body.error.code).toBe("BAD_TOKEN_RESPONSE");
    expect(api.requests.map((r) => r.route)).toEqual(["POST /v2/token"]);
  });
}

it("masks a newly issued token echoed in an API error", async ({ api, mcp }) => {
  const token = "opaque-issued-value";
  api.reply("POST /v2/token", { token, expiresIn: 1200 });
  api.reply("GET /v2/account", { message: `Rejected ${token}` }, 403);
  const { body } = await call(mcp, "sirv_get_account_info", {}, true);
  expect(body.error.message).toContain("Rejected ***");
});

it("stops after the replacement credential is also rejected", async ({ api, mcp }) => {
  for (const token of ["denied-one", "denied-two"]) {
    api.reply("POST /v2/token", { token, expiresIn: 1200 });
    api.reply("GET /v2/account", { message: "Expired" }, 401);
  }
  const { body } = await call(mcp, "sirv_get_account_info", {}, true);
  expect(body.error.code).toBe("AUTH_FAILED");
  expect(api.requests.map((r) => r.route)).toEqual([
    "POST /v2/token",
    "GET /v2/account",
    "POST /v2/token",
    "GET /v2/account",
  ]);
});

for (const [delay, attempts] of [
  ["0", 4],
  ["-1", 1],
  ["invalid", 1],
] as const) {
  it(`bounds rate limit retries for Retry-After ${delay}`, async ({ api, mcp }) => {
    for (let i = 0; i < attempts; i++)
      api.reply("GET /v2/account", {}, 429, { "Retry-After": delay });
    const { body } = await call(mcp, "sirv_get_account_info", {}, true);
    expect(body.error.code).toBe("HTTP_429");
    expect(api.requests.filter((r) => r.route === "GET /v2/account")).toHaveLength(attempts);
  });
}
