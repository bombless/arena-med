import crypto from 'node:crypto';
import type { AliasReviewStatus } from '@hma/shared';
import type { AppConfig } from '../config.js';
import type { ArenaDatabase } from '../db.js';
import { ApiError } from '../service.js';
import { isGenerationPaused, setGenerationPaused } from '../worker/scheduler.js';

export class AdminService {
  constructor(
    private readonly db: ArenaDatabase,
    private readonly config: AppConfig,
  ) {}

  private logAudit(action: string, targetType: string, targetId: string | null, details: Record<string, unknown>): void {
    this.db
      .prepare(
        `INSERT INTO admin_audit_logs (id, action, target_type, target_id, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), action, targetType, targetId, JSON.stringify(details), new Date().toISOString());
  }

  getModelsOverview() {
    const sources = this.db.prepare('SELECT * FROM model_sources ORDER BY created_at ASC').all();
    const catalog = this.db
      .prepare('SELECT * FROM model_catalog ORDER BY is_eligible DESC, display_name ASC')
      .all();
    const pendingAliases = this.db
      .prepare(`SELECT * FROM model_aliases WHERE review_status = 'pending_review' ORDER BY updated_at DESC`)
      .all();
    const recentSyncRuns = this.db
      .prepare('SELECT * FROM model_sync_runs ORDER BY started_at DESC LIMIT 10')
      .all();

    return {
      sources,
      catalog,
      pendingAliases,
      recentSyncRuns,
    };
  }

  reviewAlias(aliasId: string, reviewStatus: AliasReviewStatus, canonicalModelId?: string) {
    const existing = this.db.prepare('SELECT * FROM model_aliases WHERE id = ?').get(aliasId) as
      | { id: string; canonical_model_id: string }
      | undefined;
    if (!existing) {
      throw new ApiError(404, 'ALIAS_NOT_FOUND', 'Alias record not found.');
    }

    const now = new Date().toISOString();
    const nextCanonical = canonicalModelId ?? existing.canonical_model_id;
    this.db
      .prepare(
        `UPDATE model_aliases
         SET review_status = ?, canonical_model_id = ?, match_method = 'manual', updated_at = ?
         WHERE id = ?`,
      )
      .run(reviewStatus, nextCanonical, now, aliasId);

    this.logAudit('review_alias', 'model_aliases', aliasId, { reviewStatus, canonicalModelId: nextCanonical });
    return { id: aliasId, reviewStatus, canonicalModelId: nextCanonical };
  }

  getGenerationJobs(status?: string, limit = 100) {
    const rows = status
      ? this.db
          .prepare('SELECT * FROM generation_jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?')
          .all(status, limit)
      : this.db.prepare('SELECT * FROM generation_jobs ORDER BY created_at DESC LIMIT ?').all(limit);

    const counts = this.db
      .prepare(`SELECT status, COUNT(*) as count FROM generation_jobs GROUP BY status`)
      .all() as Array<{ status: string; count: number }>;

    return { jobs: rows, counts };
  }

  retryGenerationJob(jobId: string) {
    const job = this.db.prepare('SELECT * FROM generation_jobs WHERE id = ?').get(jobId) as
      | { id: string; status: string; generation_id: string | null }
      | undefined;
    if (!job) {
      throw new ApiError(404, 'JOB_NOT_FOUND', 'Generation job not found.');
    }

    const now = new Date().toISOString();
    // Preserves generation_id so render-stage retries reuse saved source code without re-calling LLM
    this.db
      .prepare(
        `UPDATE generation_jobs
         SET status = 'queued',
             next_retry_at = NULL,
             lease_owner = NULL,
             lease_expires_at = NULL,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(now, jobId);

    this.logAudit('retry_generation_job', 'generation_jobs', jobId, {
      previousStatus: job.status,
      reusedGenerationId: job.generation_id,
    });

    return { id: jobId, status: 'queued', reusedGenerationId: job.generation_id };
  }

  getPoolOverview() {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const poolCounts = this.db
      .prepare(`SELECT status, COUNT(*) as count FROM video_pool GROUP BY status`)
      .all() as Array<{ status: string; count: number }>;

    const perModel = this.db
      .prepare(
        `SELECT
           mc.canonical_model_id,
           mc.display_name,
           mc.is_eligible,
           mc.capability_status,
           COALESCE(mes.assigned_battles, 0) as assigned_battles,
           COALESCE(mes.completed_battles, 0) as completed_battles,
           COALESCE(mes.skipped_battles, 0) as skipped_battles,
           (SELECT COUNT(*) FROM video_pool vp WHERE vp.canonical_model_id = mc.canonical_model_id AND vp.status = 'ready') as ready_videos,
           (SELECT COUNT(*) FROM generation_jobs gj WHERE gj.canonical_model_id = mc.canonical_model_id AND gj.status IN ('queued', 'generating', 'rendering')) as pending_jobs
         FROM model_catalog mc
         LEFT JOIN model_exposure_stats mes ON mes.canonical_model_id = mc.canonical_model_id
         ORDER BY mc.is_eligible DESC, completed_battles ASC`,
      )
      .all();

    const dailyJobs = (
      this.db
        .prepare(`SELECT COUNT(*) as cnt FROM generation_jobs WHERE created_at >= ?`)
        .get(`${todayPrefix}T00:00:00.000Z`) as { cnt: number }
    ).cnt;

    const dailySpendUsd = (
      this.db
        .prepare(`SELECT COALESCE(SUM(cost_estimate_usd), 0) as total FROM generations WHERE created_at >= ?`)
        .get(`${todayPrefix}T00:00:00.000Z`) as { total: number }
    ).total;

    return {
      config: this.config.pool,
      budget: {
        ...this.config.budget,
        generationPaused: isGenerationPaused(this.db, this.config),
        dailyJobsUsed: dailyJobs,
        dailySpendUsedUsd: dailySpendUsd,
      },
      poolCounts,
      perModel,
    };
  }

  getSamplingOverview(limit = 50) {
    const decisions = this.db
      .prepare('SELECT * FROM sampling_decisions ORDER BY created_at DESC LIMIT ?')
      .all(limit);
    const exposure = this.db
      .prepare('SELECT * FROM model_exposure_stats ORDER BY completed_battles DESC')
      .all();
    return { decisions, exposure };
  }

  setPaused(paused: boolean) {
    setGenerationPaused(this.db, paused);
    this.logAudit('set_generation_paused', 'system_settings', 'generation_paused', { paused });
    return { generationPaused: paused };
  }
}
