import fs from 'node:fs';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { SkipRequestSchema, VoteRequestSchema } from '@hma/shared';
import type { AppConfig } from './config.js';
import type { ArenaDatabase } from './db.js';
import { ApiError, ArenaService } from './service.js';

export async function buildApp(db: ArenaDatabase, config: AppConfig): Promise<FastifyInstance> {
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test',
    bodyLimit: 64 * 1024,
  });

  const service = new ArenaService(db, config);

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

  // Public API v1
  app.get('/api/v1/battles/next', async (req) => {
    const query = req.query as { promptVersion?: string };
    return service.getNextBattle(query.promptVersion);
  });

  app.post('/api/v1/battles/:id/vote', async (req, reply) => {
    const params = req.params as { id: string };
    const parsed = VoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid vote payload', details: parsed.error.flatten() },
      });
    }
    return service.submitVote(params.id, parsed.data);
  });

  app.post('/api/v1/battles/:id/skip', async (req, reply) => {
    const params = req.params as { id: string };
    const parsed = SkipRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid skip payload' },
      });
    }
    return service.skipBattle(params.id, parsed.data);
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

  // Admin API (Bearer token required)
  app.post('/api/v1/admin/rebuild-ratings', async (req, reply) => {
    const auth = req.headers.authorization;
    if (!auth || auth !== `Bearer ${config.adminToken}`) {
      return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'Invalid admin token' } });
    }
    return service.rebuildAllRatings();
  });

  return app;
}
