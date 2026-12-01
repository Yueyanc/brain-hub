import { describe, expect, it } from 'vitest';
import type { FeishuMessageRecord } from '@brain-hub/protocol';
import { FeishuTaskExtractor, type AiPromptExecutor } from './feishu-task-extractor.js';

function makeMessage(overrides: Partial<FeishuMessageRecord> = {}): FeishuMessageRecord {
  return {
    id: 'om_test_1',
    chatId: 'oc_group_1',
    chatName: '研发联调群',
    chatType: 'group',
    senderId: 'ou_colleague',
    senderName: '王经理',
    senderType: 'user',
    msgType: 'text',
    content: '',
    mentions: [],
    mentionedOwner: false,
    replyToMessageId: null,
    threadId: null,
    appLink: 'https://applink.feishu.cn/client/chat/open?openChatId=oc_group_1',
    sentAt: '2026-12-01T09:00:00.000Z',
    syncedAt: '2026-12-01T09:00:01.000Z',
    taskExtractionStatus: 'pending',
    extractedTaskId: null,
    ...overrides
  };
}

describe('FeishuTaskExtractor', () => {
  it('filters out short noise and owner self-messages without creating tasks', async () => {
    const extractor = new FeishuTaskExtractor();

    const ack = await extractor.evaluateMessage(
      makeMessage({ chatType: 'p2p', content: '收到，谢谢！' }),
      {
        ownerOpenId: 'ou_me',
        ownerName: '陈卓',
        mode: 'heuristic_and_ai',
        autoBindReplyTrigger: true,
        ignoreSelfMessages: true
      }
    );
    expect(ack.status).toBe('skipped');
    expect(ack.taskInput).toBeNull();

    const selfMsg = await extractor.evaluateMessage(
      makeMessage({ chatType: 'p2p', senderId: 'ou_me', content: '麻烦明天确认一下上线方案' }),
      {
        ownerOpenId: 'ou_me',
        ownerName: '陈卓',
        mode: 'heuristic_and_ai',
        autoBindReplyTrigger: true,
        ignoreSelfMessages: true
      }
    );
    expect(selfMsg.status).toBe('ignored');
    expect(selfMsg.taskInput).toBeNull();
  });

  it('extracts explicit /task commands and pre-binds Feishu reply trigger', async () => {
    const extractor = new FeishuTaskExtractor();

    const res = await extractor.evaluateMessage(
      makeMessage({
        id: 'om_cmd_1',
        senderId: 'ou_me',
        content: '/task 核对账单对账异常 #财务 !urgent'
      }),
      {
        ownerOpenId: 'ou_me',
        ownerName: '陈卓',
        mode: 'heuristic_and_ai',
        autoBindReplyTrigger: true,
        ignoreSelfMessages: true
      }
    );

    expect(res.status).toBe('extracted');
    expect(res.taskInput?.title).toBe('核对账单对账异常');
    expect(res.taskInput?.priority).toBe('urgent');
    expect(res.taskInput?.tags).toContain('财务');
    expect(res.taskInput?.triggers).toHaveLength(1);
    const trig = res.taskInput?.triggers[0];
    expect(trig?.executionMode).toBe('confirm');
    expect(trig?.config.kind).toBe('notify_feishu');
    if (trig?.config.kind === 'notify_feishu') {
      expect(trig.config.replyToMessageId).toBe('om_cmd_1');
      expect(trig.config.recipientId).toBe('oc_group_1');
    }
  });

  it('extracts @owner group assignments via heuristic when offline and binds P2P sender trigger for DMs', async () => {
    const extractor = new FeishuTaskExtractor();

    const groupAssign = await extractor.evaluateMessage(
      makeMessage({
        id: 'om_assign_1',
        mentionedOwner: true,
        content: '@陈卓 麻烦今天下班前帮忙修复一下登录超时问题'
      }),
      {
        ownerOpenId: 'ou_me',
        ownerName: '陈卓',
        mode: 'heuristic_and_ai',
        autoBindReplyTrigger: true,
        ignoreSelfMessages: true
      }
    );
    expect(groupAssign.status).toBe('extracted');
    expect(groupAssign.taskInput?.priority).toBe('high');
    expect(groupAssign.taskInput?.title).toContain('修复一下登录超时问题');

    const dmAssign = await extractor.evaluateMessage(
      makeMessage({
        id: 'om_dm_1',
        chatType: 'p2p',
        senderId: 'ou_boss',
        senderName: '张总',
        content: '请帮我核对一下本周发版清单'
      }),
      {
        ownerOpenId: 'ou_me',
        ownerName: '陈卓',
        mode: 'heuristic_and_ai',
        autoBindReplyTrigger: true,
        ignoreSelfMessages: true
      }
    );
    expect(dmAssign.status).toBe('extracted');
    const trig = dmAssign.taskInput?.triggers[0];
    expect(trig?.config.kind).toBe('notify_feishu');
    if (trig?.config.kind === 'notify_feishu') {
      expect(trig.config.recipientType).toBe('open_id');
      expect(trig.config.recipientId).toBe('ou_boss');
      expect(trig.config.recipientName).toBe('张总');
    }
  });

  it('uses AI structured JSON extraction when an AI engine is available', async () => {
    const mockAi: AiPromptExecutor = {
      hasAvailableEngine: () => true,
      async runStandalonePrompt() {
        return {
          ok: true,
          engine: 'mock-ai',
          replyText:
            '{"isTask":true,"title":"输出支付风控压测报告","description":"周五前给出 QPS 压测结果","priority":"high","tags":["性能"]}',
          errorMessage: null
        };
      }
    };

    const extractor = new FeishuTaskExtractor(mockAi);
    const res = await extractor.evaluateMessage(
      makeMessage({
        chatType: 'p2p',
        content: '下周大促之前，麻烦你把支付风控压测报告整理发我一份'
      }),
      {
        ownerOpenId: 'ou_me',
        ownerName: '陈卓',
        mode: 'heuristic_and_ai',
        autoBindReplyTrigger: true,
        ignoreSelfMessages: true
      }
    );

    expect(res.status).toBe('extracted');
    expect(res.taskInput?.title).toBe('输出支付风控压测报告');
    expect(res.taskInput?.priority).toBe('high');
    expect(res.taskInput?.tags).toContain('性能');
  });
});
