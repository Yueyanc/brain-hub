import type { BrainDatabase } from './connection.js';

export class SettingRepository {
  constructor(private readonly db: BrainDatabase) {}

  get<T>(key: string): T | null {
    const row = this.db.raw
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.value_json) as T;
  }

  set<T>(key: string, value: T): void {
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now);
  }

  delete(key: string): void {
    this.db.raw.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
}
