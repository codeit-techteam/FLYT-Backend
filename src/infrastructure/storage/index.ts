import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { AzureBlobStorageProvider } from './azure.storage';
import { DevelopmentStorageProvider } from './development.storage';
import { R2StorageProvider } from './r2.storage';
import type { StorageProvider } from './types';

let provider: StorageProvider | null = null;

export function getStorageProvider(): StorageProvider {
  if (provider) return provider;
  const configured = env().STORAGE_PROVIDER;
  if (configured === 'azure') {
    if (!env().AZURE_STORAGE_ACCOUNT_NAME.trim() && !env().AZURE_STORAGE_CONNECTION_STRING.trim()) {
      throw new AppError(
        'STORAGE_PROVIDER=azure but Azure Blob is not configured: set AZURE_STORAGE_ACCOUNT_NAME=flytproductionstorage with Managed Identity (Storage Blob Data Contributor), or AZURE_STORAGE_CONNECTION_STRING for local development only',
        503,
        'INTERNAL_ERROR',
      );
    }
    provider = new AzureBlobStorageProvider();
  } else if (configured === 'r2') {
    provider = new R2StorageProvider();
  } else {
    provider = new DevelopmentStorageProvider();
  }
  return provider;
}

/** Test hook — reset the cached provider after env changes. */
export function resetStorageProviderForTests(): void {
  provider = null;
}

export type { StorageProvider, PresignUploadInput, PresignResult, BlobHead, StorageHealthResult } from './types';
export * from './containers';
