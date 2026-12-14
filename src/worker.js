import {
  analyzeCr2,
  effectiveOrientation,
  inspectJpeg,
  orientedSize,
  slicePreview,
} from "./lib/cr2.js";
import { applyJpegMetadata, exifWithoutGps, extractExifTiff, insertExif } from "./lib/jpeg-meta.js";
import { drawOriented } from "./lib/orient.js";
import { outputSize } from "./lib/resize.js";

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
    message.startsWith("This ") ||
    message.startsWith("Could not") ||
    message.startsWith("No ") ||
    message.startsWith("The ")
  ) {
    return message;
  }
  return "Could not convert this file.";
}

function report(id, progress, phase) {
  self.postMessage({ type: "progress", id, progress, phase });
}

async function convert(message) {
  const started = performance.now();
  const bytes = new Uint8Array(message.buffer);
  const options = normalizeOptions(message.options);
  const id = message.id;
  report(id, 18, "Reading the file");

  if (message.kind === "raw") {
    const result = await decodeRaw(id, bytes, options, null);
    return deliver(id, result, started);
  }

  const analysis = analyzeCr2(bytes);
  if (!analysis.ok) throw new Error("This file is named like a CR2, but it is not a Canon CR2.");
  const source = exifSource(bytes, analysis);
  const mode = message.mode === "preview" || message.mode === "raw" ? message.mode : "auto";
  const preferPreview = mode === "preview" || (mode === "auto" && analysis.path === "preview");
  let result;
  if (preferPreview) {
    if (!analysis.best) throw new Error("This CR2 has no embedded JPEG preview.");
    try {
      result = await fromPreview(id, bytes, analysis, options, "preview", source);
    } catch (error) {
      if (mode === "preview") throw error;
      result = await decodeRaw(id, bytes, options, source);
    }
  } else {
    try {
      result = await decodeRaw(id, bytes, options, source);
    } catch (error) {
      const preview = analysis.best;
      const longEdge = preview ? Math.max(preview.width, preview.height) : 0;
      if (mode === "raw" || !preview || longEdge < 800) throw error;
      result = await fromPreview(id, bytes, analysis, options, "preview-fallback", source);
    }
  }
  const before = beforeThumb(bytes, analysis, result);
  return deliver(id, { ...result, before }, started);
}

function normalizeOptions(options = {}) {
  const format = options.format === "png" || options.format === "webp" ? options.format : "jpeg";
  const resizeMode = options.resize?.mode === "long" || options.resize?.mode === "percent" ? options.resize.mode : "none";
  const quality = Math.min(1, Math.max(0.5, Number(options.quality) || 0.92));
  const metadata = options.metadata === "keep" || options.metadata === "strip" ? options.metadata : "no-gps";
  return {
    format,
    original: Boolean(options.original) && format === "jpeg" && resizeMode === "none",
    quality,
    resize: { mode: resizeMode, value: Number(options.resize?.value) || 0 },
    metadata,
  };
}

function exifSource(bytes, analysis) {
  if (!analysis.best) return null;
  const jpeg = slicePreview(bytes, analysis.best);
  const tiff = extractExifTiff(jpeg);
  return tiff;
}

async function fromPreview(id, bytes, analysis, options, method, exifTiff) {
  report(id, 36, "Extracting preview");
  const jpeg = slicePreview(bytes, analysis.best);
  const info = inspectJpeg(jpeg, 0, jpeg.length);
  if (!info || info.lossless) throw new Error("The embedded preview could not be read.");
  const orientation = effectiveOrientation(analysis.orientation, info.jpegOrientation);
  const oriented = orientedSize(info.width, info.height, orientation);
  const target = outputSize(oriented.width, oriented.height, options.resize);
  const resized = target.width !== oriented.width || target.height !== oriented.height;
  const canPass = options.original && orientation === 1 && !resized && options.format === "jpeg";
  if (canPass) {
    report(id, 78, "Preparing preview");
    const full = applyJpegMetadata(jpeg, options.metadata);
    const thumb = await thumbFromJpeg(full, 1).catch(() => null);
    return { full, thumb, width: info.width, height: info.height, method, mime: "image/jpeg" };
  }
  report(id, 70, "Encoding");
  const bitmap = await bitmapFromJpeg(jpeg);
  const encoded = await encodeBitmap(bitmap, orientation, options, exifTiff || extractExifTiff(jpeg));
  return { ...encoded, method };
}

async function decodeRaw(id, bytes, options, exifTiff) {
  report(id, 44, "Loading the RAW decoder");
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
    const rgba = new Uint8ClampedArray(frame.width * frame.height * 4);
    rgba.set(frame.data.subarray(0, rgba.length));
    const orientation = frame.orientation >= 2 && frame.orientation <= 8 ? frame.orientation : 1;
    close();
    report(id, 84, "Encoding");
    const bitmap = await createImageBitmap(new ImageData(rgba, frame.width, frame.height));
    const encoded = await encodeBitmap(bitmap, orientation, options, exifTiff);
    return { ...encoded, method: "raw" };
  } finally {
    close();
  }
}

async function encodeBitmap(bitmap, orientation, options, exifTiff) {
  const oriented = orientedSize(bitmap.width, bitmap.height, orientation);
  const target = outputSize(oriented.width, oriented.height, options.resize);
  const mime = options.format === "png" ? "image/png" : options.format === "webp" ? "image/webp" : "image/jpeg";
  let rendered;
  try {
    rendered = await render(target.width, target.height, mime, options.format === "png" ? undefined : options.quality, (ctx) => {
      const scaleX = target.width / oriented.width;
      const scaleY = target.height / oriented.height;
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      drawOriented(ctx, bitmap, orientation);
    });
  } catch (error) {
    if (mime === "image/jpeg") throw error;
    rendered = await render(target.width, target.height, "image/jpeg", options.quality, (ctx) => {
      const scaleX = target.width / oriented.width;
      const scaleY = target.height / oriented.height;
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      drawOriented(ctx, bitmap, orientation);
    });
  }
  bitmap.close?.();
  let full = rendered.bytes;
  let usedMime = rendered.mime;
  if (usedMime === "image/jpeg" && options.metadata !== "strip" && exifTiff) {
    const tiff = options.metadata === "no-gps" ? exifWithoutGps(exifTiff) : exifTiff;
    full = insertExif(full, tiff);
  }
  const thumb = await thumbFromCanvas(rendered.canvas).catch(() => null);
  return { full, thumb, width: target.width, height: target.height, mime: usedMime };
}

async function render(width, height, mime, quality, draw) {
  if (typeof OffscreenCanvas === "undefined") throw new Error("Could not encode an image in this browser.");
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  draw(ctx);
  const blob = await canvas.convertToBlob(quality == null ? { type: mime } : { type: mime, quality });
  if (!blob || (blob.type && blob.type !== mime)) throw new Error("Could not encode this format.");
  return { canvas, bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type || mime };
}

async function bitmapFromJpeg(jpeg) {
  const blob = new Blob([jpeg], { type: "image/jpeg" });
  try {
    return await createImageBitmap(blob, { imageOrientation: "none" });
  } catch {
    return createImageBitmap(blob);
  }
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

function beforeThumb(bytes, analysis, result) {
  if (!analysis?.candidates || result.method === "preview") return null;
  const small = analysis.candidates
    .filter((item) => !item.lossless && Math.max(item.width, item.height) <= 800 && Math.max(item.width, item.height) >= 80)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!small) return null;
  return bytes.slice(small.offset, small.offset + Math.min(small.length, 400000));
}

function deliver(id, result, started) {
  const full = own(result.full);
  const thumb = result.thumb ? own(result.thumb) : null;
  const before = result.before ? own(result.before) : null;
  const transfer = [full.buffer];
  if (thumb) transfer.push(thumb.buffer);
  if (before) transfer.push(before.buffer);
  self.postMessage(
    {
      type: "result",
      id,
      buffer: full,
      thumb,
      before,
      width: result.width,
      height: result.height,
      method: result.method,
      mime: result.mime || "image/jpeg",
      ms: Math.round(performance.now() - started),
    },
    transfer,
  );
}

function own(bytes) {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) return bytes;
  return bytes.slice();
}
