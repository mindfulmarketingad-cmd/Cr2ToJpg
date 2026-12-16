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

const fill = (text, vars = {}) => text.replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));

// `t` translates an English template and fills in {words}; English by default.
export function rejectMessage(name, t = fill) {
  const ext = fileExtension(name);
  if (!ext) return t("This file has no extension. Choose a Canon CR2, or another camera raw file such as CR3, NEF, ARW, or DNG.");
  if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp" || ext === "heic" || ext === "tif" || ext === "tiff") {
    return t("This is already a {type} image, not a camera raw file. CR2toJPG starts from Canon CR2 (and other raw formats such as CR3).", { type: ext.toUpperCase() });
  }
  return t("“.{ext}” is not a supported raw photo. This tool converts Canon CR2, and also CR3, CRW, NEF, ARW, RAF, DNG, and other common camera raw files.", { ext });
}
