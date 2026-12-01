import {
  CreateTaskInputSchema,
  TaskPrioritySchema,
  type CreateTaskInput,
  type FeishuAutoExtractMode,
  type FeishuMessageRecord,
  type TaskPriority,
  type TriggerInput
} from '@brain-hub/protocol';
import { parseDirectTaskCommand } from '../executors/task-command-parser.js';

export interface AiPromptExecutor {
  hasAvailableEngine(): boolean;
  runStandalonePrompt(params: {
    title: string;
    prompt: string;
  }): Promise<{ ok: boolean; engine: string; replyText: string; errorMessage: string | null }>;
}

export interface TaskExtractionOutcome {
  status: 'extracted' | 'skipped' | 'ignored';
  taskInput: CreateTaskInput | null;
  reason: string;
}

const NOISE_ONLY_PATTERN =
  /^(?:收到|好的|好哒|好嘞|嗯+|哦+|ok|okay|copy|got it|thanks|thx|谢谢|感谢|辛苦|辛苦了|哈哈+|嘿嘿+|666+|1|👍|👌|🙏|🎉|✅|\+1|没问题|可以|行|知道了|了解|明白|已阅|稍等|来了|马上)[\s!！。.，,~～?？]*$/i;

const MEDIA_PLACEHOLDER_PATTERN = /^\[(?:图片|表情包|语音消息|视频消息|分享群聊)\]$/;

const ACTION_SIGNAL_PATTERNS = [
  /(?:麻烦|帮忙|请|劳烦|需要你|帮我|帮我看|帮看|帮查|帮改|帮修)/,
  /(?:看一下|看下|查一下|查下|处理一下|处理下|跟进一下|跟进下|确认一下|确认下|改一下|修一下|测一下|发一下|同步一下|整理一下|安排一下|对一下|沟通一下)/,
  /(?:修复|上线|部署|发布|评审|review|排查|调研|对接|联调|提交|更新|补充|核对|导出|配置|开通|申请)/i,
  /(?:截止|deadline|ddl|今天内|明天前|下班前|本周内|尽快|紧急|加急|待办|todo|任务)/i,
  /(?:please|can you|could you|help me|need you to|follow up|fix|deploy|check)/i
];

const URGENT_PATTERN = /(?:紧急|加急|立刻|马上|线上故障|p0|urgent|asap|崩了|报错了)/i;
const HIGH_PATTERN = /(?:今天内|今天|下班前|尽快|ddl|deadline|明天前|重要|高优|p1)/i;

function cleanMessageForTitle(content: string): string {
  const withoutMentions = content.replace(/@[^\s@]+/g, ' ').replace(/\s+/g, ' ').trim();
  const firstLine = withoutMentions.split('\n')[0]?.trim() ?? withoutMentions;
  const trimmed = firstLine.replace(/^(?:麻烦|帮忙|请|劳烦|帮我|你好|hi|hello)[，,、\s]*/i, '').trim();
  const base = trimmed || withoutMentions || '飞书待办任务';
  return base.length > 72 ? `${base.slice(0, 70)}…` : base;
}

function inferPriority(content: string): TaskPriority {
  if (URGENT_PATTERN.test(content)) return 'urgent';
  if (HIGH_PATTERN.test(content)) return 'high';
  return 'medium';
}

export function buildFeishuReplyTrigger(
  msg: FeishuMessageRecord,
  enabled: boolean
): TriggerInput[] {
  if (!enabled) return [];

  const isP2pWithSender = msg.chatType === 'p2p' && Boolean(msg.senderId);
  const recipientType = isP2pWithSender ? 'open_id' : 'chat_id';
  const recipientId = isP2pWithSender ? msg.senderId : msg.chatId;
  const recipientName =
    (isP2pWithSender ? msg.senderName : msg.chatName) ||
    msg.senderName ||
    msg.chatName ||
    recipientId;

  if (!recipientId) return [];

  return [
    {
      enabled: true,
      executionMode: 'confirm',
      config: {
        kind: 'notify_feishu',
        recipientType,
        recipientId,
        recipientName,
        sendAs: 'user',
        replyToMessageId: msg.id,
        messageTemplate: `已完成：{{task.title}}\n（原消息来自 ${msg.senderName || '飞书'}）`
      }
    }
  ];
}

export function buildManualTaskFromMessage(
  msg: FeishuMessageRecord,
  autoBindReplyTrigger: boolean
): CreateTaskInput {
  const sourceActor = msg.senderName || msg.chatName || '飞书消息';
  const title = cleanMessageForTitle(msg.content);
  const descriptionParts = [
    `来源：${msg.chatType === 'p2p' ? '飞书私聊' : `飞书群「${msg.chatName || msg.chatId}」`} / ${msg.senderName || msg.senderId || '未知发送人'}`,
    `发送时间：${msg.sentAt}`,
    '',
    msg.content
  ];
  if (msg.appLink) {
    descriptionParts.push('', `原消息链接：${msg.appLink}`);
  }

  return CreateTaskInputSchema.parse({
    title,
    description: descriptionParts.join('\n'),
    status: 'planned',
    priority: inferPriority(msg.content),
    tags: ['飞书'],
    source: 'feishu',
    sourceRef: msg.id,
    sourceLabel: `飞书 · ${sourceActor}`,
    triggers: buildFeishuReplyTrigger(msg, autoBindReplyTrigger)
  });
}

export class FeishuTaskExtractor {
  constructor(private readonly aiExecutor?: AiPromptExecutor) {}

  async evaluateMessage(
    msg: FeishuMessageRecord,
    options: {
      ownerOpenId: string;
      ownerName: string;
      mode: FeishuAutoExtractMode;
      autoBindReplyTrigger: boolean;
      ignoreSelfMessages: boolean;
    }
  ): Promise<TaskExtractionOutcome> {
    const content = msg.content.trim();
    if (!content || MEDIA_PLACEHOLDER_PATTERN.test(content)) {
      return { status: 'ignored', taskInput: null, reason: '非文本或空消息' };
    }

    // 1. Explicit slash command always creates a task immediately (even if sent by owner to self/bot)
    const strippedForCommand = content.replace(/^(?:@[^\s@]+\s*)+/, '').trim();
    const directCommand = parseDirectTaskCommand(strippedForCommand);
    if (directCommand) {
      const taskInput = CreateTaskInputSchema.parse({
        ...directCommand,
        source: 'feishu',
        sourceRef: msg.id,
        sourceLabel: `飞书指令 · ${msg.senderName || msg.chatName || '飞书'}`,
        description: directCommand.description
          ? `${directCommand.description}${msg.appLink ? `\n\n原消息链接：${msg.appLink}` : ''}`
          : msg.appLink
            ? `原消息链接：${msg.appLink}`
            : '',
        tags: [...new Set(['飞书', ...directCommand.tags])],
        triggers: buildFeishuReplyTrigger(msg, options.autoBindReplyTrigger)
      });
      return { status: 'extracted', taskInput, reason: '显式 /task 指令' };
    }

    // 2. Skip owner's own regular messages & bot messages & pure acknowledgements
    if (
      options.ignoreSelfMessages &&
      options.ownerOpenId &&
      msg.senderId &&
      msg.senderId === options.ownerOpenId
    ) {
      return { status: 'ignored', taskInput: null, reason: '本人发出的普通消息' };
    }
    if (msg.senderType === 'bot') {
      return { status: 'ignored', taskInput: null, reason: '机器人消息' };
    }
    if (content.length < 4 || NOISE_ONLY_PATTERN.test(content)) {
      return { status: 'skipped', taskInput: null, reason: '简短寒暄或确认消息' };
    }

    const hasActionSignal = ACTION_SIGNAL_PATTERNS.some(pattern => pattern.test(content));
    const addressedToOwner = msg.chatType === 'p2p' || msg.mentionedOwner;

    // Fast pre-filter: in a group chat without @owner AND without clear action verb, skip without wasting AI tokens
    if (!addressedToOwner && !hasActionSignal) {
      return { status: 'skipped', taskInput: null, reason: '群内普通讨论，未指派给本人' };
    }

    // 3. AI-powered structured extraction when available and enabled
    if (options.mode !== 'heuristic_only' && this.aiExecutor?.hasAvailableEngine()) {
      const aiOutcome = await this.evaluateWithAi(msg, options);
      if (aiOutcome) return aiOutcome;
      if (options.mode === 'ai_only') {
        return { status: 'skipped', taskInput: null, reason: 'AI 未识别为待办或调用失败' };
      }
    } else if (options.mode === 'ai_only') {
      return { status: 'skipped', taskInput: null, reason: '仅 AI 模式但当前无可用 AI 引擎' };
    }

    // 4. High-precision heuristic extraction (works 24/7 even when local Mac is offline & no Gemini key)
    if (addressedToOwner && hasActionSignal) {
      const taskInput = buildManualTaskFromMessage(msg, options.autoBindReplyTrigger);
      return {
        status: 'extracted',
        taskInput,
        reason: msg.mentionedOwner ? '群聊 @本人 + 任务动词命中' : '私聊请求 + 任务动词命中'
      };
    }

    return { status: 'skipped', taskInput: null, reason: '未命中待办派活特征' };
  }

  private async evaluateWithAi(
    msg: FeishuMessageRecord,
    options: { ownerName: string; autoBindReplyTrigger: boolean }
  ): Promise<TaskExtractionOutcome | null> {
    if (!this.aiExecutor) return null;

    const prompt = [
      '你是一个严格的任务分拣助手。判断下面这条飞书消息是否需要用户本人采取明确行动（待办/任务/排查/回复需求/交付物）。',
      '如果是纯闲聊、已知晓、通知公告、无须本人跟进的消息，isTask 必须为 false。',
      '只输出一行合法 JSON，不要输出任何额外解释或 Markdown：',
      '{"isTask":true|false,"title":"简明任务标题(不超过40字)","description":"核心背景与要求","priority":"low|medium|high|urgent","tags":["标签1"]}',
      '',
      `用户姓名：${options.ownerName || '本人'}`,
      `会话类型：${msg.chatType === 'p2p' ? '1v1私聊' : `群聊(${msg.chatName || msg.chatId})`}`,
      `发送人：${msg.senderName || msg.senderId || '未知'}`,
      `是否@了用户：${msg.mentionedOwner ? '是' : '否'}`,
      `消息内容：${msg.content}`
    ].join('\n');

    try {
      const res = await this.aiExecutor.runStandalonePrompt({
        title: `飞书消息待办识别：${msg.senderName || msg.chatId}`,
        prompt
      });
      if (!res.ok || !res.replyText) return null;

      const jsonMatch = res.replyText.match(/\{[\s\S]*\}/);
      if (!jsonMatch?.[0]) return null;
      const parsed = JSON.parse(jsonMatch[0]) as {
        isTask?: boolean;
        title?: string;
        description?: string;
        priority?: string;
        tags?: unknown;
      };

      if (!parsed.isTask) {
        return { status: 'skipped', taskInput: null, reason: `AI (${res.engine}) 判断非待办` };
      }

      const safePriority = TaskPrioritySchema.safeParse(parsed.priority).success
        ? (parsed.priority as TaskPriority)
        : inferPriority(msg.content);
      const rawTags = Array.isArray(parsed.tags)
        ? parsed.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [];
      const tags = [...new Set(['飞书', ...rawTags.slice(0, 4)])];

      const baseDescription = parsed.description?.trim() || msg.content;
      const fullDescription = [
        baseDescription,
        '',
        `原消息（${msg.senderName || '飞书'} · ${msg.chatName || msg.chatId}）：`,
        msg.content,
        ...(msg.appLink ? ['', `原消息链接：${msg.appLink}`] : [])
      ].join('\n');

      const taskInput = CreateTaskInputSchema.parse({
        title: parsed.title?.trim() || cleanMessageForTitle(msg.content),
        description: fullDescription,
        status: 'planned',
        priority: safePriority,
        tags,
        source: 'feishu',
        sourceRef: msg.id,
        sourceLabel: `飞书 AI 识别 · ${msg.senderName || msg.chatName || '飞书'}`,
        triggers: buildFeishuReplyTrigger(msg, options.autoBindReplyTrigger)
      });

      return {
        status: 'extracted',
        taskInput,
        reason: `AI (${res.engine}) 自动识别待办`
      };
    } catch {
      return null;
    }
  }
}
