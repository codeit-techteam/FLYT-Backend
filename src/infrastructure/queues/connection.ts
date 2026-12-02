import type { ConnectionOptions, QueueOptions, WorkerOptions } from 'bullmq';
import { env } from '../../config/env';
import { decodeUrlCredential } from '../../common/utils/url-credentials';

/** True when Redis must use TLS (Azure Managed Redis / Cache for Redis). */
export function redisUsesTls(): boolean {
  const e = env();
  if (e.REDIS_TLS === true) return true;
  if (e.REDIS_TLS === false) return false;
  try {
    return new URL(e.REDIS_URL).protocol === 'rediss:';
  } catch {
    return false;
  }
}

export function getBullConnection(): ConnectionOptions {
  const e = env();
  const url = new URL(e.REDIS_URL);
  const useTls = redisUsesTls();

  return {
    host: url.hostname,
    port: Number(url.port || (useTls ? 6380 : 6379)),
    // Decode WHATWG URL percent-encoding (e.g. "%3D" -> "=" in Azure keys);
    // REDIS_PASSWORD is discrete and used verbatim. See url-credentials.ts.
    username: decodeUrlCredential(url.username),
    password: decodeUrlCredential(url.password) || e.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
    ...(useTls ? { tls: {} } : {}),
  };
}

/**
 * Optional BullMQ key prefix. Leave empty in production unless API and worker
 * are deliberately migrated together — a mismatched prefix isolates queues.
 */
export function getBullPrefix(): string | undefined {
  const prefix = env().BULLMQ_PREFIX?.trim();
  return prefix ? prefix : undefined;
}

export function withBullPrefix<T extends QueueOptions | WorkerOptions>(opts: T): T {
  const prefix = getBullPrefix();
  return prefix ? { ...opts, prefix } : opts;
}
