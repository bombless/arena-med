import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  databasePath: string;
  videosDir: string;
  publicVideoBaseUrl: string;
  corsOrigins: string[];
  adminToken: string;
  publicRevealHistory: boolean;
  eloInitialRating: number;
  eloKFactor: number;
  minSampleThreshold: number;
}

export function loadConfig(): AppConfig {
  const rootDir = path.resolve(process.cwd(), '../..');
  const defaultDbPath = path.join(rootDir, 'data', 'arena.sqlite');
  const defaultVideosDir = path.join(rootDir, 'data', 'videos');

  return {
    port: Number(process.env.PORT ?? 3001),
    host: process.env.HOST ?? '0.0.0.0',
    databasePath: process.env.DATABASE_PATH ?? defaultDbPath,
    videosDir: process.env.VIDEOS_DIR ?? defaultVideosDir,
    publicVideoBaseUrl: (process.env.PUBLIC_VIDEO_BASE_URL ?? 'http://localhost:3001/videos').replace(/\/$/, ''),
    corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    adminToken: process.env.ADMIN_TOKEN ?? 'dev-admin-token',
    publicRevealHistory: (process.env.PUBLIC_REVEAL_HISTORY ?? 'true') === 'true',
    eloInitialRating: Number(process.env.ELO_INITIAL_RATING ?? 1000),
    eloKFactor: Number(process.env.ELO_K_FACTOR ?? 32),
    minSampleThreshold: Number(process.env.MIN_SAMPLE_THRESHOLD ?? 10),
  };
}
