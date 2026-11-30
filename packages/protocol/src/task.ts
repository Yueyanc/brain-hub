import { z } from 'zod';
import { TaskTriggerSchema, TriggerInputSchema, TriggerRunSchema } from './trigger.js';

export const TaskStatusSchema = z.enum(['planned', 'in_progress', 'done']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskPrioritySchema = z.enum(['low', 'medium', 'high', 'urgent']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const TaskSourceSchema = z.enum(['manual', 'chat', 'feishu', 'trigger']);
export type TaskSource = z.infer<typeof TaskSourceSchema>;

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: TaskStatusSchema,
  priority: TaskPrioritySchema,
  position: z.number().int().nonnegative(),
  tags: z.array(z.string()),
  dueAt: z.string().nullable(),
  source: TaskSourceSchema,
  sourceRef: z.string().nullable(),
  sourceLabel: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  triggers: z.array(TaskTriggerSchema),
  runs: z.array(TriggerRunSchema)
});
export type Task = z.infer<typeof TaskSchema>;

export const CreateTaskInputSchema = z.object({
  title: z.string().trim().min(1, '任务标题不能为空').max(200),
  description: z.string().trim().max(4000).default(''),
  status: TaskStatusSchema.default('planned'),
  priority: TaskPrioritySchema.default('medium'),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  dueAt: z.string().nullable().optional(),
  source: TaskSourceSchema.default('manual'),
  sourceRef: z.string().trim().max(256).nullable().optional(),
  sourceLabel: z.string().trim().max(128).nullable().optional(),
  triggers: z.array(TriggerInputSchema).max(10).default([])
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

export const UpdateTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional(),
  priority: TaskPrioritySchema.optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  dueAt: z.string().nullable().optional(),
  triggers: z.array(TriggerInputSchema).max(10).optional()
});
export type UpdateTaskInput = z.infer<typeof UpdateTaskInputSchema>;

export const MoveTaskInputSchema = z.object({
  targetStatus: TaskStatusSchema,
  targetIndex: z.number().int().nonnegative().optional()
});
export type MoveTaskInput = z.infer<typeof MoveTaskInputSchema>;

export const MoveTaskResponseSchema = z.object({
  task: TaskSchema,
  triggeredRuns: z.array(TriggerRunSchema),
  cancelledRunIds: z.array(z.string())
});
export type MoveTaskResponse = z.infer<typeof MoveTaskResponseSchema>;
