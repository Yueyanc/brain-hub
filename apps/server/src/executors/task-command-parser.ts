import {
  CreateTaskInputSchema,
  type CreateTaskInput,
  type TaskPriority
} from '@brain-hub/protocol';

const PRIORITY_TOKENS: Record<string, TaskPriority> = {
  '!low': 'low',
  '!medium': 'medium',
  '!high': 'high',
  '!urgent': 'urgent',
  '!紧急': 'urgent',
  '!高': 'high',
  '!中': 'medium',
  '!低': 'low'
};

/**
 * Parses direct slash commands like:
 *   /task 完成发版检查 #后端 !high
 *   /todo 给王总同步周报
 */
export function parseDirectTaskCommand(text: string): CreateTaskInput | null {
  const trimmed = text.trim();
  const match = trimmed.match(/^\/(?:task|todo|任务)\s+(.+)$/is);
  if (!match?.[1]) return null;

  const rawBody = match[1].trim();
  const lines = rawBody.split('\n');
  const firstLine = lines[0] ?? '';
  const description = lines.slice(1).join('\n').trim();

  const tags: string[] = [];
  let priority: TaskPriority = 'medium';
  const titleWords: string[] = [];

  for (const token of firstLine.split(/\s+/)) {
    const lower = token.toLowerCase();
    if (PRIORITY_TOKENS[lower]) {
      priority = PRIORITY_TOKENS[lower]!;
      continue;
    }
    if (token.startsWith('#') && token.length > 1) {
      tags.push(token.slice(1).slice(0, 32));
      continue;
    }
    titleWords.push(token);
  }

  const title = titleWords.join(' ').trim();
  if (!title) return null;

  return CreateTaskInputSchema.parse({
    title,
    description,
    status: 'planned',
    priority,
    tags,
    source: 'chat',
    sourceLabel: '大脑指令'
  });
}

/**
 * Extracts fenced ```brain-task JSON blocks emitted by AI responses so the AI
 * can push structured task cards (with optional post-completion triggers) directly onto the Kanban board.
 */
export function extractAiTaskDirectives(markdown: string): CreateTaskInput[] {
  const results: CreateTaskInput[] = [];
  const regex = /```brain-task\s*\n([\s\S]*?)```/gi;

  for (const match of markdown.matchAll(regex)) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;
    try {
      const parsedJson = JSON.parse(rawJson) as unknown;
      const items = Array.isArray(parsedJson) ? parsedJson : [parsedJson];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const validated = CreateTaskInputSchema.safeParse({
          source: 'chat',
          sourceLabel: 'AI 提炼',
          ...(item as Record<string, unknown>)
        });
        if (validated.success) {
          results.push(validated.data);
        }
      }
    } catch {
      // Ignore malformed AI block without failing the turn reply
    }
  }

  return results;
}
