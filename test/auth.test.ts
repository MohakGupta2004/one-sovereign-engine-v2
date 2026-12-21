import { describe, expect, it } from 'bun:test';
import request from 'supertest';

import { signToken, verifyToken } from '../src/modules/auth/token';
import { borrowerAuth, brokerAuth, createTestApp, testConfig } from './helpers/test-app';

const SECRET = testConfig.JWT_SECRET;

describe('token', () => {
  it('signs and verifies a token', () => {
    const token = signToken(SECRET, { sub: 'user-1', role: 'broker' });
    expect(verifyToken(SECRET, token)).toEqual({ sub: 'user-1', role: 'broker' });
  });

  it('rejects a tampered token', () => {
    const token = signToken(SECRET, { sub: 'user-1', role: 'borrower' });
    const parts = token.split('.');
    const fakeBody = Buffer.from(
      JSON.stringify({ sub: 'user-1', role: 'broker', exp: 9999999999 }),
    ).toString('base64url');
    expect(verifyToken(SECRET, parts[0] + '.' + fakeBody + '.' + parts[2])).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    const token = signToken('another-secret-another-secret', { sub: 'user-1', role: 'broker' });
    expect(verifyToken(SECRET, token)).toBeNull();
  });

  it('rejects an expired token', () => {
    const token = signToken(SECRET, { sub: 'user-1', role: 'broker' }, -1);
    expect(verifyToken(SECRET, token)).toBeNull();
  });

  it('rejects garbage', () => {
    expect(verifyToken(SECRET, 'not-a-token')).toBeNull();
  });
});

describe('route protection', () => {
  it('returns 401 without a token', async () => {
    const response = await request(createTestApp()).get('/api/v1/extract/cases');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('unauthorized');
  });

  it('returns 403 for a borrower token on a broker route', async () => {
    const response = await request(createTestApp())
      .get('/api/v1/extract/cases')
      .set('Authorization', borrowerAuth());
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('forbidden');
  });

  it('returns 403 for a broker token on a borrower route', async () => {
    const response = await request(createTestApp())
      .get('/api/v1/borrower/conversations')
      .set('Authorization', brokerAuth());
    expect(response.status).toBe(403);
  });

  it('returns 403 for a borrower token on the intake routes', async () => {
    const response = await request(createTestApp())
      .get('/api/v1/intakes')
      .set('Authorization', borrowerAuth());
    expect(response.status).toBe(403);
  });
});
