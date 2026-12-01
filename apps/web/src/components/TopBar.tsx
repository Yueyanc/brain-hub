import type {
  ConnectedNodeStatus,
  FeishuChannelStatus,
  FeishuSyncStatus
} from '@brain-hub/protocol';
import {
  BellRing,
  BookOpen,
  Bot,
  Cpu,
  LogOut,
  Plus,
  Search,
  Settings,
  Sparkles,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';

interface TopBarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  sseConnected: boolean;
  pendingConfirmCount: number;
  onlineNode: ConnectedNodeStatus | null;
  feishuStatus: FeishuChannelStatus | null;
  feishuSyncStatus: FeishuSyncStatus | null;
  hasUpdate: boolean;
  authRequired: boolean;
  onOpenNewTask: () => void;
  onOpenConfirmDrawer: () => void;
  onOpenKnowledgeDrawer: () => void;
  onOpenChatDrawer: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export function TopBar({
  searchQuery,
  onSearchChange,
  sseConnected,
  pendingConfirmCount,
  onlineNode,
  feishuStatus,
  feishuSyncStatus,
  hasUpdate,
  authRequired,
  onOpenNewTask,
  onOpenConfirmDrawer,
  onOpenKnowledgeDrawer,
  onOpenChatDrawer,
  onOpenSettings,
  onLogout
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/90 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)] sm:text-base">
                Brain Hub
              </h1>
              <span
                title={sseConnected ? '实时同步在线' : '实时同步重连中'}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
              >
                {sseConnected ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-500" />
                    <span className="hidden sm:inline">实时</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-amber-500" />
                    <span className="hidden sm:inline">重连中</span>
                  </>
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="relative hidden max-w-md flex-1 md:block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
            placeholder="搜索任务标题、说明、标签或飞书来源..."
            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] pl-9 pr-8 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              aria-label="清空搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSettings}
            title="节点与飞书连接状态"
            className="pressable hidden items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] lg:inline-flex"
          >
            <span className="inline-flex items-center gap-1">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  feishuStatus?.connected ? 'bg-emerald-500' : 'bg-zinc-400'
                }`}
              />
              飞书
            </span>
            <span className="text-[var(--border-strong)]">|</span>
            <span className="inline-flex items-center gap-1">
              <Cpu className="h-3 w-3" />
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  onlineNode ? 'bg-emerald-500' : 'bg-zinc-400'
                }`}
              />
              {onlineNode ? onlineNode.name : '本机节点离线'}
            </span>
          </button>

          {pendingConfirmCount > 0 ? (
            <button
              type="button"
              onClick={onOpenConfirmDrawer}
              className="pressable inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-medium text-amber-700 dark:text-amber-300"
            >
              <BellRing className="h-3.5 w-3.5" />
              <span>待确认</span>
              <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                {pendingConfirmCount}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={onOpenKnowledgeDrawer}
            title="飞书消息同步、云文档知识库与自动建卡"
            className="pressable relative inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
          >
            <BookOpen className="h-3.5 w-3.5 text-emerald-500" />
            <span className="hidden sm:inline">飞书同步</span>
            {feishuSyncStatus?.realtimeState === 'connected' ? (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            ) : null}
          </button>

          <button
            type="button"
            onClick={onOpenChatDrawer}
            className="pressable inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
          >
            <Bot className="h-3.5 w-3.5 text-indigo-500" />
            <span className="hidden sm:inline">大脑对话</span>
          </button>

          <button
            type="button"
            onClick={onOpenNewTask}
            className="pressable inline-flex h-9 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 text-xs font-medium text-white shadow-sm hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建任务</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="pressable relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            aria-label="设置与版本"
            title={hasUpdate ? '发现新版本可升级' : '设置与状态'}
          >
            <Settings className="h-4 w-4" />
            {hasUpdate ? (
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-indigo-500" />
            ) : null}
          </button>

          {authRequired ? (
            <button
              type="button"
              onClick={onLogout}
              className="pressable inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-rose-500"
              aria-label="退出登录"
            >
              <LogOut className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
