const pick = document.querySelector("#pick");
const input = document.querySelector("#files");
const results = document.querySelector("#results");
const list = document.querySelector("#list");
const summary = document.querySelector("#summary");
const zipButton = document.querySelector("#zip");
const clearButton = document.querySelector("#clear");

const params = new URLSearchParams(location.search);
const mode = params.get("mode") === "preview" || params.get("mode") === "raw" ? params.get("mode") : "auto";

const jobs = new Map();
const queue = [];
let worker = null;
let active = false;
let generation = 0;
let nextId = 1;

const METHOD = {
  preview: "Full-size preview",
  raw: "RAW decode",
  "preview-fallback": "Camera preview",
};

pick.addEventListener("click", () => input.click());
input.addEventListener("change", () => {
  addFiles(input.files);
  input.value = "";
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
window.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  pick.classList.remove("hot");
  if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files);
});

zipButton.addEventListener("click", downloadAll);
clearButton.addEventListener("click", clearAll);

function addFiles(fileList) {
  for (const file of fileList) {
    const job = {
      id: nextId++,
      file,
      state: "queued",
      phase: "Waiting…",
      progress: 0,
      generation,
    };
    jobs.set(job.id, job);
    if (!file.name.toLowerCase().endsWith(".cr2")) {
      job.state = "error";
      job.phase = "Only Canon CR2 files can be converted.";
    } else {
      queue.push(job);
    }
    render(job);
  }
  results.hidden = false;
  updateSummary();
  pump();
}

function pump() {
  if (active || !queue.length) return;
  const job = queue.shift();
  if (job.generation !== generation || job.state === "error") {
    pump();
    return;
  }
  active = true;
  start(job);
}

async function start(job) {
  const gen = generation;
  render(job, { phase: "Reading file…", progress: 8 });
  await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  let buffer;
  try {
    buffer = await job.file.arrayBuffer();
  } catch {
    finishError(job, "Could not read this file.");
    return;
  }
  if (gen !== generation) return;
  getWorker().postMessage(
    { type: "convert", id: job.id, buffer, quality: quality(), mode },
    [buffer],
  );
}

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = onMessage;
    worker.onerror = () => {
      const current = [...jobs.values()].find((job) => job.state === "working" || job.state === "queued");
      if (current && current.state !== "done") finishError(current, "Could not convert this CR2.");
      worker = null;
      active = false;
      pump();
    };
  }
  return worker;
}

function onMessage(event) {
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
    job.blob = new Blob([message.buffer], { type: "image/jpeg" });
    job.url = URL.createObjectURL(job.blob);
    job.downloadName = jpgName(job.file.name);
    job.width = message.width;
    job.height = message.height;
    job.method = message.method;
    job.ms = message.ms;
    if (message.thumb) {
      job.thumbUrl = URL.createObjectURL(new Blob([message.thumb], { type: "image/jpeg" }));
    }
    render(job, { phase: "Done", progress: 100 });
  } else if (message.type === "error") {
    finishError(job, message.message);
    return;
  }
  active = false;
  updateSummary();
  pump();
}

function finishError(job, message) {
  job.state = "error";
  render(job, { phase: message, progress: 0 });
  active = false;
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

  if (job.thumbUrl || job.url) {
    const img = document.createElement("img");
    img.className = "thumb";
    img.alt = "";
    img.src = job.thumbUrl || job.url;
    row.append(img);
  } else {
    const fallback = document.createElement("div");
    fallback.className = "thumb-fallback";
    fallback.textContent = "CR2";
    row.append(fallback);
  }

  const body = document.createElement("div");
  const title = document.createElement("h2");
  title.textContent = job.file.name;
  body.append(title);

  const status = document.createElement("p");
  status.className = "status";
  if (job.state === "done") {
    const seconds = (job.ms / 1000).toFixed(job.ms < 1000 ? 2 : 1);
    status.textContent = `${METHOD[job.method] || "Converted"} · ${job.width}×${job.height} · ${formatBytes(job.blob.size)} · ${seconds}s`;
  } else if (job.state === "error") {
    status.classList.add("is-error");
    status.textContent = job.phase;
  } else {
    status.textContent = `${job.phase} · ${formatBytes(job.file.size)}`;
  }
  body.append(status);

  if (job.state !== "done" && job.state !== "error") {
    const bar = document.createElement("div");
    bar.className = "bar";
    const span = document.createElement("span");
    const rawPhase = job.phase.startsWith("Decoding") || job.phase.startsWith("Loading");
    if (rawPhase) bar.classList.add("busy");
    else span.style.transform = `scaleX(${Math.max(0, Math.min(100, job.progress)) / 100})`;
    bar.append(span);
    body.append(bar);
  }

  if (job.state === "done") {
    const link = document.createElement("a");
    link.className = "download";
    link.href = job.url;
    link.download = job.downloadName;
    link.textContent = "Download";
    body.append(link);
  }

  row.append(body);
}

function updateSummary() {
  const all = [...jobs.values()];
  const done = all.filter((job) => job.state === "done");
  summary.textContent = `${done.length} of ${all.length} ready`;
  zipButton.hidden = done.length === 0;
}

function quality() {
  return document.querySelector('input[name="quality"]:checked')?.value || "original";
}

function jpgName(name) {
  const base = name.replace(/^.*[/\\]/, "").replace(/\.cr2$/i, "") || "photo";
  const clean = base.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120);
  return `${clean || "photo"}.jpg`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function downloadAll() {
  const done = [...jobs.values()].filter((job) => job.blob);
  if (!done.length || zipButton.disabled) return;
  zipButton.disabled = true;
  const previous = zipButton.textContent;
  zipButton.textContent = "Preparing ZIP…";
  try {
    const { zipSync } = await import("fflate");
    const entries = {};
    const used = new Set();
    for (const job of done) {
      let name = job.downloadName;
      let n = 2;
      while (used.has(name)) {
        name = job.downloadName.replace(/\.jpg$/i, `-${n}.jpg`);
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
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch {
    summary.textContent = "Could not build the ZIP. Download each JPG instead.";
  } finally {
    zipButton.disabled = false;
    zipButton.textContent = previous;
  }
}

function clearAll() {
  generation += 1;
  queue.length = 0;
  active = false;
  for (const job of jobs.values()) {
    if (job.url) URL.revokeObjectURL(job.url);
    if (job.thumbUrl) URL.revokeObjectURL(job.thumbUrl);
  }
  jobs.clear();
  list.replaceChildren();
  results.hidden = true;
  worker?.terminate();
  worker = null;
}
