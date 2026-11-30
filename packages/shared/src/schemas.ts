import { z } from 'zod';

export const VOTE_CHOICES = ['A_WIN', 'B_WIN', 'TIE', 'BOTH_BAD'] as const;
export type VoteChoice = (typeof VOTE_CHOICES)[number];

export const BATTLE_STATUSES = ['open', 'voted', 'skipped', 'disabled'] as const;
export type BattleStatus = (typeof BATTLE_STATUSES)[number];

export const GENERATION_STATUSES = ['queued', 'generated', 'rendered', 'failed'] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];

export const GENERATION_JOB_STATUSES = ['queued', 'generating', 'rendering', 'ready', 'failed'] as const;
export type GenerationJobStatus = (typeof GENERATION_JOB_STATUSES)[number];

export const CAPABILITY_STATUSES = ['unchecked', 'passed', 'failed', 'temporarily_unavailable'] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const ALIAS_MATCH_METHODS = ['manual', 'exact', 'normalized'] as const;
export type AliasMatchMethod = (typeof ALIAS_MATCH_METHODS)[number];

export const ALIAS_REVIEW_STATUSES = ['approved', 'pending_review', 'rejected'] as const;
export type AliasReviewStatus = (typeof ALIAS_REVIEW_STATUSES)[number];

export const DEFAULT_POOL_CONFIG = {
  initialPoolSize: 10,
  targetPoolSize: 20,
  softPoolCap: 30,
  newVideosPerBattle: 1,
  globalRenderConcurrency: 1,
  perModelGenerationConcurrency: 1,
  maxGenerationRetries: 2,
  maxPendingJobs: 10,
  minimumModelBattles: 5,
  eloScale: 200,
  samplingPolicyVersion: 'v1.0',
} as const;

export const CreateBattleRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128).optional(),
  promptVersion: z.string().min(1).max(64).optional(),
});
export type CreateBattleRequest = z.infer<typeof CreateBattleRequestSchema>;

export interface OpaqueBattleVideoDTO {
  videoUrl: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
}

export interface BattleDetailResponse {
  battleId: string;
  status: 'ready' | 'voted' | 'skipped';
  prompt: BattlePromptDTO;
  videos: {
    A: OpaqueBattleVideoDTO;
    B: OpaqueBattleVideoDTO;
  };
  totalVotes: number;
  choice?: VoteChoice;
  revealedModels?: {
    modelA: { id: string; displayName: string; provider: string };
    modelB: { id: string; displayName: string; provider: string };
  };
}

export interface PoolNotReadyResponse {
  error: 'pool_not_ready';
  message: string;
  retryAfterSeconds: number;
}

export const DEFAULT_ELO_CONFIG = {
  initialRating: 1000,
  kFactor: 32,
  minSampleThreshold: 10,
} as const;

export const VIDEO_SPEC_V1 = {
  width: 1920,
  height: 1080,
  fps: 30,
  targetDurationSec: 15,
  minDurationSec: 12,
  maxDurationSec: 18,
  codec: 'H.264',
  container: 'MP4',
  audio: 'none',
} as const;

export const VoteRequestSchema = z.object({
  choice: z.enum(VOTE_CHOICES),
  voterToken: z.string().min(8).max(128),
  idempotencyKey: z.string().min(8).max(128).optional(),
});
export type VoteRequest = z.infer<typeof VoteRequestSchema>;

export const SkipRequestSchema = z.object({
  voterToken: z.string().min(8).max(128).optional(),
});
export type SkipRequest = z.infer<typeof SkipRequestSchema>;

export interface AnonymousVideoDTO {
  id: string;
  url: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  isDemo: boolean;
}

export interface BattlePromptDTO {
  id: string;
  version: string;
  title: string;
}

export interface NextBattleResponse {
  battleId: string;
  prompt: BattlePromptDTO;
  videoA: AnonymousVideoDTO;
  videoB: AnonymousVideoDTO;
  totalVotes: number;
  hasDemoData: boolean;
}

export interface VoteResponse {
  status: 'recorded' | 'duplicate';
  battleId: string;
  choice: VoteChoice;
  totalVotes: number;
  revealedModels?: {
    modelA: { id: string; displayName: string; provider: string };
    modelB: { id: string; displayName: string; provider: string };
  };
}

export interface LeaderboardEntryDTO {
  rank: number;
  modelId: string;
  displayName: string;
  provider: string;
  providerModelId: string;
  modelVersion: string | null;
  rating: number;
  scoredMatches: number;
  wins: number;
  losses: number;
  ties: number;
  bothBadCount: number;
  /** Defined as wins / (wins + losses), null when wins + losses === 0 */
  winRate: number | null;
  /** Defined as (wins + 0.5 * ties) / scoredMatches, null when scoredMatches === 0 */
  scoreRate: number | null;
  tieRate: number | null;
  lastBattleAt: string | null;
  isLowSample: boolean;
  isDemo: boolean;
}

export interface LeaderboardResponse {
  promptVersion: string | null;
  availablePrompts: BattlePromptDTO[];
  minSampleThreshold: number;
  entries: LeaderboardEntryDTO[];
  hasDemoData: boolean;
  updatedAt: string;
}

export interface StatsOverviewResponse {
  totalVotes: number;
  scoredVotes: number;
  totalBattles: number;
  skippedBattles: number;
  activeModels: number;
  eligibleVideos: number;
  distribution: {
    A_WIN: number;
    B_WIN: number;
    TIE: number;
    BOTH_BAD: number;
  };
  hasDemoData: boolean;
  updatedAt: string;
}

export interface RatingHistoryPoint {
  timestamp: string;
  rating: number;
  voteId: string;
}

export interface ModelRatingSeries {
  modelId: string;
  displayName: string;
  isDemo: boolean;
  points: RatingHistoryPoint[];
}

export interface RatingsHistoryResponse {
  promptVersion: string | null;
  series: ModelRatingSeries[];
}

export interface BattleHistoryItemDTO {
  battleId: string;
  promptVersion: string;
  choice: VoteChoice;
  createdAt: string;
  isDemo: boolean;
  modelA: { id: string; displayName: string; provider: string } | null;
  modelB: { id: string; displayName: string; provider: string } | null;
  videoAUrl: string | null;
  videoBUrl: string | null;
}

export interface BattleHistoryResponse {
  revealed: boolean;
  items: BattleHistoryItemDTO[];
  total: number;
}
