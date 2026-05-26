import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import { filePath } from "../schemas.js";
import { encodePath, resolveCdnBase } from "../url.js";
import { fail, ok } from "./result.js";

export function registerSpinVideoTools(
  server: McpServer,
  client: SirvClient,
  config: SirvConfig,
): void {
  server.registerTool(
    "sirv_video_to_spin",
    {
      title: "Convert a video to a 360 spin",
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
      const options: Record<string, number> = {};
      for (const [k, v] of Object.entries(opts)) if (v !== undefined) options[k] = v as number;
      try {
        const result = await client.request("/files/spin2video", {
          method: "POST",
          body: { filename, ...(Object.keys(options).length ? { options } : {}) },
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
      title: "Get embed code for a Sirv 360 spin",
      description: `Generate the HTML snippet that embeds an interactive Sirv 360 spin on a web page. Computed locally - no API call. Needs the account CDN domain (SIRV_ACCOUNT_ALIAS or account_alias).

USE THIS WHEN: "Give me the embed code for the spin at /spins/sku-1234.spin."
DO NOT USE FOR: creating or converting spins (use sirv_video_to_spin / sirv_spin_to_video).

EXAMPLE PROMPTS: "Embed code for /spins/coin.spin."`,
      inputSchema: {
        filename: filePath.describe("Path to the .spin file."),
        width: z.string().optional().describe("CSS width for the viewer (default '100%')."),
        height: z.string().optional().describe("CSS height for the viewer (default '500px')."),
        account_alias: z
          .string()
          .optional()
          .describe("Override the CDN domain. Auto-detected if omitted."),
      },
    },
    async ({ filename, width, height, account_alias }) => {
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
      const embed = `<div class="Sirv" data-src="${src}" style="width:${w};height:${h};"></div>\n<script src="${base}/static/js/sirv.js"></script>`;
      return ok({ embed, src });
    },
  );

  server.registerTool(
    "sirv_build_video_url",
    {
      title: "Build a Sirv video URL",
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
      description: `Generate a marketplace-ready ZIP of 360 spin frames that meets a retailer's exact dimension/format/naming requirements, and get the download URL. Supports Amazon, Walmart, Home Depot, Lowe's, Grainger and MSC Direct. You must supply that retailer's product identifier.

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
        const result = await client.request(target.path, { method: "POST", body });
        return ok({ marketplace, filename, result });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
