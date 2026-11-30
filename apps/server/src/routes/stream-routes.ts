import type { FastifyInstance } from 'fastify';
import type { RealtimeEvent } from '@brain-hub/protocol';
import type { RealtimeEventBus } from '../realtime/event-bus.js';

export function registerStreamRoutes(
  app: FastifyInstance,
  deps: { eventBus: RealtimeEventBus }
): void {
  app.get('/api/events', async (request, reply) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const writeEvent = (event: RealtimeEvent) => {
      raw.write(`event: ${event.type}\n`);
      raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    writeEvent({
      type: 'system.heartbeat',
      timestamp: new Date().toISOString()
    });

    const unsubscribe = deps.eventBus.subscribe(writeEvent);
    const heartbeatTimer = setInterval(() => {
      writeEvent({
        type: 'system.heartbeat',
        timestamp: new Date().toISOString()
      });
    }, 25_000);

    request.raw.on('close', () => {
      clearInterval(heartbeatTimer);
      unsubscribe();
    });
  });
}
