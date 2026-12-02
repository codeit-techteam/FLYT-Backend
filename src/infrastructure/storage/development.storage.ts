import { createHash, randomUUID } from 'crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import type { BlobHead, PresignResult, PresignUploadInput, StorageHealthResult, StorageProvider } from './types';
import { splitStorageKey } from './types';
import { env } from '../../config/env';

/**
 * Local development provider. Stores blobs under `uploads/.blob/{container}/{blob}`
 * so the full SAS-style flow (authorize → PUT → complete → read SAS) can be exercised
 * offline. NEVER used in production (env guard requires `azure` there).
 * Upload/read URLs point at the dev blob endpoints in `storage.routes.ts`, which
 * verify an HMAC-free random token map kept in-memory — dev only.
 */
const pendingTokens = new Map<string, { key: string; kind: 'upload' | 'download'; expiresAt: number }>();

export function consumeDevStorageToken(token: string, kind: 'upload' | 'download'): string | null {
  const entry = pendingTokens.get(token);
  if (!entry || entry.kind !== kind || entry.expiresAt < Date.now()) {
    pendingTokens.delete(token);
    return null;
  }
  if (kind === 'upload') pendingTokens.delete(token); // one-shot upload token
  return entry.key;
}

function blobPath(key: string): { container: string; blobName: string; abs: string } {
  const { container, blobName } = splitStorageKey(key, 'customer-profiles');
  const root = resolve(join(process.cwd(), 'uploads', '.blob'));
  const abs = resolve(join(root, container, blobName));
  if (!abs.startsWith(root)) throw new Error('Invalid blob path');
  return { container, blobName, abs };
}

export class DevelopmentStorageProvider implements StorageProvider {
  readonly name = 'development';

  async createPresignedUpload(input: PresignUploadInput): Promise<PresignResult> {
    const expiresAt = new Date(Date.now() + (input.expiresInSeconds ?? 900) * 1000);
    const token = randomUUID();
    pendingTokens.set(token, { key: input.key, kind: 'upload', expiresAt: expiresAt.getTime() });
    return {
      uploadUrl: `${env().API_BASE_URL}/api/v1/dev/blob-upload/${token}`,
      key: input.key,
      expiresAt,
      method: 'PUT',
      headers: { 'Content-Type': input.contentType },
    };
  }

  async createPresignedDownload(key: string, expiresInSeconds = 900): Promise<string> {
    const token = randomUUID();
    pendingTokens.set(token, { key, kind: 'download', expiresAt: Date.now() + expiresInSeconds * 1000 });
    return `${env().API_BASE_URL}/api/v1/dev/blob-download/${token}`;
  }

  async deleteObject(key: string): Promise<void> {
    try { await rm(blobPath(key).abs, { force: true }); } catch { /* dev no-op */ }
  }

  async headObject(key: string): Promise<BlobHead> {
    try {
      const { abs } = blobPath(key);
      const info = await stat(abs);
      const bytes = await readFile(abs);
      return { exists: true, contentLength: info.size, checksumSha256: createHash('sha256').update(bytes).digest('hex') };
    } catch {
      return { exists: false };
    }
  }

  async getObjectBytes(key: string): Promise<Buffer | null> {
    try { return await readFile(blobPath(key).abs); } catch { return null; }
  }

  async putObject(key: string, body: Buffer, _contentType: string): Promise<void> {
    const { abs } = blobPath(key);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, body);
  }

  async ensureContainers(_containerNames: string[]): Promise<void> {
    await mkdir(join(process.cwd(), 'uploads', '.blob'), { recursive: true });
  }

  async checkHealth(): Promise<StorageHealthResult> {
    return { ok: true }; // local disk provider is always reachable in development/test
  }
}
