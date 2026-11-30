import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ALIAS_REVIEW_STATUSES, CreateBattleRequestSchema, SkipRequestSchema, VoteRequestSchema } from '@hma/shared';
import { z } from 'zod';
import { AdminService } from './admin/adminService.js';
import type { ModelCatalogSyncService } from './catalog/syncService.js';
import type { AppConfig } from './config.js';
import type { ArenaDatabase } from './db.js';
import { DynamicPoolService, PoolNotReadyError } from './pool/poolService.js';
import { ApiError, ArenaService } from './service.js';

export interface BuildAppOptions {
  syncService?: ModelCatalogSyncService;
}

export async function buildApp(
  db: ArenaDatabase,
  config: AppConfig,
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test',
    bodyLimit: 64 * 1024,
  });

  const service = new ArenaService(db, config);
  const poolService = new DynamicPoolService(db, config);
  const adminService = new AdminService(db, config);

  const requireAdmin = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const auth = req.headers.authorization;
    if (!auth || auth !== `Bearer ${config.adminToken}`) {
      void reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'Invalid admin token' } });
      return false;
    }
    return true;
  };

  await app.register(cors, {
    origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
  });

  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
  });

  fs.mkdirSync(config.videosDir, { recursive: true });
  await app.register(fastifyStatic, {
    root: config.videosDir,
    prefix: '/videos/',
    decorateReply: false,
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof PoolNotReadyError) {
      return reply.status(503).send({
        error: 'pool_not_ready',
        message: err.message,
        retryAfterSeconds: err.retryAfterSeconds,
      });
    }
    if (err instanceof ApiError) {
      return reply.status(err.statusCode).send({
        error: { code: err.code, message: err.message },
      });
    }
    app.log.error(err);
    return reply.status(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });

  app.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  // Opaque media serving (never leaks model identity or original paths)
  app.get('/media/:opaqueFile', async (req, reply) => {
    const { opaqueFile } = req.params as { opaqueFile: string };
    const relPath = poolService.getMediaFileByOpaqueId(opaqueFile);
    if (!relPath) {
      return reply.status(404).send({ error: { code: 'MEDIA_NOT_FOUND', message: 'Media not found' } });
    }
    const resolvedRoot = path.resolve(config.videosDir);
    const fullPath = path.resolve(resolvedRoot, relPath);
    if (!fullPath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(fullPath)) {
      return reply.status(404).send({ error: { code: 'MEDIA_NOT_FOUND', message: 'Media file missing' } });
    }
    reply.header('Content-Type', 'video/mp4');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(fs.createReadStream(fullPath));
  });

  // Dynamic Pool Battle APIs (/api/battles & /api/v1/battles)
  const handleCreateBattle = async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = CreateBattleRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid create battle payload' },
      });
    }
    return poolService.createBattle(parsed.data);
  };

  const handleGetBattle = async (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    return poolService.getBattleById(id);
  };

  const handleVote = async (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { id: string };
    const parsed = VoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid vote payload', details: parsed.error.flatten() },
      });
    }
    return service.submitVote(params.id, parsed.data);
  };

  const handleSkip = async (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { id: string };
    const parsed = SkipRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid skip payload' },
      });
    }
    return service.skipBattle(params.id, parsed.data);
  };

  app.post('/api/battles', handleCreateBattle);
  app.post('/api/v1/battles', handleCreateBattle);
  app.get('/api/battles/:id', handleGetBattle);
  app.get('/api/v1/battles/:id', handleGetBattle);
  app.post('/api/battles/:id/vote', handleVote);
  app.post('/api/v1/battles/:id/vote', handleVote);
  app.post('/api/battles/:id/skip', handleSkip);
  app.post('/api/v1/battles/:id/skip', handleSkip);

  // Public API v1
  app.get('/api/v1/battles/next', async (req) => {
    const query = req.query as { promptVersion?: string };
    return service.getNextBattle(query.promptVersion);
  });

  app.get('/api/v1/leaderboard', async (req) => {
    const query = req.query as { promptVersion?: string };
    return service.getLeaderboard(query.promptVersion);
  });

  app.get('/api/v1/stats/overview', async () => {
    return service.getStatsOverview();
  });

  app.get('/api/v1/stats/ratings-history', async (req) => {
    const query = req.query as { promptVersion?: string };
    return service.getRatingsHistory(query.promptVersion);
  });

  app.get('/api/v1/history', async (req) => {
    const query = req.query as { limit?: string };
    const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
    return service.getBattleHistory(limit);
  });

  app.get('/api/v1/data/votes.csv', async (_req, reply) => {
    const csv = service.exportVotesCsv();
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="harmonic-mean-arena-votes.csv"');
    return reply.send(csv);
  });

  app.get('/api/v1/data/export.json', async (_req, reply) => {
    const snapshot = service.exportSnapshotJson();
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="harmonic-mean-arena-export.json"');
    return reply.send(snapshot);
  });

  app.get('/api/v1/data/sampling-audit.json', async (_req, reply) => {
    const samplingDecisions = db
      .prepare(
        `SELECT battle_id, policy_version, model_a_weight, model_b_weight,
                pair_repeat_count, selection_reason, prng_seed, created_at
         FROM sampling_decisions
         ORDER BY created_at DESC
         LIMIT 500`,
      )
      .all();
    const syncRuns = db
      .prepare(
        `SELECT id, started_at, completed_at, status, snapshot_hash
         FROM model_sync_runs
         ORDER BY started_at DESC
         LIMIT 50`,
      )
      .all();
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="harmonic-mean-arena-sampling-audit.json"');
    return reply.send({
      exportedAt: new Date().toISOString(),
      samplingDecisions,
      syncRuns,
    });
  });

  // Admin API (Bearer token required)
  app.post('/api/v1/admin/rebuild-ratings', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return service.rebuildAllRatings();
  });

  app.get('/api/admin/models', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return adminService.getModelsOverview();
  });
  app.get('/api/v1/admin/models', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return adminService.getModelsOverview();
  });

  app.post('/api/admin/model-sync', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    if (!options.syncService) {
      return reply.status(501).send({
        error: { code: 'SYNC_NOT_CONFIGURED', message: 'ModelCatalogSyncService is not configured.' },
      });
    }
    const body = (req.body as { runCapabilityCheck?: boolean } | undefined) ?? {};
    return options.syncService.syncAll(Boolean(body.runCapabilityCheck));
  });

  app.post('/api/admin/aliases/:id/review', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        reviewStatus: z.enum(ALIAS_REVIEW_STATUSES),
        canonicalModelId: z.string().min(1).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Invalid alias review payload' } });
    }
    return adminService.reviewAlias(id, parsed.data.reviewStatus, parsed.data.canonicalModelId);
  });

  app.get('/api/admin/generation-jobs', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const q = req.query as { status?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), 500);
    return adminService.getGenerationJobs(q.status, limit);
  });

  app.post('/api/admin/generation-jobs/:id/retry', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    return adminService.retryGenerationJob(id);
  });

  app.get('/api/admin/pool', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return adminService.getPoolOverview();
  });

  app.get('/api/admin/sampling', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const q = req.query as { limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    return adminService.getSamplingOverview(limit);
  });

  app.post('/api/admin/generation-pause', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const parsed = z.object({ paused: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Invalid pause payload' } });
    }
    return adminService.setPaused(parsed.data.paused);
  });

  return app;
}
