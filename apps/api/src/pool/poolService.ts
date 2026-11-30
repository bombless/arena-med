import crypto from 'node:crypto';
import type {
  BattleDetailResponse,
  BattlePromptDTO,
  CreateBattleRequest,
  OpaqueBattleVideoDTO,
} from '@hma/shared';
import type { AppConfig } from '../config.js';
import type { ArenaDatabase } from '../db.js';
import { ApiError } from '../service.js';
import { evaluateAndEnqueueReplenishment } from '../worker/scheduler.js';
import {
  sampleBattlePair,
  type SamplerModelCandidate,
  type SamplerVideoCandidate,
} from './sampler.js';

export class PoolNotReadyError extends Error {
  constructor(
    public readonly retryAfterSeconds = 15,
    message = 'A new battle is not available yet.',
  ) {
    super(message);
  }
}

export class DynamicPoolService {
  constructor(
    private readonly db: ArenaDatabase,
    private readonly config: AppConfig,
  ) {}

  private mediaUrl(opaqueId: string): string {
    return `${this.config.publicMediaBaseUrl}/${encodeURIComponent(opaqueId)}.mp4`;
  }

  private getActivePrompt(promptVersion?: string): BattlePromptDTO | null {
    const row = promptVersion
      ? (this.db
          .prepare('SELECT id, version, title FROM prompts WHERE version = ? LIMIT 1')
          .get(promptVersion) as BattlePromptDTO | undefined)
      : (this.db
          .prepare('SELECT id, version, title FROM prompts WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1')
          .get() as BattlePromptDTO | undefined);
    return row ?? null;
  }

  private countTotalVotes(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM votes WHERE is_demo = 0').get() as { cnt: number };
    return row.cnt;
  }

  createBattle(req: CreateBattleRequest): BattleDetailResponse {
    const prompt = this.getActivePrompt(req.promptVersion);
    if (!prompt) {
      throw new ApiError(404, 'NO_ACTIVE_PROMPT', 'No active prompt version configured.');
    }

    const tx = this.db.transaction((): BattleDetailResponse => {
      if (req.idempotencyKey) {
        const existing = this.db
          .prepare('SELECT id FROM battles WHERE idempotency_key = ?')
          .get(req.idempotencyKey) as { id: string } | undefined;
        if (existing) {
          return this.getBattleById(existing.id);
        }
      }

      // Load ready videos from video_pool for active prompt + render profile
      const poolRows = this.db
        .prepare(
          `SELECT
             vp.id as pool_id,
             vp.video_id,
             vp.opaque_id,
             vp.video_path,
             vp.duration_ms,
             vp.width,
             vp.height,
             vp.fps,
             vp.canonical_model_id,
             vp.assigned_battle_uses,
             vp.completed_battle_uses,
             COALESCE(mes.completed_battles, 0) as model_completed_battles,
             COALESCE(mes.assigned_battles, 0) as model_assigned_battles,
             COALESCE(mr.rating, ?) as elo_rating,
             mc.eligible_since
           FROM video_pool vp
           JOIN model_catalog mc ON mc.canonical_model_id = vp.canonical_model_id
           LEFT JOIN model_exposure_stats mes ON mes.canonical_model_id = vp.canonical_model_id
           LEFT JOIN models m ON m.canonical_model_id = vp.canonical_model_id
           LEFT JOIN model_ratings mr ON mr.model_id = m.id
           WHERE vp.status = 'ready'
             AND vp.prompt_version = ?
             AND vp.render_profile_version = ?
             AND mc.is_eligible = 1
             AND mc.is_manually_excluded = 0`,
        )
        .all(
          this.config.eloInitialRating,
          prompt.version,
          this.config.renderProfileVersion,
        ) as Array<{
        pool_id: string;
        video_id: string;
        opaque_id: string;
        video_path: string;
        duration_ms: number;
        width: number;
        height: number;
        fps: number;
        canonical_model_id: string;
        assigned_battle_uses: number;
        completed_battle_uses: number;
        model_completed_battles: number;
        model_assigned_battles: number;
        elo_rating: number;
        eligible_since: string | null;
      }>;

      const byModel = new Map<string, SamplerModelCandidate>();
      for (const r of poolRows) {
        let modelCand = byModel.get(r.canonical_model_id);
        if (!modelCand) {
          const isNewcomer = r.model_completed_battles < Math.max(2, Math.floor(this.config.pool.minimumModelBattles / 2));
          modelCand = {
            canonicalModelId: r.canonical_model_id,
            completedBattles: r.model_completed_battles,
            assignedBattles: r.model_assigned_battles,
            eloRating: r.elo_rating,
            isNewcomer,
            videos: [],
          };
          byModel.set(r.canonical_model_id, modelCand);
        }
        const vid: SamplerVideoCandidate = {
          poolId: r.pool_id,
          videoId: r.video_id,
          opaqueId: r.opaque_id,
          videoPath: r.video_path,
          durationMs: r.duration_ms,
          width: r.width,
          height: r.height,
          fps: r.fps,
          completedBattleUses: r.completed_battle_uses,
          assignedBattleUses: r.assigned_battle_uses,
        };
        modelCand.videos.push(vid);
      }

      const candidates = Array.from(byModel.values());
      if (candidates.length < 2) {
        throw new PoolNotReadyError(15, 'A new battle is not available yet.');
      }

      // Compute historical pair completed counts
      const pairRows = this.db
        .prepare(
          `SELECT server_model_a_id, server_model_b_id, COUNT(*) as cnt
           FROM battles
           WHERE status = 'voted'
             AND server_model_a_id IS NOT NULL
             AND server_model_b_id IS NOT NULL
           GROUP BY server_model_a_id, server_model_b_id`,
        )
        .all() as Array<{ server_model_a_id: string; server_model_b_id: string; cnt: number }>;

      const pairCounts = new Map<string, number>();
      for (const p of pairRows) {
        const key = [p.server_model_a_id, p.server_model_b_id].sort().join('::');
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + p.cnt);
      }

      const sampled = sampleBattlePair(candidates, pairCounts, {
        targetBattles: this.config.pool.minimumModelBattles,
        eloScale: this.config.pool.eloScale,
        policyVersion: this.config.pool.samplingPolicyVersion,
      });

      if (!sampled) {
        throw new PoolNotReadyError(15, 'A new battle is not available yet.');
      }

      const battleId = crypto.randomUUID();
      const now = new Date().toISOString();

      this.db
        .prepare(
          `INSERT INTO battles (
             id, prompt_id, video_a_id, video_b_id, status, is_demo,
             idempotency_key, server_model_a_id, server_model_b_id,
             sampling_policy_version, created_at
           ) VALUES (?, ?, ?, ?, 'open', 0, ?, ?, ?, ?, ?)`,
        )
        .run(
          battleId,
          prompt.id,
          sampled.videoA.videoId,
          sampled.videoB.videoId,
          req.idempotencyKey ?? null,
          sampled.modelA.canonicalModelId,
          sampled.modelB.canonicalModelId,
          sampled.policyVersion,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO sampling_decisions (
             id, battle_id, policy_version, model_a_id, model_b_id,
             model_a_weight, model_b_weight, pair_repeat_count,
             selection_reason, prng_seed, decision_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          battleId,
          sampled.policyVersion,
          sampled.modelA.canonicalModelId,
          sampled.modelB.canonicalModelId,
          sampled.modelAWeight,
          sampled.modelBWeight,
          sampled.pairRepeatCount,
          sampled.selectionReason,
          sampled.prngSeed,
          JSON.stringify({
            videoAId: sampled.videoA.videoId,
            videoBId: sampled.videoB.videoId,
          }),
          now,
        );

      // Atomically increment assigned-use counts for videos & models
      const incPool = this.db.prepare(
        `UPDATE video_pool SET assigned_battle_uses = assigned_battle_uses + 1 WHERE id = ?`,
      );
      incPool.run(sampled.videoA.poolId);
      incPool.run(sampled.videoB.poolId);

      const upsertExposure = this.db.prepare(
        `INSERT INTO model_exposure_stats (canonical_model_id, assigned_battles, last_assigned_at, updated_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(canonical_model_id) DO UPDATE SET
           assigned_battles = assigned_battles + 1,
           last_assigned_at = excluded.last_assigned_at,
           updated_at = excluded.updated_at`,
      );
      upsertExposure.run(sampled.modelA.canonicalModelId, now, now);
      upsertExposure.run(sampled.modelB.canonicalModelId, now, now);

      // Transactional outbox: enqueue at most 1 replenishment generation job
      if (this.config.pool.newVideosPerBattle > 0) {
        evaluateAndEnqueueReplenishment(this.db, this.config, prompt.id, prompt.version, battleId);
      }

      const dtoA: OpaqueBattleVideoDTO = {
        videoUrl: this.mediaUrl(sampled.videoA.opaqueId),
        durationMs: sampled.videoA.durationMs,
        width: sampled.videoA.width,
        height: sampled.videoA.height,
        fps: sampled.videoA.fps,
      };
      const dtoB: OpaqueBattleVideoDTO = {
        videoUrl: this.mediaUrl(sampled.videoB.opaqueId),
        durationMs: sampled.videoB.durationMs,
        width: sampled.videoB.width,
        height: sampled.videoB.height,
        fps: sampled.videoB.fps,
      };

      return {
        battleId,
        status: 'ready',
        prompt,
        videos: { A: dtoA, B: dtoB },
        totalVotes: this.countTotalVotes(),
      };
    });

    return tx();
  }

  getBattleById(battleId: string): BattleDetailResponse {
    const row = this.db
      .prepare(
        `SELECT
           b.id as battle_id,
           b.status,
           p.id as prompt_id,
           p.version as prompt_version,
           p.title as prompt_title,
           va.id as va_id,
           COALESCE(va.opaque_id, va.id) as va_opaque_id,
           va.duration_ms as va_duration_ms,
           va.width as va_width,
           va.height as va_height,
           va.fps as va_fps,
           vb.id as vb_id,
           COALESCE(vb.opaque_id, vb.id) as vb_opaque_id,
           vb.duration_ms as vb_duration_ms,
           vb.width as vb_width,
           vb.height as vb_height,
           vb.fps as vb_fps,
           v.choice as vote_choice
         FROM battles b
         JOIN prompts p ON p.id = b.prompt_id
         JOIN videos va ON va.id = b.video_a_id
         JOIN videos vb ON vb.id = b.video_b_id
         LEFT JOIN votes v ON v.battle_id = b.id
         WHERE b.id = ?`,
      )
      .get(battleId) as
      | {
          battle_id: string;
          status: string;
          prompt_id: string;
          prompt_version: string;
          prompt_title: string;
          va_id: string;
          va_opaque_id: string;
          va_duration_ms: number;
          va_width: number;
          va_height: number;
          va_fps: number;
          vb_id: string;
          vb_opaque_id: string;
          vb_duration_ms: number;
          vb_width: number;
          vb_height: number;
          vb_fps: number;
          vote_choice: BattleDetailResponse['choice'] | null;
        }
      | undefined;

    if (!row) {
      throw new ApiError(404, 'BATTLE_NOT_FOUND', 'Battle not found.');
    }

    const mappedStatus: BattleDetailResponse['status'] =
      row.status === 'voted' ? 'voted' : row.status === 'skipped' ? 'skipped' : 'ready';

    let revealedModels: BattleDetailResponse['revealedModels'];
    if (mappedStatus === 'voted' && this.config.publicRevealHistory) {
      const mRows = this.db
        .prepare(
          `SELECT v.id as video_id, m.id as model_id, m.display_name, m.provider
           FROM videos v
           JOIN generations g ON g.id = v.generation_id
           JOIN models m ON m.id = g.model_id
           WHERE v.id IN (?, ?)`,
        )
        .all(row.va_id, row.vb_id) as Array<{
        video_id: string;
        model_id: string;
        display_name: string;
        provider: string;
      }>;
      const mA = mRows.find((m) => m.video_id === row.va_id);
      const mB = mRows.find((m) => m.video_id === row.vb_id);
      if (mA && mB) {
        revealedModels = {
          modelA: { id: mA.model_id, displayName: mA.display_name, provider: mA.provider },
          modelB: { id: mB.model_id, displayName: mB.display_name, provider: mB.provider },
        };
      }
    }

    return {
      battleId: row.battle_id,
      status: mappedStatus,
      prompt: {
        id: row.prompt_id,
        version: row.prompt_version,
        title: row.prompt_title,
      },
      videos: {
        A: {
          videoUrl: this.mediaUrl(row.va_opaque_id),
          durationMs: row.va_duration_ms,
          width: row.va_width,
          height: row.va_height,
          fps: row.va_fps,
        },
        B: {
          videoUrl: this.mediaUrl(row.vb_opaque_id),
          durationMs: row.vb_duration_ms,
          width: row.vb_width,
          height: row.vb_height,
          fps: row.vb_fps,
        },
      },
      totalVotes: this.countTotalVotes(),
      ...(row.vote_choice ? { choice: row.vote_choice } : {}),
      ...(revealedModels ? { revealedModels } : {}),
    };
  }

  getMediaFileByOpaqueId(opaqueId: string): string | null {
    const cleanId = opaqueId.replace(/\.mp4$/i, '');
    const poolRow = this.db
      .prepare(`SELECT video_path FROM video_pool WHERE opaque_id = ? LIMIT 1`)
      .get(cleanId) as { video_path: string } | undefined;
    if (poolRow) return poolRow.video_path;

    const vidRow = this.db
      .prepare(`SELECT video_path FROM videos WHERE opaque_id = ? OR id = ? LIMIT 1`)
      .get(cleanId, cleanId) as { video_path: string } | undefined;
    return vidRow?.video_path ?? null;
  }
}
