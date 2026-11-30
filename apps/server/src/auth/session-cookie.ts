import { createHmac } from 'node:crypto';
import { timingSafeStringEqual } from './password-hasher.js';

export const SESSION_COOKIE_NAME = 'brain_hub_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

interface SessionPayload {
  sub: 'owner';
  exp: number;
}

function signPayload(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
}

export function issueSessionToken(secret: string, nowMs = Date.now()): string {
  const payload: SessionPayload = {
    sub: 'owner',
    exp: nowMs + SESSION_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(encoded, secret);
  return `${encoded}.${signature}`;
}

export function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowMs = Date.now()
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;

  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return false;

  const expectedSig = signPayload(encoded, secret);
  if (!timingSafeStringEqual(providedSig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    return parsed.sub === 'owner' && typeof parsed.exp === 'number' && parsed.exp > nowMs;
  } catch {
    return false;
  }
}
