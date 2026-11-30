import { createBrainHubServer } from './app.js';
import { loadServerConfig } from './config.js';

async function main() {
  const config = loadServerConfig(process.env);
  const runtime = await createBrainHubServer({
    config,
    logger: true
  });

  const address = await runtime.app.listen({
    host: config.host,
    port: config.port
  });

  console.log(`[brain-hub] listening on ${address}`);
  console.log(`[brain-hub] database: ${config.dbPath}`);
  console.log(`[brain-hub] auth: ${config.authPassword ? 'enabled' : 'disabled (local dev)'}`);
  console.log(`[brain-hub] web ui: ${config.webDistDir ?? 'dev proxy mode (apps/web)'}`);

  const shutdown = async () => {
    console.log('[brain-hub] shutting down...');
    await runtime.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch(err => {
  console.error('[brain-hub] fatal startup error:', err);
  process.exit(1);
});
