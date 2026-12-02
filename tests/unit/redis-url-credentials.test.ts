import { describe, expect, it } from 'vitest';
import { decodeUrlCredential } from '../../src/common/utils/url-credentials';
import { loadEnv } from '../../src/config/env';
import { getBullConnection } from '../../src/infrastructure/queues/connection';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/flyt',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  JWT_REFRESH_SECRET: 'y'.repeat(32),
};

describe('decodeUrlCredential', () => {
  it('decodes WHATWG URL percent-encoding in passwords', () => {
    // Node encodes a trailing "=" in a URL password as "%3D"; Azure Managed
    // Redis keys end in "=", so the encoded form fails AUTH (WRONGPASS).
    const url = new URL('rediss://:abc-DEF_123=@cache.example:10000');
    expect(url.password).toBe('abc-DEF_123%3D');
    expect(decodeUrlCredential(url.password)).toBe('abc-DEF_123=');
  });

  it('decodes encoded usernames and special characters', () => {
    expect(decodeUrlCredential('user%40corp')).toBe('user@corp');
    expect(decodeUrlCredential('p%40ss%2Bword%3D')).toBe('p@ss+word=');
  });

  it('passes through plain and empty values', () => {
    expect(decodeUrlCredential('plain-password')).toBe('plain-password');
    expect(decodeUrlCredential('')).toBeUndefined();
    expect(decodeUrlCredential(undefined)).toBeUndefined();
  });

  it('falls back to the raw value on malformed encoding', () => {
    expect(decodeUrlCredential('%E0%A4%A')).toBe('%E0%A4%A');
  });
});

describe('getBullConnection', () => {
  it('decodes the Redis URL password for BullMQ (Azure key ending in =)', () => {
    loadEnv({
      ...base,
      REDIS_URL: 'rediss://:abc-DEF_123=@cache.example:10000',
    } as NodeJS.ProcessEnv);
    const conn = getBullConnection() as { host?: string; port?: number; password?: string };
    expect(conn.password).toBe('abc-DEF_123=');
    expect(conn.host).toBe('cache.example');
    expect(conn.port).toBe(10000);
  });

  it('uses REDIS_PASSWORD verbatim when the URL has no password', () => {
    loadEnv({
      ...base,
      REDIS_URL: 'rediss://cache.example:10000',
      REDIS_PASSWORD: 'raw%not-encoded',
    } as NodeJS.ProcessEnv);
    const conn = getBullConnection() as { password?: string };
    expect(conn.password).toBe('raw%not-encoded');
  });
});
