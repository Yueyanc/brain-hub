import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type {
  DiscoveredFeishuDoc,
  FeishuChannelStatus,
  FeishuDriverMode,
  FeishuRecipient,
  SendChannelMessageInput
} from '@brain-hub/protocol';
import type { SettingRepository } from '@brain-hub/db';
import type {
  FeishuChannelAdapter,
  FetchedFeishuDoc,
  IncomingFeishuMessage,
  ListChatMessagesParams,
  SendMessageOutcome
} from './channel-adapter.js';
import {
  buildFeishuChatAppLink,
  extractFeishuMentions,
  inferMarkdownTitle,
  normalizeFeishuDocType,
  normalizeFeishuTimestamp,
  parseFeishuDocRef,
  renderFeishuMessageContent
} from './feishu-payload-parser.js';

export interface FeishuAdapterConfig {
  mode: 'auto' | 'lark-cli' | 'openapi' | 'disabled';
  larkCliProfile: string;
  appId: string;
  appSecret: string;
  oauthRedirectUri: string;
  oauthScopes?: string;
}

interface StoredFeishuOAuth {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  refreshExpiresAtMs: number;
  openId: string;
  name: string;
}

const FEISHU_OAUTH_SETTING_KEY = 'feishu.oauth.user_token';
const FEISHU_OPENAPI_BASE = 'https://open.feishu.cn/open-apis';

export function buildEnhancedPath(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const home = homedir();
  const extraDirs: string[] = [];
  const nvmDir = join(home, '.nvm', 'versions', 'node');
  if (existsSync(nvmDir)) {
    try {
      const versions = readdirSync(nvmDir)
        .filter(d => d.startsWith('v'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of versions) extraDirs.push(join(nvmDir, v, 'bin'));
    } catch {
      // Ignore unreadable nvm dir
    }
  }
  extraDirs.push(
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  );
  const current = String(baseEnv.PATH || '').split(delimiter).filter(Boolean);
  return {
    ...baseEnv,
    PATH: [...new Set([...current, ...extraDirs])].join(delimiter)
  };
}

export function resolveLarkCliBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.LARK_CLI_BIN && existsSync(env.LARK_CLI_BIN)) return env.LARK_CLI_BIN;
  const enhanced = buildEnhancedPath(env);
  for (const dir of String(enhanced.PATH || '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, 'lark-cli');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function runLarkCliCommand(
  binary: string,
  profile: string,
  args: string[],
  timeoutMs = 15000
): Promise<{ ok: boolean; stdout: string; stderr: string; json: Record<string, unknown> | null }> {
  return new Promise(resolve => {
    const fullArgs = profile ? ['--profile', profile, ...args] : args;
    const child = spawn(binary, fullArgs, {
      env: {
        ...buildEnhancedPath(process.env),
        LARK_CLI_NO_PROXY_WARN: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }, timeoutMs);

    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ ok: false, stdout: '', stderr: error.message, json: null });
    });
    child.on('close', code => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8').trim();
      const stderr = Buffer.concat(err).toString('utf8').trim();
      let json: Record<string, unknown> | null = null;
      if (stdout) {
        try {
          json = JSON.parse(stdout) as Record<string, unknown>;
        } catch {
          // Non-JSON stdout
        }
      }
      const ok = code === 0 && (!json || json.ok !== false) && (json?.code === undefined || json.code === 0);
      resolve({ ok, stdout, stderr, json });
    });
  });
}

function normalizeFeishuUuid(idempotencyKey: string): string {
  // Feishu message `uuid` field has a strict 50-char limit
  if (idempotencyKey.length <= 48 && /^[a-zA-Z0-9_-]+$/.test(idempotencyKey)) {
    return idempotencyKey;
  }
  const digest = createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 32);
  return `bh-${digest}`;
}

export class HybridFeishuAdapter implements FeishuChannelAdapter {
  private tenantTokenCache: { token: string; expiresAtMs: number } | null = null;
  private recipientCache: { items: FeishuRecipient[]; fetchedAtMs: number } | null = null;

  constructor(
    private readonly config: FeishuAdapterConfig,
    private readonly settings: SettingRepository
  ) {}

  resolveDriverMode(): FeishuDriverMode {
    if (this.config.mode === 'disabled') return 'disabled';
    if (this.config.mode === 'openapi') return 'openapi';
    if (this.config.mode === 'lark-cli') return 'lark-cli';
    if (this.config.appId && this.config.appSecret) return 'openapi';
    return resolveLarkCliBinary() ? 'lark-cli' : 'disabled';
  }

  async getStatus(): Promise<FeishuChannelStatus> {
    const driver = this.resolveDriverMode();
    if (driver === 'disabled') {
      return {
        driver: 'disabled',
        connected: false,
        appId: this.config.appId,
        botReady: false,
        userReady: false,
        ownerName: '',
        ownerOpenId: '',
        oauthConfigured: Boolean(this.config.appId && this.config.appSecret && this.config.oauthRedirectUri),
        error: '未配置飞书凭据，也未检测到本机 lark-cli'
      };
    }

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary();
      if (!bin) {
        return {
          driver: 'lark-cli',
          connected: false,
          appId: '',
          botReady: false,
          userReady: false,
          ownerName: '',
          ownerOpenId: '',
          oauthConfigured: false,
          error: '未在 PATH 中找到 lark-cli'
        };
      }

      const res = await runLarkCliCommand(bin, this.config.larkCliProfile, ['auth', 'status']);
      const data = res.json ?? {};
      const identities = (data.identities as Record<string, Record<string, unknown>> | undefined) ?? {};
      const botReady = Boolean(identities.bot?.available);
      const userReady = Boolean(identities.user?.available);
      return {
        driver: 'lark-cli',
        connected: res.ok && (botReady || userReady),
        appId: String(data.appId ?? ''),
        botReady,
        userReady,
        ownerName: String(identities.user?.userName ?? ''),
        ownerOpenId: String(identities.user?.openId ?? ''),
        oauthConfigured: false,
        error: res.ok ? '' : res.stderr || res.stdout || 'lark-cli auth status 失败'
      };
    }

    // OpenAPI mode
    const oauth = this.settings.get<StoredFeishuOAuth>(FEISHU_OAUTH_SETTING_KEY);
    const oauthConfigured = Boolean(
      this.config.appId && this.config.appSecret && this.config.oauthRedirectUri
    );
    try {
      await this.getTenantAccessToken();
      const userReady = Boolean(oauth && oauth.refreshExpiresAtMs > Date.now());
      return {
        driver: 'openapi',
        connected: true,
        appId: this.config.appId,
        botReady: true,
        userReady,
        ownerName: oauth?.name ?? '',
        ownerOpenId: oauth?.openId ?? '',
        oauthConfigured,
        error: ''
      };
    } catch (err) {
      return {
        driver: 'openapi',
        connected: false,
        appId: this.config.appId,
        botReady: false,
        userReady: false,
        ownerName: oauth?.name ?? '',
        ownerOpenId: oauth?.openId ?? '',
        oauthConfigured,
        error: err instanceof Error ? err.message : '飞书 OpenAPI 连接失败'
      };
    }
  }

  async searchRecipients(query: string): Promise<FeishuRecipient[]> {
    const driver = this.resolveDriverMode();
    if (driver === 'disabled') return [];

    const now = Date.now();
    if (!this.recipientCache || now - this.recipientCache.fetchedAtMs > 60_000) {
      const fetched =
        driver === 'lark-cli'
          ? await this.fetchRecipientsViaLarkCli()
          : await this.fetchRecipientsViaOpenApi();
      this.recipientCache = { items: fetched, fetchedAtMs: now };
    }

    const q = query.trim().toLowerCase();
    if (!q) {
      const p2p = this.recipientCache.items.filter(item => item.recipientType === 'open_id').slice(0, 15);
      const groups = this.recipientCache.items.filter(item => item.recipientType === 'chat_id').slice(0, 15);
      return [...p2p, ...groups];
    }

    const matched = this.recipientCache.items.filter(
      item =>
        item.name.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.recipientId.toLowerCase().includes(q)
    );

    if (driver === 'lark-cli' && matched.length < 5 && q.length >= 1) {
      const searchedUsers = await this.searchUsersViaLarkCli(query.trim());
      const seen = new Set(matched.map(m => m.recipientId));
      for (const user of searchedUsers) {
        if (!seen.has(user.recipientId)) {
          seen.add(user.recipientId);
          matched.push(user);
        }
      }
    }

    return matched.slice(0, 30);
  }

  async sendMessage(input: SendChannelMessageInput): Promise<SendMessageOutcome> {
    const driver = this.resolveDriverMode();
    if (driver === 'disabled') {
      return {
        ok: false,
        externalMessageId: null,
        errorMessage: '飞书通道未启用：请配置 FEISHU_APP_ID/SECRET 或本机 lark-cli'
      };
    }

    const uuid = normalizeFeishuUuid(input.idempotencyKey);

    if (driver === 'lark-cli') {
      return this.sendViaLarkCli(input, uuid);
    }
    return this.sendViaOpenApi(input, uuid);
  }

  getOAuthAuthorizeUrl(state: string): string | null {
    if (!this.config.appId || !this.config.oauthRedirectUri) return null;
    const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    url.searchParams.set('client_id', this.config.appId);
    url.searchParams.set('redirect_uri', this.config.oauthRedirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set(
      'scope',
      this.config.oauthScopes ||
        'offline_access im:chat:read im:message:readonly im:message.send_as_user im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user'
    );
    return url.toString();
  }

  async exchangeOAuthCode(code: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.config.appId || !this.config.appSecret || !this.config.oauthRedirectUri) {
      return { ok: false, error: '未完整配置 FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_OAUTH_REDIRECT_URI' };
    }

    const res = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: this.config.appId,
        client_secret: this.config.appSecret,
        code,
        redirect_uri: this.config.oauthRedirectUri
      })
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok || !json.access_token) {
      return {
        ok: false,
        error: String(json.error_description || json.msg || `OAuth 换取失败 (${res.status})`)
      };
    }

    const now = Date.now();
    const accessToken = String(json.access_token);
    const refreshToken = String(json.refresh_token || '');
    const expiresInSec = Number(json.expires_in || 7200);
    const refreshExpiresInSec = Number(json.refresh_token_expires_in || 604800);

    let openId = '';
    let name = '';
    try {
      const userRes = await fetch(`${FEISHU_OPENAPI_BASE}/authen/v1/user_info`, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const userJson = (await userRes.json()) as { data?: { open_id?: string; name?: string } };
      openId = userJson.data?.open_id ?? '';
      name = userJson.data?.name ?? '';
    } catch {
      // Optional user profile hydration
    }

    this.settings.set<StoredFeishuOAuth>(FEISHU_OAUTH_SETTING_KEY, {
      accessToken,
      refreshToken,
      expiresAtMs: now + expiresInSec * 1000 - 60_000,
      refreshExpiresAtMs: now + refreshExpiresInSec * 1000 - 60_000,
      openId,
      name
    });
    return { ok: true };
  }

  private async fetchRecipientsViaLarkCli(): Promise<FeishuRecipient[]> {
    const bin = resolveLarkCliBinary();
    if (!bin) return [];

    const recipients: FeishuRecipient[] = [];
    const seen = new Set<string>();

    // Fetch 1-on-1 P2P contacts (human users) and group chats in parallel via official lark-cli shortcuts
    const [p2pRes, groupRes] = await Promise.all([
      runLarkCliCommand(bin, this.config.larkCliProfile, [
        'im',
        '+chat-list',
        '--types=p2p',
        '--as',
        'user',
        '--page-size',
        '80'
      ]),
      runLarkCliCommand(bin, this.config.larkCliProfile, [
        'im',
        '+chat-list',
        '--types=group',
        '--as',
        'user',
        '--page-size',
        '80'
      ])
    ]);

    const p2pChats = (p2pRes.json?.data as { chats?: Array<Record<string, unknown>> } | undefined)
      ?.chats;
    if (p2pRes.ok && Array.isArray(p2pChats)) {
      for (const item of p2pChats) {
        if (item.p2p_target_type !== 'user') continue;
        const openId = String(item.p2p_target_id ?? '');
        const chatId = String(item.chat_id ?? '');
        const name = String(item.name ?? '').trim();
        if (!openId || !name || seen.has(openId)) continue;
        seen.add(openId);
        recipients.push({
          recipientType: 'open_id',
          recipientId: openId,
          chatId: chatId || undefined,
          name,
          subtitle: '1v1 私聊联系人',
          chatType: 'p2p'
        });
      }
    }

    const groupChats = (
      groupRes.json?.data as { chats?: Array<Record<string, unknown>> } | undefined
    )?.chats;
    if (groupRes.ok && Array.isArray(groupChats)) {
      for (const item of groupChats) {
        const chatId = String(item.chat_id ?? '');
        const name = String(item.name ?? '').trim();
        if (!chatId || !name || seen.has(chatId)) continue;
        seen.add(chatId);
        recipients.push({
          recipientType: 'chat_id',
          recipientId: chatId,
          chatId,
          name,
          subtitle: item.external ? '外部群聊' : '飞书群聊',
          chatType: 'group'
        });
      }
    }

    // Fallback to bot group list if user token isn't available
    if (recipients.length === 0) {
      const botRes = await runLarkCliCommand(bin, this.config.larkCliProfile, [
        'im',
        '+chat-list',
        '--as',
        'bot',
        '--page-size',
        '50'
      ]);
      const botChats = (botRes.json?.data as { chats?: Array<Record<string, unknown>> } | undefined)
        ?.chats;
      if (botRes.ok && Array.isArray(botChats)) {
        for (const item of botChats) {
          const chatId = String(item.chat_id ?? '');
          const name = String(item.name ?? '').trim();
          if (!chatId || !name || seen.has(chatId)) continue;
          seen.add(chatId);
          recipients.push({
            recipientType: 'chat_id',
            recipientId: chatId,
            name,
            subtitle: item.external ? '外部群聊' : '机器人所在群',
            chatType: 'group'
          });
        }
      }
    }

    return recipients;
  }

  private async searchUsersViaLarkCli(query: string): Promise<FeishuRecipient[]> {
    const bin = resolveLarkCliBinary();
    if (!bin) return [];
    const res = await runLarkCliCommand(bin, this.config.larkCliProfile, [
      'contact',
      '+search-user',
      '--query',
      query,
      '--as',
      'user'
    ]);
    const items = (res.json?.data as { users?: Array<Record<string, unknown>> } | undefined)?.users;
    if (!res.ok || !Array.isArray(items)) return [];

    const out: FeishuRecipient[] = [];
    for (const user of items) {
      const openId = String(user.open_id ?? '');
      const name = String(user.name ?? '').trim();
      if (!openId || !name) continue;
      out.push({
        recipientType: 'open_id',
        recipientId: openId,
        name,
        subtitle: String(user.department ?? user.email ?? '飞书联系人'),
        chatType: 'user'
      });
    }
    return out;
  }

  private async sendViaLarkCli(
    input: SendChannelMessageInput,
    uuid: string
  ): Promise<SendMessageOutcome> {
    const bin = resolveLarkCliBinary();
    if (!bin) {
      return { ok: false, externalMessageId: null, errorMessage: '本机未找到 lark-cli' };
    }

    const endpoint = input.replyToMessageId
      ? `/open-apis/im/v1/messages/${encodeURIComponent(input.replyToMessageId)}/reply`
      : '/open-apis/im/v1/messages';

    const args = ['api', 'POST', endpoint, '--as', input.sendAs];
    const body: Record<string, unknown> = {
      msg_type: 'text',
      content: JSON.stringify({ text: input.content }),
      uuid
    };

    if (!input.replyToMessageId) {
      args.push('--params', JSON.stringify({ receive_id_type: input.recipientType }));
      body.receive_id = input.recipientId;
    }

    args.push('--data', JSON.stringify(body));

    const res = await runLarkCliCommand(bin, this.config.larkCliProfile, args, 20000);
    if (!res.ok) {
      return {
        ok: false,
        externalMessageId: null,
        errorMessage:
          String(res.json?.msg || res.stderr || res.stdout || '飞书消息发送失败')
      };
    }

    const data = res.json?.data as { message_id?: string } | undefined;
    return {
      ok: true,
      externalMessageId: data?.message_id ?? null,
      errorMessage: null
    };
  }

  private async getTenantAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.tenantTokenCache && this.tenantTokenCache.expiresAtMs > now) {
      return this.tenantTokenCache.token;
    }
    const res = await fetch(`${FEISHU_OPENAPI_BASE}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: this.config.appId,
        app_secret: this.config.appSecret
      })
    });
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    if (!res.ok || json.code !== 0 || !json.tenant_access_token) {
      throw new Error(json.msg || `获取飞书 tenant_access_token 失败 (${res.status})`);
    }
    this.tenantTokenCache = {
      token: json.tenant_access_token,
      expiresAtMs: now + (json.expire ?? 7200) * 1000 - 120_000
    };
    return this.tenantTokenCache.token;
  }

  private async getUserAccessToken(): Promise<string> {
    const stored = this.settings.get<StoredFeishuOAuth>(FEISHU_OAUTH_SETTING_KEY);
    if (!stored) {
      throw new Error('尚未完成飞书个人 OAuth 授权，请在设置中点击飞书扫码授权或切换为机器人身份发送');
    }
    const now = Date.now();
    if (stored.expiresAtMs > now) {
      return stored.accessToken;
    }
    if (!stored.refreshToken || stored.refreshExpiresAtMs <= now) {
      throw new Error('飞书个人授权已过期，请在设置中重新扫码授权');
    }

    const res = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        client_id: this.config.appId,
        client_secret: this.config.appSecret,
        refresh_token: stored.refreshToken
      })
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok || !json.access_token) {
      throw new Error(String(json.error_description || json.msg || '刷新飞书用户 Token 失败'));
    }

    const refreshed: StoredFeishuOAuth = {
      ...stored,
      accessToken: String(json.access_token),
      refreshToken: String(json.refresh_token || stored.refreshToken),
      expiresAtMs: now + Number(json.expires_in || 7200) * 1000 - 60_000,
      refreshExpiresAtMs: now + Number(json.refresh_token_expires_in || 604800) * 1000 - 60_000
    };
    this.settings.set(FEISHU_OAUTH_SETTING_KEY, refreshed);
    return refreshed.accessToken;
  }

  private async fetchRecipientsViaOpenApi(): Promise<FeishuRecipient[]> {
    let token: string;
    try {
      token = await this.getUserAccessToken();
    } catch {
      token = await this.getTenantAccessToken();
    }

    const res = await fetch(`${FEISHU_OPENAPI_BASE}/im/v1/chats?page_size=50`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const json = (await res.json()) as {
      code?: number;
      data?: { items?: Array<{ chat_id?: string; name?: string; external?: boolean }> };
    };
    if (!res.ok || json.code !== 0 || !Array.isArray(json.data?.items)) return [];

    return json.data.items
      .filter(item => item.chat_id && item.name)
      .map(item => ({
        recipientType: 'chat_id' as const,
        recipientId: item.chat_id!,
        chatId: item.chat_id!,
        name: item.name!,
        subtitle: item.external ? '外部群聊' : '飞书群聊',
        chatType: 'group' as const
      }));
  }

  async listChatMessages(params: ListChatMessagesParams): Promise<IncomingFeishuMessage[]> {
    const driver = this.resolveDriverMode();
    if (driver === 'disabled') return [];
    if (driver === 'lark-cli') {
      return this.listChatMessagesViaLarkCli(params);
    }
    return this.listChatMessagesViaOpenApi(params);
  }

  async listAvailableDocs(query = ''): Promise<DiscoveredFeishuDoc[]> {
    const driver = this.resolveDriverMode();
    if (driver === 'disabled') return [];
    if (driver === 'lark-cli') {
      return this.listAvailableDocsViaLarkCli(query);
    }
    return this.listAvailableDocsViaOpenApi(query);
  }

  async fetchDocumentContent(docRef: string): Promise<FetchedFeishuDoc> {
    const driver = this.resolveDriverMode();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用，无法拉取云文档');
    }
    if (driver === 'lark-cli') {
      return this.fetchDocumentViaLarkCli(docRef);
    }
    return this.fetchDocumentViaOpenApi(docRef);
  }

  private async listChatMessagesViaLarkCli(
    params: ListChatMessagesParams
  ): Promise<IncomingFeishuMessage[]> {
    const bin = resolveLarkCliBinary();
    if (!bin) return [];

    const pageSize = String(Math.min(Math.max(params.limit ?? 30, 1), 50));
    const useUserTarget =
      params.recipientType === 'open_id' &&
      params.recipientId &&
      (!params.chatId || !params.chatId.startsWith('oc_'));

    const baseArgs = ['im', '+chat-messages-list', '--no-reactions', '--order', 'desc', '--page-size', pageSize];
    if (useUserTarget) {
      baseArgs.push('--user-id', params.recipientId!);
    } else {
      baseArgs.push('--chat-id', params.chatId);
    }
    if (params.sinceIso) {
      baseArgs.push('--start', params.sinceIso);
    }

    let res = await runLarkCliCommand(bin, this.config.larkCliProfile, [...baseArgs, '--as', 'user'], 25000);
    if (!res.ok && !useUserTarget) {
      res = await runLarkCliCommand(bin, this.config.larkCliProfile, [...baseArgs, '--as', 'bot'], 25000);
    }
    if (!res.ok) {
      const errMsg = String(
        (res.json?.error as Record<string, unknown> | undefined)?.message ||
          res.json?.msg ||
          res.stderr ||
          res.stdout ||
          '拉取飞书消息失败'
      );
      throw new Error(errMsg);
    }

    const data = res.json?.data as
      | { chat_id?: string; messages?: Array<Record<string, unknown>> }
      | undefined;
    const rawList = Array.isArray(data?.messages) ? data.messages : [];
    const resolvedChatId = String(data?.chat_id || params.chatId);

    const out: IncomingFeishuMessage[] = [];
    for (const item of rawList) {
      if (item.deleted === true) continue;
      const id = String(item.message_id ?? '');
      if (!id) continue;

      const msgType = String(item.msg_type ?? 'text');
      const rawMentions = Array.isArray(item.mentions)
        ? (item.mentions as Array<{ key?: string; id?: unknown; name?: string }>)
        : [];
      const mentions = extractFeishuMentions(rawMentions);
      const content = renderFeishuMessageContent(msgType, item.content, rawMentions);
      if (!content) continue;

      const senderObj = (item.sender as Record<string, unknown> | undefined) ?? {};
      const senderId = String(senderObj.id ?? senderObj.open_id ?? '');
      const senderName = String(senderObj.name ?? senderObj.sender_name ?? '').trim();
      const senderType: 'user' | 'bot' =
        String(senderObj.sender_type ?? 'user') === 'app' ||
        String(senderObj.sender_type ?? 'user') === 'bot'
          ? 'bot'
          : 'user';

      out.push({
        id,
        chatId: resolvedChatId,
        chatName: params.chatName,
        chatType: params.chatType ?? 'group',
        senderId,
        senderName,
        senderType,
        msgType,
        content,
        mentions,
        replyToMessageId: item.parent_id ? String(item.parent_id) : null,
        threadId: item.thread_id ? String(item.thread_id) : null,
        appLink: String(item.message_app_link || buildFeishuChatAppLink(resolvedChatId)),
        sentAt: normalizeFeishuTimestamp(item.create_time)
      });
    }

    return out;
  }

  private async listChatMessagesViaOpenApi(
    params: ListChatMessagesParams
  ): Promise<IncomingFeishuMessage[]> {
    let token: string;
    try {
      token = await this.getUserAccessToken();
    } catch {
      token = await this.getTenantAccessToken();
    }

    const url = new URL(`${FEISHU_OPENAPI_BASE}/im/v1/messages`);
    url.searchParams.set('container_id_type', 'chat');
    url.searchParams.set('container_id', params.chatId);
    url.searchParams.set('sort_type', 'ByCreateTimeDesc');
    url.searchParams.set('page_size', String(Math.min(Math.max(params.limit ?? 30, 1), 50)));
    if (params.sinceIso) {
      const startSec = Math.floor(Date.parse(params.sinceIso) / 1000);
      if (Number.isFinite(startSec) && startSec > 0) {
        url.searchParams.set('start_time', String(startSec));
      }
    }

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: { items?: Array<Record<string, unknown>> };
    };
    if (!res.ok || json.code !== 0) {
      throw new Error(json.msg || `飞书拉取消息失败 (${res.status})`);
    }

    const items = Array.isArray(json.data?.items) ? json.data.items : [];
    const out: IncomingFeishuMessage[] = [];

    for (const item of items) {
      if (item.deleted === true) continue;
      const id = String(item.message_id ?? '');
      if (!id) continue;

      const msgType = String(item.msg_type ?? 'text');
      const rawMentions = Array.isArray(item.mentions)
        ? (item.mentions as Array<{ key?: string; id?: unknown; name?: string }>)
        : [];
      const mentions = extractFeishuMentions(rawMentions);
      const bodyObj = (item.body as Record<string, unknown> | undefined) ?? {};
      const content = renderFeishuMessageContent(msgType, bodyObj.content, rawMentions);
      if (!content) continue;

      const senderObj = (item.sender as Record<string, unknown> | undefined) ?? {};
      const senderId = String(senderObj.id ?? '');
      const senderType: 'user' | 'bot' =
        String(senderObj.sender_type ?? 'user') === 'app' ||
        String(senderObj.sender_type ?? 'user') === 'bot'
          ? 'bot'
          : 'user';

      out.push({
        id,
        chatId: String(item.chat_id || params.chatId),
        chatName: params.chatName,
        chatType: params.chatType ?? 'group',
        senderId,
        senderName: String(senderObj.sender_name ?? '').trim(),
        senderType,
        msgType,
        content,
        mentions,
        replyToMessageId: item.parent_id ? String(item.parent_id) : null,
        threadId: item.thread_id ? String(item.thread_id) : null,
        appLink: buildFeishuChatAppLink(String(item.chat_id || params.chatId)),
        sentAt: normalizeFeishuTimestamp(item.create_time)
      });
    }

    return out;
  }

  private async listAvailableDocsViaLarkCli(query: string): Promise<DiscoveredFeishuDoc[]> {
    const bin = resolveLarkCliBinary();
    if (!bin) return [];

    const trimmed = query.trim();
    const out: DiscoveredFeishuDoc[] = [];
    const seen = new Set<string>();

    if (trimmed) {
      const searchRes = await runLarkCliCommand(
        bin,
        this.config.larkCliProfile,
        ['docs', '+search', '--query', trimmed, '--as', 'user', '--page-size', '20'],
        20000
      );
      const entities = this.extractCliDocItems(searchRes.json);
      for (const item of entities) {
        if (!seen.has(item.docToken)) {
          seen.add(item.docToken);
          out.push(item);
        }
      }
      if (out.length > 0) return out;
    }

    const driveRes = await runLarkCliCommand(
      bin,
      this.config.larkCliProfile,
      ['drive', 'files', 'list', '--as', 'user', '--params', JSON.stringify({ page_size: 40 })],
      20000
    );
    const driveItems = this.extractCliDocItems(driveRes.json);
    for (const item of driveItems) {
      if (trimmed && !item.title.toLowerCase().includes(trimmed.toLowerCase())) continue;
      if (!seen.has(item.docToken)) {
        seen.add(item.docToken);
        out.push(item);
      }
    }
    return out;
  }

  private extractCliDocItems(json: Record<string, unknown> | null): DiscoveredFeishuDoc[] {
    if (!json) return [];
    const data = (json.data as Record<string, unknown> | undefined) ?? {};
    const candidates = [
      data.files,
      data.items,
      data.docs_entities,
      data.results,
      data.nodes
    ].find(Array.isArray) as Array<Record<string, unknown>> | undefined;

    if (!candidates) return [];
    const out: DiscoveredFeishuDoc[] = [];
    for (const item of candidates) {
      const typeRaw = String(item.type ?? item.docs_type ?? item.obj_type ?? 'docx').toLowerCase();
      if (typeRaw === 'folder') continue;
      const docToken = String(item.token ?? item.docs_token ?? item.obj_token ?? item.node_token ?? '').trim();
      const title = String(item.name ?? item.title ?? '').trim();
      if (!docToken || !title) continue;
      out.push({
        docToken,
        docType: normalizeFeishuDocType(typeRaw),
        title,
        url: String(item.url ?? ''),
        ownerName: String(item.owner_name ?? ''),
        remoteUpdatedAt: item.modified_time
          ? normalizeFeishuTimestamp(item.modified_time)
          : item.update_time
            ? normalizeFeishuTimestamp(item.update_time)
            : null
      });
    }
    return out;
  }

  private async listAvailableDocsViaOpenApi(query: string): Promise<DiscoveredFeishuDoc[]> {
    let token: string;
    try {
      token = await this.getUserAccessToken();
    } catch {
      token = await this.getTenantAccessToken();
    }

    const trimmed = query.trim();
    const out: DiscoveredFeishuDoc[] = [];
    const seen = new Set<string>();

    if (trimmed) {
      try {
        const searchRes = await fetch(`${FEISHU_OPENAPI_BASE}/suite/docs-api/search/object`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            search_key: trimmed,
            count: 20,
            offset: 0
          })
        });
        const searchJson = (await searchRes.json()) as {
          code?: number;
          data?: { docs_entities?: Array<Record<string, unknown>> };
        };
        if (searchRes.ok && searchJson.code === 0 && Array.isArray(searchJson.data?.docs_entities)) {
          for (const entity of searchJson.data.docs_entities) {
            const docToken = String(entity.docs_token ?? '').trim();
            const title = String(entity.title ?? '').trim();
            if (!docToken || !title || seen.has(docToken)) continue;
            seen.add(docToken);
            out.push({
              docToken,
              docType: normalizeFeishuDocType(entity.docs_type),
              title,
              url: String(entity.url ?? ''),
              ownerName: String(entity.owner_id ?? ''),
              remoteUpdatedAt: null
            });
          }
        }
      } catch {
        // Fall back to Drive list
      }
      if (out.length > 0) return out;
    }

    const driveRes = await fetch(`${FEISHU_OPENAPI_BASE}/drive/v1/files?page_size=50`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const driveJson = (await driveRes.json()) as {
      code?: number;
      data?: { files?: Array<Record<string, unknown>> };
    };
    if (!driveRes.ok || driveJson.code !== 0 || !Array.isArray(driveJson.data?.files)) {
      return out;
    }

    for (const file of driveJson.data.files) {
      const typeRaw = String(file.type ?? '').toLowerCase();
      if (typeRaw === 'folder') continue;
      const docToken = String(file.token ?? '').trim();
      const title = String(file.name ?? '').trim();
      if (!docToken || !title || seen.has(docToken)) continue;
      if (trimmed && !title.toLowerCase().includes(trimmed.toLowerCase())) continue;
      seen.add(docToken);
      out.push({
        docToken,
        docType: normalizeFeishuDocType(typeRaw),
        title,
        url: String(file.url ?? ''),
        ownerName: '',
        remoteUpdatedAt: file.modified_time ? normalizeFeishuTimestamp(file.modified_time) : null
      });
    }
    return out;
  }

  private async fetchDocumentViaLarkCli(docRef: string): Promise<FetchedFeishuDoc> {
    const bin = resolveLarkCliBinary();
    if (!bin) throw new Error('本机未找到 lark-cli');

    const parsedRef = parseFeishuDocRef(docRef);
    const args = ['docs', '+fetch', '--doc', docRef.trim(), '--doc-format', 'markdown'];

    let res = await runLarkCliCommand(bin, this.config.larkCliProfile, [...args, '--as', 'user'], 30000);
    if (!res.ok) {
      res = await runLarkCliCommand(bin, this.config.larkCliProfile, [...args, '--as', 'bot'], 30000);
    }
    if (!res.ok) {
      const errMsg = String(
        (res.json?.error as Record<string, unknown> | undefined)?.message ||
          res.json?.msg ||
          res.stderr ||
          res.stdout ||
          '拉取飞书文档失败（请检查是否具备文档只读权限）'
      );
      throw new Error(errMsg);
    }

    const docObj =
      ((res.json?.data as Record<string, unknown> | undefined)?.document as
        | Record<string, unknown>
        | undefined) ??
      (res.json?.data as Record<string, unknown> | undefined) ??
      {};

    const contentMarkdown = String(docObj.content ?? docObj.markdown ?? '').trim();
    const docToken = String(docObj.document_id ?? docObj.obj_token ?? parsedRef.docToken);
    const title =
      String(docObj.title ?? '').trim() ||
      inferMarkdownTitle(contentMarkdown, `飞书文档 ${docToken.slice(0, 8)}`);

    return {
      docToken,
      docType: parsedRef.docType,
      title,
      url: String(docObj.url ?? parsedRef.canonicalUrl ?? ''),
      ownerName: String(docObj.owner_name ?? ''),
      revisionId: docObj.revision_id != null ? String(docObj.revision_id) : null,
      remoteUpdatedAt: docObj.update_time ? normalizeFeishuTimestamp(docObj.update_time) : null,
      contentMarkdown
    };
  }

  private async fetchDocumentViaOpenApi(docRef: string): Promise<FetchedFeishuDoc> {
    let token: string;
    try {
      token = await this.getUserAccessToken();
    } catch {
      token = await this.getTenantAccessToken();
    }

    const parsedRef = parseFeishuDocRef(docRef);
    let targetDocId = parsedRef.docToken;
    let docType = parsedRef.docType;
    let title = '';
    let remoteUpdatedAt: string | null = null;

    // Unwrap wiki node token to underlying docx obj_token
    if (docType === 'wiki') {
      const nodeRes = await fetch(
        `${FEISHU_OPENAPI_BASE}/wiki/v2/spaces/get_node?token=${encodeURIComponent(targetDocId)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const nodeJson = (await nodeRes.json()) as {
        code?: number;
        msg?: string;
        data?: {
          node?: {
            obj_token?: string;
            obj_type?: string;
            title?: string;
            obj_edit_time?: string;
          };
        };
      };
      if (!nodeRes.ok || nodeJson.code !== 0 || !nodeJson.data?.node?.obj_token) {
        throw new Error(nodeJson.msg || `读取飞书知识库节点失败 (${nodeRes.status})`);
      }
      targetDocId = nodeJson.data.node.obj_token;
      docType = normalizeFeishuDocType(nodeJson.data.node.obj_type || 'docx');
      title = nodeJson.data.node.title || '';
      if (nodeJson.data.node.obj_edit_time) {
        remoteUpdatedAt = normalizeFeishuTimestamp(nodeJson.data.node.obj_edit_time);
      }
    }

    const [metaRes, contentRes] = await Promise.all([
      fetch(`${FEISHU_OPENAPI_BASE}/docx/v1/documents/${encodeURIComponent(targetDocId)}`, {
        headers: { Authorization: `Bearer ${token}` }
      }),
      fetch(
        `${FEISHU_OPENAPI_BASE}/docx/v1/documents/${encodeURIComponent(targetDocId)}/raw_content`,
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      )
    ]);

    const metaJson = (await metaRes.json()) as {
      code?: number;
      msg?: string;
      data?: { document?: { document_id?: string; revision_id?: number; title?: string } };
    };
    const contentJson = (await contentRes.json()) as {
      code?: number;
      msg?: string;
      data?: { content?: string };
    };

    if (!contentRes.ok || contentJson.code !== 0) {
      throw new Error(
        contentJson.msg ||
          metaJson.msg ||
          `读取飞书文档内容失败 (${contentRes.status})，请确认已开通 docx:document:readonly 权限`
      );
    }

    const contentMarkdown = String(contentJson.data?.content ?? '').trim();
    const resolvedTitle =
      metaJson.data?.document?.title?.trim() ||
      title ||
      inferMarkdownTitle(contentMarkdown, `飞书文档 ${targetDocId.slice(0, 8)}`);

    return {
      docToken: parsedRef.docType === 'wiki' ? parsedRef.docToken : targetDocId,
      docType: parsedRef.docType,
      title: resolvedTitle,
      url: parsedRef.canonicalUrl || `https://feishu.cn/docx/${targetDocId}`,
      ownerName: '',
      revisionId:
        metaJson.data?.document?.revision_id != null
          ? String(metaJson.data.document.revision_id)
          : null,
      remoteUpdatedAt,
      contentMarkdown
    };
  }

  private async sendViaOpenApi(
    input: SendChannelMessageInput,
    uuid: string
  ): Promise<SendMessageOutcome> {
    try {
      const token =
        input.sendAs === 'user'
          ? await this.getUserAccessToken()
          : await this.getTenantAccessToken();

      const url = input.replyToMessageId
        ? `${FEISHU_OPENAPI_BASE}/im/v1/messages/${encodeURIComponent(input.replyToMessageId)}/reply`
        : `${FEISHU_OPENAPI_BASE}/im/v1/messages?receive_id_type=${encodeURIComponent(input.recipientType)}`;

      const body: Record<string, unknown> = {
        msg_type: 'text',
        content: JSON.stringify({ text: input.content }),
        uuid
      };
      if (!input.replyToMessageId) {
        body.receive_id = input.recipientId;
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });
      const json = (await res.json()) as {
        code?: number;
        msg?: string;
        data?: { message_id?: string };
      };

      if (!res.ok || json.code !== 0) {
        return {
          ok: false,
          externalMessageId: null,
          errorMessage: json.msg || `飞书 OpenAPI 返回错误 (${res.status})`
        };
      }

      return {
        ok: true,
        externalMessageId: json.data?.message_id ?? null,
        errorMessage: null
      };
    } catch (err) {
      return {
        ok: false,
        externalMessageId: null,
        errorMessage: err instanceof Error ? err.message : '飞书发送异常'
      };
    }
  }
}
