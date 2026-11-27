import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import {
  PERMISSION_CODES,
  hasSuperAdminRole,
  permissionsForRole,
} from './permissions';

/** Pure: permissions granted by the in-code matrix for these role names (deduped, sorted). */
export function getPermissionsForRoles(roles: string[]): string[] {
  if (hasSuperAdminRole(roles)) return [...PERMISSION_CODES].sort();
  const set = new Set<string>();
  for (const role of roles) {
    for (const code of permissionsForRole(role)) set.add(code);
  }
  return [...set].sort();
}

const DB_CACHE_TTL_MS = 30_000;
const dbCache = new Map<string, { codes: string[]; loadedAt: number }>();

export function clearRbacCache(): void {
  dbCache.clear();
}

async function dbPermissionsForRole(roleName: string): Promise<string[]> {
  const hit = dbCache.get(roleName);
  if (hit && Date.now() - hit.loadedAt < DB_CACHE_TTL_MS) return hit.codes;
  const rows = await prisma.rolePermission.findMany({
    where: { role: { name: roleName } },
    select: { permission: { select: { code: true } } },
  });
  const codes = rows.map((r) => r.permission.code);
  dbCache.set(roleName, { codes, loadedAt: Date.now() });
  return codes;
}

/**
 * Effective permissions = code matrix ∪ DB role_permissions grants.
 * DB failures degrade to the code matrix (never widen access).
 */
export async function resolvePermissionsForRoles(roles: string[]): Promise<string[]> {
  const set = new Set<string>(getPermissionsForRoles(roles));
  if (hasSuperAdminRole(roles)) return [...set].sort();
  try {
    const lists = await Promise.all(roles.map((r) => dbPermissionsForRole(r)));
    for (const list of lists) for (const code of list) set.add(code);
  } catch (err) {
    logger.warn({ err }, 'RBAC: failed to load DB role permissions; using code matrix only');
  }
  return [...set].sort();
}

/** Does the caller hold ANY of the codes? Super admins always pass. */
export function hasAnyPermission(
  user: { roles: string[]; permissions: string[] },
  codes: string[],
): boolean {
  if (hasSuperAdminRole(user.roles)) return true;
  if (codes.length === 0) return true;
  return codes.some((c) => user.permissions.includes(c));
}

/** Does the caller hold ALL of the codes? Super admins always pass. */
export function hasAllPermissions(
  user: { roles: string[]; permissions: string[] },
  codes: string[],
): boolean {
  if (hasSuperAdminRole(user.roles)) return true;
  return codes.every((c) => user.permissions.includes(c));
}

/** null / [] means "all cities". */
export function isCityAllowed(allowedCityIds: string[] | null | undefined, cityId: string): boolean {
  if (!allowedCityIds || allowedCityIds.length === 0) return true;
  const target = cityId.trim().toLowerCase();
  return allowedCityIds.some((c) => c.trim().toLowerCase() === target);
}

export function parseAllowedCityIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids = value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  return ids.length > 0 ? ids : null;
}
