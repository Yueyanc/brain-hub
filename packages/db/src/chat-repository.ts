import { randomUUID } from 'node:crypto';
import type { BrainSession, BrainTurn, BrainTurnStatus } from '@brain-hub/protocol';
import type { BrainDatabase } from './connection.js';

interface SessionRow {
  id: string;
  title: string;
  antigravity_conversation_id: string | null;
  preferred_node_id: string | null;
  created_at: string;
  updated_at: string;
}

interface TurnRow {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: BrainTurnStatus;
  cited_task_ids_json: string;
  created_task_ids_json: string;
  engine: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

function mapSessionRow(row: SessionRow): BrainSession {
  return {
    id: row.id,
    title: row.title,
    antigravityConversationId: row.antigravity_conversation_id,
    preferredNodeId: row.preferred_node_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapTurnRow(row: TurnRow): BrainTurn {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    status: row.status,
    citedTaskIds: JSON.parse(row.cited_task_ids_json) as string[],
    createdTaskIds: JSON.parse(row.created_task_ids_json) as string[],
    engine: row.engine,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class ChatRepository {
  constructor(private readonly db: BrainDatabase) {}

  listSessions(): BrainSession[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM brain_sessions ORDER BY updated_at DESC LIMIT 50')
      .all() as unknown as SessionRow[];
    return rows.map(mapSessionRow);
  }

  getSessionWithTurns(sessionId: string): BrainSession | null {
    const row = this.db.raw
      .prepare('SELECT * FROM brain_sessions WHERE id = ?')
      .get(sessionId) as SessionRow | undefined;
    if (!row) return null;

    const turnRows = this.db.raw
      .prepare('SELECT * FROM brain_turns WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as unknown as TurnRow[];

    return {
      ...mapSessionRow(row),
      turns: turnRows.map(mapTurnRow)
    };
  }

  createSession(title: string): BrainSession {
    const now = new Date().toISOString();
    const id = `ses_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    this.db.raw
      .prepare(
        `INSERT INTO brain_sessions (id, title, antigravity_conversation_id, preferred_node_id, created_at, updated_at)
         VALUES (?, ?, NULL, NULL, ?, ?)`
      )
      .run(id, title, now, now);
    return this.getSessionWithTurns(id)!;
  }

  bindConversationId(sessionId: string, conversationId: string, nodeId?: string): void {
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `UPDATE brain_sessions
         SET antigravity_conversation_id = ?, preferred_node_id = COALESCE(?, preferred_node_id), updated_at = ?
         WHERE id = ?`
      )
      .run(conversationId, nodeId ?? null, now, sessionId);
  }

  createTurn(params: {
    sessionId: string;
    role: 'user' | 'assistant';
    content: string;
    status: BrainTurnStatus;
    citedTaskIds?: string[];
    engine?: string | null;
  }): BrainTurn {
    const now = new Date().toISOString();
    const id = `trn_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    this.db.raw
      .prepare(
        `INSERT INTO brain_turns (
          id, session_id, role, content, status, cited_task_ids_json, created_task_ids_json,
          engine, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, NULL, ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        params.role,
        params.content,
        params.status,
        JSON.stringify(params.citedTaskIds ?? []),
        params.engine ?? null,
        now,
        now
      );

    this.db.raw
      .prepare('UPDATE brain_sessions SET updated_at = ? WHERE id = ?')
      .run(now, params.sessionId);

    return this.getTurnById(id)!;
  }

  getTurnById(turnId: string): BrainTurn | null {
    const row = this.db.raw
      .prepare('SELECT * FROM brain_turns WHERE id = ?')
      .get(turnId) as TurnRow | undefined;
    return row ? mapTurnRow(row) : null;
  }

  updateTurn(
    turnId: string,
    patch: {
      content?: string;
      status?: BrainTurnStatus;
      createdTaskIds?: string[];
      engine?: string | null;
      errorMessage?: string | null;
    }
  ): BrainTurn | null {
    const existing = this.getTurnById(turnId);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `UPDATE brain_turns
         SET content = ?, status = ?, created_task_ids_json = ?, engine = ?, error_message = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.content ?? existing.content,
        patch.status ?? existing.status,
        JSON.stringify(patch.createdTaskIds ?? existing.createdTaskIds),
        patch.engine !== undefined ? patch.engine : existing.engine,
        patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        now,
        turnId
      );

    this.db.raw
      .prepare('UPDATE brain_sessions SET updated_at = ? WHERE id = ?')
      .run(now, existing.sessionId);

    return this.getTurnById(turnId);
  }
}
