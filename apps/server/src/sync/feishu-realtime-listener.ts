import { spawn, type ChildProcess } from 'node:child_process';
import * as Lark from '@larksuiteoapi/node-sdk';
import type { FeishuDriverMode, FeishuRealtimeState } from '@brain-hub/protocol';
import type { IncomingFeishuMessage } from '../channels/channel-adapter.js';
import {
  buildEnhancedPath,
  resolveLarkCliBinary,
  type FeishuAdapterConfig
} from '../channels/feishu-adapter.js';
import {
  buildFeishuChatAppLink,
  extractFeishuMentions,
  normalizeFeishuTimestamp,
  renderFeishuMessageContent
} from '../channels/feishu-payload-parser.js';

export interface RealtimeListenerCallbacks {
  onMessage(message: IncomingFeishuMessage): void | Promise<void>;
  onStateChange(state: FeishuRealtimeState, errorMessage?: string): void;
}

export class FeishuRealtimeListener {
  private state: FeishuRealtimeState = 'stopped';
  private lastError = '';
  private activeDriver: FeishuDriverMode | null = null;
  private wsClient: Lark.WSClient | null = null;
  private cliProcess: ChildProcess | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = true;

  constructor(
    private readonly config: FeishuAdapterConfig,
    private readonly resolveDriver: () => FeishuDriverMode,
    private readonly callbacks: RealtimeListenerCallbacks
  ) {}

  getState(): { state: FeishuRealtimeState; error: string } {
    return { state: this.state, error: this.lastError };
  }

  private setState(state: FeishuRealtimeState, error = ''): void {
    this.state = state;
    this.lastError = error;
    this.callbacks.onStateChange(state, error);
  }

  start(): void {
    if (!this.stopped) return;
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      this.setState('error', '飞书通道未启用，无法开启实时事件监听');
      return;
    }

    this.stopped = false;
    this.activeDriver = driver;
    this.reconnectAttempts = 0;

    if (driver === 'openapi') {
      this.startOpenApiWs();
    } else {
      this.startLarkCliConsumer();
    }
  }

  stop(): void {
    this.stopped = true;
    this.activeDriver = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.wsClient) {
      try {
        this.wsClient.close({ force: true });
      } catch {
        // Ignore shutdown errors
      }
      this.wsClient = null;
    }

    if (this.cliProcess) {
      const proc = this.cliProcess;
      this.cliProcess = null;
      try {
        // Graceful shutdown per lark-event contract (never kill -9)
        proc.stdin?.end();
        proc.kill('SIGTERM');
      } catch {
        // Ignore already-exited subprocess
      }
    }

    this.setState('stopped', '');
  }

  private startOpenApiWs(): void {
    if (!this.config.appId || !this.config.appSecret) {
      this.setState('error', '缺少 FEISHU_APP_ID / FEISHU_APP_SECRET，无法建立飞书事件长连接');
      return;
    }

    this.setState('connecting', '');

    const eventDispatcher = new Lark.EventDispatcher({}).register({
      'im.message.receive_v1': async (data: unknown) => {
        const msg = this.parseOpenApiReceiveEvent(data);
        if (msg) {
          await Promise.resolve(this.callbacks.onMessage(msg));
        }
      }
    });

    const client = new Lark.WSClient({
      appId: this.config.appId,
      appSecret: this.config.appSecret,
      loggerLevel: Lark.LoggerLevel.error,
      autoReconnect: true,
      handshakeTimeoutMs: 15_000,
      onReady: () => {
        if (!this.stopped) this.setState('connected', '');
      },
      onReconnecting: () => {
        if (!this.stopped) this.setState('reconnecting', '');
      },
      onReconnected: () => {
        if (!this.stopped) this.setState('connected', '');
      },
      onError: err => {
        if (!this.stopped) {
          this.setState('error', err?.message || '飞书事件长连接异常');
        }
      }
    });

    this.wsClient = client;
    void client.start({ eventDispatcher }).catch(err => {
      if (!this.stopped) {
        this.setState('error', err instanceof Error ? err.message : '启动飞书长连接失败');
      }
    });
  }

  private startLarkCliConsumer(): void {
    const bin = resolveLarkCliBinary();
    if (!bin) {
      this.setState('error', '本机未找到 lark-cli，无法启动实时事件消费');
      return;
    }

    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting', '');

    const args: string[] = [];
    if (this.config.larkCliProfile) {
      args.push('--profile', this.config.larkCliProfile);
    }
    args.push('event', 'consume', 'im.message.receive_v1', '--as', 'bot');

    // Keep stdin open as a pipe so unbounded `event consume` stays alive until stop()
    const child = spawn(bin, args, {
      env: {
        ...buildEnhancedPath(process.env),
        LARK_CLI_NO_PROXY_WARN: '1'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.cliProcess = child;

    let stdoutBuffer = '';
    let stderrErrorMsg = '';

    child.stdout?.on('data', chunk => {
      stdoutBuffer += chunk.toString('utf8');
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx >= 0) {
        const line = stdoutBuffer.slice(0, newlineIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        if (line) {
          this.handleCliEventLine(line);
        }
        newlineIdx = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr?.on('data', chunk => {
      const text = chunk.toString('utf8');
      for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.includes('[event] ready')) {
          this.reconnectAttempts = 0;
          if (!this.stopped) this.setState('connected', '');
          continue;
        }
        if (line.startsWith('{')) {
          try {
            const parsed = JSON.parse(line) as {
              ok?: boolean;
              error?: { message?: string; hint?: string; subtype?: string };
            };
            if (parsed.ok === false && parsed.error?.message) {
              stderrErrorMsg = parsed.error.hint
                ? `${parsed.error.message} (${parsed.error.hint})`
                : parsed.error.message;
            }
          } catch {
            // Non-JSON diagnostic line
          }
        }
      }
    });

    child.on('error', err => {
      if (this.cliProcess === child) this.cliProcess = null;
      if (!this.stopped) {
        this.setState('error', err.message);
        this.scheduleCliReconnect();
      }
    });

    child.on('close', code => {
      if (this.cliProcess === child) this.cliProcess = null;
      if (this.stopped) return;

      // Exit code 2 or 3 indicates permanent config/auth/scope error — do not tight-loop retry
      if (code === 2 || code === 3) {
        this.setState(
          'error',
          stderrErrorMsg || `lark-cli event consume 退出 (code=${code})，请检查应用事件订阅权限`
        );
        return;
      }

      this.setState(
        'reconnecting',
        stderrErrorMsg || `事件连接断开 (code=${code ?? 'null'})，准备重连`
      );
      this.scheduleCliReconnect();
    });
  }

  private scheduleCliReconnect(): void {
    if (this.stopped || this.activeDriver !== 'lark-cli') return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectAttempts += 1;
    const delayMs = Math.min(3000 * Math.pow(2, this.reconnectAttempts - 1), 60_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && this.activeDriver === 'lark-cli') {
        this.startLarkCliConsumer();
      }
    }, delayMs);
  }

  private handleCliEventLine(line: string): void {
    try {
      const payload = JSON.parse(line) as Record<string, unknown>;
      const id = String(payload.message_id ?? payload.id ?? '');
      const chatId = String(payload.chat_id ?? '');
      if (!id || !chatId) return;

      const msgType = String(payload.message_type ?? payload.msg_type ?? 'text');
      const rawMentions = Array.isArray(payload.mentions)
        ? (payload.mentions as Array<{ key?: string; id?: unknown; name?: string }>)
        : [];
      const mentions = extractFeishuMentions(rawMentions);
      const content = renderFeishuMessageContent(msgType, payload.content, rawMentions);
      if (!content) return;

      const chatTypeRaw = String(payload.chat_type ?? 'group');
      const chatType: 'p2p' | 'group' = chatTypeRaw === 'p2p' ? 'p2p' : 'group';
      const senderType: 'user' | 'bot' = String(payload.sender_type ?? 'user') === 'bot' ? 'bot' : 'user';

      const msg: IncomingFeishuMessage = {
        id,
        chatId,
        chatType,
        senderId: String(payload.sender_id ?? ''),
        senderName: String(payload.sender_name ?? '').trim(),
        senderType,
        msgType,
        content,
        mentions,
        replyToMessageId: payload.reply_to ? String(payload.reply_to) : null,
        threadId: payload.thread_id ? String(payload.thread_id) : null,
        appLink: buildFeishuChatAppLink(chatId),
        sentAt: normalizeFeishuTimestamp(payload.create_time ?? payload.timestamp)
      };

      void Promise.resolve(this.callbacks.onMessage(msg));
    } catch {
      // Ignore malformed NDJSON line
    }
  }

  private parseOpenApiReceiveEvent(raw: unknown): IncomingFeishuMessage | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const message = (obj.message as Record<string, unknown> | undefined) ?? obj;
    const sender = (obj.sender as Record<string, unknown> | undefined) ?? {};

    const id = String(message.message_id ?? '');
    const chatId = String(message.chat_id ?? '');
    if (!id || !chatId) return null;

    const msgType = String(message.message_type ?? message.msg_type ?? 'text');
    const rawMentions = Array.isArray(message.mentions)
      ? (message.mentions as Array<{ key?: string; id?: unknown; name?: string }>)
      : [];
    const mentions = extractFeishuMentions(rawMentions);
    const content = renderFeishuMessageContent(msgType, message.content, rawMentions);
    if (!content) return null;

    const senderIdObj = (sender.sender_id as Record<string, unknown> | undefined) ?? {};
    const senderId = String(senderIdObj.open_id ?? senderIdObj.user_id ?? '');
    const senderType: 'user' | 'bot' =
      String(sender.sender_type ?? 'user') === 'app' ||
      String(sender.sender_type ?? 'user') === 'bot'
        ? 'bot'
        : 'user';

    const chatType: 'p2p' | 'group' = String(message.chat_type ?? 'group') === 'p2p' ? 'p2p' : 'group';

    return {
      id,
      chatId,
      chatType,
      senderId,
      senderName: '',
      senderType,
      msgType,
      content,
      mentions,
      replyToMessageId: message.parent_id ? String(message.parent_id) : null,
      threadId: message.thread_id ? String(message.thread_id) : null,
      appLink: buildFeishuChatAppLink(chatId),
      sentAt: normalizeFeishuTimestamp(message.create_time)
    };
  }
}
