import type {
  FeishuChannelStatus,
  FeishuRecipient,
  SendChannelMessageInput
} from '@brain-hub/protocol';

export interface SendMessageOutcome {
  ok: boolean;
  externalMessageId: string | null;
  errorMessage: string | null;
}

export interface FeishuChannelAdapter {
  getStatus(): Promise<FeishuChannelStatus>;
  searchRecipients(query: string): Promise<FeishuRecipient[]>;
  sendMessage(input: SendChannelMessageInput): Promise<SendMessageOutcome>;
  getOAuthAuthorizeUrl(state: string): string | null;
  exchangeOAuthCode(code: string): Promise<{ ok: boolean; error?: string }>;
}
