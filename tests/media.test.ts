import { expect } from "vitest";
import { call, it } from "./sirv-fixture.js";

const domain = { cdnURL: "shop.sirv.com" };
const spin = "/Spins/Blue Shoe.spin";

it("uses actual Sirv daily buckets for transfer, requests and the plan plus extra storage", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account/storage", {
    used: 126170000,
    plan: 400000000,
    extra: 100000000,
    files: 50,
  });
  api.reply("GET /v2/stats/http", {
    "1593648000000": { total: { count: 6, size: 200000000 } },
    "1593561600000": { total: { count: 3, size: 700000000 } },
  });
  const period = { from: "2020-07-01", to: "2020-07-02" };
  const { ui } = await call(mcp, "sirv_get_usage", period);
  expect(api.requests.find((r) => r.route.endsWith("/http"))?.query).toEqual(period);
  expect(ui).toMatchObject({
    storage: { used: 126170000, total: 500000000, files: 50 },
    transfer: {
      ...period,
      total: 900000000,
      requests: 9,
      series: [
        { label: "2020-07-01", bytes: 700000000 },
        { label: "2020-07-02", bytes: 200000000 },
      ],
    },
  });
});

it("keeps working after a transient CDN lookup failure, then reuses the recovered domain", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", { message: "unavailable" }, 503);
  const args = { file_path: "/blue #1.jpg", width: 400, format: "webp" };
  await call(mcp, "sirv_build_image_url", args, true);
  api.reply("GET /v2/account", domain);
  api.reply("GET /v2/files/stat", { size: 600 });
  const image = await call(mcp, "sirv_build_image_url", args);
  expect(image.body.url).toBe("https://shop.sirv.com/blue%20%231.jpg?w=400&format=webp");
  expect(image.ui).toMatchObject({ url: image.body.url });
  const video = await call(mcp, "sirv_build_video_url", {
    file_path: "/shoe.mp4",
    height: 720,
    format: "webm",
  });
  expect(video.body.url).toBe("https://shop.sirv.com/shoe.mp4?h=720&format=webm");
  const parsed = await call(mcp, "sirv_explain_url", { url: image.body.url });
  expect(parsed.body.file).toBe(args.file_path);
  expect(parsed.body.transforms).toMatchObject([
    { param: "w", value: "400" },
    { param: "format", value: "webp" },
  ]);
});

it("quotes a bare video MIME type for Lucene without changing quoted values", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", domain);
  for (const type of ["video/mp4", '"video/mp4"']) {
    api.reply("POST /v2/files/search", { hits: [{ filename: "/shoe.mp4" }], total: 1 });
    const query = `contentType:${type} AND meta.tags:shoe`;
    const { body } = await call(mcp, "sirv_search_files", { query, include_trash: true });
    expect(body.query).toBe('contentType:"video/mp4" AND meta.tags:shoe');
    expect(api.requests.filter((r) => r.route.endsWith("/search")).at(-1)?.body).toMatchObject({
      query: body.query,
    });
    expect(body.files[0].path).toBe("/shoe.mp4");
  }
});

it("reports the actual 600x600 video size despite an 800x600 filename at default settings", async ({
  api,
  mcp,
}) => {
  const filename = "/Spins/Blue Shoe 800x600.mp4";
  api.reply("GET /v2/files/download", {}, 404);
  api.reply("GET /v2/files/stat", {}, 404);
  api.reply("POST /v2/files/spin2video", { filename });
  api.reply("GET /v2/files/stat", { meta: { width: 600, height: 600, duration: 3 } });
  api.reply("GET /v2/account", domain);
  const { body } = await call(mcp, "sirv_spin_to_video", { filename: spin });
  expect(api.requests.find((r) => r.route.endsWith("/spin2video"))?.body).toEqual({
    filename: spin,
    options: {},
  });
  expect(body.url).toBe("https://shop.sirv.com/Spins/Blue%20Shoe%20800x600.mp4");
  expect(body).toMatchObject({ width: 600, height: 600, duration: 3 });
  expect(api.requests.filter((r) => r.route.endsWith("/stat")).at(-1)?.query).toEqual({ filename });
});

it("converts a trimmed video to a spin and renders all rows to the requested folder", async ({
  api,
  mcp,
}) => {
  const options = { start: 0, end: 12, frames: 36 };
  api.reply("POST /v2/files/video2spin", { filename: spin });
  const video = "/source.mp4";
  const made = await call(mcp, "sirv_video_to_spin", { filename: video, ...options });
  expect(api.requests[1]?.body).toEqual({ filename: video, options });
  const from = "/Spins/Blue Shoe.mp4";
  const to = "/exports/Blue Shoe.mp4";
  api.reply("GET /v2/files/download", {}, 404);
  api.reply("GET /v2/files/stat", {}, 404);
  api.reply("GET /v2/files/stat", {}, 404);
  api.reply("POST /v2/files/spin2video", { filename: from });
  api.reply("POST /v2/files/rename", {});
  api.reply("GET /v2/account", domain);
  api.reply("GET /v2/files/stat", { message: "Media indexing" }, 404);
  api.reply("GET /v2/files/stat", {}, 404);
  const render = { width: 720, height: 720, row: "all", loops: 2 };
  const { body } = await call(mcp, "sirv_spin_to_video", {
    filename: made.body.filename,
    ...render,
    destination_folder: "/exports/",
  });
  expect(api.requests.find((r) => r.route.endsWith("/spin2video"))?.body).toEqual({
    filename: spin,
    options: render,
  });
  expect(api.requests.find((r) => r.route.endsWith("/rename"))?.query).toEqual({ from, to });
  const postRender = api.requests.slice(
    api.requests.findIndex((r) => r.route.endsWith("/spin2video")) + 1,
  );
  expect(postRender.filter((r) => r.route.endsWith("/stat")).map((r) => r.query.filename)).toEqual([
    from,
    to,
  ]);
  expect(body).not.toHaveProperty("width");
  expect(body).not.toHaveProperty("height");
  expect(body.note).toMatch(/dimensions/i);
  expect(body).toMatchObject({
    filename: to,
    url: "https://shop.sirv.com/exports/Blue%20Shoe.mp4",
  });
});

it("keeps the actual ZIP path and explains a refused move instead of inventing a download URL", async ({
  api,
  mcp,
}) => {
  const zip = "/Spins/B0 TEST.zip";
  for (let i = 0; i < 3; i++) api.reply("GET /v2/files/stat", {}, 404);
  api.reply("POST /v2/files/spin2amazon360", { filename: zip });
  api.reply("POST /v2/files/rename", { message: "Access denied" }, 403);
  api.reply("GET /v2/account", domain);
  const { body } = await call(mcp, "sirv_export_spin_360", {
    filename: spin,
    marketplace: "amazon",
    identifier: "B0TEST1234",
    destination_folder: "/exports",
  });
  expect(api.requests.find((r) => r.route.endsWith("/spin2amazon360"))?.body).toEqual({
    filename: spin,
    asin: "B0TEST1234",
  });
  expect(api.requests.find((r) => r.route.endsWith("/rename"))?.query).toEqual({
    from: zip,
    to: "/exports/B0 TEST.zip",
  });
  expect(body).toMatchObject({
    zip,
    moved: false,
    url: "https://shop.sirv.com/Spins/B0%20TEST.zip",
  });
  expect(body.note).toContain("/exports");
});

it("embeds the selected spin without forced dimensions and uses the poster when the GIF is too big", async ({
  api,
  mcp,
}) => {
  api.reply(
    "GET /shoe.spin",
    new Response(Buffer.alloc(700001), { headers: { "content-type": "image/gif" } }),
  );
  api.reply(
    "GET /shoe.spin",
    new Response("poster", { headers: { "content-type": "image/jpeg" } }),
  );
  // The preview is downloaded only from a sirv.com domain or the account's
  // own, so the fixture stands in as the account's CDN domain.
  api.reply("GET /v2/account", { cdnURL: api.url });
  const { content, body, ui } = await call(mcp, "sirv_get_spin_embed_code", {
    filename: "/shoe.spin",
    preview_width: 200,
  });
  expect(
    api.requests.filter((r) => r.route === "GET /shoe.spin").map((r) => r.query),
  ).toMatchObject([
    { w: "200", image: "37" },
    { thumb: "", w: "200" },
  ]);
  expect(content[0]).toMatchObject({
    type: "image",
    mimeType: "image/jpeg",
    data: Buffer.from("poster").toString("base64"),
  });
  expect(body.embed).toContain(`data-src="${api.url}/shoe.spin"`);
  expect(body.embed).not.toContain("style=");
  expect(ui).toMatchObject({ embed: body.embed, src: body.viewer_url });
});

it("keeps #, ? and spaces in the signed filename, separate from the JWT", async ({ api, mcp }) => {
  const filename = "/private/blue #1?.jpg";
  api.reply("POST /v2/files/jwt", { url: `https://shop.sirv.com${filename}?jwt=abc.def.ghi` });
  const { body } = await call(mcp, "sirv_get_signed_url", { filename, expires_in: 60 });
  expect(body.url).toBe("https://shop.sirv.com/private/blue%20%231%3F.jpg?jwt=abc.def.ghi");
  expect(api.requests[1]?.body).toEqual({ filename, key: "fixture-signing-key", expiresIn: 60 });
});

it("does not attach an HTML response as an animated image", async ({ api, mcp }) => {
  api.reply(
    "GET /broken.spin",
    new Response("<html>Temporarily unavailable</html>", {
      headers: { "Content-Type": "text/html" },
    }),
  );
  api.reply("GET /broken.spin", new Response(null, { status: 404 }));
  api.reply("GET /v2/account", { cdnURL: api.url });
  const { content, body } = await call(mcp, "sirv_get_spin_embed_code", {
    filename: "/broken.spin",
    preview_width: 160,
  });
  expect(api.requests.filter((r) => r.route === "GET /broken.spin").map((r) => r.query.w)).toEqual([
    "160",
    "160",
  ]);
  expect(content.map((block) => block.type)).toEqual(["text"]);
  expect(body.viewer_url).toBe(`${api.url}/broken.spin`);
});

it("preserves an already encoded signed path and its full query", async ({ api, mcp }) => {
  const url = "https://shop.sirv.com/a%23b%20c.jpg?jwt=test&v=one%20two";
  api.reply("POST /v2/files/jwt", { url });
  const { body } = await call(mcp, "sirv_get_signed_url", {
    filename: "/a#b c.jpg",
    expires_in: 60,
  });
  expect(body.url).toBe(url);
});

it("keeps a ZIP in place if another file appears in the destination during export", async ({
  api,
  mcp,
}) => {
  const zip = "/Spins/B0TEST.zip";
  api.reply("GET /v2/files/stat", {}, 404);
  api.reply("GET /v2/files/stat", {}, 404);
  api.reply("POST /v2/files/spin2amazon360", { filename: zip });
  api.reply("GET /v2/files/stat", { size: 100 });
  api.reply("GET /v2/account", domain);
  const { body } = await call(mcp, "sirv_export_spin_360", {
    filename: spin,
    marketplace: "amazon",
    identifier: "B0TEST",
    destination_folder: "/exports",
  });
  expect(api.requests.some((r) => r.route.endsWith("/rename"))).toBe(false);
  expect(body).toMatchObject({ zip, moved: false });
  expect(body.note).toContain("/exports/B0TEST.zip");
});

it("does not claim a protected destination was replaced when an approved rename fails", async ({
  api,
  mcp,
}) => {
  const zip = "/Spins/B0TEST.zip";
  api.reply("GET /v2/files/stat", { size: 1 });
  api.reply("GET /v2/files/stat", { size: 2 });
  api.reply("POST /v2/files/spin2amazon360", { filename: zip });
  api.reply("POST /v2/files/rename", { message: "Access denied" }, 403);
  api.reply("GET /v2/account", domain);
  const { body } = await call(mcp, "sirv_export_spin_360", {
    filename: spin,
    marketplace: "amazon",
    identifier: "B0TEST",
    destination_folder: "/exports",
    overwrite: true,
  });
  expect(body).toMatchObject({ zip, moved: false, replaced: [zip] });
});

for (const [name, endpoint, args] of [
  ["sirv_video_to_spin", "video2spin", { filename: "/x.mp4" }],
  ["sirv_spin_to_video", "spin2video", { filename: spin }],
  [
    "sirv_export_spin_360",
    "spin2amazon360",
    { filename: spin, marketplace: "amazon", identifier: "B0TEST" },
  ],
] as const) {
  it(`${name} reports an unconfirmed output when Sirv omits the filename`, async ({ api, mcp }) => {
    if (endpoint === "spin2video") api.reply("GET /v2/files/download", {}, 404);
    if (endpoint !== "video2spin") api.reply("GET /v2/files/stat", {}, 404);
    api.reply(`POST /v2/files/${endpoint}`, {});
    const { body } = await call(mcp, name, args, true);
    expect(body.error.code).toBe("OUTPUT_UNCONFIRMED");
    expect(body.error.hint).toMatch(/before retrying/i);
  });
}

it("keeps quoted text intact and escapes MIME values in negative and grouped searches", async ({
  api,
  mcp,
}) => {
  api.reply("GET /v2/account", domain);
  api.reply("POST /v2/files/search", { hits: [], total: 0 });
  const query =
    'meta.title:"red contentType:text/plain file" AND (-contentType:video/mp4 OR contentType:image/svg+xml)';
  const { body } = await call(mcp, "sirv_search_files", { query, include_trash: true });
  expect(body.query).toBe(
    'meta.title:"red contentType:text/plain file" AND (-contentType:"video/mp4" OR contentType:"image/svg+xml")',
  );
});

// Both endpoints first write beside the spin. A later rename can independently
// overwrite the destination, so a failed move must report only the first write.
for (const [kind, tool, route, staged, target] of [
  [
    "video",
    "sirv_spin_to_video",
    "POST /v2/files/spin2video",
    "/Spins/Blue Shoe_single_800x600.mp4",
    "/out/Blue.MP4",
  ],
  [
    "ZIP",
    "sirv_export_spin_360",
    "POST /v2/files/spin2amazon360",
    "/Spins/B0TEST.zip",
    "/out/Blue.ZIP",
  ],
] as const) {
  const source = {
    filename: spin,
    ...(kind === "ZIP" ? { marketplace: "amazon", identifier: "B0TEST" } : {}),
  };
  const options = { ...source, destination_folder: "/out///", output_name: target.slice(5) };
  const stat = "GET /v2/files/stat";

  it(`names both existing ${kind} paths and stops before either write`, async ({ api, mcp }) => {
    if (kind === "video") api.reply("GET /v2/files/download", {}, 404);
    api.reply(stat, { size: 1 });
    api.reply(stat, { size: 2 });
    const { body } = await call(mcp, tool, options, true);
    expect(body.error.code).toBe("OUTPUT_EXISTS");
    expect(body.error.message).toContain(staged);
    expect(body.error.message).toContain(target);
    expect(body.error.message).toContain(`. Sirv writes the ${kind} `);
    expect(body.error.hint).toContain("sirv_move_file");
    expect(api.requests.some((r) => r.route.startsWith("POST /v2/files/"))).toBe(false);
  });

  it(`checks a single ${kind} output once and suggests a different name when it exists`, async ({
    api,
    mcp,
  }) => {
    if (kind === "video") api.reply("GET /v2/files/download", {}, 404);
    api.reply(stat, { size: 1 });
    const { body } = await call(mcp, tool, source, true);
    expect(body.error.message).toContain(staged);
    expect(body.error.hint).toContain("output_name");
    expect(body.error.hint).not.toContain("sirv_move_file");
    expect(api.requests.filter((r) => r.route === stat).map((r) => r.query)).toEqual([
      { filename: staged },
    ]);
  });

  for (const moved of [true, false]) {
    it(`reports only replaced ${kind} paths when the approved move ${moved ? "succeeds" : "fails"}`, async ({
      api,
      mcp,
    }) => {
      if (kind === "video") api.reply("GET /v2/files/download", {}, 404);
      api.reply(stat, { size: 1 });
      api.reply(stat, { size: 2 });
      api.reply(route, { filename: staged });
      if (kind === "video") api.reply(stat, { meta: { width: 800 } });
      api.reply("POST /v2/files/rename", moved ? {} : { message: "Denied" }, moved ? 200 : 403);
      api.reply("GET /v2/account", domain);
      const { body } = await call(mcp, tool, { ...options, overwrite: true });
      const saved = moved ? target : staged;
      expect(
        api.requests
          .filter((r) => r.route === stat)
          .slice(0, 2)
          .map((r) => r.query.filename)
          .sort(),
      ).toEqual([staged, target].sort());
      expect(api.requests.find((r) => r.route.endsWith("/rename"))?.query).toEqual({
        from: staged,
        to: target,
      });
      expect(body[kind === "video" ? "filename" : "zip"]).toBe(saved);
      expect(body.moved).toBe(moved);
      expect(body.replaced.sort()).toEqual((moved ? [staged, target] : [staged]).sort());
      expect(body.note).toContain(moved ? `Saved as ${target}` : "Denied");
      if (kind === "video")
        expect(body.note).toMatch(/dimensions.*name\. (Saved as|The file was created)/i);
    });
  }

  it(`does not move an unconfirmed ${kind} output`, async ({ api, mcp }) => {
    if (kind === "video") api.reply("GET /v2/files/download", {}, 404);
    api.reply(stat, {}, 404);
    api.reply(route, new Response(null, { status: 204 }));
    const { body } = await call(mcp, tool, source, true);
    expect(body.error.code).toBe("OUTPUT_UNCONFIRMED");
    expect(api.requests.at(-1)?.route).toBe(route);
  });
}

it("checks the MSC export folder and the renamed ZIP before writing", async ({ api, mcp }) => {
  const staged = "/.Export/MSC-Spins/12345.zip";
  api.reply("GET /v2/files/stat", {}, 404);
  api.reply("GET /v2/files/stat", { size: 500 });
  const { body } = await call(
    mcp,
    "sirv_export_spin_360",
    {
      filename: spin,
      identifier: "12345",
      marketplace: "msc",
      destination_folder: "/out",
      output_name: "catalog",
    },
    true,
  );
  expect(
    api.requests
      .filter((r) => r.route.endsWith("/stat"))
      .map((r) => r.query.filename)
      .sort(),
  ).toEqual([staged, "/out/catalog.zip"]);
  expect(body.error.code).toBe("OUTPUT_EXISTS");
  expect(body.error.message).toContain(`replaced. Sirv writes the ZIP to ${staged}`);
  expect(body.error.message).not.toContain("/out/catalog.zip");
  expect(api.requests.some((r) => r.route.startsWith("POST /v2/files/"))).toBe(false);
});

it("stops an approved export if the existing file cannot be checked", async ({ api, mcp }) => {
  api.reply("GET /v2/files/stat", { message: "Access denied" }, 403);
  const { body } = await call(
    mcp,
    "sirv_export_spin_360",
    {
      filename: spin,
      identifier: "12345",
      marketplace: "msc",
      overwrite: true,
    },
    true,
  );
  expect(body.error.message).toMatch(/Access denied/i);
  expect(api.requests.at(-1)?.route).toBe("GET /v2/files/stat");
});

for (const name of [".", ".."]) {
  it(`rejects ${name} as an output file name before calling Sirv`, async ({ api, mcp }) => {
    const result = await mcp.callTool({
      name: "sirv_spin_to_video",
      arguments: { filename: spin, output_name: name },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("file name only");
    expect(api.requests).toEqual([]);
  });
}
