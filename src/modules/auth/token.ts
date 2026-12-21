import { createHmac, timingSafeEqual } from 'node:crypto';

export type AuthRole = 'broker' | 'borrower';

export type TokenPayload = {
  sub: string;
  role: AuthRole;
};

function encodePart(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function sign(secret: string, data: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

export function signToken(secret: string, payload: TokenPayload, days = 7): string {
  const header = encodePart({ alg: 'HS256', typ: 'JWT' });
  const exp = Math.floor(Date.now() / 1000) + days * 24 * 60 * 60;
  const body = encodePart({ sub: payload.sub, role: payload.role, exp });
  const signature = sign(secret, header + '.' + body).toString('base64url');
  return header + '.' + body + '.' + signature;
}

export function verifyToken(secret: string, token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const header = parts[0];
  const body = parts[1];
  const signature = parts[2];

  const expected = sign(secret, header + '.' + body);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length) return null;
  if (!timingSafeEqual(actual, expected)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (typeof decoded !== 'object' || decoded === null) return null;

  const data = decoded as { sub?: unknown; role?: unknown; exp?: unknown };
  if (typeof data.sub !== 'string' || data.sub.length === 0) return null;
  if (data.role !== 'broker' && data.role !== 'borrower') return null;
  if (typeof data.exp !== 'number') return null;
  if (data.exp <= Math.floor(Date.now() / 1000)) return null;

  return { sub: data.sub, role: data.role };
}
