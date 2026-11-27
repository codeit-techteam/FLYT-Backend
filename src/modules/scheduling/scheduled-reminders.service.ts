import { RideStatus, RideType } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { enqueueCustomerPush } from '../../infrastructure/queues/notification.queue';
import {
  cancelScheduledReminders,
  enqueueScheduledReminder,
} from '../../infrastructure/queues/ride.queue';
import { getScheduleSettings } from './schedule-settings.service';
import { RideEventType } from '../../common/constants/ride-events';

export type ReminderKind = `T_MINUS_${number}`;

export function reminderJobId(rideId: string, minutesBefore: number, pickupIso: string): string {
  const pickupMs = Date.parse(pickupIso);
  const stamp = Number.isFinite(pickupMs) ? String(pickupMs) : pickupIso.replace(/[^0-9T]/g, '');
  return `schedule-reminder__${rideId}__${minutesBefore}__${stamp}`;
}

/**
 * Schedule customer reminder pushes relative to pickup.
 * Skips intervals that have already passed (short-lead bookings).
 */
export async function scheduleRideReminders(input: {
  rideId: string;
  customerId: string;
  scheduledPickupAt: Date;
}): Promise<void> {
  await cancelScheduledReminders(input.rideId);

  const settings = await getScheduleSettings();
  const pickupIso = input.scheduledPickupAt.toISOString();
  const now = Date.now();

  for (const minutesBefore of settings.reminderMinutes) {
    const fireAt = new Date(input.scheduledPickupAt.getTime() - minutesBefore * 60_000);
    if (fireAt.getTime() <= now + 5_000) {
      // Booking is closer than this reminder offset — skip.
      continue;
    }
    await enqueueScheduledReminder({
      rideId: input.rideId,
      customerId: input.customerId,
      minutesBefore,
      scheduledPickupAt: pickupIso,
      fireAt,
    });
  }

  logger.info(
    {
      event: 'SCHEDULE_REMINDERS_ENQUEUED',
      rideId: input.rideId,
      pickupAt: pickupIso,
      offsets: settings.reminderMinutes,
    },
    'Scheduled ride reminders enqueued',
  );
}

export async function clearRideReminders(rideId: string): Promise<void> {
  await cancelScheduledReminders(rideId);
}

/**
 * Worker handler — validate ride still eligible before pushing.
 */
export async function sendScheduledReminder(input: {
  rideId: string;
  customerId: string;
  minutesBefore: number;
  scheduledPickupAt: string;
}): Promise<void> {
  const ride = await prisma.ride.findUnique({
    where: { id: input.rideId },
    select: {
      id: true,
      customerId: true,
      rideType: true,
      status: true,
      scheduledPickupAt: true,
      pickupAddress: true,
    },
  });

  if (!ride || ride.customerId !== input.customerId) return;
  if (ride.rideType !== RideType.SCHEDULED) return;
  if (
    ride.status === RideStatus.CANCELLED ||
    ride.status === RideStatus.COMPLETED ||
    ride.status === RideStatus.EXPIRED
  ) {
    return;
  }
  if (!ride.scheduledPickupAt) return;

  // Reschedule invalidates old jobs via jobId; still guard on timestamp drift.
  const expected = new Date(input.scheduledPickupAt).getTime();
  if (Math.abs(ride.scheduledPickupAt.getTime() - expected) > 60_000) {
    logger.info(
      { rideId: input.rideId, expected: input.scheduledPickupAt },
      'Skipping stale schedule reminder after reschedule',
    );
    return;
  }

  const when = ride.scheduledPickupAt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const place = ride.pickupAddress ? ` Pickup: ${ride.pickupAddress}.` : '';

  await enqueueCustomerPush({
    customerId: ride.customerId,
    title: 'SCHEDULED RIDE',
    body: `Reminder: your ride is in ${input.minutesBefore} minutes (${when}).${place}`,
    data: {
      type: 'scheduled_reminder',
      rideId: ride.id,
      minutesBefore: String(input.minutesBefore),
    },
    idempotencyKey: reminderJobId(ride.id, input.minutesBefore, input.scheduledPickupAt),
  });

  await prisma.rideEvent.create({
    data: {
      rideId: ride.id,
      type: RideEventType.SCHEDULED_REMINDER_SENT,
      actorType: 'system',
      payload: {
        minutesBefore: input.minutesBefore,
        scheduledPickupAt: input.scheduledPickupAt,
      },
    },
  }).catch(() => undefined);

  logger.info(
    {
      event: 'SCHEDULE_REMINDER_SENT',
      rideId: ride.id,
      minutesBefore: input.minutesBefore,
    },
    'Scheduled ride reminder sent',
  );
}
