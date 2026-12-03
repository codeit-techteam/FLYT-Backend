import { afterEach, describe, expect, it } from 'vitest';
import { isDevFixedOtpEnabled, loadEnv } from '../../src/config/env';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/flyt',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  JWT_REFRESH_SECRET: 'y'.repeat(32),
};

const productionReady = {
  API_BASE_URL: 'https://flyt-api.example',
  ADMIN_APP_URL: 'https://admin.flyt.example',
  DATABASE_URL: 'postgresql://u:p@db.example:5432/flyt?sslmode=require',
  REDIS_URL: 'rediss://:secret@cache.example:10000',
  CORS_ORIGINS: 'https://app.flyt.example,https://admin.flyt.example',
  STORAGE_PROVIDER: 'azure',
  AZURE_STORAGE_ACCOUNT_NAME: 'flytproductionstorage',
};

describe('production env guards', () => {
  afterEach(() => {
    // Reset cached env between cases
    loadEnv({
      ...base,
      NODE_ENV: 'test',
      OTP_PROVIDER: 'development',
      MAPS_PROVIDER: 'development',
    } as NodeJS.ProcessEnv);
  });

  it('enables the fixed dev OTP only for the development provider outside production, or with the opt-in', () => {
    const cfg = {
      OTP_PROVIDER: 'development' as const,
      DEV_FIXED_OTP: '123456',
      ALLOW_DEV_FIXED_OTP_IN_PRODUCTION: false,
    };
    expect(isDevFixedOtpEnabled({ ...cfg, NODE_ENV: 'development' })).toBe(true);
    expect(isDevFixedOtpEnabled({ ...cfg, NODE_ENV: 'production' })).toBe(false);
    expect(
      isDevFixedOtpEnabled({ ...cfg, NODE_ENV: 'production', ALLOW_DEV_FIXED_OTP_IN_PRODUCTION: true }),
    ).toBe(true);
    expect(
      isDevFixedOtpEnabled({
        OTP_PROVIDER: 'msg91',
        DEV_FIXED_OTP: '123456',
        ALLOW_DEV_FIXED_OTP_IN_PRODUCTION: true,
        NODE_ENV: 'production',
      }),
    ).toBe(false);
  });

  it('requires DATABASE_URL, REDIS_URL, and JWT secrets at all times', () => {
    expect(() =>
      loadEnv({ ...base, DATABASE_URL: '' } as NodeJS.ProcessEnv),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      loadEnv({ ...base, REDIS_URL: '' } as NodeJS.ProcessEnv),
    ).toThrow(/REDIS_URL/);
    expect(() =>
      loadEnv({ ...base, JWT_ACCESS_SECRET: 'short' } as NodeJS.ProcessEnv),
    ).toThrow(/JWT_ACCESS_SECRET/);
    expect(() =>
      loadEnv({ ...base, JWT_REFRESH_SECRET: 'short' } as NodeJS.ProcessEnv),
    ).toThrow(/JWT_REFRESH_SECRET/);
  });

  it('accepts api and worker APP_ROLE and rejects unknown roles', () => {
    expect(loadEnv({ ...base, APP_ROLE: 'api' } as NodeJS.ProcessEnv).APP_ROLE).toBe('api');
    expect(loadEnv({ ...base, APP_ROLE: 'worker' } as NodeJS.ProcessEnv).APP_ROLE).toBe(
      'worker',
    );
    expect(() =>
      loadEnv({ ...base, APP_ROLE: 'web' } as NodeJS.ProcessEnv),
    ).toThrow(/APP_ROLE/);
  });

  it('rejects development OTP provider in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'development',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
      } as NodeJS.ProcessEnv),
    ).toThrow(/OTP_PROVIDER/);
  });

  it('allows development OTP provider in production only with the explicit fixed-OTP opt-in', () => {
    const loaded = loadEnv({
      ...base,
      ...productionReady,
      NODE_ENV: 'production',
      OTP_PROVIDER: 'development',
      ALLOW_DEV_FIXED_OTP_IN_PRODUCTION: 'true',
      DEV_FIXED_OTP: '123456',
      MAPS_PROVIDER: 'google',
      GOOGLE_MAPS_SERVER_API_KEY: 'key',
    } as NodeJS.ProcessEnv);
    expect(loaded.ALLOW_DEV_FIXED_OTP_IN_PRODUCTION).toBe(true);
    expect(loaded.DEV_FIXED_OTP).toBe('123456');
  });

  it('rejects the fixed-OTP opt-in when the provider is msg91', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        ALLOW_DEV_FIXED_OTP_IN_PRODUCTION: 'true',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
      } as NodeJS.ProcessEnv),
    ).toThrow(/ALLOW_DEV_FIXED_OTP_IN_PRODUCTION/);
  });

  it('rejects non-google Maps provider in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'development',
      } as NodeJS.ProcessEnv),
    ).toThrow(/MAPS_PROVIDER/);
  });

  it('requires a Google Maps server key in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: '',
        GOOGLE_MAPS_API_KEY: '',
      } as NodeJS.ProcessEnv),
    ).toThrow(/GOOGLE_MAPS/);
  });

  it('rejects localhost CORS origins in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
        CORS_ORIGINS: 'http://localhost:3000',
      } as NodeJS.ProcessEnv),
    ).toThrow(/CORS_ORIGINS/);
  });

  it('rejects localhost and non-https public URLs in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
        API_BASE_URL: 'http://localhost:5000',
      } as NodeJS.ProcessEnv),
    ).toThrow(/API_BASE_URL/);
  });

  it('rejects plaintext Redis in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
        REDIS_URL: 'redis://localhost:6379',
        REDIS_TLS: 'false',
      } as NodeJS.ProcessEnv),
    ).toThrow(/Redis/);
  });

  it('rejects Redis URLs without an explicit port in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
        REDIS_URL: 'rediss://:secret@cache.example',
      } as NodeJS.ProcessEnv),
    ).toThrow(/port/);
  });

  it('rejects Redis without a password in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
        REDIS_URL: 'rediss://cache.example:10000',
        REDIS_PASSWORD: '',
      } as NodeJS.ProcessEnv),
    ).toThrow(/password/i);
  });

  it('rejects a database URL without TLS in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        ...productionReady,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
        DATABASE_URL: 'postgresql://u:p@db.example:5432/flyt',
      } as NodeJS.ProcessEnv),
    ).toThrow(/DATABASE_URL/);
  });
});
