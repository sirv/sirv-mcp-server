import { expect } from "vitest";
import { call, it } from "./sirv-fixture.js";

const filename = "/shoot/blue.jpg";
const dirname = "/shoot";
const spin = "/shoot/shoe.spin";
const move = { from: filename, to: "/archive/blue.jpg" };
const account = "GET /v2/account";
const stat = "GET /v2/files/stat";

// Every registered tool has a real failure path through tools/call. The local
// upload uses a tiny file that ships in the repo. No network leaves loopback.
const failures: Record<string, [Record<string, unknown>, string, string?]> = {
  sirv_get_account_info: [{}, account],
  sirv_get_profile: [{}, account],
  sirv_get_user: [{ user_id: "someone" }, "GET /v2/user"],
  sirv_list_users: [{}, "GET /v2/account/users"],
  sirv_get_billing_plan: [{}, "GET /v2/billing/plan"],
  sirv_get_usage: [{ metric: "transfer" }, "GET /v2/stats/http"],
  sirv_search_files: [{ query: "*" }, "POST /v2/files/search"],
  sirv_list_folder: [{ dirname }, "GET /v2/files/readdir"],
  sirv_get_file_info: [{ filename }, stat],
  sirv_create_folder: [{ dirname }, "POST /v2/files/mkdir"],
  sirv_move_file: [move, "POST /v2/files/rename"],
  sirv_copy_file: [move, "POST /v2/files/copy"],
  sirv_delete_file: [{ filename, confirm: true }, "POST /v2/files/delete"],
  sirv_delete_folder: [{ dirname, confirm: true }, stat],
  sirv_folder_options: [{ dirname }, "GET /v2/files/options"],
  sirv_set_file_meta: [{ filename, title: "Blue" }, "POST /v2/files/meta"],
  sirv_zip_files: [{ filenames: [filename] }, "POST /v2/files/zip"],
  sirv_get_signed_url: [{ filename, expires_in: 60 }, "POST /v2/files/jwt"],
  sirv_upload_file: [
    { local_path: "manifest.json", dest_path: "/manifest.json" },
    "POST /v2/files/upload",
  ],
  sirv_fetch_url: [
    { url: "https://example.org/x.jpg", dest_path: filename },
    "POST /v2/files/fetch",
  ],
  sirv_build_image_url: [{ file_path: filename }, account, "NO_CDN_DOMAIN"],
  sirv_build_video_url: [{ file_path: "/a.mp4" }, account, "NO_CDN_DOMAIN"],
  sirv_get_spin_embed_code: [{ filename: spin }, account, "NO_CDN_DOMAIN"],
  sirv_explain_url: [{ url: "https://example.sirv.com/p%20bad%.jpg" }, "", "INVALID_URL"],
  sirv_video_to_spin: [{ filename: "/a.mp4" }, "POST /v2/files/video2spin"],
  sirv_spin_to_video: [{ filename: spin }, "POST /v2/files/spin2video"],
  sirv_export_spin_360: [
    { filename: spin, marketplace: "amazon", identifier: "B0TEST" },
    "POST /v2/files/spin2amazon360",
  ],
};

it("has a failure scenario for every desktop tool advertised by tools/list", async ({ mcp }) => {
  expect((await mcp.listTools()).tools.map((t) => t.name).sort()).toEqual(
    Object.keys(failures).sort(),
  );
});
for (const [name, [args, route, code]] of Object.entries(failures)) {
  it(`${name} returns an actionable error without claiming success`, async ({ api, mcp }) => {
    if (name.startsWith("sirv_delete_")) api.reply(account, { alias: "shop" });
    if (name === "sirv_spin_to_video") api.reply("GET /v2/files/download", {}, 404);
    if (["sirv_spin_to_video", "sirv_export_spin_360", "sirv_video_to_spin"].includes(name))
      api.reply(stat, {}, 404);
    if (route) api.reply(route, { message: "Service temporarily unavailable" }, 503);
    const { body, ui } = await call(mcp, name, args, true);
    expect(body.error.code).toBe(code ?? "HTTP_503");
    expect(body.error.message).toBeTruthy();
    expect(body).not.toHaveProperty("success");
    expect(ui).toBeUndefined();
    if (route) expect(api.requests.filter((r) => r.route === route)).toHaveLength(1);
  });
}

it("distinguishes unavailable metadata from a file with no tags", async ({ api, mcp }) => {
  api.reply(stat, { size: 2 });
  api.reply("GET /v2/files/meta", { message: "No access" }, 403);
  const { body } = await call(mcp, "sirv_get_file_info", { filename });
  expect(body).toMatchObject({ stat: { size: 2 }, meta: null, metaError: { code: "HTTP_403" } });
});

it("keeps a confirmed options change when the following read fails", async ({ api, mcp }) => {
  api.reply("POST /v2/files/options", {});
  api.reply("GET /v2/files/options", { message: "Unavailable" }, 503);
  const { body } = await call(mcp, "sirv_folder_options", {
    dirname,
    name_spins_after_folder: false,
  });
  expect(body).toMatchObject({
    dirname,
    updated: ["nameSpinsAfterFolder"],
    optionsError: { code: "HTTP_503" },
  });
  expect(api.requests[1]?.body).toEqual({ nameSpinsAfterFolder: false });
});

it("refuses an empty signed link instead of promising that a link works", async ({ api, mcp }) => {
  api.reply("POST /v2/files/jwt", {});
  const { body } = await call(mcp, "sirv_get_signed_url", { filename, expires_in: 300 }, true);
  expect(body.error.code).toBe("MISSING_SIGNED_URL");
});

it("refuses an empty product edit without making a write", async ({ api, mcp }) => {
  const { body } = await call(mcp, "sirv_set_file_meta", { filename, product: {} }, true);
  expect(body.error.code).toBe("NO_FIELDS");
  expect(body.error.message).toMatch(/metadata field/);
  expect(api.requests).toHaveLength(0);
});

it("names missing ZIP members without labelling unreadable files as absent", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/zip", { message: "Supplied data is not valid" }, 400);
  api.reply(stat, {}, 404);
  api.reply(stat, {}, 403);
  const { body } = await call(
    mcp,
    "sirv_zip_files",
    { filenames: [filename, "/secret.jpg"] },
    true,
  );
  expect(body.error.message).toContain(filename);
  expect(body.error.message).toContain("this path does not exist");
  expect(body.error.message).not.toContain("/secret.jpg");
});

for (const local_path of ["tests", "manifest.json/child", "/nonexistent/sirv-test-image"]) {
  it(`explains why it cannot upload ${local_path} before contacting Sirv`, async ({ api, mcp }) => {
    const { body } = await call(
      mcp,
      "sirv_upload_file",
      { local_path, dest_path: "/photo.jpg" },
      true,
    );
    expect(body.error.code).toBe(
      local_path.startsWith("/nonexistent") ? "LOCAL_FILE_NOT_FOUND" : "LOCAL_FILE_UNREADABLE",
    );
    expect(body.error.message).toContain(local_path);
    if (local_path === "tests") {
      expect(body.error.message).toContain("EISDIR");
      expect(body.error.hint).toMatch(/folder/i);
    } else if (local_path === "manifest.json/child") {
      expect(body.error.hint).toMatch(/permission/i);
    } else expect(body.error.hint).toMatch(/absolute path/i);
    expect(api.requests).toHaveLength(0);
  });
}

for (const [data, status, code] of [
  [{}, 200, "BAD_TOKEN_RESPONSE"],
  [{ token: "bad", expiresIn: 0 }, 200, "BAD_TOKEN_RESPONSE"],
  [{ message: "Down" }, 503, "HTTP_503"],
] as const) {
  it(`rejects ${JSON.stringify(data)} during sign-in and can reconnect`, async ({ api, mcp }) => {
    api.reply("POST /v2/token", data, status);
    const { body } = await call(mcp, "sirv_get_billing_plan", {}, true);
    expect(body.error.code).toBe(code);
    api.reply("GET /v2/billing/plan", { name: "Free" });
    expect((await call(mcp, "sirv_get_billing_plan")).body.name).toBe("Free");
  });
}

it("retains the ZIP job ID when the status endpoint is unavailable", async ({ api, mcp }) => {
  api.reply("POST /v2/files/zip", { id: "zip/1" });
  api.reply("GET /v2/files/zip", { message: "unavailable" }, 503);
  const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
  expect(body).toMatchObject({
    status: "unknown",
    jobId: "zip/1",
    verificationError: { code: "HTTP_503" },
  });
  expect(body.note).toMatch(/before retrying/i);
  expect(api.requests.at(-1)?.query).toEqual({ id: "zip/1" });
});

it("does not claim a ZIP is ready from 100 percent with no output", async ({ api, mcp }) => {
  api.reply("POST /v2/files/zip", { id: "zip/2" });
  api.reply("GET /v2/files/zip", { progress: 100, result: [] });
  const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
  expect(body).toMatchObject({
    status: "unknown",
    jobId: "zip/2",
    verificationError: { code: "MISSING_ZIP_RESULT" },
  });
});

it("does not invent a profile identity for an empty account", async ({ api, mcp }) => {
  api.reply(account, {});
  const { body } = await call(mcp, "sirv_get_profile", {}, true);
  expect(body.error.code).toBe("PROFILE_UNAVAILABLE");
});

it("explains how to repair malformed escapes without changing valid literal percents", async ({
  mcp,
}) => {
  for (const path of ["bad%", "invalid%xx", "partial%E2%82"]) {
    const { body } = await call(
      mcp,
      "sirv_explain_url",
      { url: `https://demo.sirv.com/${path}.png` },
      true,
    );
    expect(body.error).toMatchObject({
      code: "INVALID_URL",
      message: expect.stringMatching(/%25/),
    });
    const { body: repaired } = await call(mcp, "sirv_explain_url", {
      url: `https://demo.sirv.com/${encodeURIComponent(path)}.png`,
    });
    expect(repaired.file).toBe(`/${path}.png`);
  }
});

it("never promises a ZIP is ready from an invalid progress value", async ({ api, mcp }) => {
  api.reply("POST /v2/files/zip", { id: "zip/3" });
  api.reply("GET /v2/files/zip", { progress: 101, result: [{ filename: "incomplete.zip" }] });
  const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] });
  expect(body).toMatchObject({
    status: "unknown",
    jobId: "zip/3",
    verificationError: { code: "INVALID_JOB_STATUS" },
  });
});

it("preserves the missing source diagnosis when a ZIP job rejects its inputs during polling", async ({
  api,
  mcp,
}) => {
  api.reply("POST /v2/files/zip", { id: "zip/4" });
  api.reply("GET /v2/files/zip", { message: "Supplied data is not valid" }, 400);
  api.reply(stat, {}, 404);
  const { body } = await call(mcp, "sirv_zip_files", { filenames: [filename] }, true);
  expect(body.error.code).toBe("ZIP_SOURCE_NOT_FOUND");
  expect(body.error.message).toContain(filename);
});

it("shows the purpose and arguments of every file write before approval", async ({ mcp }) => {
  const { tools } = await mcp.listTools();
  expect(tools.find((t) => t.name === "sirv_fetch_url")?.annotations).toMatchObject({
    destructiveHint: true,
    openWorldHint: true,
  });
  for (const tool of tools.filter(
    (t) =>
      t.annotations?.destructiveHint ||
      ["sirv_folder_options", "sirv_create_folder", "sirv_zip_files"].includes(t.name),
  )) {
    expect(tool.title, tool.name).toMatch(/\S/);
    expect(tool.description, tool.name).toMatch(/\S/);
    for (const [key, param] of Object.entries(tool.inputSchema.properties ?? {})) {
      expect(param, `${tool.name}.${key}`).toMatchObject({
        description: expect.stringMatching(/\S/),
      });
    }
    if (tool.name.startsWith("sirv_delete_")) {
      expect(tool.description).toMatch(/confirm=true/);
      expect(tool.description).toContain("Trash");
    }
    if (tool.name === "sirv_fetch_url") {
      expect(tool.description).toContain("instead of sirv_upload_file");
      expect(tool.description).toContain("uploading a local file");
    }
  }
});
