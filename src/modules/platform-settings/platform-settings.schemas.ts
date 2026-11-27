import { z } from 'zod';

export const PLATFORM_SETTINGS_KEY = 'platform_general_settings';

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24h HH:MM');

export const customerSupportAvailabilitySchema = z
  .object({
    is24x7: z.boolean(),
    startTime: hhmm,
    endTime: hhmm,
    /** 0 = Sunday … 6 = Saturday. */
    days: z.array(z.number().int().min(0).max(6)).max(7),
  })
  .strict()
  .refine((v) => v.is24x7 || v.startTime !== v.endTime, {
    message: 'startTime and endTime must differ unless is24x7 is true',
    path: ['endTime'],
  })
  .refine((v) => v.is24x7 || v.days.length > 0, {
    message: 'Select at least one support day unless is24x7 is true',
    path: ['days'],
  });

export const platformSettingsSchema = z
  .object({
    platformName: z.string().trim().min(1).max(100),
    supportEmail: z.string().trim().email().max(255),
    supportPhone: z
      .string()
      .trim()
      .regex(/^\+?[0-9][0-9\s-]{5,18}$/, 'Invalid phone number')
      .or(z.literal('')),
    defaultTimezone: z.string().refine(isValidTimezone, 'Unknown IANA timezone'),
    defaultCountry: z
      .string()
      .length(2)
      .transform((v) => v.toUpperCase())
      .refine((v) => /^[A-Z]{2}$/.test(v), 'Use ISO 3166-1 alpha-2'),
    defaultCurrency: z
      .string()
      .length(3)
      .transform((v) => v.toUpperCase())
      .refine((v) => /^[A-Z]{3}$/.test(v), 'Use ISO 4217 code'),
    maintenanceMode: z.boolean(),
    customerSupportAvailability: customerSupportAvailabilitySchema,
  })
  .strict();

export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

/** PATCH body: any subset; nested availability may also be partial (merged server-side). */
export const platformSettingsPatchSchema = z
  .object({
    platformName: platformSettingsSchema.shape.platformName.optional(),
    supportEmail: platformSettingsSchema.shape.supportEmail.optional(),
    supportPhone: platformSettingsSchema.shape.supportPhone.optional(),
    defaultTimezone: platformSettingsSchema.shape.defaultTimezone.optional(),
    defaultCountry: platformSettingsSchema.shape.defaultCountry.optional(),
    defaultCurrency: platformSettingsSchema.shape.defaultCurrency.optional(),
    maintenanceMode: z.boolean().optional(),
    customerSupportAvailability: z
      .object({
        is24x7: z.boolean().optional(),
        startTime: hhmm.optional(),
        endTime: hhmm.optional(),
        days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field is required' });

export type PlatformSettingsPatch = z.infer<typeof platformSettingsPatchSchema>;

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  platformName: 'FLYT',
  supportEmail: 'support@flyt.local',
  supportPhone: '',
  defaultTimezone: 'Asia/Kolkata',
  defaultCountry: 'IN',
  defaultCurrency: 'INR',
  maintenanceMode: false,
  customerSupportAvailability: {
    is24x7: false,
    startTime: '08:00',
    endTime: '22:00',
    days: [0, 1, 2, 3, 4, 5, 6],
  },
};
