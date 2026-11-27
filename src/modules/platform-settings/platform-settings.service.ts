import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { writeAudit } from '../audit/audit.service';
import {
  DEFAULT_PLATFORM_SETTINGS,
  PLATFORM_SETTINGS_KEY,
  platformSettingsSchema,
  type PlatformSettings,
  type PlatformSettingsPatch,
} from './platform-settings.schemas';

export { PLATFORM_SETTINGS_KEY };

/** Reads settings from SystemConfiguration, falling back to defaults for missing/invalid rows. */
export async function getPlatformSettings(): Promise<PlatformSettings> {
  const row = await prisma.systemConfiguration.findUnique({ where: { key: PLATFORM_SETTINGS_KEY } });
  if (!row?.value || typeof row.value !== 'object' || Array.isArray(row.value)) {
    return DEFAULT_PLATFORM_SETTINGS;
  }
  const stored = row.value as Record<string, unknown>;
  const merged = {
    ...DEFAULT_PLATFORM_SETTINGS,
    ...stored,
    customerSupportAvailability: {
      ...DEFAULT_PLATFORM_SETTINGS.customerSupportAvailability,
      ...((stored.customerSupportAvailability as object | undefined) ?? {}),
    },
  };
  const parsed = platformSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_PLATFORM_SETTINGS;
}

/** Pure merge + validation used by PATCH (exported for tests). */
export function applyPlatformSettingsPatch(
  current: PlatformSettings,
  patch: PlatformSettingsPatch,
): PlatformSettings {
  const { customerSupportAvailability, ...rest } = patch;
  const candidate = {
    ...current,
    ...rest,
    customerSupportAvailability: {
      ...current.customerSupportAvailability,
      ...(customerSupportAvailability ?? {}),
    },
  };
  const parsed = platformSettingsSchema.safeParse(candidate);
  if (!parsed.success) {
    throw AppError.validation('Invalid platform settings', parsed.error.flatten());
  }
  return parsed.data;
}

export async function updatePlatformSettings(
  patch: PlatformSettingsPatch,
  ctx: { actorId: string; ipAddress?: string | null; userAgent?: string | null },
): Promise<PlatformSettings> {
  const before = await getPlatformSettings();
  const after = applyPlatformSettingsPatch(before, patch);

  await prisma.systemConfiguration.upsert({
    where: { key: PLATFORM_SETTINGS_KEY },
    create: {
      key: PLATFORM_SETTINGS_KEY,
      value: after as unknown as Prisma.InputJsonValue,
      description: 'Platform general settings (Admin → Settings)',
    },
    update: { value: after as unknown as Prisma.InputJsonValue },
  });

  const changed = (Object.keys(after) as Array<keyof PlatformSettings>).filter(
    (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );
  await writeAudit({
    actorId: ctx.actorId,
    action: 'SETTINGS_UPDATED',
    entityType: 'system_configuration',
    metadata: { key: PLATFORM_SETTINGS_KEY, changedFields: changed, before, after },
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });
  return after;
}
