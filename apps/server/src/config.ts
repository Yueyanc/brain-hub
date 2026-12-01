import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const ServerEnvSchema = z.object({
  BRAIN_HUB_HOST: z.string().default('127.0.0.1'),
  BRAIN_HUB_PORT: z.coerce.number().int().min(0).max(65535).default(3777),
  BRAIN_HUB_DB_PATH: z.string().default('./data/brain-hub.db'),
  BRAIN_HUB_AUTH_PASSWORD: z.string().default(''),
  BRAIN_HUB_SESSION_SECRET: z.string().default(''),
  BRAIN_HUB_NODE_TOKEN: z.string().default('brain-node-dev-token'),
  BRAIN_HUB_WEB_DIST_DIR: z.string().default(''),
  FEISHU_MODE: z.enum(['auto', 'lark-cli', 'openapi', 'disabled']).default('auto'),
  FEISHU_LARK_CLI_PROFILE: z.string().default('brain'),
  FEISHU_APP_ID: z.string().default(''),
  FEISHU_APP_SECRET: z.string().default(''),
  FEISHU_OAUTH_REDIRECT_URI: z.string().default(''),
  FEISHU_OAUTH_SCOPES: z
    .string()
    .default(
      'offline_access im:chat:read im:message:readonly im:message.send_as_user im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user'
    ),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  BRAIN_HUB_VERSION: z.string().default('v0.2.0-dev'),
  BRAIN_HUB_COMMIT: z.string().default('local'),
  BRAIN_HUB_BUILD_DATE: z.string().default(''),
  BRAIN_HUB_BUILD_TYPE: z.enum(['release', 'source']).default('source'),
  BRAIN_HUB_GITHUB_REPO: z.string().default('Yueyanc/brain-hub')
});

export interface ServerConfig {
  host: string;
  port: number;
  dbPath: string;
  authPassword: string;
  sessionSecret: string;
  nodeToken: string;
  webDistDir: string | null;
  feishu: {
    mode: 'auto' | 'lark-cli' | 'openapi' | 'disabled';
    larkCliProfile: string;
    appId: string;
    appSecret: string;
    oauthRedirectUri: string;
    oauthScopes: string;
  };
  gemini: {
    apiKey: string;
    model: string;
  };
  build: {
    version: string;
    commitSha: string;
    buildDate: string;
    buildType: 'release' | 'source';
    githubRepo: string;
  };
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = ServerEnvSchema.parse(env);
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const defaultWebDist = resolve(currentDir, '../../web/dist');
  const candidateWebDist = parsed.BRAIN_HUB_WEB_DIST_DIR
    ? resolve(parsed.BRAIN_HUB_WEB_DIST_DIR)
    : defaultWebDist;

  return {
    host: parsed.BRAIN_HUB_HOST,
    port: parsed.BRAIN_HUB_PORT,
    dbPath: parsed.BRAIN_HUB_DB_PATH,
    authPassword: parsed.BRAIN_HUB_AUTH_PASSWORD.trim(),
    sessionSecret: parsed.BRAIN_HUB_SESSION_SECRET.trim() || randomBytes(32).toString('hex'),
    nodeToken: parsed.BRAIN_HUB_NODE_TOKEN.trim(),
    webDistDir: existsSync(candidateWebDist) ? candidateWebDist : null,
    feishu: {
      mode: parsed.FEISHU_MODE,
      larkCliProfile: parsed.FEISHU_LARK_CLI_PROFILE.trim() || 'brain',
      appId: parsed.FEISHU_APP_ID.trim(),
      appSecret: parsed.FEISHU_APP_SECRET.trim(),
      oauthRedirectUri: parsed.FEISHU_OAUTH_REDIRECT_URI.trim(),
      oauthScopes: parsed.FEISHU_OAUTH_SCOPES.trim()
    },
    gemini: {
      apiKey: parsed.GEMINI_API_KEY.trim(),
      model: parsed.GEMINI_MODEL.trim() || 'gemini-2.5-flash'
    },
    build: {
      version: parsed.BRAIN_HUB_VERSION.trim() || 'v0.2.0-dev',
      commitSha: parsed.BRAIN_HUB_COMMIT.trim() || 'local',
      buildDate: parsed.BRAIN_HUB_BUILD_DATE.trim(),
      buildType: parsed.BRAIN_HUB_BUILD_TYPE,
      githubRepo: parsed.BRAIN_HUB_GITHUB_REPO.trim() || 'Yueyanc/brain-hub'
    }
  };
}
