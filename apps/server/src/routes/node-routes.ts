import type { FastifyInstance } from 'fastify';
import type { NodeWsGateway } from '../realtime/node-ws-gateway.js';

export function registerNodeRoutes(
  app: FastifyInstance,
  deps: { nodeGateway: NodeWsGateway; geminiConfigured: boolean }
): void {
  app.get('/api/nodes', async () => {
    return {
      nodes: deps.nodeGateway.listNodeStatuses(),
      cloudGeminiConfigured: deps.geminiConfigured
    };
  });
}
