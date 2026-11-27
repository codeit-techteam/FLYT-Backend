import { z } from 'zod';
import { ADMIN_ROLE_NAMES } from '../rbac/permissions';

const roleEnum = z.enum(ADMIN_ROLE_NAMES);

/** Operating city slugs (e.g. hyderabad) — not DB UUIDs. */
const cityIdSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i, 'Invalid city id');

export const adminTeamListQuerySchema = z.object({
  q: z.string().max(200).optional(),
  role: roleEnum.optional(),
  status: z
    .enum(['active', 'invited', 'pending_acceptance', 'suspended', 'deactivated'])
    .optional(),
  cityId: cityIdSchema.optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.enum(['createdAt', 'lastActiveAt', 'name', 'email']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

export const adminTeamParamsSchema = z.object({
  adminId: z.string().uuid(),
});

export const invitationParamsSchema = z.object({
  invitationId: z.string().uuid(),
});

export const inviteAdminSchema = z.object({
  fullName: z.string().trim().min(2).max(200),
  email: z.string().trim().email().max(255),
  role: roleEnum,
  allowedCityIds: z.array(cityIdSchema).max(50).default([]),
  expiresInDays: z.number().int().min(1).max(30).optional(),
});

export const updateAdminRoleSchema = z.object({
  role: roleEnum,
});

export const updateAdminCitiesSchema = z.object({
  allowedCityIds: z.array(cityIdSchema).max(50),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(20).max(512),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Z]/, 'Password must include an uppercase letter')
    .regex(/[a-z]/, 'Password must include a lowercase letter')
    .regex(/[0-9]/, 'Password must include a number'),
});

export const invitationTokenParamsSchema = z.object({
  token: z.string().min(20).max(512),
});
