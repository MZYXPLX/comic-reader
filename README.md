# Comic Reader (MVP)

Reads a comic one panel and one speech bubble at a time. You open a PDF or page images; the app finds the panels and bubbles on every page, cuts each page into web components (panel art with the lettering erased, plus a cut-out per bubble), and reveals them in reading order.

This MVP exists to judge how good the computer-vision detection is. Everything runs in the browser; nothing is uploaded.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5180 and drop in a PDF, a CBZ or a folder of page images, or paste a link. "Choose a folder of page images" opens a whole folder (subfolders included, in name order); files in it that are not real images, such as failed downloads saved under an image name, are skipped and listed.

## Demo comic

*Try the demo comic* on the start screen opens `public/demo/my-secret-marriage-008-1954.pdf`, a 1954 public-domain romance comic (see `public/demo/README.md`).

## Hosting on Netlify

`netlify.toml` builds with `npm run build` and publishes `dist`. In Netlify, choose *Add new site → Import an existing project*, pick this GitHub repo, and keep the settings it reads from `netlify.toml`.

The hosted site is static, so *Open link* (which needs the local server in `server/`) is hidden there. Everything else runs in the visitor's browser, including the AI panel model.

## Pasting page images

Copy a page image (right-click it, then Copy image) and press Ctrl+V anywhere on the start screen. Each paste adds the next page to a tray, in the order you paste. Pasting several images at once adds them in clipboard order.

- **From a web selection:** if the clipboard holds a copied web page selection or an image link instead of an image, the images are fetched through the local helper.
- **Before reading:** you can reorder or remove pages in the tray.
- **To read:** press "Read N pasted pages". Code is in `src/paste.ts`.

## Opening a link

Paste a link on the start screen and the app does the rest:

- **A web page that shows a comic's pages**, for example a Pepper&Carrot episode:
  - The page opens in a hidden copy of your installed Chrome (or Edge), via Playwright.
  - It scrolls to the bottom so lazy-loaded and script-added images appear.
  - The images that actually loaded are collected in page order. Logos and thumbnails are skipped because they're too small to be pages.
  - If no browser is available, it falls back to reading the page source (`server/render.ts`).
- **A reader that shows one page per web page:** it follows the "next" links on the same site (up to 200 pages).
- **An Internet Archive item** (`archive.org/details/...`):
  - The item's public metadata decides what to download: CBZ first, then PDF, then plain page images.
  - Lending-library (borrow-only) items are refused.
  - A link to a specific file opens that file.
- **A direct link to a PDF, CBZ or image:** it opens like a dropped file.

Bot checks, CAPTCHAs and logins are never worked around. The import stops and says so.

Fetching goes through a small helper in the dev server (`server/fetch-proxy.ts`), because browsers block reading other sites' files. The helper:
- obeys each site's robots.txt;
- waits at least 0.4 s between requests to the same site;
- refuses addresses on your local network;
- caps downloads at 300 MB.

It only runs under `npm run dev` or `npm run preview`. To open a file automatically, put it in `test-comics/` and use `http://localhost:5180/?src=/test-comics/<file>.pdf`.

## Using it

- **Inspect** lists every page with what was found: *Comic*, *Art only* (one panel, no bubbles) or *No comic* (text pages, ads and so on).
  - **Detection** shows panel outlines numbered in reading order, and bubbles numbered `panel.bubble`.
  - **Converted** shows the pieces the reader uses: panels with the bubble text erased. Tick *Show bubbles* to put the cut-out lettering back.
  - **Original** shows the page as rendered.
- **Read** steps through the comic pages: Space or the arrow key moves forward, `Z` toggles zoomed-to-panel and whole-page view, `[` and `]` jump pages, `F` goes fullscreen, and Shift-click goes back.
- **Reading direction** switches between left to right and right to left (manga). Order is recomputed instantly.
- **Panels** picks how panels are found: *AI model* (the default) or *Gutters only*. Changing it analyses the comic again. The choice is remembered.

## How detection works (`src/cv/`)

A fuller description of the whole app, from opening a file to reading, is in [docs/how-it-works.md](docs/how-it-works.md).

1. **Gutters:** estimate the background colour from the page edge (white or black gutters) and flood-fill it inward.
2. **Bubbles:** enclosed light regions whose dark marks look like lettering: similar-sized marks lined up in rows, or columns for vertical manga text. Few-mark candidates must also be near-white.
3. **Panels:** by default a small AI model finds the panel rectangles (see below). With *Gutters only*, or if the model can't load: recursive XY-cut along empty gutter lines, with bubbles masked out so a bubble crossing a gutter doesn't merge two panels. Inside each cell, connected art is split into separate panels, which handles non-straight gutters.
4. **Order:** with the AI model, from the panels' positions; otherwise from the cut tree (rows top to bottom, columns by direction); bubbles are ordered in rows within their panel.

## The AI panel model

`public/models/inkwell-panels.onnx` (12 MB) is the [Inkwell panel detector](https://huggingface.co/cedarrapidsboy/inkwell-panel-models), a YOLOv8-nano model. It runs in the analysis worker with [ONNX Runtime Web](https://onnxruntime.ai/), on the CPU, in about 0.3-0.6 s a page. Nothing leaves the browser. It handles what gutters can't: art crossing gutters, coloured gutters and panels running off the page. It finds no panels on covers and splash pages, which are then read as one picture.

**Licence: AGPL-3.0**, because the model is a fine-tune of Ultralytics YOLOv8. Fine for personal use and testing. Before selling or hosting the app for others, either publish the app's source under AGPL, buy an Ultralytics licence, or replace the model. See `public/models/README.md`.

## Known limits

- Bubbles with no outline, text floating over art, and bubbles open to the gutter are missed.
- Coloured or dark bubbles are missed, since only light bubbles are detected.
- Panels are rectangles when the AI model finds them; slanted panels get their bounding box.
- With *Gutters only*: panels with no border on a white page can split or merge, and pages where art bleeds across panels may come out as one panel.
- Not built yet: the planned Claude pass to fix order and catch missed text, the correction editor, CBR/EPUB, saving, and export.
- Sites that need a login (Digital Comic Museum downloads, for example) can't be fetched by link. Download the file there and drop it in.

## Tests

```bash
npm test                         # detection on synthetic pages with known answers
node scripts/make-test-pdf.mjs   # writes test-comics/sample.pdf (prose + comic pages)
```
