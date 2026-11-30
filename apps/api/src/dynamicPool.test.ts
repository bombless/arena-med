import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import {
  StaticJsonKaggleAdapter,
  type ApiCatalogAdapter,
  type SourceModelRecord,
} from './catalog/adapters.js';
import { DefaultCapabilityChecker } from './catalog/capability.js';
import { ModelCatalogSyncService } from './catalog/syncService.js';
import type { AppConfig } from './config.js';
import { openDatabase, type ArenaDatabase } from './db.js';
import {
  GenerationWorker,
  PipelineError,
  type HyperFramesRenderer,
  type LlmProviderAdapter,
} from './worker/pipeline.js';

class MockApiCatalogAdapter implements ApiCatalogAdapter {
  readonly sourceId = 'openrouter-api';
  readonly sourceType = 'api_catalog' as const;
  readonly name = 'OpenRouter Mock';
  constructor(private readonly loader: () => Promise<SourceModelRecord[]>) {}
  async fetchModels() {
    const records = await this.loader();
    return {
      sourceId: this.sourceId,
      sourceType: this.sourceType,
      title: this.name,
      fetchedAt: new Date().toISOString(),
      snapshotHash: 'mock-hash',
      records,
    };
  }
}

describe('Dynamic Pool, Catalog Sync, and Generation Worker', () => {
  let db: ArenaDatabase;
  let app: FastifyInstance;
  let tempRoot: string;
  let config: AppConfig;
  let promptId: string;

  beforeEach(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hma-dyn-test-'));
    config = {
      port: 0,
      host: '127.0.0.1',
      databasePath: ':memory:',
      videosDir: path.join(tempRoot, 'videos'),
      generationsDir: path.join(tempRoot, 'generations'),
      publicVideoBaseUrl: 'http://localhost:3001/videos',
      publicMediaBaseUrl: 'http://localhost:3001/media',
      corsOrigins: ['*'],
      adminToken: 'test-admin-token',
      publicRevealHistory: true,
      eloInitialRating: 1000,
      eloKFactor: 32,
      minSampleThreshold: 10,
      renderProfileVersion: '1080p30-h264-v1',
      hyperframesVersion: 'hyperframes-cli@0.1',
      pool: {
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
      },
      budget: {
        dailyApiSpendCapUsd: 10,
        dailyGenerationJobCap: 50,
        perModelHourlyCallLimit: 10,
        generationPaused: false,
      },
    };

    db = openDatabase(':memory:');
    promptId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO prompts (id, version, title, prompt_text, spec_json, change_notes, is_active, created_at)
       VALUES (?, 'v1.0', 'Harmonic Mean', 'Explain H(a,b) = 2ab/(a+b)', '{}', '', 1, ?)`,
    ).run(promptId, new Date().toISOString());

    app = await buildApp(db, config);
  });

  afterEach(async () => {
    await app.close();
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('computes eligibility as intersection of API catalog, Kaggle candidates, approved alias, and capability check', async () => {
    const apiAdapter = new MockApiCatalogAdapter(async () => [
      {
        externalModelId: 'openai/gpt-4o',
        displayName: 'Secret-GPT-4o',
        provider: 'openai',
        inputModalities: ['text'],
        outputModalities: ['text'],
        raw: {},
      },
      {
        externalModelId: 'anthropic/claude-3.7-sonnet',
        displayName: 'Secret-Claude',
        provider: 'anthropic',
        inputModalities: ['text'],
        outputModalities: ['text'],
        raw: {},
      },
      {
        externalModelId: 'only-api/model-x',
        displayName: 'Only API',
        provider: 'only-api',
        inputModalities: ['text'],
        outputModalities: ['text'],
        raw: {},
      },
    ]);

    const kaggleAdapter = new StaticJsonKaggleAdapter('kaggle-code2video', 'Kaggle Code2Video', async () => [
      { externalModelId: 'openai/gpt-4o', displayName: 'GPT-4o', raw: {} },
      { externalModelId: 'claude-3.7-sonnet', displayName: 'Claude 3.7 Sonnet', raw: {} }, // normalized match
      { externalModelId: 'ambiguous-unknown-name', displayName: 'Unknown Model', raw: {} }, // pending_review
      { externalModelId: 'only-kaggle/model-y', displayName: 'Only Kaggle', raw: {} }, // pending_review
    ]);

    const checker = new DefaultCapabilityChecker(async () => ({ ok: true }));
    const syncService = new ModelCatalogSyncService(db, [apiAdapter], [kaggleAdapter], checker);
    const summary = await syncService.syncAll(true);

    expect(summary.eligibleCount).toBe(2);
    expect(summary.pendingAliases).toBe(2);

    const eligibleRows = db
      .prepare('SELECT canonical_model_id FROM model_catalog WHERE is_eligible = 1 ORDER BY canonical_model_id')
      .all() as Array<{ canonical_model_id: string }>;
    expect(eligibleRows.map((r) => r.canonical_model_id)).toEqual([
      'anthropic/claude-3.7-sonnet',
      'openai/gpt-4o',
    ]);
  });

  it('preserves last snapshot and marks source stale when Kaggle fetch fails temporarily', async () => {
    let shouldFail = false;
    const apiAdapter = new MockApiCatalogAdapter(async () => [
      { externalModelId: 'openai/gpt-4o', displayName: 'GPT-4o', raw: {} },
    ]);
    const kaggleAdapter = new StaticJsonKaggleAdapter('kaggle-c2v', 'Kaggle C2V', async () => {
      if (shouldFail) throw new Error('503 Upstream Timeout');
      return [{ externalModelId: 'openai/gpt-4o', displayName: 'GPT-4o', raw: {} }];
    });
    const checker = new DefaultCapabilityChecker(async () => ({ ok: true }));
    const syncService = new ModelCatalogSyncService(db, [apiAdapter], [kaggleAdapter], checker);

    const first = await syncService.syncAll(true);
    expect(first.eligibleCount).toBe(1);
    expect(first.staleSources).toEqual([]);

    shouldFail = true;
    const second = await syncService.syncAll(false);
    expect(second.status).toBe('partial');
    expect(second.staleSources).toEqual(['kaggle-c2v']);
    expect(second.eligibleCount).toBe(1); // Not wiped out!
  });

  it('returns 503 pool_not_ready when fewer than 2 eligible models have ready videos', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/battles',
      payload: {},
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('pool_not_ready');
  });

  it('creates battles with opaque URLs, preserves idempotency, enqueues 1 replenishment job, and reuses source on render retry', async () => {
    // Sync 3 eligible models
    const apiAdapter = new MockApiCatalogAdapter(async () => [
      { externalModelId: 'model/alpha', displayName: 'SecretAlpha', raw: {} },
      { externalModelId: 'model/beta', displayName: 'SecretBeta', raw: {} },
      { externalModelId: 'model/gamma', displayName: 'SecretGamma', raw: {} },
    ]);
    const kaggleAdapter = new StaticJsonKaggleAdapter('kaggle-c2v', 'Kaggle C2V', async () => [
      { externalModelId: 'model/alpha', displayName: 'SecretAlpha', raw: {} },
      { externalModelId: 'model/beta', displayName: 'SecretBeta', raw: {} },
      { externalModelId: 'model/gamma', displayName: 'SecretGamma', raw: {} },
    ]);
    const syncService = new ModelCatalogSyncService(
      db,
      [apiAdapter],
      [kaggleAdapter],
      new DefaultCapabilityChecker(async () => ({ ok: true })),
    );
    await syncService.syncAll(true);

    // Enqueue and process initial videos for alpha and beta (leave gamma uncovered!)
    const llmCalls: string[] = [];
    const llmAdapter: LlmProviderAdapter = {
      async generateHyperFramesSource(req) {
        llmCalls.push(req.canonicalModelId);
        return {
          rawOutput: '<html><body>Harmonic Mean</body></html>',
          files: { 'index.html': '<html><body>Harmonic Mean</body></html>' },
          costUsd: 0.01,
        };
      },
    };

    let failFirstRenderForBeta = true;
    const renderer: HyperFramesRenderer = {
      async lintAndRender(_workDir, outputMp4Path) {
        if (failFirstRenderForBeta && llmCalls.includes('model/beta')) {
          failFirstRenderForBeta = false;
          throw new PipelineError('rendering', 'transient', 'Simulated Chromium crash');
        }
        fs.writeFileSync(outputMp4Path, Buffer.from('fake-mp4-bytes'));
        return { durationMs: 15000, width: 1920, height: 1080, fps: 30, sha256: 'deadbeef' };
      },
    };

    const worker = new GenerationWorker(db, config, llmAdapter, renderer);

    // Manually queue alpha and beta
    const now = new Date().toISOString();
    for (const cid of ['model/alpha', 'model/beta']) {
      db.prepare(
        `INSERT INTO generation_jobs (id, request_key, canonical_model_id, prompt_id, prompt_version, seed, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'v1.0', 1, 'queued', ?, ?)`,
      ).run(crypto.randomUUID(), `init:${cid}`, cid, promptId, now, now);
    }

    // Alpha succeeds
    const r1 = await worker.processOneJob();
    expect(r1.status).toBe('ready');

    // Beta fails on render first -> requeued
    const r2 = await worker.processOneJob();
    expect(r2.status).toBe('requeued');

    // Clear next_retry_at so retry runs immediately in test
    db.prepare(`UPDATE generation_jobs SET next_retry_at = NULL`).run();

    // Beta retries render -> MUST NOT call LLM again!
    const llmCallsBeforeRetry = llmCalls.length;
    const r3 = await worker.processOneJob();
    expect(r3.status).toBe('ready');
    expect(llmCalls.length).toBe(llmCallsBeforeRetry);

    // Create a Battle via POST /api/battles with idempotencyKey
    const b1 = await app.inject({
      method: 'POST',
      url: '/api/battles',
      payload: { idempotencyKey: 'idem-battle-1' },
    });
    expect(b1.statusCode).toBe(200);
    const body1 = b1.json();
    expect(body1.battleId).toBeTruthy();
    expect(body1.videos.A.videoUrl).toMatch(/\/media\/.+\.mp4$/);
    expect(body1.videos.B.videoUrl).toMatch(/\/media\/.+\.mp4$/);

    // Privacy check: no model identity leaked
    const serialized = JSON.stringify(body1);
    expect(serialized).not.toContain('SecretAlpha');
    expect(serialized).not.toContain('SecretBeta');
    expect(serialized).not.toContain('model/alpha');
    expect(serialized).not.toContain('model/beta');

    // Idempotent repeat returns exact same battle
    const b2 = await app.inject({
      method: 'POST',
      url: '/api/battles',
      payload: { idempotencyKey: 'idem-battle-1' },
    });
    expect(b2.statusCode).toBe(200);
    expect(b2.json().battleId).toBe(body1.battleId);
    expect(b2.json().videos.A.videoUrl).toBe(body1.videos.A.videoUrl);

    // GET /api/battles/:id restores exact same battle
    const bGet = await app.inject({ method: 'GET', url: `/api/battles/${body1.battleId}` });
    expect(bGet.statusCode).toBe(200);
    expect(bGet.json().videos.A.videoUrl).toBe(body1.videos.A.videoUrl);

    // Media endpoint serves the MP4
    const mediaPath = new URL(body1.videos.A.videoUrl).pathname;
    const mediaRes = await app.inject({ method: 'GET', url: mediaPath });
    expect(mediaRes.statusCode).toBe(200);
    expect(mediaRes.headers['content-type']).toBe('video/mp4');

    // Outbox should have enqueued 1 replenishment job prioritizing uncovered model/gamma
    const queuedJobs = db
      .prepare(`SELECT canonical_model_id FROM generation_jobs WHERE status = 'queued'`)
      .all() as Array<{ canonical_model_id: string }>;
    expect(queuedJobs).toHaveLength(1);
    expect(queuedJobs[0]!.canonical_model_id).toBe('model/gamma');
  });
});
