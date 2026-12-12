import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { limitFor } from "../src/tools/folders.js";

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
    expect(body.error.hint).toContain("sirv_list_folder");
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

  // On the Free plan the hourly limit for batch delete is 0. Sirv still answers
  // "stop sending requests until ... then try again", which sends the user off
  // to wait for something that can never work.
  it("says batch delete is not in the plan, without telling the user to try again", async () => {
    const sirvText =
      "Rate limit exceeded. Please stop sending requests until 2026-12-09T12:00:00Z then try again.";
    const calls = fakeSirv((url, init) => {
      const path = url.pathname.replace("/v2", "");
      if (path === "/files/stat") return { body: { isDirectory: true } };
      if (path === "/files/readdir") return { body: { contents: [{ filename: "a.jpg" }] } };
      if (path === "/files/batch/delete" && init?.method === "POST") {
        return { status: 429, body: { message: sirvText } };
      }
      if (path === "/account/limits") {
        return {
          body: {
            "rest:post:files:batch:delete": { limit: 0, count: 0, remaining: 0, reset: 1 },
            "rest:post:files:delete": { limit: 300, count: 2, remaining: 298, reset: 1 },
          },
        };
      }
      return undefined;
    });
    const { isError, body } = await callDelete({ dirname: DIR, confirm: true });
    expect(isError).toBe(true);
    expect(body.error.code).toBe("BATCH_DELETE_NOT_IN_PLAN");
    expect(body.error.message).toContain("Nothing was deleted");
    expect(body.error.message).toContain("not included in this account's Sirv plan");
    expect(body.error.message).toContain('"demofree"');
    expect(body.error.message).not.toMatch(/try again|stop sending/i);
    expect(body.error.hint).toContain("sirv_delete_file");
    expect(calls.filter((c) => c === "POST /files/batch/delete")).toHaveLength(1);
  });

  // A plan that does include it but has used the hour's allowance: here Sirv's
  // own text, with the reset time, is the useful part.
  it("keeps Sirv's reset time when the hourly limit is simply used up", async () => {
    fakeSirv((url, init) => {
      const path = url.pathname.replace("/v2", "");
      if (path === "/files/stat") return { body: { isDirectory: true } };
      if (path === "/files/readdir") return { body: { contents: [{ filename: "a.jpg" }] } };
      if (path === "/files/batch/delete" && init?.method === "POST") {
        return {
          status: 429,
          body: { message: "stop sending requests until 12:00 then try again" },
        };
      }
      if (path === "/account/limits") {
        return { body: { "rest:post:files:batch:delete": { limit: 50, count: 50, remaining: 0 } } };
      }
      return undefined;
    });
    const { body } = await callDelete({ dirname: DIR, confirm: true });
    expect(body.error.code).toBe("BATCH_DELETE_UNAVAILABLE");
    expect(body.error.message).toContain("until 12:00");
    expect(body.error.hint).toMatch(/limit/i);
  });

  // Sirv's 429 warns that further failed requests lengthen the wait. When the
  // limits cannot be read either, fall back to passing Sirv's text on.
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

describe("limitFor", () => {
  const KEY = "rest:post:files:batch:delete";
  it("reads a limit keyed by the full endpoint name", () => {
    expect(limitFor({ [KEY]: { limit: 0, count: 1 } }, KEY)).toBe(0);
  });
  it("reads a limit nested by the parts of the endpoint name", () => {
    const nested = { rest: { post: { files: { batch: { delete: { limit: 0, count: 1 } } } } } };
    expect(limitFor(nested, KEY)).toBe(0);
  });
  it("answers undefined, not 0, when the limit is not there", () => {
    expect(limitFor({}, KEY)).toBeUndefined();
    expect(limitFor(null, KEY)).toBeUndefined();
    expect(limitFor({ [KEY]: { limit: "0" } }, KEY)).toBeUndefined();
  });
});
