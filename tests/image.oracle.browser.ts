/**
 * The image tool and its interactive preview describe the same transformation.
 * For every requested image, the preview must start at the supplied URL and
 * its controls must show the requested values. Changing the format must
 * preserve the file and every other parameter, including explicit zeroes.
 * The reference is the URL returned to the chat, independent of widget code.
 * The CDN's image processing and host persistence are outside this check.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { type Browser, type Page, chromium } from "playwright-core";
import { afterAll, beforeAll } from "vitest";
import { call, connectMcp } from "./sirv-fixture.js";

const client = new Client({ name: "preview-oracle", version: "1" });
let browser: Browser;
let page: Page;
let html: string;
beforeAll(async () => {
  await connectMcp(client, "http://127.0.0.1:1");
  const { contents } = await client.readResource({ uri: "ui://sirv/image-preview.html" });
  const resource = contents[0];
  if (!resource || !("text" in resource)) throw new Error("Missing image widget");
  html = resource.text;
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.context().setOffline(true);
});
afterAll(async () => {
  await browser?.close();
  await client.close();
});

const arbitrary = fc.record({
  file_path: fc.constantFrom("/café #1.jpg", "/x%20+y.png", "/鞋.jpg"),
  width: fc.integer({ min: 1, max: 4200 }),
  quality: fc.integer({ min: 0, max: 100 }),
  extra_params: fc.record({
    grayscale: fc.boolean(),
    profile: fc.constantFrom("studio + web", "summer", "éclair"),
  }),
  blur: fc.integer({ min: 0, max: 100 }),
  sharpen: fc.integer({ min: 0, max: 100 }),
});
oracleProperty({
  id: "image/preview-keeps-transform",
  owns: ["src/ui/components/image-preview.ts"],
  law: {
    statement:
      "For every image transformation the initial URL and controls agree with the tool, and editing format changes only format.",
    authority:
      "README.md, image preview controls and sirv_build_image_url parameter contract. tests/widgets.browser.ts checks that the selected URL is the one copied.",
    limits: "One format edit in a fresh Chromium page. No CDN rendering or saved controls.",
  },
  histories: {
    arbitrary,
    runs: 32,
    fixedSeeds: [20261212],
    states: [
      "explicit false",
      "zero quality",
      "high quality",
      "odd width",
      "large width",
      "zero blur",
      "zero sharpen",
    ],
    constructed: [
      {
        name: "grayscale disabled",
        enters: ["explicit false"],
        build: (p) => ({ ...p, extra_params: { ...p.extra_params, grayscale: false } }),
      },
      { name: "original quality", enters: ["zero quality"], build: (p) => ({ ...p, quality: 0 }) },
      { name: "high quality", enters: ["high quality"], build: (p) => ({ ...p, quality: 97 }) },
      { name: "odd width", enters: ["odd width"], build: (p) => ({ ...p, width: 401 }) },
      { name: "wide image", enters: ["large width"], build: (p) => ({ ...p, width: 4096 }) },
      { name: "sharpen off", enters: ["zero sharpen"], build: (p) => ({ ...p, sharpen: 0 }) },
      { name: "blur off", enters: ["zero blur"], build: (p) => ({ ...p, blur: 0 }) },
    ],
  },
  reached: (p) => [
    ...(!p.extra_params.grayscale ? ["explicit false"] : []),
    ...(p.quality === 0 ? ["zero quality"] : []),
    ...(p.quality > 90 ? ["high quality"] : []),
    ...(p.width % 2 ? ["odd width"] : []),
    ...(p.width > 3000 ? ["large width"] : []),
    ...(p.sharpen === 0 ? ["zero sharpen"] : []),
    ...(p.blur === 0 ? ["zero blur"] : []),
  ],
  model: (p) => ({
    w: String(p.width),
    q: String(p.quality),
    blur: String(p.blur),
    sharpen: String(p.sharpen),
  }),
  driver: async (p, observe) => {
    const { body, ui } = await call(client, "sirv_build_image_url", {
      ...p,
      account_alias: "shop",
    });
    observe("tool", body.url);
    await page.setContent(html);
    const message = {
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: ui },
    };
    await page.evaluate(
      `dispatchEvent(new MessageEvent("message", {data: ${JSON.stringify(message)}}))`,
    );
    const url = page.locator("#sv-urltext");
    observe("initial", await url.textContent());
    observe("controls", {
      w: await page.locator("#sv-w").inputValue(),
      q: await page.locator("#sv-q").inputValue(),
      qMax: await page.locator("#sv-q").getAttribute("max"),
      sharpen: await page.locator("#sv-sharpen").inputValue(),
    });
    await page.locator("#sv-format").selectOption("webp");
    observe("format", await url.textContent());
  },
  check: (_, trace, expected) => {
    if (trace.length < 4) return pass;
    const tool = String(trace[0]?.value);
    const edit = new URL(tool);
    edit.searchParams.set("format", "webp");
    return (
      differs("initial", "same URL", trace[1]?.value, tool) ??
      differs("controls", "same values", trace[2]?.value, {
        w: expected.w,
        q: expected.q,
        qMax: Number(expected.q) > 90 ? expected.q : "90",
        sharpen: expected.sharpen,
      }) ??
      differs("format", "format only", trace[3]?.value, edit.href) ??
      pass
    );
  },
  calibrations: [
    {
      name: "lost width",
      law: "same values",
      history: { constructed: "odd width" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "controls" ? { ...o, value: {} } : o)),
    },
  ],
  timeout: 60000,
});
