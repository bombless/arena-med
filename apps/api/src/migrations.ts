import type Database from 'better-sqlite3';

interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((r) => r.name === column);
}

function addColumnIfMissing(db: Database.Database, table: string, column: string, definition: string): void {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'dynamic_pool_and_catalog_tables',
    up: (db) => {
      // Extend existing tables forward-compatibly
      addColumnIfMissing(db, 'models', 'canonical_model_id', 'TEXT');
      addColumnIfMissing(db, 'models', 'entrant_config_id', 'TEXT');
      addColumnIfMissing(db, 'models', 'retired_at', 'TEXT');

      addColumnIfMissing(db, 'generations', 'provider_model_id', 'TEXT');
      addColumnIfMissing(db, 'generations', 'prompt_version', 'TEXT');
      addColumnIfMissing(db, 'generations', 'source_hash', 'TEXT');
      addColumnIfMissing(db, 'generations', 'token_usage_json', 'TEXT');
      addColumnIfMissing(db, 'generations', 'cost_estimate_usd', 'REAL');
      addColumnIfMissing(db, 'generations', 'error_stage', 'TEXT');
      addColumnIfMissing(db, 'generations', 'render_profile_version', 'TEXT');
      addColumnIfMissing(db, 'generations', 'hyperframes_version', 'TEXT');

      addColumnIfMissing(db, 'videos', 'opaque_id', 'TEXT');
      addColumnIfMissing(db, 'videos', 'render_profile_version', 'TEXT');
      addColumnIfMissing(db, 'videos', 'validation_status', "TEXT NOT NULL DEFAULT 'passed'");

      addColumnIfMissing(db, 'battles', 'idempotency_key', 'TEXT');
      addColumnIfMissing(db, 'battles', 'server_model_a_id', 'TEXT');
      addColumnIfMissing(db, 'battles', 'server_model_b_id', 'TEXT');
      addColumnIfMissing(db, 'battles', 'sampling_policy_version', 'TEXT');

      addColumnIfMissing(db, 'votes', 'abuse_meta_json', 'TEXT');

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_videos_opaque_id ON videos(opaque_id) WHERE opaque_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_battles_idempotency_key ON battles(idempotency_key) WHERE idempotency_key IS NOT NULL;

        CREATE TABLE IF NOT EXISTS model_sources (
          id TEXT PRIMARY KEY,
          source_type TEXT NOT NULL CHECK(source_type IN ('api_catalog', 'kaggle_leaderboard', 'manual')),
          name TEXT NOT NULL,
          config_json TEXT NOT NULL DEFAULT '{}',
          enabled INTEGER NOT NULL DEFAULT 1,
          last_success_at TEXT,
          is_stale INTEGER NOT NULL DEFAULT 0,
          stale_reason TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS model_sync_runs (
          id TEXT PRIMARY KEY,
          source_id TEXT REFERENCES model_sources(id) ON DELETE RESTRICT,
          started_at TEXT NOT NULL,
          completed_at TEXT,
          status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'partial', 'failed')),
          snapshot_hash TEXT,
          error_summary TEXT
        );

        CREATE TABLE IF NOT EXISTS source_model_snapshots (
          id TEXT PRIMARY KEY,
          sync_run_id TEXT NOT NULL REFERENCES model_sync_runs(id) ON DELETE RESTRICT,
          source_id TEXT NOT NULL REFERENCES model_sources(id) ON DELETE RESTRICT,
          external_model_id TEXT NOT NULL,
          display_name TEXT NOT NULL,
          raw_json TEXT NOT NULL DEFAULT '{}',
          observed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS model_aliases (
          id TEXT PRIMARY KEY,
          source_id TEXT NOT NULL REFERENCES model_sources(id) ON DELETE RESTRICT,
          external_model_id TEXT NOT NULL,
          canonical_model_id TEXT NOT NULL,
          match_method TEXT NOT NULL CHECK(match_method IN ('manual', 'exact', 'normalized')),
          review_status TEXT NOT NULL CHECK(review_status IN ('approved', 'pending_review', 'rejected')),
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(source_id, external_model_id)
        );

        CREATE TABLE IF NOT EXISTS model_catalog (
          canonical_model_id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          provider TEXT NOT NULL,
          api_model_id TEXT NOT NULL,
          input_modalities_json TEXT NOT NULL DEFAULT '["text"]',
          output_modalities_json TEXT NOT NULL DEFAULT '["text"]',
          context_length INTEGER,
          pricing_json TEXT NOT NULL DEFAULT '{}',
          is_callable INTEGER NOT NULL DEFAULT 1,
          capability_status TEXT NOT NULL DEFAULT 'unchecked'
            CHECK(capability_status IN ('unchecked', 'passed', 'failed', 'temporarily_unavailable')),
          capability_checked_at TEXT,
          capability_error TEXT,
          is_manually_excluded INTEGER NOT NULL DEFAULT 0,
          is_eligible INTEGER NOT NULL DEFAULT 0,
          eligibility_reason TEXT NOT NULL DEFAULT '',
          eligible_since TEXT,
          retired_at TEXT,
          last_synced_at TEXT,
          raw_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS model_eligibility_snapshots (
          id TEXT PRIMARY KEY,
          sync_run_id TEXT NOT NULL REFERENCES model_sync_runs(id) ON DELETE RESTRICT,
          canonical_model_id TEXT NOT NULL REFERENCES model_catalog(canonical_model_id) ON DELETE RESTRICT,
          api_record_id TEXT,
          kaggle_record_id TEXT,
          match_rule TEXT,
          capability_status TEXT NOT NULL,
          is_eligible INTEGER NOT NULL,
          reason_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS video_pool (
          id TEXT PRIMARY KEY,
          opaque_id TEXT NOT NULL UNIQUE,
          video_id TEXT UNIQUE REFERENCES videos(id) ON DELETE RESTRICT,
          generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE RESTRICT,
          canonical_model_id TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          render_profile_version TEXT NOT NULL,
          hyperframes_version TEXT NOT NULL DEFAULT 'hyperframes-cli@0.1',
          status TEXT NOT NULL CHECK(status IN ('generating', 'rendering', 'ready', 'failed', 'archived')),
          source_path TEXT,
          source_hash TEXT,
          video_path TEXT,
          video_hash TEXT,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          width INTEGER NOT NULL DEFAULT 1920,
          height INTEGER NOT NULL DEFAULT 1080,
          fps INTEGER NOT NULL DEFAULT 30,
          seed INTEGER,
          assigned_battle_uses INTEGER NOT NULL DEFAULT 0,
          completed_battle_uses INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS generation_jobs (
          id TEXT PRIMARY KEY,
          request_key TEXT NOT NULL UNIQUE,
          canonical_model_id TEXT NOT NULL,
          prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
          prompt_version TEXT NOT NULL,
          generation_profile_id TEXT NOT NULL DEFAULT 'default',
          render_profile_version TEXT NOT NULL DEFAULT '1080p30-h264-v1',
          seed INTEGER NOT NULL DEFAULT 0,
          generation_id TEXT REFERENCES generations(id) ON DELETE RESTRICT,
          status TEXT NOT NULL CHECK(status IN ('queued', 'generating', 'rendering', 'ready', 'failed')),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at TEXT,
          lease_owner TEXT,
          lease_expires_at TEXT,
          last_error_stage TEXT,
          last_error_category TEXT,
          last_error TEXT,
          trigger_battle_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sampling_decisions (
          id TEXT PRIMARY KEY,
          battle_id TEXT NOT NULL UNIQUE REFERENCES battles(id) ON DELETE RESTRICT,
          policy_version TEXT NOT NULL,
          model_a_id TEXT NOT NULL,
          model_b_id TEXT NOT NULL,
          model_a_weight REAL NOT NULL,
          model_b_weight REAL NOT NULL,
          pair_repeat_count INTEGER NOT NULL DEFAULT 0,
          selection_reason TEXT NOT NULL DEFAULT 'weighted',
          prng_seed TEXT,
          decision_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS model_exposure_stats (
          canonical_model_id TEXT PRIMARY KEY,
          assigned_battles INTEGER NOT NULL DEFAULT 0,
          completed_battles INTEGER NOT NULL DEFAULT 0,
          skipped_battles INTEGER NOT NULL DEFAULT 0,
          abandoned_battles INTEGER NOT NULL DEFAULT 0,
          recent_completed_battles INTEGER NOT NULL DEFAULT 0,
          last_assigned_at TEXT,
          last_completed_at TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS admin_audit_logs (
          id TEXT PRIMARY KEY,
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT,
          details_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_generation_jobs_status_retry ON generation_jobs(status, next_retry_at);
        CREATE INDEX IF NOT EXISTS idx_generation_jobs_lease ON generation_jobs(lease_expires_at);
        CREATE INDEX IF NOT EXISTS idx_generation_jobs_model ON generation_jobs(canonical_model_id, status);
        CREATE INDEX IF NOT EXISTS idx_video_pool_status_model ON video_pool(status, canonical_model_id);
        CREATE INDEX IF NOT EXISTS idx_video_pool_prompt_profile ON video_pool(prompt_version, render_profile_version, status);
        CREATE INDEX IF NOT EXISTS idx_source_snapshots_sync ON source_model_snapshots(sync_run_id, source_id);
        CREATE INDEX IF NOT EXISTS idx_eligibility_snapshots_sync ON model_eligibility_snapshots(sync_run_id, canonical_model_id);
        CREATE INDEX IF NOT EXISTS idx_sampling_decisions_created ON sampling_decisions(created_at);
      `);
    },
  },
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => r.version,
    ),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const tx = db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
    });
    tx();
  }
}
