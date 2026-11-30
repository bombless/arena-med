import crypto from 'node:crypto';
import type { AliasMatchMethod, AliasReviewStatus } from '@hma/shared';
import type { ArenaDatabase } from '../db.js';

export interface SourceModelRecord {
  externalModelId: string;
  displayName: string;
  provider?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  contextLength?: number | null;
  pricing?: Record<string, unknown>;
  isCallable?: boolean;
  raw: Record<string, unknown>;
}

export interface SourceFetchResult {
  sourceId: string;
  sourceType: 'api_catalog' | 'kaggle_leaderboard' | 'manual';
  title: string;
  fetchedAt: string;
  snapshotHash: string;
  records: SourceModelRecord[];
}

export interface ModelSourceAdapter {
  readonly sourceId: string;
  readonly sourceType: 'api_catalog' | 'kaggle_leaderboard' | 'manual';
  readonly name: string;
  fetchModels(): Promise<SourceFetchResult>;
}

export interface ApiCatalogAdapter extends ModelSourceAdapter {
  readonly sourceType: 'api_catalog';
}

export interface KaggleLeaderboardAdapter extends ModelSourceAdapter {
  readonly sourceType: 'kaggle_leaderboard';
}

export function computeSnapshotHash(records: SourceModelRecord[]): string {
  const canonical = records
    .map((r) => `${r.externalModelId}|${r.displayName}`)
    .sort()
    .join('\n');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Normalizes a model identifier safely for exact-after-normalization matching.
 * Strips provider prefix only when safe, lowercases, and normalizes separators.
 * Never merges distinct version numbers or variants.
 */
export function normalizeModelIdentifier(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  // Keep version numbers intact; only normalize whitespace and underscores to hyphens
  return trimmed.replace(/[\s_]+/g, '-').replace(/-+/g, '-');
}

/**
 * Rejects random/auto-routing aliases (e.g. openrouter/auto, free-router) that do not
 * represent a single deterministic model entrant.
 */
export function isDeterministicModelId(externalModelId: string): boolean {
  const lower = externalModelId.toLowerCase();
  const nonDeterministicPatterns = ['openrouter/auto', 'auto-router', 'free-router', ':free-router'];
  return !nonDeterministicPatterns.some((p) => lower.includes(p));
}

export class OpenRouterCatalogAdapter implements ApiCatalogAdapter {
  readonly sourceType = 'api_catalog' as const;

  constructor(
    public readonly sourceId: string,
    public readonly name: string,
    private readonly endpointUrl = 'https://openrouter.ai/api/v1/models',
    private readonly apiKey?: string,
  ) {}

  async fetchModels(): Promise<SourceFetchResult> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const res = await fetch(this.endpointUrl, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      throw new Error(`API catalog fetch failed (${res.status} ${res.statusText})`);
    }
    const json = (await res.json()) as { data?: Array<Record<string, unknown>> };
    const items = Array.isArray(json.data) ? json.data : [];

    const records: SourceModelRecord[] = [];
    for (const item of items) {
      const id = String(item.id ?? '').trim();
      if (!id || !isDeterministicModelId(id)) continue;
      const arch = (item.architecture as Record<string, unknown> | undefined) ?? {};
      const inputMods = Array.isArray(arch.input_modalities)
        ? arch.input_modalities.map(String)
        : ['text'];
      const outputMods = Array.isArray(arch.output_modalities)
        ? arch.output_modalities.map(String)
        : ['text'];
      const provider = id.includes('/') ? id.split('/')[0]! : 'openrouter';

      records.push({
        externalModelId: id,
        displayName: String(item.name ?? id),
        provider,
        inputModalities: inputMods,
        outputModalities: outputMods,
        contextLength: typeof item.context_length === 'number' ? item.context_length : null,
        pricing: (item.pricing as Record<string, unknown> | undefined) ?? {},
        isCallable: true,
        raw: item,
      });
    }

    return {
      sourceId: this.sourceId,
      sourceType: this.sourceType,
      title: this.name,
      fetchedAt: new Date().toISOString(),
      snapshotHash: computeSnapshotHash(records),
      records,
    };
  }
}

export class StaticJsonKaggleAdapter implements KaggleLeaderboardAdapter {
  readonly sourceType = 'kaggle_leaderboard' as const;

  constructor(
    public readonly sourceId: string,
    public readonly name: string,
    private readonly loader: () => Promise<SourceModelRecord[]>,
  ) {}

  async fetchModels(): Promise<SourceFetchResult> {
    const records = await this.loader();
    return {
      sourceId: this.sourceId,
      sourceType: this.sourceType,
      title: this.name,
      fetchedAt: new Date().toISOString(),
      snapshotHash: computeSnapshotHash(records),
      records,
    };
  }
}

export class HttpJsonKaggleAdapter implements KaggleLeaderboardAdapter {
  readonly sourceType = 'kaggle_leaderboard' as const;

  constructor(
    public readonly sourceId: string,
    public readonly name: string,
    private readonly url: string,
  ) {}

  async fetchModels(): Promise<SourceFetchResult> {
    const res = await fetch(this.url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`Kaggle candidate source fetch failed (${res.status} ${res.statusText})`);
    }
    const payload = (await res.json()) as
      | Array<Record<string, unknown>>
      | { models?: Array<Record<string, unknown>>; entries?: Array<Record<string, unknown>> };
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.models)
        ? payload.models
        : Array.isArray(payload.entries)
          ? payload.entries
          : [];

    const records: SourceModelRecord[] = list
      .map((item) => {
        const externalModelId = String(item.modelId ?? item.id ?? item.name ?? '').trim();
        const displayName = String(item.displayName ?? item.name ?? externalModelId).trim();
        return {
          externalModelId,
          displayName,
          raw: item,
        };
      })
      .filter((r) => r.externalModelId.length > 0);

    return {
      sourceId: this.sourceId,
      sourceType: this.sourceType,
      title: this.name,
      fetchedAt: new Date().toISOString(),
      snapshotHash: computeSnapshotHash(records),
      records,
    };
  }
}

export interface AliasResolution {
  canonicalModelId: string | null;
  matchMethod: AliasMatchMethod;
  reviewStatus: AliasReviewStatus;
}

export class ModelAliasRegistry {
  constructor(private readonly db: ArenaDatabase) {}

  /**
   * Resolves a source model to a canonical model ID using strict priority:
   * 1. Approved manual mapping
   * 2. Exact match against known canonical IDs
   * 3. Safe normalized exact match against known canonical IDs
   * 4. Otherwise mark as pending_review (never guess via fuzzy similarity)
   */
  resolve(
    sourceId: string,
    externalModelId: string,
    displayName: string,
    knownCanonicalIds: Set<string>,
  ): AliasResolution {
    const existing = this.db
      .prepare(
        `SELECT canonical_model_id, match_method, review_status
         FROM model_aliases
         WHERE source_id = ? AND external_model_id = ?`,
      )
      .get(sourceId, externalModelId) as
      | { canonical_model_id: string; match_method: AliasMatchMethod; review_status: AliasReviewStatus }
      | undefined;

    if (existing) {
      if (existing.review_status === 'approved' || existing.review_status === 'rejected') {
        return {
          canonicalModelId: existing.review_status === 'approved' ? existing.canonical_model_id : null,
          matchMethod: existing.match_method,
          reviewStatus: existing.review_status,
        };
      }
    }

    // 2. Exact match
    if (knownCanonicalIds.has(externalModelId)) {
      this.upsertAlias(sourceId, externalModelId, externalModelId, 'exact', 'approved', 'Exact ID match');
      return { canonicalModelId: externalModelId, matchMethod: 'exact', reviewStatus: 'approved' };
    }

    // 3. Safe normalized exact match
    const normExt = normalizeModelIdentifier(externalModelId);
    const normName = normalizeModelIdentifier(displayName);
    const normalizedMatches: string[] = [];
    for (const cid of knownCanonicalIds) {
      const normCid = normalizeModelIdentifier(cid);
      const shortCid = cid.includes('/') ? normalizeModelIdentifier(cid.split('/').slice(1).join('/')) : normCid;
      if (normCid === normExt || normCid === normName || shortCid === normExt || shortCid === normName) {
        normalizedMatches.push(cid);
      }
    }

    if (normalizedMatches.length === 1) {
      const matched = normalizedMatches[0]!;
      this.upsertAlias(sourceId, externalModelId, matched, 'normalized', 'approved', 'Safe normalized match');
      return { canonicalModelId: matched, matchMethod: 'normalized', reviewStatus: 'approved' };
    }

    // 4. Uncertain or ambiguous -> pending_review
    const proposedCanonical = externalModelId;
    this.upsertAlias(
      sourceId,
      externalModelId,
      proposedCanonical,
      'manual',
      'pending_review',
      normalizedMatches.length > 1 ? 'Ambiguous normalized match; requires review' : 'No exact match; requires review',
    );
    return { canonicalModelId: null, matchMethod: 'manual', reviewStatus: 'pending_review' };
  }

  upsertAlias(
    sourceId: string,
    externalModelId: string,
    canonicalModelId: string,
    matchMethod: AliasMatchMethod,
    reviewStatus: AliasReviewStatus,
    notes = '',
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO model_aliases (id, source_id, external_model_id, canonical_model_id, match_method, review_status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, external_model_id) DO UPDATE SET
           canonical_model_id = excluded.canonical_model_id,
           match_method = excluded.match_method,
           review_status = excluded.review_status,
           notes = excluded.notes,
           updated_at = excluded.updated_at`,
      )
      .run(
        crypto.randomUUID(),
        sourceId,
        externalModelId,
        canonicalModelId,
        matchMethod,
        reviewStatus,
        notes,
        now,
        now,
      );
  }
}
