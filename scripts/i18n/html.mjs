// A small HTML walker for this site's hand-written pages. It finds the
// translatable blocks of text (with their inline markup), translatable
// attributes, and JSON-LD strings, and hands each one to a callback.
import { createHash } from "node:crypto";

const VOID = new Set(["meta", "link", "input", "br", "img", "hr", "source", "wbr"]);
const INLINE = new Set(["a", "strong", "em", "b", "i", "code", "span", "kbd", "small", "sup", "sub", "abbr", "time", "br", "mark"]);
// Kept exactly as they are and shown to translators as ⟦n⟧.
const OPAQUE = new Set(["svg", "input", "output", "img", "textarea"]);
// Always split into their children, so each link is its own string.
const CONTAINERS = new Set(["nav", "ul", "ol", "html", "head", "body", "header", "footer", "main", "section"]);
const TRANSLATED_ATTRS = ["aria-label", "alt", "title", "placeholder"];
const META_KEYS = new Set(["description", "og:title", "og:description", "twitter:title", "twitter:description"]);
const LD_KEYS = new Set(["name", "description", "text", "browserRequirements"]);

export function keyFor(text) {
  return createHash("sha1").update(text).digest("hex").slice(0, 10);
}

export function normalize(text) {
  return text.replace(/\s+/g, " ").trim();
}

function tokenize(html) {
  const re = /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<!doctype[^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+/gi;
  const tokens = [];
  let match;
  while ((match = re.exec(html))) tokens.push(match[0]);
  if (tokens.join("") !== html) throw new Error("tokenizer lost characters");
  return tokens;
}

function tagName(token) {
  const match = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(token);
  return match ? match[1].toLowerCase() : "";
}

function parse(html) {
  const root = { type: "root", children: [] };
  const stack = [root];
  for (const token of tokenize(html)) {
    const top = stack[stack.length - 1];
    if (token.startsWith("</")) {
      const name = tagName(token);
      // Close up to the matching element.
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === name) {
          stack[i].close = token;
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (/^<[a-zA-Z]/.test(token) && !/^<script|^<style/i.test(token)) {
      const name = tagName(token);
      const node = { type: "el", tag: name, open: token, close: "", children: [] };
      top.children.push(node);
      if (!VOID.has(name) && !token.endsWith("/>")) stack.push(node);
      continue;
    }
    top.children.push({ type: "raw", text: token });
  }
  return root;
}

function serialize(node) {
  if (node.type === "raw") return node.text;
  const inner = node.children.map(serialize).join("");
  if (node.type === "root") return inner;
  return node.open + inner + node.close;
}

function attr(open, name) {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(open);
  return match ? match[1] : null;
}

function setAttr(open, name, value) {
  return open.replace(new RegExp(`(\\s${name}=")([^"]*)(")`), (_, a, _old, c) => `${a}${value.replace(/"/g, "&quot;")}${c}`);
}

function isTextNode(node) {
  return node.type === "raw" && !node.text.startsWith("<");
}

function hasText(node) {
  if (isTextNode(node)) return /[\p{L}]/u.test(node.text);
  if (node.type !== "el" || OPAQUE.has(node.tag)) return false;
  return node.children.some(hasText);
}

function inlineOnly(node) {
  return node.children.every((child) => {
    if (child.type === "raw") return isTextNode(child);
    if (OPAQUE.has(child.tag)) return true;
    return INLINE.has(child.tag) && inlineOnly(child);
  });
}

function skip(node) {
  const cls = attr(node.open, "class") || "";
  return /\blogo\b|\bword\b|\bno-i18n\b/.test(cls) || node.open.includes("data-i18n-skip");
}

// Inner HTML of a unit, with opaque children swapped for ⟦n⟧.
function unitSource(node) {
  const opaque = [];
  const walk = (n) => {
    if (n.type === "raw") return n.text;
    if (OPAQUE.has(n.tag)) {
      opaque.push(serialize(n));
      return `⟦${opaque.length - 1}⟧`;
    }
    return n.open + n.children.map(walk).join("") + n.close;
  };
  const inner = node.children.map(walk).join("");
  return { inner, opaque };
}

/**
 * Walk the page. `tr(text, where)` returns the replacement for each English
 * string (already whitespace-normalized). Returns the rewritten HTML.
 */
export function translateHtml(html, tr, { ldUrl, inLanguage } = {}) {
  const root = parse(html);

  const visit = (node) => {
    if (node.type === "raw") {
      if (/^<script[^>]*type="application\/ld\+json"/i.test(node.text)) node.text = translateLd(node.text, tr, ldUrl, inLanguage);
      return;
    }
    if (node.type === "el") {
      if (skip(node)) return;
      for (const name of TRANSLATED_ATTRS) {
        const value = attr(node.open, name);
        if (value && /[\p{L}]/u.test(value)) node.open = setAttr(node.open, name, tr(normalize(value), "attr"));
      }
      if (node.tag === "meta") {
        const key = attr(node.open, "name") || attr(node.open, "property");
        const content = attr(node.open, "content");
        if (META_KEYS.has(key) && content) node.open = setAttr(node.open, "content", tr(normalize(content), "meta"));
        return;
      }
      if (OPAQUE.has(node.tag)) return;
      if (!CONTAINERS.has(node.tag) && node.children.length && inlineOnly(node) && hasText(node)) {
        const { inner, opaque } = unitSource(node);
        const lead = /^\s*/.exec(inner)[0];
        const trail = /\s*$/.exec(inner)[0];
        const english = normalize(inner);
        let out = tr(english, "html");
        out = out.replace(/⟦(\d+)⟧/g, (_, n) => opaque[Number(n)] ?? "");
        node.children = [{ type: "raw", text: lead + out + trail }];
        return;
      }
    }
    for (const child of node.children) {
      if (node.type === "el" && isTextNode(child) && /[\p{L}]/u.test(child.text)) {
        const lead = /^\s*/.exec(child.text)[0];
        const trail = /\s*$/.exec(child.text)[0];
        child.text = lead + tr(normalize(child.text), "html") + trail;
        continue;
      }
      visit(child);
    }
  };
  visit(root);
  return serialize(root);
}

function translateLd(block, tr, ldUrl, inLanguage) {
  const match = /^(<script[^>]*>)([\s\S]*?)(<\/script>)$/i.exec(block);
  const data = JSON.parse(match[2]);
  const walk = (value, key, parent) => {
    if (Array.isArray(value)) return value.map((item) => walk(item, key, parent));
    if (value && typeof value === "object") {
      if (value["@type"] === "Person" || value["@type"] === "Offer") return value;
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = walk(v, k, value);
      return out;
    }
    if (typeof value !== "string") return value;
    if (key === "url" && ldUrl) return ldUrl(value);
    if (LD_KEYS.has(key) || key === "featureList") return tr(normalize(value), "ld");
    return value;
  };
  const translated = walk(data, "", null);
  if (!ldUrl) return block; // extraction only
  if (inLanguage && translated["@type"]) translated.inLanguage = inLanguage;
  const indent = /\n(\s*)$/.exec(match[2])?.[1] ?? "    ";
  const body = JSON.stringify(translated, null, 2).replace(/\n/g, `\n${indent}  `);
  return `${match[1]}\n${indent}  ${body}\n${indent}${match[3]}`;
}

/** Collect every translatable English string on a page, in order. */
export function extractStrings(html) {
  const found = [];
  translateHtml(html, (text) => {
    found.push(text);
    return text;
  });
  return found;
}
