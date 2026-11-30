import { describe, expect, it } from 'vitest';
import {
  CreateTaskInputSchema,
  NodeToHubFrameSchema,
  RealtimeEventSchema,
  TriggerConfigSchema
} from './index.js';

describe('@brain-hub/protocol schemas', () => {
  it('validates task creation with notify_feishu trigger defaults', () => {
    const parsed = CreateTaskInputSchema.parse({
      title: '完成接口联调',
      triggers: [
        {
          config: {
            kind: 'notify_feishu',
            recipientType: 'chat_id',
            recipientId: 'oc_12345',
            recipientName: '产品研发群',
            messageTemplate: '「{{task.title}}」已完成，请查看。'
          }
        }
      ]
    });

    expect(parsed.status).toBe('planned');
    expect(parsed.priority).toBe('medium');
    expect(parsed.triggers).toHaveLength(1);
    expect(parsed.triggers[0]?.executionMode).toBe('confirm');
    expect(parsed.triggers[0]?.config.kind).toBe('notify_feishu');
    if (parsed.triggers[0]?.config.kind === 'notify_feishu') {
      expect(parsed.triggers[0].config.sendAs).toBe('user');
    }
  });

  it('rejects invalid webhook trigger URLs', () => {
    const result = TriggerConfigSchema.safeParse({
      kind: 'webhook',
      url: 'not-a-valid-url'
    });
    expect(result.success).toBe(false);
  });

  it('validates node WS hello and turn completion frames', () => {
    const hello = NodeToHubFrameSchema.parse({
      type: 'node.hello',
      nodeId: 'mac-primary',
      name: 'Mac Antigravity'
    });
    expect(hello.type).toBe('node.hello');

    const completed = NodeToHubFrameSchema.parse({
      type: 'node.turn.completed',
      turnId: 'turn_1',
      conversationId: 'conv_1',
      replyText: '已处理完成'
    });
    expect(completed.type).toBe('node.turn.completed');
  });

  it('validates realtime SSE event envelopes', () => {
    const event = RealtimeEventSchema.parse({
      type: 'task.deleted',
      taskId: 'task_99'
    });
    expect(event.type).toBe('task.deleted');
  });
});
