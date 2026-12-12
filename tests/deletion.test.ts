import { spawnSync } from "node:child_process";
import { expect } from "vitest";
import { type Api, call, it } from "./sirv-fixture.js";

const args = { dirname: "/catalog", confirm: true };
const stat = "GET /v2/files/stat";
const listing = "GET /v2/files/readdir";
const remove = "POST /v2/files/delete";
const folder = { isDirectory: true };

function replay(events: { action: string; state: Record<string, boolean> }[]) {
  if (!process.env.SPOCK_BIN) return;
  const trace = [{ action: "init", state: { inspected: false } }, ...events]
    .map((e) => JSON.stringify(e))
    .join("\n");
  const result = spawnSync(
    process.env.SPOCK_BIN,
    ["trace", "spec/folder-delete.spock", "-", "--model", "checked"],
    { input: `${trace}\n`, encoding: "utf8" },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
}

for (const [label, data] of [
  ["empty response", null],
  ["missing contents", {}],
  ["incomplete page", { contents: [], continuation: "page2" }],
  ["invalid contents", { contents: {} }],
] as const) {
  it(`does not remove a folder on ${label}`, async ({ api, mcp }) => {
    api.reply("GET /v2/account", { alias: "shop" });
    api.reply(stat, folder);
    api.reply(listing, data);
    const { body } = await call(mcp, "sirv_delete_folder", args, true);
    const sent = api.requests.some((r) => r.route === remove);
    replay([
      { action: "list_unknown", state: { empty: false } },
      ...(sent ? [{ action: "remove", state: { removed: true } }] : []),
    ]);
    expect(sent).toBe(false);
    expect(body.error.code).toBe("FOLDER_LISTING_INCOMPLETE");
    expect(body.error.message).toMatch(/empty/i);
  });
}

for (const [status, action] of [
  [404, "not_found"],
  [200, "still_present"],
  [204, "missing_response"],
] as const) {
  it(`checks a direct deletion against a final HTTP ${status}`, async ({ api, mcp }) => {
    api.reply("GET /v2/account", { alias: "shop" });
    api.reply(stat, folder);
    api.reply(listing, { contents: [] });
    api.reply(remove, {});
    api.reply(stat, status === 204 ? new Response(null, { status }) : folder, status);
    const { body } = await call(mcp, "sirv_delete_folder", args);
    const sent = api.requests.some((r) => r.route === remove);
    replay([
      { action: "list_empty", state: { empty: true } },
      { action: "remove", state: { removed: sent } },
      { action, state: { reported: body.success, gone: status === 404 } },
    ]);
    expect(
      api.requests
        .filter((r) => r.route.startsWith("GET /v2/files/") || r.route === remove)
        .map(({ route, query }) => ({ route, query })),
    ).toEqual([
      { route: stat, query: { filename: args.dirname } },
      { route: listing, query: { dirname: args.dirname } },
      { route: remove, query: { filename: args.dirname } },
      { route: stat, query: { filename: args.dirname } },
    ]);
    expect(body).toMatchObject({ success: status === 404, verifiedGone: status === 404 });
    if (status === 404) expect(body.deleted).toBe(args.dirname);
    else {
      expect(body).not.toHaveProperty("deleted");
      expect(body.note).toBeTruthy();
    }
    if (status === 204) {
      expect(body.note).toMatch(/could not verify/i);
      expect(body.verificationError.code).toBe("FOLDER_STATUS_UNKNOWN");
      expect(body.verificationError.message).toMatch(/file or folder/i);
    }
  });
}

it("does not remove a file that replaced the folder while its batch job ran", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply(stat, folder);
  api.reply(listing, { contents: [{ filename: "x" }] });
  api.reply("POST /v2/files/batch/delete", { id: "job" });
  api.reply("GET /v2/files/batch/delete", { progress: 100, result: { deleted: { files: 1 } } });
  api.reply(stat, { isDirectory: false });
  const { body } = await call(mcp, "sirv_delete_folder", args);
  expect(body).toMatchObject({ success: false, filesDeleted: 1, verifiedGone: false });
  expect(body.note).toMatch(/file/i);
  expect(api.requests.find((r) => r.route === start)?.body).toEqual({ filenames: [args.dirname] });
  expect(api.requests.at(-1)?.route).toBe(stat);
});

it("reports an unverified deletion after a successful write and a failed status request", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply(stat, folder);
  api.reply(listing, { contents: [] });
  api.reply(remove, {});
  api.reply(stat, { message: "unavailable" }, 503);
  const { body } = await call(mcp, "sirv_delete_folder", args);
  expect(body).toMatchObject({
    success: false,
    verifiedGone: false,
    verificationError: { code: "HTTP_503" },
  });
  expect(body).not.toHaveProperty("deleted");
  expect(body.note).toMatch(/before retrying/i);
});

const start = "POST /v2/files/batch/delete";
const poll = "GET /v2/files/batch/delete";
function beginBatch(api: Api) {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply(stat, folder);
  api.reply(listing, { contents: [{ filename: "one.jpg" }] });
  api.reply(start, { id: "job/2" });
}

for (const [code, response] of [
  ["HTTP_503", new Response("Unavailable", { status: 503 })],
  ["INVALID_JOB_STATUS", new Response(null, { status: 204 })],
  ["INVALID_JOB_STATUS", Response.json({ progress: "unknown" })],
] as const) {
  it(`retains the accepted batch ID after a ${response.status} status response with ${code}`, async ({
    api,
    mcp,
  }) => {
    beginBatch(api);
    api.reply(poll, response.clone());
    const { body } = await call(mcp, "sirv_delete_folder", args);
    expect(body).toMatchObject({
      success: false,
      verifiedGone: false,
      jobId: "job/2",
      status: "unknown",
      verificationError: { code },
    });
    expect(body.note).toMatch(/before retrying/i);
    expect(api.requests.at(-1)?.query).toEqual({ id: "job/2" });
    expect(api.requests.filter((r) => r.route === start)).toHaveLength(1);
  });
}

for (const progress of [-1, 101]) {
  it(`reports an unknown deletion for out-of-range progress ${progress}`, async ({ api, mcp }) => {
    beginBatch(api);
    api.reply(poll, { progress });
    const { body } = await call(mcp, "sirv_delete_folder", args);
    expect(body).toMatchObject({
      status: "unknown",
      success: false,
      jobId: "job/2",
      verificationError: { code: "INVALID_JOB_STATUS" },
    });
    expect(body.verificationError.message).toMatch(/progress/i);
    expect(api.requests.at(-1)?.route).toBe(poll);
  });
}

it("verifies a completed batch again after removing the leftover empty directory", async ({
  api,
  mcp,
}) => {
  beginBatch(api);
  api.reply(poll, { progress: 50 });
  api.reply(poll, { progress: 100, result: { deleted: { files: 1, dirs: 0 } } });
  api.reply(stat, folder);
  api.reply(listing, { contents: [] });
  api.reply(remove, {});
  api.reply(stat, {}, 404);
  const { body } = await call(mcp, "sirv_delete_folder", args);
  expect(body).toMatchObject({
    success: true,
    filesDeleted: 1,
    verifiedGone: true,
    deleted: args.dirname,
  });
  expect(api.requests.filter((r) => r.route === poll).map((r) => r.query)).toEqual([
    { id: "job/2" },
    { id: "job/2" },
  ]);
});

it("does not submit a deletion for a regular file", async ({ api, mcp }) => {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply(stat, { isDirectory: false });
  const { body } = await call(mcp, "sirv_delete_folder", args, true);
  expect(body.error.code).toBe("NOT_A_FOLDER");
  expect(body.error.message).toContain(args.dirname);
  expect(body.error.hint).toContain("sirv_delete_file");
});

for (const response of [null, { id: "   " }, { id: {} }]) {
  it(`never polls an unusable batch receipt ${JSON.stringify(response)}`, async ({ api, mcp }) => {
    api.reply("GET /v2/account", { alias: "shop" });
    api.reply(stat, folder);
    api.reply(listing, { contents: [{ filename: "one.jpg" }] });
    api.reply(start, response);
    const { body } = await call(mcp, "sirv_delete_folder", args, true);
    expect(body.error.code).toBe("MISSING_JOB_ID");
    expect(api.requests.at(-1)?.route).toBe(start);
  });
}

it("verifies the folder even if a completed job has no deletion counts", async ({ api, mcp }) => {
  beginBatch(api);
  api.reply(poll, { progress: 0 });
  api.reply(poll, { progress: 100 });
  api.reply(stat, {}, 404);
  const { body } = await call(mcp, "sirv_delete_folder", args);
  expect(body).toMatchObject({
    success: true,
    verifiedGone: true,
    deleted: args.dirname,
    jobId: "job/2",
  });
  for (const key of ["filesDeleted", "foldersDeleted", "skipped"])
    expect(body).not.toHaveProperty(key);
  expect(api.requests.slice(-3).map((r) => r.route)).toEqual([poll, poll, stat]);
});

it("distinguishes an unavailable batch plan even when limits arrive as JSON text", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply(stat, folder);
  api.reply(listing, { contents: [{ filename: "x" }] });
  api.reply(start, {}, 429);
  api.reply(
    "GET /v2/account/limits",
    JSON.stringify({ "rest:post:files:batch:delete": { limit: 0 } }),
  );
  const { body } = await call(mcp, "sirv_delete_folder", args, true);
  expect(body.error.code).toBe("BATCH_DELETE_NOT_IN_PLAN");
  expect(api.requests.filter((r) => r.route === start)).toHaveLength(1);
});

it("refuses relative folder targets without contacting the API", async ({ api, mcp }) => {
  const result = await mcp.callTool({
    name: "sirv_delete_folder",
    arguments: { dirname: "relative", confirm: true },
  });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toMatch(/folder path must be absolute/i);
  expect(api.requests).toEqual([]);
});

it("still requires explicit confirmation when the account name cannot be resolved", async ({
  api,
  mcp,
}) => {
  for (const [tool, target] of [
    ["sirv_delete_folder", { dirname: "/files" }],
    ["sirv_delete_file", { filename: "/files/1.jpg" }],
  ] as const) {
    api.reply("GET /v2/account", {}, 503);
    const { body } = await call(mcp, tool, { ...target, confirm: false }, true);
    expect(body.error.code).toBe("CONFIRMATION_REQUIRED");
    const description =
      tool === "sirv_delete_folder"
        ? "the folder /files and everything inside it"
        : "the file /files/1.jpg";
    expect(body.error.message).toContain(`Confirming would delete ${description}.`);
    expect(body.error.message).not.toMatch(/undefined|null/);
  }
  expect(api.requests.some((r) => r.route.includes("/files/"))).toBe(false);
});

it("reports a missing folder without inventing an account name when the lookup fails", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", {}, 503);
  api.reply(stat, {}, 404);
  const { body } = await call(mcp, "sirv_delete_folder", args, true);
  expect(body.error.code).toBe("FOLDER_NOT_FOUND");
  expect(body.error.message).toContain("There is no folder /catalog. Nothing was deleted.");
  expect(api.requests.at(-1)?.route).toBe(stat);
});
