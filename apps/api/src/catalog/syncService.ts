import crypto from 'node:crypto';
import type { CapabilityStatus } from '@hma/shared';
import type { ArenaDatabase } from '../db.js';
import {
  ModelAliasRegistry,
  type ApiCatalogAdapter,
  type KaggleLeaderboardAdapter,
  type SourceModelRecord,
} from './adapters.js';
import type { CapabilityChecker } from './capability.js';

export interface SyncRunSummary {
  syncRunId: string;
  status: 'completed' | 'partial' | 'failed';
  apiCount: number;
  kaggleCount: number;
  eligibleCount: number;
  pendingAliases: number;
  staleSources: string[];
}

export class ModelCatalogSyncService {
  private readonly aliasRegistry: ModelAliasRegistry;

  constructor(
    private readonly db: ArenaDatabase,
    private readonly apiAdapters: ApiCatalogAdapter[],
    private readonly kaggleAdapters: KaggleLeaderboardAdapter[],
    private readonly capabilityChecker?: CapabilityChecker,
  ) {
    this.aliasRegistry = new ModelAliasRegistry(db);
  }

  private ensureSourceRow(sourceId: string, sourceType: 'api_catalog' | 'kaggle_leaderboard', name: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO model_sources (id, source_type, name, config_json, enabled, created_at)
         VALUES (?, ?, ?, '{}', 1, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
      )
      .run(sourceId, sourceType, name, now);
  }

  private loadLastSnapshots(sourceId: string): SourceModelRecord[] {
    const lastRun = this.db
      .prepare(
        `SELECT DISTINCT sync_run_id FROM source_model_snapshots
         WHERE source_id = ?
         ORDER BY observed_at DESC
         LIMIT 1`,
      )
      .get(sourceId) as { sync_run_id: string } | undefined;

    if (!lastRun) return [];

    const rows = this.db
      .prepare(
        `SELECT external_model_id, display_name, raw_json
         FROM source_model_snapshots
         WHERE source_id = ? AND sync_run_id = ?`,
      )
      .all(sourceId, lastRun.sync_run_id) as Array<{
      external_model_id: string;
      display_name: string;
      raw_json: string;
    }>;

    return rows.map((r) => {
      const raw = JSON.parse(r.raw_json) as Record<string, unknown>;
      return {
        externalModelId: r.external_model_id,
        displayName: r.display_name,
        provider: typeof raw.provider === 'string' ? raw.provider : undefined,
        inputModalities: Array.isArray(raw.input_modalities) ? raw.input_modalities.map(String) : ['text'],
        outputModalities: Array.isArray(raw.output_modalities) ? raw.output_modalities.map(String) : ['text'],
        contextLength: typeof raw.context_length === 'number' ? raw.context_length : null,
        isCallable: raw.isCallable !== false,
        raw,
      };
    });
  }

  async syncAll(runCapabilityCheck = false): Promise<SyncRunSummary> {
    const now = new Date().toISOString();
    const syncRunId = crypto.randomUUID();
    const staleSources: string[] = [];

    this.db
      .prepare(
        `INSERT INTO model_sync_runs (id, source_id, started_at, status)
         VALUES (?, NULL, ?, 'running')`,
      )
      .run(syncRunId, now);

    const apiRecordsByCanonical = new Map<
      string,
      { sourceId: string; snapshotId: string; record: SourceModelRecord }
    >();
    const kaggleRecordsBySource: Array<{ sourceId: string; records: SourceModelRecord[] }> = [];

    // 1. Fetch API catalogs (or fallback to last snapshot on failure)
    for (const adapter of this.apiAdapters) {
      this.ensureSourceRow(adapter.sourceId, 'api_catalog', adapter.name);
      try {
        const res = await adapter.fetchModels();
        this.db
          .prepare(
            `UPDATE model_sources SET last_success_at = ?, is_stale = 0, stale_reason = NULL WHERE id = ?`,
          )
          .run(res.fetchedAt, adapter.sourceId);

        for (const rec of res.records) {
          const snapId = crypto.randomUUID();
          this.db
            .prepare(
              `INSERT INTO source_model_snapshots (id, sync_run_id, source_id, external_model_id, display_name, raw_json, observed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(snapId, syncRunId, adapter.sourceId, rec.externalModelId, rec.displayName, JSON.stringify(rec.raw), res.fetchedAt);

          apiRecordsByCanonical.set(rec.externalModelId, {
            sourceId: adapter.sourceId,
            snapshotId: snapId,
            record: rec,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        staleSources.push(adapter.sourceId);
        this.db
          .prepare(`UPDATE model_sources SET is_stale = 1, stale_reason = ? WHERE id = ?`)
          .run(msg, adapter.sourceId);

        for (const rec of this.loadLastSnapshots(adapter.sourceId)) {
          apiRecordsByCanonical.set(rec.externalModelId, {
            sourceId: adapter.sourceId,
            snapshotId: 'stale-fallback',
            record: rec,
          });
        }
      }
    }

    // 2. Fetch Kaggle candidate sources (or fallback to last snapshot on failure)
    for (const adapter of this.kaggleAdapters) {
      this.ensureSourceRow(adapter.sourceId, 'kaggle_leaderboard', adapter.name);
      try {
        const res = await adapter.fetchModels();
        this.db
          .prepare(
            `UPDATE model_sources SET last_success_at = ?, is_stale = 0, stale_reason = NULL WHERE id = ?`,
          )
          .run(res.fetchedAt, adapter.sourceId);

        for (const rec of res.records) {
          const snapId = crypto.randomUUID();
          this.db
            .prepare(
              `INSERT INTO source_model_snapshots (id, sync_run_id, source_id, external_model_id, display_name, raw_json, observed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(snapId, syncRunId, adapter.sourceId, rec.externalModelId, rec.displayName, JSON.stringify(rec.raw), res.fetchedAt);
        }
        kaggleRecordsBySource.push({ sourceId: adapter.sourceId, records: res.records });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        staleSources.push(adapter.sourceId);
        this.db
          .prepare(`UPDATE model_sources SET is_stale = 1, stale_reason = ? WHERE id = ?`)
          .run(msg, adapter.sourceId);

        kaggleRecordsBySource.push({
          sourceId: adapter.sourceId,
          records: this.loadLastSnapshots(adapter.sourceId),
        });
      }
    }

    // 3. Upsert API catalog entries into model_catalog
    const knownCanonicalIds = new Set<string>(apiRecordsByCanonical.keys());
    const existingCatalogRows = this.db
      .prepare('SELECT canonical_model_id, capability_status, is_manually_excluded, eligible_since FROM model_catalog')
      .all() as Array<{
      canonical_model_id: string;
      capability_status: CapabilityStatus;
      is_manually_excluded: number;
      eligible_since: string | null;
    }>;
    const existingMap = new Map(existingCatalogRows.map((r) => [r.canonical_model_id, r]));
    for (const cid of existingMap.keys()) {
      knownCanonicalIds.add(cid);
    }

    for (const [canonicalId, { record }] of apiRecordsByCanonical.entries()) {
      const existing = existingMap.get(canonicalId);
      let capStatus: CapabilityStatus = existing?.capability_status ?? 'unchecked';
      let capError: string | null = null;
      let capCheckedAt: string | null = null;

      if (runCapabilityCheck && this.capabilityChecker && capStatus !== 'passed') {
        const checkRes = await this.capabilityChecker.check({
          canonicalModelId: canonicalId,
          apiModelId: record.externalModelId,
          inputModalities: record.inputModalities ?? ['text'],
          outputModalities: record.outputModalities ?? ['text'],
        });
        capStatus = checkRes.status;
        capError = checkRes.error ?? null;
        capCheckedAt = now;
      }

      const provider = record.provider ?? (canonicalId.includes('/') ? canonicalId.split('/')[0]! : 'unknown');
      this.db
        .prepare(
          `INSERT INTO model_catalog (
             canonical_model_id, display_name, provider, api_model_id,
             input_modalities_json, output_modalities_json, context_length, pricing_json,
             is_callable, capability_status, capability_checked_at, capability_error,
             last_synced_at, raw_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(canonical_model_id) DO UPDATE SET
             display_name = excluded.display_name,
             provider = excluded.provider,
             api_model_id = excluded.api_model_id,
             input_modalities_json = excluded.input_modalities_json,
             output_modalities_json = excluded.output_modalities_json,
             context_length = excluded.context_length,
             pricing_json = excluded.pricing_json,
             is_callable = excluded.is_callable,
             capability_status = COALESCE(?, model_catalog.capability_status),
             capability_checked_at = COALESCE(?, model_catalog.capability_checked_at),
             capability_error = COALESCE(?, model_catalog.capability_error),
             last_synced_at = excluded.last_synced_at,
             raw_json = excluded.raw_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          canonicalId,
          record.displayName,
          provider,
          record.externalModelId,
          JSON.stringify(record.inputModalities ?? ['text']),
          JSON.stringify(record.outputModalities ?? ['text']),
          record.contextLength ?? null,
          JSON.stringify(record.pricing ?? {}),
          record.isCallable === false ? 0 : 1,
          capStatus,
          capCheckedAt,
          capError,
          now,
          JSON.stringify(record.raw),
          now,
          now,
          runCapabilityCheck ? capStatus : null,
          capCheckedAt,
          capError,
        );
    }

    // 4. Resolve Kaggle candidates via alias registry
    const kaggleMatchedCanonical = new Map<
      string,
      { sourceId: string; externalModelId: string; matchRule: string }
    >();
    let pendingAliases = 0;

    for (const { sourceId, records } of kaggleRecordsBySource) {
      for (const rec of records) {
        const res = this.aliasRegistry.resolve(sourceId, rec.externalModelId, rec.displayName, knownCanonicalIds);
        if (res.reviewStatus === 'pending_review') {
          pendingAliases++;
        } else if (res.reviewStatus === 'approved' && res.canonicalModelId) {
          kaggleMatchedCanonical.set(res.canonicalModelId, {
            sourceId,
            externalModelId: rec.externalModelId,
            matchRule: res.matchMethod,
          });
        }
      }
    }

    // 5. Recompute eligibility for all catalog models & save snapshots
    const catalogRows = this.db.prepare('SELECT * FROM model_catalog').all() as Array<{
      canonical_model_id: string;
      display_name: string;
      provider: string;
      api_model_id: string;
      is_callable: number;
      capability_status: CapabilityStatus;
      is_manually_excluded: number;
      eligible_since: string | null;
    }>;

    let eligibleCount = 0;
    const tx = this.db.transaction(() => {
      for (const row of catalogRows) {
        const apiExists = apiRecordsByCanonical.has(row.canonical_model_id) && row.is_callable === 1;
        const kaggleMatch = kaggleMatchedCanonical.get(row.canonical_model_id);
        const kaggleExists = Boolean(kaggleMatch);
        const aliasApproved = kaggleExists;
        const capPassed = row.capability_status === 'passed';
        const notExcluded = row.is_manually_excluded === 0;

        const isEligible = apiExists && kaggleExists && aliasApproved && capPassed && notExcluded;

        const reasons: string[] = [];
        if (!apiExists) reasons.push('missing_or_uncallable_in_api_catalog');
        if (!kaggleExists) reasons.push('missing_or_unapproved_in_kaggle_candidates');
        if (!capPassed) reasons.push(`capability_${row.capability_status}`);
        if (!notExcluded) reasons.push('manually_excluded');
        const reasonStr = isEligible ? 'eligible' : reasons.join(',');

        if (isEligible) {
          eligibleCount++;
          this.db
            .prepare(
              `UPDATE model_catalog
               SET is_eligible = 1,
                   eligibility_reason = 'eligible',
                   eligible_since = COALESCE(eligible_since, ?),
                   retired_at = NULL,
                   updated_at = ?
               WHERE canonical_model_id = ?`,
            )
            .run(now, now, row.canonical_model_id);

          // Ensure corresponding models row exists for battles/ratings
          const existingModel = this.db
            .prepare('SELECT id FROM models WHERE canonical_model_id = ? OR id = ? LIMIT 1')
            .get(row.canonical_model_id, row.canonical_model_id) as { id: string } | undefined;

          if (!existingModel) {
            this.db
              .prepare(
                `INSERT INTO models (id, provider, provider_model_id, display_name, canonical_model_id, is_demo, is_active, created_at)
                 VALUES (?, ?, ?, ?, ?, 0, 1, ?)`,
              )
              .run(row.canonical_model_id, row.provider, row.api_model_id, row.display_name, row.canonical_model_id, now);
          } else {
            this.db
              .prepare(`UPDATE models SET is_active = 1, retired_at = NULL, canonical_model_id = ? WHERE id = ?`)
              .run(row.canonical_model_id, existingModel.id);
          }

          // Ensure exposure stats row exists
          this.db
            .prepare(
              `INSERT OR IGNORE INTO model_exposure_stats (canonical_model_id, updated_at)
               VALUES (?, ?)`,
            )
            .run(row.canonical_model_id, now);
        } else {
          this.db
            .prepare(
              `UPDATE model_catalog
               SET is_eligible = 0,
                   eligibility_reason = ?,
                   retired_at = CASE WHEN eligible_since IS NOT NULL THEN COALESCE(retired_at, ?) ELSE retired_at END,
                   updated_at = ?
               WHERE canonical_model_id = ?`,
            )
            .run(reasonStr, now, now, row.canonical_model_id);

          // Mark retired in models if it exists, without deleting history
          this.db
            .prepare(
              `UPDATE models SET is_active = 0, retired_at = COALESCE(retired_at, ?)
               WHERE canonical_model_id = ? AND is_demo = 0`,
            )
            .run(now, row.canonical_model_id);
        }

        this.db
          .prepare(
            `INSERT INTO model_eligibility_snapshots (
               id, sync_run_id, canonical_model_id, api_record_id, kaggle_record_id,
               match_rule, capability_status, is_eligible, reason_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            crypto.randomUUID(),
            syncRunId,
            row.canonical_model_id,
            apiExists ? row.api_model_id : null,
            kaggleMatch?.externalModelId ?? null,
            kaggleMatch?.matchRule ?? null,
            row.capability_status,
            isEligible ? 1 : 0,
            JSON.stringify({ reasons, staleSources }),
            now,
          );
      }

      const finalStatus = staleSources.length > 0 ? 'partial' : 'completed';
      this.db
        .prepare(`UPDATE model_sync_runs SET completed_at = ?, status = ? WHERE id = ?`)
        .run(now, finalStatus, syncRunId);
    });
    tx();

    const kaggleTotal = kaggleRecordsBySource.reduce((sum, s) => sum + s.records.length, 0);
    return {
      syncRunId,
      status: staleSources.length > 0 ? 'partial' : 'completed',
      apiCount: apiRecordsByCanonical.size,
      kaggleCount: kaggleTotal,
      eligibleCount,
      pendingAliases,
      staleSources,
    };
  }
}
