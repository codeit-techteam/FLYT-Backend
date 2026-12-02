import { describe, expect, it, vi, beforeEach } from 'vitest';

// In-memory StoredFile store so service logic is tested without a database.
const files = new Map<string, Record<string, unknown>>();
vi.mock('../../src/config/database', () => ({
  prisma: {
    storedFile: {
      create: vi.fn(async ({ data }: never) => {
        const row = { id: `00000000-0000-4000-8000-${String(files.size + 1).padStart(12, '0')}`, createdAt: new Date(), updatedAt: new Date(), uploadedAt: null, verifiedAt: null, verifiedBy: null, checksum: null, ...data as object };
        files.set((row as { id: string }).id, row as never);
        return row;
      }),
      findUnique: vi.fn(async ({ where }: never) => files.get((where as { id: string }).id) ?? null),
      update: vi.fn(async ({ where, data }: never) => { const r = files.get((where as { id: string }).id); Object.assign(r!, data); return r; }),
      findMany: vi.fn(async () => [...files.values()]),
    },
    pilotDocument: {
      create: vi.fn(async ({ data }: never) => ({ id: 'doc-1', ...data as object })),
      findUnique: vi.fn(async () => null),
    },
    pilot: { update: vi.fn(async () => ({})) },
    customer: { update: vi.fn(async () => ({})) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn({
      storedFile: {
        update: vi.fn(async ({ where, data }: never) => { const r = files.get((where as { id: string }).id); Object.assign(r!, data); return r; }),
      },
      pilotDocument: { create: vi.fn(async ({ data }: never) => ({ id: 'doc-1', ...data as object })) },
      pilot: { update: vi.fn(async () => ({})) },
      customer: { update: vi.fn(async () => ({})) },
    })),
    auditLog: { create: vi.fn(async () => ({})) },
  },
}));

import { sniffMimeType, assertBytesMatchMime } from '../../src/infrastructure/storage/file-validation';
import { CATEGORY_CONTAINER } from '../../src/infrastructure/storage/containers';
import { loadEnv } from '../../src/config/env';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PDF = Buffer.from('%PDF-1.7 fake-body');

describe('file signature validation', () => {
  it('sniffs jpeg/pdf and rejects mismatched content', () => {
    expect(sniffMimeType(JPEG)).toBe('image/jpeg');
    expect(sniffMimeType(PDF)).toBe('application/pdf');
    expect(() => assertBytesMatchMime(PDF, 'image/jpeg')).toThrow(/does not match/);
    expect(() => assertBytesMatchMime(Buffer.from('MZ executable'), 'image/jpeg')).toThrow(/signature/);
  });
  it('maps every category to a private container name', () => {
    expect(CATEGORY_CONTAINER.PILOT_KYC).toBe('pilot-kyc-documents');
    expect(CATEGORY_CONTAINER.CUSTOMER_PROFILE).toBe('customer-profiles');
  });
});

describe('production storage guards', () => {
  beforeEach(() => { files.clear(); });
  it('requires Azure + account name in production and rejects connection strings there', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@db.example:5432/flyt?sslmode=require', REDIS_URL: 'rediss://:s@cache.example:10000',
      JWT_ACCESS_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32), NODE_ENV: 'production',
      OTP_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'k', MAPS_PROVIDER: 'google', GOOGLE_MAPS_SERVER_API_KEY: 'k',
      CORS_ORIGINS: 'https://app.example', API_BASE_URL: 'https://api.example', ADMIN_APP_URL: 'https://admin.example',
    } as unknown as NodeJS.ProcessEnv;
    expect(() => loadEnv({ ...base, STORAGE_PROVIDER: 'development' })).toThrow(/STORAGE_PROVIDER=azure/);
    expect(() => loadEnv({ ...base, STORAGE_PROVIDER: 'azure' })).toThrow(/AZURE_STORAGE_ACCOUNT_NAME/);
    expect(() => loadEnv({ ...base, STORAGE_PROVIDER: 'azure', AZURE_STORAGE_ACCOUNT_NAME: 'flytproductionstorage', AZURE_STORAGE_CONNECTION_STRING: 'DefaultEndpointsProtocol=https;AccountName=x' })).toThrow(/CONNECTION_STRING/);
    // restore test env
    loadEnv({ DATABASE_URL: 'postgresql://u:p@localhost:5432/flyt', REDIS_URL: 'redis://localhost:6379', JWT_ACCESS_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32), NODE_ENV: 'test' } as NodeJS.ProcessEnv);
  });
});

describe('storage health check (drives /health checks.storage)', () => {
  it('dev provider is healthy; unconfigured Azure provider is not (never throws)', async () => {
    const { DevelopmentStorageProvider } = await import('../../src/infrastructure/storage/development.storage');
    const { AzureBlobStorageProvider } = await import('../../src/infrastructure/storage/azure.storage');
    await expect(new DevelopmentStorageProvider().checkHealth()).resolves.toEqual({ ok: true });
    // No AZURE_STORAGE_ACCOUNT_NAME in test env -> must report not-ok with a
    // machine-readable error detail, not crash /health.
    const result = await new AzureBlobStorageProvider().checkHealth();
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
    expect(result.error).not.toMatch(/key|token|sig=/i);
  });
});

describe('StorageService authorization rules', () => {
  it('rejects a customer requesting a pilot KYC upload and rejects disallowed mime', async () => {
    loadEnv({ DATABASE_URL: 'postgresql://u:p@localhost:5432/flyt', REDIS_URL: 'redis://localhost:6379', JWT_ACCESS_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32), NODE_ENV: 'test', STORAGE_PROVIDER: 'development' } as NodeJS.ProcessEnv);
    const { storageService } = await import('../../src/modules/storage/storage.service');
    const customer = { user: { id: 'u1', userType: 'CUSTOMER', roles: [], customerId: 'c1', permissions: [], allowedCityIds: null } } as never;
    await expect(storageService.createUploadAuthorization(customer, { category: 'PILOT_KYC', documentType: 'DRIVING_LICENSE', fileName: 'dl.pdf', mimeType: 'application/pdf' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(storageService.createUploadAuthorization(customer, { category: 'CUSTOMER_PROFILE', fileName: 'x.exe', mimeType: 'application/x-msdownload' })).rejects.toMatchObject({ statusCode: 400 });
    const pilot = { user: { id: 'u2', userType: 'PILOT', roles: [], pilotId: 'p1', permissions: [], allowedCityIds: null } } as never;
    await expect(storageService.createUploadAuthorization(pilot, { category: 'PILOT_KYC', fileName: 'dl.pdf', mimeType: 'application/pdf' })).rejects.toMatchObject({ statusCode: 422 });
  });
});
