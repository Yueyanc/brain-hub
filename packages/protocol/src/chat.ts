import { z } from 'zod';

export const BrainTurnStatusSchema = z.enum(['queued', 'running', 'completed', 'failed']);
export type BrainTurnStatus = z.infer<typeof BrainTurnStatusSchema>;

export const BrainTurnSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: BrainTurnStatusSchema,
  citedTaskIds: z.array(z.string()),
  createdTaskIds: z.array(z.string()),
  engine: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type BrainTurn = z.infer<typeof BrainTurnSchema>;

export const BrainSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  antigravityConversationId: z.string().nullable(),
  preferredNodeId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  turns: z.array(BrainTurnSchema).optional()
});
export type BrainSession = z.infer<typeof BrainSessionSchema>;

export const CreateChatSessionInputSchema = z.object({
  title: z.string().trim().min(1).max(120).default('大脑指挥台')
});
export type CreateChatSessionInput = z.infer<typeof CreateChatSessionInputSchema>;

export const SendChatTurnInputSchema = z.object({
  content: z.string().trim().min(1, '消息内容不能为空').max(8000),
  citedTaskIds: z.array(z.string()).max(10).default([]),
  model: z.string().trim().optional(),
  projectId: z.string().trim().optional()
});
export type SendChatTurnInput = z.infer<typeof SendChatTurnInputSchema>;
