import type {
  DiscoveredFeishuDoc,
  FeishuChannelStatus,
  FeishuDocType,
  FeishuDriverMode,
  FeishuMessageMention,
  FeishuRecipient,
  SendChannelMessageInput
} from '@brain-hub/protocol';

export interface SendMessageOutcome {
  ok: boolean;
  externalMessageId: string | null;
  errorMessage: string | null;
}

export interface IncomingFeishuMessage {
  id: string;
  chatId: string;
  chatName?: string;
  chatType: 'p2p' | 'group';
  senderId: string;
  senderName: string;
  senderType: 'user' | 'bot';
  msgType: string;
  content: string;
  mentions: FeishuMessageMention[];
  replyToMessageId: string | null;
  threadId: string | null;
  appLink: string;
  sentAt: string;
}

export interface FetchedFeishuDoc {
  docToken: string;
  docType: FeishuDocType;
  title: string;
  url: string;
  ownerName: string;
  revisionId: string | null;
  remoteUpdatedAt: string | null;
  contentMarkdown: string;
}

export interface ListChatMessagesParams {
  chatId: string;
  chatName?: string;
  chatType?: 'p2p' | 'group';
  recipientType?: 'chat_id' | 'open_id';
  recipientId?: string;
  sinceIso?: string;
  limit?: number;
}

export interface FeishuChannelAdapter {
  resolveDriverMode(): FeishuDriverMode;
  getStatus(): Promise<FeishuChannelStatus>;
  searchRecipients(query: string): Promise<FeishuRecipient[]>;
  sendMessage(input: SendChannelMessageInput): Promise<SendMessageOutcome>;
  getOAuthAuthorizeUrl(state: string): string | null;
  exchangeOAuthCode(code: string): Promise<{ ok: boolean; error?: string }>;
  listChatMessages(params: ListChatMessagesParams): Promise<IncomingFeishuMessage[]>;
  listAvailableDocs(query?: string): Promise<DiscoveredFeishuDoc[]>;
  fetchDocumentContent(docRef: string): Promise<FetchedFeishuDoc>;
}
