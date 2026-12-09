import type { Analysis, CutNode, Direction, OrderedPanel, Rect } from './types';

/** Reading order for a page. Direction-dependent, but needs no pixels, so it can be recomputed instantly. */
export function orderPage(a: Analysis, dir: Direction): OrderedPanel[] {
  const order: number[] = [];
  const walk = (n: CutNode) => {
    if (n.kind === 'rows') n.children.forEach(walk);
    else if (n.kind === 'cols') (dir === 'ltr' ? n.children : n.children.slice().reverse()).forEach(walk);
    else order.push(...orderBoxes(n.panels.map((i) => ({ i, r: a.panels[i].bbox })), dir, 0.012 * Math.max(a.width, a.height)));
  };
  walk(a.tree);
  placeBackgrounds(a, order);
  return order.map((index) => ({
    index,
    bubbles: sortByRows(
      a.bubbles.map((b, i) => ({ i, r: b.bbox, p: b.panel })).filter((b) => b.p === index),
      dir,
    ),
  }));
}

/**
 * orderBoxes reads a background panel (a splash behind insets) after its insets. When the
 * background has a balloon above an inset, though, the story starts on the background: move it
 * to just before the first inset that lies below its first balloon.
 */
function placeBackgrounds(a: Analysis, order: number[]) {
  const P = a.panels.map((p) => p.bbox);
  for (const bg of order.slice()) {
    const r = P[bg];
    const insets = order.filter((j) => j !== bg && insideShare(P[j], r) >= 0.7 && P[j].w * P[j].h < r.w * r.h);
    if (!insets.length) continue;
    const tops = a.bubbles.filter((b) => b.panel === bg).map((b) => b.bbox.y + b.bbox.h / 2);
    if (!tops.length) continue;
    const first = Math.min(...tops);
    const before = order.find((j) => insets.includes(j) && P[j].y > first);
    if (before === undefined) continue;
    order.splice(order.indexOf(bg), 1);
    order.splice(order.indexOf(before), 0, bg);
  }
}

/** Share of `b` that lies inside `a`. */
function insideShare(b: Rect, a: Rect): number {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ix > 0 && iy > 0 ? (ix * iy) / (b.w * b.h) : 0;
}

type Item = { i: number; r: Rect };

/** Split items into bands separated by a line no box crosses (boxes may overlap the line by `tol`). */
function bands(items: Item[], axis: 'y' | 'x', tol: number): Item[][] {
  const start = (it: Item) => (axis === 'y' ? it.r.y : it.r.x);
  const end = (it: Item) => (axis === 'y' ? it.r.y + it.r.h : it.r.x + it.r.w);
  const s = items.slice().sort((a, b) => start(a) - start(b));
  const out: Item[][] = [[s[0]]];
  let reach = end(s[0]);
  for (const it of s.slice(1)) {
    if (start(it) >= reach - tol) out.push([it]);
    else out[out.length - 1].push(it);
    reach = Math.max(reach, end(it));
  }
  return out;
}

/**
 * Reading order for panel boxes: recursively split into horizontal bands (top to bottom), else
 * vertical bands (by direction). Works even when the gutters between them were too thin to cut.
 */
export function orderBoxes(items: Item[], dir: Direction, tol: number): number[] {
  if (items.length <= 1) return items.map((it) => it.i);
  // A panel that contains other panels (a splash behind insets) is read after them.
  const area = (r: Rect) => r.w * r.h;
  const covers = (a: Rect, b: Rect) => {
    const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return ix > 0 && iy > 0 && ix * iy >= 0.7 * area(b) && area(a) > area(b);
  };
  const containers = items.filter((a) => items.some((b) => b !== a && covers(a.r, b.r)));
  if (containers.length && containers.length < items.length) {
    const rest = items.filter((it) => !containers.includes(it));
    return [...orderBoxes(rest, dir, tol), ...orderBoxes(containers, dir, tol)];
  }
  const rows = bands(items, 'y', tol);
  if (rows.length > 1) return rows.flatMap((g) => orderBoxes(g, dir, tol));
  const cols = bands(items, 'x', tol);
  if (cols.length > 1) return (dir === 'ltr' ? cols : cols.reverse()).flatMap((g) => orderBoxes(g, dir, tol));
  return sortByRows(items, dir);
}

/** Group items into rows by vertical overlap, top to bottom; order each row by direction. */
export function sortByRows(items: { i: number; r: Rect }[], dir: Direction): number[] {
  const s = items.slice().sort((a, b) => a.r.y + a.r.h / 2 - (b.r.y + b.r.h / 2));
  const rows: { y0: number; y1: number; items: { i: number; r: Rect }[] }[] = [];
  for (const it of s) {
    const row = rows[rows.length - 1];
    if (row) {
      const ov = Math.min(row.y1, it.r.y + it.r.h) - Math.max(row.y0, it.r.y);
      const minH = Math.min(row.y1 - row.y0, it.r.h);
      if (ov > 0.4 * minH) {
        row.items.push(it);
        row.y0 = Math.min(row.y0, it.r.y);
        row.y1 = Math.max(row.y1, it.r.y + it.r.h);
        continue;
      }
    }
    rows.push({ y0: it.r.y, y1: it.r.y + it.r.h, items: [it] });
  }
  const sign = dir === 'ltr' ? 1 : -1;
  return rows.flatMap((row) =>
    row.items.sort((a, b) => sign * (a.r.x + a.r.w / 2 - (b.r.x + b.r.w / 2))).map((it) => it.i),
  );
}
