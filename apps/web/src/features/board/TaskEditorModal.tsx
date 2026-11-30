import type {
  CreateTaskInput,
  FeishuRecipient,
  Task,
  TaskPriority,
  TaskStatus,
  TriggerConfig,
  TriggerExecutionMode,
  TriggerInput,
  UpdateTaskInput
} from '@brain-hub/protocol';
import {
  Bot,
  GitBranch,
  Plus,
  Search,
  Send,
  Trash2,
  Webhook,
  X,
  Zap
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { brainApi } from '../../api/http-client';

interface TaskEditorModalProps {
  open: boolean;
  editingTask: Task | null;
  onClose: () => void;
  onCreate: (input: CreateTaskInput) => Promise<void>;
  onUpdate: (taskId: string, patch: UpdateTaskInput) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
}

interface EditableTrigger {
  localKey: string;
  id?: string;
  enabled: boolean;
  executionMode: TriggerExecutionMode;
  config: TriggerConfig;
}

function makeDefaultTrigger(kind: TriggerConfig['kind']): EditableTrigger {
  const localKey = `local_${Math.random().toString(36).slice(2, 10)}`;
  if (kind === 'notify_feishu') {
    return {
      localKey,
      enabled: true,
      executionMode: 'confirm',
      config: {
        kind: 'notify_feishu',
        recipientType: 'chat_id',
        recipientId: '',
        recipientName: '',
        sendAs: 'user',
        messageTemplate: '「{{task.title}}」已完成，请查收。'
      }
    };
  }
  if (kind === 'run_ai_agent') {
    return {
      localKey,
      enabled: true,
      executionMode: 'confirm',
      config: {
        kind: 'run_ai_agent',
        promptTemplate: '任务「{{task.title}}」已完成，请帮我整理下一步交付要点。'
      }
    };
  }
  if (kind === 'create_followup_task') {
    return {
      localKey,
      enabled: true,
      executionMode: 'auto',
      config: {
        kind: 'create_followup_task',
        titleTemplate: '跟进验收：{{task.title}}',
        targetStatus: 'planned',
        priority: 'medium'
      }
    };
  }
  return {
    localKey,
    enabled: true,
    executionMode: 'auto',
    config: {
      kind: 'webhook',
      url: 'https://'
    }
  };
}

export function TaskEditorModal({
  open,
  editingTask,
  onClose,
  onCreate,
  onUpdate,
  onDelete
}: TaskEditorModalProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<TaskStatus>('planned');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [tagsText, setTagsText] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [triggers, setTriggers] = useState<EditableTrigger[]>([]);
  const [recipients, setRecipients] = useState<FeishuRecipient[]>([]);
  const [recipientQuery, setRecipientQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (editingTask) {
      setTitle(editingTask.title);
      setDescription(editingTask.description);
      setStatus(editingTask.status);
      setPriority(editingTask.priority);
      setTagsText(editingTask.tags.join(', '));
      setDueAt(editingTask.dueAt ? editingTask.dueAt.slice(0, 10) : '');
      setTriggers(
        editingTask.triggers.map(t => ({
          localKey: t.id,
          id: t.id,
          enabled: t.enabled,
          executionMode: t.executionMode,
          config: t.config
        }))
      );
    } else {
      setTitle('');
      setDescription('');
      setStatus('planned');
      setPriority('medium');
      setTagsText('');
      setDueAt('');
      setTriggers([]);
    }
  }, [open, editingTask]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = setTimeout(() => {
      brainApi
        .searchFeishuRecipients(recipientQuery)
        .then(list => {
          if (active) setRecipients(list);
        })
        .catch(() => {
          // Feishu may be offline; manual recipient ID input remains available
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, recipientQuery]);

  if (!open) return null;

  function updateTrigger(localKey: string, updater: (prev: EditableTrigger) => EditableTrigger) {
    setTriggers(prev => prev.map(item => (item.localKey === localKey ? updater(item) : item)));
  }

  function removeTrigger(localKey: string) {
    setTriggers(prev => prev.filter(item => item.localKey !== localKey));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError('请填写任务标题');
      return;
    }

    for (const trig of triggers) {
      if (
        trig.config.kind === 'notify_feishu' &&
        (!trig.config.recipientId.trim() || !trig.config.recipientName.trim())
      ) {
        setError('请为飞书通知规则选择或填写接收对象（名称与 ID）');
        return;
      }
    }

    const tags = tagsText
      .split(/[,，\s]+/)
      .map(s => s.trim())
      .filter(Boolean);

    const payloadTriggers: TriggerInput[] = triggers.map(t => ({
      id: t.id,
      enabled: t.enabled,
      executionMode: t.executionMode,
      config: t.config
    }));

    setSaving(true);
    setError('');
    try {
      if (editingTask) {
        await onUpdate(editingTask.id, {
          title: title.trim(),
          description: description.trim(),
          priority,
          tags,
          dueAt: dueAt || null,
          triggers: payloadTriggers
        });
      } else {
        await onCreate({
          title: title.trim(),
          description: description.trim(),
          status,
          priority,
          tags,
          dueAt: dueAt || null,
          source: 'manual',
          triggers: payloadTriggers
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="modal-panel flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            {editingTask ? '编辑任务与后续流程' : '新建任务'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="pressable rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">任务标题</label>
            <input
              type="text"
              autoFocus
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="例如：完成客户需求评审并更新接口文档"
              className="mt-1.5 h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-sm text-[var(--text-primary)] focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              详细说明（可选）
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="补充背景、上下文或交付标准..."
              className="mt-1.5 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 text-sm text-[var(--text-primary)] focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {!editingTask ? (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">初始列</label>
                <select
                  value={status}
                  onChange={e => setStatus(e.target.value as TaskStatus)}
                  className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="planned">计划</option>
                  <option value="in_progress">执行中</option>
                  <option value="done">已完成</option>
                </select>
              </div>
            ) : null}

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)]">优先级</label>
              <select
                value={priority}
                onChange={e => setPriority(e.target.value as TaskPriority)}
                className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
              >
                <option value="urgent">紧急</option>
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)]">截止日期</label>
              <input
                type="date"
                value={dueAt}
                onChange={e => setDueAt(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className={editingTask ? 'sm:col-span-1' : 'sm:col-span-3'}>
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                标签（逗号或空格分隔）
              </label>
              <input
                type="text"
                value={tagsText}
                onChange={e => setTagsText(e.target.value)}
                placeholder="客户交付, 后端"
                className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          {/* Post-completion workflow triggers */}
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Zap className="h-4 w-4 text-indigo-500" />
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  拖到「已完成」时触发的后续流程
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setTriggers(prev => [...prev, makeDefaultTrigger('notify_feishu')])}
                  className="pressable inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-indigo-500"
                >
                  <Send className="h-3 w-3 text-indigo-500" />
                  <span>+ 飞书通知</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTriggers(prev => [...prev, makeDefaultTrigger('run_ai_agent')])}
                  className="pressable inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-indigo-500"
                >
                  <Bot className="h-3 w-3 text-indigo-500" />
                  <span>+ AI 下一步</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setTriggers(prev => [...prev, makeDefaultTrigger('create_followup_task')])
                  }
                  className="pressable inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-indigo-500"
                >
                  <GitBranch className="h-3 w-3 text-emerald-500" />
                  <span>+ 派生任务</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTriggers(prev => [...prev, makeDefaultTrigger('webhook')])}
                  className="pressable inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-indigo-500"
                >
                  <Webhook className="h-3 w-3 text-amber-500" />
                  <span>+ Webhook</span>
                </button>
              </div>
            </div>

            {triggers.length === 0 ? (
              <p className="mt-2.5 text-xs text-[var(--text-muted)]">
                尚未绑定后续动作。点击上方「+ 飞书通知」即可设置在拖入「已完成」时自动提醒对应的人或群。
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {triggers.map(trig => (
                  <div
                    key={trig.localKey}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                          {trig.config.kind === 'notify_feishu'
                            ? '飞书消息通知'
                            : trig.config.kind === 'run_ai_agent'
                              ? '触发 Antigravity / AI 执行'
                              : trig.config.kind === 'create_followup_task'
                                ? '派生下游任务卡'
                                : 'Webhook 回调'}
                        </span>
                        <select
                          value={trig.executionMode}
                          onChange={e =>
                            updateTrigger(trig.localKey, prev => ({
                              ...prev,
                              executionMode: e.target.value as TriggerExecutionMode
                            }))
                          }
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          <option value="confirm">弹窗确认后再执行（推荐）</option>
                          <option value="auto">拖入即自动执行</option>
                        </select>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeTrigger(trig.localKey)}
                        className="pressable rounded p-1 text-[var(--text-muted)] hover:text-rose-500"
                        aria-label="删除触发规则"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {trig.config.kind === 'notify_feishu' ? (
                      <div className="space-y-2">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                          <input
                            type="text"
                            value={recipientQuery}
                            onChange={e => setRecipientQuery(e.target.value)}
                            placeholder="搜索飞书群聊或联系人..."
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-8 pr-2.5 text-xs text-[var(--text-primary)]"
                          />
                        </div>

                        {recipients.length > 0 ? (
                          <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto py-0.5">
                            {recipients.slice(0, 12).map(rec => {
                              const selected =
                                trig.config.kind === 'notify_feishu' &&
                                trig.config.recipientId === rec.recipientId;
                              return (
                                <button
                                  key={rec.recipientId}
                                  type="button"
                                  onClick={() =>
                                    updateTrigger(trig.localKey, prev => {
                                      if (prev.config.kind !== 'notify_feishu') return prev;
                                      return {
                                        ...prev,
                                        config: {
                                          ...prev.config,
                                          recipientType: rec.recipientType,
                                          recipientId: rec.recipientId,
                                          recipientName: rec.name
                                        }
                                      };
                                    })
                                  }
                                  className={`pressable inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                                    selected
                                      ? 'border-indigo-500 bg-indigo-500/15 font-medium text-indigo-600 dark:text-indigo-300'
                                      : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                                  }`}
                                >
                                  <span>{rec.name}</span>
                                  <span className="text-[10px] opacity-65">
                                    {rec.recipientType === 'open_id' ? '人' : '群'}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : null}

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            type="text"
                            value={trig.config.recipientName}
                            onChange={e =>
                              updateTrigger(trig.localKey, prev =>
                                prev.config.kind === 'notify_feishu'
                                  ? {
                                      ...prev,
                                      config: { ...prev.config, recipientName: e.target.value }
                                    }
                                  : prev
                              )
                            }
                            placeholder="接收人/群名称（如：王总）"
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                          />
                          <input
                            type="text"
                            value={trig.config.recipientId}
                            onChange={e =>
                              updateTrigger(trig.localKey, prev =>
                                prev.config.kind === 'notify_feishu'
                                  ? {
                                      ...prev,
                                      config: {
                                        ...prev.config,
                                        recipientId: e.target.value,
                                        recipientType: e.target.value.startsWith('ou_')
                                          ? 'open_id'
                                          : 'chat_id'
                                      }
                                    }
                                  : prev
                              )
                            }
                            placeholder="chat_id (oc_...) 或 open_id (ou_...)"
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                          />
                          <select
                            value={trig.config.sendAs}
                            onChange={e =>
                              updateTrigger(trig.localKey, prev =>
                                prev.config.kind === 'notify_feishu'
                                  ? {
                                      ...prev,
                                      config: {
                                        ...prev.config,
                                        sendAs: e.target.value as 'user' | 'bot'
                                      }
                                    }
                                  : prev
                              )
                            }
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-xs text-[var(--text-primary)]"
                          >
                            <option value="user">以本人身份发送</option>
                            <option value="bot">以机器人身份发送</option>
                          </select>
                        </div>

                        <textarea
                          rows={2}
                          value={trig.config.messageTemplate}
                          onChange={e =>
                            updateTrigger(trig.localKey, prev =>
                              prev.config.kind === 'notify_feishu'
                                ? {
                                    ...prev,
                                    config: { ...prev.config, messageTemplate: e.target.value }
                                  }
                                : prev
                            )
                          }
                          placeholder="支持变量 {{task.title}} / {{task.description}}"
                          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2 text-xs text-[var(--text-primary)]"
                        />
                      </div>
                    ) : trig.config.kind === 'run_ai_agent' ? (
                      <textarea
                        rows={2}
                        value={trig.config.promptTemplate}
                        onChange={e =>
                          updateTrigger(trig.localKey, prev =>
                            prev.config.kind === 'run_ai_agent'
                              ? {
                                  ...prev,
                                  config: { ...prev.config, promptTemplate: e.target.value }
                                }
                              : prev
                          )
                        }
                        placeholder="写明任务完成后让 Antigravity 执行的指令..."
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2 text-xs text-[var(--text-primary)]"
                      />
                    ) : trig.config.kind === 'create_followup_task' ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <input
                          type="text"
                          value={trig.config.titleTemplate}
                          onChange={e =>
                            updateTrigger(trig.localKey, prev =>
                              prev.config.kind === 'create_followup_task'
                                ? {
                                    ...prev,
                                    config: { ...prev.config, titleTemplate: e.target.value }
                                  }
                                : prev
                            )
                          }
                          placeholder="下游任务标题模板"
                          className="h-8 sm:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        />
                        <select
                          value={trig.config.targetStatus}
                          onChange={e =>
                            updateTrigger(trig.localKey, prev =>
                              prev.config.kind === 'create_followup_task'
                                ? {
                                    ...prev,
                                    config: {
                                      ...prev.config,
                                      targetStatus: e.target.value as 'planned' | 'in_progress'
                                    }
                                  }
                                : prev
                            )
                          }
                          className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-xs text-[var(--text-primary)]"
                        >
                          <option value="planned">放入「计划」</option>
                          <option value="in_progress">放入「执行中」</option>
                        </select>
                      </div>
                    ) : (
                      <input
                        type="url"
                        value={trig.config.url}
                        onChange={e =>
                          updateTrigger(trig.localKey, prev =>
                            prev.config.kind === 'webhook'
                              ? { ...prev, config: { ...prev.config, url: e.target.value } }
                              : prev
                          )
                        }
                        placeholder="https://example.com/webhook"
                        className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {error ? <p className="text-xs font-medium text-rose-500">{error}</p> : null}

          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-4">
            {editingTask ? (
              <button
                type="button"
                onClick={async () => {
                  setSaving(true);
                  try {
                    await onDelete(editingTask.id);
                    onClose();
                  } finally {
                    setSaving(false);
                  }
                }}
                className="pressable inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium text-rose-600 hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除任务</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="pressable rounded-lg border border-[var(--border-strong)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="pressable inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{saving ? '保存中...' : editingTask ? '保存修改' : '创建任务'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
