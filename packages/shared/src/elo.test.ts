import { describe, expect, it } from 'vitest';
import { computeEloUpdate, expectedEloScore } from './elo.js';

describe('Elo engine', () => {
  it('computes equal expected score when ratings match', () => {
    expect(expectedEloScore(1000, 1000)).toBeCloseTo(0.5, 6);
  });

  it('updates ratings symmetrically for A_WIN on equal ratings', () => {
    const res = computeEloUpdate({ ratingA: 1000, ratingB: 1000, choice: 'A_WIN', kFactor: 32 });
    expect(res.applied).toBe(true);
    expect(res.ratingAfterA).toBe(1016);
    expect(res.ratingAfterB).toBe(984);
    expect(res.deltaA).toBe(16);
    expect(res.deltaB).toBe(-16);
  });

  it('updates ratings symmetrically for B_WIN on equal ratings', () => {
    const res = computeEloUpdate({ ratingA: 1000, ratingB: 1000, choice: 'B_WIN', kFactor: 32 });
    expect(res.applied).toBe(true);
    expect(res.ratingAfterA).toBe(984);
    expect(res.ratingAfterB).toBe(1016);
  });

  it('handles TIE between unequal ratings properly', () => {
    const res = computeEloUpdate({ ratingA: 1200, ratingB: 1000, choice: 'TIE', kFactor: 32 });
    expect(res.applied).toBe(true);
    // Higher rated player loses points on a tie, lower rated gains points
    expect(res.deltaA).toBeLessThan(0);
    expect(res.deltaB).toBeGreaterThan(0);
    expect(res.deltaA + res.deltaB).toBeCloseTo(0, 3);
  });

  it('does NOT update Elo for BOTH_BAD', () => {
    const res = computeEloUpdate({ ratingA: 1050, ratingB: 950, choice: 'BOTH_BAD', kFactor: 32 });
    expect(res.applied).toBe(false);
    expect(res.ratingAfterA).toBe(1050);
    expect(res.ratingAfterB).toBe(950);
    expect(res.deltaA).toBe(0);
    expect(res.deltaB).toBe(0);
  });
});
