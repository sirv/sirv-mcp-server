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

export interface ImageOptions {
  width?: number;
  height?: number;
  format?: "auto" | "webp" | "avif" | "jpg" | "png" | "original";
  quality?: number;
  scale_mode?: "fit" | "fill" | "ignore" | "noup";
  crop_aspect_ratio?: string;
  crop_type?: "poi" | "face" | "trim" | "crop";
  grayscale?: boolean;
  blur?: number;
  rotate?: number;
  watermark?: {
    image: string;
    position?: string;
    scale?: number;
    opacity?: number;
  };
  profile?: string;
  extra_params?: Record<string, string | number | boolean>;
}

/** Translate high-level image options into Sirv dynamic-imaging query params. */
export function imageParams(opts: ImageOptions): URLSearchParams {
  const params = new URLSearchParams();
  const set = (k: string, v: string | number) => params.set(k, String(v));
  if (opts.width) set("w", opts.width);
  if (opts.height) set("h", opts.height);
  if (opts.quality) set("q", opts.quality);
  if (opts.format && opts.format !== "auto") set("format", opts.format);
  if (opts.scale_mode) set("scale.option", opts.scale_mode);
  if (opts.crop_aspect_ratio) set("crop.aspectratio", opts.crop_aspect_ratio);
  if (opts.crop_type) set("crop.type", opts.crop_type);
  if (opts.grayscale) set("grayscale", "1");
  if (typeof opts.blur === "number") set("blur", opts.blur);
  if (typeof opts.rotate === "number") set("rotate", opts.rotate);
  if (opts.profile) set("profile", opts.profile);
  if (opts.watermark) {
    set("watermark.image", opts.watermark.image);
    if (opts.watermark.position) set("watermark.position", opts.watermark.position);
    if (typeof opts.watermark.scale === "number") set("watermark.scale", opts.watermark.scale);
    if (typeof opts.watermark.opacity === "number")
      set("watermark.opacity", opts.watermark.opacity);
  }
  for (const [k, v] of Object.entries(opts.extra_params ?? {})) set(k, String(v));
  return params;
}

/** Build a full Sirv image URL from a base, file path and options. */
export function buildImageUrl(base: string, file_path: string, opts: ImageOptions): string {
  const qs = imageParams(opts).toString();
  return `${base}${encodePath(file_path)}${qs ? `?${qs}` : ""}`;
}
