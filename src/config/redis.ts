import Redis from 'ioredis';
import { env } from './env';
import { logger } from './logger';
import { decodeUrlCredential } from '../common/utils/url-credentials';

let redisClient: Redis | null = null;
let redisSubscriber: Redis | null = null;
let redisPublisher: Redis | null = null;

function createRedis(url: string, label: string): Redis {
  const e = env();
  const forceTls = e.REDIS_TLS === true;
  const parsed = new URL(url);
  const useTls = forceTls || parsed.protocol === 'rediss:';
  // url.password/url.username are percent-encoded by WHATWG URL parsing
  // (e.g. a trailing "=" in an Azure Redis key becomes "%3D"); decode before
  // handing them to ioredis or AUTH fails with WRONGPASS. REDIS_PASSWORD is
  // a discrete env var and is used verbatim.
  const password = decodeUrlCredential(parsed.password) || e.REDIS_PASSWORD || undefined;
  const username = decodeUrlCredential(parsed.username);

  // Prefer discrete connection fields when password lives outside the URL
  // (common Azure App Setting pattern: REDIS_URL host + REDIS_PASSWORD).
  const client = new Redis({
    host: parsed.hostname,
    port: Number(parsed.port || (useTls ? 6380 : 6379)),
    username,
    password,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
    // Azure Managed Redis / Cache for Redis require TLS; rediss:// enables it
    // automatically, REDIS_TLS=true forces it for redis:// portal strings.
    ...(useTls ? { tls: {} } : {}),
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  });

  client.on('connect', () => logger.info({ label }, 'Redis connecting'));
  client.on('ready', () => logger.info({ label }, 'Redis ready'));
  // Never log the raw ioredis error: ReplyError carries `command.args`,
  // which for AUTH includes the Redis password in clear text.
  client.on('error', (err) =>
    logger.error({ err: { name: err.name, message: err.message }, label }, 'Redis error'),
  );
  client.on('close', () => logger.warn({ label }, 'Redis connection closed'));

  return client;
}

export function getRedis(): Redis {
  if (!redisClient) {
    redisClient = createRedis(env().REDIS_URL, 'main');
  }
  return redisClient;
}

export function getRedisPubSub(): { pub: Redis; sub: Redis } {
  if (!redisPublisher) {
    redisPublisher = createRedis(env().REDIS_URL, 'pub');
  }
  if (!redisSubscriber) {
    redisSubscriber = createRedis(env().REDIS_URL, 'sub');
  }
  return { pub: redisPublisher, sub: redisSubscriber };
}

export async function connectRedis(): Promise<void> {
  const client = getRedis();
  if (client.status === 'wait' || client.status === 'end') {
    await client.connect();
  }
  const pong = await client.ping();
  if (pong !== 'PONG') {
    throw new Error('Redis ping failed');
  }
  logger.info('Redis connected');
}

export async function disconnectRedis(): Promise<void> {
  const clients = [redisClient, redisPublisher, redisSubscriber].filter(Boolean) as Redis[];
  await Promise.all(clients.map((c) => c.quit().catch(() => c.disconnect())));
  redisClient = null;
  redisPublisher = null;
  redisSubscriber = null;
  logger.info('Redis disconnected');
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const client = getRedis();
    if (client.status !== 'ready') {
      if (client.status === 'wait') await client.connect();
    }
    return (await client.ping()) === 'PONG';
  } catch {
    return false;
  }
}
