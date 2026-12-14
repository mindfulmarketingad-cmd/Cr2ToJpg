import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeCr2, slicePreview } from "../src/lib/cr2.js";
import { FlashRaw } from "flashraw";

const samples = [
  ["40d", "/tmp/cr2-samples/40d.cr2", "raw", 3888, 2592, 1],
  ["350d", "/tmp/cr2-samples/350d.cr2", "raw", 2304, 3456, 8],
  ["5d2", "/tmp/cr2-samples/5d2.cr2", "preview", 5616, 3744, 1],
];

function fail(message) {
  console.error("FAIL", message);
  process.exitCode = 1;
}

function center(data, width, height) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const x0 = Math.floor(width * 0.35);
  const x1 = Math.floor(width * 0.65);
  const y0 = Math.floor(height * 0.35);
  const y1 = Math.floor(height * 0.65);
  for (let y = y0; y < y1; y += 6) {
    for (let x = x0; x < x1; x += 6) {
      const i = (y * width + x) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
  }
  return { r: r / n, g: g / n, b: b / n };
}

function jpegSize(bytes) {
  const dir = mkdtempSync(join(tmpdir(), "cr2jpg-"));
  const file = join(dir, "p.jpg");
  writeFileSync(file, bytes);
  const out = execFileSync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    "-of",
    "csv=p=0",
    file,
  ], { encoding: "utf8" }).trim();
  rmSync(dir, { recursive: true, force: true });
  const [width, height] = out.split(",").map(Number);
  return { width, height };
}

if (!existsSync("/tmp/cr2-samples/40d.cr2")) {
  console.error("Missing samples in /tmp/cr2-samples");
  process.exit(1);
}

for (const [name, file, path, expectW, expectH, orientation] of samples) {
  const bytes = readFileSync(file);
  const started = performance.now();
  const analysis = analyzeCr2(bytes);
  const parseMs = performance.now() - started;
  console.log(`${name} parse ${parseMs.toFixed(1)}ms path=${analysis.path} ori=${analysis.orientation} frame=${analysis.frameWidth}x${analysis.frameHeight}`);
  if (analysis.path !== path) fail(`${name} path ${analysis.path} != ${path}`);
  if (analysis.orientation !== orientation) fail(`${name} orientation ${analysis.orientation}`);
  if (path === "preview") {
    const jpeg = slicePreview(bytes, analysis.best);
    const size = jpegSize(jpeg);
    console.log(`${name} preview jpeg ${size.width}x${size.height} ${(jpeg.length / 1024).toFixed(0)}KB`);
    if (size.width !== expectW || size.height !== expectH) fail(`${name} jpeg size ${size.width}x${size.height}`);
  } else {
    const t0 = performance.now();
    const raw = await FlashRaw.open(bytes);
    const frame = await raw.decode({
      output: "rgba8",
      colorSpace: "srgb",
      demosaic: "auto",
      whiteBalance: "as-shot",
      tone: "standard",
      chromaNoiseReduction: 0.4,
      highlights: "neutral",
    });
    const ms = performance.now() - t0;
    const stats = center(frame.data, frame.width, frame.height);
    console.log(`${name} raw ${frame.width}x${frame.height} oriLeft=${frame.orientation} ${ms.toFixed(0)}ms rgb=${stats.r.toFixed(0)},${stats.g.toFixed(0)},${stats.b.toFixed(0)}`);
    if (frame.width !== expectW || frame.height !== expectH) fail(`${name} raw size`);
    if (frame.orientation !== 1) fail(`${name} orientation was not baked`);
    const neutral = (stats.r + stats.b) / 2;
    if (stats.g > neutral * 1.8) fail(`${name} looks green-cast`);
    raw.close();
  }
}

if (process.exitCode) console.error("Verification failed");
else console.log("Verification passed");
