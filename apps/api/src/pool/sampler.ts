import crypto from 'node:crypto';

export interface SamplerModelCandidate {
  canonicalModelId: string;
  completedBattles: number;
  assignedBattles: number;
  eloRating: number;
  isNewcomer: boolean;
  videos: SamplerVideoCandidate[];
}

export interface SamplerVideoCandidate {
  poolId: string;
  videoId: string;
  opaqueId: string;
  videoPath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  completedBattleUses: number;
  assignedBattleUses: number;
}

export interface SamplingConfig {
  targetBattles: number;
  eloScale: number;
  policyVersion: string;
}

export interface SamplingResult {
  modelA: SamplerModelCandidate;
  modelB: SamplerModelCandidate;
  videoA: SamplerVideoCandidate;
  videoB: SamplerVideoCandidate;
  modelAWeight: number;
  modelBWeight: number;
  pairRepeatCount: number;
  selectionReason: string;
  prngSeed: string;
  policyVersion: string;
}

/**
 * Mulberry32 deterministic PRNG from a 32-bit unsigned integer seed.
 */
export function createSeededPrng(seedStr: string): () => number {
  const hash = crypto.createHash('sha256').update(seedStr).digest();
  let state = hash.readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeModelWeight(
  candidate: Pick<SamplerModelCandidate, 'completedBattles' | 'isNewcomer'>,
  targetBattles: number,
): { weight: number; reason: string } {
  const safeTarget = Math.max(1, targetBattles);
  const deficit = Math.max(0, safeTarget - candidate.completedBattles);
  const coverageWeight = 1 + Math.min(deficit, safeTarget) / safeTarget;
  const newcomerWeight = candidate.isNewcomer ? 1.5 : 1;
  const uncertaintyWeight = 1 + 1 / Math.sqrt(1 + candidate.completedBattles);
  const weight = coverageWeight * newcomerWeight * uncertaintyWeight;

  let reason = 'uncertainty';
  if (candidate.isNewcomer) reason = 'newcomer';
  else if (deficit > 0) reason = 'coverage';

  return { weight, reason };
}

export function computePairMultiplier(
  pairCompletedBattles: number,
  eloA: number,
  eloB: number,
  eloScale: number,
): number {
  const pairWeight = 1 / Math.sqrt(1 + Math.max(0, pairCompletedBattles));
  const safeScale = Math.max(1, eloScale);
  const eloExploration = Math.min(2.0, 1 + Math.exp(-Math.abs(eloA - eloB) / safeScale));
  return pairWeight * eloExploration;
}

function pickWeighted<T>(items: T[], weights: number[], rand: () => number): number {
  const total = weights.reduce((acc, w) => acc + Math.max(0, w), 0);
  if (total <= 0) {
    return Math.min(items.length - 1, Math.floor(rand() * items.length));
  }
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) {
    r -= Math.max(0, weights[i]!);
    if (r <= 0) return i;
  }
  return items.length - 1;
}

export function pickLeastUsedVideo(
  videos: SamplerVideoCandidate[],
  rand: () => number,
): SamplerVideoCandidate {
  const sorted = [...videos].sort((a, b) => {
    if (a.completedBattleUses !== b.completedBattleUses) {
      return a.completedBattleUses - b.completedBattleUses;
    }
    return a.assignedBattleUses - b.assignedBattleUses;
  });
  const best = sorted[0]!;
  const tied = sorted.filter(
    (v) =>
      v.completedBattleUses === best.completedBattleUses &&
      v.assignedBattleUses === best.assignedBattleUses,
  );
  return tied[Math.floor(rand() * tied.length)]!;
}

export function sampleBattlePair(
  candidates: SamplerModelCandidate[],
  pairCounts: Map<string, number>,
  config: SamplingConfig,
  seed?: string,
): SamplingResult | null {
  const eligible = candidates.filter((c) => c.videos.length > 0);
  if (eligible.length < 2) return null;

  const prngSeed = seed ?? crypto.randomUUID();
  const rand = createSeededPrng(prngSeed);

  const firstWeights = eligible.map((c) => computeModelWeight(c, config.targetBattles));
  const idxA = pickWeighted(
    eligible,
    firstWeights.map((w) => w.weight),
    rand,
  );
  const chosenFirst = eligible[idxA]!;
  const chosenFirstWeight = firstWeights[idxA]!;

  const remaining = eligible.filter((c) => c.canonicalModelId !== chosenFirst.canonicalModelId);
  const secondWeights = remaining.map((c) => {
    const base = computeModelWeight(c, config.targetBattles);
    const pairKey = [chosenFirst.canonicalModelId, c.canonicalModelId].sort().join('::');
    const pairCount = pairCounts.get(pairKey) ?? 0;
    const pairMult = computePairMultiplier(pairCount, chosenFirst.eloRating, c.eloRating, config.eloScale);
    return {
      weight: base.weight * pairMult,
      pairCount,
      reason: pairCount === 0 ? 'exploration' : base.reason,
    };
  });

  const idxB = pickWeighted(
    remaining,
    secondWeights.map((w) => w.weight),
    rand,
  );
  const chosenSecond = remaining[idxB]!;
  const chosenSecondInfo = secondWeights[idxB]!;

  const vidFirst = pickLeastUsedVideo(chosenFirst.videos, rand);
  const vidSecond = pickLeastUsedVideo(chosenSecond.videos, rand);

  // Randomize A/B display placement
  const swap = rand() < 0.5;
  return {
    modelA: swap ? chosenSecond : chosenFirst,
    modelB: swap ? chosenFirst : chosenSecond,
    videoA: swap ? vidSecond : vidFirst,
    videoB: swap ? vidFirst : vidSecond,
    modelAWeight: swap ? chosenSecondInfo.weight : chosenFirstWeight.weight,
    modelBWeight: swap ? chosenFirstWeight.weight : chosenSecondInfo.weight,
    pairRepeatCount: chosenSecondInfo.pairCount,
    selectionReason: chosenSecondInfo.reason,
    prngSeed,
    policyVersion: config.policyVersion,
  };
}
