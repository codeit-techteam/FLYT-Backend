import { describe, expect, it } from 'vitest';
import {
  assertResolvedScheduleTiming,
  commitmentWindow,
  computeScheduledDispatchAt,
  validatePickupTime,
  windowsOverlap,
} from '../../src/modules/scheduling/scheduling.policy';

describe('scheduling policy', () => {
  const now = new Date('2026-11-24T10:00:00.000Z');

  it('rejects pickup too soon', () => {
    const tooSoon = new Date(now.getTime() + 10 * 60_000);
    expect(validatePickupTime(tooSoon, now)).toEqual({ ok: false, error: 'too_soon' });
  });

  it('accepts pickup within window', () => {
    const ok = new Date(now.getTime() + 45 * 60_000);
    expect(validatePickupTime(ok, now)).toEqual({ ok: true });
  });

  it('rejects pickup too far ahead', () => {
    const far = new Date(now.getTime() + 30 * 60 * 60_000);
    expect(validatePickupTime(far, now)).toEqual({ ok: false, error: 'too_far' });
  });

  it('computes dispatch lead from pickup', () => {
    const pickup = new Date('2026-11-24T12:00:00.000Z');
    const dispatchAt = computeScheduledDispatchAt(pickup);
    expect(dispatchAt.toISOString()).toBe('2026-11-24T11:45:00.000Z');
  });

  it('derives pickup for Arrive preference with buffer', () => {
    const arrival = new Date('2026-11-24T12:00:00.000Z');
    const resolved = assertResolvedScheduleTiming(
      {
        preference: 'ARRIVE',
        selectedAt: arrival,
        durationMinutes: 22,
        arrivalBufferMinutes: 5,
      },
      now,
    );
    expect(resolved.dropoffAt.toISOString()).toBe(arrival.toISOString());
    expect(resolved.pickupAt.toISOString()).toBe('2026-11-24T11:33:00.000Z');
  });

  it('detects overlapping commitment windows', () => {
    const a = commitmentWindow({
      pickupAt: new Date('2026-11-24T12:00:00.000Z'),
      durationMinutes: 30,
      prepMinutes: 15,
    });
    const b = commitmentWindow({
      pickupAt: new Date('2026-11-24T12:20:00.000Z'),
      durationMinutes: 20,
      prepMinutes: 15,
    });
    expect(windowsOverlap(a, b)).toBe(true);
  });
});
