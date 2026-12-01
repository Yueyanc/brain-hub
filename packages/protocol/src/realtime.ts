import { z } from 'zod';
import { BrainTurnSchema } from './chat.js';
import {
  FeishuDocRecordSchema,
  FeishuMessageRecordSchema,
  FeishuSyncStatusSchema
} from './feishu-sync.js';
import { ConnectedNodeStatusSchema } from './node-frames.js';
import { TaskSchema } from './task.js';
import { TriggerRunSchema } from './trigger.js';

export const RealtimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('task.created'),
    task: TaskSchema
  }),
  z.object({
    type: z.literal('task.updated'),
    task: TaskSchema
  }),
  z.object({
    type: z.literal('task.moved'),
    task: TaskSchema,
    triggeredRuns: z.array(TriggerRunSchema),
    cancelledRunIds: z.array(z.string())
  }),
  z.object({
    type: z.literal('task.deleted'),
    taskId: z.string()
  }),
  z.object({
    type: z.literal('trigger.run.updated'),
    run: TriggerRunSchema
  }),
  z.object({
    type: z.literal('chat.turn.updated'),
    turn: BrainTurnSchema
  }),
  z.object({
    type: z.literal('node.status.changed'),
    node: ConnectedNodeStatusSchema
  }),
  z.object({
    type: z.literal('feishu.sync.updated'),
    status: FeishuSyncStatusSchema
  }),
  z.object({
    type: z.literal('feishu.message.synced'),
    message: FeishuMessageRecordSchema
  }),
  z.object({
    type: z.literal('feishu.doc.synced'),
    doc: FeishuDocRecordSchema
  }),
  z.object({
    type: z.literal('system.heartbeat'),
    timestamp: z.string()
  })
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;
