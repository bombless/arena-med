import path from 'node:path';
import { DEFAULT_POOL_CONFIG } from '@hma/shared';

export interface PoolConfig {
  initialPoolSize: number;
  targetPoolSize: number;
  softPoolCap: number;
  newVideosPerBattle: number;
  globalRenderConcurrency: number;
  perModelGenerationConcurrency: number;
  maxGenerationRetries: number;
  maxPendingJobs: number;
  minimumModelBattles: number;
  eloScale: number;
  samplingPolicyVersion: string;
}

export interface BudgetConfig {
  dailyApiSpendCapUsd: number;
  dailyGenerationJobCap: number;
  perModelHourlyCallLimit: number;
  generationPaused: boolean;
}

export interface AppConfig {
  port: number;
  host: string;
  databasePath: string;
  videosDir: string;
  generationsDir: string;
  publicVideoBaseUrl: string;
  publicMediaBaseUrl: string;
  corsOrigins: string[];
  adminToken: string;
  publicRevealHistory: boolean;
  eloInitialRating: number;
  eloKFactor: number;
  minSampleThreshold: number;
  renderProfileVersion: string;
  hyperframesVersion: string;
  pool: PoolConfig;
  budget: BudgetConfig;
}

export function loadConfig(): AppConfig {
  const rootDir = path.resolve(process.cwd(), '../..');
  const defaultDbPath = path.join(rootDir, 'data', 'arena.sqlite');
  const defaultVideosDir = path.join(rootDir, 'data', 'videos');
  const defaultGenerationsDir = path.join(rootDir, 'data', 'generations');

  return {
    port: Number(process.env.PORT ?? 3001),
    host: process.env.HOST ?? '0.0.0.0',
    databasePath: process.env.DATABASE_PATH ?? defaultDbPath,
    videosDir: process.env.VIDEOS_DIR ?? defaultVideosDir,
    generationsDir: process.env.GENERATIONS_DIR ?? defaultGenerationsDir,
    publicVideoBaseUrl: (process.env.PUBLIC_VIDEO_BASE_URL ?? 'http://localhost:3001/videos').replace(/\/$/, ''),
    publicMediaBaseUrl: (process.env.PUBLIC_MEDIA_BASE_URL ?? 'http://localhost:3001/media').replace(/\/$/, ''),
    corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    adminToken: process.env.ADMIN_TOKEN ?? 'dev-admin-token',
    publicRevealHistory: (process.env.PUBLIC_REVEAL_HISTORY ?? 'true') === 'true',
    eloInitialRating: Number(process.env.ELO_INITIAL_RATING ?? 1000),
    eloKFactor: Number(process.env.ELO_K_FACTOR ?? 32),
    minSampleThreshold: Number(process.env.MIN_SAMPLE_THRESHOLD ?? 10),
    renderProfileVersion: process.env.RENDER_PROFILE_VERSION ?? '1080p30-h264-v1',
    hyperframesVersion: process.env.HYPERFRAMES_VERSION ?? 'hyperframes-cli@0.1',
    pool: {
      initialPoolSize: Number(process.env.INITIAL_POOL_SIZE ?? DEFAULT_POOL_CONFIG.initialPoolSize),
      targetPoolSize: Number(process.env.TARGET_POOL_SIZE ?? DEFAULT_POOL_CONFIG.targetPoolSize),
      softPoolCap: Number(process.env.SOFT_POOL_CAP ?? DEFAULT_POOL_CONFIG.softPoolCap),
      newVideosPerBattle: Number(process.env.NEW_VIDEOS_PER_BATTLE ?? DEFAULT_POOL_CONFIG.newVideosPerBattle),
      globalRenderConcurrency: Number(
        process.env.GLOBAL_RENDER_CONCURRENCY ?? DEFAULT_POOL_CONFIG.globalRenderConcurrency,
      ),
      perModelGenerationConcurrency: Number(
        process.env.PER_MODEL_GENERATION_CONCURRENCY ?? DEFAULT_POOL_CONFIG.perModelGenerationConcurrency,
      ),
      maxGenerationRetries: Number(process.env.MAX_GENERATION_RETRIES ?? DEFAULT_POOL_CONFIG.maxGenerationRetries),
      maxPendingJobs: Number(process.env.MAX_PENDING_JOBS ?? DEFAULT_POOL_CONFIG.maxPendingJobs),
      minimumModelBattles: Number(process.env.MINIMUM_MODEL_BATTLES ?? DEFAULT_POOL_CONFIG.minimumModelBattles),
      eloScale: Number(process.env.SAMPLING_ELO_SCALE ?? DEFAULT_POOL_CONFIG.eloScale),
      samplingPolicyVersion: process.env.SAMPLING_POLICY_VERSION ?? DEFAULT_POOL_CONFIG.samplingPolicyVersion,
    },
    budget: {
      dailyApiSpendCapUsd: Number(process.env.DAILY_API_SPEND_CAP_USD ?? 10),
      dailyGenerationJobCap: Number(process.env.DAILY_GENERATION_JOB_CAP ?? 50),
      perModelHourlyCallLimit: Number(process.env.PER_MODEL_HOURLY_CALL_LIMIT ?? 10),
      generationPaused: (process.env.GENERATION_PAUSED ?? 'false') === 'true',
    },
  };
}
