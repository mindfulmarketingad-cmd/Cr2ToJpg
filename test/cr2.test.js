import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  analyzeCr2,
  choosePath,
  effectiveOrientation,
  inspectJpeg,
  isCr2,
  orientedSize,
  slicePreview,
} from "../src/lib/cr2.js";

function u16(value) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function u32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function entry(tag, type, count, value) {
  return Buffer.concat([u16(tag), u16(type), u32(count), u32(value)]);
}

function jpegHeader(width, height, { orientation = 0, lossless = false } = {}) {
  const sof = lossless ? 0xc3 : 0xc0;
  const frame = Buffer.from([
    0xff,
    sof,
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 255,
    height & 255,
    (width >> 8) & 255,
    width & 255,
    0x01,
    0x01,
    0x11,
    0x00,
  ]);
  const parts = [Buffer.from([0xff, 0xd8])];
  if (orientation) {
    const tiff = Buffer.concat([
      Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]),
      u16(1),
      u16(0x0112),
      u16(3),
      u32(1),
      u16(orientation),
      u16(0),
      u32(0),
    ]);
    const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
    const length = payload.length + 2;
    parts.push(Buffer.from([0xff, 0xe1, (length >> 8) & 255, length & 255]), payload);
  }
  parts.push(frame, Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function buildCr2({ jpeg, orientation = 1, frameWidth, frameHeight, previewWidth, previewHeight }) {
  const ifdCount = 7;
  const ifdSize = 2 + ifdCount * 12 + 4;
  const exifSize = 2 + 2 * 12 + 4;
  const ifdOffset = 16;
  const exifOffset = ifdOffset + ifdSize;
  const jpegOffset = exifOffset + exifSize;
  const tags = [
    entry(0x0100, 3, 1, previewWidth),
    entry(0x0101, 3, 1, previewHeight),
    entry(0x0103, 3, 1, 6),
    entry(0x0111, 4, 1, jpegOffset),
    entry(0x0112, 3, 1, orientation),
    entry(0x0117, 4, 1, jpeg.length),
    entry(0x8769, 4, 1, exifOffset),
  ].sort((a, b) => a.readUInt16LE(0) - b.readUInt16LE(0));
  const ifd = Buffer.concat([u16(tags.length), ...tags, u32(0)]);
  const exif = Buffer.concat([
    u16(2),
    entry(0xa002, 4, 1, frameWidth),
    entry(0xa003, 4, 1, frameHeight),
    u32(0),
  ]);
  const header = Buffer.concat([
    Buffer.from([0x49, 0x49, 0x2a, 0x00]),
    u32(ifdOffset),
    Buffer.from([0x43, 0x52, 0x02, 0x00]),
    u32(0),
  ]);
  return Buffer.concat([header, ifd, exif, jpeg]);
}

test("orientation helpers", () => {
  assert.deepEqual(orientedSize(100, 40, 1), { width: 100, height: 40 });
  assert.deepEqual(orientedSize(100, 40, 6), { width: 40, height: 100 });
  assert.deepEqual(orientedSize(100, 40, 8), { width: 40, height: 100 });
  assert.equal(effectiveOrientation(8, 0), 8);
  assert.equal(effectiveOrientation(1, 6), 6);
  assert.equal(effectiveOrientation(8, 1), 8);
  assert.equal(effectiveOrientation(6, 6), 6);
});

test("full-size previews skip the raw path", () => {
  assert.equal(choosePath({ width: 5616, height: 3744, lossless: false }, 5616, 3744), "preview");
  assert.equal(choosePath({ width: 1936, height: 1288, lossless: false }, 3888, 2592), "raw");
  assert.equal(choosePath(null, 3888, 2592), "raw");
});

test("synthetic CR2 round trip", () => {
  const jpeg = jpegHeader(2000, 1000, { orientation: 6 });
  const info = inspectJpeg(jpeg, 0, jpeg.length);
  assert.equal(info.lossless, false);
  assert.equal(info.width, 2000);
  assert.equal(info.jpegOrientation, 6);

  const full = buildCr2({
    jpeg,
    orientation: 1,
    frameWidth: 2000,
    frameHeight: 1000,
    previewWidth: 2000,
    previewHeight: 1000,
  });
  assert.equal(isCr2(full), true);
  const analysis = analyzeCr2(full);
  assert.equal(analysis.ok, true);
  assert.equal(analysis.path, "preview");
  assert.equal(analysis.orientation, 1);
  assert.equal(analysis.best.jpegOrientation, 6);
  assert.equal(effectiveOrientation(analysis.orientation, analysis.best.jpegOrientation), 6);
  const sliced = slicePreview(full, analysis.best);
  assert.equal(sliced[0], 0xff);
  assert.equal(sliced[1], 0xd8);
  assert.equal(sliced.at(-2), 0xff);
  assert.equal(sliced.at(-1), 0xd9);

  const half = buildCr2({
    jpeg: jpegHeader(1000, 500),
    orientation: 8,
    frameWidth: 4000,
    frameHeight: 2000,
    previewWidth: 1000,
    previewHeight: 500,
  });
  const halfAnalysis = analyzeCr2(half);
  assert.equal(halfAnalysis.path, "raw");
  assert.equal(halfAnalysis.orientation, 8);

  const junk = Buffer.from("not a cr2 file!!!!");
  assert.equal(isCr2(junk), false);
  assert.equal(analyzeCr2(junk).ok, false);
});

test("lossless sensor data is not treated as a preview", () => {
  const info = inspectJpeg(jpegHeader(3888, 2592, { lossless: true }), 0, 32);
  assert.equal(info.lossless, true);
  assert.equal(choosePath({ ...info, lossless: true }, 3888, 2592), "raw");
});

test("real Canon samples", () => {
  const samples = {
    "40d": "/tmp/cr2-samples/40d.cr2",
    "350d": "/tmp/cr2-samples/350d.cr2",
    "5d2": "/tmp/cr2-samples/5d2.cr2",
    sraw: "/tmp/cr2-samples/5d2-sraw.cr2",
  };
  if (!existsSync(samples["40d"])) return;

  const canon40 = analyzeCr2(readFileSync(samples["40d"]));
  assert.equal(canon40.path, "raw");
  assert.equal(canon40.orientation, 1);
  assert.equal(canon40.frameWidth, 3888);
  assert.equal(canon40.frameHeight, 2592);
  assert.equal(canon40.best.width, 1936);
  assert.equal(canon40.best.height, 1288);

  const rebel = analyzeCr2(readFileSync(samples["350d"]));
  assert.equal(rebel.path, "raw");
  assert.equal(rebel.orientation, 8);
  assert.equal(rebel.frameWidth, 3456);
  assert.equal(rebel.frameHeight, 2304);
  assert.equal(rebel.best.width, 1536);

  const markII = analyzeCr2(readFileSync(samples["5d2"]));
  assert.equal(markII.path, "preview");
  assert.equal(markII.orientation, 1);
  assert.equal(markII.best.width, 5616);
  assert.equal(markII.best.height, 3744);
  const jpeg = slicePreview(readFileSync(samples["5d2"]), markII.best);
  assert.equal(jpeg[0], 0xff);
  assert.equal(jpeg[1], 0xd8);

  const smallRaw = analyzeCr2(readFileSync(samples.sraw));
  assert.equal(smallRaw.path, "preview");
  assert.ok(smallRaw.best.width > smallRaw.frameWidth);
});
