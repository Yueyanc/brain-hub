import { z } from 'zod';

export const FeishuWatchedChatSchema = z.object({
  chatId: z.string().min(1).max(128),
  name: z.string().min(1).max(200),
  chatType: z.enum(['p2p', 'group']).default('group'),
  recipientType: z.enum(['chat_id', 'open_id']).default('chat_id'),
  recipientId: z.string().min(1).max(128),
  autoExtractTasks: z.boolean().default(true)
});
export type FeishuWatchedChat = z.infer<typeof FeishuWatchedChatSchema>;

export const FeishuDocTypeSchema = z.enum(['docx', 'doc', 'wiki', 'sheet', 'file']);
export type FeishuDocType = z.infer<typeof FeishuDocTypeSchema>;

export const FeishuWatchedDocSchema = z.object({
  docToken: z.string().min(1).max(128),
  title: z.string().min(1).max(240),
  docType: FeishuDocTypeSchema.default('docx'),
  url: z.string().default('')
});
export type FeishuWatchedDoc = z.infer<typeof FeishuWatchedDocSchema>;

export const FeishuAutoExtractModeSchema = z.enum([
  'heuristic_and_ai',
  'ai_only',
  'heuristic_only'
]);
export type FeishuAutoExtractMode = z.infer<typeof FeishuAutoExtractModeSchema>;

export const FeishuSyncConfigSchema = z.object({
  realtimeEnabled: z.boolean().default(false),
  messagePollingEnabled: z.boolean().default(false),
  docPollingEnabled: z.boolean().default(false),
  messagePollIntervalMinutes: z.number().int().min(1).max(120).default(5),
  docPollIntervalMinutes: z.number().int().min(5).max(720).default(30),
  watchAllRealtimeP2p: z.boolean().default(true),
  watchedChats: z.array(FeishuWatchedChatSchema).default([]),
  watchedDocs: z.array(FeishuWatchedDocSchema).default([]),
  autoExtractTasks: z.boolean().default(true),
  autoExtractMode: FeishuAutoExtractModeSchema.default('heuristic_and_ai'),
  autoBindReplyTrigger: z.boolean().default(true),
  ignoreSelfMessages: z.boolean().default(true)
});
export type FeishuSyncConfig = z.infer<typeof FeishuSyncConfigSchema>;

export const UpdateFeishuSyncConfigInputSchema = FeishuSyncConfigSchema.partial();
export type UpdateFeishuSyncConfigInput = z.infer<typeof UpdateFeishuSyncConfigInputSchema>;

export const FeishuMessageMentionSchema = z.object({
  id: z.string(),
  name: z.string()
});
export type FeishuMessageMention = z.infer<typeof FeishuMessageMentionSchema>;

export const FeishuMessageExtractionStatusSchema = z.enum([
  'pending',
  'extracted',
  'skipped',
  'ignored',
  'failed'
]);
export type FeishuMessageExtractionStatus = z.infer<typeof FeishuMessageExtractionStatusSchema>;

export const FeishuMessageRecordSchema = z.object({
  id: z.string(),
  chatId: z.string(),
  chatName: z.string().default(''),
  chatType: z.enum(['p2p', 'group']).default('group'),
  senderId: z.string().default(''),
  senderName: z.string().default(''),
  senderType: z.enum(['user', 'bot']).default('user'),
  msgType: z.string().default('text'),
  content: z.string(),
  mentions: z.array(FeishuMessageMentionSchema).default([]),
  mentionedOwner: z.boolean().default(false),
  replyToMessageId: z.string().nullable().default(null),
  threadId: z.string().nullable().default(null),
  appLink: z.string().default(''),
  sentAt: z.string(),
  syncedAt: z.string(),
  taskExtractionStatus: FeishuMessageExtractionStatusSchema.default('pending'),
  extractedTaskId: z.string().nullable().default(null)
});
export type FeishuMessageRecord = z.infer<typeof FeishuMessageRecordSchema>;

export const FeishuDocRecordSchema = z.object({
  docToken: z.string(),
  docType: FeishuDocTypeSchema.default('docx'),
  title: z.string(),
  url: z.string().default(''),
  ownerName: z.string().default(''),
  revisionId: z.string().nullable().default(null),
  remoteUpdatedAt: z.string().nullable().default(null),
  contentMarkdown: z.string().default(''),
  summary: z.string().default(''),
  chunkCount: z.number().int().min(0).default(0),
  syncedAt: z.string(),
  updatedAt: z.string()
});
export type FeishuDocRecord = z.infer<typeof FeishuDocRecordSchema>;

export const DiscoveredFeishuDocSchema = z.object({
  docToken: z.string(),
  docType: FeishuDocTypeSchema.default('docx'),
  title: z.string(),
  url: z.string().default(''),
  ownerName: z.string().default(''),
  remoteUpdatedAt: z.string().nullable().default(null)
});
export type DiscoveredFeishuDoc = z.infer<typeof DiscoveredFeishuDocSchema>;

export const FeishuRealtimeStateSchema = z.enum([
  'stopped',
  'connecting',
  'connected',
  'reconnecting',
  'error'
]);
export type FeishuRealtimeState = z.infer<typeof FeishuRealtimeStateSchema>;

export const FeishuSyncStatsSchema = z.object({
  totalMessages: z.number().int().min(0),
  totalDocs: z.number().int().min(0),
  totalAutoTasks: z.number().int().min(0),
  pendingExtraction: z.number().int().min(0)
});
export type FeishuSyncStats = z.infer<typeof FeishuSyncStatsSchema>;

export const FeishuSyncStatusSchema = z.object({
  config: FeishuSyncConfigSchema,
  realtimeState: FeishuRealtimeStateSchema,
  realtimeError: z.string().default(''),
  syncingMessages: z.boolean(),
  syncingDocs: z.boolean(),
  lastMessageSyncAt: z.string().nullable(),
  lastDocSyncAt: z.string().nullable(),
  lastError: z.string().default(''),
  stats: FeishuSyncStatsSchema
});
export type FeishuSyncStatus = z.infer<typeof FeishuSyncStatusSchema>;

export const ImportFeishuDocInputSchema = z.object({
  docRef: z.string().trim().min(1, '请输入飞书文档链接或文档 Token').max(1000),
  addToWatchList: z.boolean().default(true)
});
export type ImportFeishuDocInput = z.infer<typeof ImportFeishuDocInputSchema>;

export const SyncMessagesTriggerInputSchema = z.object({
  chatId: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(30)
});
export type SyncMessagesTriggerInput = z.infer<typeof SyncMessagesTriggerInputSchema>;

export const SyncDocsTriggerInputSchema = z.object({
  docToken: z.string().optional()
});
export type SyncDocsTriggerInput = z.infer<typeof SyncDocsTriggerInputSchema>;

export const KnowledgeSearchHitSchema = z.object({
  kind: z.enum(['message', 'doc']),
  id: z.string(),
  title: z.string(),
  snippet: z.string(),
  sourceLabel: z.string(),
  timestamp: z.string(),
  url: z.string().default(''),
  extractedTaskId: z.string().nullable().default(null)
});
export type KnowledgeSearchHit = z.infer<typeof KnowledgeSearchHitSchema>;
