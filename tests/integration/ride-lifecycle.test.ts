import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { RideStatus, UserType } from '@prisma/client';
import { loadEnv } from '../../src/config/env';
import { connectDatabase, disconnectDatabase, prisma } from '../../src/config/database';
import { connectRedis, disconnectRedis, getRedis } from '../../src/config/redis';
import { createApp } from '../../src/app';
import { generateOtp, hashOtp } from '../../src/common/utils/crypto';
import { env } from '../../src/config/env';

describe('Phase 5 ride lifecycle APIs', () => {
  const app = createApp();
  const suffix = Date.now().toString().slice(-8);
  const phoneA = `+91981${suffix}`;
  const phoneB = `+91982${suffix}`;
  const pickup = { lat: 17.4435, lng: 78.3772, address: 'Hitech City' };
  const drop = { lat: 17.4401, lng: 78.3489, address: 'Gachibowli' };

  let tokenA = '';
  let tokenB = '';
  let rideId = '';

  async function login(phone: string): Promise<string> {
    const send = await request(app).post('/api/v1/auth/send-otp').send({
      phone,
      userType: UserType.CUSTOMER,
    });
    expect(send.status).toBe(200);
    const otp = send.body.data.devOtp;
    const verify = await request(app).post('/api/v1/auth/verify-otp').send({
      phone,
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

    tokenA = await login(phoneA);
    tokenB = await login(phoneB);
  }, 60_000);

  afterAll(async () => {
    await disconnectRedis();
    await disconnectDatabase();
  });

  it('creates a ride and returns it from /rides/active', async () => {
    const card = await request(app)
      .post('/api/v1/rides/rate-card')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ pickup, drop, mode: 'STANDARD' });
    expect(card.status).toBe(200);
    const quoteId = card.body.data.options?.[0]?.quoteId;
    expect(quoteId).toBeTruthy();

    const created = await request(app)
      .post('/api/v1/rides')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        quoteId,
        paymentMethod: 'CASH',
        idempotencyKey: `phase5_${suffix}`,
      });
    expect([200, 201]).toContain(created.status);
    rideId = created.body.data.id;
    expect(created.body.data.startOtpHash).toBeUndefined();

    const active = await request(app)
      .get('/api/v1/rides/active')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(active.status).toBe(200);
    expect(active.body.data?.id).toBe(rideId);
    expect(active.body.data?.startOtpHash).toBeUndefined();
  }, 60_000);

  it('returns status and events for the owner', async () => {
    const status = await request(app)
      .get(`/api/v1/rides/${rideId}/status`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(status.status).toBe(200);
    expect(status.body.data.rideId).toBe(rideId);
    expect(status.body.data.status).toBeTruthy();
    expect(typeof status.body.data.statusVersion).toBe('number');

    const events = await request(app)
      .get(`/api/v1/rides/${rideId}/events`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(events.status).toBe(200);
    expect(Array.isArray(events.body.data.events)).toBe(true);
    expect(events.body.data.events.length).toBeGreaterThan(0);
  });

  it('lists customer history including the active ride', async () => {
    const list = await request(app)
      .get('/api/v1/rides')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.data.items)).toBe(true);
    expect(list.body.data.items.some((r: { id: string }) => r.id === rideId)).toBe(true);
  });

  it('blocks another customer from reading the ride (IDOR)', async () => {
    const res = await request(app)
      .get(`/api/v1/rides/${rideId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(403);
  });

  it('issues pickup OTP on ARRIVED and serves it only to the owning customer', async () => {
    const otp = generateOtp(env().OTP_LENGTH);
    const expiresAt = new Date(Date.now() + env().OTP_EXPIRY_SECONDS * 1000);
    await prisma.ride.update({
      where: { id: rideId },
      data: {
        status: RideStatus.ARRIVED,
        arrivedAt: new Date(),
        startOtpHash: hashOtp(otp, rideId),
        startOtpExpiresAt: expiresAt,
        startOtpAttempts: 0,
        statusVersion: { increment: 1 },
      },
    });
    await getRedis().set(`ride:otp:${rideId}`, otp, 'EX', env().OTP_EXPIRY_SECONDS);

    const forbidden = await request(app)
      .get(`/api/v1/rides/${rideId}/otp`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(forbidden.status).toBe(403);

    const ok = await request(app)
      .get(`/api/v1/rides/${rideId}/otp`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.otp).toBe(otp);

    const details = await request(app)
      .get(`/api/v1/rides/${rideId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(details.body.data.startOtpHash).toBeUndefined();
  });

  it('cancels atomically and rejects duplicate-effect cancel as idempotent', async () => {
    // Put ride back to a customer-cancellable state
    await prisma.ride.update({
      where: { id: rideId },
      data: {
        status: RideStatus.ACCEPTED,
        startOtpHash: null,
        startOtpExpiresAt: null,
      },
    });

    const cancel = await request(app)
      .post(`/api/v1/rides/${rideId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reasonCode: 'CHANGED_MIND', reasonText: 'Phase5 cancel' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toMatch(/CANCEL/i);

    const again = await request(app)
      .post(`/api/v1/rides/${rideId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reasonText: 'again' });
    expect(again.status).toBe(200);
    expect(again.body.data.status).toMatch(/CANCEL/i);

    const active = await request(app)
      .get('/api/v1/rides/active')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(active.status).toBe(200);
    expect(active.body.data).toBeNull();
  });

  it('rejects customer cancel after IN_PROGRESS', async () => {
    const card = await request(app)
      .post('/api/v1/rides/rate-card')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ pickup, drop, mode: 'STANDARD' });
    const quoteId = card.body.data.options?.[0]?.quoteId as string;
    const created = await request(app)
      .post('/api/v1/rides')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        quoteId,
        paymentMethod: 'CASH',
        idempotencyKey: `phase5_prog_${suffix}`,
      });
    expect([200, 201]).toContain(created.status);
    const activeRideId = created.body.data.id as string;

    await prisma.ride.update({
      where: { id: activeRideId },
      data: { status: RideStatus.IN_PROGRESS, startedAt: new Date() },
    });

    const cancel = await request(app)
      .post(`/api/v1/rides/${activeRideId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reasonText: 'too late' });
    expect(cancel.status).toBe(409);

    // cleanup
    await prisma.ride.update({
      where: { id: activeRideId },
      data: { status: RideStatus.CANCELLED, cancelledAt: new Date() },
    });
    await prisma.rideCancellation.upsert({
      where: { rideId: activeRideId },
      create: {
        rideId: activeRideId,
        cancelledBy: 'CUSTOMER',
        statusAtCancel: RideStatus.IN_PROGRESS,
        reasonText: 'test cleanup',
      },
      update: {},
    });
  }, 60_000);
});
