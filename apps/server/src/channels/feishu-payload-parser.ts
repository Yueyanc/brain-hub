import type { FeishuDocType, FeishuMessageMention } from '@brain-hub/protocol';

export function normalizeFeishuTimestamp(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return new Date().toISOString();
    if (/^\d{10}$/.test(trimmed)) {
      return new Date(Number(trimmed) * 1000).toISOString();
    }
    if (/^\d{13}$/.test(trimmed)) {
      return new Date(Number(trimmed)).toISOString();
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

export function renderFeishuMessageContent(
  msgType: string,
  rawContent: unknown,
  mentions: Array<{ key?: string; name?: string }> = []
): string {
  let rendered = '';

  if (typeof rawContent === 'string') {
    const trimmed = rawContent.trim();
    if (!trimmed) return '';

    // Check if rawContent is JSON-encoded OpenAPI content or already plain text (from lark-cli)
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        rendered = renderParsedFeishuJson(msgType, parsed);
      } catch {
        rendered = trimmed;
      }
    } else {
      rendered = trimmed;
    }
  } else if (rawContent && typeof rawContent === 'object') {
    rendered = renderParsedFeishuJson(msgType, rawContent as Record<string, unknown>);
  }

  for (const mention of mentions) {
    if (mention.key && mention.name) {
      rendered = rendered.split(mention.key).join(`@${mention.name}`);
    }
  }

  return rendered.trim();
}

function renderParsedFeishuJson(msgType: string, parsed: Record<string, unknown>): string {
  if (msgType === 'text' && typeof parsed.text === 'string') {
    return parsed.text;
  }

  if (msgType === 'post') {
    const locale =
      (parsed.zh_cn as Record<string, unknown> | undefined) ??
      (parsed.en_us as Record<string, unknown> | undefined) ??
      parsed;
    const parts: string[] = [];
    if (typeof locale.title === 'string' && locale.title.trim()) {
      parts.push(locale.title.trim());
    }
    const rows = Array.isArray(locale.content) ? locale.content : [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const lineParts: string[] = [];
      for (const node of row) {
        if (!node || typeof node !== 'object') continue;
        const item = node as Record<string, unknown>;
        if (typeof item.text === 'string') {
          lineParts.push(item.text);
        } else if (item.tag === 'at' && typeof item.user_name === 'string') {
          lineParts.push(`@${item.user_name}`);
        } else if (item.tag === 'a' && typeof item.href === 'string') {
          lineParts.push(`${String(item.text || item.href)} (${item.href})`);
        } else if (item.tag === 'img') {
          lineParts.push('[图片]');
        }
      }
      const line = lineParts.join('').trim();
      if (line) parts.push(line);
    }
    if (parts.length > 0) return parts.join('\n');
  }

  if (msgType === 'interactive') {
    const texts: string[] = [];
    const header = parsed.header as Record<string, unknown> | undefined;
    const headerTitle = header?.title as Record<string, unknown> | undefined;
    if (typeof headerTitle?.content === 'string') {
      texts.push(headerTitle.content);
    }
    if (typeof parsed.title === 'string') {
      texts.push(parsed.title);
    }
    collectCardText(parsed.elements, texts);
    if (texts.length > 0) return texts.join('\n');
    return '[交互卡片消息]';
  }

  if (msgType === 'image') return '[图片]';
  if (msgType === 'file') {
    const name = typeof parsed.file_name === 'string' ? parsed.file_name : '文件';
    return `[文件: ${name}]`;
  }
  if (msgType === 'audio') return '[语音消息]';
  if (msgType === 'media') return '[视频消息]';
  if (msgType === 'sticker') return '[表情包]';
  if (msgType === 'share_chat') return '[分享群聊]';
  if (msgType === 'merge_forward') return '[合并转发消息]';

  if (typeof parsed.text === 'string') return parsed.text;
  return JSON.stringify(parsed);
}

function collectCardText(node: unknown, out: string[]): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) collectCardText(item, out);
    return;
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.content === 'string' && obj.content.trim()) {
      out.push(obj.content.trim());
    }
    if (typeof obj.text === 'string' && obj.text.trim()) {
      out.push(obj.text.trim());
    }
    if (obj.text && typeof obj.text === 'object') {
      collectCardText(obj.text, out);
    }
    if (Array.isArray(obj.elements)) {
      collectCardText(obj.elements, out);
    }
    if (Array.isArray(obj.fields)) {
      collectCardText(obj.fields, out);
    }
  }
}

export function extractFeishuMentions(rawMentions: unknown): FeishuMessageMention[] {
  if (!Array.isArray(rawMentions)) return [];
  const out: FeishuMessageMention[] = [];
  for (const item of rawMentions) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    let id = '';
    if (typeof obj.id === 'string') {
      id = obj.id;
    } else if (obj.id && typeof obj.id === 'object') {
      const idObj = obj.id as Record<string, unknown>;
      id = String(idObj.open_id ?? idObj.user_id ?? idObj.union_id ?? '');
    }
    const name = String(obj.name ?? '').trim();
    if (id || name) {
      out.push({ id, name });
    }
  }
  return out;
}

export function parseFeishuDocRef(rawRef: string): {
  docToken: string;
  docType: FeishuDocType;
  canonicalUrl: string;
} {
  const trimmed = rawRef.trim();

  // Match Feishu/Lark document URLs: /docx/<token>, /wiki/<token>, /docs/<token>, /sheets/<token>
  const urlMatch = trimmed.match(
    /^https?:\/\/[^/\s]+\/(?:drive\/folder\/)?(docx|wiki|docs|sheets|file)\/([A-Za-z0-9_-]+)/i
  );
  if (urlMatch?.[1] && urlMatch?.[2]) {
    const kindRaw = urlMatch[1].toLowerCase();
    const docToken = urlMatch[2];
    const docType: FeishuDocType =
      kindRaw === 'wiki'
        ? 'wiki'
        : kindRaw === 'docs'
          ? 'doc'
          : kindRaw === 'sheets'
            ? 'sheet'
            : kindRaw === 'file'
              ? 'file'
              : 'docx';
    return {
      docToken,
      docType,
      canonicalUrl: trimmed.split('#')[0] ?? trimmed
    };
  }

  // Raw token fallback
  const token = trimmed.replace(/[^A-Za-z0-9_-]/g, '');
  return {
    docToken: token || trimmed,
    docType: 'docx',
    canonicalUrl: ''
  };
}

export function normalizeFeishuDocType(rawType: unknown): FeishuDocType {
  const value = String(rawType ?? '').toLowerCase();
  if (value === 'wiki') return 'wiki';
  if (value === 'doc') return 'doc';
  if (value === 'sheet' || value === 'sheets' || value === 'bitable') return 'sheet';
  if (value === 'file') return 'file';
  return 'docx';
}

export function inferMarkdownTitle(markdown: string, fallback: string): string {
  const firstHeading = markdown.match(/^#\s+(.+)$/m);
  if (firstHeading?.[1]?.trim()) {
    return firstHeading[1].trim().slice(0, 200);
  }
  const firstLine = markdown
    .split('\n')
    .map(l => l.trim())
    .find(Boolean);
  if (firstLine) {
    return firstLine.replace(/^#+\s*/, '').slice(0, 120);
  }
  return fallback;
}

export function buildFeishuChatAppLink(chatId: string): string {
  if (!chatId) return '';
  return `https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(chatId)}`;
}
