/**
 * Pilot earnings for today / week / month.
 * Amounts come from stored commissions and paid tips. The trend is those payouts
 * grouped in IST. Online minutes use the current duty session when the pilot is live.
 */

const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Money = { toString(): string } | number | string | null | undefined;

export interface EarningsRideInput {
  completedAt?: Date | null;
  estimatedFare?: Money;
  finalFare?: Money;
  commission?: {
    fareAmount: Money;
    commissionAmount: Money;
    pilotPayable: Money;
  } | null;
  tips?: { amount: Money; status?: string | null }[] | null;
}

export type EarningsLabel = 'today' | 'week' | 'month';

function money(value: Money): number {
  if (value == null || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(n) ? n : 0;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function ist(date: Date): Date {
  return new Date(date.getTime() + IST_MS);
}

export function startOfIstDay(now: Date): Date {
  const shifted = ist(now);
  const midnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  return new Date(midnight - IST_MS);
}

export function earningsPeriodStart(period: string, now = new Date()): Date {
  const start = startOfIstDay(now);
  if (period === 'week') return new Date(start.getTime() - 6 * DAY_MS);
  if (period === 'month') return new Date(start.getTime() - 29 * DAY_MS);
  return start;
}

function labelOf(period: string): EarningsLabel {
  if (period === 'week' || period === 'month') return period;
  return 'today';
}

function dayKey(date: Date): string {
  const shifted = ist(date);
  return `${shifted.getUTCFullYear()}-${shifted.getUTCMonth()}-${shifted.getUTCDate()}`;
}

function weekdayLabel(date: Date): string {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][ist(date).getUTCDay()] ?? '';
}

function monthDayLabel(date: Date): string {
  const shifted = ist(date);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    shifted.getUTCMonth()
  ];
  return `${shifted.getUTCDate()} ${month}`;
}

function makeBuckets(period: EarningsLabel, now: Date): { label: string; amount: number; key: string }[] {
  if (period === 'today') {
    return [
      { key: '6', label: '6a', amount: 0 },
      { key: '9', label: '9a', amount: 0 },
      { key: '12', label: '12p', amount: 0 },
      { key: '15', label: '3p', amount: 0 },
      { key: '18', label: '6p', amount: 0 },
      { key: '21', label: '9p', amount: 0 },
    ];
  }

  const start = earningsPeriodStart(period, now);
  const count = period === 'week' ? 7 : 4;
  const span = period === 'week' ? 1 : 7;
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(start.getTime() + index * span * DAY_MS);
    return {
      key: dayKey(at),
      label: period === 'week' ? weekdayLabel(at) : monthDayLabel(at),
      amount: 0,
    };
  });
}

function bucketIndex(period: EarningsLabel, when: Date, buckets: { key: string }[], now: Date): number {
  if (period === 'today') {
    const hour = ist(when).getUTCHours();
    const starts = [6, 9, 12, 15, 18, 21];
    let index = 0;
    for (let i = 0; i < starts.length; i += 1) {
      if (hour >= starts[i]!) index = i;
    }
    return index;
  }
  if (period === 'week') {
    const key = dayKey(when);
    const index = buckets.findIndex((bucket) => bucket.key === key);
    return index;
  }
  const start = earningsPeriodStart(period, now).getTime();
  const days = Math.floor((startOfIstDay(when).getTime() - start) / DAY_MS);
  if (days < 0) return -1;
  return Math.min(3, Math.floor(days / 7));
}

export type OnlineDutyHint = {
  status?: string | null;
  lastOnlineAt?: Date | string | null;
};

/** Minutes online in this period from the active duty session (lastOnlineAt → now). */
export function estimateOnlineMinutes(
  period: string,
  duty: OnlineDutyHint | null | undefined,
  now = new Date(),
): number | null {
  const status = (duty?.status ?? '').toUpperCase();
  if (status !== 'ONLINE' && status !== 'BUSY') return null;
  if (!duty?.lastOnlineAt) return null;
  const started = new Date(duty.lastOnlineAt);
  if (!Number.isFinite(started.getTime())) return null;
  const since = earningsPeriodStart(period, now);
  const from = Math.max(started.getTime(), since.getTime());
  const minutes = Math.max(0, Math.floor((now.getTime() - from) / 60_000));
  return minutes;
}

export function buildPilotEarnings(
  period: string,
  rides: EarningsRideInput[],
  now = new Date(),
  duty?: OnlineDutyHint | null,
) {
  const label = labelOf(period);
  const since = earningsPeriodStart(label, now);
  const trend = makeBuckets(label, now);
  let grossFare = 0;
  let platformFee = 0;
  let tips = 0;
  let netPayout = 0;
  let tripsCompleted = 0;

  for (const ride of rides) {
    // completedAt is authoritative; never invent payout timing from createdAt.
    const when = ride.completedAt;
    if (!when || when.getTime() < since.getTime() || when.getTime() > now.getTime()) continue;
    const gross = money(ride.commission?.fareAmount) || money(ride.finalFare) || money(ride.estimatedFare);
    const fee = money(ride.commission?.commissionAmount);
    const payable = ride.commission ? money(ride.commission.pilotPayable) : Math.max(0, gross - fee);
    const tip = (ride.tips ?? [])
      .filter((item) => (item.status ?? 'PAID') === 'PAID')
      .reduce((sum, item) => sum + money(item.amount), 0);
    const earned = payable + tip;
    grossFare += gross;
    platformFee += fee;
    tips += tip;
    netPayout += earned;
    tripsCompleted += 1;
    const index = bucketIndex(label, when, trend, now);
    if (index >= 0 && trend[index]) trend[index].amount += earned;
  }

  return {
    label,
    grossFare: roundMoney(grossFare),
    platformFee: roundMoney(platformFee),
    incentives: 0,
    tips: roundMoney(tips),
    adjustments: 0,
    netPayout: roundMoney(netPayout),
    tripsCompleted,
    onlineMinutes: estimateOnlineMinutes(period, duty, now),
    currency: 'INR' as const,
    trend: trend.map((point) => ({ label: point.label, amount: roundMoney(point.amount) })),
  };
}
