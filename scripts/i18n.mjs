// Builds the translated copies of every page.
//
//   node scripts/i18n.mjs extract   write i18n/en.json from the English pages
//   node scripts/i18n.mjs check     fail if a language file is missing or broken
//   node scripts/i18n.mjs english   refresh hreflang links and the language menu
//                                   in the English pages (committed files)
//   node scripts/i18n.mjs build     write /fr, /de, ... pages and the sitemap
//
// English pages are the source. Each language file in i18n/ maps the key of
// an English string (see keyFor) to its translation.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LANGS, PAGES, SITE, TRANSLATED, localRoute, localUrl } from "./i18n/config.mjs";
import { extractStrings, keyFor, translateHtml } from "./i18n/html.mjs";
import { UI_STRINGS } from "./i18n/ui-strings.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");
const ROUTES = new Set(PAGES.map((page) => page.route));

function englishStrings() {
  const pages = new Map();
  for (const page of PAGES) for (const text of extractStrings(read(page.file))) pages.set(keyFor(text), text);
  const ui = new Map(UI_STRINGS.map((text) => [keyFor(text), text]));
  return { pages, ui };
}

function loadLang(code) {
  const file = join(root, "i18n", `${code}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
}

const tagsOf = (text) => (text.match(/<\/?[a-z][^>]*>|⟦\d+⟧/gi) || []).map((tag) => tag.replace(/\s+/g, " ")).sort();
const tokensOf = (text) => (text.match(/\{[a-z]+\}/g) || []).sort();

function problems(english, translated) {
  const issues = [];
  for (const [section, source] of Object.entries(english)) {
    for (const [key, text] of source) {
      const value = translated?.[section]?.[key];
      if (typeof value !== "string" || !value.trim()) {
        issues.push(`${section}.${key} missing: ${text.slice(0, 60)}`);
        continue;
      }
      if (tagsOf(text).join("|") !== tagsOf(value).join("|")) issues.push(`${section}.${key} markup differs: ${value.slice(0, 80)}`);
      if (tokensOf(text).join("|") !== tokensOf(value).join("|")) issues.push(`${section}.${key} {placeholders} differ: ${value.slice(0, 80)}`);
    }
  }
  return issues;
}

function block(name, body, indent) {
  return `<!-- i18n:${name} -->\n${body.map((line) => indent + line).join("\n")}\n${indent}<!-- /i18n:${name} -->`;
}

function replaceBlock(html, name, content, insertAfter) {
  const re = new RegExp(`<!-- i18n:${name} -->[\\s\\S]*?<!-- /i18n:${name} -->`);
  if (re.test(html)) return html.replace(re, content);
  const match = insertAfter.exec(html);
  if (!match) throw new Error(`no place for the ${name} block`);
  const indent = /([ \t]*)$/.exec(html.slice(0, match.index))?.[1] ?? "";
  const at = match.index + match[0].length;
  return `${html.slice(0, at)}\n${indent}${content}${html.slice(at)}`;
}

function alternates(page, lang, indent) {
  const lines = LANGS.map((item) => `<link rel="alternate" hreflang="${item.hreflang}" href="${localUrl(item, page.route)}" />`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${localUrl(LANGS[0], page.route)}" />`);
  lines.push(`<meta property="og:locale" content="${lang.og}" />`);
  for (const item of LANGS) if (item !== lang) lines.push(`<meta property="og:locale:alternate" content="${item.og}" />`);
  return block("alternates", lines, indent);
}

const CHEVRON =
  '<svg class="lang-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MENU_SCRIPT =
  '<script>(()=>{const close=(keep)=>document.querySelectorAll("details.lang-menu[open]").forEach((d)=>{if(d!==keep)d.removeAttribute("open")});document.addEventListener("click",(e)=>close(e.target.closest&&e.target.closest("details.lang-menu")));document.addEventListener("keydown",(e)=>{if(e.key==="Escape")close()})})();</script>';

function switcher(page, lang, indent) {
  const items = LANGS.map((item) => {
    const current = item === lang ? ' aria-current="true"' : "";
    return `  <li><a href="${localRoute(item, page.route)}" hreflang="${item.hreflang}" lang="${item.html}"${current}><span class="lang-flag" aria-hidden="true">${item.flag}</span>${item.name}</a></li>`;
  });
  const lines = [
    `<details class="lang-menu no-i18n">`,
    `  <summary aria-label="${lang.label}: ${lang.name}"><span class="lang-flag" aria-hidden="true">${lang.flag}</span><span class="lang-short">${lang.short}</span>${CHEVRON}</summary>`,
    `  <ul class="lang-list">`,
    ...items.map((line) => `  ${line}`),
    `  </ul>`,
    `</details>`,
    MENU_SCRIPT,
  ];
  return block("switcher", lines, indent);
}

function footerLangs(lang, indent) {
  const items = LANGS.map((item) => {
    const current = item === lang ? ' aria-current="true"' : "";
    return `  <a href="${localRoute(item, "/")}" hreflang="${item.hreflang}" lang="${item.html}"${current}>${item.name}</a>`;
  });
  return block(
    "langs",
    [`<nav class="footer-nav footer-langs no-i18n" aria-label="${lang.label}">`, ...items, `</nav>`],
    indent,
  );
}

function decorate(html, page, lang) {
  const url = localUrl(lang, page.route);
  let out = html.replace(/<html lang="[^"]*">/, `<html lang="${lang.html}">`);
  out = out.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`);
  out = out.replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`);
  const headIndent = /\n([ \t]*)<link rel="canonical"/.exec(out)?.[1] ?? "    ";
  out = replaceBlock(out, "alternates", alternates(page, lang, headIndent), /<link rel="canonical"[^>]*>/);
  const navIndent = /\n([ \t]*)<nav class="nav"/.exec(out)?.[1] ?? "        ";
  out = replaceBlock(out, "switcher", switcher(page, lang, navIndent), /<nav class="nav"[\s\S]*?<\/nav>/);
  const footerIndent = /\n([ \t]*)<p>© CR2toJPG.com<\/p>/.exec(out)?.[1] ?? "        ";
  const langs = footerLangs(lang, footerIndent);
  const langsRe = /<!-- i18n:langs -->[\s\S]*?<!-- \/i18n:langs -->/;
  if (langsRe.test(out)) out = out.replace(langsRe, langs);
  else out = out.replace(/(\n[ \t]*)<p>© CR2toJPG.com<\/p>/, `$1${langs}$1<p>© CR2toJPG.com</p>`);
  return out;
}

function localizeLinks(html, lang) {
  return html.replace(/(<a\b[^>]*\shref=")(\/[^"]*)(")/g, (whole, a, href, c) => {
    const match = /^([^?#]*)(.*)$/.exec(href);
    const path = match[1] === "" ? "/" : match[1];
    if (!ROUTES.has(path)) return whole;
    return `${a}${localRoute(lang, path)}${match[2]}${c}`;
  });
}

function uiScript(dict) {
  const map = {};
  for (const text of UI_STRINGS) {
    const value = dict.ui?.[keyFor(text)];
    if (value) map[text] = value;
  }
  const json = JSON.stringify(map).replace(/</g, "\\u003c");
  return `<script type="application/json" id="i18n-ui">${json}</script>`;
}

function buildLanguage(lang, english) {
  const dict = loadLang(lang.code);
  if (!dict) {
    console.warn(`i18n: no i18n/${lang.code}.json, skipping ${lang.code}`);
    return 0;
  }
  const missing = new Set();
  const tr = (text) => {
    const value = dict.pages?.[keyFor(text)];
    if (value) return value;
    missing.add(text);
    return text;
  };
  for (const page of PAGES) {
    let html = translateHtml(read(page.file), tr, {
      ldUrl: (value) => {
        if (!value.startsWith(SITE)) return value;
        const path = value.slice(SITE.length).replace(/\/$/, "") || "/";
        return ROUTES.has(path) ? localUrl(lang, path) : value;
      },
      inLanguage: lang.html,
    });
    html = localizeLinks(html, lang);
    html = decorate(html, page, lang);
    html = html.replace(/(\s*)(<script type="module" src="\/src\/main\.js"><\/script>)/, `$1${uiScript(dict)}$1$2`);
    const out = join(root, lang.path, page.route === "/" ? "" : page.route, "index.html");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, html);
  }
  if (missing.size) console.warn(`i18n: ${lang.code} is missing ${missing.size} strings; English was used for them`);
  return PAGES.length;
}

function isoDate(value) {
  return value.toISOString().slice(0, 10);
}

function fileDate(file) {
  try {
    const dirty = execFileSync("git", ["status", "--porcelain", "--", file], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (dirty) return isoDate(statSync(join(root, file)).mtime);
    const gitDate = execFileSync("git", ["log", "-1", "--format=%cs", "--", file], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(gitDate)) return gitDate;
  } catch {
    // Fall back to the file timestamp when git history is unavailable.
  }
  return isoDate(statSync(join(root, file)).mtime);
}

function laterDate(a, b) {
  return a > b ? a : b;
}

function pageLastmod(lang, page) {
  const sourceDate = fileDate(page.file);
  if (!lang.path) return sourceDate;
  return laterDate(sourceDate, fileDate(`i18n/${lang.code}.json`));
}

function sitemap() {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'];
  const links = (page) => [
    ...LANGS.map((item) => `    <xhtml:link rel="alternate" hreflang="${item.hreflang}" href="${localUrl(item, page.route)}" />`),
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${localUrl(LANGS[0], page.route)}" />`,
  ];
  for (const lang of LANGS) {
    for (const page of PAGES) {
      lines.push(
        "  <url>",
        `    <loc>${localUrl(lang, page.route)}</loc>`,
        `    <lastmod>${pageLastmod(lang, page)}</lastmod>`,
        ...links(page),
        "  </url>",
      );
    }
  }
  lines.push("</urlset>", "");
  writeFileSync(join(root, "public/sitemap.xml"), lines.join("\n"));
}

const command = process.argv[2] || "build";
const english = englishStrings();

if (command === "extract") {
  const data = { pages: Object.fromEntries(english.pages), ui: Object.fromEntries(english.ui) };
  mkdirSync(join(root, "i18n"), { recursive: true });
  writeFileSync(join(root, "i18n/en.json"), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`i18n/en.json: ${english.pages.size} page strings, ${english.ui.size} UI strings`);
} else if (command === "check") {
  let failed = false;
  const only = process.argv[3];
  for (const lang of TRANSLATED.filter((item) => !only || item.code === only)) {
    const issues = problems(english, loadLang(lang.code) || {});
    if (issues.length) {
      failed = true;
      console.log(`${lang.code}: ${issues.length} problems`);
      for (const issue of issues.slice(0, 20)) console.log(`  ${issue}`);
    } else console.log(`${lang.code}: ok`);
  }
  process.exit(failed ? 1 : 0);
} else if (command === "english") {
  for (const page of PAGES) writeFileSync(join(root, page.file), decorate(read(page.file), page, LANGS[0]));
  sitemap();
  console.log("English pages and sitemap updated");
} else if (command === "build") {
  for (const lang of TRANSLATED) rmSync(join(root, lang.path), { recursive: true, force: true });
  let count = 0;
  for (const lang of TRANSLATED) count += buildLanguage(lang, english);
  sitemap();
  console.log(`i18n: wrote ${count} translated pages`);
} else {
  console.error(`unknown command ${command}`);
  process.exit(1);
}
