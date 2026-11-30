import type { BrainSession, BrainTurn, ConnectedNodeStatus, Task } from '@brain-hub/protocol';
import { Bot, Loader2, Plus, Send, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { brainApi } from '../../api/http-client';

interface BrainChatDrawerProps {
  open: boolean;
  tasks: Task[];
  onlineNode: ConnectedNodeStatus | null;
  latestTurnEvent: BrainTurn | null;
  onClose: () => void;
}

export function BrainChatDrawer({
  open,
  tasks,
  onlineNode,
  latestTurnEvent,
  onClose
}: BrainChatDrawerProps) {
  const [session, setSession] = useState<BrainSession | null>(null);
  const [input, setInput] = useState('');
  const [citedTaskIds, setCitedTaskIds] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    brainApi
      .listChatSessions()
      .then(sessions => {
        const first = sessions[0];
        if (!first) return null;
        return brainApi.getChatSession(first.id);
      })
      .then(full => {
        if (active && full) setSession(full);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!latestTurnEvent) return;
    setSession(prev => {
      if (!prev || prev.id !== latestTurnEvent.sessionId) return prev;
      const existingTurns = prev.turns ?? [];
      const exists = existingTurns.some(t => t.id === latestTurnEvent.id);
      const nextTurns = exists
        ? existingTurns.map(t => (t.id === latestTurnEvent.id ? latestTurnEvent : t))
        : [...existingTurns, latestTurnEvent];
      return { ...prev, turns: nextTurns };
    });
  }, [latestTurnEvent]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.turns?.length]);

  if (!open) return null;

  function toggleCite(taskId: string) {
    setCitedTaskIds(prev =>
      prev.includes(taskId) ? prev.filter(id => id !== taskId) : [...prev, taskId]
    );
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!session || !input.trim() || sending) return;
    const text = input.trim();
    setSending(true);
    setInput('');
    try {
      await brainApi.sendChatTurn(session.id, {
        content: text,
        citedTaskIds
      });
      setCitedTaskIds([]);
    } finally {
      setSending(false);
    }
  }

  async function handleNewSession() {
    const created = await brainApi.createChatSession('大脑指挥台');
    setSession(created);
  }

  const turns = session?.turns ?? [];
  const activeBoardTasks = tasks.filter(t => t.status !== 'done').slice(0, 8);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        className="drawer-panel flex h-full w-full max-w-lg flex-col border-l border-[var(--border-strong)] bg-[var(--surface-card)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-indigo-500" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">大脑对话指挥台</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                {onlineNode
                  ? `已连本机节点：${onlineNode.name}`
                  : '本机节点离线（仍可用 /task 标题 快速实时加卡）'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleNewSession()}
              className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3 w-3" />
              新会话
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

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {turns.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-4 text-xs leading-relaxed text-[var(--text-secondary)] space-y-2">
              <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                试试这样对大脑说话：
              </div>
              <ul className="list-disc pl-4 space-y-1 text-[var(--text-muted)]">
                <li>
                  直接发 <code className="rounded bg-[var(--surface-column)] px-1">/task 发版前回归测试 #后端 !high</code> 秒级加到看板
                </li>
                <li>让本机 Antigravity 整理飞书群聊里的待办并自动推送成看板卡片</li>
                <li>勾选下方现有任务作为上下文，让 AI 帮你拆解步骤或起草汇报</li>
              </ul>
            </div>
          ) : (
            turns.map(turn => (
              <div
                key={turn.id}
                className={`flex ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                    turn.role === 'user'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  {turn.status === 'running' ? (
                    <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                      Antigravity 正在思考与执行...
                    </span>
                  ) : turn.status === 'failed' ? (
                    <span className="text-rose-500">{turn.errorMessage || '执行失败'}</span>
                  ) : (
                    turn.content
                  )}
                  {turn.createdTaskIds.length > 0 ? (
                    <div className="mt-2 border-t border-[var(--border-subtle)] pt-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      ✓ 已实时推送 {turn.createdTaskIds.length} 张任务卡到看板
                    </div>
                  ) : null}
                </div>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        <form
          onSubmit={handleSend}
          className="border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5 space-y-2.5"
        >
          {activeBoardTasks.length > 0 ? (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <span className="shrink-0 text-[10px] text-[var(--text-muted)]">引用任务：</span>
              {activeBoardTasks.map(task => {
                const selected = citedTaskIds.includes(task.id);
                return (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => toggleCite(task.id)}
                    className={`pressable shrink-0 max-w-[140px] truncate rounded-full border px-2 py-0.5 text-[10px] ${
                      selected
                        ? 'border-indigo-500 bg-indigo-500/15 font-medium text-indigo-600 dark:text-indigo-300'
                        : 'border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {task.title}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend(e);
                }
              }}
              placeholder="输入指令或 `/task 任务标题`（Enter 发送，Shift+Enter 换行）"
              className="flex-1 resize-none rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="pressable inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40"
              aria-label="发送消息"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
