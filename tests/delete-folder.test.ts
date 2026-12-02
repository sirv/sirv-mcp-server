import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";

const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://api.test/v2" };
const DIR = "/products/1";

type Handler = (url: URL, init?: RequestInit) => { status?: number; body?: unknown } | undefined;

/** A fake Sirv API. Returns the list of "METHOD /path" calls it received. */
function fakeSirv(handler: Handler): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/v2", "");
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (path === "/token") return json({ token: "tok", expiresIn: 1200 });
    if (path === "/account") return json({ alias: "demofree", cdnURL: "demofree.sirv.com" });
    calls.push(`${init?.method ?? "GET"} ${path}`);
    const reply = handler(url, init);
    return reply ? json(reply.body ?? "", reply.status) : json({ message: "Not Found" }, 404);
  });
  return calls;
}

async function callDelete(args: Record<string, unknown>) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(config).connect(serverSide);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientSide);
  const result = await mcp.callTool({ name: "sirv_delete_folder", arguments: args });
  await mcp.close();
  const text = (result.content as Array<{ text: string }>)[0]?.text ?? "{}";
  return { isError: Boolean(result.isError), body: JSON.parse(text) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sirv_delete_folder", () => {
  // A user with two Sirv accounts confirmed a delete believing it was on one
  // and it ran on the other; nothing in the exchange named the account.
  it("names the account and touches nothing until confirmed", async () => {
    const calls = fakeSirv(() => undefined);
    const { isError, body } = await callDelete({ dirname: DIR });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("CONFIRMATION_REQUIRED");
    expect(body.error.message).toContain('"demofree"');
    expect(body.error.message).toContain(DIR);
    // Deleted files go to the Trash and can be restored, so the wording must
    // not tell the user the deletion is permanent.
    expect(body.error.message).toContain("Trash");
    expect(body.error.message).not.toMatch(/permanently delete|cannot be undone|irreversibl/i);
    expect(calls).toEqual([]);
  });

  it("says so when the folder is not on this account, without deleting", async () => {
    const calls = fakeSirv(() => undefined);
    const { isError, body } = await callDelete({ dirname: DIR, confirm: true });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("FOLDER_NOT_FOUND");
    expect(body.error.message).toContain('"demofree"');
    expect(calls).toEqual(["GET /files/stat"]);
  });

  // Plans without batch delete (hourly limit 0) can still remove an empty
  // folder through the plain delete endpoint.
  it("deletes an empty folder directly and verifies it is gone", async () => {
    let deleted = false;
    const calls = fakeSirv((url, init) => {
      const path = url.pathname.replace("/v2", "");
      if (path === "/files/stat") return deleted ? undefined : { body: { isDirectory: true } };
      if (path === "/files/readdir") return { body: { contents: [] } };
      if (path === "/files/delete" && init?.method === "POST") {
        deleted = true;
        return { body: "" };
      }
      return undefined;
    });
    const { isError, body } = await callDelete({ dirname: DIR, confirm: true });
    expect(isError).toBe(false);
    expect(body).toMatchObject({ success: true, account: "demofree", verifiedGone: true });
    expect(calls).not.toContain("POST /files/batch/delete");
    expect(calls.at(-1)).toBe("GET /files/stat");
  });

  it("reports the real result of a batch delete, not just that it started", async () => {
    let deleted = false;
    fakeSirv((url, init) => {
      const path = url.pathname.replace("/v2", "");
      if (path === "/files/stat") return deleted ? undefined : { body: { isDirectory: true } };
      if (path === "/files/readdir") return { body: { contents: [{ filename: "a.jpg" }] } };
      if (path === "/files/batch/delete" && init?.method === "POST")
        return { body: { id: "job1" } };
      if (path === "/files/batch/delete") {
        deleted = true;
        return { body: { progress: 100, result: { deleted: { files: 3, dirs: 1 } } } };
      }
      return undefined;
    });
    const { body } = await callDelete({ dirname: DIR, confirm: true });
    expect(body).toMatchObject({
      success: true,
      account: "demofree",
      filesDeleted: 3,
      foldersDeleted: 1,
      verifiedGone: true,
    });
  });

  it("does not claim success when the folder survives the job", async () => {
    fakeSirv((url, init) => {
      const path = url.pathname.replace("/v2", "");
      if (path === "/files/stat") return { body: { isDirectory: true } };
      if (path === "/files/readdir") return { body: { contents: [{ filename: "locked.jpg" }] } };
      if (path === "/files/batch/delete" && init?.method === "POST")
        return { body: { id: "job1" } };
      if (path === "/files/batch/delete") {
        return { body: { progress: 100, result: { skipped: ["/products/1/locked.jpg"] } } };
      }
      return undefined;
    });
    const { body } = await callDelete({ dirname: DIR, confirm: true });
    expect(body.success).toBe(false);
    expect(body.verifiedGone).toBe(false);
    expect(body.skipped).toEqual(["/products/1/locked.jpg"]);
  });

  // Sirv's 429 warns that further failed requests lengthen the wait, and on a
  // plan whose limit is 0 no retry can ever succeed.
  it("explains a refused batch delete and does not retry it", async () => {
    const calls = fakeSirv((url, init) => {
      const path = url.pathname.replace("/v2", "");
      if (path === "/files/stat") return { body: { isDirectory: true } };
      if (path === "/files/readdir") return { body: { contents: [{ filename: "a.jpg" }] } };
      if (path === "/files/batch/delete" && init?.method === "POST") {
        return { status: 429, body: { message: "rate limit exceeded: too many requests (0)" } };
      }
      return undefined;
    });
    const { isError, body } = await callDelete({ dirname: DIR, confirm: true });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("BATCH_DELETE_UNAVAILABLE");
    expect(body.error.message).toContain("Nothing was deleted");
    expect(calls.filter((c) => c === "POST /files/batch/delete")).toHaveLength(1);
  });
});
