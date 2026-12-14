/** Rough output size so the quality slider can show a live estimate. */
export function estimateBytes(pixels, quality, format) {
  const q = Math.min(1, Math.max(0.4, quality || 0.92));
  if (format === "png") return Math.round(pixels * 1.1);
  const factor = 0.02 + (format === "webp" ? 0.12 : 0.16) * q ** 1.35;
  return Math.round(pixels * factor);
}
