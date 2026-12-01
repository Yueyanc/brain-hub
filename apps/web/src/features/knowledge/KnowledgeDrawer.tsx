import type {
  DiscoveredFeishuDoc,
  FeishuAutoExtractMode,
  FeishuDocRecord,
  FeishuMessageExtractionStatus,
  FeishuMessageRecord,
  FeishuRecipient,
  FeishuSyncStatus,
  FeishuWatchedChat,
  Task
} from '@brain-hub/protocol';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  Inbox,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { brainApi } from '../../api/http-client';

interface KnowledgeDrawerProps {
  open: boolean;
  syncStatus: FeishuSyncStatus | null;
  latestMessageEvent: FeishuMessageRecord | null;
  latestDocEvent: FeishuDocRecord | null;
  onSyncStatusChange: (status: FeishuSyncStatus) => void;
  onTaskCreated: (task: Task) => void;
  onClose: () => void;
}

type DrawerTab = 'messages' | 'docs' | 'settings';

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return iso;
  }
}

function realtimeStateBadge(state: FeishuSyncStatus['realtimeState'] | undefined) {
  switch (state) {
    case 'connected':
      return {
        label: '长连接在线',
        dot: 'bg-emerald-500',
        tone: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      };
    case 'connecting':
    case 'reconnecting':
      return {
        label: state === 'connecting' ? '连接中…' : '重连中…',
        dot: 'bg-amber-500',
        tone: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
      };
    case 'error':
      return {
        label: '连接异常',
        dot: 'bg-rose-500',
        tone: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
      };
    default:
      return {
        label: '未开启长连接',
        dot: 'bg-zinc-400',
        tone: 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-muted)]'
      };
  }
}

export function KnowledgeDrawer({
  open,
  syncStatus,
  latestMessageEvent,
  latestDocEvent,
  onSyncStatusChange,
  onTaskCreated,
  onClose
}: KnowledgeDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('messages');
  const [notice, setNotice] = useState('');

  // Messages tab state
  const [msgQuery, setMsgQuery] = useState('');
  const [msgFilter, setMsgFilter] = useState<'all' | FeishuMessageExtractionStatus>('all');
  const [messages, setMessages] = useState<FeishuMessageRecord[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [syncingMsgs, setSyncingMsgs] = useState(false);
  const [convertingMsgId, setConvertingMsgId] = useState<string | null>(null);

  // Docs tab state
  const [docQuery, setDocQuery] = useState('');
  const [docs, setDocs] = useState<FeishuDocRecord[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docImportRef, setDocImportRef] = useState('');
  const [importingDoc, setImportingDoc] = useState(false);
  const [syncingDocs, setSyncingDocs] = useState(false);
  const [discoverQuery, setDiscoverQuery] = useState('');
  const [discoveredDocs, setDiscoveredDocs] = useState<DiscoveredFeishuDoc[]>([]);
  const [discoveringDocs, setDiscoveringDocs] = useState(false);
  const [showDiscover, setShowDiscover] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<FeishuDocRecord | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Settings tab state
  const [recipients, setRecipients] = useState<FeishuRecipient[]>([]);
  const [recipientFilter, setRecipientFilter] = useState('');
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const loadMessages = useCallback(async () => {
    setLoadingMsgs(true);
    try {
      const list = await brainApi.listFeishuMessages({
        q: msgQuery,
        status: msgFilter === 'all' ? undefined : msgFilter,
        limit: 80
      });
      setMessages(list);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '加载消息失败');
    } finally {
      setLoadingMsgs(false);
    }
  }, [msgQuery, msgFilter]);

  const loadDocs = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const list = await brainApi.listFeishuDocs(docQuery);
      setDocs(list);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '加载文档失败');
    } finally {
      setLoadingDocs(false);
    }
  }, [docQuery]);

  const loadRecipients = useCallback(async (q = '') => {
    setLoadingRecipients(true);
    try {
      const list = await brainApi.searchFeishuRecipients(q);
      setRecipients(list);
    } catch {
      setRecipients([]);
    } finally {
      setLoadingRecipients(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void brainApi.getFeishuSyncStatus().then(onSyncStatusChange).catch(() => {});
  }, [open, onSyncStatusChange]);

  useEffect(() => {
    if (!open || tab !== 'messages') return;
    const timer = setTimeout(() => void loadMessages(), msgQuery ? 180 : 0);
    return () => clearTimeout(timer);
  }, [open, tab, msgQuery, msgFilter, loadMessages]);

  useEffect(() => {
    if (!open || tab !== 'docs') return;
    const timer = setTimeout(() => void loadDocs(), docQuery ? 180 : 0);
    return () => clearTimeout(timer);
  }, [open, tab, docQuery, loadDocs]);

  useEffect(() => {
    if (!open || tab !== 'settings') return;
    const timer = setTimeout(() => void loadRecipients(recipientFilter), recipientFilter ? 200 : 0);
    return () => clearTimeout(timer);
  }, [open, tab, recipientFilter, loadRecipients]);

  // Live SSE updates into drawer lists
  useEffect(() => {
    if (!open || !latestMessageEvent) return;
    setMessages(prev => {
      const exists = prev.some(m => m.id === latestMessageEvent.id);
      if (exists) {
        return prev.map(m => (m.id === latestMessageEvent.id ? latestMessageEvent : m));
      }
      return [latestMessageEvent, ...prev];
    });
  }, [open, latestMessageEvent]);

  useEffect(() => {
    if (!open || !latestDocEvent) return;
    setDocs(prev => {
      const exists = prev.some(d => d.docToken === latestDocEvent.docToken);
      if (exists) {
        return prev.map(d => (d.docToken === latestDocEvent.docToken ? latestDocEvent : d));
      }
      return [latestDocEvent, ...prev];
    });
  }, [open, latestDocEvent]);

  if (!open) return null;

  const cfg = syncStatus?.config;
  const rtBadge = realtimeStateBadge(syncStatus?.realtimeState);

  async function patchConfig(patch: Parameters<typeof brainApi.updateFeishuSyncConfig>[0]) {
    setSavingConfig(true);
    setNotice('');
    try {
      const updated = await brainApi.updateFeishuSyncConfig(patch);
      onSyncStatusChange(updated);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '保存同步配置失败');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleSyncMessagesNow() {
    setSyncingMsgs(true);
    setNotice('');
    try {
      const { result, status } = await brainApi.syncFeishuMessagesNow();
      onSyncStatusChange(status);
      await loadMessages();
      if (result.errors.length > 0) {
        setNotice(result.errors[0]!);
      } else {
        setNotice(
          `同步完成：拉取 ${result.syncedCount} 条（新增 ${result.newCount} 条，自动新建任务 ${result.createdTaskCount} 项）`
        );
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '同步飞书消息失败');
    } finally {
      setSyncingMsgs(false);
    }
  }

  async function handleConvertToTask(messageId: string) {
    setConvertingMsgId(messageId);
    setNotice('');
    try {
      const { task, message } = await brainApi.createTaskFromFeishuMessage(messageId);
      setMessages(prev => prev.map(m => (m.id === message.id ? message : m)));
      onTaskCreated(task);
      setNotice(`已转为看板任务「${task.title}」，并预绑完成后回复飞书触发器`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '转换任务失败');
    } finally {
      setConvertingMsgId(null);
    }
  }

  async function handleImportDoc(docRef: string) {
    const trimmed = docRef.trim();
    if (!trimmed) return;
    setImportingDoc(true);
    setNotice('');
    try {
      const { doc, status } = await brainApi.importFeishuDoc(trimmed, true);
      onSyncStatusChange(status);
      setDocImportRef('');
      await loadDocs();
      setNotice(`已导入文档「${doc.title}」（切分为 ${doc.chunkCount} 个检索片段，已加入监控列表）`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '导入文档失败');
    } finally {
      setImportingDoc(false);
    }
  }

  async function handleSyncDocsNow() {
    setSyncingDocs(true);
    setNotice('');
    try {
      const { result, status } = await brainApi.syncFeishuDocsNow();
      onSyncStatusChange(status);
      await loadDocs();
      if (result.errors.length > 0) {
        setNotice(result.errors[0]!);
      } else {
        setNotice(`文档同步完成：检查 ${result.syncedCount} 篇，更新 ${result.updatedCount} 篇`);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '同步云文档失败');
    } finally {
      setSyncingDocs(false);
    }
  }

  async function handleDiscoverDocs() {
    setDiscoveringDocs(true);
    setNotice('');
    try {
      const list = await brainApi.discoverFeishuDocs(discoverQuery);
      setDiscoveredDocs(list);
      setShowDiscover(true);
      if (list.length === 0) {
        setNotice('未搜到可访问的飞书文档（你也可以直接粘贴飞书文档/知识库链接导入）');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '搜索飞书云文档失败');
    } finally {
      setDiscoveringDocs(false);
    }
  }

  async function handleOpenDocPreview(docToken: string) {
    if (previewDoc?.docToken === docToken) {
      setPreviewDoc(null);
      return;
    }
    setLoadingPreview(true);
    try {
      const full = await brainApi.getFeishuDoc(docToken);
      setPreviewDoc(full);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '读取文档正文失败');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleDeleteDoc(docToken: string) {
    try {
      const { status } = await brainApi.deleteFeishuDoc(docToken);
      onSyncStatusChange(status);
      setDocs(prev => prev.filter(d => d.docToken !== docToken));
      if (previewDoc?.docToken === docToken) setPreviewDoc(null);
      setNotice('已从本地知识库移除该文档');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '移除文档失败');
    }
  }

  function toggleWatchedChat(recipient: FeishuRecipient) {
    if (!cfg) return;
    const chatId = recipient.chatId || recipient.recipientId;
    const exists = cfg.watchedChats.some(c => c.chatId === chatId);
    const next: FeishuWatchedChat[] = exists
      ? cfg.watchedChats.filter(c => c.chatId !== chatId)
      : [
          ...cfg.watchedChats,
          {
            chatId,
            name: recipient.name,
            chatType: recipient.chatType === 'p2p' ? 'p2p' : 'group',
            recipientType: recipient.recipientType,
            recipientId: recipient.recipientId,
            autoExtractTasks: true
          }
        ];
    void patchConfig({ watchedChats: next });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="drawer-panel flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-strong)] bg-[var(--surface-card)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600/15 text-emerald-600 dark:text-emerald-400">
              <BookOpen className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  飞书消息与云文档知识库
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${rtBadge.tone}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${rtBadge.dot}`} />
                  {rtBadge.label}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                已存 {syncStatus?.stats.totalMessages ?? 0} 条消息 ·{' '}
                {syncStatus?.stats.totalDocs ?? 0} 篇文档 · 自动建卡{' '}
                {syncStatus?.stats.totalAutoTasks ?? 0} 项（本地 SQLite 持久检索）
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="pressable rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-5 py-2">
          <button
            type="button"
            onClick={() => setTab('messages')}
            className={`pressable inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'messages'
                ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            消息动态
          </button>
          <button
            type="button"
            onClick={() => setTab('docs')}
            className={`pressable inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'docs'
                ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            云文档库
          </button>
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`pressable inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'settings'
                ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            同步与自动建卡
          </button>
        </div>

        {/* Status / error banner */}
        {(notice || syncStatus?.realtimeError) ? (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-indigo-500/[0.06] px-5 py-2 text-xs text-[var(--text-secondary)]">
            <span className="truncate">{notice || syncStatus?.realtimeError}</span>
            {notice ? (
              <button
                type="button"
                onClick={() => setNotice('')}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* TAB 1: MESSAGES */}
          {tab === 'messages' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={msgQuery}
                    onChange={e => setMsgQuery(e.target.value)}
                    placeholder="全文搜索已同步的飞书消息、发送人或群名..."
                    className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <select
                  value={msgFilter}
                  onChange={e => setMsgFilter(e.target.value as 'all' | FeishuMessageExtractionStatus)}
                  className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-indigo-500 focus:outline-none"
                >
                  <option value="all">全部消息</option>
                  <option value="extracted">已转任务</option>
                  <option value="skipped">未转任务</option>
                </select>

                <button
                  type="button"
                  disabled={syncingMsgs}
                  onClick={() => void handleSyncMessagesNow()}
                  className="pressable inline-flex h-9 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingMsgs ? 'animate-spin' : ''}`} />
                  <span>立即同步</span>
                </button>
              </div>

              {loadingMsgs ? (
                <div className="flex items-center justify-center py-12 text-xs text-[var(--text-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  正在加载飞书消息…
                </div>
              ) : messages.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] p-8 text-center space-y-2">
                  <Inbox className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
                  <p className="text-xs font-medium text-[var(--text-primary)]">
                    还没有同步到本地的飞书消息
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    前往「同步与自动建卡」勾选监控群聊/私聊或开启实时长连接，消息会自动落盘并在检测到派活时自动生成看板任务。
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab('settings')}
                    className="pressable mt-1 inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    去配置飞书同步
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {messages.map(msg => (
                    <article
                      key={msg.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {msg.senderName || msg.senderId || '飞书用户'}
                          </span>
                          <span className="rounded-md bg-[var(--surface-card)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            {msg.chatType === 'p2p' ? '私聊' : msg.chatName || msg.chatId}
                          </span>
                          {msg.mentionedOwner ? (
                            <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              @了我
                            </span>
                          ) : null}
                          <span className="text-[var(--text-muted)] tabular-nums">
                            {formatShortTime(msg.sentAt)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {msg.appLink ? (
                            <a
                              href={msg.appLink}
                              target="_blank"
                              rel="noreferrer"
                              title="在飞书中打开"
                              className="rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : null}

                          {msg.extractedTaskId ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              已建任务
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={convertingMsgId === msg.id}
                              onClick={() => void handleConvertToTask(msg.id)}
                              className="pressable inline-flex items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300 disabled:opacity-50"
                            >
                              {convertingMsgId === msg.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Sparkles className="h-3 w-3" />
                              )}
                              转为任务
                            </button>
                          )}
                        </div>
                      </div>

                      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--text-primary)]">
                        {msg.content}
                      </p>
                    </article>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {/* TAB 2: DOCS */}
          {tab === 'docs' ? (
            <div className="space-y-4">
              {/* Paste URL to import */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5 space-y-2.5">
                <div className="text-xs font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                  <Link2 className="h-3.5 w-3.5 text-indigo-500" />
                  粘贴飞书文档 / 知识库链接一键抓取入库
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={docImportRef}
                    onChange={e => setDocImportRef(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') void handleImportDoc(docImportRef);
                    }}
                    placeholder="https://xxx.feishu.cn/docx/... 或 /wiki/... 或文档 Token"
                    className="h-9 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={importingDoc || !docImportRef.trim()}
                    onClick={() => void handleImportDoc(docImportRef)}
                    className="pressable inline-flex h-9 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {importingDoc ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    抓取并监控
                  </button>
                </div>

                {/* Discover docs from Feishu */}
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={discoverQuery}
                    onChange={e => setDiscoverQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') void handleDiscoverDocs();
                    }}
                    placeholder="或输入关键词直接从飞书云盘发现文档..."
                    className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={discoveringDocs}
                    onClick={() => void handleDiscoverDocs()}
                    className="pressable inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-[11px] font-medium text-[var(--text-primary)]"
                  >
                    {discoveringDocs ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Search className="h-3 w-3" />
                    )}
                    发现云文档
                  </button>
                </div>

                {showDiscover && discoveredDocs.length > 0 ? (
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)]">
                    {discoveredDocs.map(item => (
                      <div
                        key={item.docToken}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text-primary)]">
                            {item.title}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {item.docType} · {item.docToken}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={importingDoc}
                          onClick={() => void handleImportDoc(item.url || item.docToken)}
                          className="pressable shrink-0 rounded-md bg-indigo-600/10 px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-600/20 dark:text-indigo-300"
                        >
                          导入
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Search & Refresh synced docs */}
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={docQuery}
                    onChange={e => setDocQuery(e.target.value)}
                    placeholder="全文搜索已同步的云文档标题与正文..."
                    className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={syncingDocs}
                  onClick={() => void handleSyncDocsNow()}
                  className="pressable inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingDocs ? 'animate-spin' : ''}`} />
                  增量刷新
                </button>
              </div>

              {loadingDocs ? (
                <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  正在加载云文档…
                </div>
              ) : docs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] p-8 text-center space-y-1.5">
                  <FileText className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
                  <p className="text-xs font-medium text-[var(--text-primary)]">
                    本地文档库为空
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    在上方粘贴任意飞书云文档或知识库链接即可抓取切片入库；大脑对话会自动检索这些文档回答你的问题。
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {docs.map(doc => {
                    const isOpen = previewDoc?.docToken === doc.docToken;
                    return (
                      <div
                        key={doc.docToken}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => void handleOpenDocPreview(doc.docToken)}
                            className="text-left min-w-0 flex-1"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                {doc.title}
                              </span>
                              <span className="rounded bg-[var(--surface-card)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] uppercase text-[var(--text-muted)]">
                                {doc.docType}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                              {doc.chunkCount} 个切片 · 同步于 {formatShortTime(doc.syncedAt)}
                            </div>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            {doc.url ? (
                              <a
                                href={doc.url}
                                target="_blank"
                                rel="noreferrer"
                                title="在飞书中打开原文档"
                                className="rounded-md p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void handleDeleteDoc(doc.docToken)}
                              title="从本地知识库删除"
                              className="rounded-md p-1.5 text-[var(--text-muted)] hover:text-rose-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {doc.summary && !isOpen ? (
                          <p className="line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                            {doc.summary}
                          </p>
                        ) : null}

                        {isOpen ? (
                          <div className="mt-2 max-h-72 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3">
                            {loadingPreview ? (
                              <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                加载正文…
                              </div>
                            ) : (
                              <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[var(--text-primary)]">
                                {previewDoc?.contentMarkdown || '（空文档）'}
                              </pre>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* TAB 3: SYNC & AUTO-EXTRACT SETTINGS */}
          {tab === 'settings' && cfg ? (
            <div className="space-y-4">
              {/* Real-time event listener & Auto-task switches */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Radio className="h-4 w-4 text-emerald-500" />
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    实时监听与自动识别派活
                  </h3>
                  {savingConfig ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />
                  ) : null}
                </div>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      开启飞书实时事件长连接（im.message.receive_v1）
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      无需公网 Webhook，新消息秒级同步到 SQLite 并在看板实时生效
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={cfg.realtimeEnabled}
                    onChange={e => void patchConfig({ realtimeEnabled: e.target.checked })}
                    className="mt-1 h-4 w-4 accent-indigo-600"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      实时接收所有私聊消息
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      白名单外的群聊仅在 @你 或发送 /task 指令时入库，防止水群刷屏
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={cfg.watchAllRealtimeP2p}
                    onChange={e => void patchConfig({ watchAllRealtimeP2p: e.target.checked })}
                    className="mt-1 h-4 w-4 accent-indigo-600"
                  />
                </label>

                <hr className="border-[var(--border-subtle)]" />

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      自动从飞书消息识别待办并创建看板卡片
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      过滤“收到/好的”等寒暄，仅当别人派活、@你或发 /task 时自动推入「计划」栏
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={cfg.autoExtractTasks}
                    onChange={e => void patchConfig({ autoExtractTasks: e.target.checked })}
                    className="mt-1 h-4 w-4 accent-indigo-600"
                  />
                </label>

                {cfg.autoExtractTasks ? (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 pt-1">
                    <div>
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        识别引擎策略
                      </label>
                      <select
                        value={cfg.autoExtractMode}
                        onChange={e =>
                          void patchConfig({
                            autoExtractMode: e.target.value as FeishuAutoExtractMode
                          })
                        }
                        className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
                      >
                        <option value="heuristic_and_ai">AI 优先 + 离线规则兜底（推荐）</option>
                        <option value="ai_only">仅使用 AI 判别（需本机节点或 Gemini）</option>
                        <option value="heuristic_only">仅使用本地高置信规则（零 Token）</option>
                      </select>
                    </div>

                    <label className="flex items-center gap-2 self-end pb-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cfg.autoBindReplyTrigger}
                        onChange={e =>
                          void patchConfig({ autoBindReplyTrigger: e.target.checked })
                        }
                        className="h-4 w-4 accent-indigo-600"
                      />
                      自动预绑「完成后回复飞书」确认触发器
                    </label>
                  </div>
                ) : null}
              </section>

              {/* Scheduled incremental polling */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 space-y-3">
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  定时增量同步节奏（游标断点续传）
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 space-y-2">
                    <label className="flex items-center justify-between text-xs font-medium text-[var(--text-primary)] cursor-pointer">
                      <span>定时增量拉取消息</span>
                      <input
                        type="checkbox"
                        checked={cfg.messagePollingEnabled}
                        onChange={e =>
                          void patchConfig({ messagePollingEnabled: e.target.checked })
                        }
                        className="h-4 w-4 accent-indigo-600"
                      />
                    </label>
                    <div className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                      <span>每</span>
                      <input
                        type="number"
                        min={1}
                        max={120}
                        value={cfg.messagePollIntervalMinutes}
                        onChange={e => {
                          const v = Math.min(120, Math.max(1, Number(e.target.value) || 5));
                          void patchConfig({ messagePollIntervalMinutes: v });
                        }}
                        className="h-7 w-16 rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-center text-xs text-[var(--text-primary)] tabular-nums"
                      />
                      <span>分钟增量同步已勾选会话</span>
                    </div>
                  </div>

                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 space-y-2">
                    <label className="flex items-center justify-between text-xs font-medium text-[var(--text-primary)] cursor-pointer">
                      <span>定时增量刷新云文档</span>
                      <input
                        type="checkbox"
                        checked={cfg.docPollingEnabled}
                        onChange={e => void patchConfig({ docPollingEnabled: e.target.checked })}
                        className="h-4 w-4 accent-indigo-600"
                      />
                    </label>
                    <div className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                      <span>每</span>
                      <input
                        type="number"
                        min={5}
                        max={720}
                        value={cfg.docPollIntervalMinutes}
                        onChange={e => {
                          const v = Math.min(720, Math.max(5, Number(e.target.value) || 30));
                          void patchConfig({ docPollIntervalMinutes: v });
                        }}
                        className="h-7 w-16 rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-center text-xs text-[var(--text-primary)] tabular-nums"
                      />
                      <span>分钟检查监控文档更新</span>
                    </div>
                  </div>
                </div>
              </section>

              {/* Watched chats whitelist picker */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                      监控会话白名单（已选 {cfg.watchedChats.length} 个）
                    </h3>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      只同步你勾选的重点群聊或私聊联系人，不乱扫无关群聊
                    </p>
                  </div>
                </div>

                {cfg.watchedChats.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {cfg.watchedChats.map(chat => (
                      <span
                        key={chat.chatId}
                        className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] text-indigo-700 dark:text-indigo-300"
                      >
                        {chat.name}
                        <button
                          type="button"
                          onClick={() =>
                            void patchConfig({
                              watchedChats: cfg.watchedChats.filter(c => c.chatId !== chat.chatId)
                            })
                          }
                          className="hover:text-rose-500"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={recipientFilter}
                    onChange={e => setRecipientFilter(e.target.value)}
                    placeholder="搜索飞书群聊或联系人添加到白名单..."
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                {loadingRecipients ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    正在读取飞书群聊与联系人…
                  </div>
                ) : recipients.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    暂无可选飞书会话（请先在设置中确认飞书连接状态）
                  </div>
                ) : (
                  <div className="max-h-52 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)]">
                    {recipients.map(r => {
                      const key = r.chatId || r.recipientId;
                      const selected = cfg.watchedChats.some(c => c.chatId === key);
                      return (
                        <button
                          key={`${r.recipientType}:${r.recipientId}`}
                          type="button"
                          onClick={() => toggleWatchedChat(r)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--surface-canvas)]"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                              {r.name}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {r.subtitle || (r.chatType === 'p2p' ? '私聊' : '群聊')}
                            </div>
                          </div>
                          <span
                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                              selected
                                ? 'border-indigo-600 bg-indigo-600 text-white'
                                : 'border-[var(--border-strong)] bg-[var(--surface-canvas)]'
                            }`}
                          >
                            {selected ? <Check className="h-3 w-3" /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
