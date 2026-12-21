import { describe, expect, it } from 'bun:test';
import request from 'supertest';

import { InMemoryExtractRepository } from './helpers/in-memory-extract-repository';
import { brokerAuth, createTestApp } from './helpers/test-app';

describe('app', () => {
  it('answers the health check with a request id', async () => {
    const response = await request(createTestApp()).get('/api/v1/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers['x-request-id']).toBeTruthy();
  });

  it('returns a JSON 404 for an unknown route', async () => {
    const response = await request(createTestApp()).get('/what-is-this');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
  });

  it('returns a JSON 400 for a malformed JSON body', async () => {
    const response = await request(createTestApp())
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .set('Content-Type', 'application/json')
      .send('{not json');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('entity_parse_failed');
  });

  it('returns a JSON 413 for a body over the size limit', async () => {
    const tooBig = 'x'.repeat(2 * 1024 * 1024);
    const response = await request(createTestApp())
      .post('/api/v1/extract/cases')
      .set('Authorization', brokerAuth())
      .send({ caseName: tooBig, noOfApplicant: 1 });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('entity_too_large');
  });

  it('turns an async error into a JSON 500 without details', async () => {
    const extract = new InMemoryExtractRepository();
    extract.listCases = async () => {
      throw new Error('database is down');
    };
    const response = await request(createTestApp({ extract }))
      .get('/api/v1/extract/cases')
      .set('Authorization', brokerAuth());
    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong.' },
    });
  });
});
