import type { VoteChoice } from './schemas.js';

export interface EloUpdateInput {
  ratingA: number;
  ratingB: number;
  choice: VoteChoice;
  kFactor?: number;
}

export interface EloUpdateResult {
  applied: boolean;
  expectedA: number;
  expectedB: number;
  scoreA: number | null;
  scoreB: number | null;
  ratingAfterA: number;
  ratingAfterB: number;
  deltaA: number;
  deltaB: number;
}

/**
 * Computes standard Elo expected score for player A against player B.
 */
export function expectedEloScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

/**
 * Computes Elo rating updates for a single battle outcome.
 * Note: BOTH_BAD does NOT update Elo ratings (applied = false) per design spec.
 */
export function computeEloUpdate(input: EloUpdateInput): EloUpdateResult {
  const k = input.kFactor ?? 32;
  const expectedA = expectedEloScore(input.ratingA, input.ratingB);
  const expectedB = 1 - expectedA;

  if (input.choice === 'BOTH_BAD') {
    return {
      applied: false,
      expectedA,
      expectedB,
      scoreA: null,
      scoreB: null,
      ratingAfterA: input.ratingA,
      ratingAfterB: input.ratingB,
      deltaA: 0,
      deltaB: 0,
    };
  }

  let scoreA: number;
  let scoreB: number;
  if (input.choice === 'A_WIN') {
    scoreA = 1;
    scoreB = 0;
  } else if (input.choice === 'B_WIN') {
    scoreA = 0;
    scoreB = 1;
  } else {
    // TIE
    scoreA = 0.5;
    scoreB = 0.5;
  }

  const deltaA = k * (scoreA - expectedA);
  const deltaB = k * (scoreB - expectedB);

  return {
    applied: true,
    expectedA,
    expectedB,
    scoreA,
    scoreB,
    ratingAfterA: Number((input.ratingA + deltaA).toFixed(4)),
    ratingAfterB: Number((input.ratingB + deltaB).toFixed(4)),
    deltaA: Number(deltaA.toFixed(4)),
    deltaB: Number(deltaB.toFixed(4)),
  };
}
