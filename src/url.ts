import type { SirvConfig } from "./config.js";

/** Resolve the CDN base (https://<alias>.sirv.com) from config or an override. */
export function cdnBase(
  config: Pick<SirvConfig, "accountAlias">,
  override?: string,
): string | undefined {
  const alias = override ?? config.accountAlias;
  if (!alias) return undefined;
  if (alias.startsWith("http")) return alias.replace(/\/+$/, "");
  return `https://${alias}.sirv.com`;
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
  return cdnBase(config, override) ?? (await client.getCdnUrl());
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

/** Build a full Sirv image URL from a base, file path and options. */
export function buildImageUrl(base: string, file_path: string, opts: ImageOptions): string {
  const qs = imageParams(opts).toString();
  return `${base}${encodePath(file_path)}${qs ? `?${qs}` : ""}`;
}
