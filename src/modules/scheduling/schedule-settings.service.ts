import { z } from 'zod';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { logger } from '../../config/logger';

export const SCHEDULE_SETTINGS_KEY = 'scheduled_ride_settings';

const scheduleSettingsSchema = z.object({
  enabled: z.boolean(),
  minLeadMinutes: z.number().int().min(5).max(180),
  maxHoursAhead: z.number().int().min(1).max(168),
  dispatchLeadMinutes: z.number().int().min(5).max(60),
  offerTimeoutSeconds: z.number().int().positive().max(600),
  arrivalBufferMinutes: z.number().int().min(0).max(30),
  freeCancelMinutes: z.number().int().min(0).max(240),
  pilotPrepMinutes: z.number().int().min(0).max(60),
  quoteTtlSeconds: z.number().int().min(60).max(1800),
  reminderMinutes: z.array(z.number().int().positive().max(1440)).max(10),
  maxReschedules: z.number().int().min(0).max(20),
  rescheduleCutoffMinutes: z.number().int().min(0).max(240),
  lateCancelFee: z.number().min(0).max(5000),
  /** Empty = all categories allowed. */
  allowedCategoryIds: z.array(z.string().uuid()).default([]),
  /** Empty = all zones allowed. */
  allowedZoneIds: z.array(z.string().uuid()).default([]),
});

export type ScheduleSettings = z.infer<typeof scheduleSettingsSchema>;

function envDefaults(): ScheduleSettings {
  const e = env();
  return {
    enabled: e.SCHEDULE_ENABLED,
    minLeadMinutes: e.SCHEDULE_MIN_LEAD_MINUTES,
    maxHoursAhead: e.SCHEDULE_MAX_HOURS_AHEAD,
    dispatchLeadMinutes: e.SCHEDULE_DISPATCH_LEAD_MINUTES,
    offerTimeoutSeconds: e.SCHEDULE_OFFER_TIMEOUT_SECONDS,
    arrivalBufferMinutes: e.SCHEDULE_ARRIVAL_BUFFER_MINUTES,
    freeCancelMinutes: e.SCHEDULE_FREE_CANCEL_MINUTES,
    pilotPrepMinutes: e.SCHEDULE_PILOT_PREP_MINUTES,
    quoteTtlSeconds: e.SCHEDULE_FARE_QUOTE_TTL_SECONDS,
    reminderMinutes: e.SCHEDULE_REMINDER_MINUTES.length
      ? e.SCHEDULE_REMINDER_MINUTES
      : [60, 30, 15],
    maxReschedules: e.SCHEDULE_MAX_RESCHEDULES,
    rescheduleCutoffMinutes: e.SCHEDULE_RESCHEDULE_CUTOFF_MINUTES,
    lateCancelFee: e.SCHEDULE_LATE_CANCEL_FEE,
    allowedCategoryIds: [],
    allowedZoneIds: [],
  };
}

let cache: { value: ScheduleSettings; loadedAt: number } | null = null;
const CACHE_TTL_MS = 15_000;

export async function getScheduleSettings(force = false): Promise<ScheduleSettings> {
  if (!force && cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.value;
  }

  const defaults = envDefaults();
  try {
    const row = await prisma.systemConfiguration.findUnique({
      where: { key: SCHEDULE_SETTINGS_KEY },
    });
    if (!row?.value) {
      cache = { value: defaults, loadedAt: Date.now() };
      return defaults;
    }
    const merged = scheduleSettingsSchema.parse({
      ...defaults,
      ...(typeof row.value === 'object' && row.value !== null ? row.value : {}),
    });
    cache = { value: merged, loadedAt: Date.now() };
    return merged;
  } catch (err) {
    logger.warn({ err }, 'Failed to load scheduled ride settings; using env defaults');
    cache = { value: defaults, loadedAt: Date.now() };
    return defaults;
  }
}

export async function updateScheduleSettings(
  patch: Partial<ScheduleSettings>,
  actorId?: string,
): Promise<ScheduleSettings> {
  const current = await getScheduleSettings(true);
  const next = scheduleSettingsSchema.parse({ ...current, ...patch });

  if (next.maxHoursAhead * 60 <= next.minLeadMinutes) {
    throw AppError.validation('Maximum scheduling horizon must exceed minimum lead time', {
      maxHoursAhead: next.maxHoursAhead,
      minLeadMinutes: next.minLeadMinutes,
    });
  }
  if (next.dispatchLeadMinutes > next.maxHoursAhead * 60) {
    throw AppError.validation('Dispatch lead time cannot exceed the scheduling horizon', {
      dispatchLeadMinutes: next.dispatchLeadMinutes,
      maxHoursAhead: next.maxHoursAhead,
    });
  }

  await prisma.systemConfiguration.upsert({
    where: { key: SCHEDULE_SETTINGS_KEY },
    create: {
      key: SCHEDULE_SETTINGS_KEY,
      value: next,
      description: 'Scheduled ride operational settings',
    },
    update: { value: next },
  });

  await prisma.auditLog.create({
    data: {
      action: 'SCHEDULE_SETTINGS_UPDATED',
      entityType: 'system_configuration',
      entityId: null,
      actorId: actorId ?? null,
      metadata: { key: SCHEDULE_SETTINGS_KEY, before: current, after: next },
    },
  }).catch(() => undefined);

  cache = { value: next, loadedAt: Date.now() };
  logger.info(
    { event: 'SCHEDULE_SETTINGS_UPDATED', actorId, keys: Object.keys(patch) },
    'Scheduled ride settings updated',
  );
  return next;
}

export function assertCategoryAllowed(
  settings: ScheduleSettings,
  serviceCategoryId: string,
): void {
  if (
    settings.allowedCategoryIds.length > 0 &&
    !settings.allowedCategoryIds.includes(serviceCategoryId)
  ) {
    throw AppError.badRequest('Scheduled rides are not available for this service category', {
      code: 'SCHEDULE_CATEGORY_DISABLED',
    });
  }
}

export function assertZoneAllowed(settings: ScheduleSettings, zoneId: string | null): void {
  if (!zoneId || settings.allowedZoneIds.length === 0) return;
  if (!settings.allowedZoneIds.includes(zoneId)) {
    throw AppError.badRequest('Scheduled rides are not available in this service zone', {
      code: 'SCHEDULE_ZONE_DISABLED',
    });
  }
}
