/**
 * Admin RBAC catalogue — single source of truth for role names, permission codes and the
 * role → permission matrix. The DB (roles / permissions / role_permissions) is seeded from this
 * file; at runtime the code matrix is unioned with DB grants so an unseeded DB still enforces sanely.
 */

export const ADMIN_ROLE_NAMES = [
  'super_admin',
  'ops_manager',
  'support',
  'finance',
  'safety_operator',
  'city_manager',
  'viewer',
] as const;

export type AdminRoleName = (typeof ADMIN_ROLE_NAMES)[number];

/** Role names that cannot be assigned through the team API (non-admin principals). */
export const NON_ADMIN_ROLE_NAMES = ['customer', 'pilot'] as const;

/**
 * Aliases map a legacy / alternate role name onto a canonical admin role.
 * - `admin` is the legacy super-admin role (seeded with ALL permissions).
 * - `operations`, `operations_admin`, `analyst` are referenced by heatmap `requireRoles` constants.
 */
export const ROLE_ALIASES: Readonly<Record<string, AdminRoleName>> = {
  admin: 'super_admin',
  operations: 'ops_manager',
  operations_admin: 'ops_manager',
  analyst: 'viewer',
};

/** Alias role names seeded into the `roles` table (in addition to ADMIN_ROLE_NAMES). */
export const ADMIN_ALIAS_ROLE_NAMES = Object.keys(ROLE_ALIASES);

export const PERMISSION_CODES = [
  'admin_users:read',
  'admin_users:write',
  'admin_users:invite',
  'audit_logs:read',
  'settings:read',
  'settings:write',
  'settings:schedule:write',
  'integrations:read',
  'rides:read',
  'rides:write',
  'pilots:read',
  'pilots:write',
  'customers:read',
  'customers:write',
  'payments:read',
  'pricing:read',
  'pricing:write',
  'sos:read',
  'sos:write',
  'safety:read',
  'safety:write',
  'dashboard:read',
  'promotions:read',
  'promotions:write',
  'support:read',
  'support:write',
  'service_areas:read',
  'service_areas:write',
  'heatmap:read',
  'heatmap:write',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

const READ_ONLY_OPS: PermissionCode[] = [
  'dashboard:read',
  'rides:read',
  'pilots:read',
  'customers:read',
  'payments:read',
  'pricing:read',
  'sos:read',
  'safety:read',
  'promotions:read',
  'support:read',
  'service_areas:read',
  'heatmap:read',
];

export const ROLE_PERMISSION_MATRIX: Readonly<Record<AdminRoleName, readonly PermissionCode[]>> = {
  super_admin: PERMISSION_CODES,
  ops_manager: [
    'admin_users:read',
    'settings:read',
    'settings:schedule:write',
    'integrations:read',
    'dashboard:read',
    'rides:read',
    'rides:write',
    'pilots:read',
    'pilots:write',
    'customers:read',
    'customers:write',
    'payments:read',
    'pricing:read',
    'sos:read',
    'sos:write',
    'safety:read',
    'safety:write',
    'promotions:read',
    'promotions:write',
    'support:read',
    'support:write',
    'service_areas:read',
    'service_areas:write',
    'heatmap:read',
    'heatmap:write',
  ],
  support: [
    'dashboard:read',
    'rides:read',
    'pilots:read',
    'customers:read',
    'customers:write',
    'support:read',
    'support:write',
    'sos:read',
    'safety:read',
  ],
  finance: [
    'dashboard:read',
    'payments:read',
    'audit_logs:read',
    'rides:read',
    'pilots:read',
    'customers:read',
    'pricing:read',
    'promotions:read',
  ],
  safety_operator: [
    'dashboard:read',
    'sos:read',
    'sos:write',
    'safety:read',
    'safety:write',
    'rides:read',
    'pilots:read',
    'customers:read',
    'heatmap:read',
    'support:read',
  ],
  city_manager: [
    'dashboard:read',
    'rides:read',
    'rides:write',
    'pilots:read',
    'pilots:write',
    'customers:read',
    'payments:read',
    'pricing:read',
    'sos:read',
    'safety:read',
    'promotions:read',
    'support:read',
    'support:write',
    'service_areas:read',
    'heatmap:read',
  ],
  viewer: READ_ONLY_OPS,
};

export const ROLE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  super_admin: 'Full platform administration',
  ops_manager: 'Operations management (rides, pilots, safety, service areas)',
  support: 'Customer / pilot support agent',
  finance: 'Finance and payments review',
  safety_operator: 'Safety desk and SOS response',
  city_manager: 'City-scoped operations management',
  viewer: 'Read-only operational access',
  admin: 'Legacy admin role (alias of super_admin; all permissions)',
  operations: 'Alias of ops_manager (heatmap compatibility)',
  operations_admin: 'Alias of ops_manager (heatmap compatibility)',
  analyst: 'Alias of viewer (heatmap compatibility)',
};

export function canonicalRoleName(role: string): string {
  return ROLE_ALIASES[role] ?? role;
}

export function isAdminRoleName(role: string): boolean {
  return (
    (ADMIN_ROLE_NAMES as readonly string[]).includes(role) || role in ROLE_ALIASES
  );
}

/** Roles the team API may assign (canonical names only). */
export function isAssignableAdminRole(role: string): role is AdminRoleName {
  return (ADMIN_ROLE_NAMES as readonly string[]).includes(role);
}

export function isSuperAdminRole(role: string): boolean {
  return canonicalRoleName(role) === 'super_admin';
}

export function hasSuperAdminRole(roles: readonly string[]): boolean {
  return roles.some(isSuperAdminRole);
}

/** Permission codes for one role name (alias-aware). Unknown roles yield []. */
export function permissionsForRole(role: string): readonly PermissionCode[] {
  const canonical = canonicalRoleName(role) as AdminRoleName;
  return ROLE_PERMISSION_MATRIX[canonical] ?? [];
}
