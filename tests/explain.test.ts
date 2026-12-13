import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { call, connectMcp } from "./sirv-fixture.js";

const mcp = new Client({ name: "explain", version: "1" });
beforeAll(async () => {
  await connectMcp(mcp, "http://127.0.0.1:1");
});
afterAll(async () => {
  await mcp.close();
});

it("explains an original file without inventing any transforms", async () => {
  const { body } = await call(mcp, "sirv_explain_url", {
    url: "https://demo.sirv.com/blue%20shoe.jpg",
  });
  expect(body).toMatchObject({ host: "demo.sirv.com", file: "/blue shoe.jpg", transforms: [] });
  expect(body.summary).toMatch(/original file/);
});

it("preserves repeated parameters and explains unknown options by their actual names", async () => {
  const { body } = await call(mcp, "sirv_explain_url", {
    url: "https://demo.sirv.com/photo.jpg?w=200&custom=a%2Bb&w=300",
  });
  expect(body.transforms).toEqual([
    { param: "w", value: "200", meaning: "width (px)" },
    { param: "custom", value: "a+b", meaning: "(Sirv parameter)" },
    { param: "w", value: "300", meaning: "width (px)" },
  ]);
  expect(body.summary).toBe("width (px)=200, custom=a+b, width (px)=300");
});

it("returns a useful encoding error for a malformed third-party URL", async () => {
  const { body } = await call(
    mcp,
    "sirv_explain_url",
    { url: "https://demo.sirv.com/50%off.jpg" },
    true,
  );
  expect(body.error).toMatchObject({
    code: "INVALID_URL",
    message: expect.stringMatching(/percent encoding.*%25/i),
  });
});

it("treats unfamiliar option names as literal text even if JavaScript uses that name", async () => {
  const { body } = await call(mcp, "sirv_explain_url", {
    url: "https://demo.sirv.com/shoe.jpg?toString=label&format=jpg",
  });
  expect(body.transforms[0]).toEqual({
    param: "toString",
    value: "label",
    meaning: "(Sirv parameter)",
  });
  expect(body.summary).toBe("toString=label, output format=jpg");
});

it("rejects a non-web address instead of claiming it serves an image", async () => {
  const { body } = await call(mcp, "sirv_explain_url", { url: "mailto:someone@example.org" }, true);
  expect(body.error).toMatchObject({
    code: "INVALID_URL",
    message: expect.stringMatching(/https/i),
  });
});

it("explains the actual poster and animated URLs from the spin tool", async () => {
  const { body } = await call(mcp, "sirv_get_spin_embed_code", {
    filename: "/x.spin",
    account_alias: "demo",
    inline_preview: false,
  });
  const poster = await call(mcp, "sirv_explain_url", { url: body.poster_url });
  const animation = await call(mcp, "sirv_explain_url", { url: body.animated_preview_url });
  expect(poster.body.summary).toContain("spin poster frame,");
  expect(animation.body.summary).toContain("spin frame count=37");
});

it("shows all supplied resize options and keeps verbatim extra parameters", async () => {
  const { body } = await call(mcp, "sirv_build_image_url", {
    file_path: "/x.jpg",
    account_alias: "demo",
    width: 600,
    thumbnail: 250,
    longest: 800,
    extra_params: { format: "avif" },
  });
  expect(body.summary).toMatch(/600xauto.*250px thumbnail.*longest 800px/);
  expect(new URL(body.url).searchParams.get("format")).toBe("avif");
  expect(body.summary).toMatch(/format=avif.*ignored/i);
});

for (const [name, args] of [
  ["sirv_build_image_url", { file_path: "/x.jpg" }],
  ["sirv_build_video_url", { file_path: "/x.mp4" }],
  ["sirv_get_spin_embed_code", { filename: "/x.spin", inline_preview: false }],
] as const) {
  it(`${name} rejects a broken CDN override instead of returning a link on the wrong host`, async () => {
    for (const account_alias of [
      "my shop",
      "https://",
      "https://demo.sirv.com:bad",
      "http://cdn.example.org/photos",
      "https://./",
      "https://cdn.example.org/?a=1",
      "demo.sirv.com/img#",
      "ftp://cdn.example.org",
    ]) {
      const { body } = await call(mcp, name, { ...args, account_alias }, true);
      expect(body.error.code).toBe("NO_CDN_DOMAIN");
    }
  });
  it(`${name} refuses file paths a browser would silently shorten`, async () => {
    for (const segment of [".", ".."]) {
      const field = "filename" in args ? "filename" : "file_path";
      const result = await mcp.callTool({
        name,
        arguments: { ...args, [field]: `/photos/${segment}/x.spin`, account_alias: "demo" },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/dot segment/i);
    }
  });
}
