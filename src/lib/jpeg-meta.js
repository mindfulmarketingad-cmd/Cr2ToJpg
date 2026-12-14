/**
 * Edit JPEG metadata without touching the compressed image scan.
 * Location removal zeroes the GPS directory, including values stored
 * outside the directory entries, and drops XMP/IPTC that can repeat it.
 */

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const GPS_TAG = 0x8825;

export function applyJpegMetadata(jpeg, mode) {
  if (!(jpeg instanceof Uint8Array) || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  if (mode === "keep" || !mode) return jpeg;

  const kept = [jpeg.subarray(0, 2)];
  let i = 2;
  let changed = false;
  let rest = null;

  while (i + 3 < jpeg.length) {
    if (jpeg[i] !== 0xff) return jpeg;
    const markerStart = i;
    while (i < jpeg.length && jpeg[i] === 0xff) i += 1;
    if (i >= jpeg.length) return jpeg;
    const marker = jpeg[i];
    i += 1;
    if (marker === 0xda) {
      rest = jpeg.subarray(markerStart);
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > jpeg.length) return jpeg;
    const segLen = (jpeg[i] << 8) | jpeg[i + 1];
    if (segLen < 2 || i + segLen > jpeg.length) return jpeg;
    const segment = jpeg.subarray(markerStart, i + segLen);
    const payload = jpeg.subarray(i + 2, i + segLen);
    i += segLen;

    const exif = marker === 0xe1 && starts(payload, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
    const xmp = marker === 0xe1 && startsAscii(payload, "http://ns.adobe.com/xap/");
    const iptc = marker === 0xed;
    const comment = marker === 0xfe;

    if (mode === "strip" && (exif || xmp || iptc || comment)) {
      changed = true;
      continue;
    }
    if (mode === "no-gps" && (xmp || iptc)) {
      changed = true;
      continue;
    }
    if (mode === "no-gps" && exif) {
      const cleaned = exifWithoutGps(payload.subarray(6));
      if (cleaned !== payload.subarray(6)) {
        const app1 = makeApp1Exif(cleaned);
        if (app1) {
          changed = true;
          kept.push(app1);
          continue;
        }
        changed = true;
        continue;
      }
    }
    kept.push(segment);
  }

  if (!rest || !changed) return jpeg;
  return concat(kept, rest);
}

export function extractExifTiff(jpeg) {
  if (!(jpeg instanceof Uint8Array) || jpeg.length < 4) return null;
  let i = 2;
  while (i + 3 < jpeg.length) {
    if (jpeg[i] !== 0xff) return null;
    while (i < jpeg.length && jpeg[i] === 0xff) i += 1;
    const marker = jpeg[i];
    i += 1;
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > jpeg.length) return null;
    const segLen = (jpeg[i] << 8) | jpeg[i + 1];
    if (segLen < 2 || i + segLen > jpeg.length) return null;
    const payload = jpeg.subarray(i + 2, i + segLen);
    i += segLen;
    if (marker === 0xe1 && starts(payload, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00])) {
      return payload.slice(6);
    }
  }
  return null;
}

export function insertExif(jpeg, tiff) {
  if (!tiff || tiff.length < 8) return jpeg;
  const app1 = makeApp1Exif(tiff);
  if (!app1) return jpeg;
  let at = 2;
  if (jpeg.length > 6 && jpeg[2] === 0xff && jpeg[3] === 0xe0) {
    const len = (jpeg[4] << 8) | jpeg[5];
    if (len >= 2 && 4 + len <= jpeg.length) at = 4 + len;
  }
  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, at), 0);
  out.set(app1, at);
  out.set(jpeg.subarray(at), at + app1.length);
  return out;
}

export function exifWithoutGps(tiff) {
  if (!(tiff instanceof Uint8Array) || tiff.length < 8) return tiff;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  const big = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!little && !big) return tiff;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, little) !== 42) return tiff;
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > tiff.length) return tiff;
  const count = view.getUint16(ifd, little);
  if (count < 1 || count > 256 || ifd + 2 + count * 12 + 4 > tiff.length) return tiff;

  let gpsIndex = -1;
  let gpsOffset = 0;
  for (let n = 0; n < count; n += 1) {
    const entry = ifd + 2 + n * 12;
    if (view.getUint16(entry, little) !== GPS_TAG) continue;
    gpsIndex = n;
    gpsOffset = view.getUint32(entry + 8, little);
    break;
  }
  if (gpsIndex < 0) return tiff;

  const copy = new Uint8Array(tiff);
  const out = new DataView(copy.buffer);
  zeroGps(copy, out, little, gpsOffset);

  const entry = ifd + 2 + gpsIndex * 12;
  const after = entry + 12;
  const ifdEnd = ifd + 2 + count * 12 + 4;
  copy.set(copy.subarray(after, ifdEnd), entry);
  out.setUint16(ifd, count - 1, little);
  copy.fill(0, ifd + 2 + (count - 1) * 12 + 4, ifdEnd);
  return copy;
}

function zeroGps(bytes, view, little, offset) {
  if (offset < 8 || offset + 2 > bytes.length) return;
  const count = view.getUint16(offset, little);
  const n = Math.min(count, 64);
  if (offset + 2 + n * 12 > bytes.length) return;
  for (let i = 0; i < n; i += 1) {
    const entry = offset + 2 + i * 12;
    const type = view.getUint16(entry + 2, little);
    const countValue = view.getUint32(entry + 4, little);
    const size = (TYPE_SIZE[type] || 0) * countValue;
    if (size > 4 && countValue < 64) {
      const valueAt = view.getUint32(entry + 8, little);
      if (valueAt > 0 && valueAt + size <= bytes.length) bytes.fill(0, valueAt, valueAt + size);
    }
    bytes.fill(0, entry, entry + 12);
  }
  bytes.fill(0, offset, offset + 2);
}

function makeApp1Exif(tiff) {
  const len = 2 + 6 + tiff.length;
  if (len > 65535) return null;
  const out = new Uint8Array(4 + 6 + tiff.length);
  out[0] = 0xff;
  out[1] = 0xe1;
  out[2] = (len >> 8) & 255;
  out[3] = len & 255;
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  out.set(tiff, 10);
  return out;
}

function starts(bytes, signature) {
  if (bytes.length < signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) if (bytes[i] !== signature[i]) return false;
  return true;
}

function startsAscii(bytes, text) {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[i] !== text.charCodeAt(i)) return false;
  return true;
}

function concat(parts, rest) {
  let size = rest.length;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  out.set(rest, offset);
  return out;
}
