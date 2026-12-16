// Languages served by the site. English lives at the root; every other
// language lives under its own path, e.g. /fr, /fr/faq.
export const SITE = "https://cr2tojpg.com";

export const LANGS = [
  { code: "en", path: "", html: "en", hreflang: "en", og: "en_US", flag: "US", short: "EN", name: "English", label: "Language" },
  { code: "fr", path: "fr", html: "fr", hreflang: "fr", og: "fr_FR", flag: "FR", short: "FR", name: "Français", label: "Langue" },
  { code: "de", path: "de", html: "de", hreflang: "de", og: "de_DE", flag: "DE", short: "DE", name: "Deutsch", label: "Sprache" },
  { code: "id", path: "id", html: "id", hreflang: "id", og: "id_ID", flag: "ID", short: "ID", name: "Indonesia", label: "Bahasa" },
  { code: "it", path: "it", html: "it", hreflang: "it", og: "it_IT", flag: "IT", short: "IT", name: "Italiano", label: "Lingua" },
  { code: "ko", path: "ko", html: "ko", hreflang: "ko", og: "ko_KR", flag: "KR", short: "KO", name: "한국어", label: "언어" },
  { code: "ms", path: "ms", html: "ms", hreflang: "ms", og: "ms_MY", flag: "MY", short: "MS", name: "Bahasa Melayu", label: "Bahasa" },
  // Brazilian Portuguese text, offered to all Portuguese speakers.
  { code: "pt", path: "pt", html: "pt-BR", hreflang: "pt", og: "pt_BR", flag: "BR", short: "PT", name: "Português", label: "Idioma" },
  { code: "ru", path: "ru", html: "ru", hreflang: "ru", og: "ru_RU", flag: "RU", short: "RU", name: "Русский", label: "Язык" },
  { code: "es", path: "es", html: "es", hreflang: "es", og: "es_ES", flag: "ES", short: "ES", name: "Español", label: "Idioma" },
  { code: "tr", path: "tr", html: "tr", hreflang: "tr", og: "tr_TR", flag: "TR", short: "TR", name: "Türkçe", label: "Dil" },
];

export const TRANSLATED = LANGS.filter((lang) => lang.path);

// Page routes (no trailing slash) and their source files.
export const PAGES = [
  { route: "/", file: "index.html", key: "main" },
  { route: "/how-to-use", file: "how-to-use/index.html", key: "howToUse" },
  { route: "/faq", file: "faq/index.html", key: "faq" },
  { route: "/about", file: "about/index.html", key: "about" },
  { route: "/cr2-to-jpg-mac", file: "cr2-to-jpg-mac/index.html", key: "mac" },
  { route: "/cr2-to-jpg-windows", file: "cr2-to-jpg-windows/index.html", key: "windows" },
  { route: "/batch-cr2-to-jpg", file: "batch-cr2-to-jpg/index.html", key: "batch" },
  { route: "/cr2-to-png", file: "cr2-to-png/index.html", key: "png" },
  { route: "/privacy", file: "privacy/index.html", key: "privacy" },
  { route: "/terms", file: "terms/index.html", key: "terms" },
];

export function localRoute(lang, route) {
  if (!lang.path) return route;
  return route === "/" ? `/${lang.path}` : `/${lang.path}${route}`;
}

export function localUrl(lang, route) {
  const path = localRoute(lang, route);
  return path === "/" ? `${SITE}/` : `${SITE}${path}`;
}
