import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SirvApiError, SirvClient } from "../src/client.js";
import { createServer } from "../src/server.js";

const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

/** A fetch that answers /token, uses `routes` for the rest, and hangs otherwise. */
function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  vi.stubGlobal("fetch", (input: URL | string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace("/v2", "");
    if (path === "/token") return Promise.resolve(json({ token: "tok", expiresIn: 1200 }));
    const route = routes[path];
    if (route) return Promise.resolve(route());
    return new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("request timeout", () => {
  it("aborts a hanging Sirv call with a structured TIMEOUT error", async () => {
    stubFetch({});
    const client = new SirvClient(config);
    const error = await client.request("/stats/http", { timeoutMs: 50 }).catch((e) => e);
    if (!(error instanceof SirvApiError)) throw new Error("Expected a Sirv API error");
    expect(error.payload.code).toBe("TIMEOUT");
    expect(error.payload.message).toContain("/stats/http");
  });
});

describe("sirv_get_usage", () => {
  it("returns storage even when transfer stats time out", async () => {
    stubFetch({
      "/account/storage": () => json({ used: 1024, remaining: 1024, files: 3 }),
      "/stats/http": () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    });

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer(config).connect(serverSide);
    const mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(clientSide);

    const result = await mcp.callTool({ name: "sirv_get_usage", arguments: {} });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}");
    expect(body.storage.used).toBe(1024);
    expect(body.transfer).toBeUndefined();
    expect(body.transferError.code).toBe("TIMEOUT");

    await mcp.close();
  });
});
