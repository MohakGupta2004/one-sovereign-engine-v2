import { describe, expect, it } from 'bun:test';
import request from 'supertest';

import { createTestApp } from './helpers/test-app';

const email = 'jane@example.com';
const password = 'correct-horse';

describe('auth routes', () => {
  it('rejects an invalid body with 400', async () => {
    const response = await request(createTestApp())
      .post('/api/v1/auth/register')
      .send({ email: 'not-an-email', password: 'short' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_body');
  });

  it('registers, logs in and never returns the password hash', async () => {
    const app = createTestApp();

    const registered = await request(app).post('/api/v1/auth/register').send({ email, password });
    expect(registered.status).toBe(201);
    expect(registered.body.token).toBeTruthy();
    expect(registered.body.user.email).toBe(email);
    expect(registered.body.user.password).toBeUndefined();

    const loggedIn = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.user.id).toBe(registered.body.user.id);
  });

  it('rejects a second account with the same email', async () => {
    const app = createTestApp();
    await request(app).post('/api/v1/auth/register').send({ email, password });
    const second = await request(app).post('/api/v1/auth/register').send({ email, password });
    expect(second.status).toBe(409);
  });

  it('gives the same 401 for an unknown email and a wrong password', async () => {
    const app = createTestApp();
    await request(app).post('/api/v1/auth/register').send({ email, password });

    const unknown = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password });
    const wrong = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'wrong-one' });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('needs a valid token to change the password', async () => {
    const response = await request(createTestApp())
      .patch('/api/v1/auth/password')
      .set('Authorization', 'Bearer not-a-real-token')
      .send({ password, newPassword: 'another-password' });
    expect(response.status).toBe(401);
  });

  it('changes the password for the logged-in user', async () => {
    const app = createTestApp();
    const registered = await request(app).post('/api/v1/auth/register').send({ email, password });

    const changed = await request(app)
      .patch('/api/v1/auth/password')
      .set('Authorization', `Bearer ${registered.body.token}`)
      .send({ password, newPassword: 'another-password' });
    expect(changed.status).toBe(200);

    const oldLogin = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'another-password' });
    expect(newLogin.status).toBe(200);
  });
});
