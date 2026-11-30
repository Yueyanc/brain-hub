import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  OpsActionRecordSchema,
  SemverTagRegex,
  type BackupSnapshot,
  type OpsActionRecord,
  type ReleaseSummary,
  type VersionInfo
} from '@brain-hub/protocol';
import type { BrainDatabase } from '@brain-hub/db';

export interface BuildMetadata {
  version: string;
  commitSha: string;
  buildDate: string;
  buildType: 'release' | 'source';
  githubRepo: string;
}

export interface ReleaseFetcher {
  listReleases(repo: string): Promise<ReleaseSummary[]>;
}

interface GitHubReleaseApiItem {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
}

const RELEASE_CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_ROLLBACK_CANDIDATES = 5;
const SAFE_BACKUP_NAME_RE = /^[a-zA-Z0-9._-]+\.db$/;

export function parseSemver(tag: string): { major: number; minor: number; patch: number; pre: string } | null {
  const cleaned = tag.trim().replace(/^v/, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? ''
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

export class GitHubReleaseFetcher implements ReleaseFetcher {
  async listReleases(repo: string): Promise<ReleaseSummary[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repo}/releases?per_page=15`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'brain-hub-updater'
          },
          signal: controller.signal
        }
      );
      if (!res.ok) {
        throw new Error(`GitHub Releases API 返回 HTTP ${res.status}`);
      }
      const items = (await res.json()) as GitHubReleaseApiItem[];
      return items
        .filter(item => !item.draft && item.tag_name && SemverTagRegex.test(item.tag_name))
        .map(item => ({
          version: item.tag_name!,
          name: item.name || item.tag_name!,
          body: item.body ?? '',
          publishedAt: item.published_at ?? '',
          htmlUrl: item.html_url ?? '',
          prerelease: Boolean(item.prerelease)
        }));
    } finally {
      clearTimeout(timer);
    }
  }
}

export class VersionService {
  private cache: { releases: ReleaseSummary[]; fetchedAtMs: number } | null = null;
  private readonly dataDir: string | null;
  private readonly backupsDir: string | null;
  private readonly opsDir: string | null;

  constructor(
    private readonly db: BrainDatabase,
    private readonly build: BuildMetadata,
    private readonly fetcher: ReleaseFetcher = new GitHubReleaseFetcher()
  ) {
    this.dataDir = db.path === ':memory:' ? null : dirname(db.path);
    this.backupsDir = this.dataDir ? join(this.dataDir, 'backups') : null;
    this.opsDir = this.dataDir ? join(this.dataDir, 'ops') : null;
  }

  getBuildMetadata(): BuildMetadata {
    return this.build;
  }

  private readJsonRecord(filePath: string): OpsActionRecord | null {
    if (!existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      const result = OpsActionRecordSchema.safeParse(parsed);
      return result.success ? result.data : null;
    } catch {
      return null;
    }
  }

  private writeAtomicJson(filePath: string, payload: unknown): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(tmpPath, filePath);
  }

  isRemoteUpdaterEnabled(): boolean {
    if (!this.opsDir) return false;
    return existsSync(join(this.opsDir, 'updater.ready'));
  }

  listBackups(): BackupSnapshot[] {
    if (!this.backupsDir || !existsSync(this.backupsDir)) return [];
    const snapshots: BackupSnapshot[] = [];
    for (const entry of readdirSync(this.backupsDir)) {
      if (!SAFE_BACKUP_NAME_RE.test(entry)) continue;
      const fullPath = join(this.backupsDir, entry);
      try {
        const st = statSync(fullPath);
        if (!st.isFile()) continue;
        const versionMatch = entry.match(/(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
        snapshots.push({
          filename: entry,
          version: versionMatch?.[1] ?? 'unknown',
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString()
        });
      } catch {
        // Ignore transient files
      }
    }
    return snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
  }

  /**
   * Creates a consistent point-in-time SQLite snapshot safe under active WAL writes.
   */
  createDatabaseSnapshot(label: string): BackupSnapshot {
    if (!this.backupsDir) {
      throw new Error('内存数据库模式不支持创建持久化快照');
    }
    mkdirSync(this.backupsDir, { recursive: true });
    const safeLabel = label.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 48);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeVersion = this.build.version.replace(/[^a-zA-Z0-9._-]/g, '-');
    const filename = `brain-hub-${safeVersion}-${safeLabel}-${stamp}.db`;
    const targetPath = join(this.backupsDir, filename);

    // SQLite VACUUM INTO produces a clean, compacted standalone snapshot even while WAL is active
    const escaped = targetPath.replace(/'/g, "''");
    this.db.raw.exec(`VACUUM INTO '${escaped}'`);

    const st = statSync(targetPath);
    return {
      filename,
      version: this.build.version,
      sizeBytes: st.size,
      createdAt: st.mtime.toISOString()
    };
  }

  async getVersionInfo(forceRefresh = false): Promise<VersionInfo> {
    const now = Date.now();
    let releases: ReleaseSummary[] = [];
    let cached = false;
    let warning: string | null = null;

    if (!forceRefresh && this.cache && now - this.cache.fetchedAtMs < RELEASE_CACHE_TTL_MS) {
      releases = this.cache.releases;
      cached = true;
    } else {
      try {
        releases = await this.fetcher.listReleases(this.build.githubRepo);
        this.cache = { releases, fetchedAtMs: now };
      } catch (err) {
        warning = err instanceof Error ? err.message : '检查 GitHub Release 失败';
        if (this.cache) {
          releases = this.cache.releases;
          cached = true;
        }
      }
    }

    const stableReleases = releases
      .filter(r => !r.prerelease)
      .sort((a, b) => compareSemver(b.version, a.version));

    const latestRelease = stableReleases[0] ?? null;
    const latestVersion = latestRelease?.version ?? this.build.version;
    const hasUpdate =
      latestRelease !== null && compareSemver(latestRelease.version, this.build.version) > 0;

    // Expose up to 5 recent stable releases older than current version for safe rollback
    const rollbackVersions = stableReleases
      .filter(r => compareSemver(r.version, this.build.version) < 0)
      .slice(0, MAX_ROLLBACK_CANDIDATES);

    const pendingAction = this.opsDir
      ? this.readJsonRecord(join(this.opsDir, 'pending-action.json'))
      : null;
    const lastActionResult = this.opsDir
      ? this.readJsonRecord(join(this.opsDir, 'last-result.json'))
      : null;

    return {
      currentVersion: this.build.version,
      commitSha: this.build.commitSha,
      buildDate: this.build.buildDate,
      buildType: this.build.buildType,
      githubRepo: this.build.githubRepo,
      latestVersion,
      hasUpdate,
      latestRelease,
      rollbackVersions,
      cached,
      warning,
      remoteUpdaterEnabled: this.isRemoteUpdaterEnabled(),
      backups: this.listBackups(),
      pendingAction,
      lastActionResult
    };
  }

  async queueUpgrade(targetVersion?: string): Promise<OpsActionRecord> {
    if (!this.opsDir || !this.isRemoteUpdaterEnabled()) {
      throw new Error('当前环境未启用宿主机自动更新器，请在服务器执行 brain-hub-ctl.sh upgrade');
    }
    const existingPending = this.readJsonRecord(join(this.opsDir, 'pending-action.json'));
    if (existingPending && (existingPending.status === 'queued' || existingPending.status === 'running')) {
      throw new Error(`已有进行中的版本任务（${existingPending.targetVersion}），请稍候完成`);
    }

    const info = await this.getVersionInfo(true);
    const resolvedTarget = targetVersion ?? info.latestVersion;
    if (!SemverTagRegex.test(resolvedTarget)) {
      throw new Error(`非法版本号：${resolvedTarget}`);
    }

    const knownReleases = this.cache?.releases ?? [];
    if (!knownReleases.some(r => r.version === resolvedTarget)) {
      throw new Error(`版本 ${resolvedTarget} 不在已发布的 GitHub Release 列表中`);
    }
    if (compareSemver(resolvedTarget, this.build.version) <= 0) {
      throw new Error(`当前已是 ${this.build.version}，无需升级到 ${resolvedTarget}`);
    }

    const snapshot = this.createDatabaseSnapshot(`pre-upgrade-${resolvedTarget}`);
    const record: OpsActionRecord = {
      id: `ops_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      action: 'upgrade',
      fromVersion: this.build.version,
      targetVersion: resolvedTarget,
      status: 'queued',
      message: `已创建数据库快照 ${snapshot.filename}，正在触发升级至 ${resolvedTarget}`,
      backupFile: snapshot.filename,
      restoreBackupFile: null,
      requestedAt: new Date().toISOString(),
      finishedAt: null
    };

    this.writeAtomicJson(join(this.opsDir, 'pending-action.json'), record);
    return record;
  }

  async queueRollback(params: {
    targetVersion: string;
    restoreBackupFile?: string;
  }): Promise<OpsActionRecord> {
    if (!this.opsDir || !this.isRemoteUpdaterEnabled()) {
      throw new Error('当前环境未启用宿主机自动更新器，请在服务器执行 brain-hub-ctl.sh rollback');
    }
    const existingPending = this.readJsonRecord(join(this.opsDir, 'pending-action.json'));
    if (existingPending && (existingPending.status === 'queued' || existingPending.status === 'running')) {
      throw new Error(`已有进行中的版本任务（${existingPending.targetVersion}），请稍候完成`);
    }

    const info = await this.getVersionInfo(true);
    const allowed = info.rollbackVersions.some(r => r.version === params.targetVersion);
    if (!allowed) {
      throw new Error(`版本 ${params.targetVersion} 不在允许的安全回退候选列表中`);
    }

    let safeRestoreFile: string | null = null;
    if (params.restoreBackupFile) {
      const cleanName = basename(params.restoreBackupFile);
      if (
        !SAFE_BACKUP_NAME_RE.test(cleanName) ||
        !this.backupsDir ||
        !existsSync(join(this.backupsDir, cleanName))
      ) {
        throw new Error(`指定的数据库快照不存在：${params.restoreBackupFile}`);
      }
      safeRestoreFile = cleanName;
    }

    const preRollbackBackup = this.createDatabaseSnapshot(`pre-rollback-${params.targetVersion}`);
    const record: OpsActionRecord = {
      id: `ops_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      action: 'rollback',
      fromVersion: this.build.version,
      targetVersion: params.targetVersion,
      status: 'queued',
      message: `已保存回退前快照 ${preRollbackBackup.filename}，正在安全回退至 ${params.targetVersion}`,
      backupFile: preRollbackBackup.filename,
      restoreBackupFile: safeRestoreFile,
      requestedAt: new Date().toISOString(),
      finishedAt: null
    };

    this.writeAtomicJson(join(this.opsDir, 'pending-action.json'), record);
    return record;
  }
}
