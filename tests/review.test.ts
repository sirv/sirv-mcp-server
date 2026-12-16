import { expect } from "vitest";
import { isJobFailure, jobProgress } from "../src/errors.js";
import { WIDGETS } from "../src/ui/index.js";
import { enlargementNote } from "../src/url.js";
import { type Api, call, it } from "./sirv-fixture.js";

// Regressions found reviewing the 0.8.16 fix branch, each checked against the
// Sirv REST API source or a live account.

const stat = "GET /v2/files/stat";
const listing = "GET /v2/files/readdir";
const startDelete = "POST /v2/files/batch/delete";
const pollDelete = "GET /v2/files/batch/delete";
const args = { dirname: "/catalog", confirm: true };

function beginBatch(api: Api) {
  api.reply("GET /v2/account", { alias: "shop" });
  api.reply(stat, { isDirectory: true });
  api.reply(listing, { contents: [{ filename: "one.jpg" }] });
  api.reply(startDelete, { id: "job/9" });
}

// Sirv's job record has no "progress" until a worker picks the job up, and the
// first poll follows the POST at once. Reading that as a malformed answer made
// a normal delete report "status is unknown" without waiting or verifying.
it("keeps polling a delete job that has not started yet", async ({ api, mcp }) => {
  beginBatch(api);
  api.reply(pollDelete, {});
  api.reply(pollDelete, { progress: 100, result: { deleted: { files: 1, dirs: 1 } } });
  api.reply(stat, {}, 404);
  const { body } = await call(mcp, "sirv_delete_folder", args);
  expect(body).toMatchObject({
    success: true,
    verifiedGone: true,
    deleted: "/catalog",
    filesDeleted: 1,
  });
  expect(body).not.toHaveProperty("status");
});

// The status endpoint turns a failed job into HTTP 400. That is Sirv's answer
// about the job, not an unknown.
it("reports a delete job that Sirv says failed as an error", async ({ api, mcp }) => {
  beginBatch(api);
  api.reply(pollDelete, { message: "EACCES: permission denied" }, 400);
  const { body } = await call(mcp, "sirv_delete_folder", args, true);
  expect(body.error.message).toContain("EACCES: permission denied");
  expect(body).not.toHaveProperty("status");
});

const zip = { filenames: ["/shoot/blue.jpg"] };

it("keeps polling a ZIP job that has not started yet", async ({ api, mcp }) => {
  api.reply("POST /v2/files/zip", { id: "zip/9" });
  api.reply("GET /v2/files/zip", {});
  api.reply("GET /v2/files/zip", { progress: 100, result: [{ filename: "/a.zip" }] });
  const { body } = await call(mcp, "sirv_zip_files", zip);
  expect(body).toMatchObject({ status: "completed", jobId: "zip/9" });
});

// 429 on the status request is how Sirv reports an archive over the plan's ZIP
// size limit. It came back as a non-error "unknown".
it("reports a ZIP over the plan's size limit as an error", async ({ api, mcp }) => {
  api.reply("POST /v2/files/zip", { id: "zip/10" });
  api.reply(
    "GET /v2/files/zip",
    { message: "ZIP max file size limit reached (500000000). Retry after 2026-12-13T12:00:00Z" },
    429,
  );
  const { body } = await call(mcp, "sirv_zip_files", zip, true);
  expect(body.error.message).toContain("ZIP max file size limit reached");
  expect(body).not.toHaveProperty("status");
});

it("tells a pending or malformed job answer from a failed job", () => {
  expect(jobProgress({})).toBe(0);
  expect(jobProgress({ result: {} })).toBe(0);
  expect(jobProgress({ progress: 40 })).toBe(40);
  for (const bad of [
    null,
    undefined,
    "",
    { progress: null },
    { progress: "100" },
    { progress: 101 },
  ])
    expect(jobProgress(bad), JSON.stringify(bad)).toBeUndefined();
  expect(isJobFailure(new Error("network"))).toBe(false);
});

// Hosts fill an unused optional string with "". That must mean "not given",
// not "an override that names no domain".
for (const account_alias of ["", "   "]) {
  it(`builds URLs on the account's domain when account_alias is ${JSON.stringify(account_alias)}`, async ({
    api,
    mcp,
  }) => {
    api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
    api.reply(stat, { isDirectory: false });
    const image = await call(mcp, "sirv_build_image_url", {
      file_path: "/shoe.jpg",
      width: 400,
      account_alias,
    });
    expect(image.body.url).toBe("https://shop.sirv.com/shoe.jpg?w=400");
    const video = await call(mcp, "sirv_build_video_url", { file_path: "/a.mp4", account_alias });
    expect(video.body.url).toBe("https://shop.sirv.com/a.mp4");
    const spin = await call(mcp, "sirv_get_spin_embed_code", {
      filename: "https://other.sirv.com/x.spin",
      account_alias,
      inline_preview: false,
    });
    expect(spin.body.viewer_url).toBe("https://other.sirv.com/x.spin");
  });
}

// Sirv answers a failed import with HTTP 200 and the cause inside "attempts".
it("says why an import failed and when Sirv will try the URL again", async ({ api, mcp }) => {
  api.reply("POST /v2/files/fetch", [
    {
      filename: "/imports/a.jpg",
      success: false,
      attempted: true,
      retryAfter: "2026-12-13T12:00:00.000Z",
      attempts: [
        { statusCode: 503, error: { message: "Service unavailable" } },
        { statusCode: 404, error: { message: "Not Found." } },
      ],
    },
  ]);
  const { body } = await call(
    mcp,
    "sirv_fetch_url",
    { url: "https://example.org/missing.jpg", dest_path: "/imports/a.jpg" },
    true,
  );
  expect(body.error.code).toBe("FETCH_FAILED");
  expect(body.error.message).toContain("Not Found; the source answered HTTP 404");
  expect(body.error.message).not.toContain("missing success status");
  expect(body.error.hint).toContain("2026-12-13T12:00:00.000Z");
});

it("still says a receipt without a success field is unconfirmed", async ({ api, mcp }) => {
  api.reply("POST /v2/files/fetch", [{ filename: "/imports/a.jpg" }]);
  const { body } = await call(
    mcp,
    "sirv_fetch_url",
    { url: "https://example.org/a.jpg", dest_path: "/imports/a.jpg" },
    true,
  );
  expect(body.error.message).toContain("missing success status");
});

// account_alias accepts any host, so on the hosted server the inline preview
// was a way to make the server request an internal address.
for (const account_alias of ["http://169.254.169.254", "localhost:9200", "cdn.example.com"]) {
  it(`does not download a preview from ${account_alias}`, async ({ api, mcp }) => {
    api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
    const { content, body } = await call(mcp, "sirv_get_spin_embed_code", {
      filename: "/x.spin",
      account_alias,
    });
    expect(content.map((block) => block.type)).toEqual(["text"]);
    expect(body.note).toContain("No preview image is attached");
    // The address itself is still built: that is string work, not a request.
    expect(body.viewer_url).toContain("/x.spin");
    expect(api.requests.map((r) => r.route)).toEqual(["POST /v2/token", "GET /v2/account"]);
  });
}

// A GIF asked for at 1200px is many megabytes; the first download used to be
// that one.
it("starts the inline preview at 400px however large a preview is asked for", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", { cdnURL: api.url });
  api.reply("GET /big.spin", new Response("gif", { headers: { "content-type": "image/gif" } }));
  const { content, body } = await call(mcp, "sirv_get_spin_embed_code", {
    filename: "/big.spin",
    preview_width: 1200,
  });
  const downloads = api.requests.filter((r) => r.route === "GET /big.spin");
  expect(downloads.map((r) => r.query.w)).toEqual(["400"]);
  expect(content[0]).toMatchObject({ type: "image", mimeType: "image/gif" });
  // The link the user gets is still the size they asked for.
  expect(body.animated_preview_url).toContain("w=1200");
});

// Checked against a live account: contentType:image/* is rejected (the slash
// opens a regular expression), contentType:image\/* finds the images.
it("escapes the slash of a wildcard content type", async ({ api, mcp }) => {
  api.reply("POST /v2/files/search", { hits: [], total: 0 });
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  await call(mcp, "sirv_search_files", {
    query: "contentType:image/* AND -contentType:*/svg+xml AND contentType:video/mp4",
    include_trash: true,
  });
  const sent = api.requests.find((r) => r.route === "POST /v2/files/search")?.body as {
    query: string;
  };
  expect(sent.query).toBe(
    'contentType:image\\/* AND -contentType:*\\/svg+xml AND contentType:"video/mp4"',
  );
});

// width 400 with extra_params w=600 gave a 600px URL and said nothing.
it("says when extra_params replaced a named argument", async ({ api, mcp }) => {
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  api.reply(stat, { meta: { width: 1200, height: 674 } });
  const { body, ui } = await call(mcp, "sirv_build_image_url", {
    file_path: "/look.jpg",
    width: 400,
    quality: 70,
    extra_params: { w: 600, q: 70, "vignette.value": 40 },
  });
  expect(body.url).toContain("w=600");
  expect(body.summary).toContain("600xauto");
  expect(body.notes).toEqual(["extra_params w=600 replaced width=400; the URL uses 600."]);
  expect(ui).toMatchObject({ notes: body.notes });

  const video = await call(mcp, "sirv_build_video_url", {
    file_path: "/a.mp4",
    width: 400,
    extra_params: { w: 600 },
  });
  expect(video.body.notes).toEqual(body.notes);
});

it("says when the size asked for is larger than the original", async ({ api, mcp }) => {
  api.reply("GET /v2/account", { cdnURL: "shop.sirv.com" });
  api.reply(stat, { meta: { width: 1200, height: 674 } });
  api.reply(stat, { meta: { width: 1200, height: 674 } });
  const big = await call(mcp, "sirv_build_image_url", { file_path: "/look.jpg", width: 3000 });
  expect(big.body.notes).toHaveLength(1);
  expect(big.body.notes[0]).toContain("The original is 1200x674");
  expect(big.body.notes[0]).toContain("enlarges it");
  const small = await call(mcp, "sirv_build_image_url", { file_path: "/look.jpg", width: 400 });
  expect(small.body).not.toHaveProperty("notes");
});

// Each case was measured on a 1200x674 original on the Sirv CDN.
it("knows which sizes Sirv enlarges", () => {
  const look = { width: 1200, height: 674 };
  const note = (query: Record<string, string>) => enlargementNote(query, look);
  for (const query of [
    { w: "3000" },
    { s: "3000" },
    { thumbnail: "1000" },
    { w: "3000", h: "700" },
    { w: "600", h: "1000", "scale.option": "ignore" },
  ] as Record<string, string>[])
    expect(note(query), JSON.stringify(query)).toContain("enlarges it");
  expect(note({ w: "3000", "scale.option": "noup" })).toContain("does not enlarge");
  for (const query of [
    {},
    { w: "1200" },
    { w: "3000", h: "400" },
    { w: "3000", profile: "shop" },
    { w: "3000", cw: "100" },
    { w: "50%" },
  ] as Record<string, string>[])
    expect(note(query), JSON.stringify(query)).toBeUndefined();
  expect(enlargementNote({ w: "3000" }, undefined)).toBeUndefined();
});

it("shows the notes in the preview widget", () => {
  expect(WIDGETS.imagePreview.html).toContain('id="sv-notes"');
});
