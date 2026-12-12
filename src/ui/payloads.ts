/**
 * Adapters that turn raw Sirv API responses into the flat shapes the widgets
 * expect. Deliberately defensive: the REST responses are typed loosely (see
 * docs/api-gotchas.md) and a widget must never be the reason a tool call fails,
 * so anything unrecognised degrades to an empty list rather than throwing.
 */

export interface GalleryItem {
  path: string;
  name: string;
  isDirectory: boolean;
  contentType?: string;
  size?: number;
  mtime?: string;
}

export interface GalleryPayload extends Record<string, unknown> {
  kind: "gallery";
  source: "search" | "folder";
  cdnBase: string | null;
  items: GalleryItem[];
  total: number;
  query?: string;
  dirname?: string;
  continuation?: string;
}

/**
 * Folders first, then natural alphabetical - "file2" before "file10", and case
 * differences ignored. Sirv returns readdir in its own order and search hits
 * frequently share an identical relevance score, so without this the grid looks
 * shuffled.
 */
export function sortGalleryItems(items: GalleryItem[]): GalleryItem[] {
  return [...items].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

export function galleryFromSearch(
  result: unknown,
  cdnBase: string | undefined,
  query: string,
  options: { sorted?: boolean } = {},
): GalleryPayload {
  const root = asRecord(result);
  const hits = firstArray(root, ["hits", "results", "files", "contents", "data"]);
  const items = hits
    .map((hit) => toGalleryItem(hit))
    .filter((item): item is GalleryItem => item !== undefined);
  return {
    kind: "gallery",
    source: "search",
    cdnBase: cdnBase ?? null,
    // Only when the caller did not ask for a specific order - an explicit sort
    // must survive.
    items: options.sorted === false ? items : sortGalleryItems(items),
    total: totalOf(root, items.length),
    query,
  };
}

export function galleryFromReaddir(
  result: unknown,
  cdnBase: string | undefined,
  dirname: string,
): GalleryPayload {
  const root = asRecord(result);
  const entries = firstArray(root, ["contents", "files", "entries", "data"]);
  const items = entries
    .map((entry) => toGalleryItem(entry, dirname))
    .filter((item): item is GalleryItem => item !== undefined);
  const continuation = str(root?.continuation);
  return {
    kind: "gallery",
    source: "folder",
    cdnBase: cdnBase ?? null,
    items: sortGalleryItems(items),
    total: totalOf(root, items.length),
    dirname,
    ...(continuation ? { continuation } : {}),
  };
}

export interface UsagePayload extends Record<string, unknown> {
  kind: "usage";
  storage: { used: number; total?: number; files?: number } | null;
  transfer: {
    total: number;
    requests: number;
    from?: string;
    to?: string;
    series: Array<{ label: string; bytes: number }>;
  } | null;
}

export function usagePayload(
  storageRaw: unknown,
  transferRaw: unknown,
  period?: { from: string; to: string },
): UsagePayload {
  const transfer = toTransfer(transferRaw);
  // Sirv returns only the days that had traffic, so the dates of the first and
  // last record understate the period that was actually asked for.
  if (transfer && period) Object.assign(transfer, period);
  return { kind: "usage", storage: toStorage(storageRaw), transfer };
}

/**
 * GET /account/storage, as Sirv returns it:
 *   { plan, burstable, extra, used, files, quotaExceededDate }
 * There is no "total": the allowance is the plan plus any purchased extra.
 * `burstable` is a temporary overage buffer, not part of what the user has.
 */
function toStorage(raw: unknown): UsagePayload["storage"] {
  const rec = asRecord(raw);
  const used = num(rec?.used);
  if (!rec || used === undefined || used < 0) return null;
  const plan = num(rec.plan);
  const total = plan !== undefined ? plan + (num(rec.extra) ?? 0) : plus(used, num(rec.remaining));
  const files = num(rec.files);
  return {
    used,
    ...(total !== undefined ? { total } : {}),
    ...(files !== undefined ? { files } : {}),
  };
}

/**
 * GET /stats/http, as Sirv returns it: one entry per day, keyed by that day's
 * epoch-millisecond timestamp, with no totals for the period:
 *   { "1794096000000": { total: { count: 881, size: 5120840 } }, ... }
 * The period total therefore has to be summed here. Reading it as a list (an
 * earlier guess at the shape) found nothing and showed "0 B" for an account
 * that had served hundreds of megabytes.
 */
function toTransfer(raw: unknown): UsagePayload["transfer"] {
  const rec = asRecord(raw);
  if (!rec) return null;

  const days = [];
  for (const [key, value] of Object.entries(rec)) {
    if (!/^\d{10,}$/.test(key)) continue;
    const time = Number(key);
    const total = asRecord(asRecord(value)?.total);
    const bytes = num(total?.size);
    const requests = num(total?.count);
    // A partial sum can look plausible even if one day's data is missing.
    if (
      !Number.isFinite(new Date(time).getTime()) ||
      bytes === undefined ||
      bytes < 0 ||
      requests === undefined ||
      requests < 0
    )
      return null;
    days.push({ time, bytes, requests });
  }
  days.sort((a, b) => a.time - b.time);
  // No daily entries means a shape this does not understand. Say nothing
  // rather than a confident zero.
  if (days.length === 0) return null;

  const series = days.map((day) => ({
    label: new Date(day.time).toISOString().slice(0, 10),
    bytes: day.bytes,
  }));
  return {
    total: days.reduce((sum, day) => sum + day.bytes, 0),
    requests: days.reduce((sum, day) => sum + day.requests, 0),
    from: series[0]?.label,
    to: series[series.length - 1]?.label,
    series,
  };
}

/**
 * Sirv returns entries in a few different shapes depending on the endpoint
 * (readdir gives bare filenames relative to the folder; search returns full
 * paths, sometimes wrapped in an Elasticsearch-style _source).
 */
function toGalleryItem(entry: unknown, dirname?: string): GalleryItem | undefined {
  const raw = asRecord(entry);
  if (!raw) return undefined;
  const rec = asRecord(raw._source) ?? raw;

  const explicitPath = str(rec.filename) ?? str(rec.path) ?? str(rec.file);
  const bareName = str(rec.name) ?? str(rec.basename);
  const path = explicitPath?.startsWith("/")
    ? explicitPath
    : joinPath(str(rec.dirname) ?? dirname, explicitPath ?? bareName);
  if (!path) return undefined;

  const isDirectory =
    rec.isDirectory === true || rec.isFolder === true || rec.contentType === "folder";

  return {
    path,
    name: bareName ?? path.split("/").pop() ?? path,
    isDirectory,
    contentType: str(rec.contentType) ?? str(rec.mimeType),
    size: num(rec.size),
    mtime: str(rec.mtime) ?? str(rec.modified) ?? str(rec.mtimeMs),
  };
}

function joinPath(dir: string | undefined, name: string | undefined): string | undefined {
  if (!name) return undefined;
  if (name.startsWith("/")) return name;
  const base = (dir ?? "/").replace(/\/+$/, "");
  return `${base}/${name}`;
}

function totalOf(root: Record<string, unknown> | undefined, fallback: number): number {
  const total = root?.total ?? root?.count ?? asRecord(root?.hits)?.total;
  return num(total) ?? num(asRecord(total)?.value) ?? fallback;
}

function firstArray(root: Record<string, unknown> | undefined, keys: string[]): unknown[] {
  if (!root) return [];
  for (const key of keys) {
    const value = root[key];
    if (Array.isArray(value)) return value;
    // Elasticsearch nests the list one level deeper: { hits: { hits: [...] } }.
    const nested = asRecord(value);
    if (nested) {
      for (const inner of keys) {
        if (Array.isArray(nested[inner])) return nested[inner] as unknown[];
      }
    }
  }
  return [];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function plus(a: number, b: number | undefined): number | undefined {
  return b === undefined ? undefined : a + b;
}
