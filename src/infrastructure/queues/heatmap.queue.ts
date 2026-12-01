import { Queue } from 'bullmq';
import { getBullConnection, withBullPrefix } from './connection';

export const HEATMAP_QUEUE = 'heatmap-jobs';

let heatmapQueue: Queue | null = null;

export function getHeatmapQueue(): Queue {
  if (!heatmapQueue) {
    heatmapQueue = new Queue(
      HEATMAP_QUEUE,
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
  return heatmapQueue;
}

export async function ensureHeatmapRepeatableJobs(): Promise<void> {
  const queue = getHeatmapQueue();
  const existing = await queue.getRepeatableJobs();
  for (const job of existing) {
    if (job.id === 'heatmap-aggregate-dirty' || job.id === 'heatmap-persist-snapshots') {
      await queue.removeRepeatableByKey(job.key);
    }
  }
  // Empty payload → worker snapshots every enabled city (Hyderabad, Kolkata, …).
  await queue.add(
    'aggregate-dirty',
    {},
    {
      repeat: { every: 15_000 },
      jobId: 'heatmap-aggregate-dirty-all',
    },
  );
  await queue.add(
    'persist-snapshots',
    {},
    {
      repeat: { every: 60_000 },
      jobId: 'heatmap-persist-snapshots-all',
    },
  );
  await queue.add(
    'flush-broadcast',
    {},
    {
      repeat: { every: 5_000 },
      jobId: 'heatmap-flush-broadcast',
    },
  );
}
