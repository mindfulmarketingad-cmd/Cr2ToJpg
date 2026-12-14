import {
  analyzeCr2,
  effectiveOrientation,
  inspectJpeg,
  orientedSize,
  slicePreview,
} from "./lib/cr2.js";
import { drawOriented } from "./lib/orient.js";

const QUALITY = {
  original: 0.92,
  high: 0.92,
  medium: 0.82,
  small: 0.68,
};

self.onmessage = (event) => {
  const message = event.data;
  if (!message || message.type !== "convert") return;
  convert(message).catch((error) => {
    self.postMessage({ type: "error", id: message.id, message: publicError(error) });
  });
};

function publicError(error) {
  const message = error instanceof Error ? error.message : "";
  if (
    message.startsWith("This file") ||
    message.startsWith("This CR2") ||
    message.startsWith("Could not") ||
    message.startsWith("No ") ||
    message.startsWith("The embedded")
  ) {
    return message;
  }
  return "Could not convert this CR2.";
}

function report(id, progress, phase) {
  self.postMessage({ type: "progress", id, progress, phase });
}

async function convert(message) {
  const { id, quality } = message;
  const mode = message.mode === "preview" || message.mode === "raw" ? message.mode : "auto";
  const started = performance.now();
  const bytes = new Uint8Array(message.buffer);
  report(id, 22, "Reading the CR2");
  const analysis = analyzeCr2(bytes);
  if (!analysis.ok) throw new Error("This file is not a Canon CR2.");

  const preferPreview = mode === "preview" || (mode === "auto" && analysis.path === "preview");
  let result;
  if (preferPreview) {
    if (!analysis.best) throw new Error("This CR2 has no embedded JPEG preview.");
    try {
      result = await fromPreview(id, bytes, analysis, quality, "preview");
    } catch (error) {
      if (mode === "preview") throw error;
      result = await decodeRaw(id, bytes, quality);
    }
  } else {
    try {
      result = await decodeRaw(id, bytes, quality);
    } catch (error) {
      const preview = analysis.best;
      const longEdge = preview ? Math.max(preview.width, preview.height) : 0;
      if (mode === "raw" || !preview || longEdge < 800) throw error;
      result = await fromPreview(id, bytes, analysis, quality, "preview-fallback");
    }
  }

  const full = own(result.full);
  const thumb = result.thumb ? own(result.thumb) : null;
  const transfer = [full.buffer];
  if (thumb) transfer.push(thumb.buffer);
  self.postMessage(
    {
      type: "result",
      id,
      buffer: full,
      thumb,
      width: result.width,
      height: result.height,
      method: result.method,
      ms: Math.round(performance.now() - started),
    },
    transfer,
  );
}

async function fromPreview(id, bytes, analysis, quality, method) {
  report(id, 40, "Extracting preview");
  const jpeg = slicePreview(bytes, analysis.best);
  const info = inspectJpeg(jpeg, 0, jpeg.length);
  if (!info || info.lossless) throw new Error("The embedded preview could not be read.");
  const orientation = effectiveOrientation(analysis.orientation, info.jpegOrientation);
  if (quality === "original" && orientation === 1) {
    report(id, 80, "Preparing preview");
    const thumb = await thumbFromJpeg(jpeg, 1).catch(() => null);
    return { full: jpeg, thumb, width: info.width, height: info.height, method };
  }
  report(id, 72, "Encoding JPG");
  const bitmap = await bitmapFromJpeg(jpeg);
  const encoded = await encodeBitmap(bitmap, orientation, QUALITY[quality] ?? 0.92);
  return { ...encoded, method };
}

async function decodeRaw(id, bytes, quality) {
  report(id, 46, "Loading the RAW decoder");
  // Loaded only when the embedded preview is missing or too small.
  const { FlashRaw } = await import("flashraw");
  report(id, 58, "Decoding RAW");
  const raw = await FlashRaw.open(bytes);
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      raw.close();
    }
  };
  try {
    const frame = await raw.decode({
      output: "rgba8",
      colorSpace: "srgb",
      demosaic: "auto",
      whiteBalance: "as-shot",
      tone: "standard",
      chromaNoiseReduction: 0.4,
      highlights: "neutral",
    });
    const width = frame.width;
    const height = frame.height;
    const rgba = new Uint8ClampedArray(width * height * 4);
    rgba.set(frame.data.subarray(0, rgba.length));
    const orientation = frame.orientation >= 2 && frame.orientation <= 8 ? frame.orientation : 1;
    close();
    report(id, 84, "Encoding JPG");
    const encoded = await encodeRgba(rgba, width, height, orientation, QUALITY[quality] ?? 0.92);
    return { ...encoded, method: "raw" };
  } finally {
    close();
  }
}

async function bitmapFromJpeg(jpeg) {
  const blob = new Blob([jpeg], { type: "image/jpeg" });
  try {
    return await createImageBitmap(blob, { imageOrientation: "none" });
  } catch {
    return createImageBitmap(blob);
  }
}

async function encodeRgba(rgba, width, height, orientation, quality) {
  const bitmap = await createImageBitmap(new ImageData(rgba, width, height));
  return encodeBitmap(bitmap, orientation, quality);
}

async function encodeBitmap(bitmap, orientation, quality) {
  const size = orientedSize(bitmap.width, bitmap.height, orientation);
  const rendered = await renderJpeg(size.width, size.height, (ctx) => {
    drawOriented(ctx, bitmap, orientation);
  }, quality);
  bitmap.close?.();
  const thumb = await thumbFromCanvas(rendered.canvas).catch(() => null);
  return { full: rendered.bytes, thumb, width: size.width, height: size.height };
}

async function renderJpeg(width, height, draw, quality) {
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap !== "function") {
    throw new Error("Could not encode a JPG in this browser.");
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  draw(ctx);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
  return { canvas, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

async function thumbFromCanvas(canvas) {
  const scale = Math.min(1, 480 / Math.max(canvas.width, canvas.height));
  const width = Math.max(1, Math.round(canvas.width * scale));
  const height = Math.max(1, Math.round(canvas.height * scale));
  const thumb = new OffscreenCanvas(width, height);
  thumb.getContext("2d", { alpha: false }).drawImage(canvas, 0, 0, width, height);
  const blob = await thumb.convertToBlob({ type: "image/jpeg", quality: 0.72 });
  return new Uint8Array(await blob.arrayBuffer());
}

async function thumbFromJpeg(jpeg, orientation) {
  const bitmap = await bitmapFromJpeg(jpeg);
  const size = orientedSize(bitmap.width, bitmap.height, orientation);
  const scale = Math.min(1, 480 / Math.max(size.width, size.height));
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawOriented(ctx, bitmap, orientation);
  bitmap.close?.();
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 });
  return new Uint8Array(await blob.arrayBuffer());
}

function own(bytes) {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) return bytes;
  return bytes.slice();
}
