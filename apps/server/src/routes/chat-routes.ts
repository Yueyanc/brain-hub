import type { FastifyInstance } from 'fastify';
import { CreateChatSessionInputSchema, SendChatTurnInputSchema } from '@brain-hub/protocol';
import type { ChatRepository } from '@brain-hub/db';
import type { BrainRouter } from '../executors/brain-router.js';

export function registerChatRoutes(
  app: FastifyInstance,
  deps: { chatRepo: ChatRepository; brainRouter: BrainRouter }
): void {
  app.get('/api/chat/sessions', async () => {
    const sessions = deps.chatRepo.listSessions();
    if (sessions.length === 0) {
      const initial = deps.chatRepo.createSession('大脑指挥台');
      return { sessions: [initial] };
    }
    return { sessions };
  });

  app.post('/api/chat/sessions', async (request, reply) => {
    const parsed = CreateChatSessionInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '会话标题无效' });
    }
    const session = deps.chatRepo.createSession(parsed.data.title);
    return reply.code(201).send({ session });
  });

  app.get('/api/chat/sessions/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = deps.chatRepo.getSessionWithTurns(id);
    if (!session) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '会话不存在' });
    }
    return { session };
  });

  app.post('/api/chat/sessions/:id/turns', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = SendChatTurnInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '消息格式有误'
      });
    }

    const session = deps.chatRepo.getSessionWithTurns(id);
    if (!session) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '会话不存在' });
    }

    const result = deps.brainRouter.submitChatTurn(id, parsed.data);
    return reply.code(201).send(result);
  });
}
