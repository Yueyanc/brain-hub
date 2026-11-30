import { z } from 'zod';

export const TriggerExecutionModeSchema = z.enum(['confirm', 'auto']);
export type TriggerExecutionMode = z.infer<typeof TriggerExecutionModeSchema>;

export const FeishuIdentitySchema = z.enum(['user', 'bot']);
export type FeishuIdentity = z.infer<typeof FeishuIdentitySchema>;

export const FeishuRecipientTypeSchema = z.enum(['chat_id', 'open_id']);
export type FeishuRecipientType = z.infer<typeof FeishuRecipientTypeSchema>;

export const NotifyFeishuConfigSchema = z.object({
  kind: z.literal('notify_feishu'),
  recipientType: FeishuRecipientTypeSchema,
  recipientId: z.string().trim().min(1, '必须指定飞书接收对象 ID'),
  recipientName: z.string().trim().min(1, '必须填写接收对象名称'),
  sendAs: FeishuIdentitySchema.default('user'),
  messageTemplate: z.string().trim().min(1, '通知内容不能为空').max(4000),
  replyToMessageId: z.string().trim().optional()
});
export type NotifyFeishuConfig = z.infer<typeof NotifyFeishuConfigSchema>;

export const RunAiAgentConfigSchema = z.object({
  kind: z.literal('run_ai_agent'),
  promptTemplate: z.string().trim().min(1, 'AI 执行指令不能为空').max(6000),
  model: z.string().trim().optional(),
  projectId: z.string().trim().optional()
});
export type RunAiAgentConfig = z.infer<typeof RunAiAgentConfigSchema>;

export const CreateFollowupTaskConfigSchema = z.object({
  kind: z.literal('create_followup_task'),
  titleTemplate: z.string().trim().min(1, '下游任务标题不能为空').max(200),
  descriptionTemplate: z.string().trim().max(4000).optional(),
  targetStatus: z.enum(['planned', 'in_progress']).default('planned'),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium')
});
export type CreateFollowupTaskConfig = z.infer<typeof CreateFollowupTaskConfigSchema>;

export const WebhookConfigSchema = z.object({
  kind: z.literal('webhook'),
  url: z.string().url('Webhook 必须是有效的 URL'),
  headers: z.record(z.string(), z.string()).optional()
});
export type WebhookConfig = z.infer<typeof WebhookConfigSchema>;

export const TriggerConfigSchema = z.discriminatedUnion('kind', [
  NotifyFeishuConfigSchema,
  RunAiAgentConfigSchema,
  CreateFollowupTaskConfigSchema,
  WebhookConfigSchema
]);
export type TriggerConfig = z.infer<typeof TriggerConfigSchema>;
export type TriggerKind = TriggerConfig['kind'];

export const TriggerInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  enabled: z.boolean().default(true),
  executionMode: TriggerExecutionModeSchema.default('confirm'),
  config: TriggerConfigSchema
});
export type TriggerInput = z.infer<typeof TriggerInputSchema>;

export const TaskTriggerSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  event: z.literal('on_complete'),
  enabled: z.boolean(),
  executionMode: TriggerExecutionModeSchema,
  config: TriggerConfigSchema,
  createdAt: z.string(),
  updatedAt: z.string()
});
export type TaskTrigger = z.infer<typeof TaskTriggerSchema>;

export const TriggerRunStatusSchema = z.enum([
  'pending_confirm',
  'running',
  'succeeded',
  'failed',
  'cancelled'
]);
export type TriggerRunStatus = z.infer<typeof TriggerRunStatusSchema>;

export const TriggerRunSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  taskTitle: z.string(),
  triggerId: z.string(),
  triggerKind: z.enum(['notify_feishu', 'run_ai_agent', 'create_followup_task', 'webhook']),
  executionMode: TriggerExecutionModeSchema,
  status: TriggerRunStatusSchema,
  idempotencyKey: z.string(),
  resolvedConfig: TriggerConfigSchema,
  resultSummary: z.string().nullable(),
  errorMessage: z.string().nullable(),
  externalRefId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable()
});
export type TriggerRun = z.infer<typeof TriggerRunSchema>;

export const ConfirmTriggerRunInputSchema = z.object({
  messageOverride: z.string().trim().min(1).max(4000).optional(),
  sendAsOverride: FeishuIdentitySchema.optional(),
  promptOverride: z.string().trim().min(1).max(6000).optional(),
  titleOverride: z.string().trim().min(1).max(200).optional()
});
export type ConfirmTriggerRunInput = z.infer<typeof ConfirmTriggerRunInputSchema>;
