import type { ConfirmTriggerRunInput, FeishuIdentity, TriggerRun } from '@brain-hub/protocol';
import { BellRing, Bot, Check, GitBranch, Send, Webhook, X } from 'lucide-react';
import { useEffect, useState } from 'react';

interface TriggerConfirmDrawerProps {
  open: boolean;
  runs: TriggerRun[];
  onClose: () => void;
  onConfirm: (runId: string, overrides: ConfirmTriggerRunInput) => Promise<void>;
  onCancel: (runId: string) => Promise<void>;
}

interface DraftEdits {
  message?: string;
  sendAs?: FeishuIdentity;
  prompt?: string;
  title?: string;
}

export function TriggerConfirmDrawer({
  open,
  runs,
  onClose,
  onConfirm,
  onCancel
}: TriggerConfirmDrawerProps) {
  const [edits, setEdits] = useState<Record<string, DraftEdits>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEdits(prev => {
      const next = { ...prev };
      for (const run of runs) {
        if (next[run.id]) continue;
        if (run.resolvedConfig.kind === 'notify_feishu') {
          next[run.id] = {
            message: run.resolvedConfig.messageTemplate,
            sendAs: run.resolvedConfig.sendAs
          };
        } else if (run.resolvedConfig.kind === 'run_ai_agent') {
          next[run.id] = { prompt: run.resolvedConfig.promptTemplate };
        } else if (run.resolvedConfig.kind === 'create_followup_task') {
          next[run.id] = { title: run.resolvedConfig.titleTemplate };
        } else {
          next[run.id] = {};
        }
      }
      return next;
    });
  }, [open, runs]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        className="drawer-panel flex h-full w-full max-w-md flex-col border-l border-[var(--border-strong)] bg-[var(--surface-card)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2">
            <BellRing className="h-4 w-4 text-amber-500" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              待确认的后续动作 ({runs.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="pressable rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {runs.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-[var(--text-muted)]">
              所有后续动作都已处理完毕
            </div>
          ) : (
            runs.map(run => {
              const draft = edits[run.id] ?? {};
              const isBusy = busyId === run.id;

              return (
                <div
                  key={run.id}
                  className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-3.5 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[11px] text-[var(--text-muted)]">已完成任务</span>
                      <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                        {run.taskTitle}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      待你确认
                    </span>
                  </div>

                  {run.resolvedConfig.kind === 'notify_feishu' ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                          <Send className="h-3.5 w-3.5 text-indigo-500" />
                          发送给：{run.resolvedConfig.recipientName}
                        </span>
                        <select
                          value={draft.sendAs ?? run.resolvedConfig.sendAs}
                          onChange={e =>
                            setEdits(prev => ({
                              ...prev,
                              [run.id]: {
                                ...prev[run.id],
                                sendAs: e.target.value as FeishuIdentity
                              }
                            }))
                          }
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                        >
                          <option value="user">以本人身份</option>
                          <option value="bot">以机器人身份</option>
                        </select>
                      </div>

                      <textarea
                        rows={3}
                        value={draft.message ?? run.resolvedConfig.messageTemplate}
                        onChange={e =>
                          setEdits(prev => ({
                            ...prev,
                            [run.id]: { ...prev[run.id], message: e.target.value }
                          }))
                        }
                        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] p-2.5 text-xs leading-relaxed text-[var(--text-primary)] focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  ) : run.resolvedConfig.kind === 'run_ai_agent' ? (
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                        <Bot className="h-3.5 w-3.5 text-indigo-500" />
                        交由 Antigravity 执行下一步
                      </div>
                      <textarea
                        rows={3}
                        value={draft.prompt ?? run.resolvedConfig.promptTemplate}
                        onChange={e =>
                          setEdits(prev => ({
                            ...prev,
                            [run.id]: { ...prev[run.id], prompt: e.target.value }
                          }))
                        }
                        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] p-2.5 text-xs text-[var(--text-primary)] focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  ) : run.resolvedConfig.kind === 'create_followup_task' ? (
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                        <GitBranch className="h-3.5 w-3.5 text-emerald-500" />
                        派生下游任务卡
                      </div>
                      <input
                        type="text"
                        value={draft.title ?? run.resolvedConfig.titleTemplate}
                        onChange={e =>
                          setEdits(prev => ({
                            ...prev,
                            [run.id]: { ...prev[run.id], title: e.target.value }
                          }))
                        }
                        className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] break-all">
                      <Webhook className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      <span>POST {run.resolvedConfig.url}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={async () => {
                        setBusyId(run.id);
                        try {
                          await onCancel(run.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="pressable rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      跳过
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={async () => {
                        setBusyId(run.id);
                        try {
                          await onConfirm(run.id, {
                            messageOverride: draft.message,
                            sendAsOverride: draft.sendAs,
                            promptOverride: draft.prompt,
                            titleOverride: draft.title
                          });
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="pressable inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>{isBusy ? '执行中...' : '确认执行'}</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
