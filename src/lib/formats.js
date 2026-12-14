export const RAW_EXTENSIONS = new Set([
  "cr2",
  "cr3",
  "crw",
  "nef",
  "nrw",
  "arw",
  "srf",
  "sr2",
  "raf",
  "dng",
  "rw2",
  "rwl",
  "orf",
  "pef",
  "srw",
  "raw",
  "3fr",
  "fff",
  "mef",
  "mrw",
  "erf",
  "x3f",
]);

export function fileExtension(name) {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function rejectMessage(name) {
  const ext = fileExtension(name);
  if (!ext) return "This file has no extension. Choose a Canon CR2, or another camera raw file such as CR3, NEF, ARW, or DNG.";
  if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp" || ext === "heic" || ext === "tif" || ext === "tiff") {
    return `This is already a ${ext.toUpperCase()} image, not a camera raw file. CR2toJPG starts from Canon CR2 (and other raw formats such as CR3).`;
  }
  return `“.${ext}” is not a supported raw photo. This tool converts Canon CR2, and also CR3, CRW, NEF, ARW, RAF, DNG, and other common camera raw files.`;
}
