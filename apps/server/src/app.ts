import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  ChatRepository,
  FeishuSyncRepository,
  NodeRepository,
  openBrainDatabase,
  SettingRepository,
  TaskRepository,
  TriggerRepository,
  type BrainDatabase
} from '@brain-hub/db';
import { createAuthPreHandler } from './auth/auth-guard.js';
import type { FeishuChannelAdapter } from './channels/channel-adapter.js';
import { HybridFeishuAdapter } from './channels/feishu-adapter.js';
import type { ServerConfig } from './config.js';
import { BrainRouter } from './executors/brain-router.js';
import { RealtimeEventBus } from './realtime/event-bus.js';
import { NodeWsGateway } from './realtime/node-ws-gateway.js';
import { registerAuthRoutes } from './routes/auth-routes.js';
import { registerChannelRoutes } from './routes/channel-routes.js';
import { registerChatRoutes } from './routes/chat-routes.js';
import { registerFeishuSyncRoutes } from './routes/feishu-sync-routes.js';
import { registerNodeRoutes } from './routes/node-routes.js';
import { registerStreamRoutes } from './routes/stream-routes.js';
import { registerSystemRoutes } from './routes/system-routes.js';
import { registerTaskRoutes } from './routes/task-routes.js';
import { registerTriggerRoutes } from './routes/trigger-routes.js';
import { FeishuSyncService } from './sync/feishu-sync-service.js';
import { VersionService, type ReleaseFetcher } from './system/version-service.js';
import { TriggerDispatcher } from './workflows/trigger-dispatcher.js';

export interface BrainHubRuntime {
  app: FastifyInstance;
  db: BrainDatabase;
  eventBus: RealtimeEventBus;
  nodeGateway: NodeWsGateway;
  feishuSyncService: FeishuSyncService;
  close(): Promise<void>;
}

export interface CreateBrainHubOptions {
  config: ServerConfig;
  feishuAdapter?: FeishuChannelAdapter;
  releaseFetcher?: ReleaseFetcher;
  logger?: boolean;
}

export async function createBrainHubServer(
  options: CreateBrainHubOptions
): Promise<BrainHubRuntime> {
  const { config } = options;
  const db = openBrainDatabase(config.dbPath);
  const taskRepo = new TaskRepository(db);
  const triggerRepo = new TriggerRepository(db);
  const chatRepo = new ChatRepository(db);
  const nodeRepo = new NodeRepository(db);
  const settingRepo = new SettingRepository(db);
  const feishuSyncRepo = new FeishuSyncRepository(db);

  const eventBus = new RealtimeEventBus();
  const nodeGateway = new NodeWsGateway(config.nodeToken, nodeRepo, eventBus);
  const feishuAdapter =
    options.feishuAdapter ?? new HybridFeishuAdapter(config.feishu, settingRepo);

  const brainRouter = new BrainRouter(
    chatRepo,
    taskRepo,
    nodeGateway,
    eventBus,
    config.gemini,
    feishuSyncRepo
  );
  const feishuSyncService = new FeishuSyncService(
    config.feishu,
    feishuAdapter,
    feishuSyncRepo,
    taskRepo,
    settingRepo,
    eventBus,
    brainRouter
  );
  const triggerDispatcher = new TriggerDispatcher(
    taskRepo,
    triggerRepo,
    feishuAdapter,
    brainRouter,
    eventBus
  );
  const versionService = new VersionService(db, config.build, options.releaseFetcher);

  const app = Fastify({
    logger: options.logger ?? false
  });

  await app.register(fastifyCookie);

  const authCtx = {
    authRequired: Boolean(config.authPassword),
    sessionSecret: config.sessionSecret
  };

  // Allow token-based /api/ingest/tasks without web session cookie
  app.addHook('preHandler', async (request, reply) => {
    const path = request.url.split('?')[0] ?? request.url;
    if (path === '/api/ingest/tasks') return;
    await createAuthPreHandler(authCtx)(request, reply);
  });

  app.get('/api/health', async () => ({
    ok: true,
    service: 'brain-hub',
    version: config.build.version,
    commitSha: config.build.commitSha,
    buildType: config.build.buildType,
    timestamp: new Date().toISOString(),
    onlineNodes: nodeGateway.listNodeStatuses().filter(n => n.online).length
  }));

  registerAuthRoutes(app, { authCtx, authPassword: config.authPassword });
  registerTaskRoutes(app, {
    taskRepo,
    triggerDispatcher,
    eventBus,
    nodeToken: config.nodeToken
  });
  registerTriggerRoutes(app, { triggerRepo, triggerDispatcher });
  registerChannelRoutes(app, { feishuAdapter });
  registerFeishuSyncRoutes(app, { feishuSyncService });
  registerChatRoutes(app, { chatRepo, brainRouter });
  registerNodeRoutes(app, {
    nodeGateway,
    geminiConfigured: Boolean(config.gemini.apiKey)
  });
  registerSystemRoutes(app, { versionService });
  registerStreamRoutes(app, { eventBus });

  // Serve built frontend bundle on the same port in production (zero CORS)
  if (config.webDistDir) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/'
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/ws/')) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: '接口不存在' });
      }
      return reply.sendFile('index.html');
    });
  }

  // Attach generation-isolated Node WebSocket upgrade handler to Fastify's HTTP server
  app.server.on('upgrade', (request, socket, head) => {
    nodeGateway.handleUpgrade(request, socket, head);
  });

  // Start background Feishu real-time listener / incremental pollers if enabled in persisted settings
  feishuSyncService.start();

  return {
    app,
    db,
    eventBus,
    nodeGateway,
    feishuSyncService,
    async close() {
      feishuSyncService.stop();
      nodeGateway.closeAll();
      await app.close();
      db.close();
    }
  };
}
