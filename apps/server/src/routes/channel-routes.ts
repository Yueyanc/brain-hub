import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { FeishuChannelAdapter } from '../channels/channel-adapter.js';

export function registerChannelRoutes(
  app: FastifyInstance,
  deps: { feishuAdapter: FeishuChannelAdapter }
): void {
  const oauthStates = new Set<string>();

  app.get('/api/channels/feishu/status', async () => {
    const status = await deps.feishuAdapter.getStatus();
    return { status };
  });

  app.get('/api/channels/feishu/recipients', async request => {
    const query = String((request.query as { q?: string }).q ?? '');
    const recipients = await deps.feishuAdapter.searchRecipients(query);
    return { recipients };
  });

  app.get('/api/channels/feishu/oauth/start', async (_request, reply) => {
    const state = randomBytes(16).toString('hex');
    oauthStates.add(state);
    setTimeout(() => oauthStates.delete(state), 10 * 60 * 1000).unref();

    const url = deps.feishuAdapter.getOAuthAuthorizeUrl(state);
    if (!url) {
      return reply.code(400).send({
        error: 'OAUTH_NOT_CONFIGURED',
        message: '请先在环境变量中配置 FEISHU_APP_ID、FEISHU_APP_SECRET 与 FEISHU_OAUTH_REDIRECT_URI'
      });
    }
    return { url };
  });

  app.get('/api/channels/feishu/oauth/callback', async (request, reply) => {
    const { code, state } = request.query as { code?: string; state?: string };
    if (!code || !state || !oauthStates.has(state)) {
      return reply.code(400).type('text/html; charset=utf-8').send(
        '<h2>飞书授权校验失败</h2><p>缺少授权码或 state 已过期，请返回 Brain Hub 重试。</p>'
      );
    }
    oauthStates.delete(state);

    const res = await deps.feishuAdapter.exchangeOAuthCode(code);
    if (!res.ok) {
      return reply.code(500).type('text/html; charset=utf-8').send(
        `<h2>飞书授权失败</h2><p>${res.error ?? '未知错误'}</p>`
      );
    }

    return reply.type('text/html; charset=utf-8').send(
      '<h2>飞书个人身份授权成功</h2><p>你现在可以关闭此窗口，返回 Brain Hub 刷新状态。</p><script>window.opener && window.opener.postMessage("feishu-oauth-ok", "*");</script>'
    );
  });
}
