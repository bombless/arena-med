import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';

const ImportManifestSchema = z.object({
  prompt: z.object({
    version: z.string(),
    title: z.string(),
    promptText: z.string(),
    spec: z.record(z.unknown()),
    changeNotes: z.string().default(''),
    isActive: z.boolean().default(true),
  }),
  entries: z.array(
    z.object({
      provider: z.string(),
      providerModelId: z.string(),
      displayName: z.string(),
      modelVersion: z.string().nullable().default(null),
      notes: z.string().default(''),
      isDemo: z.boolean().default(false),
      videoFilePath: z.string(),
      durationMs: z.number().int().positive(),
      width: z.number().int().positive().default(1920),
      height: z.number().int().positive().default(1080),
      fps: z.number().int().positive().default(30),
      rendererVersion: z.string().default('hyperframes-cli'),
      sourcePath: z.string().nullable().default(null),
    }),
  ),
});

async function main() {
  const manifestPath = process.argv[2];
  if (!manifestPath) {
    console.error('Usage: pnpm --filter @hma/api import:data <path-to-manifest.json>');
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8'));
  const manifest = ImportManifestSchema.parse(raw);

  const config = loadConfig();
  fs.mkdirSync(config.videosDir, { recursive: true });
  const db = openDatabase(config.databasePath);
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    let promptRow = db
      .prepare('SELECT id FROM prompts WHERE version = ?')
      .get(manifest.prompt.version) as { id: string } | undefined;

    if (!promptRow) {
      const promptId = crypto.randomUUID();
      if (manifest.prompt.isActive) {
        db.prepare('UPDATE prompts SET is_active = 0').run();
      }
      db.prepare(
        `INSERT INTO prompts (id, version, title, prompt_text, spec_json, change_notes, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        promptId,
        manifest.prompt.version,
        manifest.prompt.title,
        manifest.prompt.promptText,
        JSON.stringify(manifest.prompt.spec),
        manifest.prompt.changeNotes,
        manifest.prompt.isActive ? 1 : 0,
        now,
      );
      promptRow = { id: promptId };
    }

    let importedCount = 0;
    for (const item of manifest.entries) {
      const resolvedVideo = path.resolve(path.dirname(manifestPath), item.videoFilePath);
      if (!fs.existsSync(resolvedVideo)) {
        throw new Error(`Video file not found: ${resolvedVideo}`);
      }

      const fileBuffer = fs.readFileSync(resolvedVideo);
      const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
      const anonFilename = `${sha256.slice(0, 16)}.mp4`;
      const destPath = path.join(config.videosDir, anonFilename);
      if (!fs.existsSync(destPath)) {
        fs.copyFileSync(resolvedVideo, destPath);
      }

      let modelRow = db
        .prepare('SELECT id FROM models WHERE provider = ? AND provider_model_id = ? AND COALESCE(model_version, "") = ?')
        .get(item.provider, item.providerModelId, item.modelVersion ?? '') as { id: string } | undefined;

      if (!modelRow) {
        const modelId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO models (id, provider, provider_model_id, display_name, model_version, notes, is_demo, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        ).run(
          modelId,
          item.provider,
          item.providerModelId,
          item.displayName,
          item.modelVersion,
          item.notes,
          item.isDemo ? 1 : 0,
          now,
        );
        db.prepare(
          `INSERT OR IGNORE INTO model_ratings (model_id, rating, scored_matches, wins, losses, ties, both_bad_count, updated_at)
           VALUES (?, ?, 0, 0, 0, 0, 0, ?)`,
        ).run(modelId, config.eloInitialRating, now);
        modelRow = { id: modelId };
      }

      const generationId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO generations (id, model_id, prompt_id, parameters_json, source_path, status, created_at, rendered_at)
         VALUES (?, ?, ?, '{}', ?, 'rendered', ?, ?)`,
      ).run(generationId, modelRow.id, promptRow.id, item.sourcePath, now, now);

      const videoId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO videos (id, generation_id, video_path, duration_ms, width, height, fps, sha256, renderer_version, is_eligible, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        videoId,
        generationId,
        anonFilename,
        item.durationMs,
        item.width,
        item.height,
        item.fps,
        sha256,
        item.rendererVersion,
        item.isDemo ? 1 : 0,
        now,
      );
      importedCount += 1;
    }

    return importedCount;
  });

  const count = tx();
  console.log(`Imported ${count} video entries into ${config.databasePath}`);
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
