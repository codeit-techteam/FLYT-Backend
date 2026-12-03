import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import {
  ADMIN_ALIAS_ROLE_NAMES,
  ADMIN_ROLE_NAMES,
  NON_ADMIN_ROLE_NAMES,
  ROLE_DESCRIPTIONS,
} from '../rbac/permissions';

/**
 * Core login roles that OTP sign-in depends on (`findOrCreateUser` looks the
 * role up by name). A freshly migrated production database has the tables
 * but no reference rows until `prisma/seed.ts` runs — and the full seed also
 * creates demo users, so it must not be a prerequisite for login.
 *
 * Idempotently upsert only the role rows (no users, no demo data) at API
 * startup so Customer/Pilot login works on any migrated DB. Permission
 * grants are intentionally left to the seed / Admin RBAC: runtime RBAC
 * already unions DB grants with the code matrix in `permissions.ts`.
 */
export async function ensureCoreRoles(
  client: Pick<typeof prisma, 'role'> = prisma,
): Promise<string[]> {
  const roles = [
    ...NON_ADMIN_ROLE_NAMES.map((name) => ({
      name,
      description: name === 'customer' ? 'Customer role' : 'Pilot role',
    })),
    ...ADMIN_ROLE_NAMES.map((name) => ({
      name,
      description: ROLE_DESCRIPTIONS[name] ?? name,
    })),
    ...ADMIN_ALIAS_ROLE_NAMES.map((name) => ({
      name,
      description: ROLE_DESCRIPTIONS[name] ?? name,
    })),
  ];

  for (const role of roles) {
    await client.role.upsert({
      where: { name: role.name },
      create: role,
      update: { description: role.description },
    });
  }

  logger.info({ roles: roles.map((r) => r.name) }, 'Core login roles ensured');
  return roles.map((r) => r.name);
}
