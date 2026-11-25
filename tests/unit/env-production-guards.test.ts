import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/flyt',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  JWT_REFRESH_SECRET: 'y'.repeat(32),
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

  it('rejects development OTP provider in production', () => {
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'development',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: 'key',
      } as NodeJS.ProcessEnv),
    ).toThrow(/OTP_PROVIDER/);
  });

  it('rejects non-google Maps provider in production', () => {
    expect(() =>
      loadEnv({
        ...base,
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
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'msg',
        MAPS_PROVIDER: 'google',
        GOOGLE_MAPS_SERVER_API_KEY: '',
        GOOGLE_MAPS_API_KEY: '',
      } as NodeJS.ProcessEnv),
    ).toThrow(/GOOGLE_MAPS/);
  });
});
