import { afterEach, describe, expect, it } from 'vitest';
import {
  FeishuSyncRepository,
  openBrainDatabase,
  TaskRepository,
  TriggerRepository,
  type BrainDatabase
} from './index.js';

describe('@brain-hub/db repositories', () => {
  const openDbs: BrainDatabase[] = [];

  function createDb(): BrainDatabase {
    const db = openBrainDatabase(':memory:');
    openDbs.push(db);
    return db;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('creates, searches (CJK + English FTS5), and reorders tasks across columns', () => {
    const db = createDb();
    const tasks = new TaskRepository(db);

    const t1 = tasks.createTask({
      title: '完成网关接口联调',
      description: '确认飞书回调与鉴权流程',
      status: 'planned',
      priority: 'high',
      tags: ['后端', '飞书'],
      source: 'manual',
      triggers: []
    });

    const t2 = tasks.createTask({
      title: 'Prepare deployment Dockerfile',
      description: 'Multi-stage Node 24 container build',
      status: 'planned',
      priority: 'medium',
      tags: ['devops'],
      source: 'chat',
      triggers: []
    });

    // t2 inserted most recently -> position 0; t1 -> position 1
    expect(tasks.listTasks({ status: 'planned' }).map(t => t.id)).toEqual([t2.id, t1.id]);

    // CJK search & English FTS5 search both match
    expect(tasks.listTasks({ query: '联调' }).map(t => t.id)).toEqual([t1.id]);
    expect(tasks.listTasks({ query: 'Dockerfile' }).map(t => t.id)).toEqual([t2.id]);

    // Move t1 to done
    const moved = tasks.moveTask(t1.id, 'done', 0);
    expect(moved?.previousStatus).toBe('planned');
    expect(moved?.task.status).toBe('done');
    expect(moved?.task.completedAt).toBeTruthy();
    expect(tasks.listTasks({ status: 'planned' }).map(t => t.id)).toEqual([t2.id]);
    expect(tasks.listTasks({ status: 'done' }).map(t => t.id)).toEqual([t1.id]);
  });

  it('enforces atomic CAS claim on pending trigger runs and cancels on drag-out', () => {
    const db = createDb();
    const tasks = new TaskRepository(db);
    const triggers = new TriggerRepository(db);

    const task = tasks.createTask({
      title: '交付周报文档',
      description: '',
      status: 'in_progress',
      priority: 'high',
      tags: [],
      source: 'manual',
      triggers: [
        {
          enabled: true,
          executionMode: 'confirm',
          config: {
            kind: 'notify_feishu',
            recipientType: 'open_id',
            recipientId: 'ou_boss_1',
            recipientName: '王总',
            sendAs: 'user',
            messageTemplate: '周报已更新，请审阅'
          }
        }
      ]
    });

    const trigger = task.triggers[0]!;
    const run = triggers.createRun({
      taskId: task.id,
      taskTitle: task.title,
      trigger,
      resolvedConfig: trigger.config,
      status: 'pending_confirm'
    });

    // First CAS succeeds; second concurrent claim fails cleanly
    const firstClaim = triggers.claimPendingRun(run.id);
    const secondClaim = triggers.claimPendingRun(run.id);
    expect(firstClaim?.status).toBe('running');
    expect(secondClaim).toBeNull();
    expect(triggers.hasBlockingRunForTrigger(trigger.id)).toBe(true);

    // A fresh pending run gets cancelled when task moves back out of done
    const pendingRun = triggers.createRun({
      taskId: task.id,
      taskTitle: task.title,
      trigger,
      resolvedConfig: trigger.config,
      status: 'pending_confirm'
    });
    const cancelled = triggers.cancelPendingRunsForTask(task.id);
    expect(cancelled).toEqual([pendingRun.id]);
    expect(triggers.getRunById(pendingRun.id)?.status).toBe('cancelled');
  });

  it('deduplicates synced Feishu messages, chunks docs, and searches unified knowledge (FTS5 + CJK)', () => {
    const db = createDb();
    const syncRepo = new FeishuSyncRepository(db);

    const first = syncRepo.upsertMessage({
      id: 'om_msg_1',
      chatId: 'oc_dev',
      chatName: '核心研发群',
      chatType: 'group',
      senderId: 'ou_alice',
      senderName: '林同学',
      senderType: 'user',
      msgType: 'text',
      content: '@陈卓 麻烦今天内修复一下 Redis 连接池超时告警',
      mentionedOwner: true,
      sentAt: '2026-12-01T08:00:00.000Z'
    });
    expect(first.inserted).toBe(true);

    // Re-inserting same message_id does not duplicate
    const dup = syncRepo.upsertMessage({
      id: 'om_msg_1',
      chatId: 'oc_dev',
      chatName: '核心研发群',
      content: '@陈卓 麻烦今天内修复一下 Redis 连接池超时告警',
      sentAt: '2026-12-01T08:00:00.000Z'
    });
    expect(dup.inserted).toBe(false);

    // Upsert a multi-heading Feishu cloud doc
    const docRes = syncRepo.upsertDoc({
      docToken: 'docx_arch_001',
      docType: 'docx',
      title: '支付网关灰度发布手册',
      url: 'https://example.feishu.cn/docx/docx_arch_001',
      revisionId: '12',
      contentMarkdown: [
        '# 灰度流程',
        '第一步先切 5% 流量并监控 Redis 连接池延迟。',
        '',
        '## 回滚手册',
        '若 P99 超过 300ms，立即执行 brain-hub-ctl.sh rollback。'
      ].join('\n')
    });
    expect(docRes.changed).toBe(true);
    expect(docRes.doc.chunkCount).toBe(2);

    // Unified search finds both CJK and English terms across messages and docs
    const hits = syncRepo.searchKnowledge('Redis', 10);
    expect(hits.some(h => h.kind === 'message' && h.id === 'om_msg_1')).toBe(true);
    expect(hits.some(h => h.kind === 'doc' && h.id === 'docx_arch_001')).toBe(true);

    const cjkHits = syncRepo.searchKnowledge('灰度发布', 10);
    expect(cjkHits.some(h => h.kind === 'doc' && h.id === 'docx_arch_001')).toBe(true);

    // Sync cursors persist cleanly
    syncRepo.setCursor('feishu:chat:oc_dev', '2026-12-01T08:00:00.000Z');
    expect(syncRepo.getCursor('feishu:chat:oc_dev')?.cursorValue).toBe('2026-12-01T08:00:00.000Z');
    expect(syncRepo.getStats().totalMessages).toBe(1);
    expect(syncRepo.getStats().totalDocs).toBe(1);
  });
});
