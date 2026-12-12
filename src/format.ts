/**
 * A byte count the way the Sirv app writes it: decimal units (1 MB = 1,000,000
 * bytes) and two decimals, so 3,610,000 bytes is "3.61 MB". Whole values stay
 * bare ("500 MB"). Returns "" when there is no usable number.
 *
 * The widgets carry the same function as browser JavaScript (svBytes in
 * src/ui/shared.ts); a test holds the two together. Sizes must never be
 * divided by 1024 here: that is how one file came to be "3.4 MB" in one place
 * and "3.61 MB" in another.
 */
export function formatBytes(bytes: unknown): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  let rounded = Math.round(value * 100) / 100;
  // 999.996 rounds up to 1000 of this unit, which is 1 of the next.
  if (rounded >= 1000 && unit < units.length - 1) {
    rounded = 1;
    unit++;
  }
  return `${rounded % 1 === 0 ? String(rounded) : rounded.toFixed(2)} ${units[unit]}`;
}

/**
 * An account limit that Sirv defines in binary units. The per-file upload
 * limit of a "32 MB" plan is 33,554,432 bytes (32 x 1024 x 1024), so writing
 * it in decimal units gives "33.55 MB", a figure that appears nowhere in Sirv.
 * Exact binary multiples are therefore named the way the plan names them; any
 * other value falls back to the ordinary decimal form. This is for limits
 * only: file sizes, storage and transfer are decimal (see formatBytes).
 */
export function formatLimit(bytes: unknown): string {
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes <= 0)
    return formatBytes(bytes);
  if (bytes % 1024 ** 3 === 0) return `${bytes / 1024 ** 3} GB`;
  if (bytes % 1024 ** 2 === 0) return `${bytes / 1024 ** 2} MB`;
  return formatBytes(bytes);
}
