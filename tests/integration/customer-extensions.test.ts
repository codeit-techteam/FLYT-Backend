import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { UserType } from '@prisma/client';
import { loadEnv } from '../../src/config/env';
import { connectDatabase, disconnectDatabase, prisma } from '../../src/config/database';
import { connectRedis, disconnectRedis, getRedis } from '../../src/config/redis';
import { createApp } from '../../src/app';

describe('Customer extensions: delete, places, payments, feedback', () => {
  const app = createApp();
  const suffix = Date.now().toString().slice(-8);
  const phone = `+91985${suffix}`;
  let token = '';
  let customerId = '';
  let rideId = '';
  let pilotId = '';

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
    const me = await request(app)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`);
    customerId = me.body.data.id;

    // Seed a completed ride with a pilot for rating/tip tests.
    const pilotUser = await prisma.user.create({
      data: {
        phone: `+91986${suffix}`,
        userType: 'PILOT',
        status: 'ACTIVE',
      },
    });
    const pilot = await prisma.pilot.create({
      data: {
        userId: pilotUser.id,
        pilotNumber: `PLTTEST${suffix}`,
        firstName: 'Test',
        lastName: 'Pilot',
        status: 'ACTIVE',
      },
    });
    pilotId = pilot.id;

    const category = await prisma.serviceCategory.findFirst({ where: { isActive: true } });
    expect(category).toBeTruthy();

    const ride = await prisma.ride.create({
      data: {
        rideNumber: `TST${suffix}`,
        customerId,
        pilotId,
        serviceCategoryId: category!.id,
        status: 'PAID',
        mode: 'STANDARD',
        pickupLat: 17.44,
        pickupLng: 78.38,
        dropLat: 17.43,
        dropLng: 78.35,
        estimatedFare: 120,
        finalFare: 120,
        completedAt: new Date(),
      },
    });
    rideId = ride.id;
  }, 60_000);

  afterAll(async () => {
    await disconnectRedis();
    await disconnectDatabase();
  });

  it('persists profession and preferred language', async () => {
    const res = await request(app)
      .patch('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        firstName: 'Neha',
        profession: 'educator',
        preferredLanguage: 'hi',
      });
    expect(res.status).toBe(200);
    expect(res.body.data.profession).toBe('educator');
    expect(res.body.data.preferredLanguage).toBe('hi');
  });

  it('CRUD saved places', async () => {
    const created = await request(app)
      .post('/api/v1/customers/me/saved-places')
      .set('Authorization', `Bearer ${token}`)
      .send({
        kind: 'OTHER',
        label: 'Gym',
        address: 'Jubilee Hills',
        latitude: 17.43,
        longitude: 78.41,
      });
    expect(created.status).toBe(201);
    const placeId = created.body.data.id;

    const listed = await request(app)
      .get('/api/v1/customers/me/saved-places')
      .set('Authorization', `Bearer ${token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.some((p: { id: string }) => p.id === placeId)).toBe(true);

    const deleted = await request(app)
      .delete(`/api/v1/customers/me/saved-places/${placeId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(deleted.status).toBe(200);
  });

  it('CRUD payment methods', async () => {
    const created = await request(app)
      .post('/api/v1/customers/me/payment-methods')
      .set('Authorization', `Bearer ${token}`)
      .send({
        type: 'UPI',
        label: 'Personal UPI',
        vpa: `neha${suffix}@upi`,
        fingerprint: `fp_${suffix}`,
        isDefault: true,
      });
    expect(created.status).toBe(201);
    const methodId = created.body.data.id;

    const listed = await request(app)
      .get('/api/v1/customers/me/payment-methods')
      .set('Authorization', `Bearer ${token}`);
    expect(listed.body.data.some((m: { id: string }) => m.id === methodId)).toBe(true);

    const deleted = await request(app)
      .delete(`/api/v1/customers/me/payment-methods/${methodId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(deleted.status).toBe(200);
  });

  it('submits a ride rating', async () => {
    const res = await request(app)
      .post(`/api/v1/rides/${rideId}/rating`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        captainId: pilotId,
        stars: 5,
        tags: ['Polite'],
        idempotencyKey: `rate_${suffix}`,
      });
    expect([200, 201]).toContain(res.status);
    expect(res.body.data.stars).toBe(5);

    const again = await request(app)
      .post(`/api/v1/rides/${rideId}/rating`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        captainId: pilotId,
        stars: 5,
        tags: ['Polite'],
        idempotencyKey: `rate_${suffix}`,
      });
    expect([200, 201]).toContain(again.status);
  });

  it('creates and verifies a tip', async () => {
    const created = await request(app)
      .post(`/api/v1/rides/${rideId}/tips`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        captainId: pilotId,
        amount: 20,
        currency: 'INR',
        paymentMethodId: 'pm_upi',
        idempotencyKey: `tip_${suffix}`,
      });
    expect([200, 201]).toContain(created.status);
    const orderId = created.body.data.orderId;

    const verified = await request(app)
      .post(`/api/v1/rides/${rideId}/tips/${orderId}/verify`)
      .set('Authorization', `Bearer ${token}`)
      .send({ idempotencyKey: `tip_${suffix}` });
    expect(verified.status).toBe(200);
    expect(verified.body.data.status).toBe('paid');
    expect(verified.body.data.transactionId).toBeTruthy();
  });

  it('soft-deletes the customer account', async () => {
    const res = await request(app)
      .delete('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toBe(true);

    const me = await request(app)
      .get('/api/v1/customers/me')
      .set('Authorization', `Bearer ${token}`);
    expect([401, 403]).toContain(me.status);
  });
});
