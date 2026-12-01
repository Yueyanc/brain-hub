import { afterEach, describe, expect, it } from 'vitest';
import type {
  DiscoveredFeishuDoc,
  FeishuChannelStatus,
  FeishuDriverMode,
  FeishuRecipient,
  SendChannelMessageInput
} from '@brain-hub/protocol';
import { WebSocket } from 'ws';
import { createBrainHubServer, type BrainHubRuntime } from './app.js';
import type {
  FeishuChannelAdapter,
  FetchedFeishuDoc,
  IncomingFeishuMessage,
  SendMessageOutcome
} from './channels/channel-adapter.js';
import type { ServerConfig } from './config.js';

class StubFeishuAdapter implements FeishuChannelAdapter {
  public readonly sentMessages: SendChannelMessageInput[] = [];
  public failNextSend = false;
  public mockMessages: IncomingFeishuMessage[] = [];
  public mockDocs = new Map<string, FetchedFeishuDoc>();

  resolveDriverMode(): FeishuDriverMode {
    return 'openapi';
  }

  async getStatus(): Promise<FeishuChannelStatus> {
    return {
      driver: 'openapi',
      connected: true,
      appId: 'cli_test',
      botReady: true,
      userReady: true,
      ownerName: '陈卓',
      ownerOpenId: 'ou_owner',
      oauthConfigured: true,
      error: ''
    };
  }

  async searchRecipients(query: string): Promise<FeishuRecipient[]> {
    const all: FeishuRecipient[] = [
      {
        recipientType: 'open_id',
        recipientId: 'ou_wang',
        name: '王总',
        subtitle: '产品部',
        chatType: 'user'
      },
      {
        recipientType: 'chat_id',
        recipientId: 'oc_dev',
        name: '核心研发群',
        subtitle: '飞书群聊',
        chatType: 'group'
      }
    ];
    if (!query) return all;
    return all.filter(item => item.name.includes(query));
  }

  async sendMessage(input: SendChannelMessageInput): Promise<SendMessageOutcome> {
    if (this.failNextSend) {
      this.failNextSend = false;
      return { ok: false, externalMessageId: null, errorMessage: '模拟飞书限流' };
    }
    this.sentMessages.push(input);
    return { ok: true, externalMessageId: `om_mock_${this.sentMessages.length}`, errorMessage: null };
  }

  getOAuthAuthorizeUrl(): string | null {
    return 'https://accounts.feishu.cn/mock';
  }

  async exchangeOAuthCode(): Promise<{ ok: boolean }> {
    return { ok: true };
  }

  async listChatMessages(): Promise<IncomingFeishuMessage[]> {
    return this.mockMessages;
  }

  async listAvailableDocs(): Promise<DiscoveredFeishuDoc[]> {
    return [...this.mockDocs.values()].map(d => ({
      docToken: d.docToken,
      docType: d.docType,
      title: d.title,
      url: d.url,
      ownerName: d.ownerName,
      remoteUpdatedAt: d.remoteUpdatedAt
    }));
  }

  async fetchDocumentContent(docRef: string): Promise<FetchedFeishuDoc> {
    for (const doc of this.mockDocs.values()) {
      if (docRef.includes(doc.docToken) || docRef === doc.url) {
        return doc;
      }
    }
    throw new Error('模拟文档未找到');
  }
}

function makeTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    authPassword: '',
    sessionSecret: 'test-session-secret',
    nodeToken: 'test-node-token',
    webDistDir: null,
    feishu: {
      mode: 'disabled',
      larkCliProfile: 'brain',
      appId: '',
      appSecret: '',
      oauthRedirectUri: '',
      oauthScopes: ''
    },
    gemini: { apiKey: '', model: 'gemini-2.5-flash' },
    build: {
      version: 'v0.1.0',
      commitSha: 'testsha',
      buildDate: '2026-12-01T00:00:00Z',
      buildType: 'release',
      githubRepo: 'Yueyanc/brain-hub'
    },
    ...overrides
  };
}

function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('condition timed out'));
      }
    }, 15);
  });
}

describe('@brain-hub/server end-to-end invariants', () => {
  const runtimes: BrainHubRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()?.close();
    }
  });

  it('triggers confirmable Feishu notification on drag-to-done, guards double-confirm & drag-back idempotency', async () => {
    const feishu = new StubFeishuAdapter();
    const runtime = await createBrainHubServer({ config: makeTestConfig(), feishuAdapter: feishu });
    runtimes.push(runtime);

    // 1. Create a task with confirm-mode Feishu notification trigger
    const createRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: {
        title: '上线新版本支付网关',
        priority: 'high',
        status: 'in_progress',
        triggers: [
          {
            executionMode: 'confirm',
            config: {
              kind: 'notify_feishu',
              recipientType: 'open_id',
              recipientId: 'ou_wang',
              recipientName: '王总',
              sendAs: 'user',
              messageTemplate: '「{{task.title}}」已完成，可以开始验收。'
            }
          }
        ]
      }
    });
    expect(createRes.statusCode).toBe(201);
    const { task } = createRes.json() as { task: { id: string } };

    // 2. Drag to done -> creates pending_confirm run (does NOT send yet)
    const moveRes = await runtime.app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/move`,
      payload: { targetStatus: 'done', targetIndex: 0 }
    });
    expect(moveRes.statusCode).toBe(200);
    const moveBody = moveRes.json() as {
      triggeredRuns: Array<{ id: string; status: string; resolvedConfig: { messageTemplate: string } }>;
    };
    expect(moveBody.triggeredRuns).toHaveLength(1);
    expect(moveBody.triggeredRuns[0]?.status).toBe('pending_confirm');
    expect(moveBody.triggeredRuns[0]?.resolvedConfig.messageTemplate).toBe(
      '「上线新版本支付网关」已完成，可以开始验收。'
    );
    expect(feishu.sentMessages).toHaveLength(0);

    const runId = moveBody.triggeredRuns[0]!.id;

    // 3. Confirm with edited message; a second rapid confirm returns 409 (atomic CAS!)
    const [confirm1, confirm2] = await Promise.all([
      runtime.app.inject({
        method: 'POST',
        url: `/api/trigger-runs/${runId}/confirm`,
        payload: { messageOverride: '王总，支付网关已上线完毕，辛苦验收！' }
      }),
      runtime.app.inject({
        method: 'POST',
        url: `/api/trigger-runs/${runId}/confirm`,
        payload: { messageOverride: '重复点击不应发出' }
      })
    ]);

    const codes = [confirm1.statusCode, confirm2.statusCode].sort();
    expect(codes).toEqual([200, 409]);

    await waitForCondition(() => feishu.sentMessages.length === 1);
    expect(feishu.sentMessages).toHaveLength(1);
    expect(feishu.sentMessages[0]?.content).toBe('王总，支付网关已上线完毕，辛苦验收！');

    // 4. Dragging done -> in_progress -> done again MUST NOT spam recipient a second time
    await runtime.app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/move`,
      payload: { targetStatus: 'in_progress', targetIndex: 0 }
    });
    const reDoneRes = await runtime.app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/move`,
      payload: { targetStatus: 'done', targetIndex: 0 }
    });
    expect(reDoneRes.json().triggeredRuns).toHaveLength(0);
    expect(feishu.sentMessages).toHaveLength(1);
  });

  it('auto-executes create_followup_task trigger and cancels pending runs on drag-out', async () => {
    const feishu = new StubFeishuAdapter();
    const runtime = await createBrainHubServer({ config: makeTestConfig(), feishuAdapter: feishu });
    runtimes.push(runtime);

    const createRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: {
        title: '完成原型设计',
        status: 'planned',
        triggers: [
          {
            executionMode: 'auto',
            config: {
              kind: 'create_followup_task',
              titleTemplate: '评审：{{task.title}}',
              targetStatus: 'planned',
              priority: 'high'
            }
          },
          {
            executionMode: 'confirm',
            config: {
              kind: 'notify_feishu',
              recipientType: 'chat_id',
              recipientId: 'oc_dev',
              recipientName: '核心研发群',
              sendAs: 'bot',
              messageTemplate: '{{task.title}} 完成'
            }
          }
        ]
      }
    });
    const { task } = createRes.json() as { task: { id: string } };

    // Move to done: auto trigger spawns downstream card, confirm trigger stays pending
    const moveDone = await runtime.app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/move`,
      payload: { targetStatus: 'done' }
    });
    expect(moveDone.statusCode).toBe(200);

    await waitForCondition(() => {
      const list = runtime.db.raw
        .prepare("SELECT title FROM tasks WHERE source = 'trigger'")
        .all() as Array<{ title: string }>;
      return list.length === 1;
    });

    // Drag back to in_progress -> pending confirm trigger gets auto-cancelled
    const moveBack = await runtime.app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/move`,
      payload: { targetStatus: 'in_progress' }
    });
    expect(moveBack.json().cancelledRunIds).toHaveLength(1);
  });

  it('enforces single-point password authentication with signed HttpOnly cookie', async () => {
    const runtime = await createBrainHubServer({
      config: makeTestConfig({ authPassword: 'super-secret-password' }),
      feishuAdapter: new StubFeishuAdapter()
    });
    runtimes.push(runtime);

    const unauth = await runtime.app.inject({ method: 'GET', url: '/api/tasks' });
    expect(unauth.statusCode).toBe(401);

    const badLogin = await runtime.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'wrong' }
    });
    expect(badLogin.statusCode).toBe(401);

    const goodLogin = await runtime.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'super-secret-password' }
    });
    expect(goodLogin.statusCode).toBe(200);
    const cookie = goodLogin.cookies.find(c => c.name === 'brain_hub_session');
    expect(cookie?.httpOnly).toBe(true);

    const authed = await runtime.app.inject({
      method: 'GET',
      url: '/api/tasks',
      cookies: { brain_hub_session: cookie!.value }
    });
    expect(authed.statusCode).toBe(200);
  });

  it('isolates WebSocket node connections by generation and routes Brain Chat turns with task creation', async () => {
    const runtime = await createBrainHubServer({
      config: makeTestConfig(),
      feishuAdapter: new StubFeishuAdapter()
    });
    runtimes.push(runtime);

    const address = await runtime.app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = address.replace(/^http/, 'ws') + '/ws/node?token=test-node-token';

    const connectNode = (name: string) =>
      new Promise<{ ws: WebSocket; generation: number }>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.on('error', reject);
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'node.hello', nodeId: 'mac-1', name }));
        });
        ws.on('message', raw => {
          const msg = JSON.parse(raw.toString('utf8')) as { type: string; generation?: number };
          if (msg.type === 'hub.welcome') {
            resolve({ ws, generation: msg.generation! });
          }
        });
      });

    // Generation 1 connects, then Generation 2 supersedes it
    const gen1 = await connectNode('Mac Gen 1');
    const gen2 = await connectNode('Mac Gen 2');
    expect(gen2.generation).toBeGreaterThan(gen1.generation);

    // Closing stale Gen 1 socket MUST NOT mark mac-1 offline!
    gen1.ws.close();
    await new Promise(r => setTimeout(r, 80));

    const nodes = runtime.nodeGateway.listNodeStatuses();
    expect(nodes[0]?.online).toBe(true);
    expect(nodes[0]?.generation).toBe(gen2.generation);

    // Wire Gen 2 mock responder emitting a ```brain-task block
    gen2.ws.on('message', raw => {
      const frame = JSON.parse(raw.toString('utf8')) as { type: string; turnId?: string };
      if (frame.type === 'hub.turn.start' && frame.turnId) {
        gen2.ws.send(
          JSON.stringify({
            type: 'node.turn.completed',
            turnId: frame.turnId,
            conversationId: 'ag-conv-1',
            replyText:
              '好的，已为你拆解出任务：\n```brain-task\n{"title":"核对 Q4 预算表","priority":"urgent"}\n```'
          })
        );
      }
    });

    const sessionRes = await runtime.app.inject({ method: 'GET', url: '/api/chat/sessions' });
    const sessionId = (sessionRes.json() as { sessions: Array<{ id: string }> }).sessions[0]!.id;

    const turnRes = await runtime.app.inject({
      method: 'POST',
      url: `/api/chat/sessions/${sessionId}/turns`,
      payload: { content: '帮我加一个紧急任务：核对 Q4 预算表' }
    });
    expect(turnRes.statusCode).toBe(201);

    await waitForCondition(() => {
      const list = runtime.db.raw
        .prepare("SELECT title FROM tasks WHERE title = '核对 Q4 预算表'")
        .all();
      return list.length === 1;
    });

    gen2.ws.close();
  });

  it('syncs Feishu messages & docs, auto-extracts tasks with pre-bound reply trigger, and avoids duplicates on re-sync', async () => {
    const feishu = new StubFeishuAdapter();
    feishu.mockMessages = [
      {
        id: 'om_sync_noise',
        chatId: 'oc_dev',
        chatName: '核心研发群',
        chatType: 'group',
        senderId: 'ou_wang',
        senderName: '王总',
        senderType: 'user',
        msgType: 'text',
        content: '收到，辛苦！',
        mentions: [],
        replyToMessageId: null,
        threadId: null,
        appLink: 'https://applink.feishu.cn/client/chat/open?openChatId=oc_dev',
        sentAt: '2026-12-01T08:00:00.000Z'
      },
      {
        id: 'om_sync_task',
        chatId: 'oc_dev',
        chatName: '核心研发群',
        chatType: 'group',
        senderId: 'ou_wang',
        senderName: '王总',
        senderType: 'user',
        msgType: 'text',
        content: '@陈卓 麻烦今天下班前帮忙部署 Brain Hub v0.2',
        mentions: [{ id: 'ou_owner', name: '陈卓' }],
        replyToMessageId: null,
        threadId: null,
        appLink: 'https://applink.feishu.cn/client/chat/open?openChatId=oc_dev',
        sentAt: '2026-12-01T08:05:00.000Z'
      }
    ];
    feishu.mockDocs.set('docx_release_v2', {
      docToken: 'docx_release_v2',
      docType: 'docx',
      title: 'v0.2 发版检查清单',
      url: 'https://example.feishu.cn/docx/docx_release_v2',
      ownerName: '陈卓',
      revisionId: '3',
      remoteUpdatedAt: '2026-12-01T07:50:00.000Z',
      contentMarkdown: '# 发版步骤\n先验证飞书实时同步与文档搜索索引。'
    });

    const runtime = await createBrainHubServer({ config: makeTestConfig(), feishuAdapter: feishu });
    runtimes.push(runtime);

    // Configure watched chat
    const cfgRes = await runtime.app.inject({
      method: 'PUT',
      url: '/api/feishu-sync/config',
      payload: {
        autoExtractTasks: true,
        autoBindReplyTrigger: true,
        watchedChats: [
          {
            chatId: 'oc_dev',
            name: '核心研发群',
            chatType: 'group',
            recipientType: 'chat_id',
            recipientId: 'oc_dev',
            autoExtractTasks: true
          }
        ]
      }
    });
    expect(cfgRes.statusCode).toBe(200);

    // Sync messages -> 2 synced, 1 auto-created task (noise skipped)
    const syncRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/feishu-sync/messages/sync',
      payload: {}
    });
    expect(syncRes.statusCode).toBe(200);
    const syncBody = syncRes.json() as {
      result: { syncedCount: number; newCount: number; createdTaskCount: number };
    };
    expect(syncBody.result.syncedCount).toBe(2);
    expect(syncBody.result.newCount).toBe(2);
    expect(syncBody.result.createdTaskCount).toBe(1);

    // Second sync is idempotent (0 new messages, 0 duplicate tasks)
    const resync = await runtime.app.inject({
      method: 'POST',
      url: '/api/feishu-sync/messages/sync',
      payload: {}
    });
    expect(
      (resync.json() as { result: { newCount: number; createdTaskCount: number } }).result
    ).toMatchObject({ newCount: 0, createdTaskCount: 0 });

    // Auto-created task is on the board with a pre-bound confirm reply trigger
    const tasksRes = await runtime.app.inject({ method: 'GET', url: '/api/tasks' });
    const { tasks } = tasksRes.json() as {
      tasks: Array<{
        id: string;
        source: string;
        sourceRef: string;
        triggers: Array<{ executionMode: string; config: { kind: string; replyToMessageId?: string } }>;
      }>;
    };
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.source).toBe('feishu');
    expect(tasks[0]?.sourceRef).toBe('om_sync_task');
    expect(tasks[0]?.triggers[0]?.executionMode).toBe('confirm');
    expect(tasks[0]?.triggers[0]?.config.replyToMessageId).toBe('om_sync_task');

    // Import Feishu doc & verify unified search finds both message and doc
    const importRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/feishu-sync/docs/import',
      payload: { docRef: 'https://example.feishu.cn/docx/docx_release_v2' }
    });
    expect(importRes.statusCode).toBe(201);

    const searchRes = await runtime.app.inject({
      method: 'GET',
      url: `/api/feishu-sync/search?q=${encodeURIComponent('发版')}`
    });
    expect(searchRes.statusCode).toBe(200);
    const { hits } = searchRes.json() as { hits: Array<{ kind: string; id: string }> };
    expect(hits.some(h => h.kind === 'doc' && h.id === 'docx_release_v2')).toBe(true);

    // Manual 1-click conversion on the skipped message works cleanly
    const manualConvert = await runtime.app.inject({
      method: 'POST',
      url: '/api/feishu-sync/messages/om_sync_noise/create-task',
      payload: {}
    });
    expect(manualConvert.statusCode).toBe(201);
  });
});
