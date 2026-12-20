import { estimateBytes } from "./lib/estimate.js";
import { RAW_EXTENSIONS, fileExtension, rejectMessage } from "./lib/formats.js";

// Translated pages carry their run-time strings in #i18n-ui, keyed by the English text.
const UI = (() => {
  try {
    return JSON.parse(document.getElementById("i18n-ui")?.textContent || "{}");
  } catch {
    return {};
  }
})();
function t(text, vars = {}) {
  return (UI[text] ?? text).replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));
}

const pick = document.querySelector("#pick");
const input = document.querySelector("#files");
const folderInput = document.querySelector("#folder-input");
const folderButton = document.querySelector("#folder");
const results = document.querySelector("#results");
const list = document.querySelector("#list");
const summary = document.querySelector("#summary");
const zipButton = document.querySelector("#zip");
const clearButton = document.querySelector("#clear");
const optionsToggle = document.querySelector("#options-toggle");
const optionsPanel = document.querySelector("#options");
const settingSummary = document.querySelector("#setting-summary");
const estimate = document.querySelector("#estimate");

const params = new URLSearchParams(location.search);
const mode = params.get("mode") === "preview" || params.get("mode") === "raw" ? params.get("mode") : "auto";
if (params.get("format") === "png" || params.get("format") === "webp") {
  const radio = document.querySelector(`input[name="format"][value="${params.get("format")}"]`);
  if (radio) radio.checked = true;
  syncFormat();
}

const jobs = new Map();
const queue = [];
const slots = [];
const POOL = 2;
let generation = 0;
let nextId = 1;
let skippedNote = "";

const METHOD = {
  preview: "Full-size preview",
  raw: "RAW decode",
  "preview-fallback": "Camera preview",
};

function track(name, params) {
  try {
    if (typeof window.gtag === "function") window.gtag("event", name, params);
  } catch {
    // Analytics must never interrupt a conversion or download.
  }
}

function usageParams(fileCount) {
  return {
    file_count: fileCount,
    conversion_mode: fileCount > 1 ? "batch" : "single",
  };
}

pick.addEventListener("click", () => input.click());
input.addEventListener("change", () => {
  addFiles(input.files);
  input.value = "";
});
folderButton?.addEventListener("click", () => folderInput.click());
folderInput?.addEventListener("change", () => {
  addFiles(folderInput.files);
  folderInput.value = "";
});

optionsToggle.addEventListener("click", () => {
  const open = optionsPanel.hidden;
  optionsPanel.hidden = !open;
  optionsToggle.setAttribute("aria-expanded", open ? "true" : "false");
});

document.querySelector("#options").addEventListener("input", (event) => {
  if (event.target.id === "quality") document.querySelector("#original").checked = false;
  refreshSettings();
});
document.querySelector("#options").addEventListener("change", refreshSettings);
document.querySelectorAll("[data-edge]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelector("#resize-mode").value = "long";
    document.querySelector("#resize-value").value = button.dataset.edge;
    document.querySelector("#original").checked = false;
    refreshSettings();
  });
});

let dragDepth = 0;
window.addEventListener("dragenter", (event) => {
  if (!event.dataTransfer) return;
  event.preventDefault();
  dragDepth += 1;
  pick.classList.add("hot");
});
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("dragleave", () => {
  dragDepth -= 1;
  if (dragDepth <= 0) {
    dragDepth = 0;
    pick.classList.remove("hot");
  }
});
window.addEventListener("drop", async (event) => {
  event.preventDefault();
  dragDepth = 0;
  pick.classList.remove("hot");
  const files = await filesFromDrop(event.dataTransfer);
  if (files.length) addFiles(files);
});
window.addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.files || [])];
  if (!files.length) return;
  event.preventDefault();
  addFiles(files);
});

zipButton.addEventListener("click", downloadAll);
clearButton.addEventListener("click", clearAll);
refreshSettings();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

function refreshSettings() {
  syncFormat();
  const quality = document.querySelector("#quality");
  document.querySelector("#quality-out").textContent = quality.value;
  const resizeMode = document.querySelector("#resize-mode").value;
  document.querySelector("#resize-extra").hidden = resizeMode === "none";
  document.querySelector("#presets").hidden = resizeMode !== "long";
  const original = document.querySelector("#original");
  const format = selectedFormat();
  if (format !== "jpeg" || resizeMode !== "none") original.checked = false;
  original.disabled = format !== "jpeg" || resizeMode !== "none";
  document.querySelector("#quality").disabled = original.checked;
  settingSummary.textContent = summaryLine();
  estimate.textContent = estimateLine();
  for (const job of jobs.values()) {
    if (job.state === "done") {
      job.downloadName = fileNameFor(job);
      const link = document.querySelector(`#job-${job.id} a.download`);
      if (link) link.download = job.downloadName;
    }
  }
}

function syncFormat() {
  const format = selectedFormat();
  document.querySelector("#quality-row").hidden = format === "png";
}

function selectedFormat() {
  return document.querySelector('input[name="format"]:checked')?.value || "jpeg";
}

function currentOptions() {
  const format = selectedFormat();
  const resizeMode = document.querySelector("#resize-mode").value;
  const original = document.querySelector("#original").checked && format === "jpeg" && resizeMode === "none";
  return {
    format,
    original,
    quality: Number(document.querySelector("#quality").value) / 100,
    resize: { mode: resizeMode, value: Number(document.querySelector("#resize-value").value) },
    metadata: document.querySelector('input[name="metadata"]:checked')?.value || "no-gps",
  };
}

function summaryLine() {
  const options = currentOptions();
  const format = options.format === "png" ? "PNG" : options.format === "webp" ? "WebP" : "JPG";
  let quality = options.original ? t("camera quality") : t("quality {quality}", { quality: Math.round(options.quality * 100) });
  if (options.format === "png") quality = t("lossless");
  let size = t("full size");
  if (options.resize.mode === "long" && options.resize.value >= 32) size = t("{pixels} px", { pixels: Math.round(options.resize.value) });
  if (options.resize.mode === "percent") size = `${Math.round(options.resize.value || 100)}%`;
  const meta = t(options.metadata === "keep" ? "metadata kept" : options.metadata === "strip" ? "metadata removed" : "location removed");
  return `${format} · ${quality} · ${size} · ${meta}`;
}

function estimateLine() {
  const options = currentOptions();
  if (options.original) return t("No extra compression when the camera JPEG is already full size.");
  let pixels = 24_000_000;
  if (options.resize.mode === "percent") pixels *= ((Number(options.resize.value) || 100) / 100) ** 2;
  if (options.resize.mode === "long" && options.resize.value >= 32) pixels *= Math.min(1, options.resize.value / 6000) ** 2;
  const bytes = estimateBytes(pixels, options.format === "png" ? 1 : options.quality, options.format);
  const label = options.format === "png" ? "PNG" : options.format === "webp" ? "WebP" : "JPG";
  return t("About {size} for a 24-megapixel {format}.", { size: formatBytes(bytes), format: label });
}

function addFiles(fileList) {
  const files = [...fileList];
  let skipped = 0;
  for (const file of files) {
    const ext = fileExtension(file.name);
    if (!RAW_EXTENSIONS.has(ext)) {
      skipped += 1;
      if (files.length === 1) pushJob(file, rejectMessage(file.name, t));
      continue;
    }
    pushJob(file);
  }
  skippedNote = skipped > 1 ? t("Skipped {count} files that are not camera raw photos.", { count: skipped }) : "";
  if (jobs.size) results.hidden = false;
  updateSummary();
  pump();
}

function pushJob(file, error) {
  const job = {
    id: nextId++,
    file,
    state: error ? "error" : "queued",
    phase: error || "Waiting…",
    progress: 0,
    generation,
  };
  jobs.set(job.id, job);
  if (!error) queue.push(job);
  render(job);
}

function pump() {
  while (queue.length) {
    const slot = freeSlot();
    if (!slot) return;
    const job = queue.shift();
    if (!job || job.generation !== generation || job.state === "error") continue;
    slot.job = job;
    start(slot, job);
  }
}

function freeSlot() {
  const idle = slots.find((slot) => !slot.job && slot.worker);
  if (idle) return idle;
  if (slots.length >= POOL) return null;
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  const slot = { worker, job: null };
  worker.onmessage = (event) => onMessage(slot, event);
  worker.onerror = () => {
    const job = slot.job;
    retire(slot);
    if (job) finishError(job, "Could not convert this file.");
    else pump();
  };
  slots.push(slot);
  return slot;
}

function retire(slot) {
  slot.job = null;
  slot.worker?.terminate();
  slot.worker = null;
  const index = slots.indexOf(slot);
  if (index >= 0) slots.splice(index, 1);
}

async function start(slot, job) {
  const gen = generation;
  job.started = performance.now();
  render(job, { phase: "Reading file…", progress: 8 });
  await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  let buffer;
  try {
    buffer = await job.file.arrayBuffer();
  } catch {
    finishError(job, "Could not read this file.");
    return;
  }
  if (gen !== generation || slot.job !== job) return;
  const ext = fileExtension(job.file.name);
  slot.worker.postMessage(
    {
      type: "convert",
      id: job.id,
      buffer,
      kind: ext === "cr2" ? "cr2" : "raw",
      mode,
      options: currentOptions(),
    },
    [buffer],
  );
}

function onMessage(slot, event) {
  const message = event.data;
  const job = jobs.get(message.id);
  if (!job || job.generation !== generation) return;
  if (message.type === "progress") {
    job.state = "working";
    render(job, message);
    return;
  }
  if (message.type === "result") {
    job.state = "done";
    job.mime = message.mime || "image/jpeg";
    job.ext = job.mime === "image/png" ? "png" : job.mime === "image/webp" ? "webp" : "jpg";
    job.blob = new Blob([message.buffer], { type: job.mime });
    job.url = URL.createObjectURL(job.blob);
    job.width = message.width;
    job.height = message.height;
    job.method = message.method;
    job.ms = message.ms;
    job.downloadName = fileNameFor(job);
    if (message.thumb) job.thumbUrl = URL.createObjectURL(new Blob([message.thumb], { type: "image/jpeg" }));
    if (message.before) job.beforeUrl = URL.createObjectURL(new Blob([message.before], { type: "image/jpeg" }));
    render(job, { phase: "Done", progress: 100 });
    track("cr2_convert_complete", {
      ...usageParams(jobs.size),
      output_format: job.ext || "jpg",
    });
  } else if (message.type === "error") {
    finishError(job, message.message);
    return;
  }
  if (slot.job === job) slot.job = null;
  updateSummary();
  pump();
}

function finishError(job, message) {
  if (job.state !== "done") {
    job.state = "error";
    job.phase = message;
    render(job, { phase: message, progress: 0 });
  }
  const slot = slots.find((item) => item.job === job);
  if (slot) slot.job = null;
  updateSummary();
  pump();
}

function render(job, patch) {
  if (patch?.phase) job.phase = patch.phase;
  if (typeof patch?.progress === "number") job.progress = patch.progress;
  let row = document.getElementById(`job-${job.id}`);
  if (!row) {
    row = document.createElement("article");
    row.id = `job-${job.id}`;
    row.className = "file";
    list.append(row);
  }
  row.classList.toggle("is-error", job.state === "error");
  row.replaceChildren();

  const visuals = document.createElement("div");
  visuals.className = job.beforeUrl && job.thumbUrl ? "pair" : "single";
  if (job.beforeUrl && job.thumbUrl) {
    visuals.append(figure(job.beforeUrl, "Before"));
    visuals.append(figure(job.thumbUrl, "After"));
  } else if (job.thumbUrl || job.url) {
    const img = document.createElement("img");
    img.className = "thumb";
    img.alt = "";
    img.src = job.thumbUrl || job.url;
    visuals.append(img);
  } else {
    const fallback = document.createElement("div");
    fallback.className = "thumb-fallback";
    fallback.textContent = "RAW";
    visuals.append(fallback);
  }
  row.append(visuals);

  const body = document.createElement("div");
  const title = document.createElement("h2");
  title.textContent = job.file.name;
  body.append(title);

  const status = document.createElement("p");
  status.className = "status";
  if (job.state === "done") {
    const seconds = (job.ms / 1000).toFixed(job.ms < 1000 ? 2 : 1);
    status.textContent = `${t(METHOD[job.method] || "Converted")} · ${job.width}×${job.height} · ${formatBytes(job.blob.size)} · ${t("{seconds}s", { seconds })}`;
  } else if (job.state === "error") {
    status.classList.add("is-error");
    status.textContent = t(job.phase);
  } else {
    status.textContent = `${t(job.phase)} · ${formatBytes(job.file.size)}`;
  }
  body.append(status);

  if (job.state !== "done" && job.state !== "error") {
    const bar = document.createElement("div");
    bar.className = "bar";
    const span = document.createElement("span");
    if (job.phase.startsWith("Decoding") || job.phase.startsWith("Loading")) bar.classList.add("busy");
    else span.style.transform = `scaleX(${Math.max(0, Math.min(100, job.progress)) / 100})`;
    bar.append(span);
    body.append(bar);
  }

  if (job.state === "done") {
    const link = document.createElement("a");
    link.className = "download";
    link.href = job.url;
    link.download = job.downloadName;
    link.textContent = t("Download");
    link.addEventListener("click", () => {
      track("jpg_download", {
        ...usageParams(1),
        download_type: "single",
        output_format: job.ext || "jpg",
      });
    });
    body.append(link);
  }
  row.append(body);
}

function figure(url, caption) {
  const item = document.createElement("figure");
  const img = document.createElement("img");
  img.src = url;
  img.alt = t(caption === "Before" ? "Camera preview" : "Converted preview");
  const label = document.createElement("figcaption");
  label.textContent = t(caption);
  item.append(img, label);
  return item;
}

function updateSummary() {
  const all = [...jobs.values()];
  const done = all.filter((job) => job.state === "done");
  const pending = all.filter((job) => job.state === "queued" || job.state === "working");
  let text = t("{done} of {total} ready", { done: done.length, total: all.length });
  const eta = estimateEta(pending);
  if (eta) text += ` · ${t("about {eta} left", { eta })}`;
  if (skippedNote) text += ` · ${skippedNote}`;
  summary.textContent = text;
  zipButton.hidden = done.length === 0;
}

function estimateEta(pending) {
  const finished = [...jobs.values()].filter((job) => job.state === "done" && job.ms > 0);
  if (!finished.length || !pending.length) return "";
  const bytes = finished.reduce((sum, job) => sum + job.file.size, 0);
  const ms = finished.reduce((sum, job) => sum + job.ms, 0);
  if (!bytes || !ms) return "";
  const remain = pending.reduce((sum, job) => sum + job.file.size, 0);
  const seconds = Math.round((remain / bytes) * ms / 1000);
  if (seconds < 2) return t("a few seconds");
  if (seconds < 90) return t("{seconds}s", { seconds });
  return t("{minutes} min", { minutes: Math.round(seconds / 60) });
}

function fileNameFor(job) {
  const ext = job.ext || "jpg";
  const base = job.file.name.replace(/^.*[/\\]/, "");
  const stem = base.replace(/\.[^.]+$/, "") || "photo";
  const pattern = document.querySelector("#rename").value.trim() || "{name}";
  let name = pattern.replaceAll("{name}", stem).replaceAll("{n}", String(job.id)).replaceAll("{ext}", ext);
  if (!name.toLowerCase().endsWith(`.${ext}`)) name += `.${ext}`;
  return name.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").slice(0, 140);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function filesFromDrop(dataTransfer) {
  const items = [...(dataTransfer?.items || [])];
  const entries = items.map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some((entry) => entry.isDirectory)) return [...(dataTransfer?.files || [])];
  const files = [];
  for (const entry of entries) files.push(...(await readEntry(entry)));
  return files;
}

function readEntry(entry) {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file((file) => resolve([file]), () => resolve([]));
      return;
    }
    if (!entry.isDirectory) {
      resolve([]);
      return;
    }
    const reader = entry.createReader();
    const all = [];
    const read = () => {
      reader.readEntries(async (batch) => {
        if (!batch.length) {
          resolve(all);
          return;
        }
        for (const child of batch) all.push(...(await readEntry(child)));
        read();
      }, () => resolve(all));
    };
    read();
  });
}

async function downloadAll() {
  const done = [...jobs.values()].filter((job) => job.blob);
  if (!done.length || zipButton.disabled) return;
  zipButton.disabled = true;
  const previous = zipButton.textContent;
  zipButton.textContent = t("Preparing ZIP…");
  try {
    const { zipSync } = await import("fflate");
    const entries = {};
    const used = new Set();
    for (const job of done) {
      let name = job.downloadName || fileNameFor(job);
      let n = 2;
      while (used.has(name)) {
        const dot = name.lastIndexOf(".");
        name = `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
        n += 1;
      }
      used.add(name);
      entries[name] = new Uint8Array(await job.blob.arrayBuffer());
    }
    const zipped = zipSync(entries, { level: 0 });
    const url = URL.createObjectURL(new Blob([zipped], { type: "application/zip" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "cr2-to-jpg.zip";
    document.body.append(link);
    link.click();
    link.remove();
    track("jpg_download", {
      ...usageParams(done.length),
      download_type: "zip",
      output_format: "zip",
    });
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  } catch {
    summary.textContent = t("Could not build the ZIP. Download each file instead.");
  } finally {
    zipButton.disabled = false;
    zipButton.textContent = previous;
  }
}

function clearAll() {
  generation += 1;
  queue.length = 0;
  skippedNote = "";
  for (const slot of [...slots]) retire(slot);
  for (const job of jobs.values()) {
    if (job.url) URL.revokeObjectURL(job.url);
    if (job.thumbUrl) URL.revokeObjectURL(job.thumbUrl);
    if (job.beforeUrl) URL.revokeObjectURL(job.beforeUrl);
  }
  jobs.clear();
  list.replaceChildren();
  results.hidden = true;
}
