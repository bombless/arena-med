import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import type { AppConfig } from './config.js';
import { openDatabase, type ArenaDatabase } from './db.js';

function seedTestData(db: ArenaDatabase) {
  const now = new Date().toISOString();
  const promptId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO prompts (id, version, title, prompt_text, spec_json, change_notes, is_active, created_at)
     VALUES (?, 'v1.0', 'Harmonic Mean', 'Explain H(a,b)', '{}', '', 1, ?)`,
  ).run(promptId, now);

  const models = [
    { id: crypto.randomUUID(), name: 'Secret-Model-Alpha', provider: 'openai' },
    { id: crypto.randomUUID(), name: 'Secret-Model-Beta', provider: 'anthropic' },
    { id: crypto.randomUUID(), name: 'Secret-Model-Gamma', provider: 'google' },
  ];

  for (const m of models) {
    db.prepare(
      `INSERT INTO models (id, provider, provider_model_id, display_name, is_demo, is_active, created_at)
       VALUES (?, ?, ?, ?, 0, 1, ?)`,
    ).run(m.id, m.provider, m.name.toLowerCase(), m.name, now);

    const genId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO generations (id, model_id, prompt_id, status, created_at)
       VALUES (?, ?, ?, 'rendered', ?)`,
    ).run(genId, m.id, promptId, now);

    db.prepare(
      `INSERT INTO videos (id, generation_id, video_path, duration_ms, width, height, fps, sha256, renderer_version, is_eligible, is_demo, created_at)
       VALUES (?, ?, ?, 15000, 1920, 1080, 30, ?, 'hf-0.1', 1, 0, ?)`,
    ).run(crypto.randomUUID(), genId, `${crypto.randomBytes(6).toString('hex')}.mp4`, 'abc123', now);
  }
}

describe('Harmonic Mean Arena API', () => {
  let db: ArenaDatabase;
  let app: FastifyInstance;

  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    databasePath: ':memory:',
    videosDir: path.join(os.tmpdir(), 'hma-test-videos'),
    generationsDir: path.join(os.tmpdir(), 'hma-test-generations'),
    publicVideoBaseUrl: 'http://localhost:3001/videos',
    publicMediaBaseUrl: 'http://localhost:3001/media',
    corsOrigins: ['*'],
    adminToken: 'test-secret-token',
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

  beforeEach(async () => {
    db = openDatabase(':memory:');
    seedTestData(db);
    app = await buildApp(db, config);
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  it('serves anonymous next battle without leaking model identity', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/battles/next' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.battleId).toBeTruthy();
    expect(body.videoA.id).not.toBe(body.videoB.id);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('Secret-Model-');
    expect(serialized).not.toContain('openai');
    expect(serialized).not.toContain('anthropic');
  });

  it('records votes atomically, updates Elo, and prevents double voting', async () => {
    const battleRes = await app.inject({ method: 'GET', url: '/api/v1/battles/next' });
    const { battleId } = battleRes.json();

    const voteRes = await app.inject({
      method: 'POST',
      url: `/api/v1/battles/${battleId}/vote`,
      payload: {
        choice: 'A_WIN',
        voterToken: 'voter-token-12345',
        idempotencyKey: 'idem-key-12345',
      },
    });
    expect(voteRes.statusCode).toBe(200);
    expect(voteRes.json().status).toBe('recorded');
    expect(voteRes.json().totalVotes).toBe(1);

    // Same idempotencyKey returns duplicate without double counting
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/battles/${battleId}/vote`,
      payload: {
        choice: 'A_WIN',
        voterToken: 'voter-token-12345',
        idempotencyKey: 'idem-key-12345',
      },
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json().status).toBe('duplicate');
    expect(dupRes.json().totalVotes).toBe(1);

    // Different idempotencyKey on same battle returns 409
    const conflictRes = await app.inject({
      method: 'POST',
      url: `/api/v1/battles/${battleId}/vote`,
      payload: {
        choice: 'B_WIN',
        voterToken: 'voter-token-other',
        idempotencyKey: 'idem-key-other',
      },
    });
    expect(conflictRes.statusCode).toBe(409);
  });

  it('does not update Elo on BOTH_BAD and records it separately', async () => {
    const battleRes = await app.inject({ method: 'GET', url: '/api/v1/battles/next' });
    const { battleId } = battleRes.json();

    const voteRes = await app.inject({
      method: 'POST',
      url: `/api/v1/battles/${battleId}/vote`,
      payload: {
        choice: 'BOTH_BAD',
        voterToken: 'voter-token-99999',
      },
    });
    expect(voteRes.statusCode).toBe(200);

    const lbRes = await app.inject({ method: 'GET', url: '/api/v1/leaderboard' });
    const lb = lbRes.json();
    for (const entry of lb.entries) {
      expect(entry.rating).toBe(1000);
      expect(entry.scoredMatches).toBe(0);
    }
    const totalBothBad = lb.entries.reduce((acc: number, e: { bothBadCount: number }) => acc + e.bothBadCount, 0);
    expect(totalBothBad).toBe(2);
  });

  it('exports CSV and JSON without voter_token_hash', async () => {
    const battleRes = await app.inject({ method: 'GET', url: '/api/v1/battles/next' });
    const { battleId } = battleRes.json();

    await app.inject({
      method: 'POST',
      url: `/api/v1/battles/${battleId}/vote`,
      payload: { choice: 'TIE', voterToken: 'super-secret-voter-token' },
    });

    const csvRes = await app.inject({ method: 'GET', url: '/api/v1/data/votes.csv' });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('vote_id,battle_id,prompt_version,choice');
    expect(csvRes.body).not.toContain('super-secret-voter-token');
    expect(csvRes.body).not.toContain('voter_token_hash');

    const jsonRes = await app.inject({ method: 'GET', url: '/api/v1/data/export.json' });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body).not.toContain('voter_token_hash');
    expect(jsonRes.body).not.toContain('super-secret-voter-token');
  });

  it('protects admin rebuild-ratings with bearer token', async () => {
    const unauth = await app.inject({ method: 'POST', url: '/api/v1/admin/rebuild-ratings' });
    expect(unauth.statusCode).toBe(401);

    const auth = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/rebuild-ratings',
      headers: { authorization: 'Bearer test-secret-token' },
    });
    expect(auth.statusCode).toBe(200);
    expect(auth.json().processedVotes).toBe(0);
  });
});
