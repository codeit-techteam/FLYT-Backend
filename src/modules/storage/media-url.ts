import { env } from '../../config/env';
import { getStorageProvider } from '../../infrastructure/storage';
import { ALL_STORAGE_CONTAINERS } from '../../infrastructure/storage/containers';

/**
 * Resolve a stored `avatarUrl` value to a displayable URL.
 * - Azure/dev keys (`{container}/{blob}`) -> short-lived read SAS (never permanent).
 * - Absolute http(s) URLs (legacy imports) -> returned as-is.
 * - Legacy local keys (`customers/...`, `pilots/...`) -> `/uploads/...` static path.
 * Returns null on resolution failure so UIs fall back to initials instead of a broken key.
 */
export async function resolveStoredMediaUrl(stored: string | null | undefined): Promise<string | null> {
  if (!stored) return null;
  if (/^https?:\/\//i.test(stored)) return stored;
  const firstSegment = stored.replace(/^\/+/, '').split('/')[0] ?? '';
  if ((ALL_STORAGE_CONTAINERS as string[]).includes(firstSegment)) {
    try {
      return await getStorageProvider().createPresignedDownload(stored, env().AZURE_STORAGE_READ_SAS_EXPIRY_SECONDS);
    } catch {
      return null;
    }
  }
  const base = env().API_BASE_URL.replace(/\/$/, '');
  return `${base}/uploads/${stored.replace(/^\/+/, '')}`;
}

export function isAzureStorageKey(stored: string | null | undefined): boolean {
  if (!stored || /^https?:\/\//i.test(stored)) return false;
  return (ALL_STORAGE_CONTAINERS as string[]).includes(stored.replace(/^\/+/, '').split('/')[0] ?? '');
}
