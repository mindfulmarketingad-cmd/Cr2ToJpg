/**
 * Read the JPEG preview embedded in a Canon CR2 (a little-endian TIFF
 * with a CR header). Lossy previews are usable JPEGs. The sensor image
 * is lossless JPEG and is left for the raw decoder.
 */

const TYPE_SIZE = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
};

const TAG_WIDTH = 0x0100;
const TAG_HEIGHT = 0x0101;
const TAG_COMPRESSION = 0x0103;
const TAG_STRIP_OFFSETS = 0x0111;
const TAG_ORIENTATION = 0x0112;
const TAG_STRIP_COUNTS = 0x0117;
const TAG_SUB_IFDS = 0x014a;
const TAG_JPEG_OFFSET = 0x0201;
const TAG_JPEG_LENGTH = 0x0202;
const TAG_EXIF = 0x8769;
const TAG_EXIF_WIDTH = 0xa002;
const TAG_EXIF_HEIGHT = 0xa003;

/** Long edge of the preview must cover this share of the raw frame. */
export const FULL_SIZE_RATIO = 0.8;

function asBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError("Expected bytes");
}

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function isCr2(input) {
  const bytes = input instanceof Uint8Array || input instanceof ArrayBuffer ? asBytes(input) : null;
  if (!bytes || bytes.length < 16) return false;
  const little = bytes[0] === 0x49 && bytes[1] === 0x49;
  const big = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!little && !big) return false;
  const magic = little ? bytes[2] | (bytes[3] << 8) : (bytes[2] << 8) | bytes[3];
  if (magic !== 42) return false;
  return bytes[8] === 0x43 && bytes[9] === 0x52;
}

function readIntegers(view, little, type, count, valueOffset) {
  const size = TYPE_SIZE[type];
  if (!size || count < 1) return [];
  const n = Math.min(count, 64);
  const total = size * n;
  let pos = valueOffset;
  if (total > 4) {
    if (valueOffset + 4 > view.byteLength) return [];
    pos = view.getUint32(valueOffset, little);
  }
  if (pos < 0 || pos + total > view.byteLength) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = pos + i * size;
    if (type === 3 || type === 8) out.push(view.getUint16(p, little));
    else if (type === 4 || type === 9 || type === 13) out.push(view.getUint32(p, little));
    else if (type === 1 || type === 6 || type === 7) out.push(view.getUint8(p));
    else return [];
  }
  return out;
}

function firstNumber(view, little, entry) {
  if (!entry) return 0;
  const values = readIntegers(view, little, entry.type, entry.count, entry.valueOffset);
  return values[0] || 0;
}

function readIfd(view, little, offset, depth, seen, into) {
  if (depth > 6 || !offset || seen.has(offset) || offset + 2 > view.byteLength) return;
  seen.add(offset);
  const count = view.getUint16(offset, little);
  if (count < 1 || count > 256) return;
  const end = offset + 2 + count * 12;
  if (end + 4 > view.byteLength) return;
  const tags = new Map();
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    const tag = view.getUint16(entry, little);
    tags.set(tag, {
      type: view.getUint16(entry + 2, little),
      count: view.getUint32(entry + 4, little),
      valueOffset: entry + 8,
    });
  }
  into.push({ offset, tags });
  const sub = tags.get(TAG_SUB_IFDS);
  if (sub) {
    for (const child of readIntegers(view, little, sub.type, sub.count, sub.valueOffset)) {
      readIfd(view, little, child, depth + 1, seen, into);
    }
  }
  const next = view.getUint32(end, little);
  if (next) readIfd(view, little, next, depth + 1, seen, into);
}

function readOrientation(view, little, tags) {
  const value = firstNumber(view, little, tags.get(TAG_ORIENTATION));
  return value >= 1 && value <= 8 ? value : 0;
}

/**
 * @returns {{width:number,height:number,lossless:boolean,jpegOrientation:number}|null}
 */
export function inspectJpeg(bytes, offset, length) {
  const end = Math.min(bytes.length, offset + length);
  if (end - offset < 4 || bytes[offset] !== 0xff || bytes[offset + 1] !== 0xd8) return null;
  let i = offset + 2;
  let jpegOrientation = 0;
  while (i + 3 < end) {
    if (bytes[i] !== 0xff) return null;
    while (i < end && bytes[i] === 0xff) i++;
    if (i >= end) return null;
    const marker = bytes[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > end) return null;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > end) return null;
    if (marker === 0xe1) {
      const ori = exifOrientation(bytes, i + 2, segLen - 2);
      if (ori) jpegOrientation = ori;
    }
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (segLen < 7) return null;
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      const lossless = marker === 0xc3 || marker === 0xc7 || marker === 0xcb || marker === 0xcf;
      if (!width || !height) return null;
      return { width, height, lossless, jpegOrientation };
    }
    i += segLen;
  }
  return null;
}

function exifOrientation(bytes, start, length) {
  if (length < 18) return 0;
  if (
    bytes[start] !== 0x45 ||
    bytes[start + 1] !== 0x78 ||
    bytes[start + 2] !== 0x69 ||
    bytes[start + 3] !== 0x66 ||
    bytes[start + 4] !== 0 ||
    bytes[start + 5] !== 0
  ) {
    return 0;
  }
  const tiff = start + 6;
  const tiffLen = length - 6;
  if (tiffLen < 8) return 0;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
  if (!little && !big) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset + tiff, tiffLen);
  if (view.getUint16(2, little) !== 42) return 0;
  const ifd = view.getUint32(4, little);
  if (ifd < 8 || ifd + 2 > view.byteLength) return 0;
  const count = view.getUint16(ifd, little);
  if (count > 128 || ifd + 2 + count * 12 > view.byteLength) return 0;
  for (let n = 0; n < count; n++) {
    const entry = ifd + 2 + n * 12;
    if (view.getUint16(entry, little) !== TAG_ORIENTATION) continue;
    const type = view.getUint16(entry + 2, little);
    if (type === 3) return view.getUint16(entry + 8, little);
    if (type === 4) return view.getUint32(entry + 8, little);
  }
  return 0;
}

function candidatesFromIfd(view, bytes, little, tags) {
  const found = [];
  const compression = firstNumber(view, little, tags.get(TAG_COMPRESSION));
  const width = firstNumber(view, little, tags.get(TAG_WIDTH));
  const height = firstNumber(view, little, tags.get(TAG_HEIGHT));

  const consider = (offset, length) => {
    if (!length || length < 16 || offset < 0 || offset + length > bytes.length) return;
    if (bytes[offset] !== 0xff || bytes[offset + 1] !== 0xd8) return;
    const info = inspectJpeg(bytes, offset, length);
    if (!info) return;
    found.push({ offset, length, compression, ifdWidth: width, ifdHeight: height, ...info });
  };

  const strips = tags.get(TAG_STRIP_OFFSETS);
  const counts = tags.get(TAG_STRIP_COUNTS);
  if (strips && counts) {
    const n = Math.min(strips.count, counts.count, 32);
    const offsets = readIntegers(view, little, strips.type, n, strips.valueOffset);
    const lengths = readIntegers(view, little, counts.type, n, counts.valueOffset);
    for (let i = 0; i < offsets.length; i++) consider(offsets[i], lengths[i]);
  }

  const jpegOffset = tags.get(TAG_JPEG_OFFSET);
  const jpegLength = tags.get(TAG_JPEG_LENGTH);
  if (jpegOffset && jpegLength) {
    consider(firstNumber(view, little, jpegOffset), firstNumber(view, little, jpegLength));
  }

  return { width, height, compression, found };
}

export function effectiveOrientation(containerOrientation, jpegOrientation) {
  const jpeg = jpegOrientation >= 1 && jpegOrientation <= 8 ? jpegOrientation : 1;
  const container = containerOrientation >= 1 && containerOrientation <= 8 ? containerOrientation : 1;
  return jpeg !== 1 ? jpeg : container;
}

export function orientedSize(width, height, orientation) {
  if (orientation >= 5 && orientation <= 8) return { width: height, height: width };
  return { width, height };
}

export function choosePath(preview, frameWidth, frameHeight) {
  if (!preview || preview.lossless) return "raw";
  const longEdge = Math.max(preview.width, preview.height);
  if (!frameWidth || !frameHeight) return longEdge >= 1600 ? "preview" : "raw";
  const frameLong = Math.max(frameWidth, frameHeight);
  return longEdge >= frameLong * FULL_SIZE_RATIO ? "preview" : "raw";
}

export function analyzeCr2(input) {
  const bytes = asBytes(input);
  if (!isCr2(bytes)) return { ok: false, reason: "not-cr2" };
  const view = viewOf(bytes);
  const little = bytes[0] === 0x49;
  const firstIfd = view.getUint32(4, little);
  const rawIfdOffset = bytes.length >= 16 ? view.getUint32(12, little) : 0;
  const ifds = [];
  const seen = new Set();
  readIfd(view, little, firstIfd, 0, seen, ifds);
  if (rawIfdOffset) readIfd(view, little, rawIfdOffset, 0, seen, ifds);
  if (!ifds.length) return { ok: false, reason: "no-ifd" };

  let orientation = readOrientation(view, little, ifds[0].tags);
  let frameWidth = 0;
  let frameHeight = 0;
  const exif = ifds[0].tags.get(TAG_EXIF);
  if (exif) {
    const exifOffset = firstNumber(view, little, exif);
    const exifIfds = [];
    readIfd(view, little, exifOffset, 0, new Set(), exifIfds);
    if (exifIfds[0]) {
      if (!orientation) orientation = readOrientation(view, little, exifIfds[0].tags);
      frameWidth = firstNumber(view, little, exifIfds[0].tags.get(TAG_EXIF_WIDTH));
      frameHeight = firstNumber(view, little, exifIfds[0].tags.get(TAG_EXIF_HEIGHT));
    }
  }
  if (!orientation) orientation = 1;

  const candidates = [];
  for (const ifd of ifds) {
    const parsed = candidatesFromIfd(view, bytes, little, ifd.tags);
    candidates.push(...parsed.found);
  }

  let best = null;
  for (const item of candidates) {
    if (item.lossless) continue;
    if (!best || item.width * item.height > best.width * best.height) best = item;
  }

  return {
    ok: true,
    orientation,
    frameWidth,
    frameHeight,
    path: choosePath(best, frameWidth, frameHeight),
    best,
    candidates: candidates.map((item) => ({
      offset: item.offset,
      length: item.length,
      width: item.width,
      height: item.height,
      lossless: item.lossless,
      jpegOrientation: item.jpegOrientation,
      compression: item.compression,
    })),
  };
}

/** Copy the chosen preview JPEG, trimmed to its end marker when present. */
export function slicePreview(input, best) {
  const bytes = asBytes(input);
  const jpeg = bytes.slice(best.offset, best.offset + best.length);
  for (let i = 2; i < jpeg.length - 1; i++) {
    if (jpeg[i] !== 0xff) continue;
    const next = jpeg[i + 1];
    if (next === 0x00) {
      i++;
      continue;
    }
    if (next === 0xd9) return jpeg.slice(0, i + 2);
  }
  return jpeg;
}
