import type { BrainTurn, SendChatTurnInput, Task } from '@brain-hub/protocol';
import type { ChatRepository, FeishuSyncRepository, TaskRepository } from '@brain-hub/db';
import type { RealtimeEventBus } from '../realtime/event-bus.js';
import type { NodeWsGateway } from '../realtime/node-ws-gateway.js';
import { extractAiTaskDirectives, parseDirectTaskCommand } from './task-command-parser.js';

export interface CloudGeminiConfig {
  apiKey: string;
  model: string;
}

const BOARD_DIRECTIVE_GUIDE = [
  '你正在通过 Brain Hub 控制台协助用户管理任务与工作流。',
  '如果用户要求新建任务或把待办放到看板上，可在回复末尾附带 ```brain-task JSON 代码块（单对象或数组），字段：',
  '{"title":"任务标题","description":"可选说明","priority":"low|medium|high|urgent","tags":["标签"],"triggers":[{"executionMode":"confirm","config":{"kind":"notify_feishu","recipientType":"chat_id|open_id","recipientId":"...","recipientName":"...","sendAs":"user","messageTemplate":"已完成：{{task.title}}"}}]}',
  '若无需创建任务，正常简洁回复即可。'
].join('\n');

export class BrainRouter {
  constructor(
    private readonly chatRepo: ChatRepository,
    private readonly taskRepo: TaskRepository,
    private readonly nodeGateway: NodeWsGateway,
    private readonly eventBus: RealtimeEventBus,
    private readonly geminiConfig: CloudGeminiConfig,
    private readonly feishuSyncRepo?: FeishuSyncRepository
  ) {}

  hasAvailableEngine(): boolean {
    return Boolean(this.nodeGateway.selectOnlineNode() || this.geminiConfig.apiKey);
  }

  async runStandalonePrompt(params: {
    title: string;
    prompt: string;
    model?: string;
    projectId?: string;
  }): Promise<{ ok: boolean; engine: string; replyText: string; errorMessage: string | null }> {
    const onlineNode = this.nodeGateway.selectOnlineNode();
    if (onlineNode) {
      try {
        const result = await this.nodeGateway.executeTurn(onlineNode, {
          turnId: `trig_turn_${Date.now()}`,
          sessionId: 'workflow-trigger',
          conversationId: null,
          title: params.title,
          prompt: params.prompt,
          model: params.model,
          projectId: params.projectId
        });
        return {
          ok: true,
          engine: `node:${onlineNode.nodeId}`,
          replyText: result.replyText,
          errorMessage: null
        };
      } catch (err) {
        return {
          ok: false,
          engine: `node:${onlineNode.nodeId}`,
          replyText: '',
          errorMessage: err instanceof Error ? err.message : 'Antigravity 节点执行失败'
        };
      }
    }

    if (this.geminiConfig.apiKey) {
      return this.callGeminiRestApi(params.prompt);
    }

    return {
      ok: false,
      engine: 'none',
      replyText: '',
      errorMessage: '暂无在线的本机 Antigravity 节点，且未配置云端 GEMINI_API_KEY'
    };
  }

  submitChatTurn(
    sessionId: string,
    input: SendChatTurnInput
  ): { userTurn: BrainTurn; assistantTurn: BrainTurn; immediateTasks: Task[] } {
    const session = this.chatRepo.getSessionWithTurns(sessionId);
    if (!session) {
      throw new Error('会话不存在');
    }

    const userTurn = this.chatRepo.createTurn({
      sessionId,
      role: 'user',
      content: input.content,
      status: 'completed',
      citedTaskIds: input.citedTaskIds
    });
    this.eventBus.publish({ type: 'chat.turn.updated', turn: userTurn });

    // Fast path: direct `/task ...` slash command creates a board task immediately without waiting for AI
    const directCommand = parseDirectTaskCommand(input.content);
    if (directCommand) {
      const createdTask = this.taskRepo.createTask(directCommand);
      this.eventBus.publish({ type: 'task.created', task: createdTask });

      const assistantTurn = this.chatRepo.createTurn({
        sessionId,
        role: 'assistant',
        content: `已实时添加到看板「计划」列：**${createdTask.title}**（优先级：${createdTask.priority}）。你可以点击卡片为它绑定完成后触发通知。`,
        status: 'completed',
        engine: 'command'
      });
      const finalized =
        this.chatRepo.updateTurn(assistantTurn.id, { createdTaskIds: [createdTask.id] }) ??
        assistantTurn;
      this.eventBus.publish({ type: 'chat.turn.updated', turn: finalized });

      return { userTurn, assistantTurn: finalized, immediateTasks: [createdTask] };
    }

    const assistantTurn = this.chatRepo.createTurn({
      sessionId,
      role: 'assistant',
      content: '',
      status: 'running',
      citedTaskIds: input.citedTaskIds
    });
    this.eventBus.publish({ type: 'chat.turn.updated', turn: assistantTurn });

    const enrichedPrompt = this.buildPromptWithBoardContext(input.content, input.citedTaskIds);

    void this.dispatchAssistantTurn({
      sessionId,
      sessionTitle: session.title,
      conversationId: session.antigravityConversationId,
      preferredNodeId: session.preferredNodeId,
      assistantTurnId: assistantTurn.id,
      prompt: enrichedPrompt,
      model: input.model,
      projectId: input.projectId
    });

    return { userTurn, assistantTurn, immediateTasks: [] };
  }

  private buildPromptWithBoardContext(userText: string, citedTaskIds: string[]): string {
    const lines: string[] = [BOARD_DIRECTIVE_GUIDE];

    if (citedTaskIds.length > 0) {
      lines.push('\n用户引用的看板任务上下文：');
      for (const id of citedTaskIds) {
        const task = this.taskRepo.getTaskById(id);
        if (!task) continue;
        lines.push(
          `- [${task.status}] ${task.title} (priority=${task.priority}, id=${task.id})${
            task.description ? `：${task.description}` : ''
          }`
        );
      }
    }

    if (this.feishuSyncRepo) {
      const knowledgeHits = this.feishuSyncRepo.searchKnowledge(userText, 5);
      if (knowledgeHits.length > 0) {
        lines.push('\n已同步的飞书消息与云文档相关片段（参考知识库）：');
        for (const hit of knowledgeHits) {
          lines.push(
            `- [${hit.sourceLabel}] ${hit.title} (${hit.timestamp.slice(0, 16)}): ${hit.snippet}`
          );
        }
      }
    }

    lines.push(`\n用户指令：\n${userText}`);
    return lines.join('\n');
  }

  private async dispatchAssistantTurn(params: {
    sessionId: string;
    sessionTitle: string;
    conversationId: string | null;
    preferredNodeId: string | null;
    assistantTurnId: string;
    prompt: string;
    model?: string;
    projectId?: string;
  }): Promise<void> {
    const onlineNode = this.nodeGateway.selectOnlineNode(params.preferredNodeId);

    if (onlineNode) {
      try {
        const result = await this.nodeGateway.executeTurn(
          onlineNode,
          {
            turnId: params.assistantTurnId,
            sessionId: params.sessionId,
            conversationId: params.conversationId,
            title: params.sessionTitle,
            prompt: params.prompt,
            model: params.model,
            projectId: params.projectId
          },
          {
            onAccepted: cid => {
              this.chatRepo.bindConversationId(params.sessionId, cid, onlineNode.nodeId);
            }
          }
        );

        this.chatRepo.bindConversationId(params.sessionId, result.conversationId, onlineNode.nodeId);
        this.finalizeAssistantReply(
          params.assistantTurnId,
          result.replyText,
          `node:${onlineNode.name}`
        );
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : '本机 Antigravity 节点执行失败';
        this.failAssistantTurn(params.assistantTurnId, message, `node:${onlineNode.name}`);
        return;
      }
    }

    if (this.geminiConfig.apiKey) {
      const cloudRes = await this.callGeminiRestApi(params.prompt);
      if (cloudRes.ok) {
        this.finalizeAssistantReply(params.assistantTurnId, cloudRes.replyText, cloudRes.engine);
      } else {
        this.failAssistantTurn(
          params.assistantTurnId,
          cloudRes.errorMessage ?? '云端 Gemini 调用失败',
          cloudRes.engine
        );
      }
      return;
    }

    this.failAssistantTurn(
      params.assistantTurnId,
      '当前没有在线的本机 Antigravity 节点（可先运行 pnpm dev:node 启动本机连接），也未配置云端 GEMINI_API_KEY。你也可以直接输入 `/task 任务标题` 快速往看板加任务。',
      'offline'
    );
  }

  private finalizeAssistantReply(turnId: string, replyText: string, engine: string): void {
    const directives = extractAiTaskDirectives(replyText);
    const createdTaskIds: string[] = [];

    for (const directive of directives) {
      const task = this.taskRepo.createTask(directive);
      createdTaskIds.push(task.id);
      this.eventBus.publish({ type: 'task.created', task });
    }

    const updated = this.chatRepo.updateTurn(turnId, {
      content: replyText,
      status: 'completed',
      createdTaskIds,
      engine,
      errorMessage: null
    });
    if (updated) {
      this.eventBus.publish({ type: 'chat.turn.updated', turn: updated });
    }
  }

  private failAssistantTurn(turnId: string, errorMessage: string, engine: string): void {
    const updated = this.chatRepo.updateTurn(turnId, {
      status: 'failed',
      engine,
      errorMessage
    });
    if (updated) {
      this.eventBus.publish({ type: 'chat.turn.updated', turn: updated });
    }
  }

  private async callGeminiRestApi(
    prompt: string
  ): Promise<{ ok: boolean; engine: string; replyText: string; errorMessage: string | null }> {
    const model = this.geminiConfig.model;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(this.geminiConfig.apiKey)}`;

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }]
        })
      });
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        return {
          ok: false,
          engine: `gemini:${model}`,
          replyText: '',
          errorMessage: json.error?.message || `Gemini API 返回 ${res.status}`
        };
      }
      const text =
        json.candidates?.[0]?.content?.parts
          ?.map(p => p.text ?? '')
          .join('')
          .trim() ?? '';
      return {
        ok: true,
        engine: `gemini:${model}`,
        replyText: text || '（空响应）',
        errorMessage: null
      };
    } catch (err) {
      return {
        ok: false,
        engine: `gemini:${model}`,
        replyText: '',
        errorMessage: err instanceof Error ? err.message : 'Gemini API 网络异常'
      };
    }
  }
}
