import type {
  AuthStatus,
  BrainTurn,
  ConfirmTriggerRunInput,
  ConnectedNodeStatus,
  CreateTaskInput,
  FeishuChannelStatus,
  FeishuDocRecord,
  FeishuMessageRecord,
  FeishuSyncStatus,
  RealtimeEvent,
  Task,
  TaskStatus,
  TriggerRun,
  UpdateTaskInput,
  VersionInfo
} from '@brain-hub/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { subscribeRealtimeEvents } from './api/event-stream';
import { ApiRequestError, brainApi } from './api/http-client';
import { ToastViewport, type ToastMessage } from './components/ToastViewport';
import { TopBar } from './components/TopBar';
import { LoginGate } from './features/auth/LoginGate';
import { KanbanBoard } from './features/board/KanbanBoard';
import { TaskEditorModal } from './features/board/TaskEditorModal';
import { BrainChatDrawer } from './features/chat/BrainChatDrawer';
import { KnowledgeDrawer } from './features/knowledge/KnowledgeDrawer';
import { SettingsModal } from './features/settings/SettingsModal';
import { TriggerConfirmDrawer } from './features/triggers/TriggerConfirmDrawer';

export function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [pendingRuns, setPendingRuns] = useState<TriggerRun[]>([]);
  const [feishuStatus, setFeishuStatus] = useState<FeishuChannelStatus | null>(null);
  const [feishuSyncStatus, setFeishuSyncStatus] = useState<FeishuSyncStatus | null>(null);
  const [nodes, setNodes] = useState<ConnectedNodeStatus[]>([]);
  const [cloudGeminiConfigured, setCloudGeminiConfigured] = useState(false);
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [confirmDrawerOpen, setConfirmDrawerOpen] = useState(false);
  const [knowledgeDrawerOpen, setKnowledgeDrawerOpen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [latestTurnEvent, setLatestTurnEvent] = useState<BrainTurn | null>(null);
  const [latestFeishuMessageEvent, setLatestFeishuMessageEvent] =
    useState<FeishuMessageRecord | null>(null);
  const [latestFeishuDocEvent, setLatestFeishuDocEvent] = useState<FeishuDocRecord | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, 'id'>) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts(prev => [...prev.slice(-3), { ...toast, id }]);
      setTimeout(() => {
        setToasts(prev => prev.filter(item => item.id !== id));
      }, 4500);
    },
    []
  );

  const loadWorkspaceData = useCallback(async (query = '') => {
    try {
      const [taskList, pendingList, feishu, feishuSync, nodeRes, versionRes] = await Promise.all([
        brainApi.listTasks(query),
        brainApi.listPendingRuns(),
        brainApi.getFeishuStatus(),
        brainApi.getFeishuSyncStatus().catch(() => null),
        brainApi.listNodes(),
        brainApi.getVersionInfo(false).catch(() => null)
      ]);
      setTasks(taskList);
      setPendingRuns(pendingList);
      setFeishuStatus(feishu);
      if (feishuSync) setFeishuSyncStatus(feishuSync);
      setNodes(nodeRes.nodes);
      setCloudGeminiConfigured(nodeRes.cloudGeminiConfigured);
      if (versionRes) setVersionInfo(versionRes);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        setAuthStatus({ authRequired: true, authenticated: false });
      }
    }
  }, []);

  useEffect(() => {
    brainApi
      .getAuthStatus()
      .then(status => setAuthStatus(status))
      .catch(() => setAuthStatus({ authRequired: false, authenticated: true }));
  }, []);

  const isAuthed = Boolean(authStatus && (!authStatus.authRequired || authStatus.authenticated));

  useEffect(() => {
    if (!isAuthed) return;
    const timer = setTimeout(() => {
      void loadWorkspaceData(searchQuery);
    }, searchQuery ? 180 : 0);
    return () => clearTimeout(timer);
  }, [isAuthed, searchQuery, loadWorkspaceData]);

  useEffect(() => {
    if (!isAuthed) return;

    const handleEvent = (event: RealtimeEvent) => {
      if (event.type === 'task.created') {
        let added = false;
        setTasks(prev => {
          if (prev.some(t => t.id === event.task.id)) return prev;
          added = true;
          return [event.task, ...prev];
        });
        if (added && event.task.source === 'feishu') {
          pushToast({
            tone: 'info',
            title: '飞书自动新建任务',
            description: event.task.sourceLabel
              ? `${event.task.title}（${event.task.sourceLabel}）`
              : event.task.title
          });
        }
        return;
      }

      if (event.type === 'task.updated') {
        setTasks(prev => prev.map(t => (t.id === event.task.id ? event.task : t)));
        return;
      }

      if (event.type === 'task.moved') {
        void brainApi.listTasks(searchQuery).then(setTasks).catch(() => {});
        if (event.triggeredRuns.some(r => r.status === 'pending_confirm')) {
          setPendingRuns(prev => {
            const incoming = event.triggeredRuns.filter(r => r.status === 'pending_confirm');
            const existingIds = new Set(prev.map(r => r.id));
            return [...incoming.filter(r => !existingIds.has(r.id)), ...prev];
          });
        }
        if (event.cancelledRunIds.length > 0) {
          const cancelled = new Set(event.cancelledRunIds);
          setPendingRuns(prev => prev.filter(r => !cancelled.has(r.id)));
        }
        return;
      }

      if (event.type === 'task.deleted') {
        setTasks(prev => prev.filter(t => t.id !== event.taskId));
        setPendingRuns(prev => prev.filter(r => r.taskId !== event.taskId));
        return;
      }

      if (event.type === 'trigger.run.updated') {
        const run = event.run;
        setPendingRuns(prev => {
          const without = prev.filter(r => r.id !== run.id);
          return run.status === 'pending_confirm' ? [run, ...without] : without;
        });

        if (run.status === 'succeeded') {
          pushToast({
            tone: 'success',
            title: '后续流程已执行',
            description: run.resultSummary ?? run.taskTitle
          });
        } else if (run.status === 'failed') {
          pushToast({
            tone: 'error',
            title: `触发执行失败：${run.taskTitle}`,
            description: run.errorMessage ?? '请检查配置后重试'
          });
        }
        return;
      }

      if (event.type === 'chat.turn.updated') {
        setLatestTurnEvent(event.turn);
        return;
      }

      if (event.type === 'node.status.changed') {
        setNodes(prev => {
          const exists = prev.some(n => n.nodeId === event.node.nodeId);
          return exists
            ? prev.map(n => (n.nodeId === event.node.nodeId ? event.node : n))
            : [event.node, ...prev];
        });
        return;
      }

      if (event.type === 'feishu.sync.updated') {
        setFeishuSyncStatus(event.status);
        return;
      }

      if (event.type === 'feishu.message.synced') {
        setLatestFeishuMessageEvent(event.message);
        return;
      }

      if (event.type === 'feishu.doc.synced') {
        setLatestFeishuDocEvent(event.doc);
      }
    };

    return subscribeRealtimeEvents(handleEvent, setSseConnected);
  }, [isAuthed, searchQuery, pushToast]);

  const onlineNode = useMemo(() => nodes.find(n => n.online) ?? null, [nodes]);

  async function handleQuickCreate(status: TaskStatus, title: string) {
    const created = await brainApi.createTask({
      title,
      description: '',
      status,
      priority: 'medium',
      tags: [],
      source: 'manual',
      triggers: []
    });
    setTasks(prev => (prev.some(t => t.id === created.id) ? prev : [created, ...prev]));
  }

  async function handleCreateTask(input: CreateTaskInput) {
    const created = await brainApi.createTask(input);
    setTasks(prev => (prev.some(t => t.id === created.id) ? prev : [created, ...prev]));
    pushToast({ tone: 'success', title: '已添加任务', description: created.title });
  }

  async function handleUpdateTask(taskId: string, patch: UpdateTaskInput) {
    const updated = await brainApi.updateTask(taskId, patch);
    setTasks(prev => prev.map(t => (t.id === updated.id ? updated : t)));
    pushToast({ tone: 'success', title: '任务已更新' });
  }

  async function handleDeleteTask(taskId: string) {
    await brainApi.deleteTask(taskId);
    setTasks(prev => prev.filter(t => t.id !== taskId));
    pushToast({ tone: 'info', title: '任务已删除' });
  }

  async function handleMoveTask(taskId: string, targetStatus: TaskStatus, targetIndex?: number) {
    // Optimistic update for snappy tactile drag feedback
    const snapshot = tasks;
    setTasks(prev =>
      prev.map(t =>
        t.id === taskId ? { ...t, status: targetStatus, position: targetIndex ?? 0 } : t
      )
    );

    try {
      const res = await brainApi.moveTask(taskId, { targetStatus, targetIndex });
      const refreshed = await brainApi.listTasks(searchQuery);
      setTasks(refreshed);

      const newPending = res.triggeredRuns.filter(r => r.status === 'pending_confirm');
      if (newPending.length > 0) {
        setPendingRuns(prev => {
          const ids = new Set(prev.map(r => r.id));
          return [...newPending.filter(r => !ids.has(r.id)), ...prev];
        });
        setConfirmDrawerOpen(true);
      } else if (res.triggeredRuns.length > 0) {
        pushToast({
          tone: 'info',
          title: `已自动触发 ${res.triggeredRuns.length} 项后续流程`,
          description: res.task.title
        });
      }
    } catch (err) {
      setTasks(snapshot);
      pushToast({
        tone: 'error',
        title: '状态更新失败',
        description: err instanceof Error ? err.message : '请稍后重试'
      });
    }
  }

  async function handleConfirmRun(runId: string, overrides: ConfirmTriggerRunInput) {
    try {
      await brainApi.confirmTriggerRun(runId, overrides);
      setPendingRuns(prev => prev.filter(r => r.id !== runId));
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '确认执行失败',
        description: err instanceof Error ? err.message : '未知错误'
      });
    }
  }

  async function handleCancelRun(runId: string) {
    await brainApi.cancelTriggerRun(runId);
    setPendingRuns(prev => prev.filter(r => r.id !== runId));
    pushToast({ tone: 'info', title: '已跳过该后续动作' });
  }

  async function handleRetryRun(runId: string) {
    try {
      await brainApi.retryTriggerRun(runId);
      pushToast({ tone: 'info', title: '正在重新执行后续动作...' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '重试失败',
        description: err instanceof Error ? err.message : '未知错误'
      });
    }
  }

  async function handleRerunTrigger(taskId: string, triggerId: string) {
    const run = await brainApi.rerunTaskTrigger(taskId, triggerId);
    setPendingRuns(prev => [run, ...prev.filter(r => r.id !== run.id)]);
    setConfirmDrawerOpen(true);
  }

  if (!authStatus) {
    return <div className="min-h-screen bg-[var(--surface-canvas)]" />;
  }

  if (authStatus.authRequired && !authStatus.authenticated) {
    return (
      <LoginGate
        onAuthenticated={() => {
          setAuthStatus({ authRequired: true, authenticated: true });
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--surface-canvas)]">
      <TopBar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        sseConnected={sseConnected}
        pendingConfirmCount={pendingRuns.length}
        onlineNode={onlineNode}
        feishuStatus={feishuStatus}
        feishuSyncStatus={feishuSyncStatus}
        hasUpdate={Boolean(versionInfo?.hasUpdate)}
        authRequired={authStatus.authRequired}
        onOpenNewTask={() => {
          setEditingTask(null);
          setEditorOpen(true);
        }}
        onOpenConfirmDrawer={() => setConfirmDrawerOpen(true)}
        onOpenKnowledgeDrawer={() => setKnowledgeDrawerOpen(true)}
        onOpenChatDrawer={() => setChatDrawerOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={() => {
          void brainApi.logout().then(() => {
            setAuthStatus({ authRequired: true, authenticated: false });
          });
        }}
      />

      <main>
        <KanbanBoard
          tasks={tasks}
          onQuickCreate={handleQuickCreate}
          onMoveTask={handleMoveTask}
          onEditTask={task => {
            setEditingTask(task);
            setEditorOpen(true);
          }}
          onOpenPendingRun={() => setConfirmDrawerOpen(true)}
          onRetryRun={runId => void handleRetryRun(runId)}
          onRerunTrigger={(taskId, triggerId) => void handleRerunTrigger(taskId, triggerId)}
        />
      </main>

      <TaskEditorModal
        open={editorOpen}
        editingTask={editingTask}
        onClose={() => setEditorOpen(false)}
        onCreate={handleCreateTask}
        onUpdate={handleUpdateTask}
        onDelete={handleDeleteTask}
      />

      <TriggerConfirmDrawer
        open={confirmDrawerOpen}
        runs={pendingRuns}
        onClose={() => setConfirmDrawerOpen(false)}
        onConfirm={handleConfirmRun}
        onCancel={handleCancelRun}
      />

      <KnowledgeDrawer
        open={knowledgeDrawerOpen}
        syncStatus={feishuSyncStatus}
        latestMessageEvent={latestFeishuMessageEvent}
        latestDocEvent={latestFeishuDocEvent}
        onSyncStatusChange={setFeishuSyncStatus}
        onTaskCreated={task => {
          setTasks(prev => (prev.some(t => t.id === task.id) ? prev : [task, ...prev]));
        }}
        onClose={() => setKnowledgeDrawerOpen(false)}
      />

      <BrainChatDrawer
        open={chatDrawerOpen}
        tasks={tasks}
        onlineNode={onlineNode}
        latestTurnEvent={latestTurnEvent}
        onClose={() => setChatDrawerOpen(false)}
      />

      <SettingsModal
        open={settingsOpen}
        feishuStatus={feishuStatus}
        nodes={nodes}
        cloudGeminiConfigured={cloudGeminiConfigured}
        versionInfo={versionInfo}
        onVersionInfoChange={setVersionInfo}
        onClose={() => setSettingsOpen(false)}
        onRefresh={() => loadWorkspaceData(searchQuery)}
      />

      <ToastViewport
        toasts={toasts}
        onDismiss={id => setToasts(prev => prev.filter(t => t.id !== id))}
      />
    </div>
  );
}
