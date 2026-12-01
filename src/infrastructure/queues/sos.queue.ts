import { Queue } from 'bullmq';
import { getBullConnection, withBullPrefix } from './connection';
import type { SosJobName } from '../../modules/sos/sos.types';

export const SOS_QUEUE = 'sos-jobs';

let sosQueue: Queue | null = null;

export function getSosQueue(): Queue {
  if (!sosQueue) {
    sosQueue = new Queue(
      SOS_QUEUE,
      withBullPrefix({
        connection: getBullConnection(),
        defaultJobOptions: {
          removeOnComplete: 2000,
          removeOnFail: 5000,
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
        },
      }),
    );
  }
  return sosQueue;
}

export async function enqueueSosJob(
  name: SosJobName,
  data: Record<string, unknown>,
  opts?: { jobId?: string; delay?: number },
): Promise<void> {
  await getSosQueue().add(name, data, {
    jobId: opts?.jobId,
    delay: opts?.delay,
  });
}
