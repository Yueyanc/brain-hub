import type { FastifyInstance } from 'fastify';
import { ConfirmTriggerRunInputSchema } from '@brain-hub/protocol';
import type { TriggerRepository } from '@brain-hub/db';
import type { TriggerDispatcher } from '../workflows/trigger-dispatcher.js';

export function registerTriggerRoutes(
  app: FastifyInstance,
  deps: {
    triggerRepo: TriggerRepository;
    triggerDispatcher: TriggerDispatcher;
  }
): void {
  app.get('/api/triggers/pending', async () => {
    return {
      runs: deps.triggerRepo.listPendingConfirmRuns()
    };
  });

  app.get('/api/triggers/runs', async () => {
    return {
      runs: deps.triggerRepo.listRecentRuns(40)
    };
  });

  app.post('/api/trigger-runs/:id/confirm', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = ConfirmTriggerRunInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '确认参数有误'
      });
    }

    const existing = deps.triggerRepo.getRunById(id);
    if (!existing) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '触发记录不存在' });
    }

    const claimed = deps.triggerDispatcher.confirmRun(id, parsed.data);
    if (!claimed) {
      return reply.code(409).send({
        error: 'ALREADY_PROCESSED',
        message: '该触发动作已被确认执行或已取消'
      });
    }

    return { run: claimed };
  });

  app.post('/api/trigger-runs/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    const cancelled = deps.triggerDispatcher.cancelRun(id);
    if (!cancelled) {
      return reply.code(409).send({
        error: 'CANNOT_CANCEL',
        message: '该触发动作当前不可取消'
      });
    }
    return { run: cancelled };
  });

  app.post('/api/trigger-runs/:id/retry', async (request, reply) => {
    const { id } = request.params as { id: string };
    const retried = deps.triggerDispatcher.retryRun(id);
    if (!retried) {
      return reply.code(409).send({
        error: 'CANNOT_RETRY',
        message: '仅失败状态的动作支持重试'
      });
    }
    return { run: retried };
  });

  app.post('/api/tasks/:taskId/triggers/:triggerId/rerun', async (request, reply) => {
    const { taskId, triggerId } = request.params as { taskId: string; triggerId: string };
    const run = deps.triggerDispatcher.manualRerunTrigger(taskId, triggerId);
    if (!run) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '任务或触发规则不存在' });
    }
    return reply.code(201).send({ run });
  });
}
