import type { Task, TaskStatus, TriggerRun } from '@brain-hub/protocol';
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useMemo, useState } from 'react';
import { KanbanColumn } from './KanbanColumn';
import { TaskCard } from './TaskCard';

interface KanbanBoardProps {
  tasks: Task[];
  onQuickCreate: (status: TaskStatus, title: string) => Promise<void>;
  onMoveTask: (taskId: string, targetStatus: TaskStatus, targetIndex?: number) => Promise<void>;
  onEditTask: (task: Task) => void;
  onOpenPendingRun: (run: TriggerRun) => void;
  onRetryRun: (runId: string) => void;
  onRerunTrigger: (taskId: string, triggerId: string) => void;
}

const COLUMNS: ReadonlyArray<{
  status: TaskStatus;
  title: string;
  subtitle: string;
  accentClass: string;
}> = [
  { status: 'planned', title: '计划', subtitle: '待排期 / 实时待办', accentClass: 'bg-indigo-500' },
  { status: 'in_progress', title: '执行中', subtitle: '当前推进', accentClass: 'bg-amber-500' },
  { status: 'done', title: '已完成', subtitle: '拖入触发后续流程', accentClass: 'bg-emerald-500' }
];

export function KanbanBoard({
  tasks,
  onQuickCreate,
  onMoveTask,
  onEditTask,
  onOpenPendingRun,
  onRetryRun,
  onRerunTrigger
}: KanbanBoardProps) {
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 }
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates
    })
  );

  const grouped = useMemo(() => {
    const map: Record<TaskStatus, Task[]> = {
      planned: [],
      in_progress: [],
      done: []
    };
    for (const task of tasks) {
      map[task.status].push(task);
    }
    for (const key of Object.keys(map) as TaskStatus[]) {
      map[key].sort((a, b) => a.position - b.position);
    }
    return map;
  }, [tasks]);

  const activeTask = useMemo(
    () => (activeTaskId ? tasks.find(t => t.id === activeTaskId) ?? null : null),
    [activeTaskId, tasks]
  );

  function handleDragStart(event: DragStartEvent) {
    setActiveTaskId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    setActiveTaskId(null);
    if (!over) return;

    const draggedId = String(active.id);
    const draggedTask = tasks.find(t => t.id === draggedId);
    if (!draggedTask) return;

    const overId = String(over.id);
    let targetStatus: TaskStatus;
    let targetIndex: number;

    if (overId.startsWith('col:')) {
      targetStatus = overId.slice(4) as TaskStatus;
      targetIndex = grouped[targetStatus].length;
    } else {
      const overTask = tasks.find(t => t.id === overId);
      if (!overTask) return;
      targetStatus = overTask.status;
      const destList = grouped[targetStatus].filter(t => t.id !== draggedId);
      const foundIdx = destList.findIndex(t => t.id === overTask.id);
      targetIndex = foundIdx >= 0 ? foundIdx : destList.length;
    }

    if (draggedTask.status === targetStatus && draggedTask.position === targetIndex) {
      return;
    }

    void onMoveTask(draggedId, targetStatus, targetIndex);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveTaskId(null)}
    >
      <div className="mx-auto grid max-w-[1600px] grid-cols-1 gap-4 px-4 py-5 sm:px-6 lg:grid-cols-3">
        {COLUMNS.map(col => (
          <KanbanColumn
            key={col.status}
            status={col.status}
            title={col.title}
            subtitle={col.subtitle}
            accentClass={col.accentClass}
            tasks={grouped[col.status]}
            draggingTask={activeTask}
            onQuickCreate={onQuickCreate}
            onEditTask={onEditTask}
            onQuickMove={(task, targetStatus) => void onMoveTask(task.id, targetStatus, 0)}
            onOpenPendingRun={onOpenPendingRun}
            onRetryRun={onRetryRun}
            onRerunTrigger={onRerunTrigger}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }}>
        {activeTask ? (
          <TaskCard
            task={activeTask}
            isOverlay
            onEdit={() => {}}
            onQuickMove={() => {}}
            onOpenPendingRun={() => {}}
            onRetryRun={() => {}}
            onRerunTrigger={() => {}}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
