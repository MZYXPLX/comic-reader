// Cleans up the AI panel model's raw boxes. Pure geometry, so it can be tested without the model.
import type { Rect } from './types';

export interface ModelBox extends Rect { score: number }

export const MIN_SCORE = 0.5; // below this a box is a guess
const SURE_PAGE = 0.6; // if no box reaches this, the model doesn't see panels on the page at all
const SURE_INSET = 0.7; // a box inside a bigger box must reach this to count as an inset panel

/**
 * The panels to use, best first. An empty list means "one picture" (a cover, a splash page,
 * or a page the model is unsure about).
 */
export function choosePanels(raw: ModelBox[]): ModelBox[] {
  const boxes = suppress(raw.filter((b) => b.score >= MIN_SCORE));
  if (!boxes.length || boxes[0].score < SURE_PAGE) return [];
  // A weak box lying inside a bigger one is usually part of that panel (a strip of sky), not an inset.
  return boxes.filter((b) => b.score >= SURE_INSET || !boxes.some((o) => o !== b && area(o) > area(b) && inside(b, o) > 0.7));
}

/** Keep the best of overlapping guesses for the same panel. Nested panels (an inset) overlap little and survive. */
export function suppress(boxes: ModelBox[], maxIou = 0.5): ModelBox[] {
  const sorted = boxes.slice().sort((a, b) => b.score - a.score);
  const keep: ModelBox[] = [];
  for (const b of sorted) if (!keep.some((k) => iou(k, b) > maxIou)) keep.push(b);
  return keep;
}

const area = (r: Rect) => r.w * r.h;

function overlap(a: Rect, b: Rect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

/** Share of `a` that lies inside `b`. */
function inside(a: Rect, b: Rect): number {
  return overlap(a, b) / area(a);
}

function iou(a: Rect, b: Rect): number {
  const inter = overlap(a, b);
  return inter / (area(a) + area(b) - inter);
}
