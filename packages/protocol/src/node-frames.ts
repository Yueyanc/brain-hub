import { z } from 'zod';

export const AntigravityProjectInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string().default('')
});
export type AntigravityProjectInfo = z.infer<typeof AntigravityProjectInfoSchema>;

export const NodeHelloFrameSchema = z.object({
  type: z.literal('node.hello'),
  nodeId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  version: z.string().default('0.1.0'),
  defaultModel: z.string().default('pro'),
  capabilities: z.array(z.string()).default(['antigravity']),
  projects: z.array(AntigravityProjectInfoSchema).default([])
});
export type NodeHelloFrame = z.infer<typeof NodeHelloFrameSchema>;

export const NodeHeartbeatFrameSchema = z.object({
  type: z.literal('node.heartbeat'),
  nodeId: z.string().trim().min(1),
  busyTurnIds: z.array(z.string()).default([])
});
export type NodeHeartbeatFrame = z.infer<typeof NodeHeartbeatFrameSchema>;

export const NodeTurnAcceptedFrameSchema = z.object({
  type: z.literal('node.turn.accepted'),
  turnId: z.string().min(1),
  conversationId: z.string().min(1)
});
export type NodeTurnAcceptedFrame = z.infer<typeof NodeTurnAcceptedFrameSchema>;

export const NodeTurnProgressFrameSchema = z.object({
  type: z.literal('node.turn.progress'),
  turnId: z.string().min(1),
  stage: z.string().min(1),
  text: z.string().optional()
});
export type NodeTurnProgressFrame = z.infer<typeof NodeTurnProgressFrameSchema>;

export const NodeTurnCompletedFrameSchema = z.object({
  type: z.literal('node.turn.completed'),
  turnId: z.string().min(1),
  conversationId: z.string().min(1),
  replyText: z.string()
});
export type NodeTurnCompletedFrame = z.infer<typeof NodeTurnCompletedFrameSchema>;

export const NodeTurnFailedFrameSchema = z.object({
  type: z.literal('node.turn.failed'),
  turnId: z.string().min(1),
  error: z.string().min(1)
});
export type NodeTurnFailedFrame = z.infer<typeof NodeTurnFailedFrameSchema>;

export const NodeToHubFrameSchema = z.discriminatedUnion('type', [
  NodeHelloFrameSchema,
  NodeHeartbeatFrameSchema,
  NodeTurnAcceptedFrameSchema,
  NodeTurnProgressFrameSchema,
  NodeTurnCompletedFrameSchema,
  NodeTurnFailedFrameSchema
]);
export type NodeToHubFrame = z.infer<typeof NodeToHubFrameSchema>;

export const HubWelcomeFrameSchema = z.object({
  type: z.literal('hub.welcome'),
  nodeId: z.string(),
  generation: z.number().int().positive(),
  heartbeatIntervalMs: z.number().int().positive()
});
export type HubWelcomeFrame = z.infer<typeof HubWelcomeFrameSchema>;

export const HubTurnStartFrameSchema = z.object({
  type: z.literal('hub.turn.start'),
  turnId: z.string().min(1),
  sessionId: z.string().min(1),
  conversationId: z.string().nullable().default(null),
  title: z.string().default('Brain Hub'),
  prompt: z.string().min(1),
  model: z.string().optional(),
  projectId: z.string().optional()
});
export type HubTurnStartFrame = z.infer<typeof HubTurnStartFrameSchema>;

export const HubTurnCancelFrameSchema = z.object({
  type: z.literal('hub.turn.cancel'),
  turnId: z.string().min(1)
});
export type HubTurnCancelFrame = z.infer<typeof HubTurnCancelFrameSchema>;

export const HubToNodeFrameSchema = z.discriminatedUnion('type', [
  HubWelcomeFrameSchema,
  HubTurnStartFrameSchema,
  HubTurnCancelFrameSchema
]);
export type HubToNodeFrame = z.infer<typeof HubToNodeFrameSchema>;

export const ConnectedNodeStatusSchema = z.object({
  nodeId: z.string(),
  name: z.string(),
  online: z.boolean(),
  generation: z.number().int().nonnegative(),
  defaultModel: z.string(),
  capabilities: z.array(z.string()),
  projects: z.array(AntigravityProjectInfoSchema),
  busyTurnCount: z.number().int().nonnegative(),
  lastHeartbeatAt: z.string().nullable()
});
export type ConnectedNodeStatus = z.infer<typeof ConnectedNodeStatusSchema>;
