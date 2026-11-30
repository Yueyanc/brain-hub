import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyMigrations } from './migrations.js';

export interface BrainDatabase {
  readonly raw: DatabaseSync;
  readonly path: string;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export function openBrainDatabase(dbPath: string): BrainDatabase {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const raw = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    raw.exec('PRAGMA journal_mode = WAL;');
  }
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA busy_timeout = 5000;');
  raw.exec('PRAGMA synchronous = NORMAL;');

  applyMigrations(raw);

  let depth = 0;

  return {
    raw,
    path: dbPath,
    transaction<T>(fn: () => T): T {
      const savepointName = `sp_${depth}`;
      if (depth === 0) {
        raw.exec('BEGIN IMMEDIATE');
      } else {
        raw.exec(`SAVEPOINT ${savepointName}`);
      }
      depth += 1;
      try {
        const result = fn();
        depth -= 1;
        if (depth === 0) {
          raw.exec('COMMIT');
        } else {
          raw.exec(`RELEASE SAVEPOINT ${savepointName}`);
        }
        return result;
      } catch (err) {
        depth -= 1;
        if (depth === 0) {
          raw.exec('ROLLBACK');
        } else {
          raw.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          raw.exec(`RELEASE SAVEPOINT ${savepointName}`);
        }
        throw err;
      }
    },
    close() {
      raw.close();
    }
  };
}
