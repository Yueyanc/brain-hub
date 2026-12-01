import type { FastifyInstance } from 'fastify';
import {
  FeishuMessageExtractionStatusSchema,
  ImportFeishuDocInputSchema,
  SyncDocsTriggerInputSchema,
  SyncMessagesTriggerInputSchema,
  UpdateFeishuSyncConfigInputSchema
} from '@brain-hub/protocol';
import type { FeishuSyncService } from '../sync/feishu-sync-service.js';

export function registerFeishuSyncRoutes(
  app: FastifyInstance,
  deps: { feishuSyncService: FeishuSyncService }
): void {
  app.get('/api/feishu-sync/status', async () => {
    return { status: deps.feishuSyncService.getStatus() };
  });

  app.put('/api/feishu-sync/config', async (request, reply) => {
    const parsed = UpdateFeishuSyncConfigInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '飞书同步配置格式有误',
        issues: parsed.error.issues
      });
    }

    const status = deps.feishuSyncService.updateConfig(parsed.data);
    return { status };
  });

  app.post('/api/feishu-sync/messages/sync', async (request, reply) => {
    const parsed = SyncMessagesTriggerInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '消息同步参数有误'
      });
    }

    const result = await deps.feishuSyncService.syncMessagesNow(parsed.data);
    return { result, status: deps.feishuSyncService.getStatus() };
  });

  app.get('/api/feishu-sync/messages', async (request, reply) => {
    const qObj = request.query as {
      q?: string;
      chatId?: string;
      status?: string;
      limit?: string;
    };

    let extractionStatus:
      | 'pending'
      | 'extracted'
      | 'skipped'
      | 'ignored'
      | 'failed'
      | undefined;
    if (qObj.status) {
      const parsedStatus = FeishuMessageExtractionStatusSchema.safeParse(qObj.status);
      if (!parsedStatus.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效的消息提取状态筛选' });
      }
      extractionStatus = parsedStatus.data;
    }

    const limit = qObj.limit ? Math.min(Math.max(Number(qObj.limit) || 50, 1), 200) : 50;
    const messages = deps.feishuSyncService.listMessages({
      chatId: qObj.chatId?.trim() || undefined,
      query: qObj.q?.trim() || undefined,
      extractionStatus,
      limit
    });
    return { messages };
  });

  app.post('/api/feishu-sync/messages/:messageId/create-task', async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    try {
      const { task, message } = deps.feishuSyncService.convertMessageToTask(messageId);
      return reply.code(201).send({ task, message });
    } catch (err) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: err instanceof Error ? err.message : '飞书消息不存在'
      });
    }
  });

  app.get('/api/feishu-sync/docs/discover', async (request, reply) => {
    const qObj = request.query as { q?: string };
    try {
      const docs = await deps.feishuSyncService.discoverDocs(qObj.q ?? '');
      return { docs };
    } catch (err) {
      return reply.code(502).send({
        error: 'FEISHU_DOCS_DISCOVER_FAILED',
        message: err instanceof Error ? err.message : '发现飞书云文档失败'
      });
    }
  });

  app.post('/api/feishu-sync/docs/import', async (request, reply) => {
    const parsed = ImportFeishuDocInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '文档链接或 Token 有误'
      });
    }

    try {
      const { doc, changed } = await deps.feishuSyncService.importDoc(
        parsed.data.docRef,
        parsed.data.addToWatchList
      );
      return reply.code(201).send({
        doc,
        changed,
        status: deps.feishuSyncService.getStatus()
      });
    } catch (err) {
      return reply.code(502).send({
        error: 'FEISHU_DOC_IMPORT_FAILED',
        message: err instanceof Error ? err.message : '导入飞书云文档失败'
      });
    }
  });

  app.post('/api/feishu-sync/docs/sync', async (request, reply) => {
    const parsed = SyncDocsTriggerInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '文档同步参数有误'
      });
    }

    const result = await deps.feishuSyncService.syncDocsNow(parsed.data.docToken);
    return { result, status: deps.feishuSyncService.getStatus() };
  });

  app.get('/api/feishu-sync/docs', async request => {
    const qObj = request.query as { q?: string; limit?: string };
    const limit = qObj.limit ? Math.min(Math.max(Number(qObj.limit) || 50, 1), 200) : 50;
    const docs = deps.feishuSyncService.listDocs({
      query: qObj.q?.trim() || undefined,
      limit
    });
    return { docs };
  });

  app.get('/api/feishu-sync/docs/:docToken', async (request, reply) => {
    const { docToken } = request.params as { docToken: string };
    const doc = deps.feishuSyncService.getDoc(docToken);
    if (!doc) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '云文档不存在' });
    }
    return { doc };
  });

  app.delete('/api/feishu-sync/docs/:docToken', async request => {
    const { docToken } = request.params as { docToken: string };
    const deleted = deps.feishuSyncService.deleteDoc(docToken);
    return { ok: deleted, status: deps.feishuSyncService.getStatus() };
  });

  app.get('/api/feishu-sync/search', async request => {
    const qObj = request.query as { q?: string; limit?: string };
    const limit = qObj.limit ? Math.min(Math.max(Number(qObj.limit) || 12, 1), 50) : 12;
    const hits = deps.feishuSyncService.searchKnowledge(qObj.q ?? '', limit);
    return { hits };
  });
}
