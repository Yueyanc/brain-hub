import type { Task, TaskStatus, TriggerRun } from '@brain-hub/protocol';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus, Zap } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { TaskCard } from './TaskCard';

interface KanbanColumnProps {
  status: TaskStatus;
  title: string;
  subtitle: string;
  accentClass: string;
  tasks: Task[];
  draggingTask: Task | null;
  onQuickCreate: (status: TaskStatus, title: string) => Promise<void>;
  onEditTask: (task: Task) => void;
  onQuickMove: (task: Task, targetStatus: TaskStatus) => void;
  onOpenPendingRun: (run: TriggerRun) => void;
  onRetryRun: (runId: string) => void;
  onRerunTrigger: (taskId: string, triggerId: string) => void;
}

export function KanbanColumn({
  status,
  title,
  subtitle,
  accentClass,
  tasks,
  draggingTask,
  onQuickCreate,
  onEditTask,
  onQuickMove,
  onOpenPendingRun,
  onRetryRun,
  onRerunTrigger
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `col:${status}`,
    data: { status }
  });

  const [quickTitle, setQuickTitle] = useState('');
  const [creating, setCreating] = useState(false);

  const draggingTriggerCount =
    draggingTask && draggingTask.status !== 'done'
      ? draggingTask.triggers.filter(t => t.enabled).length
      : 0;

  async function handleQuickAdd(e: FormEvent) {
    e.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      await onQuickCreate(status, trimmed);
      setQuickTitle('');
    } finally {
      setCreating(false);
    }
  }

  return (
    <section
      ref={setNodeRef}
      className={`flex min-h-[calc(100vh-8.5rem)] min-w-[300px] flex-col rounded-2xl border p-3 transition-[border-color,background-color] duration-150 ${
        isOver
          ? status === 'done'
            ? 'border-emerald-500/60 bg-emerald-500/[0.06]'
            : 'border-indigo-500/50 bg-indigo-500/[0.04]'
          : 'border-[var(--border-subtle)] bg-[var(--surface-column)]'
      }`}
    >
      <div className="mb-3 flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <span className={`h-2.5 w-2.5 rounded-full ${accentClass}`} />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h2>
          <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] tabular-nums">
            {tasks.length}
          </span>
        </div>
        <span className="text-[11px] text-[var(--text-muted)]">{subtitle}</span>
      </div>

      {status !== 'done' ? (
        <form onSubmit={handleQuickAdd} className="mb-3">
          <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 focus-within:border-indigo-500">
            <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              value={quickTitle}
              onChange={e => setQuickTitle(e.target.value)}
              placeholder={status === 'planned' ? '快速添加计划，回车创建...' : '添加正在执行的任务...'}
              className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            {quickTitle.trim() ? (
              <button
                type="submit"
                disabled={creating}
                className="pressable shrink-0 rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white"
              >
                添加
              </button>
            ) : null}
          </div>
        </form>
      ) : isOver && draggingTriggerCount > 0 ? (
        <div className="mb-3 flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <Zap className="h-3.5 w-3.5 shrink-0" />
          <span>松手标记完成 · 将触发 {draggingTriggerCount} 项后续流程</span>
        </div>
      ) : null}

      <SortableContext items={tasks.map(t => t.id)} strategy={verticalListSortingStrategy}>
        <div className="flex flex-1 flex-col gap-2.5">
          {tasks.map(task => (
            <TaskCard
              key={task.id}
              task={task}
              onEdit={onEditTask}
              onQuickMove={onQuickMove}
              onOpenPendingRun={onOpenPendingRun}
              onRetryRun={onRetryRun}
              onRerunTrigger={onRerunTrigger}
            />
          ))}

          {tasks.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-10 text-center">
              <p className="text-xs text-[var(--text-muted)]">
                {status === 'planned'
                  ? '暂无计划任务，在上方输入或在「大脑对话」里说一句即可实时入板'
                  : status === 'in_progress'
                    ? '把正在推进的卡片拖到这里'
                    : '把完成的任务拖到这里，自动触发绑定的飞书通知或后续流程'}
              </p>
            </div>
          ) : null}
        </div>
      </SortableContext>
    </section>
  );
}
