import { posix } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CONVERSION_TIMEOUT_MS, SirvApiError, type SirvClient } from "../client.js";
import type { SirvConfig } from "../config.js";
import { DESTRUCTIVE, READ_ONLY, deliveryPath, filePath, stableUrlPath } from "../schemas.js";
import { widgetMeta } from "../ui/index.js";
import {
  encodePath,
  isSpinPath,
  replacedByExtra,
  resolveCdnBase,
  spinPosterUrl,
  spinPreviewUrl,
  splitSirvRef,
} from "../url.js";
import {
  DESTINATION,
  OUTPUT_NAME,
  OVERWRITE,
  type OutputPlan,
  baseOf,
  cleanUp,
  dirOf,
  finalPath,
  freePath,
  isUnsettled,
  move,
  moveToTrash,
  occupied,
  outputExists,
  settleOutput,
  withExtension,
  workFolder,
} from "./output.js";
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

/** True for https://<account>.sirv.com, the form every Sirv CDN domain has. */
function isSirvOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && /^[a-z0-9-]+\.sirv\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/** Download an image and return it as an MCP image block, or undefined. */
async function fetchImageBlock(
  url: string,
  budget: number,
): Promise<{ type: "image"; data: string; mimeType: string } | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (
      !res.ok ||
      !mimeType?.startsWith("image/") ||
      Number(res.headers.get("content-length")) > budget
    ) {
      await res.body?.cancel();
      return undefined;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > budget) return undefined;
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
      annotations: DESTRUCTIVE,
      description: `Create a 360-degree spin from an uploaded video file. Optionally trim the video (start/end seconds) and choose how many frames to extract (8-512). The product can then be embedded as an interactive spinner. The result says how many frames the spin has.

WHERE IT IS SAVED: a spin is a folder holding its frames (001.jpg, 002.jpg...) and the .spin file. Sirv makes it next to the video and names it after the video: /videos/shoe.mp4 gives /videos/shoe/shoe.spin. destination_folder and output_name put it in another folder or under another name.

EXISTING SPINS: the name is the same on every run, so a second run would replace the first spin and its frames. The tool checks first: if the spin's folder already has something in it, nothing is converted and the result names that folder, with a free name for keeping both. overwrite=true replaces it: the whole old folder goes to the Trash once the new spin is ready.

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
        destination_folder: DESTINATION.describe(
          "Folder to make the spin's own folder in, e.g. /spins. Omit to make it next to the video. Created if it does not exist.",
        ),
        output_name: OUTPUT_NAME.describe(
          "Name for the spin and its folder, e.g. shoe-slow gives shoe-slow/shoe-slow.spin. Omit to name it after the video.",
        ),
        overwrite: OVERWRITE,
      },
    },
    async ({ filename, start, end, frames, destination_folder, output_name, overwrite }) => {
      const options: Record<string, number> = {};
      if (start !== undefined) options.start = start;
      if (end !== undefined) options.end = end;
      if (frames !== undefined) options.frames = frames;

      const extension = posix.extname(filename);
      const videoName = posix.basename(filename, extension);
      const name = output_name?.replace(/\.spin$/i, "") || videoName;
      const sirvFolder = `${dirOf(filename)}/${videoName}`;
      const parent = (destination_folder ?? dirOf(filename)).replace(/\/+$/, "");
      const target = `${parent}/${name}`;
      let work: string | undefined;
      let converting = false;
      try {
        const existing = await folderState(client, target);
        if (existing === "file" || (existing === "filled" && !overwrite)) {
          return fail(
            outputExists(
              existing === "file"
                ? `A file is already at ${target}, where the spin's folder would be.`
                : `A folder with files in it already exists at ${target}, where the spin and its frames would be saved.`,
              await freePath(client, target),
            ),
          );
        }
        if (existing === "filled" && filename.startsWith(`${target}/`)) {
          return fail({
            code: "SOURCE_IN_OUTPUT",
            message: `Nothing was created. The video is inside ${target}, the folder that would be replaced.`,
            hint: "output_name or destination_folder save the spin somewhere else.",
          });
        }

        // Sirv only ever writes to the folder named after the video. For any
        // other place, and for a replacement, a copy of the video with the
        // wanted name is converted in a folder of its own and the finished
        // spin is moved. Converting on top of an old spin would also mix the
        // two: frames the new run does not rewrite stay, and Sirv counts every
        // numbered image in the folder.
        const direct = target === sirvFolder && existing !== "filled";
        let source = filename;
        if (!direct) {
          work = workFolder(target);
          source = `${work}/${name}${extension}`;
          await client.request("/files/copy", {
            method: "POST",
            query: { from: filename, to: source },
            timeoutMs: CONVERSION_TIMEOUT_MS,
          });
        }
        converting = true;
        const result = await client.request<{ filename?: string }>("/files/video2spin", {
          method: "POST",
          body: { filename: source, ...(Object.keys(options).length ? { options } : {}) },
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        if (!result?.filename) return fail(OUTPUT_UNCONFIRMED);

        let spin = result.filename;
        let replaced: string | undefined;
        const notes: string[] = [];
        if (work) {
          const made = dirOf(spin);
          try {
            if (existing === "filled") replaced = await moveToTrash(client, target);
            await move(client, made, target);
            spin = `${target}/${baseOf(spin)}`;
            if (replaced) notes.push(`The previous folder is in the Trash, at ${replaced}.`);
          } catch (error) {
            notes.push(
              `The spin was created, but could not be moved to ${target}: ${errorPayload(error).message} It is at ${spin}.`,
            );
            // Put the old spin back rather than leave its address empty.
            if (replaced) {
              const trashed = replaced;
              const restored = await move(client, trashed, target).then(
                () => true,
                () => false,
              );
              notes.push(
                restored
                  ? "The existing spin was left in place."
                  : `The previous folder is in the Trash, at ${trashed}.`,
              );
              replaced = undefined;
            }
          }
          await cleanUp(client, work, [source]);
        }

        const count = frameCount(await readSpin(client, spin));
        if (count === undefined) notes.push("The number of frames could not be read yet.");
        const base = await resolveCdnBase(client, config).catch(() => undefined);
        return ok({
          filename: spin,
          ...(count !== undefined ? { frames: count } : {}),
          video: filename,
          url: base ? `${base}${encodePath(spin)}` : undefined,
          ...(replaced ? { replaced: [target] } : {}),
          ...(notes.length ? { note: notes.join(" ") } : {}),
        });
      } catch (error) {
        if (!work) return fail(error);
        if (converting && isUnsettled(error)) return fail(stillWorking(error, work));
        await cleanUp(client, work, [`${work}/${name}${extension}`]);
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

EXISTING FILES: Sirv's name is the same on every run with the same settings, so a second run would replace the first video. The tool checks first: if a file is already where the video would be saved, nothing is rendered and the result names that file, with a free name for keeping both. overwrite=true replaces it; output_name or destination_folder keep both.

SIZE: width and height are a box the video is fitted into, keeping the spin's proportions. The tool asks Sirv what size the frames really come out at for that box and requests exactly that, so the file name states the video's real size: a square spin with default settings gives <spin name>_single_600x600.mp4, and one asked for 1280x720 gives about 720x720 (Sirv's scaler can land a pixel or two under, e.g. 718x718). With only width or only height given, that side is used and the other follows. The result reports the video's real width, height and duration, how many frames of the spin it is made from and how many rotations it shows; 'summary' has these in one line.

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
      let work: WorkingSpin | undefined;
      try {
        // "options" is always sent, even empty. Sirv's API reads a field off it
        // before applying its defaults, so a request without the object fails
        // with HTTP 500 "An internal server error occurred" - which is what
        // every conversion with default settings used to get.
        // Sirv fits the frames into the width x height box and names the file
        // after the box, so a square spin came out 600x600 in a file called
        // ..._800x600.mp4. Asking for the fitted size makes the name true.
        const source = await readSpin(client, filename);
        const frame = await spinFrame(client, filename, source);
        const asked = { width: opts.width, height: opts.height };
        const cdn = frame ? await resolveCdnBase(client, config) : undefined;
        const fitted = frame ? await realVideoSize(frame, asked, cdn) : undefined;
        if (fitted) Object.assign(options, fitted);

        // Sirv names the video after the spin and the settings alone, so the
        // name is known before rendering - and so is whether a run would
        // replace a video that is already there.
        const plan: OutputPlan = {
          sirvPath: sirvVideoPath(filename, options),
          folder: destination_folder,
          name: output_name ? withExtension(output_name, ".mp4") : undefined,
        };
        const target = finalPath(plan);
        const taken = await occupied(client, plan);
        if (taken.target && !overwrite) {
          return fail(
            outputExists(`A file already exists at ${target}.`, await freePath(client, target)),
          );
        }

        // Sirv's own path is taken, whether or not the video is to end up
        // there: render from a working copy of the spin, so the file that is
        // there stays until the new one is ready.
        if (taken.sirvPath) work = await workingSpin(client, filename);
        const result = await client.request<{ filename?: string }>("/files/spin2video", {
          method: "POST",
          body: { filename: work?.spin ?? filename, options },
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        if (!result?.filename) return fail(OUTPUT_UNCONFIRMED);
        const real = await videoFacts(client, result.filename);
        const placed = await settleOutput(
          client,
          result.filename,
          work ? finalPath(beside(plan), result.filename) : finalPath(plan, result.filename),
          overwrite === true,
        );
        if (work) await cleanUp(client, work.folder, [work.spin]);
        const replaced = taken.target && placed.path === target ? [target] : [];
        const base = cdn ?? (await resolveCdnBase(client, config));
        const notes = [
          fitted && frame ? sizeNote(frame, asked, fitted) : undefined,
          !real.width || !real.height
            ? "Video dimensions are not available yet. Check the file metadata before relying on its name."
            : undefined,
          placed.note,
          replaced.length ? PREVIOUS_IN_TRASH : undefined,
        ].filter(Boolean);
        const made = framesUsed(source, opts.row, opts.loops);
        return ok({
          ...(made ? { summary: videoSummary(made, real) } : {}),
          filename: placed.path,
          spin: filename,
          url: base ? `${base}${encodePath(placed.path)}` : undefined,
          ...real,
          ...made,
          ...(placed.moved !== undefined ? { moved: placed.moved } : {}),
          ...(replaced.length ? { replaced } : {}),
          ...(notes.length ? { note: notes.join(" ") } : {}),
        });
      } catch (error) {
        if (!work) return fail(error);
        if (isUnsettled(error)) return fail(stillWorking(error, work.folder));
        await cleanUp(client, work.folder, [work.spin]);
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
      // The preview is downloaded by this server. account_alias takes any
      // host, so on the hosted server it would otherwise be a way to make the
      // server request internal addresses.
      const mayDownload =
        isSirvOrigin(base) ||
        base === (await resolveCdnBase(client, config).catch(() => undefined));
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
          .describe(
            "Raw Sirv query params to append verbatim. They win over the arguments above; the result then says so in 'notes'.",
          ),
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
      const notes = replacedByExtra(params, args.extra_params);
      for (const [k, v] of Object.entries(args.extra_params ?? {})) params.set(k, String(v));
      const qs = params.toString();
      return ok({
        url: `${base}${encodePath(args.file_path)}${qs ? `?${qs}` : ""}`,
        ...(notes.length ? { notes } : {}),
      });
    },
  );

  server.registerTool(
    "sirv_export_spin_360",
    {
      title: "Export a 360 spin for a marketplace",
      annotations: DESTRUCTIVE,
      description: `Generate a marketplace-ready ZIP of 360 spin frames that meets a retailer's exact dimension/format/naming requirements, and get a download URL for it. Sirv always saves the ZIP in the account next to the spin; destination_folder and output_name put it in another folder or under another name, and the tool moves it there itself. The ZIP is named after the product identifier, so exporting the same product again would replace the earlier ZIP: if a file is already where the ZIP would be saved, nothing is exported and the result names that file, with a free name for keeping both. overwrite=true replaces it. Supports Amazon, Walmart, Home Depot, Lowe's, Grainger and MSC Direct. You must supply that retailer's product identifier.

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
      let work: WorkingSpin | undefined;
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
        const wanted = finalPath(plan);
        const taken = await occupied(client, plan);
        const fixed = marketplace === "msc" && taken.sirvPath;
        if (fixed && !overwrite) {
          // MSC exports always go to one fixed folder, so there is no building
          // this one anywhere else first.
          const also = taken.target && wanted !== plan.sirvPath;
          return fail({
            code: "OUTPUT_EXISTS",
            message: `Nothing was created, so nothing was replaced. Sirv builds every MSC export at ${plan.sirvPath} before it can be moved or renamed, and a file is already there.${also ? ` A file already exists at ${wanted} too.` : ""}`,
            hint: "Replacing it or keeping both is the user's choice. overwrite=true replaces it. Moving or renaming the existing file with sirv_move_file first keeps both.",
          });
        }
        if (taken.target && !overwrite) {
          return fail(
            outputExists(`A file already exists at ${wanted}.`, await freePath(client, wanted)),
          );
        }
        if (taken.sirvPath && !fixed) {
          // Build from a working copy of the spin, so the ZIP that is there
          // stays until the new one is ready. It also makes Sirv build one:
          // for Amazon it returns the ZIP already at its usual path when the
          // identifier matches, even if the spin has changed since.
          work = await workingSpin(client, filename);
          body.filename = work.spin;
        }

        const result = await client.request<{ filename?: string }>(target.path, {
          method: "POST",
          body,
          timeoutMs: CONVERSION_TIMEOUT_MS,
        });
        if (!result?.filename) return fail(OUTPUT_UNCONFIRMED);
        // Sirv answers with where it saved the ZIP in the account, not a link.
        // Any file in the account is served from its CDN domain, so that is
        // the download URL.
        const placed = await settleOutput(
          client,
          result.filename,
          work ? finalPath(beside(plan), result.filename) : finalPath(plan, result.filename),
          overwrite === true,
        );
        if (work) await cleanUp(client, work.folder, [work.spin]);
        const zip = placed.path;
        const replaced = [
          ...(taken.target && zip === wanted ? [wanted] : []),
          ...(taken.sirvPath && !work && plan.sirvPath !== wanted ? [plan.sirvPath] : []),
        ];
        const base = await resolveCdnBase(client, config);
        return ok({
          marketplace,
          spin: filename,
          zip,
          url: base ? `${base}${encodePath(zip)}` : undefined,
          ...(placed.moved !== undefined ? { moved: placed.moved } : {}),
          ...(replaced.length ? { replaced } : {}),
          note: `${placed.note ? `${placed.note} ` : ""}The ZIP is saved at ${zip} and stays there until deleted.${work && replaced.length ? ` ${PREVIOUS_IN_TRASH}` : ""}`,
        });
      } catch (error) {
        if (work && !isUnsettled(error)) await cleanUp(client, work.folder, [work.spin]);
        if (error instanceof SirvApiError && error.payload.code === "TIMEOUT") {
          return fail({
            code: "EXPORT_STILL_RUNNING",
            message: `Sirv has not finished building the ${marketplace} export of ${filename} yet, so there is no download link. The export was not cancelled.`,
            hint: `Large spins take a while. The ZIP is saved in ${work?.folder ?? (marketplace === "msc" ? "/.Export/MSC-Spins" : "the same folder as the spin")} when it is ready: look for a new .zip there with sirv_list_folder in a minute, rather than starting the export again.`,
          });
        }
        if (work && isUnsettled(error)) return fail(stillWorking(error, work.folder));
        return fail(error);
      }
    },
  );
}

interface Size {
  width: number;
  height: number;
}

/** A .spin file: JSON listing the frames of each row, by position. */
interface Spin {
  layers?: Record<string, Record<string, unknown>>;
  settings?: { startRow?: number };
}

async function readSpin(client: SirvClient, spinPath: string): Promise<Spin | undefined> {
  try {
    const spin = await client.request<unknown>("/files/download", {
      query: { filename: spinPath },
    });
    return (typeof spin === "string" ? JSON.parse(spin) : spin) as Spin;
  } catch {
    return undefined;
  }
}

interface FramesUsed {
  /** Frames of the spin that the video shows, each counted once. */
  spin_frames: number;
  /** Times the spin turns in the video. */
  rotations: number;
}

/** Sirv takes at most this many frames, evenly spread, into a video. */
const MAX_VIDEO_FRAMES = 512;

/**
 * What a video is made of, by the rules of Sirv's renderer: the start row
 * turned `loops` times, or with row "all" every row once. Undefined when the
 * spin could not be read.
 */
export function framesUsed(
  spin: Spin | undefined,
  row: "single" | "all" = "single",
  loops = 3,
): FramesUsed | undefined {
  const total = frameCount(spin);
  if (!spin?.layers || !total) return undefined;
  const rows = Object.keys(spin.layers);
  if (row === "all") {
    return { spin_frames: Math.min(total, MAX_VIDEO_FRAMES), rotations: rows.length };
  }
  const wanted = spin.layers[String(spin.settings?.startRow || 1)];
  const first = String(Math.min(...rows.map(Number)));
  const used = wanted && Object.keys(wanted).length ? wanted : spin.layers[first];
  const count = Object.keys(used ?? {}).length;
  return count ? { spin_frames: Math.min(count, MAX_VIDEO_FRAMES), rotations: loops } : undefined;
}

/** One line with the facts people ask about: frames, rotations, size, length. */
function videoSummary(made: FramesUsed, real: Partial<Size> & { duration?: number }): string {
  return [
    `${made.spin_frames} spin ${made.spin_frames === 1 ? "frame" : "frames"}`,
    `${made.rotations} ${made.rotations === 1 ? "rotation" : "rotations"}`,
    real.width && real.height ? `${real.width}x${real.height}` : undefined,
    real.duration ? `${real.duration} s` : undefined,
  ]
    .filter(Boolean)
    .join(", ");
}

/** How many frames a spin has, over all its rows. */
function frameCount(spin: Spin | undefined): number | undefined {
  if (!spin?.layers || typeof spin.layers !== "object") return undefined;
  return Object.values(spin.layers).reduce((sum, row) => sum + Object.keys(row ?? {}).length, 0);
}

interface WorkingSpin {
  folder: string;
  spin: string;
}

/**
 * A copy of the spin file in a folder of its own, so that what Sirv makes from
 * it lands there and not on a file that exists. Only the small .spin file is
 * copied: its frames are listed relative to its folder, so they are written
 * out as full paths, which Sirv accepts as well.
 */
async function workingSpin(client: SirvClient, spinPath: string): Promise<WorkingSpin> {
  const original = await readSpin(client, spinPath);
  if (!frameCount(original)) {
    throw new SirvApiError(502, {
      code: "SPIN_UNREADABLE",
      message: `Nothing was created. Sirv's usual path for the output is taken, and ${spinPath} could not be read to build it elsewhere.`,
      hint: "Moving or renaming the existing output with sirv_move_file frees the usual path.",
    });
  }
  const layers = Object.fromEntries(
    Object.entries(original?.layers ?? {}).map(([row, frames]) => [
      row,
      Object.fromEntries(
        Object.entries(frames).map(([position, frame]) => [
          position,
          typeof frame === "string" && !frame.startsWith("/")
            ? `${dirOf(spinPath)}/${frame}`
            : frame,
        ]),
      ),
    ]),
  );
  const folder = workFolder(spinPath);
  const spin = `${folder}/${baseOf(spinPath)}`;
  await client.request("/files/upload", {
    method: "POST",
    query: { filename: spin },
    rawBody: JSON.stringify({ ...original, layers }),
    contentType: "application/json",
  });
  return { folder, spin };
}

/** The plan for a file made in a working folder: "next to the spin" is meant of the original. */
function beside(plan: OutputPlan): OutputPlan {
  return { ...plan, folder: plan.folder ?? dirOf(plan.sirvPath) };
}

const PREVIOUS_IN_TRASH = "The previous file is in the Trash.";

/** Sirv gave no answer and may still be at work: say where the output will be. */
function stillWorking(error: unknown, folder: string) {
  return {
    ...errorPayload(error),
    hint: `Sirv may still be working. Nothing that existed was changed. The output appears in the working folder ${folder} when it is ready; sirv_list_folder shows it and sirv_move_file puts it in place.`,
  };
}

/** What is at the path a new folder is meant for. An empty folder is as good as none. */
async function folderState(client: SirvClient, path: string): Promise<"free" | "file" | "filled"> {
  try {
    const stat = await client.request<{ isDirectory?: boolean }>("/files/stat", {
      query: { filename: path },
    });
    if (stat?.isDirectory !== true) return "file";
  } catch (error) {
    if (error instanceof SirvApiError && error.status === 404) return "free";
    throw error;
  }
  const listing = await client.request<{ contents?: unknown[] }>("/files/readdir", {
    query: { dirname: path },
  });
  return listing?.contents?.length === 0 ? "free" : "filled";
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
async function spinFrame(
  client: SirvClient,
  spinPath: string,
  spin: Spin | undefined,
): Promise<Frame | undefined> {
  try {
    const layers = spin?.layers;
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

function notASpin(filename: string) {
  return {
    code: "NOT_A_SPIN",
    message: `${filename} is not a 360 spin. This tool needs the path of a .spin file.`,
    hint: "Find spins with sirv_search_files (query: extension:.spin). For a normal image use sirv_build_image_url.",
  };
}
