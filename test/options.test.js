import assert from "node:assert/strict";
import test from "node:test";
import { estimateBytes } from "../src/lib/estimate.js";
import { fileExtension, rejectMessage } from "../src/lib/formats.js";
import { applyJpegMetadata, exifWithoutGps } from "../src/lib/jpeg-meta.js";
import { outputSize } from "../src/lib/resize.js";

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

function gpsTiff() {
  const header = Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00]), u32(8)]);
  const ifd = Buffer.concat([
    u16(1),
    u16(0x8825),
    u16(4),
    u32(1),
    u32(26),
    u32(0),
  ]);
  const gps = Buffer.concat([
    u16(1),
    u16(0x0002),
    u16(5),
    u32(3),
    u32(44),
    u32(0),
  ]);
  const latitude = Buffer.alloc(24, 0xab);
  return Buffer.concat([header, ifd, gps, latitude]);
}

function jpegWith(extra, scan) {
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), extra]);
  const len = payload.length + 2;
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (len >> 8) & 255, len & 255]), payload]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, scan]);
}

test("resize never enlarges and keeps aspect", () => {
  assert.deepEqual(outputSize(5616, 3744, { mode: "none" }), { width: 5616, height: 3744 });
  assert.deepEqual(outputSize(5616, 3744, { mode: "long", value: 1920 }), { width: 1920, height: 1280 });
  assert.deepEqual(outputSize(5616, 3744, { mode: "long", value: 8000 }), { width: 5616, height: 3744 });
  assert.deepEqual(outputSize(400, 200, { mode: "percent", value: 50 }), { width: 200, height: 100 });
});

test("size estimate moves with quality", () => {
  const high = estimateBytes(24_000_000, 0.92, "jpeg");
  const low = estimateBytes(24_000_000, 0.5, "jpeg");
  assert.ok(high > low);
  assert.ok(estimateBytes(24_000_000, 0.9, "png") > high);
});

test("messages name the file type", () => {
  assert.equal(fileExtension("A/IMG_1.CR2"), "cr2");
  assert.match(rejectMessage("note.txt"), /not a supported raw photo/);
  assert.match(rejectMessage("photo.jpg"), /already a JPG/);
});

test("location bytes are removed and the image scan stays", () => {
  const scan = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x11, 0x22, 0xff, 0xd9]);
  const jpeg = jpegWith(gpsTiff(), scan);
  assert.ok(jpeg.includes(Buffer.alloc(8, 0xab)));
  const cleaned = Buffer.from(applyJpegMetadata(jpeg, "no-gps"));
  assert.equal(cleaned.includes(Buffer.alloc(8, 0xab)), false);
  assert.ok(Buffer.from(cleaned).includes(Buffer.from("Exif")));
  assert.ok(Buffer.from(cleaned).subarray(cleaned.length - scan.length).equals(scan));
  const stripped = applyJpegMetadata(jpeg, "strip");
  assert.ok(!Buffer.from(stripped).includes(Buffer.from("Exif")));
  assert.ok(Buffer.from(stripped).subarray(stripped.length - scan.length).equals(scan));
  const plain = exifWithoutGps(new Uint8Array(gpsTiff()));
  assert.equal(plain.includes(0xab), false);
});
