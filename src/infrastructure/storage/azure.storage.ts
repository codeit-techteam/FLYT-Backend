import {
  BlobSASPermissions,
  BlobServiceClient,
  StorageSharedKeyCredential,
  type ContainerClient,
} from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError } from '../../common/errors/AppError';
import { splitStorageKey, type BlobHead, type PresignResult, type PresignUploadInput, type StorageHealthResult, type StorageProvider } from './types';
import { ALL_STORAGE_CONTAINERS, STORAGE_CONTAINERS } from './containers';

const DEFAULT_CONTAINER = 'customer-profiles';

/**
 * Compact, secret-free failure detail for /health: error class plus the first
 * Azure error code / HTTP status found (unwrapping DefaultAzureCredential's
 * aggregate error). Never includes messages, headers, tokens or URLs.
 */
function describeHealthError(err: unknown): string {
  const seen = new Set<unknown>();
  const queue: unknown[] = [err];
  let primary = 'UnknownError';
  let detail = '';
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const e = current as { name?: unknown; code?: unknown; statusCode?: unknown; errors?: unknown };
    if (primary === 'UnknownError' && typeof e.name === 'string' && e.name) primary = e.name;
    if (!detail) {
      if (typeof e.code === 'string' && e.code) detail = e.code;
      else if (typeof e.statusCode === 'number') detail = String(e.statusCode);
    }
    if (Array.isArray(e.errors)) queue.push(...e.errors);
  }
  return detail ? `${primary}:${detail}` : primary;
}

/**
 * Azure Blob Storage provider for `flytproductionstorage`.
 *
 * Auth (in order):
 * 1. `AZURE_STORAGE_CONNECTION_STRING` — local development only (never commit it).
 * 2. `DefaultAzureCredential` — Managed Identity on Azure App Service
 *    (`flyt-api` / `flyt-worker` with `Storage Blob Data Contributor`), or
 *    `az login` / environment credentials locally.
 *
 * User-delegation SAS is used when running under an AAD credential so SAS keys
 * are never derived from an account key. When a connection string (shared key)
 * is configured, account-key SAS is used instead.
 * All containers are private; every URL issued here is short-lived and blob-scoped.
 */
export class AzureBlobStorageProvider implements StorageProvider {
  readonly name = 'azure-blob';
  private service: BlobServiceClient | null = null;
  private sharedKey: StorageSharedKeyCredential | null = null;
  private ensured = false;

  private accountName(): string {
    const name = env().AZURE_STORAGE_ACCOUNT_NAME.trim();
    if (!name) {
      throw new AppError(
        'Azure Blob Storage is not configured: set AZURE_STORAGE_ACCOUNT_NAME (flytproductionstorage) and enable Managed Identity, or set STORAGE_PROVIDER=development locally',
        503,
        'INTERNAL_ERROR',
      );
    }
    return name;
  }

  private endpoint(): string {
    const explicit = env().AZURE_STORAGE_ENDPOINT.trim();
    return (explicit || `https://${this.accountName()}.blob.core.windows.net`).replace(/\/$/, '');
  }

  private client(): BlobServiceClient {
    if (this.service) return this.service;
    const connectionString = env().AZURE_STORAGE_CONNECTION_STRING.trim();
    if (connectionString) {
      this.service = BlobServiceClient.fromConnectionString(connectionString);
      // Extract shared key for account SAS when available.
      try {
        const account = this.accountName();
        const keyMatch = /AccountKey=([^;]+)/i.exec(connectionString);
        if (keyMatch) this.sharedKey = new StorageSharedKeyCredential(account, keyMatch[1]!);
      } catch { /* user-delegation path will fail loudly if needed */ }
      return this.service;
    }
    this.service = new BlobServiceClient(this.endpoint(), new DefaultAzureCredential());
    return this.service;
  }

  private containerClient(container: string): ContainerClient {
    return this.client().getContainerClient(container);
  }

  async checkHealth(): Promise<StorageHealthResult> {
    try {
      // Read-only container-level probe: proves endpoint reachability + Managed
      // Identity credential + RBAC without mutating anything. Container-level
      // `getProperties` is covered by the `containers/read` action granted by
      // Storage Blob Data Contributor; the service-level `getProperties` needs
      // the broader `blobServices/read` action, which that role does not grant.
      const res = await this.containerClient(STORAGE_CONTAINERS.PILOT_KYC).getProperties();
      return { ok: Boolean(res) };
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Azure Blob Storage health check failed',
      );
      return { ok: false, error: describeHealthError(err) };
    }
  }

  async ensureContainers(containerNames: string[] = ALL_STORAGE_CONTAINERS): Promise<void> {
    if (this.ensured) return;
    for (const name of containerNames) {
      // No publicAccessType => private container.
      await this.containerClient(name).createIfNotExists();
    }
    this.ensured = true;
  }

  private async sasUrl(
    key: string,
    permissions: string,
    expiresInSeconds: number,
    contentType?: string,
  ): Promise<{ url: string; expiresAt: Date }> {
    const { container, blobName } = splitStorageKey(key, DEFAULT_CONTAINER);
    const startsOn = new Date(Date.now() - 60_000); // small clock-skew allowance
    const expiresOn = new Date(Date.now() + expiresInSeconds * 1000);
    const sasOptions = {
      containerName: container,
      blobName,
      permissions: BlobSASPermissions.parse(permissions),
      startsOn,
      expiresOn,
      ...(contentType ? { contentType } : {}),
    };

    const blobClient = this.containerClient(container).getBlobClient(blobName);
    const url = this.sharedKey
      ? await blobClient.generateSasUrl(sasOptions)
      : await blobClient.generateUserDelegationSasUrl(
          sasOptions,
          await this.client().getUserDelegationKey(startsOn, expiresOn),
        );
    return { url, expiresAt: expiresOn };
  }

  async createPresignedUpload(input: PresignUploadInput): Promise<PresignResult> {
    const expiresIn = Math.min(input.expiresInSeconds ?? env().AZURE_STORAGE_UPLOAD_SAS_EXPIRY_SECONDS, 900);
    try {
      const { url, expiresAt } = await this.sasUrl(input.key, 'cw', expiresIn, input.contentType);
      return {
        uploadUrl: url,
        key: input.key,
        expiresAt,
        method: 'PUT',
        headers: { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': input.contentType },
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error({ err: error }, 'azure_blob_upload_sas_failed');
      throw new AppError('Could not authorise upload. Check Azure Managed Identity / Storage Blob Data Contributor assignment.', 503, 'INTERNAL_ERROR');
    }
  }

  async createPresignedDownload(key: string, expiresInSeconds = 300): Promise<string> {
    try {
      const { url } = await this.sasUrl(key, 'r', Math.min(expiresInSeconds, 900));
      return url;
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error({ err: error }, 'azure_blob_read_sas_failed');
      throw new AppError('Could not authorise file access. Check Azure Managed Identity / Storage Blob Data Contributor assignment.', 503, 'INTERNAL_ERROR');
    }
  }

  async headObject(key: string): Promise<BlobHead> {
    const { container, blobName } = splitStorageKey(key, DEFAULT_CONTAINER);
    const blob = this.containerClient(container).getBlobClient(blobName);
    try {
      const props = await blob.getProperties();
      return {
        exists: true,
        contentLength: props.contentLength,
        contentType: props.contentType,
        checksumSha256: props.metadata?.sha256,
      };
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return { exists: false };
      throw error;
    }
  }

  async getObjectBytes(key: string): Promise<Buffer | null> {
    const { container, blobName } = splitStorageKey(key, DEFAULT_CONTAINER);
    const blob = this.containerClient(container).getBlockBlobClient(blobName);
    try {
      return await blob.downloadToBuffer();
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return null;
      throw error;
    }
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    const { container, blobName } = splitStorageKey(key, DEFAULT_CONTAINER);
    await this.ensureContainers([container]);
    const blob = this.containerClient(container).getBlockBlobClient(blobName);
    const { createHash } = await import('crypto');
    await blob.upload(body, body.length, {
      blobHTTPHeaders: { blobContentType: contentType },
      metadata: { sha256: createHash('sha256').update(body).digest('hex') },
    });
  }

  async deleteObject(key: string): Promise<void> {
    const { container, blobName } = splitStorageKey(key, DEFAULT_CONTAINER);
    await this.containerClient(container).getBlockBlobClient(blobName).deleteIfExists();
  }
}
