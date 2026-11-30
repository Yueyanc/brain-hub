import type {
  ConfirmTriggerRunInput,
  Task,
  TriggerConfig,
  TriggerRun
} from '@brain-hub/protocol';
import type { MoveTaskOutcome, TaskRepository, TriggerRepository } from '@brain-hub/db';
import type { FeishuChannelAdapter } from '../channels/channel-adapter.js';
import type { BrainRouter } from '../executors/brain-router.js';
import type { RealtimeEventBus } from '../realtime/event-bus.js';
import { resolveTriggerConfig } from './template-renderer.js';

export interface TriggerTransitionResult {
  triggeredRuns: TriggerRun[];
  cancelledRunIds: string[];
}

function applyConfirmOverrides(
  config: TriggerConfig,
  overrides: ConfirmTriggerRunInput
): TriggerConfig {
  if (config.kind === 'notify_feishu') {
    return {
      ...config,
      messageTemplate: overrides.messageOverride ?? config.messageTemplate,
      sendAs: overrides.sendAsOverride ?? config.sendAs
    };
  }
  if (config.kind === 'run_ai_agent') {
    return {
      ...config,
      promptTemplate: overrides.promptOverride ?? config.promptTemplate
    };
  }
  if (config.kind === 'create_followup_task') {
    return {
      ...config,
      titleTemplate: overrides.titleOverride ?? config.titleTemplate
    };
  }
  return config;
}

export class TriggerDispatcher {
  constructor(
    private readonly taskRepo: TaskRepository,
    private readonly triggerRepo: TriggerRepository,
    private readonly feishuAdapter: FeishuChannelAdapter,
    private readonly brainRouter: BrainRouter,
    private readonly eventBus: RealtimeEventBus
  ) {}

  handleTaskMoved(outcome: MoveTaskOutcome): TriggerTransitionResult {
    const { previousStatus, task } = outcome;
    const triggeredRuns: TriggerRun[] = [];
    let cancelledRunIds: string[] = [];

    // Moving OUT of done cancels any unconfirmed draft runs cleanly
    if (previousStatus === 'done' && task.status !== 'done') {
      cancelledRunIds = this.triggerRepo.cancelPendingRunsForTask(task.id);
      for (const runId of cancelledRunIds) {
        const cancelled = this.triggerRepo.getRunById(runId);
        if (cancelled) {
          this.eventBus.publish({ type: 'trigger.run.updated', run: cancelled });
        }
      }
      return { triggeredRuns, cancelledRunIds };
    }

    // Entering done evaluates enabled post-completion triggers
    if (previousStatus !== 'done' && task.status === 'done') {
      const autoRunsToExecute: TriggerRun[] = [];

      for (const trigger of task.triggers) {
        if (!trigger.enabled) continue;
        // Idempotency guard: if this trigger already succeeded, is running, or awaits confirmation, do NOT fire again
        if (this.triggerRepo.hasBlockingRunForTrigger(trigger.id)) continue;

        const resolvedConfig = resolveTriggerConfig(trigger.config, task);
        const initialStatus = trigger.executionMode === 'auto' ? 'running' : 'pending_confirm';
        const run = this.triggerRepo.createRun({
          taskId: task.id,
          taskTitle: task.title,
          trigger,
          resolvedConfig,
          status: initialStatus
        });

        triggeredRuns.push(run);
        this.eventBus.publish({ type: 'trigger.run.updated', run });

        if (initialStatus === 'running') {
          autoRunsToExecute.push(run);
        }
      }

      for (const run of autoRunsToExecute) {
        void this.executeClaimedRun(run);
      }
    }

    return { triggeredRuns, cancelledRunIds };
  }

  confirmRun(runId: string, overrides: ConfirmTriggerRunInput = {}): TriggerRun | null {
    const existing = this.triggerRepo.getRunById(runId);
    if (!existing) return null;

    const mergedConfig = applyConfirmOverrides(existing.resolvedConfig, overrides);
    const claimed = this.triggerRepo.claimPendingRun(runId, mergedConfig);
    if (!claimed) return null;

    this.eventBus.publish({ type: 'trigger.run.updated', run: claimed });
    void this.executeClaimedRun(claimed);
    return claimed;
  }

  cancelRun(runId: string): TriggerRun | null {
    const cancelled = this.triggerRepo.cancelPendingRun(runId);
    if (!cancelled) return null;
    this.eventBus.publish({ type: 'trigger.run.updated', run: cancelled });
    this.broadcastRefreshedTask(cancelled.taskId);
    return cancelled;
  }

  retryRun(runId: string): TriggerRun | null {
    const claimed = this.triggerRepo.claimFailedRunForRetry(runId);
    if (!claimed) return null;
    this.eventBus.publish({ type: 'trigger.run.updated', run: claimed });
    void this.executeClaimedRun(claimed);
    return claimed;
  }

  manualRerunTrigger(taskId: string, triggerId: string): TriggerRun | null {
    const task = this.taskRepo.getTaskById(taskId);
    const trigger = this.triggerRepo.getTriggerById(triggerId);
    if (!task || !trigger || trigger.taskId !== taskId) return null;

    const resolvedConfig = resolveTriggerConfig(trigger.config, task);
    const run = this.triggerRepo.createRun({
      taskId: task.id,
      taskTitle: task.title,
      trigger,
      resolvedConfig,
      status: 'pending_confirm'
    });
    this.eventBus.publish({ type: 'trigger.run.updated', run });
    this.broadcastRefreshedTask(task.id);
    return run;
  }

  private async executeClaimedRun(run: TriggerRun): Promise<void> {
    try {
      const config = run.resolvedConfig;

      if (config.kind === 'notify_feishu') {
        const res = await this.feishuAdapter.sendMessage({
          recipientType: config.recipientType,
          recipientId: config.recipientId,
          sendAs: config.sendAs,
          content: config.messageTemplate,
          replyToMessageId: config.replyToMessageId,
          idempotencyKey: run.idempotencyKey
        });

        if (!res.ok) {
          this.finishFailed(run.id, run.taskId, res.errorMessage ?? '飞书消息发送失败');
          return;
        }

        const identityLabel = config.sendAs === 'user' ? '本人身份' : '机器人身份';
        this.finishSucceeded(run.id, run.taskId, {
          resultSummary: `已以${identityLabel}通知「${config.recipientName}」`,
          externalRefId: res.externalMessageId
        });
        return;
      }

      if (config.kind === 'create_followup_task') {
        const created = this.taskRepo.createTask({
          title: config.titleTemplate,
          description: config.descriptionTemplate ?? '',
          status: config.targetStatus,
          priority: config.priority,
          tags: [],
          source: 'trigger',
          sourceRef: run.taskId,
          sourceLabel: `自动派生自「${run.taskTitle}」`,
          triggers: []
        });
        this.eventBus.publish({ type: 'task.created', task: created });
        this.finishSucceeded(run.id, run.taskId, {
          resultSummary: `已自动创建下游任务「${created.title}」`,
          externalRefId: created.id
        });
        return;
      }

      if (config.kind === 'run_ai_agent') {
        const aiResult = await this.brainRouter.runStandalonePrompt({
          title: `任务完成后动作：${run.taskTitle}`,
          prompt: config.promptTemplate,
          model: config.model,
          projectId: config.projectId
        });

        if (!aiResult.ok) {
          this.finishFailed(run.id, run.taskId, aiResult.errorMessage ?? 'AI 执行失败');
          return;
        }

        const preview = aiResult.replyText.replace(/\s+/g, ' ').slice(0, 140);
        this.finishSucceeded(run.id, run.taskId, {
          resultSummary: `AI (${aiResult.engine}) 已执行：${preview}`,
          externalRefId: aiResult.engine
        });
        return;
      }

      if (config.kind === 'webhook') {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
          const res = await fetch(config.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(config.headers ?? {})
            },
            body: JSON.stringify({
              event: 'task.completed',
              taskId: run.taskId,
              taskTitle: run.taskTitle,
              triggerId: run.triggerId,
              runId: run.id,
              idempotencyKey: run.idempotencyKey,
              timestamp: new Date().toISOString()
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!res.ok) {
            this.finishFailed(run.id, run.taskId, `Webhook 返回 HTTP ${res.status}`);
            return;
          }
          this.finishSucceeded(run.id, run.taskId, {
            resultSummary: `Webhook 回调成功 (HTTP ${res.status})`,
            externalRefId: String(res.status)
          });
        } finally {
          clearTimeout(timer);
        }
      }
    } catch (err) {
      this.finishFailed(
        run.id,
        run.taskId,
        err instanceof Error ? err.message : '执行后续流程发生未知异常'
      );
    }
  }

  private finishSucceeded(
    runId: string,
    taskId: string,
    outcome: { resultSummary: string; externalRefId?: string | null }
  ): void {
    const updated = this.triggerRepo.markRunSucceeded(runId, outcome);
    if (updated) {
      this.eventBus.publish({ type: 'trigger.run.updated', run: updated });
      this.broadcastRefreshedTask(taskId);
    }
  }

  private finishFailed(runId: string, taskId: string, errorMessage: string): void {
    const updated = this.triggerRepo.markRunFailed(runId, errorMessage);
    if (updated) {
      this.eventBus.publish({ type: 'trigger.run.updated', run: updated });
      this.broadcastRefreshedTask(taskId);
    }
  }

  private broadcastRefreshedTask(taskId: string): void {
    const refreshed: Task | null = this.taskRepo.getTaskById(taskId);
    if (refreshed) {
      this.eventBus.publish({ type: 'task.updated', task: refreshed });
    }
  }
}
