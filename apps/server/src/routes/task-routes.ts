import type { FastifyInstance } from 'fastify';
import {
  CreateTaskInputSchema,
  MoveTaskInputSchema,
  TaskStatusSchema,
  UpdateTaskInputSchema
} from '@brain-hub/protocol';
import type { TaskRepository } from '@brain-hub/db';
import { timingSafeStringEqual } from '../auth/password-hasher.js';
import type { RealtimeEventBus } from '../realtime/event-bus.js';
import type { TriggerDispatcher } from '../workflows/trigger-dispatcher.js';

export function registerTaskRoutes(
  app: FastifyInstance,
  deps: {
    taskRepo: TaskRepository;
    triggerDispatcher: TriggerDispatcher;
    eventBus: RealtimeEventBus;
    nodeToken: string;
  }
): void {
  app.get('/api/tasks', async (request, reply) => {
    const queryObj = request.query as { status?: string; q?: string };
    let statusFilter: 'planned' | 'in_progress' | 'done' | undefined;
    if (queryObj.status) {
      const parsedStatus = TaskStatusSchema.safeParse(queryObj.status);
      if (!parsedStatus.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效的任务状态筛选' });
      }
      statusFilter = parsedStatus.data;
    }

    const tasks = deps.taskRepo.listTasks({
      status: statusFilter,
      query: queryObj.q
    });
    return { tasks };
  });

  app.get('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const task = deps.taskRepo.getTaskById(id);
    if (!task) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '任务不存在' });
    }
    return { task };
  });

  app.post('/api/tasks', async (request, reply) => {
    const parsed = CreateTaskInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '任务参数格式有误',
        issues: parsed.error.issues
      });
    }

    const task = deps.taskRepo.createTask(parsed.data);
    deps.eventBus.publish({ type: 'task.created', task });
    return reply.code(201).send({ task });
  });

  app.patch('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateTaskInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '任务更新参数有误',
        issues: parsed.error.issues
      });
    }

    const updated = deps.taskRepo.updateTask(id, parsed.data);
    if (!updated) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '任务不存在' });
    }

    deps.eventBus.publish({ type: 'task.updated', task: updated });
    return { task: updated };
  });

  app.post('/api/tasks/:id/move', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = MoveTaskInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '拖拽参数有误'
      });
    }

    const moved = deps.taskRepo.moveTask(id, parsed.data.targetStatus, parsed.data.targetIndex);
    if (!moved) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '任务不存在' });
    }

    const transition = deps.triggerDispatcher.handleTaskMoved(moved);
    const refreshedTask = deps.taskRepo.getTaskById(id) ?? moved.task;

    deps.eventBus.publish({
      type: 'task.moved',
      task: refreshedTask,
      triggeredRuns: transition.triggeredRuns,
      cancelledRunIds: transition.cancelledRunIds
    });

    return {
      task: refreshedTask,
      triggeredRuns: transition.triggeredRuns,
      cancelledRunIds: transition.cancelledRunIds
    };
  });

  app.delete('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const deleted = deps.taskRepo.deleteTask(id);
    if (!deleted) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '任务不存在' });
    }
    deps.eventBus.publish({ type: 'task.deleted', taskId: id });
    return { ok: true, taskId: id };
  });

  // Token-authenticated ingestion endpoint for Feishu bridge / local scripts to push tasks in real time
  app.post('/api/ingest/tasks', async (request, reply) => {
    const authHeader = String(request.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const tokenHeader = String(request.headers['x-brain-node-token'] || '').trim();
    const supplied = bearer || tokenHeader;

    if (!deps.nodeToken || !supplied || !timingSafeStringEqual(supplied, deps.nodeToken)) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: '无效的节点令牌' });
    }

    const parsed = CreateTaskInputSchema.safeParse({
      source: 'feishu',
      ...(request.body as Record<string, unknown>)
    });
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '无效的推送任务数据'
      });
    }

    const task = deps.taskRepo.createTask(parsed.data);
    deps.eventBus.publish({ type: 'task.created', task });
    return reply.code(201).send({ task });
  });
}
