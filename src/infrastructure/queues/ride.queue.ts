import { Queue } from 'bullmq';
import { getBullConnection, withBullPrefix } from './connection';

export const RIDE_QUEUE = 'ride-jobs';

let rideQueue: Queue | null = null;

export function getRideQueue(): Queue {
  if (!rideQueue) {
    rideQueue = new Queue(
      RIDE_QUEUE,
      withBullPrefix({
        connection: getBullConnection(),
        defaultJobOptions: {
          removeOnComplete: 1000,
          removeOnFail: 5000,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
        },
      }),
    );
  }
  return rideQueue;
}

/**
 * BullMQ custom jobIds may not contain `:` unless they have exactly 3 segments
 * (legacy repeatable format). Prefer colon-free stable ids.
 */
export function scheduledDispatchJobId(rideId: string): string {
  return `scheduled-dispatch__${rideId}`;
}

/** Legacy id — still removed on cancel during rollout. */
function legacyScheduledDispatchJobId(rideId: string): string {
  return `scheduled-dispatch:${rideId}`;
}

export async function enqueueOfferExpiry(offerId: string, delaySeconds: number): Promise<void> {
  await getRideQueue().add(
    'offer-expiry',
    { offerId },
    {
      jobId: `offer-expiry__${offerId}`,
      delay: delaySeconds * 1000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
}

export async function enqueueDispatchRetry(rideId: string, delaySeconds: number): Promise<void> {
  await getRideQueue().add(
    'dispatch-retry',
    { rideId },
    {
      jobId: `dispatch-retry__${rideId}__${Date.now()}`,
      delay: delaySeconds * 1000,
    },
  );
}

/**
 * Persist a delayed job that starts matching for a scheduled ride.
 * jobId is stable so cancel/reschedule can remove the prior job.
 */
export async function enqueueScheduledDispatch(
  rideId: string,
  dispatchAt: Date,
): Promise<void> {
  const delayMs = Math.max(0, dispatchAt.getTime() - Date.now());
  const queue = getRideQueue();
  const jobId = scheduledDispatchJobId(rideId);
  for (const id of [jobId, legacyScheduledDispatchJobId(rideId)]) {
    const existing = await queue.getJob(id);
    if (existing) {
      await existing.remove().catch(() => undefined);
    }
  }
  await queue.add(
    'scheduled-dispatch',
    { rideId },
    {
      jobId,
      delay: delayMs,
      attempts: 3,
      removeOnComplete: true,
      removeOnFail: 500,
    },
  );
}

export async function cancelScheduledDispatch(rideId: string): Promise<void> {
  const queue = getRideQueue();
  for (const id of [scheduledDispatchJobId(rideId), legacyScheduledDispatchJobId(rideId)]) {
    const job = await queue.getJob(id);
    if (job) {
      await job.remove().catch(() => undefined);
    }
  }
}

/** Repeatable sweeper for rides stuck in search without a Pilot. */
export async function ensureRideSearchTimeoutJob(): Promise<void> {
  const queue = getRideQueue();
  await queue.add(
    'search-timeout',
    {},
    {
      repeat: { every: 30_000 },
      jobId: 'ride-search-timeout',
      removeOnComplete: true,
      removeOnFail: 100,
    },
  );
}

/** Recover scheduled rides whose delayed job was lost (e.g. after Redis flush). */
export async function ensureScheduledDispatchRecoveryJob(): Promise<void> {
  const queue = getRideQueue();
  await queue.add(
    'scheduled-dispatch-recovery',
    {},
    {
      repeat: { every: 30_000 },
      jobId: 'scheduled-dispatch-recovery',
      removeOnComplete: true,
      removeOnFail: 100,
    },
  );
}

/** Re-dispatch stuck immediate SEARCHING/REQUESTED rides after worker/API restart. */
export async function ensureImmediateDispatchRecoveryJob(): Promise<void> {
  const queue = getRideQueue();
  await queue.add(
    'immediate-dispatch-recovery',
    {},
    {
      repeat: { every: 20_000 },
      jobId: 'immediate-dispatch-recovery',
      removeOnComplete: true,
      removeOnFail: 100,
    },
  );
}

/** Prune old pilot_location_history rows. */
export async function ensureLocationCleanupJob(): Promise<void> {
  const queue = getRideQueue();
  await queue.add(
    'cleanup-locations',
    {},
    {
      repeat: { every: 6 * 60 * 60 * 1000 },
      jobId: 'cleanup-locations',
      removeOnComplete: true,
      removeOnFail: 50,
    },
  );
}

export function scheduledReminderJobId(
  rideId: string,
  minutesBefore: number,
  pickupIso: string,
): string {
  const pickupMs = Date.parse(pickupIso);
  const stamp = Number.isFinite(pickupMs) ? String(pickupMs) : pickupIso.replace(/[^0-9T]/g, '');
  return `schedule-reminder__${rideId}__${minutesBefore}__${stamp}`;
}

export async function enqueueScheduledReminder(input: {
  rideId: string;
  customerId: string;
  minutesBefore: number;
  scheduledPickupAt: string;
  fireAt: Date;
}): Promise<void> {
  const delayMs = Math.max(0, input.fireAt.getTime() - Date.now());
  const jobId = scheduledReminderJobId(
    input.rideId,
    input.minutesBefore,
    input.scheduledPickupAt,
  );
  const queue = getRideQueue();
  const existing = await queue.getJob(jobId);
  if (existing) {
    await existing.remove().catch(() => undefined);
  }
  await queue.add(
    'schedule-reminder',
    {
      rideId: input.rideId,
      customerId: input.customerId,
      minutesBefore: input.minutesBefore,
      scheduledPickupAt: input.scheduledPickupAt,
    },
    {
      jobId,
      delay: delayMs,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: true,
      removeOnFail: 500,
    },
  );
}

export async function cancelScheduledReminders(rideId: string): Promise<void> {
  const queue = getRideQueue();
  const jobs = await queue.getJobs(['delayed', 'waiting', 'prioritized']);
  await Promise.all(
    jobs
      .filter(
        (j) =>
          j.name === 'schedule-reminder' &&
          (j.data as { rideId?: string })?.rideId === rideId,
      )
      .map((j) => j.remove().catch(() => undefined)),
  );
}
