// Page analysis: finds panels, speech bubbles / captions and the reading-order skeleton.
// Pure function of pixels; runs in a worker in the app and in Node for tests.

import { convexHull, dilate, fillHoles, floodFromBorder, label, median, type Comp } from './label';
import type { Analysis, CutNode, PageKind, RawBubble, RawPanel, Rect } from './types';

export interface PageImage {
  w: number;
  h: number;
  gray: Uint8Array;
  rgba?: Uint8ClampedArray | null;
  /**
   * Panel rectangles found by the AI panel model (see panelModel.ts), in page pixels. When given,
   * they replace the panels found from gutters; an empty list means the model sees one picture
   * (a cover, a splash page). Leave out to use the gutter-based panel finder alone.
   */
  modelPanels?: Rect[] | null;
}

export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return g;
}

function percentile(gray: Uint8Array, q: number, step = 7): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < gray.length; i += step) { hist[gray[i]]++; n++; }
  const target = q * n;
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v; }
  return 255;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function analyzePage(img: PageImage): Analysis {
  const t0 = now();
  const { w, h, gray } = img;
  const rgba = img.rgba ?? null;
  const N = w * h;

  // ---- 1. Background / gutter colour, sampled from a thin band around the page edge.
  const band = Math.max(2, Math.round(0.01 * Math.min(w, h)));
  const lightVals: number[] = [];
  const darkVals: number[] = [];
  for (let y = 0; y < h; y += 2) {
    const edgeRow = y < band || y >= h - band;
    for (let x = 0; x < w; x += edgeRow ? 2 : 1) {
      if (!edgeRow && x >= band && x < w - band) { x = w - band - 1; continue; }
      const v = gray[y * w + x];
      if (v >= 180) lightVals.push(v);
      else if (v <= 70) darkVals.push(v);
    }
  }
  const lightPage = lightVals.length >= darkVals.length;
  let bgVal: number;
  if (lightPage) bgVal = lightVals.length ? median(lightVals) : percentile(gray, 0.97);
  else bgVal = median(darkVals);
  const TOL = 35;
  const bgMask = new Uint8Array(N);
  if (lightPage) { const t = bgVal - TOL; for (let i = 0; i < N; i++) bgMask[i] = gray[i] >= t ? 1 : 0; }
  else { const t = bgVal + TOL; for (let i = 0; i < N; i++) bgMask[i] = gray[i] <= t ? 1 : 0; }
  const gutter = floodFromBorder(bgMask, w, h);

  const paper = paperColour(gutter, rgba, gray, bgVal);

  // ---- 2. Bubbles: enclosed light regions that hold text-like marks.
  const bubbles = findBubbles(img, gutter, lightPage ? bgVal : percentile(gray, 0.98), paper, !lightPage);

  // ---- 3. Panels: XY-cut on the ink mask (with bubbles removed so they don't bridge gutters).
  let ink = new Uint8Array(N);
  for (let i = 0; i < N; i++) ink[i] = bgMask[i] ? 0 : 1;
  ink = removeIsolated(ink, w, h);
  for (const b of bubbles) {
    const { x, y, w: bw, h: bh } = b.bbox;
    for (let yy = 0; yy < bh; yy++) for (let xx = 0; xx < bw; xx++) {
      if (b.mask[yy * bw + xx]) ink[(y + yy) * w + (x + xx)] = 0;
    }
  }
  const panels: RawPanel[] = [];
  let tree = xyCut(ink, w, h, panels);
  if (!lightPage) tree = joinPanels(ink, w, panels, tree);
  panelDebug?.({ panels: panels.map((p) => ({ ...p.bbox, fill: p.fill })), tree: JSON.parse(JSON.stringify(tree)) });
  tree = mergeArtScraps(panels, tree, Math.max(w, h));
  if (!lightPage) squareUpPanels(ink, w, panels);

  // ---- 3b. Panels from the AI model, when given. The gutter-based result above still decides
  // whether the page has any comic at all (a page of prose has no panels either way).
  let panelSource: Analysis['panelSource'] = 'gutters';
  if (img.modelPanels && panels.length) {
    const found = panelsFromModel(ink, w, h, img.modelPanels);
    // No panels: the model sees one picture (a cover, a splash page, an ad). Panels that leave much
    // of the art uncovered: the rest is a picture behind them (a splash with insets), and is read
    // after them like any panel that contains others. Either way no art is left out.
    if (!found.length || inkCovered(ink, w, h, found) < 0.8) {
      const t = trimRect(ink, w, { x: 0, y: 0, w, h }) ?? { x: 0, y: 0, w, h };
      found.push({ bbox: t, hull: rectHull(t), fill: 1 });
    }
    panels.length = 0;
    panels.push(...found);
    // Reading order then comes from the panels' positions (orderBoxes), as for any leaf.
    tree = { kind: 'leaf', panels: panels.map((_, i) => i) };
    panelSource = 'model';
  }

  // ---- 4. Assign bubbles to panels.
  if (!panels.length && bubbles.length) {
    // Bubbles but no panel structure: treat the inked area as one panel.
    const t = trimRect(ink, w, { x: 0, y: 0, w, h }) ?? { x: 0, y: 0, w, h };
    panels.push({ bbox: t, hull: rectHull(t) });
    tree = { kind: 'leaf', panels: [0] };
  }
  for (const b of bubbles) b.panel = assignPanel(b, panels);

  let kind: PageKind = 'comic';
  if (!panels.length) kind = 'none';
  else if (!bubbles.length && panels.length === 1) kind = 'art';

  return { width: w, height: h, paper, darkGutters: !lightPage, kind, panels, bubbles, tree, panelSource, ms: Math.round(now() - t0) };
}

function paperColour(gutter: Uint8Array, rgba: Uint8ClampedArray | null, gray: Uint8Array, bg: number): [number, number, number] {
  const r: number[] = [], g: number[] = [], b: number[] = [];
  for (let i = 0; i < gutter.length; i += 13) {
    if (!gutter[i]) continue;
    if (rgba) { r.push(rgba[i * 4]); g.push(rgba[i * 4 + 1]); b.push(rgba[i * 4 + 2]); }
    else { r.push(gray[i]); g.push(gray[i]); b.push(gray[i]); }
  }
  if (!r.length) return [bg, bg, bg];
  return [median(r), median(g), median(b)];
}

function removeIsolated(m: Uint8Array, w: number, h: number): Uint8Array {
  const out = m.slice();
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    if (!m[p]) continue;
    const n = m[p - 1] + m[p + 1] + m[p - w] + m[p + w] + m[p - w - 1] + m[p - w + 1] + m[p + w - 1] + m[p + w + 1];
    if (n < 2) out[p] = 0;
  }
  return out;
}

// ---------------------------------------------------------------- bubbles

/** Optional sink for why bubble candidates were rejected (debugging). */
export let bubbleDebug: { x: number; y: number; w: number; h: number; reason: string }[] | null = null;
export function setBubbleDebug(sink: typeof bubbleDebug) { bubbleDebug = sink; }
let panelDebug: ((d: { panels: (Rect & { fill?: number })[]; tree: CutNode }) => void) | null = null;
/** Debug hook: receives the XY-cut panels and tree before scraps are merged. */
export function setPanelDebug(sink: typeof panelDebug) { panelDebug = sink; }
function findBubbles(img: PageImage, gutter: Uint8Array, paperLight: number, paper: [number, number, number], darkGutters: boolean): RawBubble[] {
  const { w, h, gray } = img;
  const rgba = img.rgba ?? null;
  const N = w * h;
  const L = Math.max(w, h);
  const lightT = Math.min(paperLight - 45, 205);
  const lm = new Uint8Array(N);
  for (let i = 0; i < N; i++) lm[i] = gray[i] >= lightT && !gutter[i] ? 1 : 0;
  const minA = Math.max(60, Math.round(0.0004 * N));
  const maxA = 0.06 * N; // a bubble or caption is never a large share of the page
  const { labels, comps } = label(lm, w, h, false, minA);
  const out: RawBubble[] = [];
  const d = Math.max(2, Math.round(0.004 * L));

  for (const c of comps) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    const why = (reason: string) => bubbleDebug?.push({ x: c.x0, y: c.y0, w: bw, h: bh, reason });
    if (c.area > maxA || c.touchesBorder) { why('size/border'); continue; }
    if (Math.min(bw, bh) < 0.012 * L) { why('small'); continue; }
    // Local mask with 1px padding.
    const lw = bw + 2, lh = bh + 2;
    const local = new Uint8Array(lw * lh);
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
      if (labels[y * w + x] === c.label) local[(y - c.y0 + 1) * lw + (x - c.x0 + 1)] = 1;
    }
    const filled = fillHoles(local, lw, lh);
    let areaF = 0;
    for (let i = 0; i < filled.length; i++) areaF += filled[i];
    if (areaF > maxA) { why('too large'); continue; }
    if (areaF / (bw * bh) < 0.28) { why('not solid ' + (areaF / (bw * bh)).toFixed(2)); continue; }
    const gm = new Uint8Array(lw * lh);
    // Lettering = genuinely dark pixels inside the bubble; grey compression halos around letters are ignored.
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
      const i = y * lw + x;
      if (!filled[i] || local[i]) continue;
      const gx = c.x0 - 1 + x, gy = c.y0 - 1 + y;
      if (gx >= 0 && gy >= 0 && gx < w && gy < h && gray[gy * w + gx] < 140) gm[i] = 1;
    }
    const glyphs = label(gm, lw, lh, true, 4).comps;
    let glyphArea = 0;
    for (const g of glyphs) glyphArea += g.area;
    const inkFrac = glyphArea / areaF;
    if (inkFrac < 0.015 || inkFrac > 0.5) { why('ink ' + inkFrac.toFixed(3)); continue; }
    // Print specks and punctuation dots are not letters; judge the lettering on letter-sized marks only.
    const speck = 0.0045 * L;
    const lettersOnly = glyphs.filter((g) => Math.max(g.x1 - g.x0 + 1, g.y1 - g.y0 + 1) > speck);
    const letters = lettersOnly.length ? lettersOnly : glyphs;
    const tt = textTest(letters, L, letters.reduce((s, g) => s + g.area, 0));
    if (!tt.ok) { why('text test, n=' + letters.length + ' ' + (tt as { why?: string }).why); continue; }
    const fill = fillColour(labels, c, w, rgba, gray);
    const luma = (fill[0] * 77 + fill[1] * 150 + fill[2] * 29) >> 8;
    const sat = Math.max(...fill) - Math.min(...fill);
    const nearWhite = luma >= 225 && sat <= 40;
    // Balloons are unprinted paper; on old yellowed scans that is the paper colour, not white.
    const nearPaper = !darkGutters && Math.hypot(fill[0] - paper[0], fill[1] - paper[1], fill[2] - paper[2]) <= 20;
    if (letters.length <= 2) {
      // Few marks is weak evidence: also demand a near-white, unsaturated interior and a word-sized mark.
      const widest = Math.max(...letters.map((g) => g.x1 - g.x0 + 1));
      if (!nearWhite || widest < 0.25 * bw) { why('few marks'); continue; }
    } else if (letters.length < 12 && !nearWhite && !nearPaper) {
      // A tinted region (skin, sky) holding a handful of marks is a face or a detail, not a balloon.
      why('few marks on a tinted fill');
      continue;
    }

    // Joined balloons become one bubble per lobe. Pieces are split again, so chains of 3+ come apart.
    const splitAll = (mask: Uint8Array, gs: Comp[], depth: number): { mask: Uint8Array; glyphs: number }[] => {
      const parts = splitLobes(mask, lw, lh, gs);
      if (parts.length === 1 || depth >= 4) return parts;
      return parts.flatMap((p) => {
        const inside = gs.filter((g) => p.mask[Math.round((g.y0 + g.y1) / 2) * lw + Math.round((g.x0 + g.x1) / 2)]);
        return splitAll(p.mask, inside, depth + 1);
      });
    };
    const lobes = splitAll(filled, letters, 0);
    // Local (lw x lh, 1px padding) -> page coordinates: page = local + (c.x0 - 1, c.y0 - 1).
    const offX = c.x0 - 1, offY = c.y0 - 1;
    // Same evidence rule per piece: a split-off piece with a few marks on a tinted fill is weak.
    // If every piece is weak the whole thing is art (a face); otherwise weak pieces rejoin the
    // nearest strong piece, so no lettering is left un-erased.
    let pieces = lobes;
    if (lobes.length > 1 && !nearWhite && !nearPaper) {
      const strong = lobes.filter((l) => l.glyphs >= 12);
      const weak = lobes.filter((l) => l.glyphs < 12);
      if (!strong.length) { why('split pieces too weak'); continue; }
      const centre = (mk: Uint8Array) => {
        let sx = 0, sy = 0, n = 0;
        for (let i = 0; i < mk.length; i++) if (mk[i]) { sx += i % lw; sy += (i / lw) | 0; n++; }
        return [sx / n, sy / n];
      };
      const sc = strong.map((l) => centre(l.mask));
      pieces = strong.map((l) => ({ mask: l.mask.slice(), glyphs: l.glyphs }));
      for (const wk of weak) {
        const [cx, cy] = centre(wk.mask);
        let best = 0;
        sc.forEach(([x, y], i) => { if (Math.hypot(x - cx, y - cy) < Math.hypot(sc[best][0] - cx, sc[best][1] - cy)) best = i; });
        for (let i = 0; i < wk.mask.length; i++) if (wk.mask[i]) pieces[best].mask[i] = 1;
        pieces[best].glyphs += wk.glyphs;
      }
    }
    for (const lobe of pieces) {
      let lx0 = lw, ly0 = lh, lx1 = -1, ly1 = -1;
      for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
        if (!lobe.mask[y * lw + x]) continue;
        if (x < lx0) lx0 = x; if (x > lx1) lx1 = x;
        if (y < ly0) ly0 = y; if (y > ly1) ly1 = y;
      }
      // Interior (2) + outline ring (1), in an outer bbox clamped to the page.
      const pw = lx1 - lx0 + 1 + 2 * d, ph = ly1 - ly0 + 1 + 2 * d;
      const padded = new Uint8Array(pw * ph);
      for (let y = ly0; y <= ly1; y++) for (let x = lx0; x <= lx1; x++) {
        if (lobe.mask[y * lw + x]) padded[(y - ly0 + d) * pw + (x - lx0 + d)] = 1;
      }
      const ring = dilate(padded, pw, ph, d);
      const px0 = offX + lx0 - d, py0 = offY + ly0 - d; // page coords of padded[0]
      const ox0 = Math.max(0, px0), oy0 = Math.max(0, py0);
      const ox1 = Math.min(w - 1, px0 + pw - 1), oy1 = Math.min(h - 1, py0 + ph - 1);
      const ow = ox1 - ox0 + 1, oh = oy1 - oy0 + 1;
      const mask = new Uint8Array(ow * oh);
      for (let y = oy0; y <= oy1; y++) for (let x = ox0; x <= ox1; x++) {
        const q = (y - py0) * pw + (x - px0);
        let v = padded[q] ? 2 : ring[q] ? 1 : 0;
        if (v === 1) {
          // The ring must not reach into a sibling lobe, or revealing this one would show the other's text.
          const lx = x - offX, ly = y - offY;
          if (lx >= 0 && ly >= 0 && lx < lw && ly < lh && filled[ly * lw + lx]) v = 0;
        }
        mask[(y - oy0) * ow + (x - ox0)] = v;
      }
      out.push({
        bbox: { x: ox0, y: oy0, w: ow, h: oh },
        mask,
        fill,
        panel: -1,
        glyphs: lobe.glyphs,
        vertical: tt.vertical,
      });
    }
  }
  return out;
}

/**
 * Split a bubble interior into lobes joined by narrow necks. Erodes with growing radius (via a
 * chessboard distance map) until it falls apart into thick pieces, then grows the pieces back over
 * the whole interior. A split is kept only if every lobe is substantial and holds its own lettering.
 * Convex shapes (ordinary balloons) never split.
 */
export function splitLobes(filled: Uint8Array, lw: number, lh: number, glyphs: Comp[]): { mask: Uint8Array; glyphs: number }[] {
  const whole = [{ mask: filled, glyphs: glyphs.length }];
  if (glyphs.length < 4) return whole;
  const n = lw * lh;
  const dist = new Int32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) { dist[i] = filled[i] ? 1 << 20 : 0; total += filled[i]; }
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
    const i = y * lw + x;
    if (!dist[i]) continue;
    let m = dist[i];
    if (x > 0) m = Math.min(m, dist[i - 1] + 1); else m = 1;
    if (y > 0) {
      m = Math.min(m, dist[i - lw] + 1);
      if (x > 0) m = Math.min(m, dist[i - lw - 1] + 1);
      if (x < lw - 1) m = Math.min(m, dist[i - lw + 1] + 1);
    } else m = 1;
    dist[i] = m;
  }
  let maxD = 0;
  for (let y = lh - 1; y >= 0; y--) for (let x = lw - 1; x >= 0; x--) {
    const i = y * lw + x;
    if (!dist[i]) continue;
    let m = dist[i];
    if (x < lw - 1) m = Math.min(m, dist[i + 1] + 1); else m = 1;
    if (y < lh - 1) {
      m = Math.min(m, dist[i + lw] + 1);
      if (x < lw - 1) m = Math.min(m, dist[i + lw + 1] + 1);
      if (x > 0) m = Math.min(m, dist[i + lw - 1] + 1);
    } else m = 1;
    dist[i] = m;
    if (m > maxD) maxD = m;
  }

  const er = new Uint8Array(n);
  for (let r = 2; r < maxD; r++) {
    for (let i = 0; i < n; i++) er[i] = dist[i] > r ? 1 : 0;
    const { labels, comps } = label(er, lw, lh, true, 1);
    // Lobes must be clearly thicker than the neck that was just cut.
    const thick = comps.filter((cp) => {
      let md = 0;
      for (let y = cp.y0; y <= cp.y1; y++) for (let x = cp.x0; x <= cp.x1; x++) {
        const i = y * lw + x;
        if (labels[i] === cp.label && dist[i] > md) md = dist[i];
      }
      return md >= 1.3 * r + 2;
    });
    if (thick.length < 2) continue;

    // Grow the thick pieces back over the interior (geodesic nearest piece).
    const own = new Int32Array(n);
    thick.forEach((cp, k) => {
      for (let y = cp.y0; y <= cp.y1; y++) for (let x = cp.x0; x <= cp.x1; x++) {
        const i = y * lw + x;
        if (labels[i] === cp.label) own[i] = k + 1;
      }
    });
    const lobes = growLobes(filled, lw, lh, own, thick.length, glyphs);
    if (lobes.every((l) => l.area >= 0.12 * total && l.glyphs >= 2)) return lobes;
  }
  return splitByTextBlocks(filled, lw, lh, glyphs, total) ?? whole;
}

/** Grow seed labels in `own` (1..count) over the interior, breadth first; count lettering per lobe. */
function growLobes(filled: Uint8Array, lw: number, lh: number, own: Int32Array, count: number, glyphs: Comp[]) {
  const n = lw * lh;
  let frontier: number[] = [];
  for (let i = 0; i < n; i++) if (own[i]) frontier.push(i);
  while (frontier.length) {
    const next: number[] = [];
    for (const p of frontier) {
      const x = p % lw;
      for (const q of [x > 0 ? p - 1 : -1, x < lw - 1 ? p + 1 : -1, p - lw, p + lw]) {
        if (q < 0 || q >= n || !filled[q] || own[q]) continue;
        own[q] = own[p];
        next.push(q);
      }
    }
    frontier = next;
  }
  const lobes = Array.from({ length: count }, () => ({ mask: new Uint8Array(n), area: 0, glyphs: 0 }));
  for (let i = 0; i < n; i++) if (own[i]) { lobes[own[i] - 1].mask[i] = 1; lobes[own[i] - 1].area++; }
  for (const g of glyphs) {
    const k = own[Math.round((g.y0 + g.y1) / 2) * lw + Math.round((g.x0 + g.x1) / 2)];
    if (k) lobes[k - 1].glyphs++;
  }
  return lobes;
}

/**
 * Overlapping balloons can join without any narrow neck. If the outline is clearly not an oval
 * (area well below its convex hull) and the lettering falls into separate blocks, split the
 * interior between the blocks.
 */
export function splitByTextBlocks(filled: Uint8Array, lw: number, lh: number, glyphs: Comp[], total: number) {
  // Convexity: interior area vs. convex hull area.
  const pts: [number, number][] = [];
  for (let y = 0; y < lh; y++) {
    let mn = -1, mx = -1;
    for (let x = 0; x < lw; x++) if (filled[y * lw + x]) { if (mn < 0) mn = x; mx = x; }
    if (mn >= 0) pts.push([mn, y], [mx + 1, y], [mn, y + 1], [mx + 1, y + 1]);
  }
  const hull = convexHull(pts);
  let hullArea = 0;
  for (let i = 0; i < hull.length; i++) {
    const [x1, y1] = hull[i], [x2, y2] = hull[(i + 1) % hull.length];
    hullArea += x1 * y2 - x2 * y1;
  }
  hullArea = Math.abs(hullArea) / 2;
  if (!hullArea || total / hullArea > 0.88) return null;

  // Lettering -> lines (by vertical centre) -> blocks (split at big vertical gaps or sideways jumps).
  const hs = glyphs.map((g) => g.y1 - g.y0 + 1);
  const lineTol = 0.6 * median(hs) + 1;
  const sorted = glyphs.slice().sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1));
  const lines: Comp[][] = [];
  for (const g of sorted) {
    const cy = (g.y0 + g.y1) / 2;
    const line = lines[lines.length - 1];
    if (line) {
      const lcy = line.reduce((s, q) => s + (q.y0 + q.y1) / 2, 0) / line.length;
      if (Math.abs(cy - lcy) <= lineTol) { line.push(g); continue; }
    }
    lines.push([g]);
  }
  const box = (cs: Comp[]) => ({
    x0: Math.min(...cs.map((c) => c.x0)), x1: Math.max(...cs.map((c) => c.x1)),
    y0: Math.min(...cs.map((c) => c.y0)), y1: Math.max(...cs.map((c) => c.y1)),
  });
  const lineH = median(lines.map((l) => { const b = box(l); return b.y1 - b.y0 + 1; }));
  const blocks: Comp[][] = [];
  for (const line of lines) {
    const block = blocks[blocks.length - 1];
    if (block) {
      const a = box(block), b = box(line);
      const gap = b.y0 - a.y1;
      const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const narrower = Math.min(a.x1 - a.x0, b.x1 - b.x0) + 1;
      if (gap < 1.0 * lineH && overlapX > 0.5 * narrower) { block.push(...line); continue; }
    }
    blocks.push([...line]);
  }
  if (blocks.length < 2 || blocks.some((b) => b.length < 2)) return null;

  // Seed each block with its lettering box, then share out the interior.
  const own = new Int32Array(lw * lh);
  blocks.forEach((b, k) => {
    const r = box(b);
    for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) if (filled[y * lw + x] && !own[y * lw + x]) own[y * lw + x] = k + 1;
  });
  const lobes = growLobes(filled, lw, lh, own, blocks.length, glyphs);
  return lobes.every((l) => l.area >= 0.12 * total && l.glyphs >= 2) ? lobes : null;
}

function fillColour(labels: Int32Array, c: Comp, w: number, rgba: Uint8ClampedArray | null, gray: Uint8Array): [number, number, number] {
  const r: number[] = [], g: number[] = [], b: number[] = [];
  const step = Math.max(1, Math.floor(c.area / 400));
  let k = 0;
  for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
    const p = y * w + x;
    if (labels[p] !== c.label || k++ % step) continue;
    if (rgba) { r.push(rgba[p * 4]); g.push(rgba[p * 4 + 1]); b.push(rgba[p * 4 + 2]); }
    else { r.push(gray[p]); g.push(gray[p]); b.push(gray[p]); }
  }
  return [median(r), median(g), median(b)];
}

/** Do these dark marks look like lettering? Horizontal rows or vertical columns of similar-sized marks. */
export function textTest(g: Comp[], L: number, total: number): { ok: boolean; vertical: boolean; why?: string } {
  const no: { ok: boolean; vertical: boolean; why?: string } = { ok: false, vertical: false };
  const fail = (why: string) => ({ ...no, why });
  const n = g.length;
  if (n === 0) return fail('no marks');
  const widths = g.map((c) => c.x1 - c.x0 + 1);
  const heights = g.map((c) => c.y1 - c.y0 + 1);
  if (n === 1) {
    // A single merged word blob, e.g. "WHAT?!" at low resolution.
    const ar = widths[0] / heights[0];
    const ok = heights[0] >= 0.006 * L && heights[0] <= 0.03 * L && ar >= 1.5 && ar <= 12;
    return { ok, vertical: false, why: ok ? undefined : 'single mark' };
  }
  const small = g.map((_, i) => Math.min(widths[i], heights[i]));
  const m = median(small);
  if (m < 0.0025 * L || m > 0.03 * L) return fail('mark size ' + m);
  if (small.filter((s) => s > 3 * m).length > 0.2 * n) return fail('big marks');
  let maxArea = 0;
  for (const c of g) maxArea = Math.max(maxArea, c.area);
  const dominantLimit = n >= 8 ? 0.4 : n >= 4 ? 0.55 : 0.75; // short text: one long dash or word can be most of the ink
  if (maxArea > dominantLimit * total) return fail('dominant mark ' + (maxArea / total).toFixed(2));
  const fracH = alignFraction(g.map((c) => (c.y0 + c.y1) / 2), heights);
  const fracV = alignFraction(g.map((c) => (c.x0 + c.x1) / 2), widths);
  if (Math.max(fracH, fracV) < 0.6) return fail('alignment ' + Math.max(fracH, fracV).toFixed(2));
  const vertical = verticalNeighbours(g) > 0.6;
  // Letter size across the line (height for rows, width for columns). Shading strokes and halftone
  // dots line up too, but they are far smaller than lettering.
  const size = vertical ? widths : heights;
  const ms = median(size);
  if (ms < 0.005 * L) return fail('marks too small for lettering');
  if (n >= 4) {
    // Lettering is uniform: most marks share one letter size and sit in rows (or columns) of several.
    // Hair, faces and shading produce marks of every size, scattered rather than lined up.
    const consistent = size.filter((s) => s >= 0.6 * ms && s <= 1.5 * ms).length / n;
    const centres = g.map((c) => (vertical ? (c.x0 + c.x1) / 2 : (c.y0 + c.y1) / 2));
    // Manga columns are often only one or two characters long, so pairs count there.
    const inRows = lineShare(centres, ms, !vertical && n >= 10 ? 3 : 2);
    // Italic lettering and punctuation lower size uniformity, so very regular rows earn some slack.
    const uniform = consistent >= 0.5 || (consistent >= 0.4 && inRows >= 0.9);
    // Very uniform letter sizes earn slack on rows (narrow balloons of one or two words per line).
    const rowsOk = inRows >= 0.75 || (consistent >= 0.7 && inRows >= 0.6);
    if (!uniform || !rowsOk) return fail(`not uniform lettering (sizes ${consistent.toFixed(2)}, rows ${inRows.toFixed(2)})`);
  }
  return { ok: true, vertical };
}

/** Share of marks on a common line (centres within half a letter) with at least `minLine` marks. */
function lineShare(centres: number[], letter: number, minLine: number): number {
  const tol = 0.5 * letter + 1;
  const s = centres.slice().sort((a, b) => a - b);
  let inLines = 0, start = 0;
  for (let k = 1; k <= s.length; k++) {
    if (k === s.length || s[k] - s[k - 1] > tol) {
      if (k - start >= minLine) inLines += k - start;
      start = k;
    }
  }
  return inLines / s.length;
}

/** Share of marks whose nearest neighbour sits above or below them (vertical lettering) rather than beside. */
function verticalNeighbours(g: Comp[]): number {
  const cs = g.map((c) => [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2]);
  let vert = 0;
  for (let i = 0; i < cs.length; i++) {
    let best = Infinity, bdx = 0, bdy = 0;
    for (let j = 0; j < cs.length; j++) {
      if (i === j) continue;
      const dx = Math.abs(cs[i][0] - cs[j][0]), dy = Math.abs(cs[i][1] - cs[j][1]);
      const d = dx * dx + dy * dy;
      if (d < best) { best = d; bdx = dx; bdy = dy; }
    }
    if (bdy > bdx) vert++;
  }
  return vert / cs.length;
}

/** Share of marks that sit on a common line (centre within half a mark size) with at least one other mark. */
function alignFraction(centers: number[], sizes: number[]): number {
  const tol = 0.5 * median(sizes) + 1;
  const idx = centers.map((_, i) => i).sort((a, b) => centers[a] - centers[b]);
  let inLines = 0;
  let start = 0;
  for (let k = 1; k <= idx.length; k++) {
    if (k === idx.length || centers[idx[k]] - centers[idx[k - 1]] > tol) {
      const size = k - start;
      if (size >= 2) inLines += size;
      start = k;
    }
  }
  return inLines / centers.length;
}

// ---------------------------------------------------------------- panels

function counts(ink: Uint8Array, w: number, r: Rect, axis: 'rows' | 'cols'): Int32Array {
  const out = new Int32Array(axis === 'rows' ? r.h : r.w);
  for (let y = 0; y < r.h; y++) {
    const row = (r.y + y) * w + r.x;
    for (let x = 0; x < r.w; x++) {
      if (ink[row + x]) { if (axis === 'rows') out[y]++; else out[x]++; }
    }
  }
  return out;
}

function trimRect(ink: Uint8Array, w: number, r: Rect): Rect | null {
  const rows = counts(ink, w, r, 'rows');
  const tolR = 1 + Math.floor(0.0025 * r.w);
  let top = -1, bottom = -1;
  for (let y = 0; y < r.h; y++) if (rows[y] > tolR) { if (top < 0) top = y; bottom = y; }
  if (top < 0) return null;
  const mid: Rect = { x: r.x, y: r.y + top, w: r.w, h: bottom - top + 1 };
  const cols = counts(ink, w, mid, 'cols');
  const tolC = 1 + Math.floor(0.0025 * mid.h);
  let left = -1, right = -1;
  for (let x = 0; x < r.w; x++) if (cols[x] > tolC) { if (left < 0) left = x; right = x; }
  if (left < 0) return null;
  return { x: r.x + left, y: mid.y, w: right - left + 1, h: mid.h };
}

/** Split [0,len) at runs of empty lines (count <= tol) at least minGap long. */
function segments(c: Int32Array, tol: number, minGap: number): [number, number][] {
  const segs: [number, number][] = [];
  let segStart = 0;
  let runStart = -1;
  for (let i = 0; i <= c.length; i++) {
    const empty = i < c.length && c[i] <= tol;
    if (empty) { if (runStart < 0) runStart = i; continue; }
    if (runStart >= 0) {
      if (i - runStart >= minGap && runStart > segStart) { segs.push([segStart, runStart]); segStart = i; }
      runStart = -1;
    }
  }
  segs.push([segStart, c.length]);
  return segs;
}

function xyCut(ink: Uint8Array, w: number, h: number, panels: RawPanel[]): CutNode {
  const L = Math.max(w, h);
  const minGap = 2; // gutters can be only ~3px wide at analysis size
  const minDim = Math.round(0.03 * L);
  const minPanelArea = 0.006 * w * h;

  const cut = (r: Rect, depth: number): CutNode | null => {
    const t = trimRect(ink, w, r);
    if (!t || t.w < minDim || t.h < minDim) return null;
    if (depth < 16) {
      for (const axis of ['rows', 'cols'] as const) {
        const c = counts(ink, w, t, axis);
        const tol = 1 + Math.floor(0.0025 * (axis === 'rows' ? t.w : t.h));
        const segs = segments(c, tol, minGap);
        if (segs.length < 2) continue;
        const children = segs
          .map(([a, b]) => cut(axis === 'rows' ? { x: t.x, y: t.y + a, w: t.w, h: b - a } : { x: t.x + a, y: t.y, w: b - a, h: t.h }, depth + 1))
          .filter((n): n is CutNode => n !== null);
        if (!children.length) return null;
        if (children.length === 1) return children[0];
        return { kind: axis, children };
      }
    }
    const idx = leafPanels(ink, w, t, minPanelArea, minDim, panels);
    return idx.length ? { kind: 'leaf', panels: idx } : null;
  };

  return cut({ x: 0, y: 0, w, h }, 0) ?? { kind: 'leaf', panels: [] };
}

/** Inside a leaf rectangle, split into panels along non-straight gutters (connected ink + enclosed areas). */
function leafPanels(ink: Uint8Array, w: number, t: Rect, minArea: number, minDim: number, panels: RawPanel[]): number[] {
  const local = new Uint8Array(t.w * t.h);
  for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) local[y * t.w + x] = ink[(t.y + y) * w + t.x + x];
  const inner = fillHoles(local, t.w, t.h);
  const { labels, comps } = splitThinBridges(inner, t.w, t.h, Math.max(1, Math.round(0.0015 * Math.max(t.w, t.h, 1000))), minArea);
  interface Cand { x0: number; y0: number; x1: number; y1: number; pts: [number, number][]; area: number }
  let cands: Cand[] = [];
  for (const c of comps) {
    if (c.x1 - c.x0 + 1 < minDim || c.y1 - c.y0 + 1 < minDim) continue;
    const pts: [number, number][] = [];
    for (let y = c.y0; y <= c.y1; y++) {
      let mn = -1, mx = -1;
      for (let x = c.x0; x <= c.x1; x++) if (labels[y * t.w + x] === c.label) { if (mn < 0) mn = x; mx = x; }
      if (mn >= 0) { pts.push([t.x + mn, t.y + y]); pts.push([t.x + mx + 1, t.y + y + 1]); pts.push([t.x + mn, t.y + y + 1]); pts.push([t.x + mx + 1, t.y + y]); }
    }
    cands.push({ x0: t.x + c.x0, y0: t.y + c.y0, x1: t.x + c.x1, y1: t.y + c.y1, pts, area: c.area });
  }
  // Merge candidates whose boxes mostly overlap (art split into pieces).
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) {
      const a = cands[i], b = cands[j];
      const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
      const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 1;
      if (ix <= 0 || iy <= 0) continue;
      const areaA = (a.x1 - a.x0 + 1) * (a.y1 - a.y0 + 1), areaB = (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1);
      if (ix * iy > 0.5 * Math.min(areaA, areaB)) {
        cands[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), pts: a.pts.concat(b.pts), area: a.area + b.area };
        cands.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  cands = cands.filter(Boolean);

  // Inset panels drawn over a splash: inside a large irregular region, solid rectangles that are
  // separated from the art around them by a border line (so they form their own ink component).
  // A rectangle that mostly belongs to another candidate is that panel, not an inset.
  const insets: Cand[] = [];
  const within = (b: Box, c: Box) => {
    const ix = Math.min(b.x1, c.x1) - Math.max(b.x0, c.x0) + 1, iy = Math.min(b.y1, c.y1) - Math.max(b.y0, c.y0) + 1;
    return ix > 0 && iy > 0 ? (ix * iy) / ((b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1)) : 0;
  };
  for (const c of cands) {
    const cw = c.x1 - c.x0 + 1, ch = c.y1 - c.y0 + 1;
    if (c.area / (cw * ch) >= 0.85 || cw * ch < 4 * minArea) continue;
    const ox = c.x0 - t.x, oy = c.y0 - t.y;
    const sub = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) sub[y * cw + x] = local[(oy + y) * t.w + ox + x];
    const { labels: sl, comps: sc } = label(sub, cw, ch, false, minArea);
    for (const k of sc) {
      const kw = k.x1 - k.x0 + 1, kh = k.y1 - k.y0 + 1;
      if (kw < minDim || kh < minDim || kw * kh > 0.6 * cw * ch) continue;
      const own = new Uint8Array((kw + 2) * (kh + 2));
      for (let y = 0; y < kh; y++) for (let x = 0; x < kw; x++) if (sl[(k.y0 + y) * cw + k.x0 + x] === k.label) own[(y + 1) * (kw + 2) + x + 1] = 1;
      let solid = 0;
      for (const v of fillHoles(own, kw + 2, kh + 2)) solid += v;
      if (solid / (kw * kh) < 0.9) continue;
      const x0 = c.x0 + k.x0, y0 = c.y0 + k.y0, x1 = x0 + kw - 1, y1 = y0 + kh - 1;
      if (cands.some((o) => o !== c && within({ x0, y0, x1, y1 }, o) > 0.5)) continue;
      insets.push({ x0, y0, x1, y1, area: solid, pts: [[x0, y0], [x1 + 1, y0], [x1 + 1, y1 + 1], [x0, y1 + 1]] });
    }
  }
  cands.push(...insets);
  const out: number[] = [];
  for (const c of cands) {
    out.push(panels.length);
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    panels.push({ bbox: { x: c.x0, y: c.y0, w: bw, h: bh }, hull: convexHull(c.pts), fill: Math.min(1, c.area / (bw * bh)) });
  }
  return out;
}

/**
 * Dark pages only: rejoin panels that fell apart because black art touching their edges looks
 * like gutter (see joinAlongEdges). Runs over the whole page, since a band of black art can line
 * up with a real gutter elsewhere and get cut right across. Joins change the page's structure, so
 * the reading order is then taken from the panels' positions.
 */
function joinPanels(ink: Uint8Array, w: number, panels: RawPanel[], tree: CutNode): CutNode {
  const cands = panels.map((p) => ({
    x0: p.bbox.x, y0: p.bbox.y, x1: p.bbox.x + p.bbox.w - 1, y1: p.bbox.y + p.bbox.h - 1,
    pts: p.hull, area: (p.fill ?? 1) * p.bbox.w * p.bbox.h, rect: false, src: p,
  }));
  const joined = joinAlongEdges(ink, w, cands);
  if (joined.length === cands.length) return tree;
  panels.length = 0;
  for (const c of joined) {
    panels.push(c.rect ? { bbox: { x: c.x0, y: c.y0, w: c.x1 - c.x0 + 1, h: c.y1 - c.y0 + 1 }, hull: convexHull(c.pts), fill: 1 } : c.src);
  }
  return { kind: 'leaf', panels: panels.map((_, i) => i) };
}

interface Box { x0: number; y0: number; x1: number; y1: number }
type Side = 'top' | 'bottom' | 'left' | 'right';

/**
 * Share of one side of a box that looks like a panel edge: ink just inside the line, background
 * just outside. `pos` moves the line (a row for top/bottom, a column for left/right).
 */
function sideSupport(ink: Uint8Array, w: number, b: Box, side: Side, pos?: number): number {
  const h = ink.length / w;
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x] === 1;
  const horizontal = side === 'top' || side === 'bottom';
  const line = pos ?? (side === 'top' ? b.y0 : side === 'bottom' ? b.y1 : side === 'left' ? b.x0 : b.x1);
  const inward = side === 'top' || side === 'left' ? 1 : -1;
  const [from, to] = horizontal ? [b.x0, b.x1] : [b.y0, b.y1];
  let hits = 0;
  for (let t = from; t <= to; t++) {
    let inside = false, outside = true;
    for (let k = 0; k < 3; k++) {
      const d = line + inward * k;
      if (horizontal ? at(t, d) : at(d, t)) inside = true;
      const e = line - inward * (k + 1);
      if (horizontal ? at(t, e) : at(e, t)) outside = false;
    }
    if (inside && outside) hits++;
  }
  return hits / Math.max(1, to - from + 1);
}

function boxSupport(ink: Uint8Array, w: number, b: Box): number {
  const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
  const s = (side: Side) => sideSupport(ink, w, b, side);
  return ((s('top') + s('bottom')) * bw + (s('left') + s('right')) * bh) / (2 * (bw + bh));
}

/** Move each side of a box to the nearby line that looks most like a panel edge. */
function snapBox(ink: Uint8Array, w: number, b: Box, reach: number): Box {
  const h = ink.length / w;
  const out = { ...b };
  for (const side of ['top', 'bottom', 'left', 'right'] as const) {
    const key = side === 'top' ? 'y0' : side === 'bottom' ? 'y1' : side === 'left' ? 'x0' : 'x1';
    const limit = side === 'top' || side === 'bottom' ? h - 1 : w - 1;
    let best = out[key], bestS = sideSupport(ink, w, out, side);
    // The picture's own border only counts if the box already reaches it (a full-bleed panel);
    // otherwise any stray line of pixels at the border would look like a perfect edge.
    const lo = b[key] <= 1 ? 0 : 2, hi = b[key] >= limit - 1 ? limit : limit - 2;
    for (let p = Math.max(lo, b[key] - reach); p <= Math.min(hi, b[key] + reach); p++) {
      const s = sideSupport(ink, w, out, side, p);
      if (s > bestS + 0.02) { best = p; bestS = s; }
    }
    if (bestS >= 0.5) out[key] = best;
  }
  return out;
}

/**
 * Rejoin pieces of one panel. On dark pages, black areas of the art (hills, night sky, shadows)
 * that touch the panel's edge look just like gutter, so a panel falls apart into pieces. Two
 * nearby pieces are joined when neither of the sides facing each other is a straight panel edge,
 * and the rectangle around both has panel edges along most of its outline. The joined panel is
 * that whole rectangle.
 */
function joinAlongEdges<C extends Box & { pts: [number, number][]; area: number; rect?: boolean }>(ink: Uint8Array, w: number, cands: C[]): C[] {
  const h = ink.length / w;
  const L = Math.max(w, h);
  // Black bands inside a panel (a ridge of hills, a night sky) can be wide; real gutters between
  // separate panels are protected by the straight-edge test, not by the gap size.
  const gapMax = 0.08 * L, reach = Math.round(0.04 * L);
  const area = (b: Box) => (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1);
  const overlap = (a: Box, b: Box) => {
    const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1, iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 1;
    return ix > 0 && iy > 0 ? ix * iy : 0;
  };
  const list = cands.slice();
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      // A joined panel is final: letting it join again lets its strong outer edges carry the
      // score for swallowing neighbouring panels one after another.
      if (a.rect || b.rect) continue;
      const gapX = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1), gapY = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
      if (gapX > gapMax || gapY > gapMax || (gapX > 0 && gapY > 0)) continue;
      // The sides facing each other: a straight edge on either one means a real gutter between them.
      let facing: number;
      if (gapY >= gapX) {
        const [up, dn] = a.y0 <= b.y0 ? [a, b] : [b, a];
        facing = Math.max(sideSupport(ink, w, up, 'bottom'), sideSupport(ink, w, dn, 'top'));
      } else {
        const [lt, rt] = a.x0 <= b.x0 ? [a, b] : [b, a];
        facing = Math.max(sideSupport(ink, w, lt, 'right'), sideSupport(ink, w, rt, 'left'));
      }
      if (facing >= 0.3) continue;
      const u = snapBox(ink, w, { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }, reach);
      // Never cut through another panel: pieces mostly inside are picked up later, partial overlap blocks.
      if (list.some((c, k) => k !== i && k !== j && overlap(c, u) > 0.15 * area(c) && overlap(c, u) < 0.8 * area(c))) continue;
      if (boxSupport(ink, w, u) < 0.6) continue;
      // Other pieces of the same panel that now lie inside it are absorbed, unless they are
      // straight-edged panels in their own right (insets).
      let total = a.area + b.area;
      const absorbed = new Set([j]);
      list.forEach((c, k) => {
        if (k === i || k === j || overlap(c, u) < 0.8 * area(c) || boxSupport(ink, w, c) >= 0.6) return;
        absorbed.add(k);
        total += c.area;
      });
      list[i] = { ...a, ...u, area: total, rect: true, pts: [[u.x0, u.y0], [u.x1 + 1, u.y0], [u.x1 + 1, u.y1 + 1], [u.x0, u.y1 + 1]] };
      for (const k of [...absorbed].sort((p, q) => q - p)) list.splice(k, 1);
      changed = true;
      break outer;
    }
  }
  return list;
}

/**
 * Label `mask` after cutting bridges thinner than 2r (erode by r, label, then grow labels back
 * through the original mask), so panels touching through a grey sliver of gutter come apart.
 */
function splitThinBridges(mask: Uint8Array, w: number, h: number, r: number, minArea: number): { labels: Int32Array; comps: Comp[] } {
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inv[i] = mask[i] ? 0 : 1;
  const grown = dilate(inv, w, h, r);
  const eroded = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) eroded[i] = mask[i] && !grown[i] ? 1 : 0;
  const { labels, comps } = label(eroded, w, h, true, 0);
  // Drop tiny fragments, then grow surviving labels back into the original mask (breadth first).
  const keep = new Set(comps.filter((c) => c.area >= minArea * 0.5).map((c) => c.label));
  let frontier: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (labels[i] && !keep.has(labels[i])) labels[i] = 0;
    else if (labels[i]) frontier.push(i);
  }
  for (let step = 0; step <= r + 1 && frontier.length; step++) {
    const next: number[] = [];
    for (const p of frontier) {
      const x = p % w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of nb) {
        if (q < 0 || q >= w * h || !mask[q] || labels[q]) continue;
        labels[q] = labels[p];
        next.push(q);
      }
    }
    frontier = next;
  }
  const stats = new Map<number, Comp>();
  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (!l) continue;
    const x = i % w, y = (i - x) / w;
    let c = stats.get(l);
    if (!c) { c = { label: l, area: 0, x0: x, y0: y, x1: x, y1: y, touchesBorder: false }; stats.set(l, c); }
    c.area++;
    if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x;
    if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
  }
  return { labels, comps: [...stats.values()].filter((c) => c.area >= minArea) };
}

/**
 * Real panels are (nearly) rectangular blocks. On full-bleed splash pages, especially dark ones,
 * the art itself falls apart into irregular scraps that are not panels. Scraps lying inside a real
 * panel belong to it; the other scraps are merged into one background panel (the splash), which is
 * read after the inset panels on top of it.
 *
 * Merging happens within one XY-cut leaf at a time: scraps on either side of a clean gutter are
 * different panels (e.g. borderless panels bleeding into a black page), never one splash.
 */
function mergeArtScraps(panels: RawPanel[], tree: CutNode, L: number): CutNode {
  const isScrap = (p: RawPanel) => (p.fill ?? 1) < 0.55;
  const gapMax = 0.03 * L;
  const inside = (a: Rect, b: Rect) => {
    const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return ix > 0 && iy > 0 && (ix * iy) / (a.w * a.h) > 0.8;
  };
  const out: RawPanel[] = [];
  const walk = (n: CutNode): CutNode => {
    if (n.kind !== 'leaf') return { kind: n.kind, children: n.children.map(walk) };
    const own = n.panels.map((i) => panels[i]);
    const scraps = own.filter(isScrap);
    let keep = own;
    if (scraps.length >= 2) {
      const real = own.filter((p) => !isScrap(p));
      const loose = scraps.filter((s) => !real.some((r) => inside(s.bbox, r.bbox)));
      keep = real.slice();
      // Scraps lying close together are one panel; a clear stretch of gutter between groups of
      // scraps means separate borderless panels (e.g. a dark panel above a splash strip).
      for (const group of clusters(loose, gapMax)) {
        const x0 = Math.min(...group.map((p) => p.bbox.x)), y0 = Math.min(...group.map((p) => p.bbox.y));
        const x1 = Math.max(...group.map((p) => p.bbox.x + p.bbox.w)), y1 = Math.max(...group.map((p) => p.bbox.y + p.bbox.h));
        keep.push({ bbox: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, hull: convexHull(group.flatMap((p) => p.hull)), fill: group.length > 1 ? 1 : group[0].fill });
      }
    }
    // Order within the leaf comes from geometry (insets before the panel that contains them).
    return { kind: 'leaf', panels: keep.map((p) => out.push(p) - 1) };
  };
  const next = walk(tree);
  panels.length = 0;
  panels.push(...out);
  return next;
}

/** Group panels whose boxes come within `gap` of each other (single linkage). */
function clusters(items: RawPanel[], gap: number): RawPanel[][] {
  const near = (a: Rect, b: Rect) =>
    Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w) <= gap && Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h) <= gap;
  const group = items.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    if (near(items[i].bbox, items[j].bbox)) group[find(i)] = find(j);
  }
  const out = new Map<number, RawPanel[]>();
  items.forEach((p, i) => { const r = find(i); out.set(r, [...(out.get(r) ?? []), p]); });
  return [...out.values()];
}

/**
 * Dark pages only: a panel whose art is black along part of its edge (a night sky, a shadow)
 * loses that corner to the gutter, so its outline comes out slanted. Such a panel becomes a
 * rectangle when its outline already covers most of the rectangle and three of its sides are
 * known: at least two show a straight panel edge in the pixels, and a side that is too dark to
 * see may instead line up with the same edge of the panel next to it (panels in a column share
 * their left and right edges, panels in a row their top and bottom), moving out to meet it.
 * Irregular borderless panels have no straight sides and keep their shape; a rectangle that
 * would reach into a neighbouring panel (a panel with a diagonal border) is not used.
 */
function squareUpPanels(ink: Uint8Array, w: number, panels: RawPanel[]) {
  const L = Math.max(w, ink.length / w);
  const reach = Math.round(0.05 * L), gapMax = 0.08 * L;
  const boxes = panels.map((p): Box => ({ x0: p.bbox.x, y0: p.bbox.y, x1: p.bbox.x + p.bbox.w - 1, y1: p.bbox.y + p.bbox.h - 1 }));
  const overlap = (a: Box, b: Box) => {
    const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1, iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 1;
    return ix > 0 && iy > 0 ? ix * iy : 0;
  };
  const area = (b: Box) => (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1);
  const span = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) + 1;
  panels.forEach((p, i) => {
    const hullArea = polygonArea(p.hull);
    if (hullArea >= 0.97 * area(boxes[i])) return; // already a rectangle
    const s = snapBox(ink, w, boxes[i], Math.round(0.02 * L));
    if (hullArea < 0.7 * area(s)) return;
    const out = { ...s };
    let straight = 0, aligned = 0;
    for (const side of ['top', 'bottom', 'left', 'right'] as const) {
      if (sideSupport(ink, w, s, side) >= 0.4) { straight++; continue; }
      const vertical = side === 'left' || side === 'right';
      const key = side === 'top' ? 'y0' : side === 'bottom' ? 'y1' : side === 'left' ? 'x0' : 'x1';
      const outward = side === 'top' || side === 'left' ? -1 : 1;
      let best: number | null = null;
      boxes.forEach((n, k) => {
        if (k === i) return;
        // Neighbours stacked above/below (for left and right sides) or side by side (for top and bottom).
        const shared = vertical ? span(n.x0, n.x1, s.x0, s.x1) : span(n.y0, n.y1, s.y0, s.y1);
        const minLen = vertical ? Math.min(n.x1 - n.x0, s.x1 - s.x0) : Math.min(n.y1 - n.y0, s.y1 - s.y0);
        const gap = vertical ? Math.max(n.y0, s.y0) - Math.min(n.y1, s.y1) : Math.max(n.x0, s.x0) - Math.min(n.x1, s.x1);
        if (shared < 0.5 * minLen || gap < 0 || gap > gapMax) return;
        const move = (n[key] - s[key]) * outward; // > 0: the neighbour's edge lies further out
        if (move >= -3 && move <= reach && (best === null || Math.abs(n[key] - s[key]) < Math.abs(best - s[key]))) best = n[key];
      });
      if (best === null) continue;
      aligned++;
      if ((best - s[key]) * outward > 0) out[key] = best;
    }
    if (straight < 2 || straight + aligned < 3) return;
    // Insets lie inside their panel; any other overlap means the rectangle crosses into a neighbour.
    if (boxes.some((o, k) => k !== i && overlap(o, out) > 0.02 * Math.min(area(o), area(out)) && overlap(o, out) < 0.9 * area(o))) return;
    const r = { x: out.x0, y: out.y0, w: out.x1 - out.x0 + 1, h: out.y1 - out.y0 + 1 };
    panels[i] = { ...p, bbox: r, hull: rectHull(r) };
    boxes[i] = out;
  });
}

/**
 * Turn the AI model's panel rectangles into panels. The model works on a 640 px copy of the page,
 * so its edges can be a few pixels off; each side moves to a nearby straight panel edge when
 * there is one. Specks smaller than a panel can be are dropped.
 */
function panelsFromModel(ink: Uint8Array, w: number, h: number, rects: Rect[]): RawPanel[] {
  const L = Math.max(w, h);
  const minDim = Math.round(0.03 * L), minArea = 0.006 * w * h;
  const out: RawPanel[] = [];
  for (const r of rects) {
    const x0 = Math.max(0, Math.round(r.x)), y0 = Math.max(0, Math.round(r.y));
    const x1 = Math.min(w - 1, Math.round(r.x + r.w) - 1), y1 = Math.min(h - 1, Math.round(r.y + r.h) - 1);
    if (x1 - x0 + 1 < minDim || y1 - y0 + 1 < minDim || (x1 - x0 + 1) * (y1 - y0 + 1) < minArea) continue;
    const s = snapBox(ink, w, { x0, y0, x1, y1 }, Math.round(0.01 * L));
    const bbox = { x: s.x0, y: s.y0, w: s.x1 - s.x0 + 1, h: s.y1 - s.y0 + 1 };
    out.push({ bbox, hull: rectHull(bbox), fill: 1 });
  }
  return out;
}

/** Share of the page's ink that lies inside at least one of the panels. */
function inkCovered(ink: Uint8Array, w: number, h: number, panels: RawPanel[]): number {
  const covered = new Uint8Array(w * h);
  for (const { bbox: b } of panels) {
    for (let y = b.y; y < Math.min(h, b.y + b.h); y++) covered.fill(1, y * w + b.x, y * w + Math.min(w, b.x + b.w));
  }
  let total = 0, inside = 0;
  for (let i = 0; i < w * h; i++) if (ink[i]) { total++; if (covered[i]) inside++; }
  return total ? inside / total : 1;
}

function polygonArea(pts: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

function rectHull(r: Rect): [number, number][] {
  return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
}

function assignPanel(b: RawBubble, panels: RawPanel[]): number {
  // Most of the bubble inside wins; near-ties go to the smaller panel (an inset over a splash).
  let best = -1, bestFrac = 0, bestSize = Infinity;
  const r = b.bbox;
  for (let i = 0; i < panels.length; i++) {
    const p = panels[i].bbox;
    const ix = Math.min(r.x + r.w, p.x + p.w) - Math.max(r.x, p.x);
    const iy = Math.min(r.y + r.h, p.y + p.h) - Math.max(r.y, p.y);
    if (ix <= 0 || iy <= 0) continue;
    const frac = (ix * iy) / (r.w * r.h), size = p.w * p.h;
    if (frac > bestFrac + 0.05 || (frac > bestFrac - 0.05 && size < bestSize)) { best = i; bestFrac = Math.max(frac, bestFrac); bestSize = size; }
  }
  if (best >= 0) return best;
  let bestD = Infinity;
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  for (let i = 0; i < panels.length; i++) {
    const p = panels[i].bbox;
    const dx = Math.max(p.x - cx, 0, cx - (p.x + p.w));
    const dy = Math.max(p.y - cy, 0, cy - (p.y + p.h));
    const dd = dx * dx + dy * dy;
    if (dd < bestD) { bestD = dd; best = i; }
  }
  return best;
}
