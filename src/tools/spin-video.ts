import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CONVERSION_TIMEOUT_MS, SirvApiError, type SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import { ADDITIVE, READ_ONLY, filePath } from "../schemas.js";
import { widgetMeta } from "../ui/index.js";
import { encodePath, isSpinPath, resolveCdnBase, spinPosterUrl, spinPreviewUrl } from "../url.js";
import { fail, ok, okUi, withImage } from "./result.js";

/** Canonical Sirv Media Viewer script (https://sirv.com/help/articles/sirv-media-viewer/). */
const SIRV_JS_URL = "https://scripts.sirv.com/sirvjs/v3/sirv.js";

/**
 * Claude Desktop caps tool-returned content at ~1 MB and base64 inflates by
 * 4/3, so the raw GIF has to stay under ~750 KB. Spins differ in frame count,
 * and bytes scale with it, so rather than guess a width we try the largest
 * first and step down until one fits.
 */
const MAX_INLINE_BYTES = 700_000;
const INLINE_WIDTH_LADDER = [400, 320, 256, 200];

/** Download an image and return it as an MCP image block, or undefined. */
async function fetchImageBlock(
  url: string,
  budget: number,
): Promise<{ type: "image"; data: string; mimeType: string } | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return undefined;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.byteLength > budget) return undefined;
    return {
      type: "image",
      data: bytes.toString("base64"),
      mimeType: res.headers.get("content-type")?.split(";")[0] ?? "image/gif",
    };
  } catch {
    return undefined;
  }
}

export function registerSpinVideoTools(
  server: McpServer,
  client: SirvClient,
  config: SirvConfig,
): void {
  server.registerTool(
    "sirv_video_to_spin",
    {
      title: "Convert a video to a 360 spin",
      annotations: ADDITIVE,
      description: `Create a 360-degree spin from an uploaded video file. Optionally trim the video (start/end seconds) and choose how many frames to extract (8-512). The product can then be embedded as an interactive spinner.

USE THIS WHEN: "Turn /videos/turntable.mp4 into a 360 spin", "Make a spin from the first 10s of /videos/demo.mp4 with 36 frames".
DO NOT USE FOR: converting a spin back to a video (use sirv_spin_to_video), or building a 360 from a folder of still frames (not exposed in the REST API - upload the frames and enable folder spin scanning instead).

EXAMPLE PROMPTS: "Convert /videos/turntable.mp4 to a 360 spin with 48 frames."`,
      inputSchema: {
        filename: filePath.describe("Path to the source video on Sirv."),
        start: z.number().min(0).optional().describe("Trim start, in seconds."),
        end: z.number().min(0).optional().describe("Trim end, in seconds."),
        frames: z
          .number()
          .int()
          .min(8)
          .max(512)
          .optional()
          .describe("Number of frames to extract (8-512)."),
      },
    },
    async ({ filename, start, end, frames }) => {
      const options: Record<string, number> = {};
      if (start !== undefined) options.start = start;
      if (end !== undefined) options.end = end;
      if (frames !== undefined) options.frames = frames;
      try {
        const result = await client.request("/files/video2spin", {
          method: "POST",
          body: { filename, ...(Object.keys(options).length ? { options } : {}) },
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_spin_to_video",
    {
      title: "Convert a 360 spin to a video",
      annotations: ADDITIVE,
      description: `Render an MP4 video from an existing Sirv 360 spin (.spin file). Control output width/height, number of rotation loops, rotation speed, and (for multi-row spins) which row to render.

USE THIS WHEN: "Make a video of the spin /spins/sku-1234.spin", "Export /spins/coin.spin as a 1080p MP4 with 3 loops".
DO NOT USE FOR: creating a spin from a video (use sirv_video_to_spin) or getting embed code (use sirv_get_spin_embed_code).

EXAMPLE PROMPTS: "Convert /spins/sku-1234.spin into a 1280x720 video with 2 loops."`,
      inputSchema: {
        filename: filePath.describe("Path to the .spin file on Sirv."),
        width: z.number().int().max(1920).optional().describe("Output width (max 1920)."),
        height: z.number().int().max(1080).optional().describe("Output height (max 1080)."),
        loops: z.number().int().max(20).optional().describe("Number of full rotations (max 20)."),
        speed: z.number().int().min(1).max(60000).optional().describe("Rotation speed (1-60000)."),
        row: z.number().int().optional().describe("Which row to render (multi-row spins)."),
      },
    },
    async ({ filename, ...opts }) => {
      if (!isSpinPath(filename)) return fail(notASpin(filename));
      const options: Record<string, number> = {};
      for (const [k, v] of Object.entries(opts)) if (v !== undefined) options[k] = v as number;
      try {
        const result = await client.request("/files/spin2video", {
          method: "POST",
          body: { filename, ...(Object.keys(options).length ? { options } : {}) },
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "sirv_get_spin_embed_code",
    {
      _meta: widgetMeta("spin"),
      title: "Show a Sirv 360 spin (preview image, viewer link, embed code)",
      annotations: READ_ONLY,
      description: `Get everything needed to show a Sirv 360 spin. URLs are computed locally; with inline_preview on (the default) the rotation itself is also downloaded from the CDN so it can be attached to the result. Needs the account CDN domain (SIRV_ACCOUNT_ALIAS or account_alias).

THE ROTATION IS ATTACHED TO THE RESULT AS AN IMAGE. Just show it - do not turn animated_preview_url into a markdown image, because hosts do not fetch remote URLs and the user would get a click-to-load placeholder instead of the spin. Follow it with viewer_url as a link for drag-to-rotate and zoom.

DO NOT paste the 'embed' snippet into a generated HTML file, artifact, canvas or preview pane and expect it to spin. The viewer needs a third-party script from scripts.sirv.com, and chat sandboxes block third-party scripts, so it renders as an empty box. The snippet is only for the user's own web page.

USE THIS WHEN: "Show me the spin at /spins/sku-1234.spin", "Give me the embed code for it."
DO NOT USE FOR: creating or converting spins (use sirv_video_to_spin / sirv_spin_to_video).

EXAMPLE PROMPTS: "Show me a spin from my account.", "Embed code for /spins/coin.spin."

OUTPUT: { "animated_preview_url": "...spin?w=400&h=400&image=37&q=50", "viewer_url": "...spin", "poster_url": "...spin?thumb&w=400&q=50", "embed": "<div class=\\"Sirv\\" ...>", "src": "...", "note": "..." }`,
      inputSchema: {
        filename: filePath.describe("Path to the .spin file."),
        preview_width: z
          .number()
          .int()
          .min(100)
          .max(1200)
          .optional()
          .describe(
            "Pixel size of the GIF preview (default 400). Weight scales with size and frame count: 256px ~0.4 MB, 400px ~0.95 MB, 512px ~1.6 MB. The inline copy steps down automatically to fit the host limit.",
          ),
        inline_preview: z
          .boolean()
          .optional()
          .describe(
            "Attach the rotation as a real image in the tool result so it displays without the user clicking anything (default true). Set false to keep the result text-only - the URLs are still returned.",
          ),
        width: z.string().optional().describe("CSS width for the embed viewer (default '100%')."),
        height: z
          .string()
          .optional()
          .describe("CSS height for the embed viewer (default '500px')."),
        account_alias: z
          .string()
          .optional()
          .describe("Override the CDN domain. Auto-detected if omitted."),
      },
    },
    async ({ filename, preview_width, inline_preview, width, height, account_alias }) => {
      if (!isSpinPath(filename)) return fail(notASpin(filename));
      const base = await resolveCdnBase(client, config, account_alias);
      if (!base) {
        return fail({
          code: "NO_CDN_DOMAIN",
          message: "Could not determine the account CDN domain.",
          hint: "Check credentials, or pass account_alias explicitly.",
        });
      }
      const src = `${base}${encodePath(filename)}`;
      const w = width ?? "100%";
      const h = height ?? "500px";
      // The viewer is served from the shared script host, NOT the account CDN -
      // <alias>.sirv.com/static/js/sirv.js answers 403.
      const scriptUrl = SIRV_JS_URL;
      const embed = `<div class="Sirv" data-src="${src}" style="width:${w};height:${h};"></div>\n<script src="${scriptUrl}"></script>`;
      // Sirv renders a .spin as a looping animated GIF with ?image, and as a
      // single poster frame with ?thumb. The GIF is the only thing that shows
      // an actual rotation inside a chat, where the embed script is blocked and
      // the hosted viewer can only be linked to.
      const previewWidth = preview_width ?? 400;
      const animatedPreviewUrl = spinPreviewUrl(src, previewWidth);
      const posterUrl = spinPosterUrl(src, previewWidth);

      // Pull the rotation into the result as real image bytes when it fits the
      // host's content budget. A markdown URL would only ever be a link the
      // user has to click; an image block is displayed outright. Falls back to
      // the poster frame, which is a few KB and always fits.
      let inlineImage: Awaited<ReturnType<typeof fetchImageBlock>>;
      let inlineNote = "";
      if (inline_preview !== false) {
        for (const candidate of INLINE_WIDTH_LADDER.filter((w) => w <= previewWidth).concat(
          INLINE_WIDTH_LADDER[INLINE_WIDTH_LADDER.length - 1] as number,
        )) {
          inlineImage = await fetchImageBlock(spinPreviewUrl(src, candidate), MAX_INLINE_BYTES);
          if (inlineImage) {
            inlineNote = ` The rotation is attached as an image at ${candidate}px - show it to the user as-is, do not re-embed it by URL.`;
            break;
          }
        }
        if (!inlineImage) {
          inlineImage = await fetchImageBlock(spinPosterUrl(src, previewWidth), MAX_INLINE_BYTES);
          if (inlineImage) {
            inlineNote =
              " The animation was too large to attach, so a still frame is attached instead; link animated_preview_url for the rotation.";
          }
        }
      }

      const result = okUi(
        {
          animated_preview_url: animatedPreviewUrl,
          viewer_url: src,
          poster_url: posterUrl,
          embed,
          src,
          note: `Link viewer_url for drag-to-rotate. The embed snippet only works on a real web page - it loads a script from scripts.sirv.com, which chat sandboxes and generated-HTML previews block.${inlineNote}`,
        },
        {
          kind: "spin",
          src,
          embed,
          scriptUrl,
          filePath: filename,
          cdnBase: base,
          animatedPreviewUrl,
          posterUrl,
        },
      );
      return inlineImage ? withImage(result, inlineImage) : result;
    },
  );

  server.registerTool(
    "sirv_build_video_url",
    {
      title: "Build a Sirv video URL",
      annotations: READ_ONLY,
      description: `Build a Sirv CDN URL for a video with delivery options (resize, format, poster/thumbnail). Computed locally - no API call. Needs the account CDN domain.

USE THIS WHEN: "Give me a 720p URL for /videos/demo.mp4", "Build a poster-image URL for /videos/demo.mp4".
DO NOT USE FOR: transforming images (use sirv_build_image_url) or trimming/encoding server-side.

PARAMETER NOTES: Use extra_params for any Sirv video option not covered here (the full video param set isn't enumerated in the REST docs).

EXAMPLE PROMPTS: "Build a 1280-wide WebM URL for /videos/demo.mp4."`,
      inputSchema: {
        file_path: filePath.describe("Path to the video on Sirv."),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        format: z.enum(["mp4", "webm"]).optional().describe("Container/codec to deliver."),
        thumbnail: z
          .boolean()
          .optional()
          .describe("Return a still poster image instead of the video."),
        extra_params: z
          .record(z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe("Raw Sirv query params to append verbatim."),
        account_alias: z
          .string()
          .optional()
          .describe("Override the CDN domain. Auto-detected if omitted."),
      },
    },
    async (args) => {
      const base = await resolveCdnBase(client, config, args.account_alias);
      if (!base) {
        return fail({
          code: "NO_CDN_DOMAIN",
          message: "Could not determine the account CDN domain.",
          hint: "Check credentials, or pass account_alias explicitly.",
        });
      }
      const params = new URLSearchParams();
      if (args.width) params.set("w", String(args.width));
      if (args.height) params.set("h", String(args.height));
      if (args.format) params.set("format", args.format);
      if (args.thumbnail) params.set("thumbnail", "1");
      for (const [k, v] of Object.entries(args.extra_params ?? {})) params.set(k, String(v));
      const qs = params.toString();
      return ok({ url: `${base}${encodePath(args.file_path)}${qs ? `?${qs}` : ""}` });
    },
  );

  server.registerTool(
    "sirv_export_spin_360",
    {
      title: "Export a 360 spin for a marketplace",
      annotations: ADDITIVE,
      description: `Generate a marketplace-ready ZIP of 360 spin frames that meets a retailer's exact dimension/format/naming requirements, and get a download URL for it. The ZIP is also saved in the account next to the spin. Supports Amazon, Walmart, Home Depot, Lowe's, Grainger and MSC Direct. You must supply that retailer's product identifier.

USE THIS WHEN: "Export the spin /spins/sku-1234.spin for Amazon (ASIN B0xxxxxxx)", "Make a Walmart 360 zip for this spin (GTIN ...)".
DO NOT USE FOR: converting a spin to a video (use sirv_spin_to_video) or general zipping (use sirv_zip_files).

IDENTIFIER per marketplace: amazon=ASIN, walmart=GTIN, homedepot=OMSID (optional spin_number), lowes=barcode, grainger=SKU, msc=MSC ID.

EXAMPLE PROMPTS: "Export /spins/coin.spin for Amazon, ASIN B0CExample."`,
      inputSchema: {
        filename: filePath.describe("Path to the .spin file."),
        marketplace: z
          .enum(["amazon", "walmart", "homedepot", "lowes", "grainger", "msc"])
          .describe("Target retailer."),
        identifier: z
          .string()
          .min(1)
          .describe("The retailer's product identifier (see description)."),
        spin_number: z
          .number()
          .int()
          .optional()
          .describe("Home Depot only: spin number if the product has more than one spin."),
      },
    },
    async ({ filename, marketplace, identifier, spin_number }) => {
      if (!isSpinPath(filename)) return fail(notASpin(filename));
      const map: Record<string, { path: string; key: string }> = {
        amazon: { path: "/files/spin2amazon360", key: "asin" },
        walmart: { path: "/files/spin2walmart360", key: "gtin" },
        homedepot: { path: "/files/spin2homedepot360", key: "omsid" },
        lowes: { path: "/files/spin2lowes360", key: "barcode" },
        grainger: { path: "/files/spin2grainger360", key: "sku" },
        msc: { path: "/files/spin2msc360", key: "mscid" },
      };
      const target = map[marketplace];
      if (!target) {
        return fail({ code: "BAD_MARKETPLACE", message: `Unknown marketplace: ${marketplace}.` });
      }
      const body: Record<string, unknown> = { filename, [target.key]: identifier };
      if (marketplace === "homedepot" && spin_number !== undefined) body.spinNumber = spin_number;
      try {
        const result = await client.request<{ filename?: string }>(target.path, {
          method: "POST",
          body,
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        // Sirv answers with where it saved the ZIP in the account, not a link.
        // Any file in the account is served from its CDN domain, so that is
        // the download URL.
        const zip = result?.filename;
        const base = zip ? await resolveCdnBase(client, config) : undefined;
        return ok({
          marketplace,
          spin: filename,
          zip,
          url: zip && base ? `${base}${encodePath(zip)}` : undefined,
          note: zip
            ? "The ZIP was saved in the account next to the spin and stays there until deleted. Give the user 'url' to download it."
            : "Sirv did not report where it saved the ZIP.",
        });
      } catch (error) {
        if (error instanceof SirvApiError && error.payload.code === "TIMEOUT") {
          return fail({
            code: "EXPORT_STILL_RUNNING",
            message: `Sirv has not finished building the ${marketplace} export of ${filename} yet, so there is no download link. The export was not cancelled.`,
            hint: "Large spins take a while. The ZIP is saved in the same folder as the spin when it is ready: look for a new .zip there with sirv_list_folder in a minute, rather than starting the export again.",
          });
        }
        return fail(error);
      }
    },
  );
}

function notASpin(filename: string) {
  return {
    code: "NOT_A_SPIN",
    message: `${filename} is not a 360 spin. This tool needs the path of a .spin file.`,
    hint: "Find spins with sirv_search_files (query: extension:.spin). For a normal image use sirv_build_image_url.",
  };
}
