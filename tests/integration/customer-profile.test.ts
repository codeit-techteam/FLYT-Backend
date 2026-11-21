import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { UserType } from '@prisma/client';
import { loadEnv } from '../../src/config/env';
import { connectDatabase, disconnectDatabase } from '../../src/config/database';
import { connectRedis, disconnectRedis, getRedis } from '../../src/config/redis';
import { createApp } from '../../src/app';

describe('Customer profile & preferences APIs', () => {
  const app = createApp();
  const suffix = Date.now().toString().slice(-8);
  const phone = `+91983${suffix}`;
  let token = '';
  let otherToken = '';

  async function login(p: string): Promise<string> {
    const send = await request(app).post('/api/v1/auth/send-otp').send({
      phone: p,
      userType: UserType.CUSTOMER,
    });
    expect(send.status).toBe(200);
    const otp = send.body.data.devOtp;
    const verify = await request(app).post('/api/v1/auth/verify-otp').send({
      phone: p,
      otp,
      userType: UserType.CUSTOMER,
    });
    expect(verify.status).toBe(200);
    return verify.body.data.accessToken as string;
  }

  beforeAll(async () => {
    loadEnv();
    await connectDatabase();
    await connectRedis();
    const redis = getRedis();
    const keys = await redis.keys('otp:rate:*');
    if (keys.length) await redis.del(...keys);

    token = await login(phone);
    otherToken = await login(`+91984${suffix}`);
  }, 60_000);

  afterAll(async () => {
    await disconnectRedis();
    await disconnectDatabase();
  });

  it('GET /customers/me returns the authenticated customer', async () => {
    const res = await request(app)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.phone).toBe(phone);
    expect(res.body.data.eligibility).toBeDefined();
  });

  it('PATCH /customers/me updates name and email', async () => {
    const email = `rider.${suffix}@example.com`;
    const res = await request(app)
      .patch('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        firstName: 'Asha',
        lastName: 'Rao',
        gender: 'FEMALE',
        dateOfBirth: '1995-04-12',
        email,
      });
    expect(res.status).toBe(200);
    expect(res.body.data.firstName).toBe('Asha');
    expect(res.body.data.lastName).toBe('Rao');
    expect(res.body.data.user.email).toBe(email);
  });

  it('rejects invalid profile updates', async () => {
    const res = await request(app)
      .patch('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'not-an-email' });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('uploads and clears an avatar', async () => {
    // 1x1 PNG
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const upload = await request(app)
      .post('/api/v1/customers/me/avatar')
      .set('Authorization', `Bearer ${token}`)
      .send({ imageBase64: pngBase64, mimeType: 'image/png', fileName: 'avatar.png' });
    expect(upload.status).toBe(201);
    expect(upload.body.data.avatarUrl).toMatch(/\/uploads\/customers\//);

    const me = await request(app)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.body.data.avatarUrl).toBeTruthy();

    const cleared = await request(app)
      .delete('/api/v1/customers/me/avatar')
      .set('Authorization', `Bearer ${token}`);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.avatarUrl).toBeNull();
  });

  it('reads and updates notification preferences', async () => {
    const get = await request(app)
      .get('/api/v1/customers/me/preferences')
      .set('Authorization', `Bearer ${token}`);
    expect(get.status).toBe(200);
    expect(get.body.data.notifications).toBeDefined();

    const patch = await request(app)
      .patch('/api/v1/customers/me/preferences')
      .set('Authorization', `Bearer ${token}`)
      .send({
        notifications: { push: true, email: false, inApp: true, sms: false },
      });
    expect(patch.status).toBe(200);
    expect(patch.body.data.notifications.sms).toBe(false);
    expect(patch.body.data.notifications.push).toBe(true);
  });

  it('cannot read another customer profile via ownership (token scoped)', async () => {
    const mine = await request(app)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`);
    const theirs = await request(app)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${otherToken}`);
    expect(mine.body.data.id).not.toBe(theirs.body.data.id);
    expect(theirs.body.data.user.phone).not.toBe(phone);
  });
});
