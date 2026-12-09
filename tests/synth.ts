// Synthetic comic pages with known answers, for testing detection without real comics.
import type { Rect } from '../src/cv/types';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Canvas {
  gray: Uint8Array;
  clip: Rect | null = null;
  constructor(public w: number, public h: number, fill: number) {
    this.gray = new Uint8Array(w * h).fill(fill);
  }
  inside(x: number, y: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return false;
    const c = this.clip;
    return !c || (x >= c.x && y >= c.y && x < c.x + c.w && y < c.y + c.h);
  }
  set(x: number, y: number, v: number) {
    x = Math.round(x); y = Math.round(y);
    if (this.inside(x, y)) this.gray[y * this.w + x] = v;
  }
  rect(x: number, y: number, w: number, h: number, v: number) {
    for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(this.h, y + h); yy++)
      for (let xx = Math.max(0, Math.floor(x)); xx < Math.min(this.w, x + w); xx++)
        if (this.inside(xx, yy)) this.gray[yy * this.w + xx] = v;
  }
  strokeRect(x: number, y: number, w: number, h: number, t: number, v: number) {
    this.rect(x, y, w, t, v); this.rect(x, y + h - t, w, t, v);
    this.rect(x, y, t, h, v); this.rect(x + w - t, y, t, h, v);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, v: number) {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) this.set(x, y, v);
    }
  }
  line(x0: number, y0: number, x1: number, y1: number, t: number, v: number) {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
      this.rect(x - t / 2, y - t / 2, t, t, v);
    }
  }
  noise(rand: () => number, amp: number) {
    for (let i = 0; i < this.gray.length; i++) {
      const v = this.gray[i] + Math.round((rand() - 0.5) * 2 * amp);
      this.gray[i] = Math.max(0, Math.min(255, v));
    }
  }
}

export interface SynthBubble {
  panel: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  vertical?: boolean;
}

export interface PageSpec {
  w: number;
  h: number;
  panels: Rect[]; // in true reading order
  bubbles: SynthBubble[]; // in true reading order
  dark?: boolean;
  whitePanels?: number[]; // panel indices drawn with white background
  seed?: number;
}

/** Draw glyph-like lettering inside a box. */
export function letters(c: Canvas, rand: () => number, x0: number, y0: number, bw: number, bh: number, vertical: boolean) {
  if (!vertical) {
    const gh = 9, lineH = 14;
    const nLines = Math.max(1, Math.floor(bh / lineH));
    for (let l = 0; l < nLines; l++) {
      let x = x0;
      const y = y0 + l * lineH;
      while (x < x0 + bw - 10) {
        const len = 2 + Math.floor(rand() * 5);
        for (let k = 0; k < len && x < x0 + bw - 6; k++) { c.rect(x, y, 6, gh, 20); x += 8; }
        x += 7;
      }
    }
  } else {
    const gs = 9, colW = 15;
    const nCols = Math.max(1, Math.floor(bw / colW));
    for (let col = 0; col < nCols; col++) {
      const x = x0 + bw - (col + 1) * colW;
      const n = 2 + Math.floor(rand() * Math.max(1, Math.floor(bh / (gs + 3)) - 1));
      for (let k = 0; k < n; k++) c.rect(x, y0 + k * (gs + 3), gs, gs, 20);
    }
  }
}

export function makePage(spec: PageSpec): Canvas {
  const rand = mulberry32(spec.seed ?? 1);
  const c = new Canvas(spec.w, spec.h, spec.dark ? 14 : 250);
  spec.panels.forEach((p, i) => {
    const white = spec.whitePanels?.includes(i);
    c.clip = p;
    c.rect(p.x, p.y, p.w, p.h, white ? 248 : 120 + Math.floor(rand() * 70));
    // Art: shapes and strokes, kept below the "light" threshold unless the panel is white.
    for (let k = 0; k < 6; k++) {
      const cx = p.x + 20 + rand() * (p.w - 40), cy = p.y + 20 + rand() * (p.h - 40);
      const r = 10 + rand() * Math.min(p.w, p.h) * 0.2;
      c.ellipse(cx, cy, r, r * (0.6 + rand() * 0.8), 60 + Math.floor(rand() * 120));
    }
    for (let k = 0; k < 8; k++) {
      c.line(p.x + 6 + rand() * (p.w - 12), p.y + 6 + rand() * (p.h - 12), p.x + 6 + rand() * (p.w - 12), p.y + 6 + rand() * (p.h - 12), 2, 30 + Math.floor(rand() * 50));
    }
    c.strokeRect(p.x, p.y, p.w, p.h, 3, spec.dark ? 235 : 20);
    c.clip = null;
  });
  for (const b of spec.bubbles) {
    c.ellipse(b.cx, b.cy, b.rx + 2, b.ry + 2, 15);
    c.ellipse(b.cx, b.cy, b.rx, b.ry, 252);
    const bw = b.rx * 1.25, bh = b.ry * 1.0;
    letters(c, rand, b.cx - bw / 2, b.cy - bh / 2, bw, bh, !!b.vertical);
  }
  c.noise(rand, 4);
  return c;
}

/** Panels on a grid, listed left to right, top to bottom. */
export function grid(w: number, h: number, cols: number, rows: number, margin = 40, gutter = 20): Rect[] {
  const pw = (w - 2 * margin - (cols - 1) * gutter) / cols;
  const ph = (h - 2 * margin - (rows - 1) * gutter) / rows;
  const out: Rect[] = [];
  for (let r = 0; r < rows; r++) for (let col = 0; col < cols; col++) {
    out.push({ x: Math.round(margin + col * (pw + gutter)), y: Math.round(margin + r * (ph + gutter)), w: Math.round(pw), h: Math.round(ph) });
  }
  return out;
}

export function iou(a: Rect, b: Rect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  return inter / (a.w * a.h + b.w * b.h - inter);
}
