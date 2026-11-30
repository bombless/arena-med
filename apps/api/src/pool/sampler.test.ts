import { describe, expect, it } from 'vitest';
import {
  computeModelWeight,
  computePairMultiplier,
  sampleBattlePair,
  type SamplerModelCandidate,
} from './sampler.js';

function makeCandidate(
  id: string,
  completedBattles: number,
  isNewcomer = false,
  videoCount = 2,
): SamplerModelCandidate {
  return {
    canonicalModelId: id,
    completedBattles,
    assignedBattles: completedBattles,
    eloRating: 1000,
    isNewcomer,
    videos: Array.from({ length: videoCount }, (_, i) => ({
      poolId: `${id}-pool-${i}`,
      videoId: `${id}-vid-${i}`,
      opaqueId: `${id}-op-${i}`,
      videoPath: `${id}-${i}.mp4`,
      durationMs: 15000,
      width: 1920,
      height: 1080,
      fps: 30,
      completedBattleUses: i * 2,
      assignedBattleUses: i * 2,
    })),
  };
}

describe('Dynamic Pool Sampler', () => {
  it('gives higher weight to low-exposure and newcomer models without zeroing out veterans', () => {
    const newcomer = computeModelWeight({ completedBattles: 0, isNewcomer: true }, 5);
    const lowExp = computeModelWeight({ completedBattles: 1, isNewcomer: false }, 5);
    const veteran = computeModelWeight({ completedBattles: 50, isNewcomer: false }, 5);

    expect(newcomer.weight).toBeGreaterThan(lowExp.weight);
    expect(lowExp.weight).toBeGreaterThan(veteran.weight);
    expect(veteran.weight).toBeGreaterThan(1.0);
  });

  it('penalizes repeated pairs', () => {
    const freshPair = computePairMultiplier(0, 1000, 1000, 200);
    const repeatedPair = computePairMultiplier(10, 1000, 1000, 200);
    expect(freshPair).toBeGreaterThan(repeatedPair);
  });

  it('is reproducible with a fixed PRNG seed', () => {
    const candidates = [
      makeCandidate('m1', 0, true),
      makeCandidate('m2', 2, false),
      makeCandidate('m3', 8, false),
    ];
    const pairs = new Map<string, number>();
    const cfg = { targetBattles: 5, eloScale: 200, policyVersion: 'v1.0' };

    const r1 = sampleBattlePair(candidates, pairs, cfg, 'fixed-seed-42');
    const r2 = sampleBattlePair(candidates, pairs, cfg, 'fixed-seed-42');

    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r1!.modelA.canonicalModelId).toBe(r2!.modelA.canonicalModelId);
    expect(r1!.modelB.canonicalModelId).toBe(r2!.modelB.canonicalModelId);
    expect(r1!.videoA.videoId).toBe(r2!.videoA.videoId);
    expect(r1!.videoB.videoId).toBe(r2!.videoB.videoId);
  });

  it('balances A/B placement and prefers least-used videos in simulation', () => {
    const candidates = [
      makeCandidate('m1', 0, true, 3),
      makeCandidate('m2', 0, true, 3),
      makeCandidate('m3', 10, false, 3),
    ];
    const pairs = new Map<string, number>();
    const cfg = { targetBattles: 5, eloScale: 200, policyVersion: 'v1.0' };

    let m1AsA = 0;
    let m1AsB = 0;

    for (let i = 0; i < 120; i++) {
      const res = sampleBattlePair(candidates, pairs, cfg, `sim-${i}`);
      expect(res).not.toBeNull();
      expect(res!.modelA.canonicalModelId).not.toBe(res!.modelB.canonicalModelId);

      // Update simulated exposure & video uses
      res!.modelA.completedBattles += 1;
      res!.modelB.completedBattles += 1;
      res!.videoA.completedBattleUses += 1;
      res!.videoB.completedBattleUses += 1;
      const pk = [res!.modelA.canonicalModelId, res!.modelB.canonicalModelId].sort().join('::');
      pairs.set(pk, (pairs.get(pk) ?? 0) + 1);

      if (res!.modelA.canonicalModelId === 'm1') m1AsA++;
      if (res!.modelB.canonicalModelId === 'm1') m1AsB++;
    }

    // All models should get meaningful exposure
    for (const c of candidates) {
      expect(c.completedBattles).toBeGreaterThan(20);
      // Within each model, video uses should be balanced
      const uses = c.videos.map((v) => v.completedBattleUses);
      expect(Math.max(...uses) - Math.min(...uses)).toBeLessThanOrEqual(2);
    }

    // A/B placement should be roughly balanced
    const totalM1 = m1AsA + m1AsB;
    expect(m1AsA / totalM1).toBeGreaterThan(0.3);
    expect(m1AsA / totalM1).toBeLessThan(0.7);
  });
});
