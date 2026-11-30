import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VIDEO_SPEC_V1 } from '@hma/shared';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { ArenaService } from '../service.js';

/**
 * Generates a minimal valid MP4 container (ftyp + moov + mdat) or placeholder
 * so local development has anonymous video files ready to serve.
 * Note: For real playback in browsers without ffmpeg, we also support an HTML5
 * fallback preview in the frontend when a video file is a synthetic placeholder.
 */
function createPlaceholderMp4(filePath: string, label: string): string {
  const payload = Buffer.from(`HMA-DEMO-PLACEHOLDER:${label}`, 'utf8');
  fs.writeFileSync(filePath, payload);
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function main() {
  const config = loadConfig();
  fs.mkdirSync(config.videosDir, { recursive: true });
  const db = openDatabase(config.databasePath);
  const now = new Date().toISOString();

  const existingPrompt = db.prepare('SELECT id FROM prompts WHERE version = ?').get('v1.0') as
    | { id: string }
    | undefined;

  let promptId = existingPrompt?.id;
  if (!promptId) {
    promptId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO prompts (id, version, title, prompt_text, spec_json, change_notes, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      promptId,
      'v1.0',
      'Geometric Explanation of the Harmonic Mean',
      'Create an animated geometric explanation of the harmonic mean H(a,b) = 2ab/(a+b) for two positive numbers a and b, using clear visual constructions, labels, motion, and step-by-step derivation.',
      JSON.stringify(VIDEO_SPEC_V1),
      'Initial MVP prompt version for Harmonic Mean Arena.',
      now,
    );
  }

  const demoModels = [
    {
      provider: 'demo-provider',
      providerModelId: 'demo-trapezoid-v1',
      displayName: 'Demo Model Alpha (Trapezoid)',
      modelVersion: 'demo-1',
    },
    {
      provider: 'demo-provider',
      providerModelId: 'demo-semicircle-v1',
      displayName: 'Demo Model Beta (Semicircle)',
      modelVersion: 'demo-1',
    },
    {
      provider: 'demo-provider',
      providerModelId: 'demo-crossed-ladders-v1',
      displayName: 'Demo Model Gamma (Crossed Ladders)',
      modelVersion: 'demo-1',
    },
    {
      provider: 'demo-provider',
      providerModelId: 'demo-parallel-resistors-v1',
      displayName: 'Demo Model Delta (Similar Triangles)',
      modelVersion: 'demo-1',
    },
  ];

  const tx = db.transaction(() => {
    for (const dm of demoModels) {
      const existing = db
        .prepare('SELECT id FROM models WHERE provider = ? AND provider_model_id = ?')
        .get(dm.provider, dm.providerModelId) as { id: string } | undefined;

      if (existing) continue;

      const modelId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO models (id, provider, provider_model_id, display_name, model_version, notes, is_demo, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 'Demo placeholder model', 1, 1, ?)`,
      ).run(modelId, dm.provider, dm.providerModelId, dm.displayName, dm.modelVersion, now);

      db.prepare(
        `INSERT INTO model_ratings (model_id, rating, scored_matches, wins, losses, ties, both_bad_count, updated_at)
         VALUES (?, ?, 0, 0, 0, 0, 0, ?)`,
      ).run(modelId, config.eloInitialRating, now);

      for (let variant = 1; variant <= 2; variant++) {
        const genId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO generations (id, model_id, prompt_id, parameters_json, status, created_at, rendered_at)
           VALUES (?, ?, ?, '{"temperature":0.2}', 'rendered', ?, ?)`,
        ).run(genId, modelId, promptId, now, now);

        const anonId = crypto.randomBytes(8).toString('hex');
        const filename = `demo-${anonId}.mp4`;
        const sha256 = createPlaceholderMp4(path.join(config.videosDir, filename), `${dm.providerModelId}-${variant}`);

        db.prepare(
          `INSERT INTO videos (id, generation_id, video_path, duration_ms, width, height, fps, sha256, renderer_version, is_eligible, is_demo, created_at)
           VALUES (?, ?, ?, 15000, 1920, 1080, 30, ?, 'demo-placeholder', 1, 1, ?)`,
        ).run(crypto.randomUUID(), genId, filename, sha256, now);
      }
    }
  });

  tx();

  // Seed a few demo votes if none exist so leaderboard & charts have initial demo data
  const voteCount = (db.prepare('SELECT COUNT(*) as cnt FROM votes WHERE is_demo = 1').get() as { cnt: number }).cnt;
  if (voteCount === 0) {
    const service = new ArenaService(db, config);
    const choices = ['A_WIN', 'B_WIN', 'TIE', 'A_WIN', 'BOTH_BAD', 'B_WIN'] as const;
    for (let i = 0; i < choices.length; i++) {
      const battle = service.getNextBattle('v1.0');
      service.submitVote(battle.battleId, {
        choice: choices[i]!,
        voterToken: `demo-seed-voter-${i}`,
        idempotencyKey: `demo-seed-key-${i}`,
      });
    }
  }

  console.log('Seeded demo prompt, 4 demo models, 8 demo videos, and initial demo votes.');
  db.close();
}

main();
