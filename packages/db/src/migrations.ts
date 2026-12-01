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
  },
  {
    version: 2,
    name: 'feishu_sync_and_knowledge_base',
    sql: `
      CREATE TABLE IF NOT EXISTS feishu_messages (
        message_id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        chat_name TEXT NOT NULL DEFAULT '',
        chat_type TEXT NOT NULL DEFAULT 'group' CHECK (chat_type IN ('p2p', 'group')),
        sender_id TEXT NOT NULL DEFAULT '',
        sender_name TEXT NOT NULL DEFAULT '',
        sender_type TEXT NOT NULL DEFAULT 'user' CHECK (sender_type IN ('user', 'bot')),
        msg_type TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL DEFAULT '',
        mentions_json TEXT NOT NULL DEFAULT '[]',
        mentioned_owner INTEGER NOT NULL DEFAULT 0,
        reply_to_message_id TEXT,
        thread_id TEXT,
        app_link TEXT NOT NULL DEFAULT '',
        sent_at TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        task_extraction_status TEXT NOT NULL DEFAULT 'pending'
          CHECK (task_extraction_status IN ('pending', 'extracted', 'skipped', 'ignored', 'failed')),
        extracted_task_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_feishu_messages_chat_sent
        ON feishu_messages (chat_id, sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_feishu_messages_sent
        ON feishu_messages (sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_feishu_messages_extraction
        ON feishu_messages (task_extraction_status, sent_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS feishu_messages_fts USING fts5(
        message_id UNINDEXED,
        chat_name,
        sender_name,
        content
      );

      CREATE TABLE IF NOT EXISTS feishu_docs (
        doc_token TEXT PRIMARY KEY,
        doc_type TEXT NOT NULL DEFAULT 'docx'
          CHECK (doc_type IN ('docx', 'doc', 'wiki', 'sheet', 'file')),
        title TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        owner_name TEXT NOT NULL DEFAULT '',
        revision_id TEXT,
        remote_updated_at TEXT,
        content_markdown TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        chunk_count INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_feishu_docs_updated
        ON feishu_docs (updated_at DESC);

      CREATE TABLE IF NOT EXISTS feishu_doc_chunks (
        id TEXT PRIMARY KEY,
        doc_token TEXT NOT NULL REFERENCES feishu_docs(doc_token) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        heading TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_feishu_doc_chunks_doc
        ON feishu_doc_chunks (doc_token, chunk_index ASC);

      CREATE VIRTUAL TABLE IF NOT EXISTS feishu_doc_chunks_fts USING fts5(
        doc_token UNINDEXED,
        chunk_index UNINDEXED,
        title,
        heading,
        content
      );

      CREATE TABLE IF NOT EXISTS sync_cursors (
        cursor_key TEXT PRIMARY KEY,
        cursor_value TEXT NOT NULL,
        last_synced_at TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}'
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
