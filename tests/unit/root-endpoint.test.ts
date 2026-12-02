import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

/**
 * GET / must return safe service metadata (not the 404 handler) so Azure /
 * uptime probes hitting the bare origin succeed. No DB/Redis needed: the
 * handler never touches infrastructure and must not leak secrets.
 */
let app: Express;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL =
    process.env.DATABASE_URL ??
    'postgresql://flyt:flyt_secret@localhost:5432/flyt_db?schema=public';
  process.env.DIRECT_URL = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  process.env.REDIS_URL =
    process.env.REDIS_URL ?? 'redis://:flyt_redis_secret@localhost:6379';
  process.env.JWT_ACCESS_SECRET =
    process.env.JWT_ACCESS_SECRET ?? 'test-access-secret-min-32-characters!!';
  process.env.JWT_REFRESH_SECRET =
    process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret-min-32-characters!';

  const { loadEnv } = await import('../../src/config/env');
  loadEnv();
  const { createApp } = await import('../../src/app');
  app = createApp();
});

describe('GET / (service root)', () => {
  it('returns service name, environment, status and health reference', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.service).toBe('FLYT API');
    expect(res.body.data.environment).toBe('test');
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.health).toBe('/health');
    expect(res.body.data.apiBase).toBe('/api/v1');
  });

  it('does not expose secrets or infrastructure details', async () => {
    const res = await request(app).get('/');
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('JWT');
    expect(body).not.toContain('DATABASE_URL');
    expect(body).not.toContain('REDIS');
    expect(body).not.toContain('password');
    expect(body).not.toContain('localhost');
  });

  it('still returns NOT_FOUND for unknown routes', async () => {
    const res = await request(app).get('/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
