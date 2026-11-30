import type { Task, TaskStatus, TaskTrigger, TriggerRun } from '@brain-hub/protocol';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  GitBranch,
  GripVertical,
  Loader2,
  RotateCcw,
  Send,
  Webhook,
  Zap
} from 'lucide-react';

interface TaskCardProps {
  task: Task;
  isOverlay?: boolean;
  onEdit: (task: Task) => void;
  onQuickMove: (task: Task, targetStatus: TaskStatus) => void;
  onOpenPendingRun: (run: TriggerRun) => void;
  onRetryRun: (runId: string) => void;
  onRerunTrigger: (taskId: string, triggerId: string) => void;
}

const PRIORITY_STYLE: Record<Task['priority'], { label: string; badge: string; dot: string }> = {
  urgent: {
    label: '紧急',
    badge: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
    dot: 'bg-rose-500'
  },
  high: {
    label: '高',
    badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
    dot: 'bg-amber-500'
  },
  medium: {
    label: '中',
    badge: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
    dot: 'bg-indigo-500'
  },
  low: {
    label: '低',
    badge: 'bg-zinc-500/12 text-zinc-600 dark:text-zinc-400',
    dot: 'bg-zinc-400'
  }
};

function describeTrigger(trigger: TaskTrigger): { icon: typeof Send; label: string } {
  switch (trigger.config.kind) {
    case 'notify_feishu': {
      const who = trigger.config.recipientName;
      const role = trigger.config.sendAs === 'user' ? '本人' : '机器人';
      return { icon: Send, label: `完成后通知：${who}（${role}）` };
    }
    case 'run_ai_agent':
      return { icon: Bot, label: '完成后交由 AI 执行下一步' };
    case 'create_followup_task':
      return { icon: GitBranch, label: `完成后派生：${trigger.config.titleTemplate}` };
    case 'webhook':
      return { icon: Webhook, label: '完成后触发 Webhook' };
  }
}

export function TaskCard({
  task,
  isOverlay = false,
  onEdit,
  onQuickMove,
  onOpenPendingRun,
  onRetryRun,
  onRerunTrigger
}: TaskCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { task },
    disabled: isOverlay
  });

  const style = isOverlay
    ? undefined
    : {
        transform: CSS.Transform.toString(transform),
        transition
      };

  const priorityMeta = PRIORITY_STYLE[task.priority];
  const enabledTriggers = task.triggers.filter(t => t.enabled);

  // Latest run per triggerId
  const latestRunByTrigger = new Map<string, TriggerRun>();
  for (const run of task.runs) {
    if (!latestRunByTrigger.has(run.triggerId)) {
      latestRunByTrigger.set(run.triggerId, run);
    }
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`card-surface group relative rounded-xl p-3.5 select-none ${
        isDragging ? 'opacity-35' : 'opacity-100'
      } ${isOverlay ? 'rotate-[1.2deg] shadow-2xl ring-2 ring-indigo-500/40' : ''}`}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          {...attributes}
          {...listeners}
          className="mt-0.5 -ml-1 cursor-grab rounded p-1 text-[var(--text-muted)] opacity-60 hover:opacity-100 active:cursor-grabbing"
          aria-label="拖拽排序或变更状态"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>

        <div className="min-w-0 flex-1 cursor-pointer" onClick={() => onEdit(task)}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${priorityMeta.badge}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${priorityMeta.dot}`} />
              {priorityMeta.label}
            </span>

            {task.sourceLabel ? (
              <span className="inline-flex max-w-[160px] truncate rounded-md bg-[var(--surface-column)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                {task.sourceLabel}
              </span>
            ) : null}

            {task.dueAt ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                <Clock className="h-3 w-3" />
                {task.dueAt.slice(0, 10)}
              </span>
            ) : null}
          </div>

          <h3
            className={`mt-1.5 text-sm font-medium leading-snug text-[var(--text-primary)] break-words ${
              task.status === 'done' ? 'line-through opacity-75' : ''
            }`}
          >
            {task.title}
          </h3>

          {task.description ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {task.description}
            </p>
          ) : null}

          {task.tags.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1">
              {task.tags.map(tag => (
                <span
                  key={tag}
                  className="rounded-md border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                >
                  #{tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {enabledTriggers.length > 0 ? (
        <div className="mt-2.5 space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
          {enabledTriggers.map(trigger => {
            const { icon: Icon, label } = describeTrigger(trigger);
            const run = latestRunByTrigger.get(trigger.id);

            return (
              <div
                key={trigger.id}
                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-column)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
                  <Icon className="h-3 w-3 shrink-0 text-indigo-500" />
                  <span className="truncate">{label}</span>
                  {trigger.executionMode === 'auto' ? (
                    <span
                      title="拖入已完成时自动执行"
                      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-500/12 px-1 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300"
                    >
                      <Zap className="h-2.5 w-2.5" />
                      自动
                    </span>
                  ) : null}
                </div>

                {run ? (
                  <div className="shrink-0">
                    {run.status === 'pending_confirm' ? (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onOpenPendingRun(run);
                        }}
                        className="pressable inline-flex items-center gap-1 rounded-md bg-amber-500 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-600"
                      >
                        待确认
                      </button>
                    ) : run.status === 'running' ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-500">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        执行中
                      </span>
                    ) : run.status === 'succeeded' ? (
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          title={run.resultSummary ?? '已完成'}
                          className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          已触发
                        </span>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            onRerunTrigger(task.id, trigger.id);
                          }}
                          title="再次手动触发"
                          className="pressable rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      </div>
                    ) : run.status === 'failed' ? (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onRetryRun(run.id);
                        }}
                        title={run.errorMessage ?? '点击重试'}
                        className="pressable inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-500/25 dark:text-rose-400"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        失败·重试
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {!isOverlay && task.status !== 'done' ? (
        <div className="mt-2.5 flex items-center justify-end gap-1.5 opacity-90 sm:opacity-0 sm:transition-opacity sm:duration-150 sm:group-hover:opacity-100">
          {task.status === 'planned' ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onQuickMove(task, 'in_progress');
              }}
              className="pressable inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>开始执行</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onQuickMove(task, 'done');
            }}
            className="pressable inline-flex items-center gap-1 rounded-md bg-emerald-600/12 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300"
          >
            <Check className="h-3 w-3" />
            <span>完成{enabledTriggers.length > 0 ? '并触发' : ''}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
