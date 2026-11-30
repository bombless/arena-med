import crypto from 'node:crypto';
import {
  computeEloUpdate,
  type BattleHistoryItemDTO,
  type BattleHistoryResponse,
  type BattlePromptDTO,
  type LeaderboardEntryDTO,
  type LeaderboardResponse,
  type ModelRatingSeries,
  type NextBattleResponse,
  type RatingsHistoryResponse,
  type SkipRequest,
  type StatsOverviewResponse,
  type VoteChoice,
  type VoteRequest,
  type VoteResponse,
} from '@hma/shared';
import type { AppConfig } from './config.js';
import type { ArenaDatabase } from './db.js';

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface EligibleVideoRow {
  video_id: string;
  video_path: string;
  duration_ms: number;
  width: number;
  height: number;
  fps: number;
  is_demo: number;
  model_id: string;
  scored_matches: number;
}

interface BattleRow {
  id: string;
  prompt_id: string;
  video_a_id: string;
  video_b_id: string;
  status: string;
  is_demo: number;
}

interface VideoModelRow {
  video_id: string;
  model_id: string;
  display_name: string;
  provider: string;
  prompt_id: string;
}

interface RatingRow {
  model_id: string;
  rating: number;
  scored_matches: number;
  wins: number;
  losses: number;
  ties: number;
  both_bad_count: number;
  last_battle_at: string | null;
}

export function hashVoterToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export class ArenaService {
  constructor(
    private readonly db: ArenaDatabase,
    private readonly config: AppConfig,
  ) {}

  private videoUrl(videoPath: string): string {
    const clean = videoPath.replace(/^\/+/, '');
    return `${this.config.publicVideoBaseUrl}/${clean}`;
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

  private countTotalVotes(includeDemo: boolean): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM votes WHERE is_demo = ?')
      .get(includeDemo ? 1 : 0) as { cnt: number };
    return row.cnt;
  }

  private hasRealModels(): boolean {
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM models WHERE is_active = 1 AND is_demo = 0')
      .get() as { cnt: number };
    return row.cnt > 0;
  }

  getNextBattle(promptVersion?: string): NextBattleResponse {
    const prompt = this.getActivePrompt(promptVersion);
    if (!prompt) {
      throw new ApiError(404, 'NO_ACTIVE_PROMPT', 'No active prompt version configured.');
    }

    const allVideos = this.db
      .prepare(
        `SELECT
          v.id as video_id,
          v.video_path,
          v.duration_ms,
          v.width,
          v.height,
          v.fps,
          v.is_demo,
          m.id as model_id,
          COALESCE(mr.scored_matches, 0) as scored_matches
        FROM videos v
        JOIN generations g ON g.id = v.generation_id
        JOIN models m ON m.id = g.model_id
        LEFT JOIN model_ratings mr ON mr.model_id = m.id
        WHERE g.prompt_id = ?
          AND v.is_eligible = 1
          AND m.is_active = 1
          AND g.status = 'rendered'`,
      )
      .all(prompt.id) as EligibleVideoRow[];

    const realVideos = allVideos.filter((v) => v.is_demo === 0);
    const realModelIds = new Set(realVideos.map((v) => v.model_id));
    const useDemo = realModelIds.size < 2;
    const pool = useDemo ? allVideos.filter((v) => v.is_demo === 1) : realVideos;

    const byModel = new Map<string, EligibleVideoRow[]>();
    for (const v of pool) {
      const list = byModel.get(v.model_id) ?? [];
      list.push(v);
      byModel.set(v.model_id, list);
    }

    const modelEntries = Array.from(byModel.entries());
    if (modelEntries.length < 2) {
      throw new ApiError(
        404,
        'INSUFFICIENT_MODELS',
        'At least 2 active models with eligible videos are required to start a battle.',
      );
    }

    // Weighted sampling favoring models with fewer scored matches
    const pickWeightedModel = (candidates: [string, EligibleVideoRow[]][]): [string, EligibleVideoRow[]] => {
      const weights = candidates.map(([, vids]) => {
        const matches = vids[0]?.scored_matches ?? 0;
        return 1 / (1 + matches * 0.35);
      });
      const totalWeight = weights.reduce((acc, w) => acc + w, 0);
      let r = Math.random() * totalWeight;
      for (let i = 0; i < candidates.length; i++) {
        r -= weights[i]!;
        if (r <= 0) return candidates[i]!;
      }
      return candidates[candidates.length - 1]!;
    };

    const firstModel = pickWeightedModel(modelEntries);
    const remainingModels = modelEntries.filter(([mId]) => mId !== firstModel[0]);
    const secondModel = pickWeightedModel(remainingModels);

    const pickRandomVideo = (vids: EligibleVideoRow[]): EligibleVideoRow =>
      vids[Math.floor(Math.random() * vids.length)]!;

    const vid1 = pickRandomVideo(firstModel[1]);
    const vid2 = pickRandomVideo(secondModel[1]);

    // Randomize A/B left-right placement
    const swap = Math.random() < 0.5;
    const videoA = swap ? vid2 : vid1;
    const videoB = swap ? vid1 : vid2;

    const battleId = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO battles (id, prompt_id, video_a_id, video_b_id, status, is_demo, created_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(battleId, prompt.id, videoA.video_id, videoB.video_id, useDemo ? 1 : 0, now);

    return {
      battleId,
      prompt,
      videoA: {
        id: videoA.video_id,
        url: this.videoUrl(videoA.video_path),
        durationMs: videoA.duration_ms,
        width: videoA.width,
        height: videoA.height,
        fps: videoA.fps,
        isDemo: videoA.is_demo === 1,
      },
      videoB: {
        id: videoB.video_id,
        url: this.videoUrl(videoB.video_path),
        durationMs: videoB.duration_ms,
        width: videoB.width,
        height: videoB.height,
        fps: videoB.fps,
        isDemo: videoB.is_demo === 1,
      },
      totalVotes: this.countTotalVotes(useDemo),
      hasDemoData: useDemo,
    };
  }

  submitVote(battleId: string, req: VoteRequest): VoteResponse {
    const voterHash = hashVoterToken(req.voterToken);

    const tx = this.db.transaction((): VoteResponse => {
      if (req.idempotencyKey) {
        const existingIdemp = this.db
          .prepare('SELECT battle_id, choice, is_demo FROM votes WHERE idempotency_key = ?')
          .get(req.idempotencyKey) as { battle_id: string; choice: VoteChoice; is_demo: number } | undefined;
        if (existingIdemp) {
          return {
            status: 'duplicate',
            battleId: existingIdemp.battle_id,
            choice: existingIdemp.choice,
            totalVotes: this.countTotalVotes(existingIdemp.is_demo === 1),
          };
        }
      }

      const battle = this.db
        .prepare('SELECT id, prompt_id, video_a_id, video_b_id, status, is_demo FROM battles WHERE id = ?')
        .get(battleId) as BattleRow | undefined;

      if (!battle) {
        throw new ApiError(404, 'BATTLE_NOT_FOUND', 'Battle not found.');
      }

      if (battle.status === 'voted') {
        throw new ApiError(409, 'ALREADY_VOTED', 'This battle has already been voted on.');
      }

      if (battle.status !== 'open') {
        throw new ApiError(409, 'BATTLE_NOT_OPEN', `Battle is in '${battle.status}' state.`);
      }

      const videoStmt = this.db.prepare(
        `SELECT v.id as video_id, m.id as model_id, m.display_name, m.provider, g.prompt_id
         FROM videos v
         JOIN generations g ON g.id = v.generation_id
         JOIN models m ON m.id = g.model_id
         WHERE v.id = ?`,
      );

      const metaA = videoStmt.get(battle.video_a_id) as VideoModelRow | undefined;
      const metaB = videoStmt.get(battle.video_b_id) as VideoModelRow | undefined;

      if (!metaA || !metaB) {
        throw new ApiError(500, 'INVALID_BATTLE_VIDEOS', 'Battle references missing videos.');
      }
      if (metaA.model_id === metaB.model_id) {
        throw new ApiError(400, 'SAME_MODEL_BATTLE', 'Both videos belong to the same model.');
      }

      const now = new Date().toISOString();
      const voteId = crypto.randomUUID();

      const getOrInitRating = (modelId: string): RatingRow => {
        const existing = this.db
          .prepare('SELECT * FROM model_ratings WHERE model_id = ?')
          .get(modelId) as RatingRow | undefined;
        if (existing) return existing;

        this.db
          .prepare(
            `INSERT INTO model_ratings (model_id, rating, scored_matches, wins, losses, ties, both_bad_count, last_battle_at, updated_at)
             VALUES (?, ?, 0, 0, 0, 0, 0, NULL, ?)`,
          )
          .run(modelId, this.config.eloInitialRating, now);

        return {
          model_id: modelId,
          rating: this.config.eloInitialRating,
          scored_matches: 0,
          wins: 0,
          losses: 0,
          ties: 0,
          both_bad_count: 0,
          last_battle_at: null,
          updated_at: now,
        } as RatingRow & { updated_at: string };
      };

      const ratingA = getOrInitRating(metaA.model_id);
      const ratingB = getOrInitRating(metaB.model_id);

      const elo = computeEloUpdate({
        ratingA: ratingA.rating,
        ratingB: ratingB.rating,
        choice: req.choice,
        kFactor: this.config.eloKFactor,
      });

      this.db
        .prepare(
          `INSERT INTO votes (id, battle_id, voter_token_hash, idempotency_key, choice, is_demo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(voteId, battle.id, voterHash, req.idempotencyKey ?? null, req.choice, battle.is_demo, now);

      this.db
        .prepare(`UPDATE battles SET status = 'voted', completed_at = ? WHERE id = ?`)
        .run(now, battle.id);

      // Update video_pool completed_battle_uses and model_exposure_stats (completed_battles)
      this.db
        .prepare(
          `UPDATE video_pool SET completed_battle_uses = completed_battle_uses + 1
           WHERE video_id IN (?, ?)`,
        )
        .run(battle.video_a_id, battle.video_b_id);

      const canonicalRows = this.db
        .prepare(`SELECT id, COALESCE(canonical_model_id, id) as cid FROM models WHERE id IN (?, ?)`)
        .all(metaA.model_id, metaB.model_id) as Array<{ id: string; cid: string }>;
      const upsertExposure = this.db.prepare(
        `INSERT INTO model_exposure_stats (canonical_model_id, completed_battles, recent_completed_battles, last_completed_at, updated_at)
         VALUES (?, 1, 1, ?, ?)
         ON CONFLICT(canonical_model_id) DO UPDATE SET
           completed_battles = completed_battles + 1,
           recent_completed_battles = recent_completed_battles + 1,
           last_completed_at = excluded.last_completed_at,
           updated_at = excluded.updated_at`,
      );
      for (const cr of canonicalRows) {
        upsertExposure.run(cr.cid, now, now);
      }

      if (elo.applied) {
        const insertEvent = this.db.prepare(
          `INSERT INTO rating_events (id, vote_id, model_id, rating_before, rating_after, delta, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        insertEvent.run(crypto.randomUUID(), voteId, metaA.model_id, ratingA.rating, elo.ratingAfterA, elo.deltaA, now);
        insertEvent.run(crypto.randomUUID(), voteId, metaB.model_id, ratingB.rating, elo.ratingAfterB, elo.deltaB, now);

        const updateRating = this.db.prepare(
          `UPDATE model_ratings
           SET rating = ?,
               scored_matches = scored_matches + 1,
               wins = wins + ?,
               losses = losses + ?,
               ties = ties + ?,
               last_battle_at = ?,
               updated_at = ?
           WHERE model_id = ?`,
        );

        const aWin = req.choice === 'A_WIN' ? 1 : 0;
        const bWin = req.choice === 'B_WIN' ? 1 : 0;
        const isTie = req.choice === 'TIE' ? 1 : 0;

        updateRating.run(elo.ratingAfterA, aWin, bWin, isTie, now, now, metaA.model_id);
        updateRating.run(elo.ratingAfterB, bWin, aWin, isTie, now, now, metaB.model_id);
      } else {
        // BOTH_BAD: do not update Elo or scored_matches, only track both_bad_count
        const updateBothBad = this.db.prepare(
          `UPDATE model_ratings
           SET both_bad_count = both_bad_count + 1,
               last_battle_at = ?,
               updated_at = ?
           WHERE model_id = ?`,
        );
        updateBothBad.run(now, now, metaA.model_id);
        updateBothBad.run(now, now, metaB.model_id);
      }

      return {
        status: 'recorded',
        battleId: battle.id,
        choice: req.choice,
        totalVotes: this.countTotalVotes(battle.is_demo === 1),
        revealedModels: this.config.publicRevealHistory
          ? {
              modelA: { id: metaA.model_id, displayName: metaA.display_name, provider: metaA.provider },
              modelB: { id: metaB.model_id, displayName: metaB.display_name, provider: metaB.provider },
            }
          : undefined,
      };
    });

    return tx();
  }

  skipBattle(battleId: string, req?: SkipRequest): { status: 'skipped'; battleId: string } {
    const now = new Date().toISOString();
    const voterHash = req?.voterToken ? hashVoterToken(req.voterToken) : null;

    const tx = this.db.transaction(() => {
      const battle = this.db
        .prepare('SELECT id, status, server_model_a_id, server_model_b_id FROM battles WHERE id = ?')
        .get(battleId) as
        | { id: string; status: string; server_model_a_id: string | null; server_model_b_id: string | null }
        | undefined;
      if (!battle) {
        throw new ApiError(404, 'BATTLE_NOT_FOUND', 'Battle not found.');
      }
      if (battle.status === 'open') {
        this.db.prepare(`UPDATE battles SET status = 'skipped', completed_at = ? WHERE id = ?`).run(now, battleId);
        this.db
          .prepare(`INSERT INTO skip_events (id, battle_id, voter_token_hash, created_at) VALUES (?, ?, ?, ?)`)
          .run(crypto.randomUUID(), battleId, voterHash, now);

        const skipExposure = this.db.prepare(
          `INSERT INTO model_exposure_stats (canonical_model_id, skipped_battles, updated_at)
           VALUES (?, 1, ?)
           ON CONFLICT(canonical_model_id) DO UPDATE SET
             skipped_battles = skipped_battles + 1,
             updated_at = excluded.updated_at`,
        );
        if (battle.server_model_a_id) skipExposure.run(battle.server_model_a_id, now);
        if (battle.server_model_b_id) skipExposure.run(battle.server_model_b_id, now);
      }
    });

    tx();
    return { status: 'skipped', battleId };
  }

  getLeaderboard(promptVersion?: string): LeaderboardResponse {
    const availablePrompts = this.db
      .prepare('SELECT id, version, title FROM prompts ORDER BY created_at DESC')
      .all() as BattlePromptDTO[];

    const useDemo = !this.hasRealModels();

    const rows = this.db
      .prepare(
        `SELECT
          m.id as model_id,
          m.display_name,
          m.provider,
          m.provider_model_id,
          m.model_version,
          m.is_demo,
          COALESCE(mr.rating, ?) as rating,
          COALESCE(mr.scored_matches, 0) as scored_matches,
          COALESCE(mr.wins, 0) as wins,
          COALESCE(mr.losses, 0) as losses,
          COALESCE(mr.ties, 0) as ties,
          COALESCE(mr.both_bad_count, 0) as both_bad_count,
          mr.last_battle_at
        FROM models m
        LEFT JOIN model_ratings mr ON mr.model_id = m.id
        WHERE m.is_active = 1 AND m.is_demo = ?
        ORDER BY COALESCE(mr.rating, ?) DESC, COALESCE(mr.scored_matches, 0) DESC, m.display_name ASC`,
      )
      .all(this.config.eloInitialRating, useDemo ? 1 : 0, this.config.eloInitialRating) as Array<{
      model_id: string;
      display_name: string;
      provider: string;
      provider_model_id: string;
      model_version: string | null;
      is_demo: number;
      rating: number;
      scored_matches: number;
      wins: number;
      losses: number;
      ties: number;
      both_bad_count: number;
      last_battle_at: string | null;
    }>;

    const entries: LeaderboardEntryDTO[] = rows.map((r, idx) => {
      const decisive = r.wins + r.losses;
      return {
        rank: idx + 1,
        modelId: r.model_id,
        displayName: r.display_name,
        provider: r.provider,
        providerModelId: r.provider_model_id,
        modelVersion: r.model_version,
        rating: Math.round(r.rating),
        scoredMatches: r.scored_matches,
        wins: r.wins,
        losses: r.losses,
        ties: r.ties,
        bothBadCount: r.both_bad_count,
        winRate: decisive > 0 ? Number((r.wins / decisive).toFixed(4)) : null,
        scoreRate: r.scored_matches > 0 ? Number(((r.wins + 0.5 * r.ties) / r.scored_matches).toFixed(4)) : null,
        tieRate: r.scored_matches > 0 ? Number((r.ties / r.scored_matches).toFixed(4)) : null,
        lastBattleAt: r.last_battle_at,
        isLowSample: r.scored_matches < this.config.minSampleThreshold,
        isDemo: r.is_demo === 1,
      };
    });

    return {
      promptVersion: promptVersion ?? availablePrompts[0]?.version ?? null,
      availablePrompts,
      minSampleThreshold: this.config.minSampleThreshold,
      entries,
      hasDemoData: useDemo,
      updatedAt: new Date().toISOString(),
    };
  }

  getStatsOverview(): StatsOverviewResponse {
    const useDemo = !this.hasRealModels();
    const demoFlag = useDemo ? 1 : 0;

    const distRows = this.db
      .prepare('SELECT choice, COUNT(*) as cnt FROM votes WHERE is_demo = ? GROUP BY choice')
      .all(demoFlag) as Array<{ choice: VoteChoice; cnt: number }>;

    const distribution = { A_WIN: 0, B_WIN: 0, TIE: 0, BOTH_BAD: 0 };
    for (const r of distRows) {
      distribution[r.choice] = r.cnt;
    }

    const totalVotes = distribution.A_WIN + distribution.B_WIN + distribution.TIE + distribution.BOTH_BAD;
    const scoredVotes = distribution.A_WIN + distribution.B_WIN + distribution.TIE;

    const battleCounts = this.db
      .prepare(
        `SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) as skipped
        FROM battles WHERE is_demo = ?`,
      )
      .get(demoFlag) as { total: number; skipped: number | null };

    const activeModels = (
      this.db
        .prepare('SELECT COUNT(*) as cnt FROM models WHERE is_active = 1 AND is_demo = ?')
        .get(demoFlag) as { cnt: number }
    ).cnt;

    const eligibleVideos = (
      this.db
        .prepare('SELECT COUNT(*) as cnt FROM videos WHERE is_eligible = 1 AND is_demo = ?')
        .get(demoFlag) as { cnt: number }
    ).cnt;

    return {
      totalVotes,
      scoredVotes,
      totalBattles: battleCounts.total,
      skippedBattles: battleCounts.skipped ?? 0,
      activeModels,
      eligibleVideos,
      distribution,
      hasDemoData: useDemo,
      updatedAt: new Date().toISOString(),
    };
  }

  getRatingsHistory(promptVersion?: string): RatingsHistoryResponse {
    const useDemo = !this.hasRealModels();
    const demoFlag = useDemo ? 1 : 0;

    const models = this.db
      .prepare('SELECT id, display_name, is_demo FROM models WHERE is_active = 1 AND is_demo = ? ORDER BY display_name ASC')
      .all(demoFlag) as Array<{ id: string; display_name: string; is_demo: number }>;

    const eventStmt = this.db.prepare(
      `SELECT re.vote_id, re.rating_after, re.created_at
       FROM rating_events re
       JOIN votes v ON v.id = re.vote_id
       JOIN battles b ON b.id = v.battle_id
       JOIN prompts p ON p.id = b.prompt_id
       WHERE re.model_id = ?
         AND (? IS NULL OR p.version = ?)
       ORDER BY re.created_at ASC`,
    );

    const series: ModelRatingSeries[] = models.map((m) => {
      const events = eventStmt.all(m.id, promptVersion ?? null, promptVersion ?? null) as Array<{
        vote_id: string;
        rating_after: number;
        created_at: string;
      }>;

      return {
        modelId: m.id,
        displayName: m.display_name,
        isDemo: m.is_demo === 1,
        points: events.map((e) => ({
          timestamp: e.created_at,
          rating: Math.round(e.rating_after),
          voteId: e.vote_id,
        })),
      };
    });

    return {
      promptVersion: promptVersion ?? null,
      series,
    };
  }

  getBattleHistory(limit = 50): BattleHistoryResponse {
    const useDemo = !this.hasRealModels();
    const demoFlag = useDemo ? 1 : 0;
    const revealed = this.config.publicRevealHistory;

    const rows = this.db
      .prepare(
        `SELECT
          b.id as battle_id,
          p.version as prompt_version,
          v.choice,
          v.created_at,
          b.is_demo,
          ma.id as model_a_id,
          ma.display_name as model_a_name,
          ma.provider as model_a_provider,
          va.video_path as video_a_path,
          mb.id as model_b_id,
          mb.display_name as model_b_name,
          mb.provider as model_b_provider,
          vb.video_path as video_b_path
        FROM votes v
        JOIN battles b ON b.id = v.battle_id
        JOIN prompts p ON p.id = b.prompt_id
        JOIN videos va ON va.id = b.video_a_id
        JOIN generations ga ON ga.id = va.generation_id
        JOIN models ma ON ma.id = ga.model_id
        JOIN videos vb ON vb.id = b.video_b_id
        JOIN generations gb ON gb.id = vb.generation_id
        JOIN models mb ON mb.id = gb.model_id
        WHERE v.is_demo = ?
        ORDER BY v.created_at DESC
        LIMIT ?`,
      )
      .all(demoFlag, limit) as Array<{
      battle_id: string;
      prompt_version: string;
      choice: VoteChoice;
      created_at: string;
      is_demo: number;
      model_a_id: string;
      model_a_name: string;
      model_a_provider: string;
      video_a_path: string;
      model_b_id: string;
      model_b_name: string;
      model_b_provider: string;
      video_b_path: string;
    }>;

    const total = this.countTotalVotes(useDemo);

    const items: BattleHistoryItemDTO[] = rows.map((r) => ({
      battleId: r.battle_id,
      promptVersion: r.prompt_version,
      choice: r.choice,
      createdAt: r.created_at,
      isDemo: r.is_demo === 1,
      modelA: revealed ? { id: r.model_a_id, displayName: r.model_a_name, provider: r.model_a_provider } : null,
      modelB: revealed ? { id: r.model_b_id, displayName: r.model_b_name, provider: r.model_b_provider } : null,
      videoAUrl: revealed ? this.videoUrl(r.video_a_path) : null,
      videoBUrl: revealed ? this.videoUrl(r.video_b_path) : null,
    }));

    return { revealed, items, total };
  }

  /**
   * Exports de-identified votes as CSV (never includes voter_token_hash or IP).
   */
  exportVotesCsv(): string {
    const rows = this.db
      .prepare(
        `SELECT
          v.id as vote_id,
          b.id as battle_id,
          p.version as prompt_version,
          v.choice,
          ma.display_name as model_a,
          mb.display_name as model_b,
          v.is_demo,
          v.created_at
        FROM votes v
        JOIN battles b ON b.id = v.battle_id
        JOIN prompts p ON p.id = b.prompt_id
        JOIN videos va ON va.id = b.video_a_id
        JOIN generations ga ON ga.id = va.generation_id
        JOIN models ma ON ma.id = ga.model_id
        JOIN videos vb ON vb.id = b.video_b_id
        JOIN generations gb ON gb.id = vb.generation_id
        JOIN models mb ON mb.id = gb.model_id
        ORDER BY v.created_at ASC`,
      )
      .all() as Array<{
      vote_id: string;
      battle_id: string;
      prompt_version: string;
      choice: string;
      model_a: string;
      model_b: string;
      is_demo: number;
      created_at: string;
    }>;

    const escapeCsv = (val: string | number | boolean) => {
      const s = String(val);
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const header = 'vote_id,battle_id,prompt_version,choice,model_a,model_b,is_demo,created_at';
    const lines = rows.map((r) =>
      [r.vote_id, r.battle_id, r.prompt_version, r.choice, r.model_a, r.model_b, r.is_demo === 1, r.created_at]
        .map(escapeCsv)
        .join(','),
    );
    return [header, ...lines].join('\n');
  }

  /**
   * Exports de-identified snapshot JSON (excludes voter_token_hash).
   */
  exportSnapshotJson() {
    const leaderboard = this.getLeaderboard();
    const overview = this.getStatsOverview();
    const prompts = this.db.prepare('SELECT id, version, title, spec_json, change_notes, created_at FROM prompts').all();
    const models = this.db
      .prepare('SELECT id, provider, provider_model_id, display_name, model_version, is_demo, created_at FROM models')
      .all();
    const votes = this.db
      .prepare(
        `SELECT v.id as vote_id, v.battle_id, p.version as prompt_version, v.choice,
                ga.model_id as model_a_id, gb.model_id as model_b_id, v.is_demo, v.created_at
         FROM votes v
         JOIN battles b ON b.id = v.battle_id
         JOIN prompts p ON p.id = b.prompt_id
         JOIN videos va ON va.id = b.video_a_id
         JOIN generations ga ON ga.id = va.generation_id
         JOIN videos vb ON vb.id = b.video_b_id
         JOIN generations gb ON gb.id = vb.generation_id
         ORDER BY v.created_at ASC`,
      )
      .all();

    return {
      exportedAt: new Date().toISOString(),
      overview,
      leaderboard,
      prompts,
      models,
      votes,
    };
  }

  /**
   * Recomputes all model_ratings and rating_events from scratch in chronological vote order.
   */
  rebuildAllRatings(): { processedVotes: number } {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM rating_events').run();
      this.db.prepare('DELETE FROM model_ratings').run();

      const models = this.db.prepare('SELECT id FROM models').all() as Array<{ id: string }>;
      const now = new Date().toISOString();
      const state = new Map<
        string,
        { rating: number; scored: number; wins: number; losses: number; ties: number; bothBad: number; lastAt: string | null }
      >();

      for (const m of models) {
        state.set(m.id, {
          rating: this.config.eloInitialRating,
          scored: 0,
          wins: 0,
          losses: 0,
          ties: 0,
          bothBad: 0,
          lastAt: null,
        });
      }

      const votes = this.db
        .prepare(
          `SELECT v.id as vote_id, v.choice, v.created_at, ga.model_id as model_a_id, gb.model_id as model_b_id
           FROM votes v
           JOIN battles b ON b.id = v.battle_id
           JOIN videos va ON va.id = b.video_a_id
           JOIN generations ga ON ga.id = va.generation_id
           JOIN videos vb ON vb.id = b.video_b_id
           JOIN generations gb ON gb.id = vb.generation_id
           ORDER BY v.created_at ASC`,
        )
        .all() as Array<{
        vote_id: string;
        choice: VoteChoice;
        created_at: string;
        model_a_id: string;
        model_b_id: string;
      }>;

      const insertEvent = this.db.prepare(
        `INSERT INTO rating_events (id, vote_id, model_id, rating_before, rating_after, delta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const v of votes) {
        const sA = state.get(v.model_a_id);
        const sB = state.get(v.model_b_id);
        if (!sA || !sB) continue;

        const elo = computeEloUpdate({
          ratingA: sA.rating,
          ratingB: sB.rating,
          choice: v.choice,
          kFactor: this.config.eloKFactor,
        });

        sA.lastAt = v.created_at;
        sB.lastAt = v.created_at;

        if (elo.applied) {
          insertEvent.run(crypto.randomUUID(), v.vote_id, v.model_a_id, sA.rating, elo.ratingAfterA, elo.deltaA, v.created_at);
          insertEvent.run(crypto.randomUUID(), v.vote_id, v.model_b_id, sB.rating, elo.ratingAfterB, elo.deltaB, v.created_at);

          sA.rating = elo.ratingAfterA;
          sB.rating = elo.ratingAfterB;
          sA.scored += 1;
          sB.scored += 1;

          if (v.choice === 'A_WIN') {
            sA.wins += 1;
            sB.losses += 1;
          } else if (v.choice === 'B_WIN') {
            sB.wins += 1;
            sA.losses += 1;
          } else {
            sA.ties += 1;
            sB.ties += 1;
          }
        } else {
          sA.bothBad += 1;
          sB.bothBad += 1;
        }
      }

      const insertRating = this.db.prepare(
        `INSERT INTO model_ratings (model_id, rating, scored_matches, wins, losses, ties, both_bad_count, last_battle_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const [modelId, s] of state.entries()) {
        insertRating.run(modelId, s.rating, s.scored, s.wins, s.losses, s.ties, s.bothBad, s.lastAt, now);
      }

      return { processedVotes: votes.length };
    });

    return tx();
  }
}
