/**
 * The image URL, its text summary, and the URL parser describe the same
 * request. For every requested width and quality, including raw overrides,
 * the summary must give the values in the link. Explaining the link must
 * recover the original path and those same parameters. Order is immaterial.
 * This checks the public tool contract, not the pixels the CDN delivers.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { afterAll, beforeAll } from "vitest";
import { call, connectMcp } from "./sirv-fixture.js";

const client = new Client({ name: "link-oracle", version: "1" });
beforeAll(async () => {
  await connectMcp(client, "http://127.0.0.1:1");
});
afterAll(async () => {
  await client.close();
});

// Explanations are user-facing MCP results. Capture an invalid protocol response
// as an observation so that the law, rather than an exception in the driver,
// distinguishes it from a valid explanation or an actionable tool error.
async function explain(url: string) {
  try {
    const result = await client.callTool({ name: "sirv_explain_url", arguments: { url } });
    const text =
      Array.isArray(result.content) && result.content.find((item) => item.type === "text");
    if (!text) return { failure: "missing text" };
    return { isError: Boolean(result.isError), body: JSON.parse(text.text) };
  } catch (error) {
    if (error instanceof McpError) return { failure: "protocol error", code: error.code };
    if (error instanceof SyntaxError) return { failure: "invalid JSON" };
    throw error;
  }
}

// The parser must also handle links the builder cannot produce, including
// repeated parameters and malformed escapes. These fixtures are independent
// of the production parameter dictionary and URL encoder.
const explanations = [
  {
    url: "https://media.example.org/50%25%20off.jpg#detail",
    expected: {
      host: "media.example.org",
      file: "/50% off.jpg",
      transforms: [],
      summary: "original",
    },
  },
  {
    url: "https://demo.sirv.com/a%2Bb.jpg?w=200&custom=a%2Bb&w=300",
    expected: {
      host: "demo.sirv.com",
      file: "/a+b.jpg",
      transforms: [
        { param: "w", value: "200", meaning: "width (px)" },
        { param: "custom", value: "a+b", meaning: "(Sirv parameter)" },
        { param: "w", value: "300", meaning: "width (px)" },
      ],
      summary: "width (px)=200, custom=a+b, width (px)=300",
    },
  },
  {
    url: "http://demo.sirv.com/x.spin?thumb&image=37&toString=label",
    expected: {
      host: "demo.sirv.com",
      file: "/x.spin",
      transforms: [
        { param: "thumb", value: "", meaning: "spin poster frame" },
        { param: "image", value: "37", meaning: "spin frame count" },
        { param: "toString", value: "label", meaning: "(Sirv parameter)" },
      ],
      summary: "spin poster frame, spin frame count=37, toString=label",
    },
  },
  {
    url: "mailto:someone@example.org",
    expected: { code: "INVALID_URL", repair: "web address" },
  },
  {
    url: "https://demo.sirv.com/x.jpg?format=avif&q=0",
    expected: {
      host: "demo.sirv.com",
      file: "/x.jpg",
      transforms: [
        { param: "format", value: "avif", meaning: "output format" },
        { param: "q", value: "0", meaning: "quality (0-100)" },
      ],
      summary: "format=avif ignored, quality (0-100)=0",
    },
  },
  ...["50%off", "bad%", "%E2%82"].map((path) => ({
    url: `https://demo.sirv.com/${path}.jpg?w=200`,
    expected: { code: "INVALID_URL", repair: "percent" },
  })),
] as const;

oracleProperty({
  id: "image/explain-external-url",
  owns: ["src/tools/url-builder.ts#registerUrlBuilderTools"],
  law: {
    statement:
      "Explain the host and decoded file, preserve each ordered option and its meaning in the result and summary, or explain how to repair non-web addresses and malformed escapes.",
    authority:
      "sirv_explain_url tool description, tests/explain.test.ts and the literal percent repair cases in tests/failures.test.ts.",
    limits:
      "Public MCP text and error flag for absolute URLs. The original-file message may vary. No remote fetch or check of CDN rendering.",
  },
  histories: { enumerated: explanations },
  model: ({ expected }) => expected,
  driver: async ({ url }, observe) => {
    const result = await explain(url);
    if ("failure" in result) return observe("explanation", result);
    const { body, isError } = result;
    if (isError) {
      return observe("explanation", {
        code: body?.error?.code,
        repair: /percent encoding.*%25/i.test(body?.error?.message ?? "")
          ? "percent"
          : /https/i.test(body?.error?.message ?? "")
            ? "web address"
            : null,
      });
    }
    observe("explanation", {
      host: body?.host,
      file: body?.file,
      transforms: body?.transforms,
      summary: /original file/i.test(body?.summary) ? "original" : body?.summary,
    });
  },
  check: (_, trace, expected) =>
    differs("explanation", "accurate explanation or repair", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "lost repeated width",
      law: "accurate explanation or repair",
      history: { enumerated: 1 },
      corrupt: () => [
        {
          checkpoint: "explanation",
          value: {
            ...explanations[1].expected,
            transforms: explanations[1].expected.transforms.slice(0, 2),
          },
        },
      ],
    },
    {
      name: "protocol failure instead of a repair",
      law: "accurate explanation or repair",
      history: { enumerated: 5 },
      corrupt: () => [
        { checkpoint: "explanation", value: { failure: "protocol error", code: -32602 } },
      ],
    },
  ],
});

const width = fc.integer({ min: 1, max: 5000 });
const quality = fc.integer({ min: 0, max: 100 });
const arbitrary = fc.record({
  name: fc.array(fc.constantFrom("鞋", "á", " ", "+", "#", "%20", "?", "&", "x"), { maxLength: 9 }),
  width,
  quality,
  override: fc.option(fc.record({ w: width, q: quality }), { nil: null }),
});

oracleProperty({
  id: "image/describe-delivered-values",
  owns: [
    "src/tools/url-builder.ts#summarize",
    "src/tools/url-builder.ts#registerUrlBuilderTools",
    "src/url.ts#buildImageUrl",
    "src/url.ts#imageParams",
  ],
  law: {
    statement:
      "For every transformed image the summary, link, widget data and parsed URL agree about the file, width and quality, including zero and explicit overrides.",
    authority:
      "README.md tool table, sirv_build_image_url output and extra_params contract, sirv_explain_url inverse, tests/url.test.ts.",
    limits:
      "Ordinary absolute paths on one account. No verification of image bytes or arbitrary transforms.",
  },
  histories: {
    arbitrary,
    runs: 80,
    fixedSeeds: [20261212],
    states: ["zero", "override"],
    constructed: [
      {
        name: "quality zero",
        enters: ["zero"],
        build: (p) => ({ ...p, quality: 0, override: null }),
      },
      {
        name: "overridden values",
        enters: ["override"],
        build: (p) => ({ ...p, override: { w: (p.width % 5000) + 1, q: 60 } }),
      },
    ],
  },
  reached: (p) => [
    ...(p.override ? ["override"] : []),
    ...(!p.override && p.quality === 0 ? ["zero"] : []),
  ],
  model: (p) => ({ w: String(p.override?.w ?? p.width), q: String(p.override?.q ?? p.quality) }),
  driver: async (p, observe) => {
    const { body, ui } = await call(client, "sirv_build_image_url", {
      file_path: `/photos/${p.name.join("")}.jpg`,
      account_alias: "demo",
      width: p.width,
      quality: p.quality,
      extra_params: p.override ?? {},
    });
    const result = await explain(body.url);
    if ("failure" in result || result.isError || !Array.isArray(result.body?.transforms)) {
      observe("parsed", result);
    } else {
      observe("parsed", {
        file: result.body.file,
        query: Object.fromEntries(
          result.body.transforms.map((t: { param: string; value: string }) => [t.param, t.value]),
        ),
      });
    }
    observe("widget", ui && typeof ui === "object" && "query" in ui ? ui.query : null);
    observe("summary", {
      w: body.summary?.match(/(\d+)x/)?.[1],
      q: body.summary?.match(/q=(\d+)/)?.[1],
    });
  },
  check: (p, trace, expected) =>
    differs("parsed", "round trip", trace[0]?.value, {
      file: `/photos/${p.name.join("")}.jpg`,
      query: expected,
    }) ??
    differs("widget", "same query", trace[1]?.value, expected) ??
    differs("summary", "same dimensions and quality", trace[2]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: "wrong quality",
      law: "same dimensions and quality",
      history: { constructed: "quality zero" },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "summary" ? { ...o, value: { q: "50" } } : o)),
    },
  ],
});

// The resize, format and effects in the link must also appear in the summary.
// Exercise absent options as well, so inventing an effect fails this check.
const sizes = [
  { input: {}, label: "" },
  { input: { width: 601 }, label: "601xauto" },
  { input: { height: 373 }, label: "autox373" },
  { input: { width: 601, height: 373 }, label: "601x373" },
  { input: { thumbnail: 251 }, label: "251px thumbnail" },
  { input: { longest: 800 }, label: "longest 800px" },
  {
    input: { width: 600, thumbnail: 250, longest: 800 },
    label: "600xauto, 250px thumbnail, longest 800px",
  },
];
const styles = [
  { input: {}, labels: [] },
  { input: { format: "jpg", watermark: { image: "/logo.png" } }, labels: ["JPG", "watermarked"] },
  { input: { format: "webp", quality: 0, grayscale: true }, labels: ["WEBP", "q=0", "grayscale"] },
  { input: { scale_mode: "fill", colortone: "sepia" }, labels: ["fill", "sepia"] },
  { input: { rotate: 90 }, labels: ["transformed"] },
  { input: { extra_params: { format: "avif" } }, labels: ["format=avif ignored"] },
];
oracleProperty({
  id: "image/summary-of-transform",
  owns: ["src/tools/url-builder.ts#summarize"],
  law: {
    statement:
      "For every size and style combination the summary describes the requested dimensions and named effects, and reserves original for unchanged links.",
    authority:
      "README.md image URL and preview controls, sirv_build_image_url summary and parameter descriptions.",
    limits:
      "Finite supported examples. Wording of unnamed effects and the order of labels are immaterial.",
  },
  histories: { enumerated: sizes.flatMap((size) => styles.map((style) => ({ size, style }))) },
  model: ({ size, style }) => {
    const labels = [...size.label.split(", "), ...style.labels].filter(Boolean);
    if (!labels.length) return ["original"];
    return labels.length === 1 ? labels : labels.filter((value) => value !== "transformed").sort();
  },
  driver: async ({ size, style }, observe) => {
    const { body } = await call(client, "sirv_build_image_url", {
      file_path: "/x.jpg",
      account_alias: "demo",
      ...size.input,
      ...style.input,
    });
    observe("summary", body.summary?.split(", ").sort() ?? null);
  },
  check: (_, trace, expected) =>
    differs("summary", "describes effects", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "missing effect",
      law: "describes effects",
      history: { enumerated: 1 },
      corrupt: () => [{ checkpoint: "summary", value: ["original"] }],
    },
  ],
});

// All supported options need a human-readable name. Check that the same
// name reaches the summary without copying the parameter dictionary.
oracleProperty({
  id: "image/explain-named-options",
  owns: ["src/tools/url-builder.ts#registerUrlBuilderTools"],
  law: {
    statement:
      "Each supported option has a nonempty meaning distinct from the fallback and the summary pairs that meaning with the decoded value in URL order.",
    authority:
      "sirv_explain_url description, sirv_build_image_url option descriptions and the imageParams mapping contract in tests/url.test.ts.",
    limits:
      "Known options with nonempty values. This checks recognition and consistency, not the exact wording or CDN output.",
  },
  histories: {
    enumerated: [
      "w=800&h=400&s=500&thumbnail=60&scale.option=fit",
      "cw=120&ch=100&cx=0&cy=center&crop.type=face",
      "format=jpg&webp-fallback=png&q=0&profile=avif",
      "grayscale=true&colortone=sepia&brightness=4&contrast=0&saturation=-2&hue=3",
      "blur=2&sharpen=50&rotate=90&flip=yes&flop=yes",
      "watermark=%2Fblue+logo.png&watermark.position=north&watermark.opacity=80",
      "watermark.scale.width=40&watermark.scale.height=60&watermark.rotate=30",
    ],
  },
  model: (query) =>
    Array.from(new URLSearchParams(query), ([param, value]) => ({
      param,
      value,
      recognized: true,
    })),
  driver: async (query, observe) => {
    const result = await explain(`https://demo.sirv.com/item.jpg?${query}`);
    if ("failure" in result || result.isError || !Array.isArray(result.body?.transforms)) {
      return observe("options", result);
    }
    const labels: string[] = [];
    const options = result.body.transforms.map(
      ({ param, value, meaning }: { param: string; value: string; meaning: string }) => {
        labels.push(`${meaning}=${value}`);
        return {
          param,
          value,
          recognized:
            typeof meaning === "string" && !!meaning.trim() && meaning !== "(Sirv parameter)",
        };
      },
    );
    observe("options", options);
    observe("summary", result.body.summary === labels.join(", "));
  },
  check: (_, trace, expected) =>
    differs("options", "recognized options", trace[0]?.value, expected) ??
    differs("summary", "consistent labels", trace[1]?.value, true) ??
    pass,
  calibrations: [
    {
      name: "unrecognized option",
      law: "recognized options",
      history: { enumerated: 0 },
      corrupt: (trace) => [{ checkpoint: "options", value: [] }, ...trace.slice(1)],
    },
    {
      name: "mismatched label",
      law: "consistent labels",
      history: { enumerated: 2 },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "summary" ? { ...o, value: false } : o)),
    },
  ],
});
