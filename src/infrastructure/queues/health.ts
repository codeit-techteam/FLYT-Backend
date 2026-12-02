import { logger } from '../../config/logger';
import { getNotificationQueue } from './notification.queue';
import { getRideQueue, scheduledDispatchJobId } from './ride.queue';

export type QueueHealth = {
  rideQueue: boolean;
  notificationQueue: boolean;
  scheduledDispatchRecoveryJob: boolean;
  counts?: {
    ride: Record<string, number>;
    notification: Record<string, number>;
  };
};

/**
 * Best-effort BullMQ readiness — never throws; returns degraded flags.
 * Does not expose job payloads or secrets.
 */
export async function checkQueueHealth(): Promise<QueueHealth> {
  const result: QueueHealth = {
    rideQueue: false,
    notificationQueue: false,
    scheduledDispatchRecoveryJob: false,
  };

  try {
    const ride = getRideQueue();
    const notification = getNotificationQueue();
    const [rideCounts, notificationCounts, repeatable] = await Promise.all([
      ride.getJobCounts('waiting', 'delayed', 'active', 'failed'),
      notification.getJobCounts('waiting', 'delayed', 'active', 'failed'),
      // Repeatable jobs are stored under generated repeat keys, not under
      // their custom jobId — getJob('scheduled-dispatch-recovery') never
      // finds them. Inspect the repeatable registry by name instead.
      ride.getRepeatableJobs().catch(() => []),
    ]);

    result.rideQueue = true;
    result.notificationQueue = true;
    result.scheduledDispatchRecoveryJob = repeatable.some(
      (job) => job.name === 'scheduled-dispatch-recovery',
    );
    result.counts = {
      ride: rideCounts as Record<string, number>,
      notification: notificationCounts as Record<string, number>,
    };
  } catch (err) {
    logger.warn({ err }, 'Queue health check failed');
  }

  return result;
}

/** Sanity helper for tests / ops — does not create jobs. */
export function peekScheduledDispatchJobId(rideId: string): string {
  return scheduledDispatchJobId(rideId);
}
