import { expect } from "vitest";
import { call, it } from "./sirv-fixture.js";

const dirname = "/catalog";
const filename = "/catalog/product.spin";
const stat = "GET /v2/files/stat";
const batch = "/v2/files/batch/delete";
const account = "GET /v2/account";

// Use wall time to exercise the same polling budgets in source, CLI and desktop.
// Each concurrent test has a separate HTTP server and MCP connection.
it.concurrent(
  "returns a pending ZIP and a usable job ID after the polling budget",
  { timeout: 50000 },
  async ({ api, mcp }) => {
    api.reply("POST /v2/files/zip", { id: "zip/1" });
    for (let i = 0; i < 15; i++) api.reply("GET /v2/files/zip", { progress: i === 0 ? 0 : 99 });
    const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
    expect(body).toMatchObject({ status: "processing", jobId: "zip/1" });
    expect(body.note).toMatch(/30s/);
    expect(body).not.toHaveProperty("result");
    expect(
      api.requests
        .filter((r) => r.route === "GET /v2/files/zip")
        .every((r) => r.query.id === "zip/1"),
    ).toBe(true);
  },
);

it.concurrent(
  "reports a slow batch as in progress and leaves the folder alone",
  { timeout: 30000 },
  async ({ api, mcp }) => {
    api.reply(account, { alias: "shop" });
    api.reply(stat, { isDirectory: true });
    api.reply("GET /v2/files/readdir", { contents: [{ name: "a.jpg" }] });
    api.reply(`POST ${batch}`, { id: "job/5" });
    for (let i = 1; i <= 8; i++)
      api.reply(`GET ${batch}`, { progress: i * 10, result: { deleted: { files: i } } });
    const { body } = await call(mcp, "sirv_delete_folder", { dirname, confirm: true });
    expect(body).toMatchObject({
      status: "in_progress",
      jobId: "job/5",
      progress: 80,
      success: false,
      filesDeleted: 8,
    });
    expect(body).not.toHaveProperty("deleted");
    expect(body.note).toContain(dirname);
    expect(api.requests.at(-1)?.query).toEqual({ id: "job/5" });
  },
);

it("reports denied batch creation without a second attempt or a status request", async ({
  api,
  mcp,
}) => {
  api.reply(account, { alias: "shop" });
  api.reply(stat, { isDirectory: true });
  api.reply("GET /v2/files/readdir", { contents: [{ name: "a.jpg" }] });
  api.reply(`POST ${batch}`, {}, 403);
  const { body } = await call(mcp, "sirv_delete_folder", { dirname, confirm: true }, true);
  expect(body.error.code).toBe("HTTP_403");
  expect(api.requests.at(-1)?.route).toBe(`POST ${batch}`);
});

it("does not report an update or issue a readback for a refused folder change", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/options", {}, 503);
  const { body } = await call(mcp, "sirv_folder_options", { dirname, allow_listing: false }, true);
  expect(body.error.code).toBe("HTTP_503");
  expect(body).not.toHaveProperty("updated");
  expect(api.requests.at(-1)?.body).toEqual({ allowListing: false });
});

it("stops before exporting when it cannot check for a collision", async ({ api, mcp }) => {
  api.reply(stat, {}, 503);
  const { body } = await call(
    mcp,
    "sirv_export_spin_360",
    { filename, marketplace: "amazon", identifier: "B0TEST" },
    true,
  );
  expect(body.error.code).toBe("HTTP_503");
  expect(api.requests.at(-1)?.route).toBe(stat);
});

for (const [marketplace, key] of [
  ["amazon", "asin"],
  ["walmart", "gtin"],
  ["homedepot", "omsid"],
  ["lowes", "barcode"],
  ["grainger", "sku"],
  ["msc", "mscid"],
] as const) {
  it(`checks the correct ZIP path and submits the retailer identifier for ${marketplace}`, async ({
    api,
    mcp,
  }) => {
    const identifier = "12345";
    const zip = marketplace === "msc" ? "/.Export/MSC-Spins/12345.zip" : "/catalog/12345.zip";
    const route = `POST /v2/files/spin2${marketplace}360`;
    api.reply(stat, {}, 404);
    api.reply(route, { filename: zip });
    api.reply(account, { cdnURL: "shop.sirv.com" });
    const { body } = await call(mcp, "sirv_export_spin_360", {
      filename,
      marketplace,
      identifier,
      spin_number: 2,
    });
    expect(api.requests.find((r) => r.route === stat)?.query).toEqual({ filename: zip });
    expect(api.requests.find((r) => r.route === route)?.body).toEqual({
      filename,
      [key]: identifier,
      ...(marketplace === "homedepot" ? { spinNumber: 2 } : {}),
    });
    expect(body.note).toMatch(/^The ZIP is saved at /);
    expect(body).not.toHaveProperty("moved");
    expect(body).not.toHaveProperty("replaced");
    expect(body).toMatchObject({ zip, url: `https://shop.sirv.com${zip}`, marketplace });
  });
}

for (const progress of [null, -1, "100"]) {
  it.concurrent(
    `keeps the ZIP job ID on a malformed progress report (${JSON.stringify(progress)})`,
    async ({ api, mcp }) => {
      api.reply("POST /v2/files/zip", { id: "zip/5" });
      api.reply("GET /v2/files/zip", progress === null ? null : { progress });
      const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
      expect(body).toMatchObject({
        status: "unknown",
        jobId: "zip/5",
        verificationError: {
          code: "INVALID_JOB_STATUS",
          message: expect.stringMatching(/progress/i),
        },
      });
    },
  );
}

for (const result of [undefined, null, "  ", true, {}]) {
  it.concurrent(
    `keeps a ZIP unconfirmed without archive data (${JSON.stringify(result)})`,
    async ({ api, mcp }) => {
      api.reply("POST /v2/files/zip", { id: "zip/6" });
      api.reply("GET /v2/files/zip", { progress: 100, result });
      const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
      expect(body).toMatchObject({
        status: "unknown",
        jobId: "zip/6",
        verificationError: {
          code: "MISSING_ZIP_RESULT",
          message: expect.stringMatching(/archive/i),
        },
      });
    },
  );
}

it.concurrent("retains a direct archive URL from a finished ZIP job", async ({ api, mcp }) => {
  const result = "https://cdn.example/test.zip";
  api.reply("POST /v2/files/zip", { id: "zip/7" });
  api.reply("GET /v2/files/zip", { progress: 100, result });
  const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
  expect(body).toEqual({ status: "completed", jobId: "zip/7", result });
});

it("limits ZIP diagnosis to the first 25 paths and names multiple missing files in order", async ({
  api,
  mcp,
}) => {
  const filenames = Array.from({ length: 26 }, (_, i) => `/${26 - i}.jpg`);
  api.reply("POST /v2/files/zip", { message: "Rejected" }, 400);
  for (let i = 0; i < 25; i++) api.reply(stat, {}, 404);
  const { body } = await call(mcp, "sirv_zip_files", { filenames }, true);
  expect(
    api.requests
      .filter((r) => r.route === stat)
      .map((r) => r.query.filename)
      .sort(),
  ).toEqual(filenames.slice(0, 25).sort());
  expect(body.error.code).toBe("ZIP_SOURCE_NOT_FOUND");
  expect(body.error.message).toContain("these paths do not exist");
  expect(body.error.message).toContain(filenames.slice(0, 25).sort().join(", "));
  expect(body.error.hint).toContain("sirv_list_folder");
});

it("keeps the original ZIP failure when none of the checks proves a path is missing", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/zip", { message: "Archive rejected" }, 400);
  api.reply(stat, {}, 403);
  const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] }, true);
  expect(body.error.message).toContain("Archive rejected");
});
