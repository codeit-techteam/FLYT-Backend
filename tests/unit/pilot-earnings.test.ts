import { describe, expect, it } from 'vitest';
import { buildPilotEarnings, earningsPeriodStart } from '../../src/modules/pilots/pilot-earnings';

const NOW = new Date('2026-11-21T13:00:00.000Z');

describe('pilot earnings', () => {
  it('starts today at IST midnight', () => {
    expect(earningsPeriodStart('today', NOW).toISOString()).toBe('2026-11-20T18:30:00.000Z');
  });

  it('sums commission, fee, and paid tips into the IST hour bucket', () => {
    const earnings = buildPilotEarnings(
      'today',
      [
        {
          completedAt: new Date('2026-11-21T04:00:00.000Z'),
          finalFare: '120.00',
          commission: { fareAmount: '120.00', commissionAmount: '20.00', pilotPayable: '100.00' },
          tips: [{ amount: '10.00', status: 'PAID' }],
        },
        {
          completedAt: new Date('2026-11-20T10:00:00.000Z'),
          commission: { fareAmount: '500', commissionAmount: '50', pilotPayable: '450' },
        },
      ],
      NOW,
    );

    expect(earnings.tripsCompleted).toBe(1);
    expect(earnings.grossFare).toBe(120);
    expect(earnings.platformFee).toBe(20);
    expect(earnings.tips).toBe(10);
    expect(earnings.netPayout).toBe(110);
    expect(earnings.onlineMinutes).toBeNull();
    expect(earnings.trend.find((point) => point.label === '9a')?.amount).toBe(110);
    expect(earnings.trend.every((point) => point.label)).toBe(true);
  });

  it('keeps an earlier ride in the week and drops it from today', () => {
    const week = buildPilotEarnings(
      'week',
      [
        {
          completedAt: new Date('2026-11-20T10:00:00.000Z'),
          commission: { fareAmount: '80', commissionAmount: '0', pilotPayable: '80' },
        },
      ],
      NOW,
    );
    expect(week.tripsCompleted).toBe(1);
    expect(week.netPayout).toBe(80);
    expect(week.trend).toHaveLength(7);
  });
});
