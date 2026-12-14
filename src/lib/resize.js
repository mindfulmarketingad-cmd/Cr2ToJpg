/** Output pixel size. Never enlarges. */
export function outputSize(width, height, resize) {
  const mode = resize?.mode || "none";
  if (mode === "percent") {
    const percent = clamp(Number(resize.value) || 100, 1, 100) / 100;
    return {
      width: Math.max(1, Math.round(width * percent)),
      height: Math.max(1, Math.round(height * percent)),
    };
  }
  if (mode === "long") {
    const edge = Math.round(Number(resize.value) || 0);
    const long = Math.max(width, height);
    if (edge < 32 || edge >= long) return { width, height };
    const scale = edge / long;
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
  }
  return { width, height };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
