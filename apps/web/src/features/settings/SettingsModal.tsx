import type { ConnectedNodeStatus, FeishuChannelStatus, VersionInfo } from '@brain-hub/protocol';
import {
  ArrowUpCircle,
  CheckCircle2,
  Cpu,
  DatabaseBackup,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Terminal,
  Wifi,
  X
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { brainApi } from '../../api/http-client';

interface SettingsModalProps {
  open: boolean;
  feishuStatus: FeishuChannelStatus | null;
  nodes: ConnectedNodeStatus[];
  cloudGeminiConfigured: boolean;
  versionInfo: VersionInfo | null;
  onVersionInfoChange: (info: VersionInfo) => void;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

export function SettingsModal({
  open,
  feishuStatus,
  nodes,
  cloudGeminiConfigured,
  versionInfo,
  onVersionInfoChange,
  onClose,
  onRefresh
}: SettingsModalProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [opsBusy, setOpsBusy] = useState(false);
  const [opsNotice, setOpsNotice] = useState('');
  const [selectedBackup, setSelectedBackup] = useState('');
  const [reloadingAfterUpdate, setReloadingAfterUpdate] = useState(false);

  useEffect(() => {
    if (!open || !reloadingAfterUpdate) return;
    const prevVersion = versionInfo?.currentVersion;
    const timer = setInterval(async () => {
      try {
        const info = await brainApi.getVersionInfo(false);
        onVersionInfoChange(info);
        if (
          (prevVersion && info.currentVersion !== prevVersion) ||
          (info.lastActionResult &&
            !info.pendingAction &&
            ['succeeded', 'rolled_back', 'failed'].includes(info.lastActionResult.status))
        ) {
          setReloadingAfterUpdate(false);
          if (prevVersion && info.currentVersion !== prevVersion) {
            window.location.reload();
          }
        }
      } catch {
        // Container is restarting — keep polling cleanly
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [open, reloadingAfterUpdate, versionInfo?.currentVersion, onVersionInfoChange]);

  if (!open) return null;

  async function handleStartOAuth() {
    try {
      const { url } = await brainApi.getFeishuOAuthUrl();
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      // Handled via status message
    }
  }

  async function handleCheckUpdate() {
    setCheckingUpdate(true);
    setOpsNotice('');
    try {
      const info = await brainApi.getVersionInfo(true);
      onVersionInfoChange(info);
    } catch (err) {
      setOpsNotice(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleManualBackup() {
    setOpsBusy(true);
    setOpsNotice('');
    try {
      const snap = await brainApi.createBackup();
      setOpsNotice(`已创建数据库快照：${snap.filename}`);
      const info = await brainApi.getVersionInfo(false);
      onVersionInfoChange(info);
    } catch (err) {
      setOpsNotice(err instanceof Error ? err.message : '创建快照失败');
    } finally {
      setOpsBusy(false);
    }
  }

  async function handleUpgrade(targetVersion?: string) {
    setOpsBusy(true);
    setOpsNotice('');
    try {
      const action = await brainApi.triggerUpgrade(targetVersion);
      setOpsNotice(action.message);
      setReloadingAfterUpdate(true);
      const info = await brainApi.getVersionInfo(false);
      onVersionInfoChange(info);
    } catch (err) {
      setOpsNotice(err instanceof Error ? err.message : '触发升级失败');
    } finally {
      setOpsBusy(false);
    }
  }

  async function handleRollback(targetVersion: string) {
    setOpsBusy(true);
    setOpsNotice('');
    try {
      const action = await brainApi.triggerRollback({
        targetVersion,
        restoreBackupFile: selectedBackup || undefined
      });
      setOpsNotice(action.message);
      setReloadingAfterUpdate(true);
      const info = await brainApi.getVersionInfo(false);
      onVersionInfoChange(info);
    } catch (err) {
      setOpsNotice(err instanceof Error ? err.message : '触发回退失败');
    } finally {
      setOpsBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="modal-panel flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            系统设置、版本升级与节点状态
          </h2>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={async () => {
                setRefreshing(true);
                try {
                  await onRefresh();
                } finally {
                  setRefreshing(false);
                }
              }}
              className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-xs text-[var(--text-secondary)]"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={onClose}
              className="pressable rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Version, remote upgrade & safe rollback (Sub2API style) */}
          <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowUpCircle className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  版本管理与安全回退
                </h3>
                <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
                  {versionInfo?.currentVersion ?? 'v0.1.0'}
                </span>
                {versionInfo?.commitSha ? (
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    @{versionInfo.commitSha.slice(0, 7)}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={opsBusy}
                  onClick={() => void handleManualBackup()}
                  className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <DatabaseBackup className="h-3 w-3" />
                  立即快照
                </button>
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void handleCheckUpdate()}
                  className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
                  检查更新
                </button>
              </div>
            </div>

            {versionInfo?.hasUpdate && versionInfo.latestRelease ? (
              <div className="rounded-lg border border-indigo-500/35 bg-indigo-500/[0.07] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-300">
                      发现新版本 {versionInfo.latestRelease.version}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      升级前自动创建 SQLite 快照，新容器健康检查失败时自动安全回退
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={opsBusy || !versionInfo.remoteUpdaterEnabled}
                    onClick={() => void handleUpgrade(versionInfo.latestRelease!.version)}
                    className="pressable inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {opsBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ArrowUpCircle className="h-3.5 w-3.5" />
                    )}
                    <span>一键升级到 {versionInfo.latestRelease.version}</span>
                  </button>
                </div>
                {versionInfo.latestRelease.body ? (
                  <p className="line-clamp-3 whitespace-pre-wrap text-[11px] text-[var(--text-secondary)]">
                    {versionInfo.latestRelease.body}
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  {versionInfo?.warning
                    ? `检查提示：${versionInfo.warning}`
                    : `已是最新版本（${versionInfo?.latestVersion ?? '—'}）`}
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  远程更新器：{versionInfo?.remoteUpdaterEnabled ? '✓ 已就绪' : '未启用（本地模式）'}
                </span>
              </div>
            )}

            {reloadingAfterUpdate || versionInfo?.pendingAction ? (
              <div className="flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>
                  {versionInfo?.pendingAction?.message ?? '正在拉取镜像并执行健康检查，完成后页面自动刷新...'}
                </span>
              </div>
            ) : null}

            {opsNotice ? (
              <p className="text-xs text-indigo-600 dark:text-indigo-300">{opsNotice}</p>
            ) : null}

            {versionInfo?.lastActionResult ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                最近操作：<strong>{versionInfo.lastActionResult.action === 'upgrade' ? '升级' : '回退'}</strong>{' '}
                {versionInfo.lastActionResult.fromVersion} → {versionInfo.lastActionResult.targetVersion}（
                <span
                  className={
                    versionInfo.lastActionResult.status === 'succeeded'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : versionInfo.lastActionResult.status === 'rolled_back'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-rose-500'
                  }
                >
                  {versionInfo.lastActionResult.status}
                </span>
                ）— {versionInfo.lastActionResult.message}
              </div>
            ) : null}

            {/* Rollback candidates */}
            {versionInfo && versionInfo.rollbackVersions.length > 0 ? (
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                    <History className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    可安全回退的历史版本
                  </span>
                  {versionInfo.backups.length > 0 ? (
                    <select
                      value={selectedBackup}
                      onChange={e => setSelectedBackup(e.target.value)}
                      className="max-w-[260px] rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                    >
                      <option value="">回退时保留当前数据库（推荐）</option>
                      {versionInfo.backups.map(b => (
                        <option key={b.filename} value={b.filename}>
                          同时恢复快照：{b.filename}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>

                <div className="flex flex-wrap gap-2">
                  {versionInfo.rollbackVersions.map(rel => (
                    <button
                      key={rel.version}
                      type="button"
                      disabled={opsBusy || !versionInfo.remoteUpdaterEnabled}
                      onClick={() => void handleRollback(rel.version)}
                      className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-amber-500 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3 text-amber-500" />
                      <span>回退至 {rel.version}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </section>

          {/* Feishu status */}
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wifi
                  className={`h-4 w-4 ${
                    feishuStatus?.connected ? 'text-emerald-500' : 'text-zinc-400'
                  }`}
                />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">飞书通知通道</h3>
              </div>
              <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                驱动：{feishuStatus?.driver ?? '检测中'}
              </span>
            </div>

            {feishuStatus ? (
              <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text-secondary)]">
                <div>App ID：{feishuStatus.appId || '—'}</div>
                <div>当前账号：{feishuStatus.ownerName || '—'}</div>
                <div>本人身份：{feishuStatus.userReady ? '✓ 已就绪' : '未授权'}</div>
                <div>机器人身份：{feishuStatus.botReady ? '✓ 已就绪' : '未就绪'}</div>
              </div>
            ) : null}

            {feishuStatus?.error ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">{feishuStatus.error}</p>
            ) : null}

            {feishuStatus?.oauthConfigured ? (
              <button
                type="button"
                onClick={() => void handleStartOAuth()}
                className="pressable inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                飞书网页扫码授权 / 续期
              </button>
            ) : null}
          </section>

          {/* Local Antigravity nodes */}
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  本机 Antigravity 节点
                </h3>
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                云端 Gemini 兜底：{cloudGeminiConfigured ? '已配置' : '未配置'}
              </span>
            </div>

            {nodes.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-strong)] p-3 text-xs text-[var(--text-secondary)] space-y-1.5">
                <p>暂无已连接的本机节点。在你电脑的 brain-hub 目录运行以下命令即可主动加密连上：</p>
                <pre className="overflow-x-auto rounded bg-[var(--surface-card)] p-2 font-mono text-[11px] text-[var(--text-primary)]">
                  pnpm dev:node
                </pre>
              </div>
            ) : (
              <div className="space-y-2">
                {nodes.map(node => (
                  <div
                    key={node.nodeId}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-[var(--text-primary)]">{node.name}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {node.nodeId} · 模型 {node.defaultModel} · 代际 #{node.generation}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        node.online
                          ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                          : 'bg-zinc-500/12 text-zinc-500'
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {node.online ? '在线' : '离线'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Realtime task push API */}
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 space-y-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-emerald-500" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                外部实时推送任务接口
              </h3>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-[var(--surface-card)] p-2.5 font-mono text-[11px] text-[var(--text-primary)]">
{`curl -X POST ${window.location.origin}/api/ingest/tasks \\
  -H "Authorization: Bearer <BRAIN_HUB_NODE_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"跟进客户需求","priority":"high","sourceLabel":"飞书群聊"}'`}
            </pre>
          </section>
        </div>
      </div>
    </div>
  );
}
