import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CONVERSION_TIMEOUT_MS, SirvApiError, type SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import {
  ADDITIVE,
  DESTRUCTIVE,
  READ_ONLY,
  deliveryPath,
  dirPath,
  filePath,
  stableUrlPath,
} from "../schemas.js";
import { widgetMeta } from "../ui/index.js";
import {
  encodePath,
  isSirvOrigin,
  isSpinPath,
  normalizeCdnBase,
  resolveCdnBase,
  spinPosterUrl,
  spinPreviewUrl,
  splitSirvRef,
} from "../url.js";
import { errorPayload, fail, ok, okUi, withImage } from "./result.js";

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

/**
 * True when this server may issue an HTTP request to `base`.
 *
 * Only https://<alias>.sirv.com on the default port or the connected account's
 * own CDN domain from GET /account is trusted — never config.accountAlias
 * (which comes from X-Sirv-Account-Alias or the OAuth connect form) or a tool's
 * account_alias argument.
 */
async function canFetchCdn(client: SirvClient, base: string): Promise<boolean> {
  if (isSirvOrigin(base)) return true;
  const accountCdn = normalizeCdnBase(await client.getCdnUrl().catch(() => undefined));
  return accountCdn !== undefined && base === accountCdn;
}

/** Read a response body up to budget bytes, cancelling early if exceeded. */
async function readBounded(res: Response, budget: number): Promise<Buffer | undefined> {
  if (!res.body) return undefined;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > budget) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return undefined;
  }
  return total > 0 ? Buffer.concat(chunks, total) : undefined;
}

/** Download an image and return it as an MCP image block, or undefined. */
async function fetchImageBlock(
  url: string,
  budget: number,
): Promise<{ type: "image"; data: string; mimeType: string } | undefined> {
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (
      !res.ok ||
      !mimeType?.startsWith("image/") ||
      Number(res.headers.get("content-length")) > budget
    ) {
      await res.body?.cancel();
      return undefined;
    }
    const bytes = await readBounded(res, budget);
    if (!bytes) return undefined;
    return {
      type: "image",
      data: bytes.toString("base64"),
      mimeType,
    };
  } catch {
    return undefined;
  }
}

const OUTPUT_UNCONFIRMED = {
  code: "OUTPUT_UNCONFIRMED",
  message: "Sirv returned no output filename. The operation may have completed.",
  hint: "Check the output folder before retrying to avoid replacing an existing file.",
};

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
        const result = await client.request<{ filename?: string }>("/files/video2spin", {
          method: "POST",
          body: { filename, ...(Object.keys(options).length ? { options } : {}) },
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        if (!result?.filename) return fail(OUTPUT_UNCONFIRMED);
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
      annotations: DESTRUCTIVE,
      description: `Render an MP4 video from an existing Sirv 360 spin (.spin file). Control output width/height, number of rotation loops, rotation speed, and (for multi-row spins) whether to render one row or all rows.

DEFAULTS when nothing is given: fitted into 800x600, 3 rotations, 3600 ms per rotation, one row. Rendering happens before Sirv answers and can take up to a minute for a large spin.

WHERE IT IS SAVED: Sirv writes the video next to the spin, as <spin name>_<row>_<width>x<height>.mp4. destination_folder and output_name put it in another folder or under another name; the tool moves it there itself, so no separate move is needed. The result's 'filename' and 'url' are where the video finally is.

EXISTING FILES: Sirv's name is the same on every run with the same settings, so a second run would replace the first video. The tool checks first: if a file is already where the video would be written or saved, nothing is rendered and the result names that file. overwrite=true replaces it; output_name or destination_folder keep both.

SIZE: width and height are a box the video is fitted into, keeping the spin's proportions. The tool asks Sirv what size the frames really come out at for that box and requests exactly that, so the file name states the video's real size: a square spin with default settings gives <spin name>_single_600x600.mp4, and one asked for 1280x720 gives about 720x720 (Sirv's scaler can land a pixel or two under, e.g. 718x718). With only width or only height given, that side is used and the other follows. The result reports the video's real width, height and duration.

USE THIS WHEN: "Make a video of the spin /spins/sku-1234.spin", "Export /spins/coin.spin as a 1080p MP4 with 3 loops".
DO NOT USE FOR: creating a spin from a video (use sirv_video_to_spin) or getting embed code (use sirv_get_spin_embed_code).

EXAMPLE PROMPTS: "Convert /spins/sku-1234.spin into a 1280x720 video with 2 loops."`,
      inputSchema: {
        filename: filePath.describe("Path to the .spin file on Sirv."),
        width: z
          .number()
          .int()
          .max(1920)
          .optional()
          .describe("Output width (max 1920, default 800)."),
        height: z
          .number()
          .int()
          .max(1080)
          .optional()
          .describe("Output height (max 1080, default 600)."),
        loops: z
          .number()
          .int()
          .max(20)
          .optional()
          .describe("Number of full rotations (max 20, default 3)."),
        speed: z
          .number()
          .int()
          .min(1)
          .max(60000)
          .optional()
          .describe("Milliseconds per full rotation (1-60000, default 3600)."),
        row: z
          .enum(["single", "all"])
          .optional()
          .describe(
            "For multi-row spins: 'single' renders the start row (default), 'all' moves through every row.",
          ),
        destination_folder: DESTINATION.describe(
          "Folder to put the video in, e.g. /exports. Omit to leave it next to the spin. Created if it does not exist.",
        ),
        output_name: OUTPUT_NAME.describe(
          "File name for the video, e.g. shoe-slow.mp4 (.mp4 is added if missing). Omit to keep Sirv's name.",
        ),
        overwrite: OVERWRITE,
      },
    },
    async ({ filename, destination_folder, output_name, overwrite, ...opts }) => {
      if (!isSpinPath(filename)) return fail(notASpin(filename));
      const options: Record<string, number | string> = {};
      for (const [k, v] of Object.entries(opts)) if (v !== undefined) options[k] = v;
      try {
        // "options" is always sent, even empty. Sirv's API reads a field off it
        // before applying its defaults, so a request without the object fails
        // with HTTP 500 "An internal server error occurred" - which is what
        // every conversion with default settings used to get.
        // Sirv fits the frames into the width x height box and names the file
        // after the box, so a square spin came out 600x600 in a file called
        // ..._800x600.mp4. Asking for the fitted size makes the name true.
        const frame = await spinFrame(client, filename);
        const asked = { width: opts.width, height: opts.height };
        const cdn = frame ? await resolveCdnBase(client, config) : undefined;
        const fetchableCdn = cdn && (await canFetchCdn(client, cdn)) ? cdn : undefined;
        const fitted = frame ? await realVideoSize(frame, asked, fetchableCdn) : undefined;
        if (fitted) Object.assign(options, fitted);

        // Sirv names the video after the spin and the settings alone, so the
        // name is known before rendering - and so is whether a run would
        // replace a video that is already there.
        const plan: OutputPlan = {
          sirvPath: sirvVideoPath(filename, options),
          folder: destination_folder,
          name: output_name ? withExtension(output_name, ".mp4") : undefined,
        };
        const taken = await takenPaths(client, plan);
        if (taken.length && !overwrite) return fail(outputExists("video", plan, taken));

        const result = await client.request<{ filename?: string }>("/files/spin2video", {
          method: "POST",
          body: { filename, options },
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        if (!result?.filename) return fail(OUTPUT_UNCONFIRMED);
        const real = await videoFacts(client, result.filename);
        const placed = await settleOutput(client, result.filename, plan, overwrite === true);
        const replaced = taken.filter((path) => path === result.filename || path === placed.path);
        const base = cdn ?? (await resolveCdnBase(client, config));
        const notes = [
          fitted && frame ? sizeNote(frame, asked, fitted) : undefined,
          !real.width || !real.height
            ? "Video dimensions are not available yet. Check the file metadata before relying on its name."
            : undefined,
          placed.note,
        ].filter(Boolean);
        return ok({
          filename: placed.path,
          spin: filename,
          url: base ? `${base}${encodePath(placed.path)}` : undefined,
          ...real,
          ...(placed.moved !== undefined ? { moved: placed.moved } : {}),
          ...(replaced.length ? { replaced } : {}),
          ...(notes.length ? { note: notes.join(" ") } : {}),
        });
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

ALWAYS CALL THIS TOOL TO SHOW A SPIN, including when the user pastes its address ("show me a preview of https://acme.sirv.com/Spins/shoe.spin") - pass that URL as 'filename'. Do not download the .spin URL yourself: it returns the viewer page, not an image. In hosts with inline apps (ChatGPT, Claude) the result is displayed as an interactive drag-to-rotate viewer.

USE THIS WHEN: "Show me the spin at /spins/sku-1234.spin", "Show me a preview of https://acme.sirv.com/Spins/shoe.spin", "Give me the embed code for it."
DO NOT USE FOR: creating or converting spins (use sirv_video_to_spin / sirv_spin_to_video).

EXAMPLE PROMPTS: "Show me a spin from my account.", "Embed code for /spins/coin.spin."

OUTPUT: { "animated_preview_url": "...spin?w=400&h=400&image=37&q=50", "viewer_url": "...spin", "poster_url": "...spin?thumb&w=400&q=50", "embed": "<div class=\\"Sirv\\" ...>", "src": "...", "note": "..." }`,
      inputSchema: {
        filename: z
          .string()
          .min(1)
          .refine(stableUrlPath.check, stableUrlPath.message)
          .refine((p) => p.startsWith("/") || /^https?:\/\//i.test(p), {
            message:
              "Give the spin's path starting with '/' (e.g. /spins/shoe.spin) or its full Sirv URL.",
          })
          .describe(
            "Path to the .spin file (e.g. /spins/shoe.spin), or its full Sirv URL (e.g. https://acme.sirv.com/spins/shoe.spin).",
          ),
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
        width: z
          .string()
          .optional()
          .describe(
            "CSS width for the embed viewer, e.g. '600px'. Only set it when the user asks for a size: by default the snippet has no inline style, like the one the Sirv app gives.",
          ),
        height: z
          .string()
          .optional()
          .describe("CSS height for the embed viewer, e.g. '400px'. Only when the user asks."),
        account_alias: z
          .string()
          .optional()
          .describe("Override the CDN domain. Auto-detected if omitted."),
      },
    },
    async ({ filename: ref, preview_width, inline_preview, width, height, account_alias }) => {
      // A pasted address carries its own host. Honour it when it is a Sirv
      // host, so a link to a spin shows that spin and not a same-named path on
      // the connected account.
      const { path: filename, sirvOrigin } = splitSirvRef(ref);
      if (!isSpinPath(filename)) return fail(notASpin(filename));
      const base = await resolveCdnBase(
        client,
        config,
        account_alias?.trim() ? account_alias : sirvOrigin,
      );
      if (!base) {
        return fail({
          code: "NO_CDN_DOMAIN",
          message: "Could not determine the account CDN domain.",
          hint: "Check credentials, or pass account_alias explicitly.",
        });
      }
      const src = `${base}${encodePath(filename)}`;
      // The preview is downloaded by this server. account_alias,
      // X-Sirv-Account-Alias and OAuth connect values take any host, so only
      // https://*.sirv.com or GET /account's own cdnURL may be fetched.
      const mayDownload = await canFetchCdn(client, base);
      // The viewer is served from the shared script host, NOT the account CDN -
      // <alias>.sirv.com/static/js/sirv.js answers 403.
      const scriptUrl = SIRV_JS_URL;
      // Same snippet the Sirv app hands out: no inline style, the viewer sizes
      // itself to its container. A size is added only when one was asked for.
      const css = [width && `width:${width};`, height && `height:${height};`]
        .filter(Boolean)
        .join("");
      const embed = `<div class="Sirv" data-src="${src}"${css ? ` style="${css}"` : ""}></div>\n<script src="${scriptUrl}"></script>`;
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
      if (inline_preview !== false && !mayDownload) {
        inlineNote =
          " No preview image is attached, because the address is neither a sirv.com domain nor this account's own.";
      } else if (inline_preview !== false) {
        // Start no larger than the top of the ladder: a GIF asked for at 1200px
        // is many megabytes, slow to render, and never fits the budget.
        const first = Math.min(previewWidth, INLINE_WIDTH_LADDER[0] as number);
        const widths = [first, ...INLINE_WIDTH_LADDER.filter((w) => w < first)];
        for (const candidate of widths) {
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
        file_path: deliveryPath.describe("Path to the video on Sirv."),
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
      annotations: DESTRUCTIVE,
      description: `Generate a marketplace-ready ZIP of 360 spin frames that meets a retailer's exact dimension/format/naming requirements, and get a download URL for it. Sirv always saves the ZIP in the account next to the spin; destination_folder and output_name put it in another folder or under another name, and the tool moves it there itself. The ZIP is named after the product identifier, so exporting the same product again would replace the earlier ZIP: if a file is already where the ZIP would be written or saved, nothing is exported and the result names that file, unless overwrite=true. Supports Amazon, Walmart, Home Depot, Lowe's, Grainger and MSC Direct. You must supply that retailer's product identifier.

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
        destination_folder: DESTINATION.describe(
          "Folder to put the ZIP in, e.g. /exports. Omit to leave it next to the spin. Created if it does not exist.",
        ),
        output_name: OUTPUT_NAME.describe(
          "File name for the ZIP, e.g. shoe-amazon.zip (.zip is added if missing). Omit to keep Sirv's name, <identifier>.zip.",
        ),
        overwrite: OVERWRITE,
      },
    },
    async ({
      filename,
      marketplace,
      identifier,
      spin_number,
      destination_folder,
      output_name,
      overwrite,
    }) => {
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
        // Sirv names the ZIP after the identifier and puts it next to the spin
        // (MSC exports go to a fixed folder), so a repeat export of the same
        // product would replace the earlier ZIP.
        const plan: OutputPlan = {
          sirvPath:
            marketplace === "msc"
              ? `/.Export/MSC-Spins/${identifier}.zip`
              : `${dirOf(filename)}/${identifier}.zip`,
          folder: destination_folder,
          name: output_name ? withExtension(output_name, ".zip") : undefined,
        };
        const taken = await takenPaths(client, plan);
        if (taken.length && !overwrite) return fail(outputExists("ZIP", plan, taken));

        const result = await client.request<{ filename?: string }>(target.path, {
          method: "POST",
          body,
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        if (!result?.filename) return fail(OUTPUT_UNCONFIRMED);
        // Sirv answers with where it saved the ZIP in the account, not a link.
        // Any file in the account is served from its CDN domain, so that is
        // the download URL.
        const placed = await settleOutput(client, result.filename, plan, overwrite === true);
        const zip = placed.path;
        const replaced = taken.filter((path) => path === result.filename || path === zip);
        const base = await resolveCdnBase(client, config);
        return ok({
          marketplace,
          spin: filename,
          zip,
          url: base ? `${base}${encodePath(zip)}` : undefined,
          ...(placed.moved !== undefined ? { moved: placed.moved } : {}),
          ...(replaced.length ? { replaced } : {}),
          note: `${placed.note ? `${placed.note} ` : ""}The ZIP is saved at ${zip} and stays there until deleted.`,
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

interface Size {
  width: number;
  height: number;
}

interface Frame extends Size {
  /** Account path of the frame image. */
  path: string;
}

/**
 * One frame of the spin and its pixel size, or undefined when it cannot be
 * read. A .spin file is JSON listing its frames; the first one is enough,
 * since a spin's frames share one size. Never throws: without it the
 * conversion simply runs with whatever size was asked for.
 */
async function spinFrame(client: SirvClient, spinPath: string): Promise<Frame | undefined> {
  try {
    let spin = await client.request<unknown>("/files/download", { query: { filename: spinPath } });
    if (typeof spin === "string") spin = JSON.parse(spin);
    const layers = (spin as { layers?: Record<string, Record<string, unknown>> } | null)?.layers;
    const row = layers ? Object.values(layers)[0] : undefined;
    const frame = row ? Object.values(row)[0] : undefined;
    if (typeof frame !== "string" || !frame) return undefined;
    const path = frame.startsWith("/") ? frame : `${dirOf(spinPath)}/${frame}`;
    const stat = await client.request<{ meta?: Partial<Size> }>("/files/stat", {
      query: { filename: path },
    });
    const { width, height } = stat?.meta ?? {};
    return isPositive(width) && isPositive(height) ? { path, width, height } : undefined;
  } catch {
    return undefined;
  }
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Video encoders need even sides; Sirv's renderer rounds each side down. */
function evenDown(side: number): number {
  return Math.max(2, Math.floor(Math.round(side) / 2) * 2);
}

/**
 * The box a video is fitted into for the size that was asked for. With nothing
 * asked it is Sirv's default, 800x600. A side that was not asked for is left
 * free (up to Sirv's maximum), so "640 wide" means 640 wide and not "fitted
 * into 640x600".
 */
function videoBox(asked: Partial<Size>): Size {
  return {
    width: asked.width ?? (asked.height === undefined ? 800 : 1920),
    height: asked.height ?? (asked.width === undefined ? 600 : 1080),
  };
}

/**
 * The size a spin's video has by arithmetic: the frames fitted into the box,
 * keeping their proportions. Close, but Sirv's scaler does not always agree
 * with it to the pixel - see realVideoSize.
 */
export function fitVideoSize(frame: Size, asked: Partial<Size>): Size {
  const box = videoBox(asked);
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  return { width: evenDown(frame.width * scale), height: evenDown(frame.height * scale) };
}

/**
 * The size the video will really have, asked of Sirv itself.
 *
 * Sirv renders the video from frames scaled by its image engine, and that
 * engine can come out a pixel under the arithmetic: 1400px frames asked for
 * 720 are served at 719, which the encoder rounds down to 718. A file named
 * ..._720x720.mp4 would then hold a 718x718 video. The same engine answers
 * "?w=..&h=..&info" on the frame's CDN address with the size it produces, so
 * ask it, round down to even as the encoder does, and ask again until the size
 * requested is the size delivered. Falls back to the arithmetic when the CDN
 * cannot be asked (a protected folder, say).
 */
async function realVideoSize(
  frame: Frame,
  asked: Partial<Size>,
  cdnBase: string | undefined,
): Promise<Size> {
  let size = fitVideoSize(frame, asked);
  if (!cdnBase) return size;
  let box = videoBox(asked);
  for (let attempt = 0; attempt < 3; attempt++) {
    const served = await servedSize(`${cdnBase}${encodePath(frame.path)}`, box);
    if (!served) break;
    size = { width: evenDown(served.width), height: evenDown(served.height) };
    if (size.width === box.width && size.height === box.height) break;
    box = size;
  }
  return size;
}

/** What Sirv's image engine makes of a frame fitted into a box. */
async function servedSize(frameUrl: string, box: Size): Promise<Size | undefined> {
  try {
    const res = await fetch(`${frameUrl}?w=${box.width}&h=${box.height}&info`, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return undefined;
    const { width, height } = (await res.json()) as Partial<Size>;
    return isPositive(width) && isPositive(height) ? { width, height } : undefined;
  } catch {
    return undefined;
  }
}

/** The path Sirv gives a spin's video: <spin name>_<row>_<width>x<height>.mp4. */
export function sirvVideoPath(spinPath: string, options: Record<string, unknown>): string {
  const file = baseOf(spinPath);
  const name = file.endsWith(".spin") ? file.slice(0, -".spin".length) : file;
  const { row = "single", width = 800, height = 600 } = options;
  return `${dirOf(spinPath)}/${name}_${row}_${width}x${height}.mp4`;
}

/** Says why the video is not the size that was asked for, when it is not. */
function sizeNote(frame: Size, asked: Partial<Size>, fitted: Size): string | undefined {
  if (asked.width === undefined || asked.height === undefined) return undefined;
  if (asked.width === fitted.width && asked.height === fitted.height) return undefined;
  return `Asked for ${asked.width}x${asked.height}; the spin's frames are ${frame.width}x${frame.height}, so the video keeps their proportions and is ${fitted.width}x${fitted.height}.`;
}

/** What Sirv reports about the finished video: its real size and length. */
async function videoFacts(
  client: SirvClient,
  video: string,
): Promise<{ width?: number; height?: number; duration?: number }> {
  try {
    const stat = await client.request<{ meta?: Record<string, unknown> }>("/files/stat", {
      query: { filename: video },
    });
    const { width, height, duration } = stat?.meta ?? {};
    return {
      ...(isPositive(width) ? { width } : {}),
      ...(isPositive(height) ? { height } : {}),
      ...(isPositive(duration) ? { duration } : {}),
    };
  } catch {
    return {};
  }
}

const DESTINATION = dirPath.optional();
const OUTPUT_NAME = z
  .string()
  .min(1)
  .max(200)
  .refine((name) => !/[\\/]/.test(name) && name !== "." && name !== "..", {
    message: "Give a file name only, without a folder (destination_folder sets the folder).",
  })
  .optional();
const OVERWRITE = z
  .boolean()
  .optional()
  .describe(
    "Replace a file that is already where the output would be written or saved. Without it nothing is created when a file is in the way.",
  );

/** The folder part of an account path ("" for a file in the root). */
function dirOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}
function baseOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
function withExtension(name: string, extension: string): string {
  return name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`;
}

/**
 * Where a generated file goes. Sirv's conversion and export endpoints take no
 * destination and no name: they write to a path fixed by the spin and the
 * settings (sirvPath). A folder or name the user asked for is applied by
 * moving the file afterwards.
 */
interface OutputPlan {
  sirvPath: string;
  folder?: string;
  name?: string;
}

/** Where a file that Sirv wrote at `path` should finally be. */
function finalPath(plan: OutputPlan, path: string = plan.sirvPath): string {
  const folder = (plan.folder ?? dirOf(path)).replace(/\/+$/, "");
  return `${folder}/${plan.name ?? baseOf(path)}`;
}

async function pathExists(client: SirvClient, path: string): Promise<boolean> {
  try {
    await client.request("/files/stat", { query: { filename: path } });
    return true;
  } catch (error) {
    if (error instanceof SirvApiError && error.status === 404) return false;
    throw error;
  }
}

/**
 * The files a run would replace: whatever already sits where Sirv will write
 * and where the result is to be saved. Sirv overwrites its own path without
 * asking, and a move onto an existing file replaces that file too, so both
 * have to be looked at before anything is created.
 */
async function takenPaths(client: SirvClient, plan: OutputPlan): Promise<string[]> {
  const paths = [...new Set([finalPath(plan), plan.sirvPath])];
  const exists = await Promise.all(paths.map((path) => pathExists(client, path)));
  return paths.filter((_, index) => exists[index]);
}

function outputExists(what: "video" | "ZIP", plan: OutputPlan, taken: string[]) {
  const target = finalPath(plan);
  const staging = plan.sirvPath !== target && taken.includes(plan.sirvPath);
  const facts = [
    taken.includes(target) ? `A file already exists at ${target}.` : undefined,
    staging
      ? `Sirv writes the ${what} to ${plan.sirvPath} before it can be moved or renamed, and a file is already there.`
      : undefined,
  ].filter(Boolean);
  return {
    code: "OUTPUT_EXISTS",
    message: `Nothing was created, so nothing was replaced. ${facts.join(" ")}`,
    hint: staging
      ? `overwrite=true replaces the existing file. To keep it, the file at ${plan.sirvPath} has to be moved or renamed first (sirv_move_file).`
      : "overwrite=true replaces the existing file. output_name or destination_folder save the new one under another name or in another folder, which keeps both.",
  };
}

/**
 * Move a file Sirv has just generated to where the user asked for it. The move
 * is a rename, which creates the folder when it is missing and REPLACES a file
 * already at the target - hence the checks before it.
 *
 * A failed move is not a failed conversion: the file exists, so say where it
 * is and why it stayed there.
 */
async function settleOutput(
  client: SirvClient,
  created: string,
  plan: OutputPlan,
  overwrite: boolean,
): Promise<{ path: string; moved?: boolean; note?: string }> {
  const target = finalPath(plan, created);
  if (target === created) return { path: created };
  try {
    // A file may have appeared while Sirv was rendering or exporting.
    if (!overwrite && (await pathExists(client, target))) {
      return {
        path: created,
        moved: false,
        note: `The file was created at ${created}. It was not moved to ${target}, because a file is already there.`,
      };
    }
    await client.request("/files/rename", { method: "POST", query: { from: created, to: target } });
    return { path: target, moved: true, note: `Saved as ${target}.` };
  } catch (error) {
    return {
      path: created,
      moved: false,
      note: `The file was created, but could not be moved to ${target}: ${errorPayload(error).message} It is at ${created}.`,
    };
  }
}

function notASpin(filename: string) {
  return {
    code: "NOT_A_SPIN",
    message: `${filename} is not a 360 spin. This tool needs the path of a .spin file.`,
    hint: "Find spins with sirv_search_files (query: extension:.spin). For a normal image use sirv_build_image_url.",
  };
}
