import type { DatabaseSync } from 'node:sqlite';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_kanban_and_workflows',
    sql: `
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'done')),
        priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
        position INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        due_at TEXT,
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'chat', 'feishu', 'trigger')),
        source_ref TEXT,
        source_label TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status_pos ON tasks (status, position);

      CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
        task_id UNINDEXED,
        title,
        description,
        tags_text,
        source_label
      );

      CREATE TABLE IF NOT EXISTS task_triggers (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        event TEXT NOT NULL DEFAULT 'on_complete' CHECK (event = 'on_complete'),
        enabled INTEGER NOT NULL DEFAULT 1,
        execution_mode TEXT NOT NULL DEFAULT 'confirm' CHECK (execution_mode IN ('confirm', 'auto')),
        kind TEXT NOT NULL CHECK (kind IN ('notify_feishu', 'run_ai_agent', 'create_followup_task', 'webhook')),
        config_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_task_triggers_task_id ON task_triggers (task_id);

      CREATE TABLE IF NOT EXISTS trigger_runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        task_title TEXT NOT NULL,
        trigger_id TEXT NOT NULL REFERENCES task_triggers(id) ON DELETE CASCADE,
        trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('notify_feishu', 'run_ai_agent', 'create_followup_task', 'webhook')),
        execution_mode TEXT NOT NULL CHECK (execution_mode IN ('confirm', 'auto')),
        status TEXT NOT NULL CHECK (status IN ('pending_confirm', 'running', 'succeeded', 'failed', 'cancelled')),
        idempotency_key TEXT NOT NULL UNIQUE,
        resolved_config_json TEXT NOT NULL,
        result_summary TEXT,
        error_message TEXT,
        external_ref_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_trigger_runs_task_id ON trigger_runs (task_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_trigger_runs_trigger_id ON trigger_runs (trigger_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_trigger_runs_status ON trigger_runs (status, created_at DESC);

      CREATE TABLE IF NOT EXISTS brain_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        antigravity_conversation_id TEXT,
        preferred_node_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS brain_turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES brain_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        cited_task_ids_json TEXT NOT NULL DEFAULT '[]',
        created_task_ids_json TEXT NOT NULL DEFAULT '[]',
        engine TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_brain_turns_session_id ON brain_turns (session_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS nodes (
        node_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        default_model TEXT NOT NULL DEFAULT 'pro',
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        projects_json TEXT NOT NULL DEFAULT '[]',
        last_heartbeat_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `
  }
];

export function applyMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map(row => Number(row.version)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      db.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
      ).run(migration.version, migration.name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
