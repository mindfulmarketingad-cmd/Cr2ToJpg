# CR2toJPG.com

Free, private [CR2 to JPG](https://cr2tojpg.com/) converter. Canon CR2 files are converted in the browser. Nothing is uploaded.

## How conversion works

A CR2 is a TIFF-style file with JPEG previews plus the raw sensor image.

1. A small parser reads the IFDs and picks the largest ordinary (lossy) JPEG.
2. If that preview’s long edge covers at least 80% of the camera’s recorded frame (`ExifImageWidth` / `ExifImageHeight`), the JPEG is used directly. With **Original** quality and no rotation to bake in, those bytes are saved unchanged.
3. If the preview is missing or small, [FlashRaw](https://github.com/ybouane/flashraw) (WebAssembly) develops the raw data to sRGB with the as-shot white balance. The decoder is loaded only for that path, inside a Web Worker, so a 25–40 MB file does not freeze the page.
4. Orientation tags, including mirrors, are applied to the pixels before download.

JPG quality matters when the image is re-encoded. Camera quality leaves a full-size camera JPEG as-is. Options cover a quality slider, resize, PNG and WebP, metadata (location removed by default), and output names. Two files convert at once. CR3 and other common raw files are decoded in the browser when they are not CR2.

## Develop

```bash
npm install
npm run dev
npm test
npm run build
```

`npm run verify` checks real public-domain CR2 samples (not committed) in `/tmp/cr2-samples` and decodes the files that need the raw path. Useful files from [raw.pixls.us](https://raw.pixls.us/):

- Canon EOS 40D `_MG_0153.CR2` — half-size preview, raw fallback
- Canon EOS Digital Rebel XT `IMG_8728.CR2` — orientation 8
- Canon EOS 5D Mark II `IMG_0051.CR2` — full-size embedded JPEG, about 28 MB

## Deploy

The site is a static Vite build. Vercel detects it from this repository. `vercel.json` turns trailing slashes off so canonical URLs stay clean, and it serves hashed `/assets/*` files with a one-year immutable cache. Unknown routes use `404.html`.

## Languages

English pages at the root are the source. Translated copies live at `/fr`, `/de`, `/id`, `/it`, `/ko`, `/ms`, `/pt` (Brazilian Portuguese), `/ru`, `/es`, and `/tr`, for example `/fr/faq`.

- `i18n/<lang>.json` holds each language's text, keyed by the English string (`i18n/en.json` lists them).
- `npm run build` runs `node scripts/i18n.mjs build` first, which writes the translated pages (git-ignored) and `public/sitemap.xml` with `<lastmod>` dates, then Vite builds everything.
- After editing English text: `npm run i18n:extract`, translate the new keys in each language file, then `npm run i18n:check`.
- `npm run i18n:english` refreshes the hreflang links and language menu in the English pages.

Language settings (paths, hreflang, menu names) are in `scripts/i18n/config.mjs`. Run-time converter text is in `scripts/i18n/ui-strings.mjs` and is passed to `t()` in `src/main.js`.
