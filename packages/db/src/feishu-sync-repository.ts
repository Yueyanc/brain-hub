import type {
  FeishuDocRecord,
  FeishuDocType,
  FeishuMessageExtractionStatus,
  FeishuMessageMention,
  FeishuMessageRecord,
  FeishuSyncStats,
  KnowledgeSearchHit
} from '@brain-hub/protocol';
import type { BrainDatabase } from './connection.js';

interface FeishuMessageRow {
  message_id: string;
  chat_id: string;
  chat_name: string;
  chat_type: 'p2p' | 'group';
  sender_id: string;
  sender_name: string;
  sender_type: 'user' | 'bot';
  msg_type: string;
  content: string;
  mentions_json: string;
  mentioned_owner: number;
  reply_to_message_id: string | null;
  thread_id: string | null;
  app_link: string;
  sent_at: string;
  synced_at: string;
  task_extraction_status: FeishuMessageExtractionStatus;
  extracted_task_id: string | null;
}

interface FeishuDocRow {
  doc_token: string;
  doc_type: FeishuDocType;
  title: string;
  url: string;
  owner_name: string;
  revision_id: string | null;
  remote_updated_at: string | null;
  content_markdown: string;
  summary: string;
  chunk_count: number;
  synced_at: string;
  updated_at: string;
}

export interface UpsertFeishuMessageInput {
  id: string;
  chatId: string;
  chatName?: string;
  chatType?: 'p2p' | 'group';
  senderId?: string;
  senderName?: string;
  senderType?: 'user' | 'bot';
  msgType?: string;
  content: string;
  mentions?: FeishuMessageMention[];
  mentionedOwner?: boolean;
  replyToMessageId?: string | null;
  threadId?: string | null;
  appLink?: string;
  sentAt: string;
  taskExtractionStatus?: FeishuMessageExtractionStatus;
}

export interface UpsertFeishuDocInput {
  docToken: string;
  docType?: FeishuDocType;
  title: string;
  url?: string;
  ownerName?: string;
  revisionId?: string | null;
  remoteUpdatedAt?: string | null;
  contentMarkdown: string;
}

export interface SyncCursorRecord {
  cursorKey: string;
  cursorValue: string;
  lastSyncedAt: string;
  meta: Record<string, unknown>;
}

function buildSafeFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map(token => token.replace(/["'*^():-]/g, '').trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  return tokens.map(token => `"${token}"*`).join(' AND ');
}

function buildExcerpt(text: string, query = '', maxLen = 180): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const q = query.trim().toLowerCase();
  if (q) {
    const idx = clean.toLowerCase().indexOf(q);
    if (idx >= 0) {
      const start = Math.max(0, idx - 40);
      const end = Math.min(clean.length, start + maxLen);
      return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
    }
  }
  return `${clean.slice(0, maxLen)}…`;
}

function chunkMarkdownDocument(
  markdown: string,
  maxChunkChars = 900
): Array<{ heading: string; content: string }> {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let currentHeading = '';
  let currentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch?.[1]) {
      if (currentLines.length > 0) {
        sections.push({ heading: currentHeading, lines: currentLines });
        currentLines = [];
      }
      currentHeading = headingMatch[1].trim();
      continue;
    }
    currentLines.push(line);
  }
  if (currentLines.length > 0 || currentHeading) {
    sections.push({ heading: currentHeading, lines: currentLines });
  }

  const chunks: Array<{ heading: string; content: string }> = [];
  for (const section of sections) {
    const body = section.lines.join('\n').trim();
    if (!body && !section.heading) continue;
    if (body.length <= maxChunkChars) {
      chunks.push({ heading: section.heading, content: body || section.heading });
      continue;
    }

    const paragraphs = body.split(/\n{2,}/);
    let buffer = '';
    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) continue;
      if (buffer.length + trimmed.length + 2 <= maxChunkChars) {
        buffer = buffer ? `${buffer}\n\n${trimmed}` : trimmed;
      } else {
        if (buffer) {
          chunks.push({ heading: section.heading, content: buffer });
          buffer = '';
        }
        if (trimmed.length <= maxChunkChars) {
          buffer = trimmed;
        } else {
          for (let offset = 0; offset < trimmed.length; offset += maxChunkChars) {
            chunks.push({
              heading: section.heading,
              content: trimmed.slice(offset, offset + maxChunkChars)
            });
          }
        }
      }
    }
    if (buffer) {
      chunks.push({ heading: section.heading, content: buffer });
    }
  }

  return chunks;
}

export class FeishuSyncRepository {
  constructor(private readonly db: BrainDatabase) {}

  private mapMessage(row: FeishuMessageRow): FeishuMessageRecord {
    let mentions: FeishuMessageMention[] = [];
    try {
      mentions = JSON.parse(row.mentions_json) as FeishuMessageMention[];
    } catch {
      mentions = [];
    }
    return {
      id: row.message_id,
      chatId: row.chat_id,
      chatName: row.chat_name,
      chatType: row.chat_type,
      senderId: row.sender_id,
      senderName: row.sender_name,
      senderType: row.sender_type,
      msgType: row.msg_type,
      content: row.content,
      mentions,
      mentionedOwner: Boolean(row.mentioned_owner),
      replyToMessageId: row.reply_to_message_id,
      threadId: row.thread_id,
      appLink: row.app_link,
      sentAt: row.sent_at,
      syncedAt: row.synced_at,
      taskExtractionStatus: row.task_extraction_status,
      extractedTaskId: row.extracted_task_id
    };
  }

  private mapDoc(row: FeishuDocRow, includeContent = true): FeishuDocRecord {
    return {
      docToken: row.doc_token,
      docType: row.doc_type,
      title: row.title,
      url: row.url,
      ownerName: row.owner_name,
      revisionId: row.revision_id,
      remoteUpdatedAt: row.remote_updated_at,
      contentMarkdown: includeContent ? row.content_markdown : '',
      summary: row.summary,
      chunkCount: Number(row.chunk_count),
      syncedAt: row.synced_at,
      updatedAt: row.updated_at
    };
  }

  private upsertMessageFts(msg: {
    id: string;
    chatName: string;
    senderName: string;
    content: string;
  }): void {
    this.db.raw.prepare('DELETE FROM feishu_messages_fts WHERE message_id = ?').run(msg.id);
    this.db.raw
      .prepare(
        'INSERT INTO feishu_messages_fts (message_id, chat_name, sender_name, content) VALUES (?, ?, ?, ?)'
      )
      .run(msg.id, msg.chatName, msg.senderName, msg.content);
  }

  upsertMessage(input: UpsertFeishuMessageInput): {
    message: FeishuMessageRecord;
    inserted: boolean;
  } {
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      const existing = this.db.raw
        .prepare('SELECT * FROM feishu_messages WHERE message_id = ?')
        .get(input.id) as unknown as FeishuMessageRow | undefined;

      if (existing) {
        const nextChatName = input.chatName?.trim() || existing.chat_name;
        const nextSenderName = input.senderName?.trim() || existing.sender_name;
        const nextContent = input.content || existing.content;
        const nextAppLink = input.appLink || existing.app_link;

        this.db.raw
          .prepare(
            `UPDATE feishu_messages
             SET chat_name = ?, sender_name = ?, content = ?, app_link = ?, synced_at = ?
             WHERE message_id = ?`
          )
          .run(nextChatName, nextSenderName, nextContent, nextAppLink, now, input.id);

        this.upsertMessageFts({
          id: input.id,
          chatName: nextChatName,
          senderName: nextSenderName,
          content: nextContent
        });

        const updated = this.db.raw
          .prepare('SELECT * FROM feishu_messages WHERE message_id = ?')
          .get(input.id) as unknown as FeishuMessageRow;
        return { message: this.mapMessage(updated), inserted: false };
      }

      const chatName = input.chatName?.trim() ?? '';
      const senderName = input.senderName?.trim() ?? '';
      const mentionsJson = JSON.stringify(input.mentions ?? []);

      this.db.raw
        .prepare(
          `INSERT INTO feishu_messages (
            message_id, chat_id, chat_name, chat_type,
            sender_id, sender_name, sender_type, msg_type,
            content, mentions_json, mentioned_owner,
            reply_to_message_id, thread_id, app_link,
            sent_at, synced_at, task_extraction_status, extracted_task_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          input.id,
          input.chatId,
          chatName,
          input.chatType ?? 'group',
          input.senderId ?? '',
          senderName,
          input.senderType ?? 'user',
          input.msgType ?? 'text',
          input.content,
          mentionsJson,
          input.mentionedOwner ? 1 : 0,
          input.replyToMessageId ?? null,
          input.threadId ?? null,
          input.appLink ?? '',
          input.sentAt,
          now,
          input.taskExtractionStatus ?? 'pending'
        );

      this.upsertMessageFts({
        id: input.id,
        chatName,
        senderName,
        content: input.content
      });

      const created = this.db.raw
        .prepare('SELECT * FROM feishu_messages WHERE message_id = ?')
        .get(input.id) as unknown as FeishuMessageRow;
      return { message: this.mapMessage(created), inserted: true };
    });
  }

  getMessageById(messageId: string): FeishuMessageRecord | null {
    const row = this.db.raw
      .prepare('SELECT * FROM feishu_messages WHERE message_id = ?')
      .get(messageId) as unknown as FeishuMessageRow | undefined;
    return row ? this.mapMessage(row) : null;
  }

  markMessageExtraction(
    messageId: string,
    status: FeishuMessageExtractionStatus,
    extractedTaskId: string | null = null
  ): FeishuMessageRecord | null {
    this.db.raw
      .prepare(
        `UPDATE feishu_messages
         SET task_extraction_status = ?, extracted_task_id = COALESCE(?, extracted_task_id)
         WHERE message_id = ?`
      )
      .run(status, extractedTaskId, messageId);
    return this.getMessageById(messageId);
  }

  listMessages(filters?: {
    chatId?: string;
    query?: string;
    extractionStatus?: FeishuMessageExtractionStatus;
    limit?: number;
  }): FeishuMessageRecord[] {
    const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 200);
    const query = filters?.query?.trim() ?? '';

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.chatId) {
      whereClauses.push('chat_id = ?');
      params.push(filters.chatId);
    }
    if (filters?.extractionStatus) {
      whereClauses.push('task_extraction_status = ?');
      params.push(filters.extractionStatus);
    }

    if (query) {
      let matchedIds: string[] = [];
      const ftsQuery = buildSafeFtsQuery(query);
      if (ftsQuery) {
        try {
          const ftsRows = this.db.raw
            .prepare(
              'SELECT message_id FROM feishu_messages_fts WHERE feishu_messages_fts MATCH ? LIMIT 200'
            )
            .all(ftsQuery) as unknown as Array<{ message_id: string }>;
          matchedIds = ftsRows.map(r => r.message_id);
        } catch {
          matchedIds = [];
        }
      }

      if (matchedIds.length > 0) {
        const placeholders = matchedIds.map(() => '?').join(', ');
        whereClauses.push(`message_id IN (${placeholders})`);
        params.push(...matchedIds);
      } else {
        const pattern = `%${query}%`;
        whereClauses.push('(content LIKE ? OR chat_name LIKE ? OR sender_name LIKE ?)');
        params.push(pattern, pattern, pattern);
      }
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM feishu_messages ${whereSql} ORDER BY sent_at DESC LIMIT ?`
      )
      .all(...params, limit) as unknown as FeishuMessageRow[];

    return rows.map(row => this.mapMessage(row));
  }

  upsertDoc(input: UpsertFeishuDocInput): { doc: FeishuDocRecord; changed: boolean } {
    const now = new Date().toISOString();
    const chunks = chunkMarkdownDocument(input.contentMarkdown);
    const summary = buildExcerpt(input.contentMarkdown, '', 220);

    return this.db.transaction(() => {
      const existing = this.db.raw
        .prepare('SELECT * FROM feishu_docs WHERE doc_token = ?')
        .get(input.docToken) as unknown as FeishuDocRow | undefined;

      const changed =
        !existing ||
        existing.title !== input.title ||
        existing.content_markdown !== input.contentMarkdown ||
        (input.revisionId != null && existing.revision_id !== input.revisionId);

      if (existing) {
        this.db.raw
          .prepare(
            `UPDATE feishu_docs
             SET doc_type = ?, title = ?, url = ?, owner_name = ?,
                 revision_id = ?, remote_updated_at = ?,
                 content_markdown = ?, summary = ?, chunk_count = ?,
                 synced_at = ?, updated_at = ?
             WHERE doc_token = ?`
          )
          .run(
            input.docType ?? existing.doc_type,
            input.title,
            input.url ?? existing.url,
            input.ownerName ?? existing.owner_name,
            input.revisionId ?? existing.revision_id,
            input.remoteUpdatedAt ?? existing.remote_updated_at,
            input.contentMarkdown,
            summary,
            chunks.length,
            now,
            changed ? now : existing.updated_at,
            input.docToken
          );
      } else {
        this.db.raw
          .prepare(
            `INSERT INTO feishu_docs (
              doc_token, doc_type, title, url, owner_name,
              revision_id, remote_updated_at, content_markdown,
              summary, chunk_count, synced_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            input.docToken,
            input.docType ?? 'docx',
            input.title,
            input.url ?? '',
            input.ownerName ?? '',
            input.revisionId ?? null,
            input.remoteUpdatedAt ?? null,
            input.contentMarkdown,
            summary,
            chunks.length,
            now,
            now
          );
      }

      this.db.raw.prepare('DELETE FROM feishu_doc_chunks WHERE doc_token = ?').run(input.docToken);
      this.db.raw
        .prepare('DELETE FROM feishu_doc_chunks_fts WHERE doc_token = ?')
        .run(input.docToken);

      const insertChunk = this.db.raw.prepare(
        `INSERT INTO feishu_doc_chunks (id, doc_token, chunk_index, heading, content)
         VALUES (?, ?, ?, ?, ?)`
      );
      const insertChunkFts = this.db.raw.prepare(
        `INSERT INTO feishu_doc_chunks_fts (doc_token, chunk_index, title, heading, content)
         VALUES (?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!;
        insertChunk.run(`${input.docToken}#${i}`, input.docToken, i, chunk.heading, chunk.content);
        insertChunkFts.run(input.docToken, i, input.title, chunk.heading, chunk.content);
      }

      const saved = this.db.raw
        .prepare('SELECT * FROM feishu_docs WHERE doc_token = ?')
        .get(input.docToken) as unknown as FeishuDocRow;
      return { doc: this.mapDoc(saved, true), changed };
    });
  }

  getDocByToken(docToken: string): FeishuDocRecord | null {
    const row = this.db.raw
      .prepare('SELECT * FROM feishu_docs WHERE doc_token = ?')
      .get(docToken) as unknown as FeishuDocRow | undefined;
    return row ? this.mapDoc(row, true) : null;
  }

  listDocs(filters?: { query?: string; limit?: number; includeContent?: boolean }): FeishuDocRecord[] {
    const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 200);
    const query = filters?.query?.trim() ?? '';
    const includeContent = filters?.includeContent ?? false;

    if (!query) {
      const rows = this.db.raw
        .prepare('SELECT * FROM feishu_docs ORDER BY updated_at DESC LIMIT ?')
        .all(limit) as unknown as FeishuDocRow[];
      return rows.map(row => this.mapDoc(row, includeContent));
    }

    let docTokens: string[] = [];
    const ftsQuery = buildSafeFtsQuery(query);
    if (ftsQuery) {
      try {
        const ftsRows = this.db.raw
          .prepare(
            'SELECT DISTINCT doc_token FROM feishu_doc_chunks_fts WHERE feishu_doc_chunks_fts MATCH ? LIMIT 100'
          )
          .all(ftsQuery) as unknown as Array<{ doc_token: string }>;
        docTokens = ftsRows.map(r => r.doc_token);
      } catch {
        docTokens = [];
      }
    }

    if (docTokens.length > 0) {
      const placeholders = docTokens.map(() => '?').join(', ');
      const rows = this.db.raw
        .prepare(
          `SELECT * FROM feishu_docs WHERE doc_token IN (${placeholders}) ORDER BY updated_at DESC LIMIT ?`
        )
        .all(...docTokens, limit) as unknown as FeishuDocRow[];
      return rows.map(row => this.mapDoc(row, includeContent));
    }

    const pattern = `%${query}%`;
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM feishu_docs
         WHERE title LIKE ? OR content_markdown LIKE ? OR owner_name LIKE ?
         ORDER BY updated_at DESC LIMIT ?`
      )
      .all(pattern, pattern, pattern, limit) as unknown as FeishuDocRow[];
    return rows.map(row => this.mapDoc(row, includeContent));
  }

  deleteDoc(docToken: string): boolean {
    return this.db.transaction(() => {
      this.db.raw.prepare('DELETE FROM feishu_doc_chunks_fts WHERE doc_token = ?').run(docToken);
      const res = this.db.raw
        .prepare('DELETE FROM feishu_docs WHERE doc_token = ?')
        .run(docToken);
      return Number(res.changes) > 0;
    });
  }

  searchKnowledge(query: string, limit = 10): KnowledgeSearchHit[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const perKindLimit = Math.max(2, Math.ceil(limit / 2));

    const hits: KnowledgeSearchHit[] = [];

    // 1. Search synced Feishu messages
    const messages = this.listMessages({ query: trimmed, limit: perKindLimit });
    for (const msg of messages) {
      hits.push({
        kind: 'message',
        id: msg.id,
        title: `${msg.senderName || '飞书联系人'} · ${msg.chatName || msg.chatId}`,
        snippet: buildExcerpt(msg.content, trimmed, 200),
        sourceLabel: msg.chatType === 'p2p' ? '飞书私聊' : `飞书群 · ${msg.chatName || msg.chatId}`,
        timestamp: msg.sentAt,
        url: msg.appLink,
        extractedTaskId: msg.extractedTaskId
      });
    }

    // 2. Search synced Feishu doc chunks
    const matchedChunks = this.searchDocChunks(trimmed, perKindLimit);
    for (const chunk of matchedChunks) {
      hits.push({
        kind: 'doc',
        id: chunk.docToken,
        title: chunk.heading ? `${chunk.title} / ${chunk.heading}` : chunk.title,
        snippet: buildExcerpt(chunk.content, trimmed, 220),
        sourceLabel: `飞书文档 (${chunk.docType})`,
        timestamp: chunk.updatedAt,
        url: chunk.url,
        extractedTaskId: null
      });
    }

    return hits.slice(0, limit);
  }

  private searchDocChunks(
    query: string,
    limit: number
  ): Array<{
    docToken: string;
    docType: FeishuDocType;
    title: string;
    heading: string;
    content: string;
    url: string;
    updatedAt: string;
  }> {
    type ChunkJoinRow = {
      doc_token: string;
      doc_type: FeishuDocType;
      title: string;
      heading: string;
      content: string;
      url: string;
      updated_at: string;
    };

    const ftsQuery = buildSafeFtsQuery(query);
    if (ftsQuery) {
      try {
        const ftsRows = this.db.raw
          .prepare(
            `SELECT c.doc_token, d.doc_type, d.title, c.heading, c.content, d.url, d.updated_at
             FROM feishu_doc_chunks_fts f
             JOIN feishu_doc_chunks c ON c.doc_token = f.doc_token AND c.chunk_index = f.chunk_index
             JOIN feishu_docs d ON d.doc_token = c.doc_token
             WHERE feishu_doc_chunks_fts MATCH ?
             LIMIT ?`
          )
          .all(ftsQuery, limit) as unknown as ChunkJoinRow[];
        if (ftsRows.length > 0) {
          return ftsRows.map(r => ({
            docToken: r.doc_token,
            docType: r.doc_type,
            title: r.title,
            heading: r.heading,
            content: r.content,
            url: r.url,
            updatedAt: r.updated_at
          }));
        }
      } catch {
        // Fall through to CJK LIKE search
      }
    }

    const pattern = `%${query}%`;
    const likeRows = this.db.raw
      .prepare(
        `SELECT c.doc_token, d.doc_type, d.title, c.heading, c.content, d.url, d.updated_at
         FROM feishu_doc_chunks c
         JOIN feishu_docs d ON d.doc_token = c.doc_token
         WHERE d.title LIKE ? OR c.heading LIKE ? OR c.content LIKE ?
         ORDER BY d.updated_at DESC
         LIMIT ?`
      )
      .all(pattern, pattern, pattern, limit) as unknown as ChunkJoinRow[];

    return likeRows.map(r => ({
      docToken: r.doc_token,
      docType: r.doc_type,
      title: r.title,
      heading: r.heading,
      content: r.content,
      url: r.url,
      updatedAt: r.updated_at
    }));
  }

  getCursor(cursorKey: string): SyncCursorRecord | null {
    const row = this.db.raw
      .prepare('SELECT cursor_key, cursor_value, last_synced_at, meta_json FROM sync_cursors WHERE cursor_key = ?')
      .get(cursorKey) as unknown as
      | { cursor_key: string; cursor_value: string; last_synced_at: string; meta_json: string }
      | undefined;
    if (!row) return null;
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    } catch {
      meta = {};
    }
    return {
      cursorKey: row.cursor_key,
      cursorValue: row.cursor_value,
      lastSyncedAt: row.last_synced_at,
      meta
    };
  }

  setCursor(cursorKey: string, cursorValue: string, meta: Record<string, unknown> = {}): void {
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `INSERT INTO sync_cursors (cursor_key, cursor_value, last_synced_at, meta_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cursor_key) DO UPDATE SET
           cursor_value = excluded.cursor_value,
           last_synced_at = excluded.last_synced_at,
           meta_json = excluded.meta_json`
      )
      .run(cursorKey, cursorValue, now, JSON.stringify(meta));
  }

  getStats(): FeishuSyncStats {
    const msgRow = this.db.raw
      .prepare('SELECT COUNT(*) AS count FROM feishu_messages')
      .get() as unknown as { count: number };
    const docRow = this.db.raw
      .prepare('SELECT COUNT(*) AS count FROM feishu_docs')
      .get() as unknown as { count: number };
    const autoRow = this.db.raw
      .prepare("SELECT COUNT(*) AS count FROM feishu_messages WHERE task_extraction_status = 'extracted'")
      .get() as unknown as { count: number };
    const pendingRow = this.db.raw
      .prepare("SELECT COUNT(*) AS count FROM feishu_messages WHERE task_extraction_status = 'pending'")
      .get() as unknown as { count: number };

    return {
      totalMessages: Number(msgRow.count),
      totalDocs: Number(docRow.count),
      totalAutoTasks: Number(autoRow.count),
      pendingExtraction: Number(pendingRow.count)
    };
  }
}
