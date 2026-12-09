import { describe, expect, it } from 'vitest';
import { analyzePage } from '../src/cv/analyze';
import { choosePanels } from '../src/cv/panelBoxes';
import { orderBoxes, orderPage } from '../src/cv/order';
import type { Analysis, Direction, Rect } from '../src/cv/types';
import { Canvas, grid, iou, letters, makePage, mulberry32, type SynthBubble } from './synth';

const W = 800, H = 1200;

function run(c: Canvas) {
  return analyzePage({ w: c.w, h: c.h, gray: c.gray });
}

/** Panels in detected reading order, matched to truth by best IoU. */
function panelSequence(a: Analysis, truth: Rect[], dir: Direction) {
  return orderPage(a, dir).map((op) => {
    const box = a.panels[op.index].bbox;
    let best = -1, bestIou = 0;
    truth.forEach((t, i) => { const v = iou(box, t); if (v > bestIou) { bestIou = v; best = i; } });
    return { truth: best, iou: bestIou };
  });
}

function bubbleSequence(a: Analysis, truth: SynthBubble[], dir: Direction) {
  const seq: number[] = [];
  for (const op of orderPage(a, dir)) for (const bi of op.bubbles) {
    const b = a.bubbles[bi].bbox;
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    let best = -1, bestD = Infinity;
    truth.forEach((t, i) => { const d = Math.hypot(t.cx - cx, t.cy - cy); if (d < bestD) { bestD = d; best = i; } });
    seq.push(bestD < 20 ? best : -1);
  }
  return seq;
}

/** Two bubbles per panel, placed left/right so order within a panel is testable. */
function bubblesFor(panels: Rect[], dir: Direction, vertical = false): SynthBubble[] {
  const out: SynthBubble[] = [];
  panels.forEach((p, i) => {
    const left = { panel: i, cx: p.x + p.w * 0.3, cy: p.y + p.h * 0.28, rx: 58, ry: vertical ? 50 : 34, vertical };
    const right = { panel: i, cx: p.x + p.w * 0.7, cy: p.y + p.h * 0.36, rx: 58, ry: vertical ? 50 : 34, vertical };
    out.push(...(dir === 'ltr' ? [left, right] : [right, left]));
  });
  return out;
}

describe('panel detection', () => {
  it('finds a 2x3 grid in left-to-right order', () => {
    const panels = grid(W, H, 2, 3);
    const a = run(makePage({ w: W, h: H, panels, bubbles: [], seed: 3 }));
    const seq = panelSequence(a, panels, 'ltr');
    expect(seq.map((s) => s.truth)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const s of seq) expect(s.iou).toBeGreaterThan(0.9);
  });

  it('reverses columns for right-to-left (manga) order', () => {
    const panels = grid(W, H, 2, 3);
    const a = run(makePage({ w: W, h: H, panels, bubbles: [], seed: 4 }));
    expect(panelSequence(a, panels, 'rtl').map((s) => s.truth)).toEqual([1, 0, 3, 2, 5, 4]);
  });

  it('handles an irregular layout: wide top panel, tall left panel beside two stacked panels', () => {
    const panels: Rect[] = [
      { x: 40, y: 40, w: 720, h: 330 },
      { x: 40, y: 390, w: 300, h: 770 },
      { x: 360, y: 390, w: 400, h: 375 },
      { x: 360, y: 785, w: 400, h: 375 },
    ];
    const a = run(makePage({ w: W, h: H, panels, bubbles: [], seed: 5 }));
    const seq = panelSequence(a, panels, 'ltr');
    expect(seq.map((s) => s.truth)).toEqual([0, 1, 2, 3]);
    for (const s of seq) expect(s.iou).toBeGreaterThan(0.9);
  });

  it('still splits panels when a bubble overlaps the gutter between them', () => {
    const panels = grid(W, H, 2, 3);
    const p = panels[0];
    const bubbles: SynthBubble[] = [{ panel: 0, cx: p.x + p.w / 2, cy: p.y + p.h - 5, rx: 70, ry: 34 }];
    const a = run(makePage({ w: W, h: H, panels, bubbles, seed: 6 }));
    expect(a.panels.length).toBe(6);
    expect(a.bubbles.length).toBe(1);
  });

  it('works with black gutters', () => {
    const panels = grid(W, H, 2, 2);
    const a = run(makePage({ w: W, h: H, panels, bubbles: bubblesFor(panels, 'ltr'), dark: true, seed: 7 }));
    expect(a.darkGutters).toBe(true);
    expect(panelSequence(a, panels, 'ltr').map((s) => s.truth)).toEqual([0, 1, 2, 3]);
    expect(a.bubbles.length).toBe(8);
  });
});

describe('thin gutters (regression: user page where panel 3 was read last)', () => {
  // Layout of the reported page: wide top; tall left beside two stacked right; wide bottom.
  const panels: Rect[] = [
    { x: 30, y: 20, w: 740, h: 300 },
    { x: 30, y: 324, w: 260, h: 520 },
    { x: 294, y: 324, w: 476, h: 254 },
    { x: 294, y: 582, w: 476, h: 262 },
    { x: 30, y: 848, w: 740, h: 330 },
  ];

  it('orders boxes correctly from geometry alone', () => {
    const items = panels.map((r, i) => ({ i, r }));
    expect(orderBoxes(items, 'ltr', 14)).toEqual([0, 1, 2, 3, 4]);
    expect(orderBoxes(items, 'rtl', 14)).toEqual([0, 2, 3, 1, 4]);
  });

  it('finds and orders panels separated by 4px gutters with a grey bridge', () => {
    const c = makePage({ w: W, h: H, panels, bubbles: [], seed: 13 });
    c.rect(500, 844, 3, 4, 120); // grey sliver across the gutter between panels 4 and 5
    const a = run(c);
    const seq = panelSequence(a, panels, 'ltr');
    expect(seq.map((s) => s.truth)).toEqual([0, 1, 2, 3, 4]);
    for (const s of seq) expect(s.iou).toBeGreaterThan(0.9);
  });

  it('splits joined balloons into one bubble per lobe, in reading order', () => {
    const c = makePage({ w: W, h: H, panels: grid(W, H, 1, 1), bubbles: [], seed: 15 });
    const rand = mulberry32(15);
    const lobes = [{ cx: 300, cy: 400 }, { cx: 440, cy: 400 }];
    for (const l of lobes) c.ellipse(l.cx, l.cy, 82, 47, 15);
    for (const l of lobes) c.ellipse(l.cx, l.cy, 80, 45, 252);
    for (const l of lobes) letters(c, rand, l.cx - 42, l.cy - 20, 84, 40, false);
    const a = run(c);
    expect(a.bubbles.length).toBe(2);
    const order = orderPage(a, 'ltr')[0].bubbles.map((bi) => a.bubbles[bi].bbox.x + a.bubbles[bi].bbox.w / 2);
    expect(order[0]).toBeLessThan(order[1]);
    // Neither lobe's cut-out may include the other's interior.
    const [b0, b1] = a.bubbles;
    let overlap = 0;
    for (let y = 0; y < b0.bbox.h; y++) for (let x = 0; x < b0.bbox.w; x++) {
      if (!b0.mask[y * b0.bbox.w + x]) continue;
      const X = b0.bbox.x + x - b1.bbox.x, Y = b0.bbox.y + y - b1.bbox.y;
      if (X >= 0 && Y >= 0 && X < b1.bbox.w && Y < b1.bbox.h && b1.mask[Y * b1.bbox.w + X] === 2) overlap++;
    }
    expect(overlap).toBe(0);
  });

  it('splits widely overlapping balloons by their separate blocks of lettering', () => {
    // Like "WELL--LOOKS..." / "SO IF YOU...": second balloon hangs below and right, big overlap, no neck.
    const c = makePage({ w: W, h: H, panels: grid(W, H, 1, 1), bubbles: [], seed: 16 });
    const rand = mulberry32(16);
    const lobes = [{ cx: 330, cy: 330, rx: 110, ry: 50 }, { cx: 430, cy: 420, rx: 110, ry: 55 }];
    for (const l of lobes) c.ellipse(l.cx, l.cy, l.rx + 2, l.ry + 2, 15);
    for (const l of lobes) c.ellipse(l.cx, l.cy, l.rx, l.ry, 252);
    letters(c, rand, 270, 305, 120, 40, false);
    letters(c, rand, 370, 405, 120, 40, false);
    const a = run(c);
    expect(a.bubbles.length).toBe(2);
    const ys = orderPage(a, 'ltr')[0].bubbles.map((bi) => a.bubbles[bi].bbox.y);
    expect(ys[0]).toBeLessThan(ys[1]);
  });

  it('does not split a single oval balloon with several lines of text', () => {
    const c = makePage({ w: W, h: H, panels: grid(W, H, 1, 1), bubbles: [{ panel: 0, cx: 400, cy: 400, rx: 120, ry: 80 }], seed: 17 });
    expect(run(c).bubbles.length).toBe(1);
  });

  it('keeps a bubble with a long tail', () => {
    const c = makePage({ w: W, h: H, panels: grid(W, H, 1, 1), bubbles: [{ panel: 0, cx: 400, cy: 300, rx: 70, ry: 34 }], seed: 14 });
    c.line(400, 330, 430, 460, 14, 252); // tail interior
    c.line(392, 334, 424, 462, 2, 15);
    c.line(408, 334, 436, 462, 2, 15);
    expect(run(c).bubbles.length).toBe(1);
  });
});

describe('splash page with inset panels (regression: user page read as 13 scraps)', () => {
  // Dark full-bleed splash art with heavy shadows, four black-bordered insets across the top.
  function splashPage(seed: number) {
    const rand = mulberry32(seed);
    const c = new Canvas(W, H, 14);
    c.rect(0, 40, W, H - 40, 95); // splash fills the page below a thin black top band
    for (let k = 0; k < 60; k++) { // shadows and dark shapes all over the splash, many touching edges
      const cx = rand() * W, cy = 320 + rand() * (H - 320), r = 20 + rand() * 90;
      c.ellipse(cx, cy, r, r * (0.4 + rand()), rand() < 0.6 ? 12 : 150 + Math.floor(rand() * 60));
    }
    for (let k = 0; k < 40; k++) c.line(rand() * W, 300 + rand() * H, rand() * W, 300 + rand() * H, 6, 10);
    const insets: Rect[] = [
      { x: 20, y: 50, w: 120, h: 250 },
      { x: 150, y: 50, w: 630, h: 115 },
      { x: 150, y: 175, w: 410, h: 125 },
      { x: 570, y: 175, w: 210, h: 125 },
    ];
    for (const p of insets) {
      c.rect(p.x - 4, p.y - 4, p.w + 8, p.h + 8, 10);
      c.rect(p.x, p.y, p.w, p.h, 170 + Math.floor(rand() * 50));
      c.clip = p;
      for (let k = 0; k < 4; k++) c.ellipse(p.x + rand() * p.w, p.y + rand() * p.h, 15 + rand() * 25, 20 + rand() * 30, 60 + Math.floor(rand() * 60));
      c.clip = null;
    }
    c.noise(rand, 4);
    return { c, insets };
  }

  it('finds the insets, merges the splash into one background panel, and reads it last', () => {
    const { c, insets } = splashPage(21);
    const a = run(c);
    const order = orderPage(a, 'ltr').map((op) => a.panels[op.index].bbox);
    // Four insets first, in reading order, then the splash.
    expect(order.length).toBe(5);
    insets.forEach((t, i) => expect(iou(order[i], t)).toBeGreaterThan(0.85));
    const bg = order[4];
    expect(bg.w * bg.h).toBeGreaterThan(0.6 * W * H);
  });

  it('gives a bubble inside an inset to the inset, not the splash behind it', () => {
    const { c } = splashPage(22);
    c.ellipse(465, 105, 72, 32, 15); c.ellipse(465, 105, 70, 30, 252);
    letters(c, mulberry32(5), 420, 92, 90, 28, false);
    c.ellipse(300, 700, 92, 42, 15); c.ellipse(300, 700, 90, 40, 252); // a bubble on the splash
    letters(c, mulberry32(6), 245, 682, 110, 38, false);
    const a = run(c);
    const ord = orderPage(a, 'ltr');
    const holder = (cx: number, cy: number) => ord.findIndex((op) => op.bubbles.some((bi) => {
      const b = a.bubbles[bi].bbox;
      return Math.abs(b.x + b.w / 2 - cx) < 15 && Math.abs(b.y + b.h / 2 - cy) < 15;
    }));
    expect(holder(465, 105)).toBe(1); // the wide top inset (second in reading order)
    expect(holder(300, 700)).toBe(ord.length - 1); // the splash, read last
  });
});

describe('borderless panels on a black page (regression: rows merged into one fake splash)', () => {
  it('keeps irregular panels in different rows apart and reads them row by row', () => {
    const rand = mulberry32(31);
    const c = new Canvas(W, H, 12);
    c.rect(40, 40, 720, 330, 150); // row 1: an ordinary panel
    // Row 2: borderless art that only partly fills its box (an irregular "scrap").
    c.line(80, 440, 720, 690, 46, 170);
    c.ellipse(200, 620, 90, 60, 140);
    // Row 3: a panel on the left, and an X of art on the right (another scrap).
    c.rect(40, 770, 300, 390, 160);
    c.line(390, 780, 760, 1150, 40, 175);
    c.line(760, 780, 390, 1150, 40, 175);
    c.noise(rand, 4);
    const a = run(c);
    const gutter = 730; // clean black gutter between rows 2 and 3
    for (const p of a.panels) expect(p.bbox.y < gutter && p.bbox.y + p.bbox.h > gutter).toBe(false);
    const centres = orderPage(a, 'ltr').map((op) => {
      const b = a.panels[op.index].bbox;
      return [b.x + b.w / 2, b.y + b.h / 2];
    });
    expect(centres.length).toBe(4);
    expect(centres[0][1]).toBeLessThan(400); // row 1
    expect(centres[1][1]).toBeGreaterThan(400); // row 2
    expect(centres[1][1]).toBeLessThan(gutter);
    expect(centres[2][1]).toBeGreaterThan(gutter); // row 3, left before right
    expect(centres[2][0]).toBeLessThan(centres[3][0]);
  });
});

describe('black art touching panel edges on a black page (regression: Monteverde page)', () => {
  it('rejoins a panel cut by black hills and keeps a wrap-around borderless panel separate', () => {
    const rand = mulberry32(41);
    const c = new Canvas(W, H, 8);
    const truth: Rect[] = [
      { x: 40, y: 40, w: 460, h: 860 }, // tall left panel
      { x: 520, y: 40, w: 240, h: 350 }, // top right
      { x: 520, y: 410, w: 240, h: 590 }, // right, black night sky in its top half
    ];
    c.rect(40, 40, 460, 860, 120);
    c.clip = truth[0];
    c.rect(40, 330, 460, 60, 8); // a black ridge of hills right across the panel, wavy on both sides
    for (let x = 40; x <= 500; x += 30) {
      c.ellipse(x, 330, 18 + rand() * 14, 18 + rand() * 26, 8);
      c.ellipse(x + 15, 390, 18 + rand() * 14, 14 + rand() * 22, 8);
    }
    c.clip = null;
    c.rect(520, 40, 240, 350, 150);
    c.rect(520, 410, 240, 590, 8);
    c.clip = truth[2];
    for (let x = 520; x <= 760; x += 24) c.ellipse(x, 640, 16 + rand() * 12, 20 + rand() * 40, 140); // skyline
    c.rect(520, 650, 240, 350, 140);
    c.clip = null;
    // Borderless splash strip at the bottom, rising up beside the right-hand panel.
    c.line(80, 1120, 760, 1100, 70, 150);
    c.ellipse(300, 1020, 160, 70, 130);
    c.noise(rand, 3);
    const a = run(c);
    const order = orderPage(a, 'ltr').map((op) => a.panels[op.index].bbox);
    expect(order.length).toBe(4);
    expect(iou(order[0], truth[0])).toBeGreaterThan(0.85);
    expect(iou(order[1], truth[1])).toBeGreaterThan(0.85);
    expect(iou(order[2], truth[2])).toBeGreaterThan(0.5);
    expect(order[3].y).toBeGreaterThan(900); // the strip, read last and on its own
  });

  it('squares off a panel whose black sky eats its corner and right edge', () => {
    const rand = mulberry32(43);
    const c = new Canvas(W, H, 8);
    const truth: Rect[] = [
      { x: 40, y: 40, w: 460, h: 960 }, // tall left panel
      { x: 520, y: 40, w: 240, h: 350 }, // top right
      { x: 520, y: 410, w: 240, h: 590 }, // right: black sky across its top-right corner and right edge
    ];
    for (const t of truth) c.rect(t.x, t.y, t.w, t.h, 130);
    c.clip = truth[2];
    for (let y = 410; y < 700; y++) c.rect(600 + ((y - 410) * 160) / 290, y, 240, 1, 8); // night sky across the top-right corner
    for (let y = 410; y < 1000; y += 6) c.rect(725 + rand() * 20, y, 40, 6, 8); // ragged sky down the whole right edge
    c.clip = null;
    c.noise(rand, 3);
    const a = run(c);
    const order = orderPage(a, 'ltr').map((op) => a.panels[op.index]);
    expect(order.length).toBe(3);
    const right = order[2];
    expect(iou(right.bbox, truth[2])).toBeGreaterThan(0.95);
    expect(right.bbox.x + right.bbox.w).toBeGreaterThanOrEqual(758); // lined up with the panel above
    expect(right.hull.length).toBe(4); // a rectangle, not a slanted outline
  });

  it('keeps a borderless irregular panel on a black page irregular', () => {
    const rand = mulberry32(44);
    const c = new Canvas(W, H, 8);
    c.rect(40, 40, 720, 500, 130);
    c.ellipse(400, 850, 330, 200, 120); // borderless blob: no straight sides
    c.noise(rand, 3);
    const a = run(c);
    const blob = a.panels.find((p) => p.bbox.y > 560)!;
    expect(blob).toBeDefined();
    expect(blob.hull.length).toBeGreaterThan(4);
  });
});

describe('bubble detection', () => {
  it('finds bubbles and orders them within each panel (ltr)', () => {
    const panels = grid(W, H, 2, 3);
    const bubbles = bubblesFor(panels, 'ltr');
    const a = run(makePage({ w: W, h: H, panels, bubbles, seed: 8 }));
    expect(bubbleSequence(a, bubbles, 'ltr')).toEqual(bubbles.map((_, i) => i));
  });

  it('finds vertical (manga) lettering and orders right to left', () => {
    const panels = grid(W, H, 2, 2);
    const bubbles = bubblesFor(panels, 'rtl', true);
    const a = run(makePage({ w: W, h: H, panels, bubbles, seed: 9 }));
    const truthOrder = [1, 0, 3, 2].flatMap((p) => [2 * p, 2 * p + 1]);
    expect(bubbleSequence(a, bubbles, 'rtl')).toEqual(truthOrder);
    expect(a.bubbles.every((b) => b.vertical)).toBe(true);
  });

  it('ignores tinted faces and halftone-textured areas next to a real balloon (old scans)', () => {
    const c = makePage({ w: W, h: H, panels: grid(W, H, 1, 1), bubbles: [{ panel: 0, cx: 250, cy: 200, rx: 90, ry: 45 }], seed: 18 });
    // A "face": light tinted fill inside an outline, with eyes and a mouth (a handful of letter-sized marks).
    c.ellipse(520, 420, 82, 102, 20);
    c.ellipse(520, 420, 80, 100, 212);
    c.rect(485, 390, 12, 10, 30); c.rect(545, 390, 12, 10, 30); c.rect(500, 450, 40, 8, 30); c.rect(515, 420, 8, 12, 30);
    // A tinted patch covered in small halftone dots lined up in rows.
    c.ellipse(300, 700, 122, 82, 20);
    c.ellipse(300, 700, 120, 80, 212);
    for (let y = 640; y < 760; y += 8) for (let x = 200; x < 400; x += 8) c.rect(x, y, 3, 3, 40);
    const a = run(c);
    expect(a.bubbles.length).toBe(1);
    const b = a.bubbles[0].bbox;
    expect(Math.abs(b.x + b.w / 2 - 250)).toBeLessThan(10);
  });

  it('does not mistake a white-background panel with line art for a bubble', () => {
    const panels = grid(W, H, 2, 2);
    const a = run(makePage({ w: W, h: H, panels, bubbles: [], whitePanels: [0, 1, 2, 3], seed: 10 }));
    expect(a.bubbles.length).toBe(0);
    expect(a.panels.length).toBe(4);
  });

  it('erases only inside the bubble: interior mask covers all lettering', () => {
    const panels = grid(W, H, 1, 1);
    const bubbles: SynthBubble[] = [{ panel: 0, cx: 400, cy: 400, rx: 90, ry: 50 }];
    const c = makePage({ w: W, h: H, panels, bubbles, seed: 11 });
    const a = run(c);
    expect(a.bubbles.length).toBe(1);
    const b = a.bubbles[0];
    // Every dark pixel inside the true ellipse interior must be in the interior mask (value 2).
    let missed = 0, total = 0;
    for (let y = 350; y <= 450; y++) for (let x = 310; x <= 490; x++) {
      const dx = (x - 400) / 88, dy = (y - 400) / 48;
      if (dx * dx + dy * dy > 1 || c.gray[y * W + x] > 100) continue;
      total++;
      const v = b.mask[(y - b.bbox.y) * b.bbox.w + (x - b.bbox.x)];
      if (v !== 2) missed++;
    }
    expect(total).toBeGreaterThan(100);
    expect(missed).toBe(0);
  });
});

describe('page classification', () => {
  it('marks a page of prose as having no comic', () => {
    const c = new Canvas(W, H, 250);
    const rand = mulberry32(12);
    for (let p = 0; p < 6; p++) letters(c, rand, 60, 60 + p * 180, 680, 150, false);
    c.noise(rand, 4);
    const a = run(c);
    expect(a.kind).toBe('none');
    expect(a.bubbles.length).toBe(0);
  });
});

describe('panels from the AI panel model', () => {
  const runWith = (c: Canvas, modelPanels: Rect[]) => analyzePage({ w: c.w, h: c.h, gray: c.gray, modelPanels });

  it('uses the model rectangles, snapped to the real panel edges, and keeps bubbles and order', () => {
    const panels = grid(W, H, 2, 3);
    const bubbles = bubblesFor(panels, 'ltr');
    const c = makePage({ w: W, h: H, panels, bubbles, seed: 31 });
    // The model works on a 640 px copy, so its edges are a few pixels off.
    const rand = mulberry32(5);
    const off = () => Math.round((rand() - 0.5) * 12);
    const guesses = panels.map((p) => ({ x: p.x + off(), y: p.y + off(), w: p.w + off(), h: p.h + off() })).reverse();
    const a = runWith(c, guesses);
    expect(a.panelSource).toBe('model');
    expect(panelSequence(a, panels, 'ltr').map((s) => s.truth)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const s of panelSequence(a, panels, 'ltr')) expect(s.iou).toBeGreaterThan(0.97);
    expect(bubbleSequence(a, bubbles, 'ltr')).toEqual(bubbles.map((_, i) => i));
  });

  it('splits panels the gutters cannot, such as art crossing a gutter', () => {
    const panels = grid(W, H, 1, 2);
    const c = makePage({ w: W, h: H, panels, bubbles: [], seed: 32 });
    c.line(400, 300, 420, 900, 30, 20); // a tentacle reaching from the top panel into the bottom one
    expect(run(c).panels.length).toBe(1);
    const a = runWith(c, panels);
    expect(a.panels.length).toBe(2);
    expect(panelSequence(a, panels, 'ltr').map((s) => s.truth)).toEqual([0, 1]);
  });

  it('treats a page where the model sees no panels as one picture', () => {
    const c = makePage({ w: W, h: H, panels: grid(W, H, 2, 2), bubbles: [], seed: 33 });
    const a = runWith(c, []);
    expect(a.panels.length).toBe(1);
    expect(a.kind).toBe('art');
    expect(a.panels[0].bbox.w).toBeGreaterThan(0.85 * W);
  });

  it('drops boxes too small to be panels', () => {
    const panels = grid(W, H, 1, 2);
    const c = makePage({ w: W, h: H, panels, bubbles: [], seed: 34 });
    const a = runWith(c, [...panels, { x: 300, y: 300, w: 20, h: 20 }]);
    expect(a.panels.length).toBe(2);
  });

  it('still marks a page of prose as having no comic', () => {
    const c = new Canvas(W, H, 250);
    const rand = mulberry32(12);
    for (let p = 0; p < 6; p++) letters(c, rand, 60, 60 + p * 180, 680, 150, false);
    c.noise(rand, 4);
    expect(runWith(c, []).kind).toBe('none');
  });
});

describe('choosing among the AI panel model boxes', () => {
  it('treats a page as one picture when the model is unsure about every box', () => {
    expect(choosePanels([{ x: 0, y: 0, w: 400, h: 400, score: 0.55 }, { x: 0, y: 500, w: 400, h: 400, score: 0.52 }])).toEqual([]);
  });

  it('keeps a confident inset but drops a weak box inside a bigger panel', () => {
    const big = { x: 100, y: 0, w: 760, h: 1000, score: 0.79 };
    const inset = { x: 30, y: 30, w: 210, h: 800, score: 0.91 }; // overlaps the big panel's edge
    const strip = { x: 140, y: 0, w: 760, h: 160, score: 0.52 }; // top strip of the big panel
    const nested = { x: 480, y: 600, w: 300, h: 300, score: 0.95 }; // a real inset inside the big panel
    const got = choosePanels([big, inset, strip, nested]);
    expect(got).toContainEqual(big);
    expect(got).toContainEqual(inset);
    expect(got).toContainEqual(nested);
    expect(got).not.toContainEqual(strip);
  });

  it('keeps only the best of two guesses for the same panel', () => {
    expect(choosePanels([{ x: 0, y: 0, w: 500, h: 500, score: 0.9 }, { x: 10, y: 10, w: 500, h: 500, score: 0.7 }]).length).toBe(1);
  });
});

describe('art the AI panel model leaves uncovered', () => {
  it('adds the whole page behind the panels, so nothing disappears', () => {
    const c = new Canvas(W, H, 250);
    c.rect(40, 40, 720, 1100, 120); // splash art filling the page
    c.strokeRect(420, 500, 300, 300, 6, 20); // an inset drawn over it
    const a = analyzePage({ w: c.w, h: c.h, gray: c.gray, modelPanels: [{ x: 420, y: 500, w: 300, h: 300 }] });
    expect(a.panels.length).toBe(2);
    const order = orderPage(a, 'ltr').map((op) => a.panels[op.index].bbox);
    expect(order[0].w).toBeLessThan(320); // the inset first
    expect(order[1].w).toBeGreaterThan(700); // then the whole page behind it
  });
});

describe('reading order for a splash behind insets', () => {
  const page = (bubbleY: number) => {
    const bg = { x: 0, y: 0, w: 800, h: 1200 }, inset = { x: 400, y: 500, w: 300, h: 300 };
    const panel = (bbox: Rect) => ({ bbox, hull: [] as [number, number][], fill: 1 });
    const bubble = (bbox: Rect, p: number) => ({ bbox, panel: p }) as unknown as Analysis['bubbles'][number];
    return {
      width: 800, height: 1200, panels: [panel(bg), panel(inset)],
      bubbles: [bubble({ x: 50, y: bubbleY, w: 200, h: 100 }, 0), bubble({ x: 450, y: 550, w: 150, h: 80 }, 1)],
      tree: { kind: 'leaf', panels: [0, 1] },
    } as unknown as Analysis;
  };

  it('reads the background first when its first balloon is above the insets', () => {
    expect(orderPage(page(40), 'ltr').map((p) => p.index)).toEqual([0, 1]);
  });

  it('reads the background last when its balloons are below the insets', () => {
    expect(orderPage(page(1000), 'ltr').map((p) => p.index)).toEqual([1, 0]);
  });
});
