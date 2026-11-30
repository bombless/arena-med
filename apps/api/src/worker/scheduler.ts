import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { ArenaDatabase } from '../db.js';

export interface EnqueueResult {
  enqueued: boolean;
  jobId?: string;
  canonicalModelId?: string;
  reason: string;
}

export function isGenerationPaused(db: ArenaDatabase, config: AppConfig): boolean {
  const row = db
    .prepare(`SELECT value FROM system_settings WHERE key = 'generation_paused'`)
    .get() as { value: string } | undefined;
  if (row) return row.value === 'true';
  return config.budget.generationPaused;
}

export function setGenerationPaused(db: ArenaDatabase, paused: boolean): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('generation_paused', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(paused ? 'true' : 'false', now);
}

/**
 * Evaluates pool inventory, fairness coverage, budget caps, and queue depth,
 * and enqueues at most one replenishment generation job inside the caller's transaction.
 */
export function evaluateAndEnqueueReplenishment(
  db: ArenaDatabase,
  config: AppConfig,
  promptId: string,
  promptVersion: string,
  triggerBattleId?: string,
  forceModelId?: string,
): EnqueueResult {
  if (isGenerationPaused(db, config)) {
    return { enqueued: false, reason: 'generation_paused' };
  }

  const now = new Date().toISOString();
  const todayPrefix = now.slice(0, 10);

  // Check global pending jobs cap
  const pendingRow = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM generation_jobs
       WHERE status IN ('queued', 'generating', 'rendering')`,
    )
    .get() as { cnt: number };

  if (pendingRow.cnt >= config.pool.maxPendingJobs) {
    return { enqueued: false, reason: 'max_pending_jobs_reached' };
  }

  // Check daily job cap
  const dailyJobsRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM generation_jobs WHERE created_at >= ?`)
    .get(`${todayPrefix}T00:00:00.000Z`) as { cnt: number };

  if (dailyJobsRow.cnt >= config.budget.dailyGenerationJobCap) {
    return { enqueued: false, reason: 'daily_job_cap_reached' };
  }

  // Check daily API spend cap
  const dailySpendRow = db
    .prepare(`SELECT COALESCE(SUM(cost_estimate_usd), 0) as total FROM generations WHERE created_at >= ?`)
    .get(`${todayPrefix}T00:00:00.000Z`) as { total: number };

  if (dailySpendRow.total >= config.budget.dailyApiSpendCapUsd) {
    return { enqueued: false, reason: 'daily_spend_cap_reached' };
  }

  // Count current ready pool size for active prompt + render profile
  const readyPoolRow = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM video_pool
       WHERE status = 'ready' AND prompt_version = ? AND render_profile_version = ?`,
    )
    .get(promptVersion, config.renderProfileVersion) as { cnt: number };

  // Find eligible models
  const eligibleModels = db
    .prepare(
      `SELECT
         mc.canonical_model_id,
         mc.eligible_since,
         COALESCE(mes.completed_battles, 0) as completed_battles,
         (SELECT COUNT(*) FROM video_pool vp
          WHERE vp.canonical_model_id = mc.canonical_model_id
            AND vp.status = 'ready'
            AND vp.prompt_version = ?
            AND vp.render_profile_version = ?) as ready_videos,
         (SELECT COUNT(*) FROM generation_jobs gj
          WHERE gj.canonical_model_id = mc.canonical_model_id
            AND gj.status IN ('queued', 'generating', 'rendering')) as active_jobs,
         (SELECT COUNT(*) FROM generation_jobs gj
          WHERE gj.canonical_model_id = mc.canonical_model_id
            AND gj.created_at >= ?) as recent_jobs_1h
       FROM model_catalog mc
       LEFT JOIN model_exposure_stats mes ON mes.canonical_model_id = mc.canonical_model_id
       WHERE mc.is_eligible = 1
         AND mc.capability_status = 'passed'
         AND mc.is_manually_excluded = 0`,
    )
    .all(
      promptVersion,
      config.renderProfileVersion,
      new Date(Date.now() - 3600_000).toISOString(),
    ) as Array<{
    canonical_model_id: string;
    eligible_since: string | null;
    completed_battles: number;
    ready_videos: number;
    active_jobs: number;
    recent_jobs_1h: number;
  }>;

  if (eligibleModels.length === 0) {
    return { enqueued: false, reason: 'no_eligible_models' };
  }

  const hasUncoveredModel = eligibleModels.some((m) => m.ready_videos === 0 && m.active_jobs === 0);
  const belowTarget = readyPoolRow.cnt + pendingRow.cnt < config.pool.targetPoolSize;
  const belowSoftCap = readyPoolRow.cnt < config.pool.softPoolCap;

  if (!forceModelId && !hasUncoveredModel && (!belowTarget || !belowSoftCap)) {
    return { enqueued: false, reason: 'pool_at_target_or_soft_cap' };
  }

  const candidates = eligibleModels.filter((m) => {
    if (forceModelId && m.canonical_model_id !== forceModelId) return false;
    if (m.active_jobs >= config.pool.perModelGenerationConcurrency) return false;
    if (m.recent_jobs_1h >= config.budget.perModelHourlyCallLimit) return false;
    return true;
  });

  if (candidates.length === 0) {
    return { enqueued: false, reason: 'all_eligible_models_throttled_or_busy' };
  }

  const targetBattles = Math.max(1, config.pool.minimumModelBattles);
  candidates.sort((a, b) => {
    // 1. Eligible models with 0 ready videos
    const aUncovered = a.ready_videos === 0 ? 0 : 1;
    const bUncovered = b.ready_videos === 0 ? 0 : 1;
    if (aUncovered !== bUncovered) return aUncovered - bUncovered;

    // 2. Lowest completed_battles / target_battles ratio
    const aRatio = a.completed_battles / targetBattles;
    const bRatio = b.completed_battles / targetBattles;
    if (Math.abs(aRatio - bRatio) > 1e-6) return aRatio - bRatio;

    // 3. Lowest ready video inventory
    if (a.ready_videos !== b.ready_videos) return a.ready_videos - b.ready_videos;

    // 4. Fewest recent jobs
    if (a.recent_jobs_1h !== b.recent_jobs_1h) return a.recent_jobs_1h - b.recent_jobs_1h;

    // 5. Random tie-breaker
    return Math.random() - 0.5;
  });

  const chosen = candidates[0]!;
  const jobId = crypto.randomUUID();
  const requestKey = triggerBattleId
    ? `battle:${triggerBattleId}:${chosen.canonical_model_id}`
    : `replenish:${chosen.canonical_model_id}:${jobId}`;

  db.prepare(
    `INSERT INTO generation_jobs (
       id, request_key, canonical_model_id, prompt_id, prompt_version,
       generation_profile_id, render_profile_version, seed, status,
       attempt_count, trigger_battle_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'default', ?, ?, 'queued', 0, ?, ?, ?)`,
  ).run(
    jobId,
    requestKey,
    chosen.canonical_model_id,
    promptId,
    promptVersion,
    config.renderProfileVersion,
    Math.floor(Math.random() * 1_000_000),
    triggerBattleId ?? null,
    now,
    now,
  );

  return {
    enqueued: true,
    jobId,
    canonicalModelId: chosen.canonical_model_id,
    reason: chosen.ready_videos === 0 ? 'uncovered_model' : 'coverage_replenishment',
  };
}
