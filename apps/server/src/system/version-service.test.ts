import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReleaseSummary } from '@brain-hub/protocol';
import { openBrainDatabase, type BrainDatabase } from '@brain-hub/db';
import { compareSemver, VersionService, type ReleaseFetcher } from './version-service.js';

class StubReleaseFetcher implements ReleaseFetcher {
  constructor(private readonly releases: ReleaseSummary[]) {}
  async listReleases(): Promise<ReleaseSummary[]> {
    return this.releases;
  }
}

describe('VersionService remote upgrade & safe rollback', () => {
  const tempDirs: string[] = [];
  const dbs: BrainDatabase[] = [];

  afterEach(() => {
    while (dbs.length > 0) dbs.pop()?.close();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it('compares SemVer tags accurately including prereleases', () => {
    expect(compareSemver('v0.2.0', 'v0.1.9')).toBeGreaterThan(0);
    expect(compareSemver('v0.1.0', 'v0.1.0-rc.1')).toBeGreaterThan(0);
    expect(compareSemver('v0.1.0', 'v0.1.0')).toBe(0);
  });

  it('computes update + rollback candidates, creates atomic SQLite VACUUM INTO snapshot, and queues ops safely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-hub-ver-'));
    tempDirs.push(dir);
    const db = openBrainDatabase(join(dir, 'brain-hub.db'));
    dbs.push(db);

    mkdirSync(join(dir, 'ops'), { recursive: true });
    writeFileSync(join(dir, 'ops', 'updater.ready'), 'ready\n', 'utf8');

    const fetcher = new StubReleaseFetcher([
      {
        version: 'v0.2.0',
        name: 'v0.2.0',
        body: 'New features',
        publishedAt: '2026-12-03T00:00:00Z',
        htmlUrl: 'https://github.com/Yueyanc/brain-hub/releases/tag/v0.2.0',
        prerelease: false
      },
      {
        version: 'v0.1.1',
        name: 'v0.1.1',
        body: 'Current',
        publishedAt: '2026-12-02T00:00:00Z',
        htmlUrl: 'https://github.com/Yueyanc/brain-hub/releases/tag/v0.1.1',
        prerelease: false
      },
      {
        version: 'v0.1.0',
        name: 'v0.1.0',
        body: 'Initial',
        publishedAt: '2026-12-01T00:00:00Z',
        htmlUrl: 'https://github.com/Yueyanc/brain-hub/releases/tag/v0.1.0',
        prerelease: false
      }
    ]);

    const service = new VersionService(
      db,
      {
        version: 'v0.1.1',
        commitSha: 'abc1234',
        buildDate: '2026-12-02T00:00:00Z',
        buildType: 'release',
        githubRepo: 'Yueyanc/brain-hub'
      },
      fetcher
    );

    const info = await service.getVersionInfo(true);
    expect(info.hasUpdate).toBe(true);
    expect(info.latestVersion).toBe('v0.2.0');
    expect(info.rollbackVersions.map(r => r.version)).toEqual(['v0.1.0']);
    expect(info.remoteUpdaterEnabled).toBe(true);

    // Queue upgrade -> creates pre-upgrade DB backup & pending-action.json
    const upgradeAction = await service.queueUpgrade('v0.2.0');
    expect(upgradeAction.action).toBe('upgrade');
    expect(upgradeAction.targetVersion).toBe('v0.2.0');
    expect(upgradeAction.backupFile).toBeTruthy();
    expect(existsSync(join(dir, 'backups', upgradeAction.backupFile!))).toBe(true);

    const queuedJson = JSON.parse(readFileSync(join(dir, 'ops', 'pending-action.json'), 'utf8'));
    expect(queuedJson.id).toBe(upgradeAction.id);

    // Duplicate concurrent action is rejected cleanly
    await expect(service.queueRollback({ targetVersion: 'v0.1.0' })).rejects.toThrow('已有进行中');

    // Clear queue & verify rollback rejects unverified tags
    rmSync(join(dir, 'ops', 'pending-action.json'));
    await expect(service.queueRollback({ targetVersion: 'v9.9.9' })).rejects.toThrow('安全回退候选');

    const rollbackAction = await service.queueRollback({
      targetVersion: 'v0.1.0',
      restoreBackupFile: upgradeAction.backupFile!
    });
    expect(rollbackAction.action).toBe('rollback');
    expect(rollbackAction.restoreBackupFile).toBe(upgradeAction.backupFile);
  });
});
