import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { createSealer } from "../src/oauth/crypto.js";
import { SirvOAuthProvider } from "../src/oauth/provider.js";
import { MemoryOAuthStore } from "../src/oauth/store.js";

// One client owns a pair. Each history starts with the same pair,
// so whether the original can still be used distinguishes refusal from rotation.
const owner = { client_id: "owner", redirect_uris: ["https://client.example/cb"] };
const other = { ...owner, client_id: "other" };
const sealer = createSealer("fixture-only-deployment-key".repeat(2));
const actions = [
  ["rotate", ["sirv:read"], false],
  ["narrow", ["sirv:read"], false],
  ["concurrent", ["invalid_grant", "sirv:read"], false],
  ["foreign refresh", ["invalid_grant"], true],
  ["missing refresh", ["invalid_grant"], true],
  ["widen", ["invalid_request"], true],
  ["revoke access", ["ok"], false],
  ["revoke refresh", ["ok"], false],
  ["foreign access", ["invalid_grant"], true],
  ["foreign revoke refresh", ["invalid_grant"], true],
  ["unknown", ["ok"], true],
] as const;

oracleProperty({
  id: "oauth/grant-lifecycle",
  owns: [
    "src/oauth/provider.ts#SirvOAuthProvider.exchangeRefreshToken",
    "src/oauth/provider.ts#SirvOAuthProvider.revokeToken",
  ],
  law: {
    statement:
      "Only the owner can rotate or revoke a pair. Refresh yields at most one new grant with a distinct one-hour bearer and refresh token, retains the resource, never adds permissions and retires both originals. Refused operations explain the error and leave both usable.",
    authority:
      "docs/oauth.md, refresh rotation and lifetime. RFC 7009 section 2.1 and the provider's narrowing-only contract.",
    limits:
      "Provider methods and the in-memory store, with an independent live grant. HTTP consent and restart persistence have separate integration tests.",
  },
  histories: {
    enumerated: actions.map(([action, outcomes, live]) => ({ action, outcomes, live })),
  },
  model: ({ outcomes, live }) => ({ outcomes, access: live, refresh: live, independent: true }),
  driver: async ({ action }, observe) => {
    const store = new MemoryOAuthStore();
    const provider = new SirvOAuthProvider({ store, sealer, apiBaseUrl: "http://127.0.0.1:1" });
    const grant = {
      clientId: owner.client_id,
      grantId: "pair",
      resource: "https://tools.example/mcp",
      expiresAt: Date.now() + 60000,
      scopes: action === "narrow" ? ["sirv:read", "sirv:write"] : ["sirv:read"],
      sealedCredentials: sealer.seal({ clientId: "shop", clientSecret: "synthetic" }),
    };
    await store.saveAccessToken("access", grant);
    await store.saveRefreshToken("refresh", grant);
    await store.saveAccessToken("independent", { ...grant, grantId: "another" });
    const client = action.startsWith("foreign") ? other : owner;
    const run = async () => {
      try {
        if (
          action.startsWith("revoke") ||
          action === "foreign access" ||
          action === "foreign revoke refresh" ||
          action === "unknown"
        ) {
          const token =
            action === "unknown" ? "absent" : action.endsWith("access") ? "access" : "refresh";
          await provider.revokeToken(client, { token });
          return "ok";
        }
        const scopes =
          action === "widen"
            ? ["sirv:read", "sirv:write"]
            : action === "narrow"
              ? ["sirv:read"]
              : undefined;
        const token = action === "missing refresh" ? "absent" : "refresh";
        const pair = await provider.exchangeRefreshToken(client, token, scopes);
        if (
          !pair?.access_token ||
          !pair.refresh_token ||
          pair.access_token === pair.refresh_token ||
          pair.token_type !== "Bearer" ||
          pair.expires_in !== 3600
        )
          return "invalid token response";
        const info = await provider.verifyAccessToken(pair.access_token);
        const next = await store.getRefreshToken(pair.refresh_token);
        const access = await store.getAccessToken(pair.access_token);
        if (
          !next?.grantId ||
          next.grantId === grant.grantId ||
          access?.grantId !== next.grantId ||
          info.resource?.href !== grant.resource ||
          next.resource !== grant.resource ||
          next.clientId !== owner.client_id ||
          info.clientId !== owner.client_id ||
          pair.scope !== info.scopes.join(" ") ||
          pair.scope !== next.scopes.join(" ")
        )
          return "inconsistent pair";
        return pair.scope;
      } catch (error) {
        if (error instanceof OAuthError)
          return error.message.trim() ? error.errorCode : "unexplained refusal";
        return "unexpected failure";
      }
    };
    const outcomes = action === "concurrent" ? await Promise.all([run(), run()]) : [await run()];
    observe("grant", {
      outcomes: outcomes.sort(),
      access: !!(await store.getAccessToken("access")),
      refresh: !!(await store.getRefreshToken("refresh")),
      independent: !!(await store.getAccessToken("independent")),
    });
  },
  check: (_, trace, expected) =>
    differs("grant", "grant ownership and rotation", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "rotation leaves the old bearer valid",
      law: "grant ownership and rotation",
      history: { enumerated: 0 },
      corrupt: () => [
        {
          checkpoint: "grant",
          value: { outcomes: ["sirv:read"], access: true, refresh: false, independent: true },
        },
      ],
    },
  ],
});
