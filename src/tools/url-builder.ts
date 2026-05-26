import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import { filePath } from "../schemas.js";
import { buildImageUrl, imageParams, resolveCdnBase } from "../url.js";
import { fail, ok } from "./result.js";

const PARAM_DOCS: Record<string, string> = {
  w: "width (px)",
  h: "height (px)",
  q: "quality (1-100)",
  format: "output format",
  "scale.option": "scale mode",
  "crop.type": "crop type",
  "crop.aspectratio": "crop aspect ratio",
  grayscale: "grayscale",
  blur: "blur radius",
  rotate: "rotation (deg)",
  "watermark.image": "watermark image path",
  "watermark.position": "watermark position",
  "watermark.scale": "watermark scale (%)",
  "watermark.opacity": "watermark opacity (%)",
  profile: "named Sirv profile",
};

export function registerUrlBuilderTools(
  server: McpServer,
  client: SirvClient,
  config: SirvConfig,
): void {
  server.registerTool(
    "sirv_build_image_url",
    {
      title: "Build a Sirv image transformation URL",
      description: `Build a Sirv CDN URL for an existing image with on-the-fly transformations (resize, crop, format, quality, grayscale, blur, rotate, watermark). The URL is computed locally - NO API call is made. Sirv applies the transformations when a browser or CDN edge requests the URL; the original file is never modified.

USE THIS WHEN:
- The user wants a derived version of an already-uploaded image ("give me an 800x800 webp of /products/shoe-01.jpg").
- They describe a visual outcome (square for Instagram, convert to AVIF q80, watermark bottom-right).
- They want to compare formats/sizes (call multiple times and present URLs side by side).

DO NOT USE FOR:
- Uploading a new image (use sirv_upload_file first).
- Permanently changing the source (transformations are URL-based and cached at the CDN).

PARAMETER NOTES:
- file_path must start with '/'; it is URL-encoded automatically.
- If only width OR height is given, aspect ratio is preserved. With both, default is 'fit' (no crop); pass scale_mode='fill' to crop to exact dimensions.
- format 'auto' lets Sirv negotiate WebP/AVIF/JPEG per browser - prefer it unless a specific format is requested. Only pass quality when the user asks for one.
- The account CDN domain is detected automatically from your account. Pass account_alias only to override it (e.g. a custom domain).

OUTPUT: { "url": "https://<alias>.sirv.com/path?w=...", "summary": "..." }`,
      inputSchema: {
        file_path: filePath,
        width: z.number().int().positive().optional().describe("Target width in px."),
        height: z.number().int().positive().optional().describe("Target height in px."),
        format: z
          .enum(["auto", "webp", "avif", "jpg", "png", "original"])
          .optional()
          .describe("Output format. 'auto' = let Sirv negotiate the best format per browser."),
        quality: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Quality 1-100 (Sirv default 85)."),
        scale_mode: z
          .enum(["fit", "fill", "ignore", "noup"])
          .optional()
          .describe("How to fit within width/height. 'fill' crops to exact dimensions."),
        crop_aspect_ratio: z
          .string()
          .optional()
          .describe("Crop to an aspect ratio like '1:1' or '16:9'."),
        crop_type: z
          .enum(["poi", "face", "trim", "crop"])
          .optional()
          .describe("Smart crop type. 'poi' uses points of interest, 'face' centers on faces."),
        grayscale: z.boolean().optional().describe("Convert to grayscale."),
        blur: z.number().int().min(0).max(100).optional().describe("Blur radius (0-100)."),
        rotate: z.number().int().optional().describe("Rotate by degrees."),
        watermark: z
          .object({
            image: filePath.describe("Path to the watermark image in the same account."),
            position: z
              .enum([
                "center",
                "north",
                "south",
                "east",
                "west",
                "northeast",
                "northwest",
                "southeast",
                "southwest",
              ])
              .optional(),
            scale: z
              .number()
              .min(1)
              .max(100)
              .optional()
              .describe("Watermark scale, % of base image."),
            opacity: z.number().min(0).max(100).optional().describe("Watermark opacity %."),
          })
          .optional()
          .describe("Overlay a watermark image. (Maps to Sirv dynamic-imaging watermark params.)"),
        profile: z.string().optional().describe("Apply a named Sirv image profile."),
        extra_params: z
          .record(z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe("Escape hatch: raw Sirv query params to append verbatim."),
        account_alias: z
          .string()
          .optional()
          .describe(
            "Override the CDN domain (account alias or full base URL). Auto-detected if omitted.",
          ),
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

      const url = buildImageUrl(base, args.file_path, args);
      return ok({ url, summary: summarize(args), query: Object.fromEntries(imageParams(args)) });
    },
  );

  server.registerTool(
    "sirv_explain_url",
    {
      title: "Explain a Sirv image URL",
      description: `Parse a Sirv CDN URL and explain, in human-readable terms, what transformations its query parameters apply. The reverse of sirv_build_image_url. Purely local - no API call.

USE THIS WHEN: "What does this URL do: https://demo.sirv.com/x.jpg?w=400&h=400&q=70&format=webp"
DO NOT USE FOR: creating a URL (use sirv_build_image_url) or fetching the image.

EXAMPLE PROMPTS: "Explain https://demo.sirv.com/hero.jpg?w=1920&format=webp&q=80."`,
      inputSchema: {
        url: z.string().url().describe("A full Sirv image URL to parse."),
      },
    },
    async ({ url }) => {
      try {
        const parsed = new URL(url);
        const transforms: Array<{ param: string; value: string; meaning: string }> = [];
        for (const [param, value] of parsed.searchParams) {
          transforms.push({ param, value, meaning: PARAM_DOCS[param] ?? "(Sirv parameter)" });
        }
        return ok({
          file: decodeURIComponent(parsed.pathname),
          host: parsed.host,
          transforms,
          summary:
            transforms.length === 0
              ? "No transformations - serves the original file."
              : transforms.map((t) => `${PARAM_DOCS[t.param] ?? t.param}=${t.value}`).join(", "),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );
}

function summarize(a: {
  width?: number;
  height?: number;
  format?: string;
  quality?: number;
  scale_mode?: string;
}): string {
  const parts: string[] = [];
  if (a.width || a.height) parts.push(`${a.width ?? "auto"}x${a.height ?? "auto"}`);
  parts.push((a.format ?? "auto").toUpperCase());
  if (a.quality) parts.push(`q=${a.quality}`);
  if (a.scale_mode) parts.push(a.scale_mode);
  return parts.join(", ");
}
