import { describe, expect, it } from 'vitest';
import { RideType } from '@prisma/client';
import {
  isWithinScheduledSearchWindow,
  scheduledSearchClockStart,
  scheduledSearchDeadline,
} from '../../src/modules/scheduling/scheduled-search-window';

describe('scheduled search window', () => {
  it('keeps searching until pickup + prep grace', () => {
    const pickup = new Date('2026-11-27T08:30:00.000Z');
    const deadline = scheduledSearchDeadline({
      scheduledPickupAt: pickup,
      prepMinutes: 15,
    });
    expect(deadline?.toISOString()).toBe('2026-11-27T08:45:00.000Z');

    expect(
      isWithinScheduledSearchWindow({
        rideType: RideType.SCHEDULED,
        scheduledPickupAt: pickup,
        prepMinutes: 15,
        now: new Date('2026-11-27T08:20:00.000Z'),
      }),
    ).toBe(true);

    expect(
      isWithinScheduledSearchWindow({
        rideType: RideType.SCHEDULED,
        scheduledPickupAt: pickup,
        prepMinutes: 15,
        now: new Date('2026-11-27T08:50:00.000Z'),
      }),
    ).toBe(false);
  });

  it('does not apply to immediate rides', () => {
    expect(
      isWithinScheduledSearchWindow({
        rideType: RideType.IMMEDIATE,
        scheduledPickupAt: new Date('2026-11-27T08:30:00.000Z'),
        now: new Date('2026-11-27T08:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it('uses dispatchStartedAt over scheduledDispatchAt for search clock', () => {
    const started = new Date('2026-11-27T08:15:00.000Z');
    const planned = new Date('2026-11-27T08:10:00.000Z');
    expect(
      scheduledSearchClockStart({
        dispatchStartedAt: started,
        scheduledDispatchAt: planned,
      })?.toISOString(),
    ).toBe(started.toISOString());
    expect(
      scheduledSearchClockStart({
        dispatchStartedAt: null,
        scheduledDispatchAt: planned,
      })?.toISOString(),
    ).toBe(planned.toISOString());
  });
});

describe('scheduled search timeout policy', () => {
  it('documents that booking requestedAt must not expire scheduled searches early', () => {
    // Booked 45 minutes before pickup; dispatch lead is 15 minutes.
    // A 180s search timeout against requestedAt would fire immediately on dispatch —
    // that regression is what expireStaleSearches must not do.
    const requestedAt = new Date('2026-11-27T07:00:00.000Z');
    const dispatchStartedAt = new Date('2026-11-27T08:15:00.000Z');
    const now = new Date('2026-11-27T08:15:30.000Z');
    const immediateTimeoutMs = 180_000;

    expect(now.getTime() - requestedAt.getTime()).toBeGreaterThan(immediateTimeoutMs);
    expect(now.getTime() - dispatchStartedAt.getTime()).toBeLessThan(immediateTimeoutMs);
    expect(
      isWithinScheduledSearchWindow({
        rideType: RideType.SCHEDULED,
        scheduledPickupAt: new Date('2026-11-27T08:30:00.000Z'),
        prepMinutes: 15,
        now,
      }),
    ).toBe(true);
  });
});
