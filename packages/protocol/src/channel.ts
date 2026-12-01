import { z } from 'zod';
import { FeishuIdentitySchema, FeishuRecipientTypeSchema } from './trigger.js';

export const ChannelKindSchema = z.enum(['feishu', 'wecom']);
export type ChannelKind = z.infer<typeof ChannelKindSchema>;

export const FeishuDriverModeSchema = z.enum(['lark-cli', 'openapi', 'disabled']);
export type FeishuDriverMode = z.infer<typeof FeishuDriverModeSchema>;

export const FeishuRecipientSchema = z.object({
  recipientType: FeishuRecipientTypeSchema,
  recipientId: z.string(),
  chatId: z.string().optional(),
  name: z.string(),
  subtitle: z.string().default(''),
  chatType: z.enum(['p2p', 'group', 'user']).default('group')
});
export type FeishuRecipient = z.infer<typeof FeishuRecipientSchema>;

export const FeishuChannelStatusSchema = z.object({
  driver: FeishuDriverModeSchema,
  connected: z.boolean(),
  appId: z.string().default(''),
  botReady: z.boolean(),
  userReady: z.boolean(),
  ownerName: z.string().default(''),
  ownerOpenId: z.string().default(''),
  oauthConfigured: z.boolean(),
  error: z.string().default('')
});
export type FeishuChannelStatus = z.infer<typeof FeishuChannelStatusSchema>;

export const SendChannelMessageInputSchema = z.object({
  recipientType: FeishuRecipientTypeSchema,
  recipientId: z.string().min(1),
  sendAs: FeishuIdentitySchema.default('user'),
  content: z.string().min(1).max(4000),
  replyToMessageId: z.string().optional(),
  idempotencyKey: z.string().min(1).max(64)
});
export type SendChannelMessageInput = z.infer<typeof SendChannelMessageInputSchema>;
