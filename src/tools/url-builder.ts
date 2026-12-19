import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SirvApiError, type SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import { READ_ONLY, deliveryPath, newFilePath } from "../schemas.js";
import { widgetMeta } from "../ui/index.js";
import {
  buildImageUrl,
  encodePath,
  enlargementNote,
  imageParams,
  replacedByExtra,
  resolveCdnBase,
} from "../url.js";
import { fail, ok, okUi } from "./result.js";

const PARAM_DOCS = new Map(
  Object.entries({
    thumb: "spin poster frame",
    image: "spin frame count",
    w: "width (px)",
    h: "height (px)",
    s: "longest side (px)",
    thumbnail: "square thumbnail (px)",
    q: "quality (0-100)",
    format: "output format",
    "webp-fallback": "WebP fallback format",
    "scale.option": "scale mode",
    cw: "crop width",
    ch: "crop height",
    cx: "crop x",
    cy: "crop y",
    "crop.type": "smart crop type",
    grayscale: "grayscale",
    colortone: "colour tone",
    brightness: "brightness (-100..100)",
    contrast: "contrast (-100..100)",
    saturation: "saturation (-100..100)",
    hue: "hue (-100..100)",
    blur: "blur (0-100)",
    sharpen: "sharpen (0-100)",
    rotate: "rotation (deg)",
    flip: "vertical mirror",
    flop: "horizontal mirror",
    watermark: "watermark image path",
    "watermark.position": "watermark position",
    "watermark.scale.width": "watermark width",
    "watermark.scale.height": "watermark height",
    "watermark.opacity": "watermark opacity (%)",
    "watermark.rotate": "watermark rotation (deg)",
    profile: "named Sirv profile",
  }),
);

const IGNORED_AVIF = "format=avif ignored";

// The model only sees the text result, so it does not know a widget is showing
// the image. Asked to "show the preview", ChatGPT answered "Preview is
// available via the URL below" right under a widget that was displaying it.
export const PREVIEW_NOTE =
  "Where the host supports inline apps (ChatGPT, Claude), the user already sees this image as a live preview with controls, displayed above your reply. Tell them the preview is shown above and give the URL as a plain link. Do NOT put the image in your reply yourself (no markdown image, no HTML img tag, no image attachment): it shows up as a broken or duplicate picture under the preview.";

export function registerUrlBuilderTools(
  server: McpServer,
  client: SirvClient,
  config: SirvConfig,
): void {
  server.registerTool(
    "sirv_build_image_url",
    {
      _meta: widgetMeta("imagePreview"),
      title: "Build a Sirv image transformation URL",
      annotations: READ_ONLY,
      description: `Build a Sirv CDN URL for an existing image with on-the-fly transformations (resize, crop, format, quality, colour tone, brightness/contrast/saturation/hue, blur, sharpen, rotate, flip, watermark). The URL itself is built locally; the tool only checks first that the file exists on the connected account, so it never hands back a dead link (the check is skipped when account_alias points at another account). Sirv applies the transformations when a browser or CDN edge requests the URL; the original file is never modified. Params follow Sirv dynamic imaging: https://sirv.com/help/articles/dynamic-imaging/

USE THIS WHEN:
- The user wants a derived version of an existing image ("give me an 800x800 WebP of /products/shoe-01.jpg").
- They describe a visual outcome (square for Instagram, sepia tone, brighter, watermark bottom-right, blurred).
- They want to compare formats/sizes (call multiple times and present the URLs side by side).

DO NOT USE FOR:
- Uploading a new image (this only builds URLs for files already in the account).
- Permanently changing the source (transformations are URL-based and cached at the CDN).

PARAMETER NOTES:
- file_path must start with '/'; it is URL-encoded automatically.
- If only width OR height is given, aspect ratio is preserved. With both: scale_mode='fit' (default) fits the image inside the box; 'fill' covers the box (one side may exceed it - it does NOT crop); 'ignore' stretches to exactly WxH.
- For an EXACT square/rectangle (e.g. a 1080x1080 Instagram crop), use 'thumbnail' for squares, or set crop_width/crop_height (with crop_x/crop_y or crop_type) to crop precisely - 'fill' alone will not crop.
- format: by DEFAULT (no format param) Sirv already serves the best format the browser supports - AVIF for modern browsers, then WebP, falling back to JPEG. So for normal delivery, OMIT format. Only set it to force a specific format: 'webp'/'jpg'/'png' (note: forcing 'webp' or 'jpg' DOWNGRADES from AVIF), 'original' to keep the source format, or 'optimal' to make the best-format negotiation explicit. There is no 'avif' value - 'format=avif' is invalid and Sirv ignores it (serves JPEG); AVIF comes from negotiation, not a param.
- Only pass quality when the user asks - the Sirv default is already well tuned.
- crop_type 'face'/'poi' work best with a target size set via width/height (or crop_width/height).
- The account CDN domain is detected automatically. Pass account_alias only to override (e.g. a custom domain or to build a URL for another account like 'demo').

SHOWING THE IMAGE: in hosts with inline apps (ChatGPT, Claude) the result is displayed to the user as a live preview of the image with size, quality and format controls, placed above your reply. So when the user asks to see or preview the image, say the preview is shown above and give the URL as a plain link. Do not say the preview is only available through the link. NEVER show the image again in your reply - no markdown image (![...](url)), no HTML img tag, no image attachment. A second copy renders as a broken or duplicate picture under the preview. Reply with text and the link only.

OUTPUT: { "url": "https://<domain>/path?w=...", "summary": "...", "query": {...}, "preview": "..." }. "notes" is added when something differs from what was asked: an argument replaced by extra_params, or a size larger than the original image.`,
      inputSchema: {
        file_path: deliveryPath,
        // Resize
        width: z.number().int().positive().optional().describe("Target width in px (Sirv 'w')."),
        height: z.number().int().positive().optional().describe("Target height in px (Sirv 'h')."),
        longest: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Resize so the longest side is this many px (Sirv 's')."),
        thumbnail: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Square thumbnail of this size in px (Sirv 'thumbnail')."),
        scale_mode: z
          .enum(["fit", "fill", "ignore", "noup"])
          .optional()
          .describe(
            "Fit mode within width/height. 'fit' = fit inside (default); 'fill' = cover the box (may exceed one side, no crop); 'ignore' = stretch to exact WxH; 'noup' = never upscale.",
          ),
        // Crop
        crop_width: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Crop width in px (Sirv 'cw')."),
        crop_height: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Crop height in px (Sirv 'ch')."),
        crop_x: z
          .union([z.number().int(), z.literal("center")])
          .optional()
          .describe("Crop x-offset in px, or 'center' (Sirv 'cx')."),
        crop_y: z
          .union([z.number().int(), z.literal("center")])
          .optional()
          .describe("Crop y-offset in px, or 'center' (Sirv 'cy')."),
        crop_type: z
          .enum(["trim", "poi", "face"])
          .optional()
          .describe(
            "Smart crop: 'face' centres on faces, 'poi' on points of interest, 'trim' removes borders.",
          ),
        // Format / quality
        format: z
          .enum(["optimal", "webp", "png", "jpg", "original"])
          .optional()
          .describe(
            "Output format. OMIT for normal delivery (Sirv already serves AVIF/WebP per browser by default). Set only to force one: webp/jpg/png downgrade from AVIF; 'original' keeps the source; 'optimal' = explicit best-format negotiation.",
          ),
        quality: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe("Quality 0-100. Omit unless the user asks."),
        // Colour / light
        grayscale: z.boolean().optional().describe("Convert to grayscale."),
        colortone: z
          .enum([
            "sepia",
            "warm",
            "cold",
            "sunset",
            "purpletan",
            "texas",
            "aurora",
            "blackberry",
            "coffee",
            "clearwater",
            "dusk",
            "stereo",
            "none",
          ])
          .optional()
          .describe("Preset colour tone (e.g. 'sepia')."),
        brightness: z
          .number()
          .int()
          .min(-100)
          .max(100)
          .optional()
          .describe("Brightness -100..100."),
        contrast: z.number().int().min(-100).max(100).optional().describe("Contrast -100..100."),
        saturation: z
          .number()
          .int()
          .min(-100)
          .max(100)
          .optional()
          .describe("Saturation -100..100."),
        hue: z.number().int().min(-100).max(100).optional().describe("Hue shift -100..100."),
        // Effects
        blur: z.number().int().min(0).max(100).optional().describe("Blur 0-100."),
        sharpen: z.number().int().min(0).max(100).optional().describe("Sharpen 0-100."),
        rotate: z
          .number()
          .int()
          .min(-180)
          .max(180)
          .optional()
          .describe("Rotate degrees -180..180."),
        flip: z.boolean().optional().describe("Mirror vertically."),
        flop: z.boolean().optional().describe("Mirror horizontally."),
        // Watermark
        watermark: z
          .object({
            image: newFilePath().describe(
              "Path to the watermark/overlay image in the same account.",
            ),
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
                "tile",
              ])
              .optional()
              .describe("Where to place the watermark ('tile' repeats it)."),
            scale_width: z
              .number()
              .int()
              .positive()
              .optional()
              .describe("Watermark width in px (Sirv 'watermark.scale.width')."),
            scale_height: z
              .number()
              .int()
              .positive()
              .optional()
              .describe("Watermark height in px (Sirv 'watermark.scale.height')."),
            opacity: z.number().min(0).max(100).optional().describe("Watermark opacity 0-100."),
            rotate: z.number().int().min(-180).max(180).optional().describe("Watermark rotation."),
          })
          .optional()
          .describe("Overlay a watermark image stored in the same Sirv account."),
        profile: z.string().optional().describe("Apply a saved Sirv image profile by name."),
        extra_params: z
          .record(z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe(
            'Escape hatch: any other Sirv dynamic-imaging param (e.g. {"vignette.value":40}) appended verbatim. It wins over the arguments above when both set the same param; the result then says so in "notes".',
          ),
        account_alias: z
          .string()
          .optional()
          .describe(
            "Override the CDN domain (account alias like 'demo', or a full base URL). Auto-detected if omitted.",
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

      // The URL is pure string building, so nothing stops it pointing at a
      // file that is not there - and then the user gets a dead link and an
      // empty preview with no explanation. Checked only for the connected
      // account: with account_alias the URL is for somewhere we cannot see.
      let original: { width?: unknown; height?: unknown } | undefined;
      if (!args.account_alias?.trim()) {
        const found = await lookUp(client, args.file_path);
        if (found.missing) return fail(found.missing);
        original = found.meta;
      }

      const url = buildImageUrl(base, args.file_path, args);
      const query = Object.fromEntries(imageParams(args));
      const summary = summarize(query);
      const enlarged = enlargementNote(query, original);
      const notes = [
        ...replacedByExtra(imageParams({ ...args, extra_params: undefined }), args.extra_params),
        ...(enlarged ? [enlarged] : []),
      ];
      return okUi(
        { url, summary, ...(notes.length ? { notes } : {}), query, preview: PREVIEW_NOTE },
        {
          kind: "imagePreview",
          url,
          summary,
          ...(notes.length ? { notes } : {}),
          query,
          filePath: args.file_path,
          // The widget rebuilds the query string as the user moves the sliders,
          // so it needs the path without one.
          origin: `${base}${encodePath(args.file_path)}`,
          cdnBase: base,
        },
      );
    },
  );

  server.registerTool(
    "sirv_explain_url",
    {
      title: "Explain a Sirv image URL",
      annotations: READ_ONLY,
      description: `Parse a Sirv CDN URL and explain, in human-readable terms, what transformations its query parameters apply. The reverse of sirv_build_image_url. Purely local - no API call.

USE THIS WHEN: "What does this URL do: https://demo.sirv.com/x.jpg?w=400&h=400&q=70&format=webp"
DO NOT USE FOR: creating a URL (use sirv_build_image_url) or fetching the image.

EXAMPLE PROMPTS: "Explain https://demo.sirv.com/hero.jpg?w=1920&format=webp&q=80."`,
      inputSchema: {
        url: z.string().url().describe("A full Sirv image URL to parse."),
      },
    },
    async ({ url }) => {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return fail({ code: "INVALID_URL", message: "Use a full HTTP or HTTPS image URL." });
      }
      let file: string;
      try {
        file = decodeURIComponent(parsed.pathname);
      } catch {
        return fail({
          code: "INVALID_URL",
          message: "The image path has invalid percent encoding. Encode a literal % as %25.",
        });
      }
      const transforms: Array<{ param: string; value: string; meaning: string }> = [];
      for (const [param, value] of parsed.searchParams) {
        transforms.push({ param, value, meaning: PARAM_DOCS.get(param) ?? "(Sirv parameter)" });
      }
      return ok({
        file,
        host: parsed.host,
        transforms,
        summary:
          transforms.length === 0
            ? "No transformations - serves the original file."
            : transforms
                .map(({ param, value }) => {
                  if (param === "format" && value === "avif") return IGNORED_AVIF;
                  const label = PARAM_DOCS.get(param) ?? param;
                  return value ? `${label}=${value}` : label;
                })
                .join(", "),
      });
    },
  );
}

// Read back the effective parameters, including any overrides from extra_params.
function summarize(query: Record<string, string>): string {
  const parts: string[] = [];
  if (query.w || query.h) parts.push(`${query.w ?? "auto"}x${query.h ?? "auto"}`);
  if (query.thumbnail) parts.push(`${query.thumbnail}px thumbnail`);
  if (query.s) parts.push(`longest ${query.s}px`);
  if (query.format) parts.push(query.format === "avif" ? IGNORED_AVIF : query.format.toUpperCase());
  if (query.q !== undefined) parts.push(`q=${query.q}`);
  if (query["scale.option"]) parts.push(query["scale.option"]);
  if (query.grayscale === "true") parts.push("grayscale");
  if (query.colortone) parts.push(query.colortone);
  if (query.watermark) parts.push("watermarked");
  return parts.length ? parts.join(", ") : Object.keys(query).length ? "transformed" : "original";
}

/** The image's size, or an error to return if it is definitely not on the connected account. */
async function lookUp(client: SirvClient, filePath: string) {
  try {
    const stat = await client.request<{ meta?: { width?: unknown; height?: unknown } }>(
      "/files/stat",
      { query: { filename: filePath } },
    );
    return { meta: stat?.meta };
  } catch (error) {
    // Only a clear "not there" blocks the URL. If the check itself cannot run
    // (no network, a client without file-read scope), building still works.
    if (!(error instanceof SirvApiError) || error.status !== 404) return {};
    const account = await client.getAccountAlias();
    const missing = {
      code: "FILE_NOT_FOUND",
      message: `There is no file ${filePath}${account ? ` on the Sirv account "${account}"` : ""}, so no URL was built.`,
      hint: "Paths are case-sensitive. Check the path with sirv_list_folder or sirv_search_files. If the user has several Sirv accounts, the file may be in a different one from the account this connection uses.",
    };
    return { missing };
  }
}
