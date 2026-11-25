import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { RideStatus, RideType, UserType } from '@prisma/client';
import { loadEnv } from '../../src/config/env';
import { connectDatabase, disconnectDatabase, prisma } from '../../src/config/database';
import { connectRedis, disconnectRedis, getRedis } from '../../src/config/redis';
import { createApp } from '../../src/app';
import { scheduledDispatchJobId } from '../../src/infrastructure/queues/ride.queue';
import { cancelScheduledDispatch, getRideQueue } from '../../src/infrastructure/queues/ride.queue';

describe('Scheduled ride lifecycle (integration)', () => {
  const app = createApp();
  const suffix = Date.now().toString().slice(-8);
  const phone = `+91983${suffix}`;
  const pickup = { lat: 17.4435, lng: 78.3772, address: 'Hitech City' };
  const drop = { lat: 17.4401, lng: 78.3489, address: 'Gachibowli' };

  let token = '';
  let rideId = '';

  async function login(): Promise<string> {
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
    token = await login();
  }, 60_000);

  afterAll(async () => {
    if (rideId) {
      await cancelScheduledDispatch(rideId).catch(() => undefined);
      await prisma.ride.deleteMany({ where: { id: rideId } }).catch(() => undefined);
    }
    await disconnectRedis();
    await disconnectDatabase();
  });

  it('exposes public schedule policy', async () => {
    const res = await request(app).get('/api/v1/schedule-policy');
    expect(res.status).toBe(200);
    expect(res.body.data.enabled).toBeDefined();
    expect(res.body.data.minLeadMinutes).toBeGreaterThanOrEqual(5);
    expect(Array.isArray(res.body.data.reminderMinutes)).toBe(true);
  });

  it('creates a SCHEDULED ride with deferred dispatch job', async () => {
    const pickupAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    const card = await request(app)
      .post('/api/v1/rides/rate-card')
      .set('Authorization', `Bearer ${token}`)
      .send({
        pickup,
        drop,
        mode: 'STANDARD',
        scheduledPickupAt: pickupAt,
        timingPreference: 'DEPART',
      });

    // Maps may be unavailable in CI — allow controlled failure.
    if (card.status === 503 && card.body?.error?.code === 'MAPS_UNAVAILABLE') {
      expect(card.body.error.code).toBe('MAPS_UNAVAILABLE');
      return;
    }
    expect(card.status).toBe(200);
    const quoteId = card.body.data.options?.[0]?.quoteId;
    expect(quoteId).toBeTruthy();

    const created = await request(app)
      .post('/api/v1/rides')
      .set('Authorization', `Bearer ${token}`)
      .send({
        quoteId,
        paymentMethod: 'CASH',
        rideType: 'SCHEDULED',
        idempotencyKey: `sched_${suffix}`,
      });
    expect([200, 201]).toContain(created.status);
    rideId = created.body.data.id;
    expect(created.body.data.rideType).toBe(RideType.SCHEDULED);
    expect(created.body.data.status).toBe(RideStatus.SCHEDULED);
    expect(created.body.data.scheduledPickupAt).toBeTruthy();

    const job = await getRideQueue().getJob(scheduledDispatchJobId(rideId));
    expect(job).toBeTruthy();
  }, 90_000);

  it('forbids another customer from reading the scheduled ride', async () => {
    if (!rideId) return;
    const otherPhone = `+91984${suffix}`;
    const send = await request(app).post('/api/v1/auth/send-otp').send({
      phone: otherPhone,
      userType: UserType.CUSTOMER,
    });
    const otp = send.body.data.devOtp;
    const verify = await request(app).post('/api/v1/auth/verify-otp').send({
      phone: otherPhone,
      otp,
      userType: UserType.CUSTOMER,
    });
    const otherToken = verify.body.data.accessToken as string;

    const res = await request(app)
      .get(`/api/v1/rides/${rideId}`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect([403, 404]).toContain(res.status);
  }, 60_000);

  it('cancels scheduled ride and removes dispatch job', async () => {
    if (!rideId) return;
    const res = await request(app)
      .post(`/api/v1/rides/${rideId}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reasonCode: 'CHANGED_PLANS' });
    expect([200, 201]).toContain(res.status);
    expect(res.body.data.status).toBe(RideStatus.CANCELLED);

    const job = await getRideQueue().getJob(scheduledDispatchJobId(rideId));
    expect(job).toBeFalsy();
  }, 60_000);
});
