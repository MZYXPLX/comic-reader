// Cuts a page into web-component pieces: per panel, a base image with bubble text erased,
// plus one transparent cut-out per bubble holding the original lettering.
import type { Analysis, Rect } from './cv/types';

export interface PieceBubble {
  index: number; // into Analysis.bubbles
  box: Rect; // page (analysis) units
  url: string;
}

export interface PiecePanel {
  index: number; // into Analysis.panels
  box: Rect; // page units
  url: string;
  bubbles: Map<number, PieceBubble>;
}

export interface ConvertedPage {
  width: number;
  height: number;
  paper: string;
  panels: PiecePanel[]; // same indexing as Analysis.panels
}

const rgb = (c: [number, number, number]) => `rgb(${c[0]},${c[1]},${c[2]})`;

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

function toUrl(c: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('encode failed'))), 'image/webp', 0.92),
  );
}

/** Mask canvas at analysis resolution: alpha 255 where mask value >= min. */
function maskCanvas(mask: Uint8Array, w: number, h: number, min: number): HTMLCanvasElement {
  const c = canvas(w, h);
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    if (mask[i] >= min) { img.data[i * 4] = 255; img.data[i * 4 + 1] = 255; img.data[i * 4 + 2] = 255; img.data[i * 4 + 3] = 255; }
  }
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

function scaled(src: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  const c = canvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

export async function convertPage(full: HTMLCanvasElement, a: Analysis): Promise<ConvertedPage> {
  const k = full.width / a.width;
  const panels: PiecePanel[] = [];

  for (let pi = 0; pi < a.panels.length; pi++) {
    const p = a.panels[pi];
    const pw = Math.round(p.bbox.w * k), ph = Math.round(p.bbox.h * k);
    const base = canvas(pw, ph);
    const ctx = base.getContext('2d')!;
    ctx.save();
    ctx.beginPath();
    p.hull.forEach(([x, y], i) => {
      const px = (x - p.bbox.x) * k, py = (y - p.bbox.y) * k;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(full, p.bbox.x * k, p.bbox.y * k, pw, ph, 0, 0, pw, ph);

    const bubbles = new Map<number, PieceBubble>();
    for (let bi = 0; bi < a.bubbles.length; bi++) {
      const b = a.bubbles[bi];
      if (b.panel !== pi) continue;
      const { x, y, w, h } = b.bbox;
      const sw = Math.round(w * k), sh = Math.round(h * k);

      // Erase: paint the interior with the bubble's own colour on the base image.
      const inner = scaled(maskCanvas(b.mask, w, h, 2), sw, sh);
      const ic = inner.getContext('2d')!;
      ic.globalCompositeOperation = 'source-in';
      ic.fillStyle = rgb(b.fill);
      ic.fillRect(0, 0, sw, sh);
      ctx.drawImage(inner, (x - p.bbox.x) * k, (y - p.bbox.y) * k);

      // Cut-out: original pixels inside interior + outline ring.
      const piece = canvas(sw, sh);
      const pc = piece.getContext('2d')!;
      pc.drawImage(full, x * k, y * k, sw, sh, 0, 0, sw, sh);
      pc.globalCompositeOperation = 'destination-in';
      pc.drawImage(scaled(maskCanvas(b.mask, w, h, 1), sw, sh), 0, 0);
      bubbles.set(bi, { index: bi, box: b.bbox, url: await toUrl(piece) });
    }
    ctx.restore();
    panels.push({ index: pi, box: p.bbox, url: await toUrl(base), bubbles });
  }
  return { width: a.width, height: a.height, paper: rgb(a.paper), panels };
}

export function releasePage(c: ConvertedPage) {
  for (const p of c.panels) {
    URL.revokeObjectURL(p.url);
    for (const b of p.bubbles.values()) URL.revokeObjectURL(b.url);
  }
}
