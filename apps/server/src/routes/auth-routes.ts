import type { FastifyInstance } from 'fastify';
import { LoginInputSchema } from '@brain-hub/protocol';
import { isRequestAuthenticated, type AuthContext } from '../auth/auth-guard.js';
import { timingSafeStringEqual } from '../auth/password-hasher.js';
import { issueSessionToken, SESSION_COOKIE_NAME } from '../auth/session-cookie.js';

export function registerAuthRoutes(
  app: FastifyInstance,
  params: { authCtx: AuthContext; authPassword: string }
): void {
  app.get('/api/auth/status', async request => {
    return {
      authRequired: params.authCtx.authRequired,
      authenticated: isRequestAuthenticated(request, params.authCtx)
    };
  });

  app.post('/api/auth/login', async (request, reply) => {
    if (!params.authCtx.authRequired) {
      return { ok: true, authenticated: true };
    }
    const parsed = LoginInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '无效的登录请求'
      });
    }

    if (!timingSafeStringEqual(parsed.data.password, params.authPassword)) {
      return reply.code(401).send({
        error: 'INVALID_CREDENTIALS',
        message: '密码不正确'
      });
    }

    const token = issueSessionToken(params.authCtx.sessionSecret);
    reply.setCookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 14
    });

    return { ok: true, authenticated: true };
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });
}
