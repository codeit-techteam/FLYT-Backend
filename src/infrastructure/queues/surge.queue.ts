import { Queue } from 'bullmq';
import { getBullConnection, withBullPrefix } from './connection';
import { env } from '../../config/env';

export const SURGE_QUEUE = 'surge-pricing-jobs';

let surgeQueue: Queue | null = null;

export function getSurgeQueue(): Queue {
  if (!surgeQueue) {
    surgeQueue = new Queue(
      SURGE_QUEUE,
      withBullPrefix({
        connection: getBullConnection(),
        defaultJobOptions: {
          removeOnComplete: 500,
          removeOnFail: 2000,
          attempts: 2,
          backoff: { type: 'exponential', delay: 1500 },
        },
      }),
    );
  }
  return surgeQueue;
}

export async function ensureSurgeRepeatableJobs(): Promise<void> {
  const queue = getSurgeQueue();
  const recalcEvery = env().SURGE_RECALC_INTERVAL_MS;
  const snapshotEvery = env().SURGE_SNAPSHOT_INTERVAL_SECONDS * 1000;
  const expiryEvery = env().SURGE_QUOTE_EXPIRY_INTERVAL_MS;

  await queue.add(
    'recalculate-dirty',
    { cityId: 'hyderabad' },
    {
      repeat: { every: recalcEvery },
      jobId: 'surge-recalculate-dirty',
    },
  );

  await queue.add(
    'persist-snapshots',
    { cityId: 'hyderabad' },
    {
      repeat: { every: snapshotEvery },
      jobId: 'surge-persist-snapshots',
    },
  );

  await queue.add(
    'expire-quotes',
    {},
    {
      repeat: { every: expiryEvery },
      jobId: 'surge-expire-quotes',
    },
  );

  await queue.add(
    'activate-policies',
    {},
    {
      repeat: { every: 60_000 },
      jobId: 'surge-activate-policies',
    },
  );
}
