import { existsSync, readFileSync } from "node:fs";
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
  const serveNotFound = (file) => (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    const raw = (req.url || "").split("?")[0];
    const path = raw.length > 1 ? raw.replace(/\/$/, "") : raw;
    if (path.includes(".") || pages.has(path) || path === "/" || path === "/404.html" || path === "/404") {
      next();
      return;
    }
    const langHome = TRANSLATED.some((lang) => path === `/${lang.path}`);
    if (langHome) {
      next();
      return;
    }
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(req.method === "HEAD" ? undefined : readFileSync(file));
  };
  return {
    name: "clean-directory-urls",
    configureServer(server) {
      server.middlewares.use(rewrite);
      server.middlewares.use(serveNotFound(resolve(root, "404.html")));
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
      server.middlewares.use(serveNotFound(resolve(root, "dist/404.html")));
    },
  };
}

function inlineBuiltCss() {
  return {
    name: "inline-built-css",
    apply: "build",
    enforce: "post",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return html;
        let next = html;
        for (const [fileName, item] of Object.entries(bundle)) {
          if (item.type !== "asset" || !fileName.endsWith(".css")) continue;
          const source = typeof item.source === "string" ? item.source : Buffer.from(item.source).toString("utf8");
          const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(`<link\\b[^>]*href="[^"]*${escaped}"[^>]*>`);
          if (re.test(next)) next = next.replace(re, `<style>${source}</style>`);
        }
        return next;
      },
    },
  };
}

export default defineConfig({
  appType: "mpa",
  plugins: [cleanDirectoryUrls(), inlineBuiltCss()],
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
        notFound: resolve(root, "404.html"),
        ...translatedInputs,
      },
    },
  },
});
