import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations } from './migrations.js';

export type ArenaDatabase = Database.Database;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS prompts (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  change_notes TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_model_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  model_version TEXT,
  notes TEXT NOT NULL DEFAULT '',
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id),
  prompt_id TEXT NOT NULL REFERENCES prompts(id),
  provider_request_id TEXT,
  parameters_json TEXT NOT NULL DEFAULT '{}',
  raw_output_path TEXT,
  source_path TEXT,
  status TEXT NOT NULL CHECK(status IN ('queued', 'generated', 'rendered', 'failed')),
  error_message TEXT,
  created_at TEXT NOT NULL,
  rendered_at TEXT
);

CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES generations(id),
  video_path TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  fps INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  renderer_version TEXT NOT NULL,
  is_eligible INTEGER NOT NULL DEFAULT 1,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS battles (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompts(id),
  video_a_id TEXT NOT NULL REFERENCES videos(id),
  video_b_id TEXT NOT NULL REFERENCES videos(id),
  status TEXT NOT NULL CHECK(status IN ('open', 'voted', 'skipped', 'disabled')),
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  CHECK (video_a_id != video_b_id)
);

CREATE TABLE IF NOT EXISTS votes (
  id TEXT PRIMARY KEY,
  battle_id TEXT NOT NULL UNIQUE REFERENCES battles(id),
  voter_token_hash TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  choice TEXT NOT NULL CHECK(choice IN ('A_WIN', 'B_WIN', 'TIE', 'BOTH_BAD')),
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skip_events (
  id TEXT PRIMARY KEY,
  battle_id TEXT NOT NULL REFERENCES battles(id),
  voter_token_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rating_events (
  id TEXT PRIMARY KEY,
  vote_id TEXT NOT NULL REFERENCES votes(id),
  model_id TEXT NOT NULL REFERENCES models(id),
  rating_before REAL NOT NULL,
  rating_after REAL NOT NULL,
  delta REAL NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_ratings (
  model_id TEXT PRIMARY KEY REFERENCES models(id),
  rating REAL NOT NULL,
  scored_matches INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  ties INTEGER NOT NULL DEFAULT 0,
  both_bad_count INTEGER NOT NULL DEFAULT 0,
  last_battle_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_generations_model_id ON generations(model_id);
CREATE INDEX IF NOT EXISTS idx_generations_prompt_id ON generations(prompt_id);
CREATE INDEX IF NOT EXISTS idx_videos_generation_id ON videos(generation_id);
CREATE INDEX IF NOT EXISTS idx_battles_prompt_id ON battles(prompt_id);
CREATE INDEX IF NOT EXISTS idx_battles_video_a_id ON battles(video_a_id);
CREATE INDEX IF NOT EXISTS idx_battles_video_b_id ON battles(video_b_id);
CREATE INDEX IF NOT EXISTS idx_battles_created_at ON battles(created_at);
CREATE INDEX IF NOT EXISTS idx_votes_created_at ON votes(created_at);
CREATE INDEX IF NOT EXISTS idx_rating_events_model_id ON rating_events(model_id);
CREATE INDEX IF NOT EXISTS idx_rating_events_created_at ON rating_events(created_at);
`;

export function openDatabase(dbPath: string): ArenaDatabase {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  runMigrations(db);
  return db;
}
