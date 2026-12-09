// Long vertical strips (webtoon style) are cut into page-sized pieces before analysis,
// otherwise shrinking the whole strip to the analysis size leaves nothing to detect.

/** Strips taller than this many widths get sliced. */
export const TALL_RATIO = 2.2;

/**
 * Choose where to cut a strip of `height` rows into pieces about `target` rows tall.
 * `blank[y]` is 1 where row y is visually uniform (a gap between panels). Each cut goes in the
 * middle of the longest blank run within ±40% of the ideal position, else at the ideal position.
 * Returns piece boundaries [0, c1, c2, ..., height].
 */
export function planCuts(blank: Uint8Array, height: number, target: number): number[] {
  const cuts = [0];
  let start = 0;
  while (height - start > target * 1.4) {
    const lo = Math.round(start + target * 0.6), hi = Math.min(height - Math.round(target * 0.4), Math.round(start + target * 1.4));
    let bestMid = -1, bestLen = 0;
    for (let y = lo; y <= hi; ) {
      if (!blank[y]) { y++; continue; }
      let e = y;
      while (e + 1 <= hi && blank[e + 1]) e++;
      const len = e - y + 1;
      if (len > bestLen) { bestLen = len; bestMid = Math.round((y + e) / 2); }
      y = e + 1;
    }
    const cut = bestLen >= 2 ? bestMid : Math.round(start + target);
    cuts.push(cut);
    start = cut;
  }
  cuts.push(height);
  return cuts;
}

/** Per-row uniformity of an RGBA image: 1 where the row's brightness barely varies. */
export function blankRows(data: Uint8ClampedArray, w: number, h: number, spread = 14): Uint8Array {
  const out = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    let mn = 255, mx = 0;
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      const v = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    out[y] = mx - mn <= spread ? 1 : 0;
  }
  return out;
}
