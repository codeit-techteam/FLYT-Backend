import { describe, expect, it } from 'vitest';
import { reminderJobId } from '../../src/modules/scheduling/scheduled-reminders.service';
import { scheduledDispatchJobId, scheduledReminderJobId } from '../../src/infrastructure/queues/ride.queue';

describe('scheduled ride job identity', () => {
  it('uses stable colon-free dispatch job ids (BullMQ-safe)', () => {
    expect(scheduledDispatchJobId('ride-1')).toBe('scheduled-dispatch__ride-1');
    expect(scheduledDispatchJobId('ride-1').includes(':')).toBe(false);
  });

  it('encodes reminder idempotency with ride + offset + pickup ms', () => {
    const pickup = '2026-11-24T12:00:00.000Z';
    const expected = `schedule-reminder__ride-1__30__${Date.parse(pickup)}`;
    expect(reminderJobId('ride-1', 30, pickup)).toBe(expected);
    expect(scheduledReminderJobId('ride-1', 30, pickup)).toBe(expected);
    expect(expected.includes(':')).toBe(false);
  });

  it('changes reminder key when pickup is rescheduled', () => {
    const a = reminderJobId('ride-1', 60, '2026-11-24T12:00:00.000Z');
    const b = reminderJobId('ride-1', 60, '2026-11-24T13:00:00.000Z');
    expect(a).not.toBe(b);
  });
});
