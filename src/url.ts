import type { SirvConfig } from "./config.js";

/**
 * Normalize anything that names a delivery domain into an absolute origin.
 *
 * GET /account returns cdnURL WITHOUT a scheme ("igor.sirv.com"), so passing it
 * straight into a URL builder produced relative-looking, unusable links. Accepts
 * a bare alias, a bare host, or a full URL.
 */
export function normalizeCdnBase(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const bare = trimmed.replace(/^(?:https?:)?\/\//i, "");
  const host = bare.replace(/\/+$/, "");
  if (!host || /[\s\\/?#@]/.test(host)) return undefined;
  const scheme = /^http:\/\//i.test(trimmed) ? "http" : "https";
  const alias = bare === trimmed && !host.includes(".") && !host.includes(":");
  try {
    const url = new URL(`${scheme}://${host}${alias ? ".sirv.com" : ""}`);
    return url.hostname.startsWith(".") || url.hostname.includes("..") ? undefined : url.origin;
  } catch {
    return undefined;
  }
}

/** Resolve the CDN base (https://<alias>.sirv.com) from config or an override. */
export function cdnBase(
  config: Pick<SirvConfig, "accountAlias">,
  override?: string,
): string | undefined {
  return normalizeCdnBase(override ?? config.accountAlias);
}

interface CdnUrlSource {
  getCdnUrl(): Promise<string | undefined>;
}

/**
 * Resolve the CDN base for the local URL builders, in priority order:
 * explicit override > SIRV_ACCOUNT_ALIAS > cdnURL fetched from GET /account.
 */
export async function resolveCdnBase(
  client: CdnUrlSource,
  config: Pick<SirvConfig, "accountAlias">,
  override?: string,
): Promise<string | undefined> {
  // An invalid explicit override must never silently select another account.
  // A blank one is not an override at all: hosts fill unused optional strings
  // with "", and that must fall through to the account's own domain.
  if (override?.trim()) return normalizeCdnBase(override);
  return cdnBase(config) ?? normalizeCdnBase(await client.getCdnUrl());
}

/** URL-encode each path segment while preserving slashes. */
export function encodePath(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export type SirvFormat = "optimal" | "webp" | "png" | "jpg" | "original";
export type SirvPosition =
  | "center"
  | "north"
  | "south"
  | "east"
  | "west"
  | "northeast"
  | "northwest"
  | "southeast"
  | "southwest";
export type SirvColortone =
  | "sepia"
  | "warm"
  | "cold"
  | "sunset"
  | "purpletan"
  | "texas"
  | "aurora"
  | "blackberry"
  | "coffee"
  | "clearwater"
  | "dusk"
  | "stereo"
  | "none";

/**
 * High-level options for the Sirv dynamic imaging URL builder. Field names are
 * friendly; imageParams() maps them to the exact Sirv query params documented
 * at https://sirv.com/help/articles/dynamic-imaging/.
 */
export interface ImageOptions {
  // Resize
  width?: number;
  height?: number;
  longest?: number;
  thumbnail?: number;
  scale_mode?: "fit" | "fill" | "ignore" | "noup";
  // Crop
  crop_width?: number;
  crop_height?: number;
  crop_x?: number | "center";
  crop_y?: number | "center";
  crop_type?: "trim" | "poi" | "face";
  // Format / quality
  format?: SirvFormat;
  quality?: number;
  // Colour / light
  grayscale?: boolean;
  colortone?: SirvColortone;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  hue?: number;
  // Effects
  blur?: number;
  sharpen?: number;
  rotate?: number;
  flip?: boolean;
  flop?: boolean;
  // Watermark / overlay
  watermark?: {
    image: string;
    position?: SirvPosition | "tile";
    scale_width?: number;
    scale_height?: number;
    opacity?: number;
    rotate?: number;
  };
  profile?: string;
  extra_params?: Record<string, string | number | boolean>;
}

/** Translate high-level image options into Sirv dynamic-imaging query params. */
export function imageParams(opts: ImageOptions): URLSearchParams {
  const params = new URLSearchParams();
  const set = (k: string, v: string | number) => params.set(k, String(v));
  const num = (k: string, v: number | undefined) => {
    if (typeof v === "number") set(k, v);
  };

  // Resize
  num("w", opts.width);
  num("h", opts.height);
  num("s", opts.longest);
  num("thumbnail", opts.thumbnail);
  if (opts.scale_mode) set("scale.option", opts.scale_mode);

  // Crop
  num("cw", opts.crop_width);
  num("ch", opts.crop_height);
  if (opts.crop_x !== undefined) set("cx", opts.crop_x);
  if (opts.crop_y !== undefined) set("cy", opts.crop_y);
  if (opts.crop_type) set("crop.type", opts.crop_type);

  // Format / quality
  if (opts.format) set("format", opts.format);
  num("q", opts.quality);

  // Colour / light
  if (opts.grayscale) set("grayscale", "true");
  if (opts.colortone) set("colortone", opts.colortone);
  num("brightness", opts.brightness);
  num("contrast", opts.contrast);
  num("saturation", opts.saturation);
  num("hue", opts.hue);

  // Effects
  num("blur", opts.blur);
  num("sharpen", opts.sharpen);
  num("rotate", opts.rotate);
  if (opts.flip) set("flip", "yes");
  if (opts.flop) set("flop", "yes");

  // Watermark / overlay
  if (opts.watermark) {
    set("watermark", opts.watermark.image);
    if (opts.watermark.position) set("watermark.position", opts.watermark.position);
    num("watermark.scale.width", opts.watermark.scale_width);
    num("watermark.scale.height", opts.watermark.scale_height);
    num("watermark.opacity", opts.watermark.opacity);
    num("watermark.rotate", opts.watermark.rotate);
  }

  if (opts.profile) set("profile", opts.profile);
  for (const [k, v] of Object.entries(opts.extra_params ?? {})) set(k, String(v));
  return params;
}

/** The builder arguments whose name differs from the Sirv parameter they set. */
const ARGUMENT_NAMES: Record<string, string> = {
  w: "width",
  h: "height",
  s: "longest",
  q: "quality",
  "scale.option": "scale_mode",
  cw: "crop_width",
  ch: "crop_height",
  cx: "crop_x",
  cy: "crop_y",
  "crop.type": "crop_type",
};

/**
 * Says which arguments extra_params replaced. It wins over the named
 * arguments by design, but asking for width 400 and getting 600 with no word
 * about it reads as a mistake.
 */
export function replacedByExtra(
  named: URLSearchParams,
  extra: Record<string, string | number | boolean> | undefined,
): string[] {
  return Object.entries(extra ?? {}).flatMap(([param, raw]) => {
    const asked = named.get(param);
    const value = String(raw);
    if (asked === null || asked === value) return [];
    const name = ARGUMENT_NAMES[param] ?? param;
    return [`extra_params ${param}=${value} replaced ${name}=${asked}; the URL uses ${value}.`];
  });
}

/**
 * Says when the size asked for is larger than the original. Sirv enlarges by
 * default (measured: a 1200px original asked for w=3000 is served at 3000px)
 * and keeps the original size only with scale.option=noup.
 * Says nothing when a crop or a profile makes the result hard to predict.
 */
export function enlargementNote(
  query: Record<string, string>,
  original: { width?: unknown; height?: unknown } | undefined,
): string | undefined {
  const W = Number(original?.width);
  const H = Number(original?.height);
  if (!(W > 0 && H > 0)) return undefined;
  if (["cw", "ch", "crop.type", "profile"].some((param) => param in query)) return undefined;
  const mode = query["scale.option"] ?? "fit";
  const scales: number[] = [];
  if (query.w !== undefined) scales.push(Number(query.w) / W);
  if (query.h !== undefined) scales.push(Number(query.h) / H);
  const combined = mode === "fill" || mode === "ignore" ? Math.max(...scales) : Math.min(...scales);
  const ways = [
    ...(scales.length ? [combined] : []),
    ...(query.s !== undefined ? [Number(query.s) / Math.max(W, H)] : []),
    ...(query.thumbnail !== undefined ? [Number(query.thumbnail) / Math.min(W, H)] : []),
  ];
  const scale = ways[0];
  if (ways.length !== 1 || scale === undefined || !(scale > 1)) return undefined;
  return mode === "noup"
    ? `The original is ${W}x${H}, smaller than the size asked for. scale_mode "noup" does not enlarge, so the result is smaller than asked.`
    : `The original is ${W}x${H}, smaller than the size asked for, so Sirv enlarges it and it can look soft. scale_mode "noup" prevents that.`;
}

/**
 * Preview URLs for the file types that are not themselves images.
 *
 * These are the forms Sirv itself uses:
 * - spin  -> ?w=&h=&image=<frames>&q=50   an animated GIF of the rotation
 * - spin  -> ?thumb&w=&q=50               a still poster frame (JPEG)
 * - video -> ?thumbnail=&q=50             a still poster frame (JPEG)
 * - 3D    -> ?thumbnail=&q=50             a rendered still (PNG)
 *
 * `image` is the frame count, clamped to however many the spin actually has, so
 * it doubles as the weight lever: bytes scale linearly with it. `q` only
 * affects the JPEG poster - GIF and PNG are palette formats and ignore it.
 */
export const SPIN_PREVIEW_FRAMES = 37;

export function spinPreviewUrl(src: string, size: number, frames = SPIN_PREVIEW_FRAMES): string {
  return `${src}?w=${size}&h=${size}&image=${frames}&q=50`;
}

/**
 * A still frame of a spin. Spins do not take ?thumbnail= like videos do - Sirv
 * answers that with HTTP 400 ("Additional properties not allowed: thumbnail").
 */
export function spinPosterUrl(src: string, size: number): string {
  return `${src}?thumb&w=${size}&q=50`;
}

/**
 * Split what the user handed over into a path and, when it was a full URL, the
 * host it pointed at. People paste the address they see in the browser
 * ("https://acme.sirv.com/Spins/shoe.spin"), not a path, and a tool that only
 * takes paths sends the model off to download the URL itself.
 *
 * `sirvOrigin` is set only for an https address on a *.sirv.com host. It is
 * used as a base the server may fetch from, so an arbitrary host must never
 * come back here; a custom domain is treated as a path on the connected
 * account instead.
 */
export function splitSirvRef(ref: string): { path: string; sirvOrigin?: string } {
  if (!/^https?:\/\//i.test(ref)) return { path: ref };
  let url: URL;
  try {
    url = new URL(ref);
  } catch {
    return { path: ref };
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    // Keep the raw pathname if it is not valid percent-encoding.
  }
  const onSirv = url.protocol === "https:" && /^[a-z0-9-]+\.sirv\.com$/i.test(url.hostname);
  return onSirv ? { path, sirvOrigin: `https://${url.hostname.toLowerCase()}` } : { path };
}

/** True when the path names a Sirv 360 spin. */
export function isSpinPath(path: string): boolean {
  return /\.spin$/i.test(path);
}

/** True for the extensions whose preview comes from ?thumbnail rather than the file itself. */
export function needsThumbPreview(name: string): boolean {
  return /\.(mp4|mov|webm|m4v|avi|mkv|glb|gltf|usdz|pdf)$/i.test(name);
}

/** Build a full Sirv image URL from a base, file path and options. */
export function buildImageUrl(base: string, file_path: string, opts: ImageOptions): string {
  const qs = imageParams(opts).toString();
  return `${base}${encodePath(file_path)}${qs ? `?${qs}` : ""}`;
}
