import { hostname } from 'node:os';
import { BrainNodeClient } from './ws-node-client.js';

const client = new BrainNodeClient({
  hubWsUrl: process.env.BRAIN_HUB_WS_URL || 'ws://127.0.0.1:3777/ws/node',
  nodeToken: process.env.BRAIN_HUB_NODE_TOKEN || 'brain-node-dev-token',
  nodeId: process.env.BRAIN_NODE_ID || `mac-${hostname().toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
  nodeName: process.env.BRAIN_NODE_NAME || `Mac Antigravity (${hostname()})`,
  defaultModel: process.env.BRAIN_NODE_DEFAULT_MODEL || 'pro',
  defaultProjectId: process.env.BRAIN_NODE_DEFAULT_PROJECT_ID || ''
});

client.start();

const shutdown = () => {
  console.log('[brain-node] shutting down...');
  client.stop();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
