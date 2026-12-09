// Connected-component helpers on flat Uint8Array masks (1 = set).

export interface Comp {
  label: number;
  area: number;
  x0: number;
  y0: number;
  x1: number; // inclusive
  y1: number; // inclusive
  touchesBorder: boolean;
}

/** Label connected components of `mask`. Labels start at 1; 0 = background. */
export function label(
  mask: Uint8Array,
  w: number,
  h: number,
  eight: boolean,
  minArea = 0,
): { labels: Int32Array; comps: Comp[] } {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const comps: Comp[] = [];
  let next = 1;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    const lab = next++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = lab;
    let area = 0;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    let touches = false;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
      const xm = x > 0, xp = x < w - 1, ym = y > 0, yp = y < h - 1;
      if (xm) { const q = p - 1; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
      if (xp) { const q = p + 1; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
      if (ym) { const q = p - w; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
      if (yp) { const q = p + w; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
      if (eight) {
        if (xm && ym) { const q = p - w - 1; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
        if (xp && ym) { const q = p - w + 1; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
        if (xm && yp) { const q = p + w - 1; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
        if (xp && yp) { const q = p + w + 1; if (mask[q] && !labels[q]) { labels[q] = lab; stack[sp++] = q; } }
      }
    }
    if (area >= minArea) comps.push({ label: lab, area, x0, y0, x1, y1, touchesBorder: touches });
  }
  return { labels, comps };
}

/** Pixels of `pass` reachable from the image border through `pass` pixels (4-connected). */
export function floodFromBorder(pass: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const seed = (p: number) => {
    if (pass[p] && !out[p]) { out[p] = 1; stack[sp++] = p; }
  };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (sp > 0) {
    const p = stack[--sp];
    const x = p % w;
    if (x > 0) seed(p - 1);
    if (x < w - 1) seed(p + 1);
    if (p >= w) seed(p - w);
    if (p < (h - 1) * w) seed(p + w);
  }
  return out;
}

/** Fill holes: returns mask of `inside` = set pixels plus everything not reachable from the border via unset pixels. */
export function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inv[i] = mask[i] ? 0 : 1;
  const outside = floodFromBorder(inv, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/** Square (Chebyshev) dilation by radius r, separable. */
export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let last = -1e9;
    for (let x = 0; x < w; x++) { if (mask[row + x]) last = x; if (x - last <= r) tmp[row + x] = 1; }
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (mask[row + x]) last = x; if (last - x <= r) tmp[row + x] = 1; }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) { if (tmp[y * w + x]) last = y; if (y - last <= r) out[y * w + x] = 1; }
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x]) last = y; if (last - y <= r) out[y * w + x] = 1; }
  }
  return out;
}

/** Monotone-chain convex hull. */
export function convexHull(pts: [number, number][]): [number, number][] {
  if (pts.length < 3) return pts.slice();
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
}
