import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { UserType } from '@prisma/client';
import { loadEnv } from '../../src/config/env';
import { connectDatabase, disconnectDatabase, prisma } from '../../src/config/database';
import { connectRedis, disconnectRedis, getRedis } from '../../src/config/redis';
import { createApp } from '../../src/app';

/**
 * End-to-end customer booking foundation against a live local stack.
 * Uses development OTP and the configured maps provider (google or development).
 */
describe('Customer maps + booking foundation', () => {
  const app = createApp();
  const suffix = Date.now().toString().slice(-8);
  const phone = `+91971${suffix}`;
  const pickup = { lat: 17.4435, lng: 78.3772, address: 'Hitech City, Hyderabad' };
  const drop = { lat: 17.4401, lng: 78.3489, address: 'Gachibowli, Hyderabad' };

  let accessToken = '';
  let quoteId = '';
  let rideId = '';

  beforeAll(async () => {
    loadEnv();
    await connectDatabase();
    await connectRedis();
    const redis = getRedis();
    const keys = await redis.keys('otp:rate:*');
    if (keys.length) await redis.del(...keys);

    const send = await request(app).post('/api/v1/auth/send-otp').send({
      phone,
      userType: UserType.CUSTOMER,
    });
    expect(send.status).toBe(200);
    const otp = send.body.data.devOtp;
    expect(otp).toBeTruthy();

    const verify = await request(app).post('/api/v1/auth/verify-otp').send({
      phone,
      otp,
      userType: UserType.CUSTOMER,
    });
    expect(verify.status).toBe(200);
    accessToken = verify.body.data.accessToken;
    expect(accessToken).toBeTruthy();
  }, 30_000);

  afterAll(async () => {
    await disconnectRedis();
    await disconnectDatabase();
  });

  it('rejects invalid route coordinates', async () => {
    const res = await request(app)
      .post('/api/v1/maps/routes/compute')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        origin: { lat: 120, lng: 78 },
        destination: drop,
      });
    expect([400, 422]).toContain(res.status);
  });

  it('computes a route between pickup and destination', async () => {
    const res = await request(app)
      .post('/api/v1/maps/routes/compute')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        origin: { lat: pickup.lat, lng: pickup.lng },
        destination: { lat: drop.lat, lng: drop.lng },
      });
    expect(res.status).toBe(200);
    expect(res.body.data.distanceMeters).toBeGreaterThan(500);
    expect(res.body.data.durationSeconds).toBeGreaterThan(30);
    expect(res.body.data.polyline || res.body.data.distanceKm).toBeTruthy();
  }, 30_000);

  it('autocompletes places and resolves place details', async () => {
    const auto = await request(app)
      .get('/api/v1/maps/places/autocomplete')
      .query({ q: 'airport', lat: pickup.lat, lng: pickup.lng, sessionToken: `test_${suffix}` })
      .set('Authorization', `Bearer ${accessToken}`);
    expect(auto.status).toBe(200);
    const suggestions = auto.body.data?.suggestions ?? auto.body.data;
    expect(Array.isArray(suggestions) ? suggestions.length : 0).toBeGreaterThan(0);

    const placeId =
      (Array.isArray(suggestions) ? suggestions[0]?.placeId : undefined) ??
      auto.body.data?.suggestions?.[0]?.placeId;
    expect(placeId).toBeTruthy();

    const details = await request(app)
      .get(`/api/v1/maps/places/${encodeURIComponent(placeId)}`)
      .query({ sessionToken: `test_${suffix}` })
      .set('Authorization', `Bearer ${accessToken}`);
    expect(details.status).toBe(200);
    expect(details.body.data.location.lat).toBeGreaterThan(10);
    expect(details.body.data.location.lng).toBeGreaterThan(70);
  }, 30_000);

  it('reverse-geocodes pickup coordinates', async () => {
    const res = await request(app)
      .get('/api/v1/maps/reverse-geocode')
      .query({ lat: pickup.lat, lng: pickup.lng })
      .set('Authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(String(res.body.data.formattedAddress || '').length).toBeGreaterThan(3);
  }, 20_000);

  it('returns a rate card with bookable quote ids', async () => {
    const res = await request(app)
      .post('/api/v1/rides/rate-card')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        pickup,
        drop,
        mode: 'STANDARD',
        serviceCategoryCodes: ['AUTO_STANDARD', 'BIKE_STANDARD', 'CAB_MINI'],
      });
    expect(res.status).toBe(200);
    expect(res.body.data.options?.length).toBeGreaterThan(0);
    const first = res.body.data.options[0];
    expect(first.quoteId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(first.breakdown.total).toBeGreaterThan(0);
    quoteId = first.quoteId;
  }, 45_000);

  it('creates a ride from the fare quote and persists it', async () => {
    expect(quoteId).toBeTruthy();
    const idempotencyKey = `e2e_ride_${suffix}`;
    const res = await request(app)
      .post('/api/v1/rides')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        quoteId,
        paymentMethod: 'CASH',
        idempotencyKey,
      });
    expect([200, 201]).toContain(res.status);
    rideId = res.body.data.id;
    expect(rideId).toBeTruthy();

    const dbRide = await prisma.ride.findUnique({ where: { id: rideId } });
    expect(dbRide).toBeTruthy();
    expect(dbRide?.fareQuoteId).toBe(quoteId);

    // Duplicate idempotent create returns the same ride.
    const again = await request(app)
      .post('/api/v1/rides')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        quoteId,
        paymentMethod: 'CASH',
        idempotencyKey,
      });
    expect([200, 201]).toContain(again.status);
    expect(again.body.data.id).toBe(rideId);
  }, 30_000);

  it('fetches the created ride details', async () => {
    const res = await request(app)
      .get(`/api/v1/rides/${rideId}`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(rideId);
  });

  it('blocks a second concurrent booking while a ride is active', async () => {
    const card = await request(app)
      .post('/api/v1/rides/rate-card')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pickup, drop, mode: 'STANDARD' });
    expect(card.status).toBe(200);
    const nextQuote = card.body.data.options?.[0]?.quoteId;
    if (!nextQuote) return;

    const res = await request(app)
      .post('/api/v1/rides')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        quoteId: nextQuote,
        paymentMethod: 'CASH',
        idempotencyKey: `e2e_dup_${suffix}`,
      });
    expect([400, 409]).toContain(res.status);
  }, 45_000);

  it('cancels the active ride', async () => {
    const res = await request(app)
      .post(`/api/v1/rides/${rideId}/cancel`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ reasonText: 'E2E cleanup' });
    expect(res.status).toBe(200);
    const dbRide = await prisma.ride.findUnique({ where: { id: rideId } });
    expect(dbRide?.status).toMatch(/CANCEL/i);
  });
});
