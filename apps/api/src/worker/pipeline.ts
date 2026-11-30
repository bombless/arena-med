import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { ArenaDatabase } from '../db.js';

export interface LlmGenerationRequest {
  canonicalModelId: string;
  apiModelId: string;
  promptVersion: string;
  promptText: string;
  seed: number;
}

export interface LlmGenerationResult {
  rawOutput: string;
  /** Map of relative filename (e.g. 'index.html') to file contents */
  files: Record<string, string>;
  providerRequestId?: string;
  tokenUsage?: Record<string, number>;
  costUsd?: number;
}

export interface LlmProviderAdapter {
  generateHyperFramesSource(req: LlmGenerationRequest): Promise<LlmGenerationResult>;
}

export interface RenderResult {
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  sha256: string;
}

export interface HyperFramesRenderer {
  lintAndRender(workDir: string, outputMp4Path: string, renderProfileVersion: string): Promise<RenderResult>;
}

export class PipelineError extends Error {
  constructor(
    public readonly stage: 'generating' | 'validation' | 'rendering',
    public readonly category: 'transient' | 'permanent',
    message: string,
  ) {
    super(message);
  }
}

const MAX_SOURCE_BYTES = 512 * 1024; // 512 KB cap for generated HTML/JS/CSS

export function validateAndSaveSourceFiles(workDir: string, files: Record<string, string>): string {
  const entries = Object.entries(files);
  if (entries.length === 0) {
    throw new PipelineError('validation', 'permanent', 'LLM returned no source files');
  }

  let totalBytes = 0;
  const resolvedRoot = path.resolve(workDir);
  fs.mkdirSync(resolvedRoot, { recursive: true });

  const hasher = crypto.createHash('sha256');
  for (const [relPath, content] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    if (path.isAbsolute(relPath) || relPath.includes('..')) {
      throw new PipelineError('validation', 'permanent', `Unsafe file path rejected: ${relPath}`);
    }
    const byteLen = Buffer.byteLength(content, 'utf8');
    totalBytes += byteLen;
    if (totalBytes > MAX_SOURCE_BYTES) {
      throw new PipelineError('validation', 'permanent', 'Generated source exceeds maximum allowed size');
    }

    const targetPath = path.resolve(resolvedRoot, relPath);
    if (!targetPath.startsWith(resolvedRoot + path.sep) && targetPath !== resolvedRoot) {
      throw new PipelineError('validation', 'permanent', `Path escape rejected: ${relPath}`);
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content, 'utf8');
    hasher.update(`${relPath}\0${content}\0`);
  }

  return hasher.digest('hex');
}

interface JobRow {
  id: string;
  request_key: string;
  canonical_model_id: string;
  prompt_id: string;
  prompt_version: string;
  render_profile_version: string;
  seed: number;
  generation_id: string | null;
  status: string;
  attempt_count: number;
}

export class GenerationWorker {
  constructor(
    private readonly db: ArenaDatabase,
    private readonly config: AppConfig,
    private readonly llmAdapter: LlmProviderAdapter,
    private readonly renderer: HyperFramesRenderer,
    private readonly workerId = `worker-${crypto.randomUUID().slice(0, 8)}`,
  ) {}

  claimNextJob(leaseSeconds = 300): JobRow | null {
    const now = new Date();
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();

    const tx = this.db.transaction((): JobRow | null => {
      const candidate = this.db
        .prepare(
          `SELECT id, request_key, canonical_model_id, prompt_id, prompt_version,
                  render_profile_version, seed, generation_id, status, attempt_count
           FROM generation_jobs
           WHERE (
             status = 'queued'
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
           ) OR (
             status IN ('generating', 'rendering')
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ?
           )
           ORDER BY created_at ASC
           LIMIT 1`,
        )
        .get(nowIso, nowIso) as JobRow | undefined;

      if (!candidate) return null;

      this.db
        .prepare(
          `UPDATE generation_jobs
           SET lease_owner = ?,
               lease_expires_at = ?,
               attempt_count = attempt_count + 1,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(this.workerId, leaseExpiresAt, nowIso, candidate.id);

      return { ...candidate, attempt_count: candidate.attempt_count + 1 };
    });

    return tx();
  }

  async processOneJob(): Promise<{ processed: boolean; jobId?: string; status?: 'ready' | 'failed' | 'requeued' }> {
    const job = this.claimNextJob();
    if (!job) return { processed: false };

    const now = new Date().toISOString();
    const modelRow = this.db
      .prepare(
        `SELECT mc.canonical_model_id, mc.api_model_id, m.id as model_id
         FROM model_catalog mc
         JOIN models m ON m.canonical_model_id = mc.canonical_model_id
         WHERE mc.canonical_model_id = ?`,
      )
      .get(job.canonical_model_id) as
      | { canonical_model_id: string; api_model_id: string; model_id: string }
      | undefined;

    const promptRow = this.db
      .prepare('SELECT id, version, prompt_text FROM prompts WHERE id = ?')
      .get(job.prompt_id) as { id: string; version: string; prompt_text: string } | undefined;

    if (!modelRow || !promptRow) {
      this.markFailed(job, 'generating', 'permanent', 'Missing model_catalog or prompt record');
      return { processed: true, jobId: job.id, status: 'failed' };
    }

    let generationId = job.generation_id;
    let sourceDir: string | null = null;
    let sourceHash: string | null = null;

    if (generationId) {
      const existingGen = this.db
        .prepare('SELECT source_path, source_hash, status FROM generations WHERE id = ?')
        .get(generationId) as { source_path: string | null; source_hash: string | null; status: string } | undefined;
      if (existingGen?.source_path && fs.existsSync(existingGen.source_path)) {
        sourceDir = existingGen.source_path;
        sourceHash = existingGen.source_hash;
      }
    }

    try {
      // Stage 1: LLM Source Generation (SKIPPED if saved source already exists!)
      if (!sourceDir) {
        this.db
          .prepare(`UPDATE generation_jobs SET status = 'generating', updated_at = ? WHERE id = ?`)
          .run(new Date().toISOString(), job.id);

        generationId = generationId ?? crypto.randomUUID();
        const workDir = path.join(this.config.generationsDir, generationId);
        fs.mkdirSync(workDir, { recursive: true });

        const llmRes = await this.llmAdapter.generateHyperFramesSource({
          canonicalModelId: modelRow.canonical_model_id,
          apiModelId: modelRow.api_model_id,
          promptVersion: promptRow.version,
          promptText: promptRow.prompt_text,
          seed: job.seed,
        });

        const rawPath = path.join(workDir, 'raw_output.txt');
        fs.writeFileSync(rawPath, llmRes.rawOutput, 'utf8');

        const srcDir = path.join(workDir, 'src');
        sourceHash = validateAndSaveSourceFiles(srcDir, llmRes.files);
        sourceDir = srcDir;

        this.db
          .prepare(
            `INSERT INTO generations (
               id, model_id, prompt_id, provider_request_id, provider_model_id,
               prompt_version, parameters_json, raw_output_path, source_path, source_hash,
               token_usage_json, cost_estimate_usd, render_profile_version, hyperframes_version,
               status, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'generated', ?)
             ON CONFLICT(id) DO UPDATE SET
               raw_output_path = excluded.raw_output_path,
               source_path = excluded.source_path,
               source_hash = excluded.source_hash,
               token_usage_json = excluded.token_usage_json,
               cost_estimate_usd = excluded.cost_estimate_usd,
               status = 'generated'`,
          )
          .run(
            generationId,
            modelRow.model_id,
            promptRow.id,
            llmRes.providerRequestId ?? null,
            modelRow.api_model_id,
            promptRow.version,
            JSON.stringify({ seed: job.seed }),
            rawPath,
            sourceDir,
            sourceHash,
            llmRes.tokenUsage ? JSON.stringify(llmRes.tokenUsage) : null,
            llmRes.costUsd ?? 0,
            job.render_profile_version,
            this.config.hyperframesVersion,
            now,
          );

        this.db
          .prepare(`UPDATE generation_jobs SET generation_id = ?, updated_at = ? WHERE id = ?`)
          .run(generationId, new Date().toISOString(), job.id);
      }

      // Stage 2: HyperFrames lint & render
      this.db
        .prepare(`UPDATE generation_jobs SET status = 'rendering', updated_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), job.id);

      const opaqueId = crypto.randomUUID();
      const videoFilename = `${opaqueId}.mp4`;
      fs.mkdirSync(this.config.videosDir, { recursive: true });
      const outputMp4Path = path.join(this.config.videosDir, videoFilename);

      const renderRes = await this.renderer.lintAndRender(
        sourceDir,
        outputMp4Path,
        job.render_profile_version,
      );

      const videoId = crypto.randomUUID();
      const poolId = crypto.randomUUID();
      const doneAt = new Date().toISOString();

      const tx = this.db.transaction(() => {
        this.db
          .prepare(`UPDATE generations SET status = 'rendered', rendered_at = ? WHERE id = ?`)
          .run(doneAt, generationId);

        this.db
          .prepare(
            `INSERT INTO videos (
               id, opaque_id, generation_id, video_path, duration_ms, width, height, fps,
               sha256, renderer_version, render_profile_version, validation_status,
               is_eligible, is_demo, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'passed', 1, 0, ?)`,
          )
          .run(
            videoId,
            opaqueId,
            generationId,
            videoFilename,
            renderRes.durationMs,
            renderRes.width,
            renderRes.height,
            renderRes.fps,
            renderRes.sha256,
            this.config.hyperframesVersion,
            job.render_profile_version,
            doneAt,
          );

        this.db
          .prepare(
            `INSERT INTO video_pool (
               id, opaque_id, video_id, generation_id, canonical_model_id,
               prompt_version, render_profile_version, hyperframes_version,
               status, source_path, source_hash, video_path, video_hash,
               duration_ms, width, height, fps, seed, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            poolId,
            opaqueId,
            videoId,
            generationId,
            modelRow.canonical_model_id,
            promptRow.version,
            job.render_profile_version,
            this.config.hyperframesVersion,
            sourceDir,
            sourceHash,
            videoFilename,
            renderRes.sha256,
            renderRes.durationMs,
            renderRes.width,
            renderRes.height,
            renderRes.fps,
            job.seed,
            doneAt,
          );

        this.db
          .prepare(
            `UPDATE generation_jobs
             SET status = 'ready', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
             WHERE id = ?`,
          )
          .run(doneAt, job.id);
      });
      tx();

      return { processed: true, jobId: job.id, status: 'ready' };
    } catch (err) {
      const stage =
        err instanceof PipelineError
          ? err.stage
          : job.status === 'rendering' || Boolean(sourceDir)
            ? 'rendering'
            : 'generating';
      const category =
        err instanceof PipelineError
          ? err.category
          : /429|5\d\d|timeout|ECONNRESET|ETIMEDOUT/i.test(String(err))
            ? 'transient'
            : 'permanent';
      const msg = err instanceof Error ? err.message : String(err);

      if (category === 'transient' && job.attempt_count <= this.config.pool.maxGenerationRetries) {
        const baseMs = 5000 * Math.pow(2, job.attempt_count - 1);
        const jitterMs = Math.floor(Math.random() * 2000);
        const nextRetryAt = new Date(Date.now() + baseMs + jitterMs).toISOString();
        this.db
          .prepare(
            `UPDATE generation_jobs
             SET status = 'queued',
                 next_retry_at = ?,
                 lease_owner = NULL,
                 lease_expires_at = NULL,
                 last_error_stage = ?,
                 last_error_category = ?,
                 last_error = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(nextRetryAt, stage, category, msg, new Date().toISOString(), job.id);
        return { processed: true, jobId: job.id, status: 'requeued' };
      }

      this.markFailed(job, stage, category, msg);
      return { processed: true, jobId: job.id, status: 'failed' };
    }
  }

  private markFailed(job: JobRow, stage: string, category: string, message: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE generation_jobs
         SET status = 'failed',
             lease_owner = NULL,
             lease_expires_at = NULL,
             last_error_stage = ?,
             last_error_category = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(stage, category, message, now, job.id);

    if (job.generation_id) {
      this.db
        .prepare(`UPDATE generations SET status = 'failed', error_stage = ?, error_message = ? WHERE id = ?`)
        .run(stage, message, job.generation_id);
    }
  }
}
