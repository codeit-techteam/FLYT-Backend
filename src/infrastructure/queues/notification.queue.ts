import { Queue } from 'bullmq';
import { createHash } from 'crypto';
import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { getBullConnection, withBullPrefix } from './connection';

export const NOTIFICATION_QUEUE = 'notification-jobs';

let notificationQueue: Queue | null = null;

export function getNotificationQueue(): Queue {
  if (!notificationQueue) {
    notificationQueue = new Queue(
      NOTIFICATION_QUEUE,
      withBullPrefix({
        connection: getBullConnection(),
        defaultJobOptions: {
          removeOnComplete: 1000,
          removeOnFail: 5000,
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
        },
      }),
    );
  }
  return notificationQueue;
}

/** BullMQ forbids arbitrary `:` in custom jobIds — keep ids colon-free. */
function sanitizeJobIdPart(value: string): string {
  return value.replace(/:/g, '_');
}

function pushJobId(input: {
  userId: string;
  title: string;
  body: string;
  idempotencyKey?: string;
}): string {
  if (input.idempotencyKey) {
    return `push__${sanitizeJobIdPart(input.idempotencyKey)}`;
  }
  const digest = createHash('sha1')
    .update(`${input.userId}|${input.title}|${input.body}|${Date.now()}`)
    .digest('hex')
    .slice(0, 16);
  return `push__${sanitizeJobIdPart(input.userId)}__${digest}`;
}

export async function enqueuePush(input: {
  userId: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  /** Stable key — retries / duplicate enqueue will not create a second push. */
  idempotencyKey?: string;
}): Promise<void> {
  const jobId = pushJobId(input);
  const queue = getNotificationQueue();
  if (input.idempotencyKey) {
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'completed' || state === 'active' || state === 'waiting' || state === 'delayed') {
        return;
      }
    }
  }
  await queue.add(
    'push',
    {
      userId: input.userId,
      title: input.title,
      body: input.body,
      data: input.data,
      status: 'queued',
    },
    { jobId },
  );
}

/**
 * DeviceToken rows are keyed by User.id — never Customer.id.
 * Resolve Customer → User before enqueueing so scheduled/customer pushes actually deliver.
 */
export async function enqueueCustomerPush(input: {
  customerId: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<void> {
  const customer = await prisma.customer.findUnique({
    where: { id: input.customerId },
    select: { userId: true },
  });
  if (!customer?.userId) {
    logger.warn(
      { event: 'PUSH_CUSTOMER_USER_MISSING', customerId: input.customerId },
      'Skipping customer push — no linked user',
    );
    return;
  }
  await enqueuePush({
    userId: customer.userId,
    title: input.title,
    body: input.body,
    data: input.data,
    idempotencyKey: input.idempotencyKey,
  });
}
