# How Comic Reader works

Comic Reader shows a comic one panel and one speech bubble at a time, the way a guided-view
reader does, but it works on any comic you give it. It does this by looking at each page with
hand-written computer vision:
- It finds the panels and the speech balloons.
- It works out the order a reader would follow.
- It cuts the page into pieces it can show one by one.

There's no AI model and no text recognition (OCR) involved. Everything runs in your browser, and the
pages never leave your computer.

## The short version

1. **Open** a comic: a PDF, a CBZ, page images, a pasted image or a link.
2. **Look at every page** at 1400 px on its long side: find the background, the speech balloons
   and the panels.
3. **Put them in order:** panels row by row, balloons within each panel.
4. **Cut each page into pieces:** every panel's art with the lettering wiped out, plus a
   transparent cut-out of each balloon.
5. **Read:** show the panels and balloons one step at a time, zooming to the current panel.

## 1. Getting the pages in

| You give it | What happens |
|---|---|
| PDF | Each page is drawn with pdf.js. |
| CBZ / ZIP | The images inside are read in filename order. If the file says it's manga (`ComicInfo.xml`), reading direction switches to right to left. |
| Page images, or a whole folder of them | Sorted by filename (a folder includes its subfolders). Files that aren't real images are skipped and listed. |
| Pasted images | Ctrl+V adds each one to a tray in paste order. You can reorder or remove them before reading. |
| A link | A small helper in the dev server fetches it (see below). |

**Opening a link.** Browsers aren't allowed to read files from other websites, so a small
helper built into the local dev server fetches them instead. It handles:
- **Direct links** to a PDF, CBZ or image.
- **Internet Archive items:** it downloads the CBZ, PDF or page images. Borrow-only books are refused.
- **Web pages that show a comic:**
  - The page opens in a hidden copy of your Chrome or Edge.
  - It scrolls down so lazy-loaded images appear.
  - It collects the images that are big enough to be pages.
  - For readers with one page per web page, it follows the "next" links.

The helper is deliberately polite:
- it obeys each site's robots.txt;
- it waits between requests to the same site;
- it refuses local network addresses;
- it caps downloads at 300 MB.

It never gets around logins, bot checks or CAPTCHAs; it stops and says so instead.

**Very tall images** (webtoon-style strips more than 2.2 times taller than wide) are cut into
page-sized pieces first, so they aren't shrunk to nothing. Each cut lands in a blank gap between
panels where possible.

## 2. Finding panels and speech balloons

This is the core of the app (`src/cv/analyze.ts`). It runs in a background worker, so the screen
stays responsive, and takes well under a second per page.

### The background (gutters)

The app samples a thin band around the page edge to learn the gutter colour, white or black.
Starting from the edges, it then fills every connected area of that colour inward. Everything
the fill reaches is gutter; everything else is art or a balloon.

### Speech balloons

A balloon is found by its shape and its lettering:

1. **Light, enclosed areas.** It looks for light regions that don't touch the gutter and aren't
   too big or too small.
2. **Lettering inside.** The dark marks inside must look like text:
   - similar-sized marks lined up in rows, or in columns for vertical manga text;
   - covering neither too little nor too much of the area;
   - no single mark dominating the rest.

   This check is what separates a balloon from a white shirt, a face or a patch of halftone dots.
3. **Extra caution with weak evidence.** If there are only a couple of marks, or the area is
   tinted (skin, sky), the area must also be near-white or the colour of the paper.
4. **Joined balloons are split.** Two balloons connected by a narrow neck become two balloons,
   each with its own lettering, so they can be shown one at a time.

For each balloon the app keeps an exact mask with two parts: the inside, which holds the text,
and a thin ring for the outline. It also keeps the balloon's fill colour, used later to wipe out
the text.

### Panels

**The AI panel model (default).** A small AI model looks at the page, shrunk to 640 px, and
returns a rectangle and a confidence score for each panel (`src/cv/panelModel.ts`). It runs in the
same worker as the rest of the detection, on the CPU, in about half a second a page.

- Boxes scoring under 0.5 are dropped, and of two boxes covering the same panel the better one is
  kept. If no box reaches 0.6 the page is treated as one picture (a cover, a splash page or an
  ad). A weak box lying mostly inside a bigger one is dropped too: it's usually a strip of that
  panel, not an inset (`src/cv/panelBoxes.ts`).
- Each side of a box moves to a straight panel edge nearby, since the model saw a small copy.
- If the boxes leave more than a fifth of the art uncovered, the whole page is added behind them
  as a background panel (a splash with insets), so nothing goes missing.
- Balloons, reading order and the cut-outs work as below, whichever way the panels were found.
- If the model can't load (no network on first use, an old browser), the app uses the gutter
  method and says so in the status line. The *Panels* menu switches between the two.

The model handles what the gutter method can't: art crossing gutters, coloured gutters and
panels running off the page. Its licence is AGPL-3.0 (see `public/models/README.md`).

**The gutter method** (*Gutters only*, or the fallback):

1. **Remove the balloons first.** The balloons are taken out of the picture, so a balloon that
   crosses a gutter doesn't glue two panels together.
2. **Cut along straight gutters.** The page is cut along empty lines that run all the way
   across: into rows, then each row into columns, and so on. These cuts also give the page's
   reading structure.
3. **Split along crooked gutters.** Inside each piece, separate blobs of art become separate
   panels. This handles slanted and wavy gutters and thin slivers where panels nearly touch.
4. **Find insets.** A solid rectangle with its own border inside a larger irregular area (a
   small panel drawn over a splash) becomes its own panel.

**Repairs for dark pages.** On black pages, black areas of the art (night skies, hills,
shadows) look exactly like gutter. Three repairs handle this:
- **Rejoining broken panels.** Pieces are joined back into one panel when the rectangle around
  them has straight panel edges along most of its outline. They're never joined across an edge
  that is even partly straight, because that's a real gutter.
- **Merging art scraps.** Irregular scraps of art that lie close together become one borderless
  panel. A clear stretch of gutter between groups of scraps keeps them as separate panels.
- **Squaring off panels.** A panel whose corner was swallowed by black sky gets its rectangle
  back when three of its sides are known: they either show a straight edge in the image or line
  up with the neighbouring panel's edge.

### What kind of page it is

Each page is labelled:
- **Comic:** has panels, and balloons or several panels.
- **Art only:** a single panel with no balloons, such as a cover or a splash.
- **No comic:** nothing panel-like, such as a text page or an ad.

Pages with no comic are skipped when reading.

## 3. Reading order

Order is worked out from the boxes alone (`src/cv/order.ts`), so switching between left to right
and right to left (manga) is instant and doesn't redo the detection.

- **Panels** follow the cuts from step 2: rows top to bottom, then columns left to right, or
  right to left for manga. Where the gutters were too thin to cut, panels are grouped into rows
  and columns by position instead.
- **Insets come first.** A panel that contains other panels, such as a splash behind insets, is
  read after the panels on top of it. The exception: if the background has a balloon above an
  inset, it is read just before that inset, so a balloon at the top of the page comes first.
- **Balloons** are grouped into rows inside their panel and read top to bottom. Within a row they
  go across in the reading direction.

## 4. Cutting the page into pieces

When a page is about to be read, it's drawn again at a sharper 2400 px, and `src/convert.ts`
makes the pieces:

- **One image per panel**, clipped to the panel's outline. The inside of every balloon in that
  panel is painted over with the balloon's own fill colour, so the lettering disappears.
- **One transparent image per balloon**, holding the original balloon and its outline. Laid on
  top of the panel, it puts the lettering back exactly where it was.

Pieces are kept for the 10 most recent pages and released after that. The next page is prepared
in the background while you read.

## 5. Reading

The page is rebuilt from the pieces as a set of custom web elements (`<comic-page>`,
`<comic-panel>`, `<comic-bubble>`). Each press of Space, a click, or the arrow key pointing in the reading direction (right, or left for manga) moves one step:

1. The next panel appears with its balloons empty. Earlier panels stay visible but dimmed.
2. Each balloon's lettering appears, one at a time, in reading order.
3. After the last balloon, the next panel appears.

In zoom mode the view glides to fit the current panel and its balloons. `Z` switches to the
whole page.

Other keys:
- `[` and `]` jump between pages.
- `F` goes fullscreen.
- Shift-click goes back a step.

An option shows the first balloon together with its panel, instead of showing the panel empty first.

## The Inspect view

Inspect is there to judge the detection. It lists every page with what was found, and shows
three views of each page:
- **Detection:** the panel outlines and balloons, numbered in reading order.
- **Converted:** the pieces the reader uses, with the text wiped out. The cut-outs can be shown
  on top.
- **Original:** the page as it was.

## Testing

`npm test` runs the detection on made-up pages where the right answer is known. These include
grids, manga lettering, splash pages with insets, faces and halftone patches that mustn't count
as balloons, and black pages where the art touches the panel edges. Several tests copy real pages
that once went wrong, so those mistakes can't come back unnoticed.

## Known limits

- **Text that isn't in a light balloon** isn't revealed separately. That includes coloured caption
  boxes (white text on blue), dark balloons, sound effects and narration floating over the art.
  It shows with its panel instead.
- **Balloons open to the gutter**, or with no outline, are missed.
- **AI panels are rectangles.** A slanted or wavy panel gets its bounding box, which can take in
  a corner of its neighbour.
- **Gutter method only:** panels with no border on a white page can split or merge, and art that
  runs across panels can turn several panels into one.
- **Edges hidden in black art:** when a panel edge is pure black against a black gutter and
  nothing lines up with it, a strip of that panel can be left out.
- **Not built yet:** saving, a correction editor, CBR and EPUB, and export.

## Where the code is

| Part | File |
|---|---|
| Opening files, slicing tall strips | `src/source.ts`, `src/slice.ts` |
| Pasting images | `src/paste.ts` |
| Importing from links | `src/remote.ts`, `server/fetch-proxy.ts`, `server/render.ts` |
| Detection | `src/cv/analyze.ts`, `src/cv/label.ts` (runs in `src/cv/worker.ts`) |
| AI panel model | `src/cv/panelModel.ts`, `src/cv/panelBoxes.ts`, `public/models/` |
| Reading order | `src/cv/order.ts` |
| Cutting pages into pieces | `src/convert.ts` |
| Page elements | `src/components.ts` |
| Reader and Inspect views | `src/reader.ts`, `src/inspector.ts`, `src/main.ts` |
| Tests | `tests/` |
