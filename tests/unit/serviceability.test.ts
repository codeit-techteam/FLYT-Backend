import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env';
import { checkServiceability, serviceAreaEnforced } from '../../src/modules/maps/services/serviceability.service';

const base = {
  DATABASE_URL: 'postgresql://flyt:flyt@localhost:5432/flyt_db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'test-access-secret-min-32-characters!!',
  JWT_REFRESH_SECRET: 'test-refresh-secret-min-32-characters!',
};

const KOLKATA = { lat: 22.5958, lng: 88.2636 };
const HYDERABAD = { lat: 17.4435, lng: 78.3772 };
const CHENNAI = { lat: 13.0827, lng: 80.2707 };

afterEach(() => {
  loadEnv({ ...process.env, NODE_ENV: 'test', SERVICE_AREA_ENFORCEMENT: undefined });
});

describe('service area', () => {
  it('allows Kolkata as a configured zone even when development enforcement is off', () => {
    loadEnv({ ...base, NODE_ENV: 'development', SERVICE_AREA_ENFORCEMENT: 'false' });
    expect(serviceAreaEnforced()).toBe(false);
    const kolkata = checkServiceability(KOLKATA.lat, KOLKATA.lng);
    expect(kolkata.serviceable).toBe(true);
    expect(kolkata.configuredZone).toBe(true);
    expect(kolkata.launchCity).toBe('Kolkata');
    expect(kolkata.pilotMessage).toBeNull();
  });

  it('allows Kolkata and Hyderabad when enforcement is on, and still blocks unserved cities', () => {
    loadEnv({ ...base, NODE_ENV: 'development', SERVICE_AREA_ENFORCEMENT: 'true' });
    const kolkata = checkServiceability(KOLKATA.lat, KOLKATA.lng);
    expect(kolkata.serviceable).toBe(true);
    expect(kolkata.configuredZone).toBe(true);
    expect(kolkata.launchCity).toBe('Kolkata');
    const hyderabad = checkServiceability(HYDERABAD.lat, HYDERABAD.lng);
    expect(hyderabad.serviceable).toBe(true);
    expect(hyderabad.configuredZone).toBe(true);
    const chennai = checkServiceability(CHENNAI.lat, CHENNAI.lng);
    expect(chennai.reason).toBe('OUTSIDE_SERVICE_AREA');
    expect(chennai.pilotMessage).toBe('FLYT is not available in this area yet');
  });

  it('cannot disable enforcement in production', () => {
    loadEnv({
      ...base,
      NODE_ENV: 'production',
      SERVICE_AREA_ENFORCEMENT: 'false',
      OTP_PROVIDER: 'msg91',
      MSG91_AUTH_KEY: 'test-msg91',
      MAPS_PROVIDER: 'google',
      GOOGLE_MAPS_SERVER_API_KEY: 'test-maps-key',
      CORS_ORIGINS: 'https://app.flyt.example',
      API_BASE_URL: 'https://flyt-api.example',
      ADMIN_APP_URL: 'https://admin.flyt.example',
      DATABASE_URL: 'postgresql://flyt:flyt@db.example:5432/flyt_db?sslmode=require',
      REDIS_URL: 'rediss://:secret@cache.example:10000',
      STORAGE_PROVIDER: 'azure',
      AZURE_STORAGE_ACCOUNT_NAME: 'flytproductionstorage',
    });
    expect(serviceAreaEnforced()).toBe(true);
    expect(checkServiceability(CHENNAI.lat, CHENNAI.lng).serviceable).toBe(false);
    expect(checkServiceability(KOLKATA.lat, KOLKATA.lng).serviceable).toBe(true);
  });

  it('rejects coordinates outside India', () => {
    loadEnv({ ...base, NODE_ENV: 'development', SERVICE_AREA_ENFORCEMENT: 'false' });
    expect(checkServiceability(40.7, -74).reason).toBe('OUTSIDE_COUNTRY');
  });
});
