import { randomUUID } from 'node:crypto';
import type {
  CreateTaskInput,
  Task,
  TaskPriority,
  TaskSource,
  TaskStatus,
  TriggerInput,
  UpdateTaskInput
} from '@brain-hub/protocol';
import type { BrainDatabase } from './connection.js';
import { TriggerRepository } from './trigger-repository.js';

interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  position: number;
  tags_json: string;
  due_at: string | null;
  source: TaskSource;
  source_ref: string | null;
  source_label: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MoveTaskOutcome {
  previousStatus: TaskStatus;
  task: Task;
}

export class TaskRepository {
  private readonly triggerRepo: TriggerRepository;

  constructor(private readonly db: BrainDatabase) {
    this.triggerRepo = new TriggerRepository(db);
  }

  private hydrateRows(rows: TaskRow[]): Task[] {
    if (rows.length === 0) return [];
    const ids = rows.map(r => r.id);
    const triggersByTask = this.triggerRepo.listTriggersByTaskIds(ids);
    const runsByTask = this.triggerRepo.listRunsByTaskIds(ids);

    return rows.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      position: Number(row.position),
      tags: JSON.parse(row.tags_json) as string[],
      dueAt: row.due_at,
      source: row.source,
      sourceRef: row.source_ref,
      sourceLabel: row.source_label,
      completedAt: row.completed_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      triggers: triggersByTask.get(row.id) ?? [],
      runs: runsByTask.get(row.id) ?? []
    }));
  }

  private upsertFts(task: {
    id: string;
    title: string;
    description: string;
    tags: string[];
    sourceLabel: string | null;
  }): void {
    this.db.raw.prepare('DELETE FROM tasks_fts WHERE task_id = ?').run(task.id);
    this.db.raw
      .prepare(
        'INSERT INTO tasks_fts (task_id, title, description, tags_text, source_label) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        task.id,
        task.title,
        task.description,
        task.tags.join(' '),
        task.sourceLabel ?? ''
      );
  }

  private syncTaskTriggers(taskId: string, triggers: readonly TriggerInput[], now: string): void {
    const existingRows = this.db.raw
      .prepare('SELECT id FROM task_triggers WHERE task_id = ?')
      .all(taskId) as unknown as Array<{ id: string }>;
    const existingIds = new Set(existingRows.map(r => r.id));
    const keptIds = new Set<string>();

    for (const item of triggers) {
      if (item.id && existingIds.has(item.id)) {
        keptIds.add(item.id);
        this.db.raw
          .prepare(
            `UPDATE task_triggers
             SET enabled = ?, execution_mode = ?, kind = ?, config_json = ?, updated_at = ?
             WHERE id = ? AND task_id = ?`
          )
          .run(
            item.enabled ? 1 : 0,
            item.executionMode,
            item.config.kind,
            JSON.stringify(item.config),
            now,
            item.id,
            taskId
          );
      } else {
        const triggerId = `trg_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
        keptIds.add(triggerId);
        this.db.raw
          .prepare(
            `INSERT INTO task_triggers (
              id, task_id, event, enabled, execution_mode, kind, config_json, created_at, updated_at
            ) VALUES (?, ?, 'on_complete', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            triggerId,
            taskId,
            item.enabled ? 1 : 0,
            item.executionMode,
            item.config.kind,
            JSON.stringify(item.config),
            now,
            now
          );
      }
    }

    for (const existingId of existingIds) {
      if (!keptIds.has(existingId)) {
        this.db.raw
          .prepare('DELETE FROM task_triggers WHERE id = ? AND task_id = ?')
          .run(existingId, taskId);
      }
    }
  }

  private reindexColumn(status: TaskStatus, orderedIds: readonly string[]): void {
    const stmt = this.db.raw.prepare('UPDATE tasks SET position = ? WHERE id = ? AND status = ?');
    for (let i = 0; i < orderedIds.length; i += 1) {
      stmt.run(i, orderedIds[i]!, status);
    }
  }

  listTasks(filters: { status?: TaskStatus; query?: string } = {}): Task[] {
    const trimmedQuery = filters.query?.trim() ?? '';

    if (trimmedQuery) {
      const matchedIds = new Set<string>();
      const sanitizedFts = trimmedQuery.replace(/["'*^():-]/g, ' ').trim();
      if (sanitizedFts) {
        try {
          const ftsRows = this.db.raw
            .prepare('SELECT task_id FROM tasks_fts WHERE tasks_fts MATCH ? LIMIT 200')
            .all(`${sanitizedFts}*`) as unknown as Array<{ task_id: string }>;
          for (const row of ftsRows) matchedIds.add(row.task_id);
        } catch {
          // Non-FTS syntax characters gracefully fall back to LIKE matching below
        }
      }

      const likePattern = `%${trimmedQuery}%`;
      const likeRows = this.db.raw
        .prepare(
          `SELECT id FROM tasks
           WHERE title LIKE ? OR description LIKE ? OR tags_json LIKE ? OR COALESCE(source_label, '') LIKE ?
           LIMIT 200`
        )
        .all(likePattern, likePattern, likePattern, likePattern) as unknown as Array<{ id: string }>;
      for (const row of likeRows) matchedIds.add(row.id);

      if (matchedIds.size === 0) return [];
      const ids = [...matchedIds];
      const placeholders = ids.map(() => '?').join(', ');
      const sql = filters.status
        ? `SELECT * FROM tasks WHERE id IN (${placeholders}) AND status = ? ORDER BY position ASC, updated_at DESC`
        : `SELECT * FROM tasks WHERE id IN (${placeholders}) ORDER BY status ASC, position ASC, updated_at DESC`;
      const rows = (
        filters.status
          ? this.db.raw.prepare(sql).all(...ids, filters.status)
          : this.db.raw.prepare(sql).all(...ids)
      ) as unknown as TaskRow[];
      return this.hydrateRows(rows);
    }

    const rows = (
      filters.status
        ? this.db.raw
            .prepare('SELECT * FROM tasks WHERE status = ? ORDER BY position ASC, updated_at DESC')
            .all(filters.status)
        : this.db.raw
            .prepare('SELECT * FROM tasks ORDER BY status ASC, position ASC, updated_at DESC')
            .all()
    ) as unknown as TaskRow[];

    return this.hydrateRows(rows);
  }

  getTaskById(taskId: string): Task | null {
    const row = this.db.raw
      .prepare('SELECT * FROM tasks WHERE id = ?')
      .get(taskId) as TaskRow | undefined;
    if (!row) return null;
    return this.hydrateRows([row])[0] ?? null;
  }

  createTask(input: CreateTaskInput): Task {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const id = `tsk_${randomUUID().replace(/-/g, '').slice(0, 14)}`;

      // Place newest tasks at the top of the column (position 0) so real-time incoming cards are immediately visible
      this.db.raw
        .prepare('UPDATE tasks SET position = position + 1 WHERE status = ?')
        .run(input.status);

      const completedAt = input.status === 'done' ? now : null;
      this.db.raw
        .prepare(
          `INSERT INTO tasks (
            id, title, description, status, priority, position,
            tags_json, due_at, source, source_ref, source_label,
            completed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.title,
          input.description,
          input.status,
          input.priority,
          JSON.stringify(input.tags),
          input.dueAt ?? null,
          input.source,
          input.sourceRef ?? null,
          input.sourceLabel ?? null,
          completedAt,
          now,
          now
        );

      this.upsertFts({
        id,
        title: input.title,
        description: input.description,
        tags: input.tags,
        sourceLabel: input.sourceLabel ?? null
      });

      if (input.triggers.length > 0) {
        this.syncTaskTriggers(id, input.triggers, now);
      }

      return this.getTaskById(id)!;
    });
  }

  updateTask(taskId: string, patch: UpdateTaskInput): Task | null {
    return this.db.transaction(() => {
      const existing = this.getTaskById(taskId);
      if (!existing) return null;

      const now = new Date().toISOString();
      const title = patch.title ?? existing.title;
      const description = patch.description ?? existing.description;
      const priority = patch.priority ?? existing.priority;
      const tags = patch.tags ?? existing.tags;
      const dueAt = patch.dueAt !== undefined ? patch.dueAt : existing.dueAt;

      this.db.raw
        .prepare(
          `UPDATE tasks
           SET title = ?, description = ?, priority = ?, tags_json = ?, due_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(title, description, priority, JSON.stringify(tags), dueAt, now, taskId);

      this.upsertFts({
        id: taskId,
        title,
        description,
        tags,
        sourceLabel: existing.sourceLabel
      });

      if (patch.triggers !== undefined) {
        this.syncTaskTriggers(taskId, patch.triggers, now);
      }

      return this.getTaskById(taskId);
    });
  }

  moveTask(taskId: string, targetStatus: TaskStatus, targetIndex?: number): MoveTaskOutcome | null {
    return this.db.transaction(() => {
      const existing = this.getTaskById(taskId);
      if (!existing) return null;

      const previousStatus = existing.status;
      const now = new Date().toISOString();

      const sourceRows = this.db.raw
        .prepare('SELECT id FROM tasks WHERE status = ? ORDER BY position ASC, updated_at DESC')
        .all(previousStatus) as unknown as Array<{ id: string }>;
      const sourceIds = sourceRows.map(r => r.id).filter(id => id !== taskId);

      let destinationIds: string[];
      if (previousStatus === targetStatus) {
        destinationIds = [...sourceIds];
      } else {
        const destRows = this.db.raw
          .prepare('SELECT id FROM tasks WHERE status = ? ORDER BY position ASC, updated_at DESC')
          .all(targetStatus) as unknown as Array<{ id: string }>;
        destinationIds = destRows.map(r => r.id);
      }

      const clampedIndex =
        targetIndex === undefined
          ? 0
          : Math.max(0, Math.min(targetIndex, destinationIds.length));
      destinationIds.splice(clampedIndex, 0, taskId);

      const completedAt =
        targetStatus === 'done'
          ? (existing.completedAt ?? now)
          : null;

      this.db.raw
        .prepare(
          'UPDATE tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?'
        )
        .run(targetStatus, completedAt, now, taskId);

      if (previousStatus !== targetStatus) {
        this.reindexColumn(previousStatus, sourceIds);
      }
      this.reindexColumn(targetStatus, destinationIds);

      return {
        previousStatus,
        task: this.getTaskById(taskId)!
      };
    });
  }

  deleteTask(taskId: string): boolean {
    return this.db.transaction(() => {
      const result = this.db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
      this.db.raw.prepare('DELETE FROM tasks_fts WHERE task_id = ?').run(taskId);
      return result.changes > 0;
    });
  }
}
