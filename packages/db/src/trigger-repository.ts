import { randomUUID } from 'node:crypto';
import {
  TriggerConfigSchema,
  type TaskTrigger,
  type TriggerConfig,
  type TriggerExecutionMode,
  type TriggerRun,
  type TriggerRunStatus
} from '@brain-hub/protocol';
import type { BrainDatabase } from './connection.js';

interface TriggerRow {
  id: string;
  task_id: string;
  event: 'on_complete';
  enabled: number;
  execution_mode: TriggerExecutionMode;
  kind: TriggerConfig['kind'];
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface TriggerRunRow {
  id: string;
  task_id: string;
  task_title: string;
  trigger_id: string;
  trigger_kind: TriggerConfig['kind'];
  execution_mode: TriggerExecutionMode;
  status: TriggerRunStatus;
  idempotency_key: string;
  resolved_config_json: string;
  result_summary: string | null;
  error_message: string | null;
  external_ref_id: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export function mapTriggerRow(row: TriggerRow): TaskTrigger {
  return {
    id: row.id,
    taskId: row.task_id,
    event: row.event,
    enabled: row.enabled === 1,
    executionMode: row.execution_mode,
    config: TriggerConfigSchema.parse(JSON.parse(row.config_json)),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function mapTriggerRunRow(row: TriggerRunRow): TriggerRun {
  return {
    id: row.id,
    taskId: row.task_id,
    taskTitle: row.task_title,
    triggerId: row.trigger_id,
    triggerKind: row.trigger_kind,
    executionMode: row.execution_mode,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    resolvedConfig: TriggerConfigSchema.parse(JSON.parse(row.resolved_config_json)),
    resultSummary: row.result_summary,
    errorMessage: row.error_message,
    externalRefId: row.external_ref_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at
  };
}

export class TriggerRepository {
  constructor(private readonly db: BrainDatabase) {}

  getTriggerById(triggerId: string): TaskTrigger | null {
    const row = this.db.raw
      .prepare('SELECT * FROM task_triggers WHERE id = ?')
      .get(triggerId) as TriggerRow | undefined;
    return row ? mapTriggerRow(row) : null;
  }

  listTriggersByTaskIds(taskIds: readonly string[]): Map<string, TaskTrigger[]> {
    const grouped = new Map<string, TaskTrigger[]>();
    if (taskIds.length === 0) return grouped;

    const placeholders = taskIds.map(() => '?').join(', ');
    const rows = this.db.raw
      .prepare(`SELECT * FROM task_triggers WHERE task_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...taskIds) as unknown as TriggerRow[];

    for (const row of rows) {
      const trigger = mapTriggerRow(row);
      const list = grouped.get(trigger.taskId) ?? [];
      list.push(trigger);
      grouped.set(trigger.taskId, list);
    }
    return grouped;
  }

  listRunsByTaskIds(taskIds: readonly string[]): Map<string, TriggerRun[]> {
    const grouped = new Map<string, TriggerRun[]>();
    if (taskIds.length === 0) return grouped;

    const placeholders = taskIds.map(() => '?').join(', ');
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM trigger_runs WHERE task_id IN (${placeholders}) ORDER BY created_at DESC`
      )
      .all(...taskIds) as unknown as TriggerRunRow[];

    for (const row of rows) {
      const run = mapTriggerRunRow(row);
      const list = grouped.get(run.taskId) ?? [];
      list.push(run);
      grouped.set(run.taskId, list);
    }
    return grouped;
  }

  getRunById(runId: string): TriggerRun | null {
    const row = this.db.raw
      .prepare('SELECT * FROM trigger_runs WHERE id = ?')
      .get(runId) as TriggerRunRow | undefined;
    return row ? mapTriggerRunRow(row) : null;
  }

  listPendingConfirmRuns(): TriggerRun[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM trigger_runs WHERE status = 'pending_confirm' ORDER BY created_at DESC`
      )
      .all() as unknown as TriggerRunRow[];
    return rows.map(mapTriggerRunRow);
  }

  listRecentRuns(limit = 30): TriggerRun[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM trigger_runs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as TriggerRunRow[];
    return rows.map(mapTriggerRunRow);
  }

  hasBlockingRunForTrigger(triggerId: string): boolean {
    const row = this.db.raw
      .prepare(
        `SELECT 1 AS found FROM trigger_runs
         WHERE trigger_id = ? AND status IN ('pending_confirm', 'running', 'succeeded')
         LIMIT 1`
      )
      .get(triggerId) as { found: number } | undefined;
    return Boolean(row?.found);
  }

  createRun(params: {
    taskId: string;
    taskTitle: string;
    trigger: TaskTrigger;
    resolvedConfig: TriggerConfig;
    status: 'pending_confirm' | 'running';
    idempotencyKey?: string;
  }): TriggerRun {
    const now = new Date().toISOString();
    const id = `run_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const idempotencyKey =
      params.idempotencyKey ?? `trig_${params.trigger.id}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

    this.db.raw
      .prepare(
        `INSERT INTO trigger_runs (
          id, task_id, task_title, trigger_id, trigger_kind, execution_mode,
          status, idempotency_key, resolved_config_json,
          result_summary, error_message, external_ref_id,
          created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL)`
      )
      .run(
        id,
        params.taskId,
        params.taskTitle,
        params.trigger.id,
        params.trigger.config.kind,
        params.trigger.executionMode,
        params.status,
        idempotencyKey,
        JSON.stringify(params.resolvedConfig),
        now,
        now
      );

    return this.getRunById(id)!;
  }

  cancelPendingRunsForTask(taskId: string): string[] {
    return this.db.transaction(() => {
      const pendingRows = this.db.raw
        .prepare(
          `SELECT id FROM trigger_runs WHERE task_id = ? AND status = 'pending_confirm'`
        )
        .all(taskId) as unknown as Array<{ id: string }>;

      if (pendingRows.length === 0) return [];
      const now = new Date().toISOString();
      this.db.raw
        .prepare(
          `UPDATE trigger_runs
           SET status = 'cancelled', updated_at = ?, completed_at = ?
           WHERE task_id = ? AND status = 'pending_confirm'`
        )
        .run(now, now, taskId);

      return pendingRows.map(r => r.id);
    });
  }

  /**
   * Atomic Compare-And-Swap: transitions pending_confirm -> running.
   * Returns null if already claimed, cancelled, or not found (prevents duplicate sends).
   */
  claimPendingRun(runId: string, updatedConfig?: TriggerConfig): TriggerRun | null {
    return this.db.transaction(() => {
      const existing = this.getRunById(runId);
      if (!existing || existing.status !== 'pending_confirm') return null;

      const nextConfig = updatedConfig ?? existing.resolvedConfig;
      const now = new Date().toISOString();
      const result = this.db.raw
        .prepare(
          `UPDATE trigger_runs
           SET status = 'running', resolved_config_json = ?, error_message = NULL, updated_at = ?
           WHERE id = ? AND status = 'pending_confirm'`
        )
        .run(JSON.stringify(nextConfig), now, runId);

      if (result.changes === 0) return null;
      return this.getRunById(runId);
    });
  }

  /**
   * Atomic Compare-And-Swap: transitions failed -> running for manual retry.
   */
  claimFailedRunForRetry(runId: string): TriggerRun | null {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const result = this.db.raw
        .prepare(
          `UPDATE trigger_runs
           SET status = 'running', error_message = NULL, completed_at = NULL, updated_at = ?
           WHERE id = ? AND status = 'failed'`
        )
        .run(now, runId);

      if (result.changes === 0) return null;
      return this.getRunById(runId);
    });
  }

  cancelPendingRun(runId: string): TriggerRun | null {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const result = this.db.raw
        .prepare(
          `UPDATE trigger_runs
           SET status = 'cancelled', updated_at = ?, completed_at = ?
           WHERE id = ? AND status = 'pending_confirm'`
        )
        .run(now, now, runId);

      if (result.changes === 0) return null;
      return this.getRunById(runId);
    });
  }

  markRunSucceeded(
    runId: string,
    outcome: { resultSummary: string; externalRefId?: string | null }
  ): TriggerRun | null {
    const now = new Date().toISOString();
    const result = this.db.raw
      .prepare(
        `UPDATE trigger_runs
         SET status = 'succeeded', result_summary = ?, external_ref_id = ?, error_message = NULL,
             updated_at = ?, completed_at = ?
         WHERE id = ? AND status = 'running'`
      )
      .run(outcome.resultSummary, outcome.externalRefId ?? null, now, now, runId);

    if (result.changes === 0) return null;
    return this.getRunById(runId);
  }

  markRunFailed(runId: string, errorMessage: string): TriggerRun | null {
    const now = new Date().toISOString();
    const result = this.db.raw
      .prepare(
        `UPDATE trigger_runs
         SET status = 'failed', error_message = ?, updated_at = ?, completed_at = ?
         WHERE id = ? AND status = 'running'`
      )
      .run(errorMessage, now, now, runId);

    if (result.changes === 0) return null;
    return this.getRunById(runId);
  }
}
