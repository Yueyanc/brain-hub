import type { FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_COOKIE_NAME, verifySessionToken } from './session-cookie.js';

export interface AuthContext {
  authRequired: boolean;
  sessionSecret: string;
}

const PUBLIC_API_PREFIXES = ['/api/health', '/api/auth/', '/api/channels/feishu/oauth/callback'];

export function isRequestAuthenticated(request: FastifyRequest, ctx: AuthContext): boolean {
  if (!ctx.authRequired) return true;
  const cookieValue = request.cookies?.[SESSION_COOKIE_NAME];
  return verifySessionToken(cookieValue, ctx.sessionSecret);
}

export function createAuthPreHandler(ctx: AuthContext) {
  return async function authPreHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!ctx.authRequired) return;
    const urlPath = request.url.split('?')[0] ?? request.url;
    if (!urlPath.startsWith('/api/')) return;
    if (PUBLIC_API_PREFIXES.some(prefix => urlPath === prefix || urlPath.startsWith(prefix))) {
      return;
    }

    if (!isRequestAuthenticated(request, ctx)) {
      reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: '请先登录 Brain Hub'
      });
    }
  };
}
