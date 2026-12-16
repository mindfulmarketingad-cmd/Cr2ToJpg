import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { PAGES, TRANSLATED, localRoute } from "./scripts/i18n/config.mjs";

const root = dirname(fileURLToPath(import.meta.url));
// Every page except the English home, in every language (/faq, /fr, /fr/faq, ...).
const pages = new Set();
for (const lang of [{ path: "" }, ...TRANSLATED]) {
  for (const page of PAGES) {
    const route = localRoute(lang, page.route);
    if (route !== "/") pages.add(route);
  }
}
// Translated pages are written by `node scripts/i18n.mjs build` before Vite runs.
const translatedInputs = {};
for (const lang of TRANSLATED) {
  for (const page of PAGES) {
    const file = resolve(root, lang.path, page.file);
    if (existsSync(file)) translatedInputs[`${lang.code}_${page.key}`] = file;
  }
}

function cleanDirectoryUrls() {
  const rewrite = (req, _res, next) => {
    const url = req.url || "";
    const path = url.split("?")[0];
    if (pages.has(path)) {
      const query = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      req.url = `${path}/${query}`;
    }
    next();
  };
  return {
    name: "clean-directory-urls",
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig({
  plugins: [cleanDirectoryUrls()],
  optimizeDeps: { exclude: ["flashraw"] },
  worker: { format: "es" },
  build: {
    target: "es2020",
    modulePreload: false,
    rollupOptions: {
      input: {
        main: resolve(root, "index.html"),
        howToUse: resolve(root, "how-to-use/index.html"),
        faq: resolve(root, "faq/index.html"),
        about: resolve(root, "about/index.html"),
        privacy: resolve(root, "privacy/index.html"),
        terms: resolve(root, "terms/index.html"),
        mac: resolve(root, "cr2-to-jpg-mac/index.html"),
        windows: resolve(root, "cr2-to-jpg-windows/index.html"),
        batch: resolve(root, "batch-cr2-to-jpg/index.html"),
        png: resolve(root, "cr2-to-png/index.html"),
        ...translatedInputs,
      },
    },
  },
});
