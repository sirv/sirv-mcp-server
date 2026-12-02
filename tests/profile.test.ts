import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { profileOf } from "../src/tools/account.js";

const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };
const ACCOUNT = {
  dateCreated: "2017-10-05T00:31:38.017Z",
  alias: "demofree",
  cdnURL: "demofree.sirv.com",
};

function fakeAccount(account: unknown, status = 200) {
  vi.stubGlobal("fetch", async (input: URL | string) => {
    const path = new URL(String(input)).pathname.replace("/v2", "");
    const body = path === "/token" ? { token: "tok", expiresIn: 1200 } : account;
    return new Response(JSON.stringify(body), {
      status: path === "/token" ? 200 : status,
      headers: { "Content-Type": "application/json" },
    });
  });
}

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(config).connect(serverSide);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientSide);
  return mcp;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// The host matches connected accounts on this id, so its stability rules are
// the contract: same account -> same id, whatever else about it changes.
describe("profile identity", () => {
  it("is the same for the same account and survives a rename or a new domain", () => {
    const id = profileOf(ACCOUNT)?.id;
    expect(id).toMatch(/^sirv_[0-9a-f]{32}$/);
    expect(profileOf({ ...ACCOUNT })?.id).toBe(id);
    expect(profileOf({ ...ACCOUNT, alias: "renamed", cdnURL: "cdn.example.com" })?.id).toBe(id);
  });

  it("differs between accounts and does not contain the account name", () => {
    const a = profileOf(ACCOUNT)?.id;
    const b = profileOf({ ...ACCOUNT, dateCreated: "2017-10-05T00:31:38.018Z" })?.id;
    expect(b).not.toBe(a);
    expect(a).not.toContain("demofree");
  });

  it("shows the alias and CDN host, and omits what is unavailable", () => {
    expect(profileOf({ ...ACCOUNT, cdnURL: "https://demofree.sirv.com/" })).toMatchObject({
      name: "demofree",
      nickname: "demofree.sirv.com",
    });
    expect(Object.keys(profileOf({ dateCreated: ACCOUNT.dateCreated }) ?? {})).toEqual(["id"]);
  });

  it("refuses to invent an id when the account has nothing stable to derive one from", () => {
    expect(profileOf({ alias: "demofree" })).toBeUndefined();
    expect(profileOf(undefined)).toBeUndefined();
  });
});

describe("sirv_get_profile tool", () => {
  it("is declared the way ChatGPT discovers a profile source", async () => {
    fakeAccount(ACCOUNT);
    const mcp = await connect();
    const tool = (await mcp.listTools()).tools.find((t) => t.name === "sirv_get_profile");
    expect(tool?._meta?.["openai/profile"]).toBe(true);
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tool?.inputSchema).toMatchObject({ properties: {}, additionalProperties: false });
    expect(tool?.outputSchema).toMatchObject({ required: ["id"], additionalProperties: false });
    await mcp.close();
  });

  it("returns the profile as structured content and as JSON text", async () => {
    fakeAccount(ACCOUNT);
    const mcp = await connect();
    const result = await mcp.callTool({ name: "sirv_get_profile", arguments: {} });
    const expected = {
      id: profileOf(ACCOUNT)?.id,
      name: "demofree",
      nickname: "demofree.sirv.com",
    };
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(expected);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "")).toEqual(
      expected,
    );
    await mcp.close();
  });

  it("returns the auth error, not a placeholder profile, when Sirv rejects the credentials", async () => {
    fakeAccount({ message: "Unauthorized" }, 403);
    const mcp = await connect();
    const result = await mcp.callTool({ name: "sirv_get_profile", arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    await mcp.close();
  });
});
