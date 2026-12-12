import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { call, it } from "./sirv-fixture.js";

const account = {
  alias: "catalog",
  cdnURL: "catalog.sirv.com",
  dateCreated: "2019-01-01T00:00:00Z",
};
const filename = "/été/blue + white #1.png";

it("uploads the actual bytes, edits metadata and reads the same file back", async ({
  api,
  mcp,
}) => {
  const dir = await mkdtemp(join(tmpdir(), "sirv-upload-"));
  const local = join(dir, "blue + white #1.png");
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255, 0, 10]);
  try {
    await writeFile(local, bytes);
    api.reply("POST /v2/files/upload", new Response(null, { status: 204 }));
    const upload = await call(mcp, "sirv_upload_file", { local_path: local, dest_path: "/été/" });
    expect(upload.body).toEqual({ success: true, filename, bytes: 8 });
    expect(api.requests[1]).toMatchObject({
      query: { filename },
      headers: { "content-type": "image/png" },
      body: bytes,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const meta = {
    tags: ["blue", "sale"],
    title: "Blue shoe",
    description: "White laces",
    product: { id: "A/B" },
  };
  api.reply("POST /v2/files/meta", {});
  const saved = await call(mcp, "sirv_set_file_meta", { filename, ...meta });
  expect(saved.body).toEqual({ success: true, filename, set: Object.keys(meta) });
  expect(api.requests.at(-1)).toMatchObject({ query: { filename }, body: meta });
  api.reply("GET /v2/files/stat", { size: 8 });
  api.reply("GET /v2/files/meta", meta);
  expect((await call(mcp, "sirv_get_file_info", { filename })).body).toEqual({
    filename,
    stat: { size: 8 },
    meta,
  });
  expect(api.requests.slice(-2).map((r) => r.query)).toEqual([{ filename }, { filename }]);
});

it("preserves the search order, total and full paths in the text and the gallery", async ({
  api,
  mcp,
}) => {
  const paths = [filename, "/a.png"];
  api.reply("POST /v2/files/search", {
    total: 345,
    hits: paths.map((filename) => ({ _source: { filename } })),
  });
  api.reply("GET /v2/account", account);
  const sort = { "filename.raw": "desc" };
  const { body, ui } = await call(mcp, "sirv_search_files", {
    query: "extension:.png",
    from: 100,
    size: 2,
    sort,
    include_trash: true,
  });
  expect(api.requests[1]?.body).toEqual({ query: "extension:.png", from: 100, size: 2, sort });
  expect(body).toMatchObject({ total: 345, returned: 2, files: paths.map((path) => ({ path })) });
  expect(ui).toMatchObject({ total: 345, items: body.files, cdnBase: "https://catalog.sirv.com" });
});

it("rejects oversized pages and offsets beyond Sirv's 1000-hit search window before sending", async ({
  api,
  mcp,
}) => {
  for (const paging of [{ size: 101 }, { from: 1000 }, { from: 950, size: 51 }]) {
    const result = await mcp.callTool({
      name: "sirv_search_files",
      arguments: { query: "*", ...paging },
    });
    expect(result.isError).toBe(true);
  }
  expect(api.requests).toEqual([]);
});

it("limits a final implicit page to the remaining search window", async ({ api, mcp }) => {
  api.reply("POST /v2/files/search", { hits: [], total: 999 });
  api.reply("GET /v2/account", account);
  const { body } = await call(mcp, "sirv_search_files", { query: "*", from: 999 });
  expect(api.requests[1]?.body).toMatchObject({ from: 999, size: 1 });
  expect(body.query).toContain("Trash");
});

it("lists root by default and passes the continuation token intact on page two", async ({
  api,
  mcp,
}) => {
  const continuation = "next+/= &";
  api.reply("GET /v2/files/readdir", {
    contents: [{ filename: "raw", isDirectory: true }],
    continuation,
  });
  api.reply("GET /v2/account", account);
  api.reply("GET /v2/files/readdir", { contents: [{ filename: "shoe.jpg" }] });
  const first = await call(mcp, "sirv_list_folder");
  expect(first.ui).toMatchObject({ continuation, items: [{ path: "/raw", isDirectory: true }] });
  const last = await call(mcp, "sirv_list_folder", { continuation: first.body.continuation });
  expect(last.ui).toMatchObject({ items: [{ path: "/shoe.jpg" }] });
  expect(last.ui).not.toHaveProperty("continuation");
  expect(api.requests.filter((r) => r.route.endsWith("readdir")).map((r) => r.query)).toEqual([
    { dirname: "/" },
    { dirname: "/", continuation },
  ]);
});

it("reports a failed URL import even when the batch request returns HTTP 200", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/fetch", [{ filename, success: false, error: "NotFound" }]);
  const { body } = await call(
    mcp,
    "sirv_fetch_url",
    { url: "https://example.org/missing.jpg", dest_path: filename },
    true,
  );
  expect(body.error.message).toContain("NotFound");
  expect(body).not.toHaveProperty("fetched");
});

it("fetches one remote file into the requested destination", async ({ api, mcp }) => {
  const url = "https://example.org/a.jpg?v=1&x=2";
  api.reply("POST /v2/files/fetch", [{ filename, success: true }]);
  const { body } = await call(mcp, "sirv_fetch_url", { url, dest_path: filename });
  expect(body.fetched).toBe(filename);
  expect(api.requests[1]?.body).toEqual([{ filename, url }]);
});

it("copies, renames and deletes only the confirmed destination", async ({ api, mcp }) => {
  const copy = "/copy.png";
  const renamed = "/backup #1.png";
  api.reply("POST /v2/files/copy", {});
  api.reply("POST /v2/files/rename", {});
  api.reply("GET /v2/account", account);
  const copied = await call(mcp, "sirv_copy_file", { from: filename, to: copy });
  expect(copied.body).toEqual({ success: true, from: filename, to: copy });
  const moved = await call(mcp, "sirv_move_file", { from: copy, to: renamed });
  expect(moved.body).toEqual({ success: true, from: copy, to: renamed });
  const refusal = await call(mcp, "sirv_delete_file", { filename: renamed }, true);
  expect(refusal.body.error.message).toContain("catalog");
  expect(refusal.body.error.message).toContain(renamed);
  expect(refusal.body.error.hint).toContain("confirm=true");
  expect(api.requests.some((r) => r.route.endsWith("delete"))).toBe(false);
  api.reply("POST /v2/files/delete", {});
  const deleted = await call(mcp, "sirv_delete_file", { filename: renamed, confirm: true });
  expect(deleted.body).toMatchObject({
    success: true,
    account: "catalog",
    deleted: renamed,
    recovery: expect.stringContaining("Trash"),
  });
  expect(api.requests.filter((r) => r.route.includes("/files/")).map((r) => r.query)).toEqual([
    { from: filename, to: copy },
    { from: copy, to: renamed },
    { filename: renamed },
  ]);
});

it("creates a folder, switches off public listing and reads back the saved options", async ({
  api,
  mcp,
}) => {
  const dirname = "/Shop #1";
  api.reply("POST /v2/files/mkdir", {});
  api.reply("POST /v2/files/options", {});
  api.reply("GET /v2/files/options", { allowListing: false, scanSpins: true });
  const created = await call(mcp, "sirv_create_folder", { dirname });
  expect(created.body).toEqual({ success: true, created: dirname });
  const { body } = await call(mcp, "sirv_folder_options", { dirname, allow_listing: false });
  expect(api.requests[1]?.query).toEqual({ dirname });
  expect(api.requests[2]).toMatchObject({
    body: { allowListing: false },
    query: { filename: dirname },
  });
  expect(api.requests[3]?.query).toEqual({ filename: dirname });
  expect(body.options).toEqual({ allowListing: false, scanSpins: true });
});

it("does not claim a folder was deleted if verification still finds it", async ({ api, mcp }) => {
  api.reply("GET /v2/account", account);
  api.reply("GET /v2/files/stat", { isDirectory: true });
  api.reply("GET /v2/files/readdir", { contents: [] });
  api.reply("POST /v2/files/delete", {});
  api.reply("GET /v2/files/stat", { isDirectory: true });
  const { body } = await call(mcp, "sirv_delete_folder", { dirname: "/tmp", confirm: true });
  expect(body.success).toBe(false);
  expect(body).not.toHaveProperty("deleted");
});

it("returns a completed ZIP with a real job id and the download link", async ({ api, mcp }) => {
  const result = [{ filename: "photos.zip", url: "https://example.org/photos.zip" }];
  api.reply("POST /v2/files/zip", { id: "zip/1" });
  api.reply("GET /v2/files/zip", { progress: 100, result });
  const { body } = await call(mcp, "sirv_zip_files", {
    filenames: [filename],
    zip_filename: "photos.zip",
  });
  expect(api.requests[1]?.body).toEqual({ filenames: [filename], zipFilename: "photos.zip" });
  expect(api.requests[2]?.query).toEqual({ id: "zip/1" });
  expect(body).toEqual({ status: "completed", jobId: "zip/1", result });
});

for (const id of [undefined, "  ", { job: 1 }, null]) {
  it(`never polls a ZIP with an unusable job ID (${JSON.stringify(id)})`, async ({ api, mcp }) => {
    api.reply("POST /v2/files/zip", id === null ? null : { id });
    const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] }, true);
    expect(body.error.code).toBe("ZIP_JOB_UNKNOWN");
    expect(body.error.message).toMatch(/job id/i);
    expect(api.requests.at(-1)?.route).toBe("POST /v2/files/zip");
  });
}

it("explains why empty titles and descriptions cannot clear metadata, but accepts an empty tag list", async ({
  api,
  mcp,
}) => {
  for (const field of ["title", "description"]) {
    const { body } = await call(mcp, "sirv_set_file_meta", { filename, [field]: "" }, true);
    expect(body.error.code).toBe("CANNOT_CLEAR_META");
    expect(body.error.message).toMatch(/nothing was changed/i);
    expect(body.error.hint).toMatch(/Sirv app/);
  }
  expect(api.requests).toEqual([]);
  api.reply("POST /v2/files/meta", {});
  await call(mcp, "sirv_set_file_meta", { filename, tags: [] });
  expect(api.requests.at(-1)?.body).toEqual({ tags: [] });
});

it("does not encourage retries when the plan allows zero batch deletes", async ({ api, mcp }) => {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply("GET /v2/files/stat", { isDirectory: true });
  api.reply("GET /v2/files/readdir", { contents: [{ filename: "shoe.jpg" }] });
  api.reply(
    "POST /v2/files/batch/delete",
    {
      message:
        "Rate limit exceeded (0). Please stop sending requests until tomorrow, then try again.",
    },
    429,
    { "X-RateLimit-Limit": "0", "Retry-After": "0" },
  );
  api.reply("GET /v2/account/limits", { "rest:post:files:batch:delete": { limit: 0 } });
  const { body } = await call(
    mcp,
    "sirv_delete_folder",
    { dirname: "/photos", confirm: true },
    true,
  );
  expect(body.error).toMatchObject({ code: "BATCH_DELETE_NOT_IN_PLAN" });
  expect(body.error.message).toMatch(/plan/i);
  expect(JSON.stringify(body)).not.toMatch(/try again|stop sending requests/i);
});

it("does not poll for a folder deletion without a valid job identifier", async ({ api, mcp }) => {
  api.reply("GET /v2/account", account);
  api.reply("GET /v2/files/stat", { isDirectory: true });
  api.reply("GET /v2/files/readdir", { contents: [{ filename: "a.jpg" }] });
  api.reply("POST /v2/files/batch/delete", {});
  const { body } = await call(
    mcp,
    "sirv_delete_folder",
    { dirname: "/photos", confirm: true },
    true,
  );
  expect(body.error.code).toBe("MISSING_JOB_ID");
  expect(body.error.message).toMatch(/job id/i);
});

it("excludes the account Trash by path without hiding live products in Trash cans", async ({
  api,
  mcp,
}) => {
  const path = "/products/Trash cans/bin.png";
  const query = 'dirname.raw:"/products/Trash cans" OR meta.tags:bin';
  api.reply("POST /v2/files/search", { total: 1, hits: [{ _source: { filename: path } }] });
  api.reply("GET /v2/account", account);
  const { body, ui } = await call(mcp, "sirv_search_files", { query });
  // Both branches of the query must use Sirv's path hierarchy field.
  const expected = `(${query}) AND NOT dirname.paths:\\/.Trash`;
  expect(api.requests[1]?.body).toMatchObject({ query: expected });
  expect(body.query).toBe(expected);
  expect(body.files).toMatchObject([{ path }]);
  expect(ui).toMatchObject({ items: body.files });
});

it("allows a page ending exactly at hit 1000 and explains a one-hit overflow", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/search", { hits: [], total: 1000 });
  api.reply("GET /v2/account", account);
  await call(mcp, "sirv_search_files", { query: "*", from: 950, size: 50 });
  expect(api.requests[1]?.body).toMatchObject({ from: 950, size: 50 });
  const overflow = await call(mcp, "sirv_search_files", { query: "*", from: 950, size: 51 }, true);
  expect(overflow.body.error).toMatchObject({
    code: "SEARCH_WINDOW_EXCEEDED",
    message: expect.stringContaining("size <= 50"),
  });
});

it("reads only the file stat when metadata is disabled", async ({ api, mcp }) => {
  api.reply("GET /v2/files/stat", { size: 8 });
  const { body } = await call(mcp, "sirv_get_file_info", { filename, include_meta: false });
  expect(body).toEqual({ filename, stat: { size: 8 } });
  expect(api.requests.map((r) => r.route)).toEqual(["POST /v2/token", "GET /v2/files/stat"]);
});

for (const response of [
  null,
  [],
  [{ success: true, filename: "/other.png" }],
  [{ success: true }, { success: true }],
  { "0": { success: true }, length: 1 },
]) {
  it(`does not confirm an import with an unrelated or absent receipt ${JSON.stringify(response)}`, async ({
    api,
    mcp,
  }) => {
    api.reply("POST /v2/files/fetch", response);
    const { body } = await call(
      mcp,
      "sirv_fetch_url",
      { url: "https://example.org/file.png", dest_path: filename },
      true,
    );
    expect(body.error.code).toBe("FETCH_FAILED");
    expect(body.error.message).toContain(filename);
    expect(body.error.hint).toMatch(/verify the destination/);
    expect(body.error.message).toMatch(/different file|missing success status/);
    expect(body).not.toHaveProperty("fetched");
  });
}

it("writes only selected folder settings including explicit false values", async ({ api, mcp }) => {
  const dirname = "/Spin #2";
  api.reply("POST /v2/files/options", {});
  api.reply("GET /v2/files/options", { scanSpins: false, allowListing: true });
  const { body } = await call(mcp, "sirv_folder_options", { dirname, scan_spins: false });
  expect(body).toEqual({
    dirname,
    updated: ["scanSpins"],
    options: { scanSpins: false, allowListing: true },
  });
  expect(api.requests[1]).toMatchObject({
    query: { filename: dirname },
    body: { scanSpins: false },
  });
});

it("keeps the explicit upload destination and derives the media type from that name", async ({
  api,
  mcp,
}) => {
  for (const [ext, contentType] of Object.entries({
    JPG: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    svg: "image/svg+xml",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    pdf: "application/pdf",
    bin: "application/octet-stream",
    constructor: "application/octet-stream",
    ["__proto__"]: "application/octet-stream",
  })) {
    const dest_path = `/folder #1/new name.${ext}`;
    api.reply("POST /v2/files/upload", new Response(null, { status: 204 }));
    const { body } = await call(mcp, "sirv_upload_file", {
      local_path: "manifest.json",
      dest_path,
    });
    expect(body).toMatchObject({ success: true, filename: dest_path });
    expect(api.requests.at(-1)).toMatchObject({
      query: { filename: dest_path },
      headers: { "content-type": contentType },
    });
  }
});

it("reports what changed when a title cannot be cleared alongside a tag update", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/meta", {});
  const { body } = await call(mcp, "sirv_set_file_meta", { filename, title: " ", tags: ["keep"] });
  expect(body).toMatchObject({ success: true, not_cleared: ["title"], set: ["tags"] });
  expect(body.note).toMatch(/cannot be removed.*Sirv app/);
  expect(api.requests.at(-1)?.body).toEqual({ tags: ["keep"] });
});
