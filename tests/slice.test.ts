import { describe, expect, it } from 'vitest';
import { planCuts } from '../src/slice';

describe('slicing long strips', () => {
  it('cuts in the middle of blank gaps near each ideal position', () => {
    const h = 3000;
    const blank = new Uint8Array(h);
    for (const [a, b] of [[480, 520], [1050, 1090], [1600, 1640], [2200, 2240]]) blank.fill(1, a, b);
    const cuts = planCuts(blank, h, 500);
    expect(cuts[0]).toBe(0);
    expect(cuts[cuts.length - 1]).toBe(h);
    // Where a gap is in reach, the cut lands in its middle (the tail 2220..3000 has none, so it is cut evenly).
    expect(cuts.slice(1, 5)).toEqual([500, 1070, 1620, 2220]);
    // Pieces stay page-like: no piece wildly longer than the target.
    for (let i = 1; i < cuts.length; i++) expect(cuts[i] - cuts[i - 1]).toBeLessThanOrEqual(500 * 1.4 + 1);
  });

  it('falls back to evenly sized pieces when there are no gaps', () => {
    const cuts = planCuts(new Uint8Array(2000), 2000, 500);
    expect(cuts).toEqual([0, 500, 1000, 1500, 2000]);
  });

  it('leaves a short strip whole', () => {
    expect(planCuts(new Uint8Array(600), 600, 500)).toEqual([0, 600]);
  });
});
