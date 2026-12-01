import {
  FeishuSyncConfigSchema,
  type DiscoveredFeishuDoc,
  type FeishuDocRecord,
  type FeishuMessageExtractionStatus,
  type FeishuMessageRecord,
  type FeishuRealtimeState,
  type FeishuSyncConfig,
  type FeishuSyncStatus,
  type KnowledgeSearchHit,
  type Task,
  type UpdateFeishuSyncConfigInput
} from '@brain-hub/protocol';
import type { FeishuSyncRepository, SettingRepository, TaskRepository } from '@brain-hub/db';
import type { FeishuChannelAdapter, IncomingFeishuMessage } from '../channels/channel-adapter.js';
import type { FeishuAdapterConfig } from '../channels/feishu-adapter.js';
import type { RealtimeEventBus } from '../realtime/event-bus.js';
import { FeishuRealtimeListener } from './feishu-realtime-listener.js';
import {
  buildManualTaskFromMessage,
  FeishuTaskExtractor,
  type AiPromptExecutor
} from './feishu-task-extractor.js';

const FEISHU_SYNC_CONFIG_KEY = 'feishu.sync.config';

export class FeishuSyncService {
  private config: FeishuSyncConfig;
  private realtimeListener: FeishuRealtimeListener | null = null;
  private realtimeState: FeishuRealtimeState = 'stopped';
  private realtimeError = '';
  private messagePollTimer: NodeJS.Timeout | null = null;
  private docPollTimer: NodeJS.Timeout | null = null;
  private syncingMessages = false;
  private syncingDocs = false;
  private lastMessageSyncAt: string | null = null;
  private lastDocSyncAt: string | null = null;
  private lastError = '';
  private ownerCache: { openId: string; name: string; fetchedAtMs: number } | null = null;
  private chatNameCache = new Map<string, { name: string; chatType: 'p2p' | 'group' }>();
  private readonly extractor: FeishuTaskExtractor;

  constructor(
    private readonly feishuConfig: FeishuAdapterConfig,
    private readonly feishuAdapter: FeishuChannelAdapter,
    private readonly syncRepo: FeishuSyncRepository,
    private readonly taskRepo: TaskRepository,
    private readonly settingRepo: SettingRepository,
    private readonly eventBus: RealtimeEventBus,
    aiExecutor?: AiPromptExecutor
  ) {
    this.extractor = new FeishuTaskExtractor(aiExecutor);
    const saved = this.settingRepo.get<unknown>(FEISHU_SYNC_CONFIG_KEY);
    const parsed = FeishuSyncConfigSchema.safeParse(saved ?? {});
    this.config = parsed.success ? parsed.data : FeishuSyncConfigSchema.parse({});
  }

  start(): void {
    this.applyRuntimeSchedules();
  }

  stop(): void {
    if (this.messagePollTimer) {
      clearInterval(this.messagePollTimer);
      this.messagePollTimer = null;
    }
    if (this.docPollTimer) {
      clearInterval(this.docPollTimer);
      this.docPollTimer = null;
    }
    if (this.realtimeListener) {
      this.realtimeListener.stop();
      this.realtimeListener = null;
    }
    this.realtimeState = 'stopped';
    this.realtimeError = '';
  }

  getStatus(): FeishuSyncStatus {
    return {
      config: this.config,
      realtimeState: this.realtimeState,
      realtimeError: this.realtimeError,
      syncingMessages: this.syncingMessages,
      syncingDocs: this.syncingDocs,
      lastMessageSyncAt: this.lastMessageSyncAt,
      lastDocSyncAt: this.lastDocSyncAt,
      lastError: this.lastError,
      stats: this.syncRepo.getStats()
    };
  }

  updateConfig(patch: UpdateFeishuSyncConfigInput): FeishuSyncStatus {
    const merged = FeishuSyncConfigSchema.parse({
      ...this.config,
      ...patch
    });
    this.config = merged;
    this.settingRepo.set(FEISHU_SYNC_CONFIG_KEY, merged);

    for (const chat of merged.watchedChats) {
      this.chatNameCache.set(chat.chatId, { name: chat.name, chatType: chat.chatType });
    }

    this.applyRuntimeSchedules();
    const status = this.getStatus();
    this.eventBus.publish({ type: 'feishu.sync.updated', status });
    return status;
  }

  private applyRuntimeSchedules(): void {
    // 1. Real-time event listener lifecycle
    if (this.config.realtimeEnabled && this.feishuAdapter.resolveDriverMode() !== 'disabled') {
      if (!this.realtimeListener) {
        this.realtimeListener = new FeishuRealtimeListener(
          this.feishuConfig,
          () => this.feishuAdapter.resolveDriverMode(),
          {
            onMessage: async msg => {
              await this.handleIncomingMessage(msg, 'realtime');
            },
            onStateChange: (state, err) => {
              this.realtimeState = state;
              this.realtimeError = err ?? '';
              this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });
            }
          }
        );
      }
      this.realtimeListener.start();
    } else {
      if (this.realtimeListener) {
        this.realtimeListener.stop();
        this.realtimeListener = null;
      }
      this.realtimeState = 'stopped';
      this.realtimeError = '';
    }

    // 2. Message polling interval
    if (this.messagePollTimer) {
      clearInterval(this.messagePollTimer);
      this.messagePollTimer = null;
    }
    if (this.config.messagePollingEnabled && this.config.watchedChats.length > 0) {
      const intervalMs = this.config.messagePollIntervalMinutes * 60_000;
      this.messagePollTimer = setInterval(() => {
        void this.syncMessagesNow().catch(() => {});
      }, intervalMs);
    }

    // 3. Doc polling interval
    if (this.docPollTimer) {
      clearInterval(this.docPollTimer);
      this.docPollTimer = null;
    }
    if (this.config.docPollingEnabled && this.config.watchedDocs.length > 0) {
      const intervalMs = this.config.docPollIntervalMinutes * 60_000;
      this.docPollTimer = setInterval(() => {
        void this.syncDocsNow().catch(() => {});
      }, intervalMs);
    }
  }

  private async getOwnerIdentity(): Promise<{ openId: string; name: string }> {
    const now = Date.now();
    if (this.ownerCache && now - this.ownerCache.fetchedAtMs < 300_000) {
      return { openId: this.ownerCache.openId, name: this.ownerCache.name };
    }
    try {
      const status = await this.feishuAdapter.getStatus();
      this.ownerCache = {
        openId: status.ownerOpenId,
        name: status.ownerName,
        fetchedAtMs: now
      };
      return { openId: status.ownerOpenId, name: status.ownerName };
    } catch {
      return { openId: '', name: '' };
    }
  }

  private async resolveChatMetadata(
    chatId: string,
    fallbackName?: string,
    fallbackType?: 'p2p' | 'group'
  ): Promise<{ name: string; chatType: 'p2p' | 'group' }> {
    const watched = this.config.watchedChats.find(c => c.chatId === chatId);
    if (watched) {
      return { name: watched.name, chatType: watched.chatType };
    }
    const cached = this.chatNameCache.get(chatId);
    if (cached) return cached;

    if (fallbackName) {
      const meta = { name: fallbackName, chatType: fallbackType ?? 'group' };
      this.chatNameCache.set(chatId, meta);
      return meta;
    }

    try {
      const recipients = await this.feishuAdapter.searchRecipients('');
      for (const r of recipients) {
        const key = r.chatId || r.recipientId;
        this.chatNameCache.set(key, {
          name: r.name,
          chatType: r.chatType === 'p2p' ? 'p2p' : 'group'
        });
      }
      const hydrated = this.chatNameCache.get(chatId);
      if (hydrated) return hydrated;
    } catch {
      // Optional enrichment
    }

    return { name: fallbackName || '', chatType: fallbackType ?? 'group' };
  }

  async handleIncomingMessage(
    incoming: IncomingFeishuMessage,
    origin: 'realtime' | 'poll'
  ): Promise<{ message: FeishuMessageRecord | null; inserted: boolean; createdTask: Task | null }> {
    const owner = await this.getOwnerIdentity();
    const mentionedOwner = incoming.mentions.some(
      m => (owner.openId && m.id === owner.openId) || (owner.name && m.name === owner.name)
    );

    // Respect whitelist for realtime group messages (P2P messages are allowed when watchAllRealtimeP2p is on)
    const watchedEntry = this.config.watchedChats.find(
      c => c.chatId === incoming.chatId || (incoming.senderId && c.recipientId === incoming.senderId)
    );
    if (origin === 'realtime') {
      const allowP2p = incoming.chatType === 'p2p' && this.config.watchAllRealtimeP2p;
      if (!watchedEntry && !allowP2p && this.config.watchedChats.length > 0) {
        const isSlashTask = /^\/(?:task|todo|任务)\s+/i.test(
          incoming.content.replace(/^(?:@[^\s@]+\s*)+/, '').trim()
        );
        if (!mentionedOwner && !isSlashTask) {
          return { message: null, inserted: false, createdTask: null };
        }
      }
    }

    const chatMeta = await this.resolveChatMetadata(
      incoming.chatId,
      incoming.chatName,
      incoming.chatType
    );

    const { message, inserted } = this.syncRepo.upsertMessage({
      id: incoming.id,
      chatId: incoming.chatId,
      chatName: chatMeta.name || incoming.chatName || '',
      chatType: incoming.chatType || chatMeta.chatType,
      senderId: incoming.senderId,
      senderName: incoming.senderName,
      senderType: incoming.senderType,
      msgType: incoming.msgType,
      content: incoming.content,
      mentions: incoming.mentions,
      mentionedOwner,
      replyToMessageId: incoming.replyToMessageId,
      threadId: incoming.threadId,
      appLink: incoming.appLink,
      sentAt: incoming.sentAt,
      taskExtractionStatus: 'pending'
    });

    let createdTask: Task | null = null;
    let finalMessage = message;

    // Only run auto-extraction on newly seen messages (prevents re-creating tasks on re-poll)
    if (inserted) {
      const shouldExtract =
        this.config.autoExtractTasks && (watchedEntry ? watchedEntry.autoExtractTasks : true);

      if (!shouldExtract) {
        finalMessage =
          this.syncRepo.markMessageExtraction(message.id, 'skipped') ?? finalMessage;
      } else {
        const outcome = await this.extractor.evaluateMessage(message, {
          ownerOpenId: owner.openId,
          ownerName: owner.name,
          mode: this.config.autoExtractMode,
          autoBindReplyTrigger: this.config.autoBindReplyTrigger,
          ignoreSelfMessages: this.config.ignoreSelfMessages
        });

        if (outcome.status === 'extracted' && outcome.taskInput) {
          createdTask = this.taskRepo.createTask(outcome.taskInput);
          finalMessage =
            this.syncRepo.markMessageExtraction(message.id, 'extracted', createdTask.id) ??
            finalMessage;
          this.eventBus.publish({ type: 'task.created', task: createdTask });
        } else {
          finalMessage =
            this.syncRepo.markMessageExtraction(message.id, outcome.status) ?? finalMessage;
        }
      }

      this.eventBus.publish({ type: 'feishu.message.synced', message: finalMessage });
      this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });
    }

    return { message: finalMessage, inserted, createdTask };
  }

  async syncMessagesNow(params?: {
    chatId?: string;
    limit?: number;
  }): Promise<{ syncedCount: number; newCount: number; createdTaskCount: number; errors: string[] }> {
    if (this.syncingMessages) {
      return { syncedCount: 0, newCount: 0, createdTaskCount: 0, errors: ['消息同步正在进行中'] };
    }

    const targets = params?.chatId
      ? this.config.watchedChats.filter(c => c.chatId === params.chatId)
      : this.config.watchedChats;

    const effectiveTargets =
      targets.length > 0
        ? targets
        : params?.chatId
          ? [
              {
                chatId: params.chatId,
                name: params.chatId,
                chatType: 'group' as const,
                recipientType: 'chat_id' as const,
                recipientId: params.chatId,
                autoExtractTasks: true
              }
            ]
          : [];

    if (effectiveTargets.length === 0) {
      return {
        syncedCount: 0,
        newCount: 0,
        createdTaskCount: 0,
        errors: ['请先在同步设置中勾选至少一个要同步的飞书群聊或私聊联系人']
      };
    }

    this.syncingMessages = true;
    this.lastError = '';
    this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });

    let syncedCount = 0;
    let newCount = 0;
    let createdTaskCount = 0;
    const errors: string[] = [];

    try {
      for (const chat of effectiveTargets) {
        const cursorKey = `feishu:chat:${chat.chatId}`;
        const cursor = this.syncRepo.getCursor(cursorKey);
        try {
          const messages = await this.feishuAdapter.listChatMessages({
            chatId: chat.chatId,
            chatName: chat.name,
            chatType: chat.chatType,
            recipientType: chat.recipientType,
            recipientId: chat.recipientId,
            sinceIso: cursor?.cursorValue,
            limit: params?.limit ?? 30
          });

          // Process oldest -> newest so created tasks and cursors advance monotonically
          const chronological = [...messages].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
          let latestSentAt = cursor?.cursorValue ?? '';

          for (const msg of chronological) {
            const res = await this.handleIncomingMessage(msg, 'poll');
            syncedCount += 1;
            if (res.inserted) newCount += 1;
            if (res.createdTask) createdTaskCount += 1;
            if (!latestSentAt || msg.sentAt > latestSentAt) {
              latestSentAt = msg.sentAt;
            }
          }

          if (latestSentAt) {
            this.syncRepo.setCursor(cursorKey, latestSentAt, { chatName: chat.name });
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : '同步失败';
          errors.push(`${chat.name}: ${errMsg}`);
        }
      }

      this.lastMessageSyncAt = new Date().toISOString();
      if (errors.length > 0) {
        this.lastError = errors[0] ?? '';
      }
      return { syncedCount, newCount, createdTaskCount, errors };
    } finally {
      this.syncingMessages = false;
      this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });
    }
  }

  convertMessageToTask(messageId: string): { task: Task; message: FeishuMessageRecord } {
    const msg = this.syncRepo.getMessageById(messageId);
    if (!msg) {
      throw new Error('飞书消息不存在');
    }

    if (msg.extractedTaskId) {
      const existingTask = this.taskRepo.getTaskById(msg.extractedTaskId);
      if (existingTask) {
        return { task: existingTask, message: msg };
      }
    }

    const input = buildManualTaskFromMessage(msg, this.config.autoBindReplyTrigger);
    const task = this.taskRepo.createTask(input);
    const updatedMsg = this.syncRepo.markMessageExtraction(msg.id, 'extracted', task.id) ?? msg;

    this.eventBus.publish({ type: 'task.created', task });
    this.eventBus.publish({ type: 'feishu.message.synced', message: updatedMsg });
    this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });

    return { task, message: updatedMsg };
  }

  async discoverDocs(query = ''): Promise<DiscoveredFeishuDoc[]> {
    return this.feishuAdapter.listAvailableDocs(query);
  }

  async importDoc(
    docRef: string,
    addToWatchList = true
  ): Promise<{ doc: FeishuDocRecord; changed: boolean }> {
    const fetched = await this.feishuAdapter.fetchDocumentContent(docRef);
    const { doc, changed } = this.syncRepo.upsertDoc({
      docToken: fetched.docToken,
      docType: fetched.docType,
      title: fetched.title,
      url: fetched.url,
      ownerName: fetched.ownerName,
      revisionId: fetched.revisionId,
      remoteUpdatedAt: fetched.remoteUpdatedAt,
      contentMarkdown: fetched.contentMarkdown
    });

    this.syncRepo.setCursor(`feishu:doc:${doc.docToken}`, doc.revisionId ?? doc.syncedAt, {
      title: doc.title
    });

    if (addToWatchList) {
      const exists = this.config.watchedDocs.some(d => d.docToken === doc.docToken);
      const nextWatchedDocs = exists
        ? this.config.watchedDocs.map(d =>
            d.docToken === doc.docToken
              ? { docToken: doc.docToken, title: doc.title, docType: doc.docType, url: doc.url }
              : d
          )
        : [
            ...this.config.watchedDocs,
            { docToken: doc.docToken, title: doc.title, docType: doc.docType, url: doc.url }
          ];
      this.config = { ...this.config, watchedDocs: nextWatchedDocs };
      this.settingRepo.set(FEISHU_SYNC_CONFIG_KEY, this.config);
      this.applyRuntimeSchedules();
    }

    this.lastDocSyncAt = new Date().toISOString();
    this.eventBus.publish({ type: 'feishu.doc.synced', doc });
    this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });
    return { doc, changed };
  }

  async syncDocsNow(docToken?: string): Promise<{
    syncedCount: number;
    updatedCount: number;
    errors: string[];
  }> {
    if (this.syncingDocs) {
      return { syncedCount: 0, updatedCount: 0, errors: ['文档同步正在进行中'] };
    }

    const targets = docToken
      ? this.config.watchedDocs.filter(d => d.docToken === docToken)
      : this.config.watchedDocs;

    const effectiveTargets =
      targets.length > 0
        ? targets
        : docToken
          ? [{ docToken, title: docToken, docType: 'docx' as const, url: '' }]
          : [];

    if (effectiveTargets.length === 0) {
      return {
        syncedCount: 0,
        updatedCount: 0,
        errors: ['请先粘贴飞书文档链接导入，或从飞书发现文档添加到监控列表']
      };
    }

    this.syncingDocs = true;
    this.lastError = '';
    this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });

    let syncedCount = 0;
    let updatedCount = 0;
    const errors: string[] = [];

    try {
      for (const item of effectiveTargets) {
        try {
          const { doc, changed } = await this.importDoc(item.url || item.docToken, false);
          syncedCount += 1;
          if (changed) updatedCount += 1;
          // Refresh title/url in watched list if remote doc was renamed
          this.config = {
            ...this.config,
            watchedDocs: this.config.watchedDocs.map(d =>
              d.docToken === doc.docToken ? { ...d, title: doc.title, url: doc.url } : d
            )
          };
          this.settingRepo.set(FEISHU_SYNC_CONFIG_KEY, this.config);
        } catch (err) {
          errors.push(`${item.title}: ${err instanceof Error ? err.message : '同步失败'}`);
        }
      }

      this.lastDocSyncAt = new Date().toISOString();
      if (errors.length > 0) this.lastError = errors[0] ?? '';
      return { syncedCount, updatedCount, errors };
    } finally {
      this.syncingDocs = false;
      this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });
    }
  }

  deleteDoc(docToken: string): boolean {
    const deleted = this.syncRepo.deleteDoc(docToken);
    const nextWatched = this.config.watchedDocs.filter(d => d.docToken !== docToken);
    if (nextWatched.length !== this.config.watchedDocs.length) {
      this.config = { ...this.config, watchedDocs: nextWatched };
      this.settingRepo.set(FEISHU_SYNC_CONFIG_KEY, this.config);
      this.applyRuntimeSchedules();
    }
    this.eventBus.publish({ type: 'feishu.sync.updated', status: this.getStatus() });
    return deleted;
  }

  listMessages(filters?: {
    chatId?: string;
    query?: string;
    extractionStatus?: FeishuMessageExtractionStatus;
    limit?: number;
  }): FeishuMessageRecord[] {
    return this.syncRepo.listMessages(filters);
  }

  listDocs(filters?: { query?: string; limit?: number }): FeishuDocRecord[] {
    return this.syncRepo.listDocs({ ...filters, includeContent: false });
  }

  getDoc(docToken: string): FeishuDocRecord | null {
    return this.syncRepo.getDocByToken(docToken);
  }

  searchKnowledge(query: string, limit = 12): KnowledgeSearchHit[] {
    return this.syncRepo.searchKnowledge(query, limit);
  }
}
