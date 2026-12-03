/**
 * Production FIRST-ADMIN bootstrap (creates exactly one admin user).
 *
 * Why this exists: scripts/seed-production-reference.ts deliberately never
 * creates users, so a fresh production database has nobody who can sign in
 * to the Admin Console (`POST /auth/admin/login` → "Invalid credentials"
 * for every account, including the local dev seed admin@flyt.local).
 * This script is the audited way to create the first super_admin.
 *
 * Safety gates:
 * - Refuses to run unless CONFIRM_PRODUCTION_ADMIN_BOOTSTRAP is exactly
 *   "bootstrap-production-admin" (the GitHub workflow passes the typed
 *   confirmation through).
 * - Email/password come ONLY from environment variables
 *   (BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD — a GitHub
 *   production-environment secret). Nothing is hard-coded or printed.
 * - Idempotent: an existing admin is left untouched unless
 *   BOOTSTRAP_ADMIN_RESET_PASSWORD=true, which rotates that one account's
 *   password hash (used to recover a locked-out first admin).
 * - Ensures the RBAC reference rows this admin needs (roles, permissions,
 *   role→permission links) using the same catalogue as
 *   seed-production-reference.ts, so it works even if that seed was
 *   cancelled before finishing.
 *
 * Run (production, via .github/workflows/production-bootstrap-admin.yml on
 * the VNet self-hosted runner). ROTATE the bootstrapped password after
 * first sign-in and remove the GitHub secret when done.
 */
import { PrismaClient, UserType } from '@prisma/client';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  if (process.env.CONFIRM_PRODUCTION_ADMIN_BOOTSTRAP !== 'bootstrap-production-admin') {
    throw new Error(
      'Refusing to bootstrap: set CONFIRM_PRODUCTION_ADMIN_BOOTSTRAP=bootstrap-production-admin to confirm.',
    );
  }

  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  const phone = (process.env.BOOTSTRAP_ADMIN_PHONE ?? '+919999000001').trim();
  const resetPassword = process.env.BOOTSTRAP_ADMIN_RESET_PASSWORD === 'true';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address.');
  }
  if (password.length < 12) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters (use the GitHub secret).');
  }

  const {
    ADMIN_ROLE_NAMES,
    ADMIN_ALIAS_ROLE_NAMES,
    PERMISSION_CODES,
    ROLE_DESCRIPTIONS,
    ROLE_PERMISSION_MATRIX,
    permissionsForRole,
  } = await import('../src/modules/rbac/permissions');
  const { hashPassword } = await import('../src/common/utils/crypto');

  // ── RBAC reference rows (subset of seed-production-reference.ts) ──────
  for (const name of [...ADMIN_ROLE_NAMES, ...ADMIN_ALIAS_ROLE_NAMES]) {
    await prisma.role.upsert({
      where: { name },
      create: { name, description: ROLE_DESCRIPTIONS[name] ?? name },
      update: { description: ROLE_DESCRIPTIONS[name] ?? name },
    });
  }
  for (const code of [...PERMISSION_CODES, 'admin:dashboard'] as const) {
    await prisma.permission.upsert({
      where: { code },
      create: { code, description: code },
      update: {},
    });
  }
  const permissionRows = await prisma.permission.findMany();
  const permissionByCode = new Map(permissionRows.map((p) => [p.code, p]));
  async function linkRolePermissions(roleName: string, codes: readonly string[]) {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    for (const code of codes) {
      const permission = permissionByCode.get(code);
      if (!permission) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        create: { roleId: role.id, permissionId: permission.id },
        update: {},
      });
    }
  }
  for (const roleName of ADMIN_ROLE_NAMES) {
    await linkRolePermissions(roleName, ROLE_PERMISSION_MATRIX[roleName]);
  }
  for (const alias of ADMIN_ALIAS_ROLE_NAMES) {
    await linkRolePermissions(alias, permissionsForRole(alias));
  }

  const superAdminRole = await prisma.role.findUniqueOrThrow({ where: { name: 'super_admin' } });
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { name: 'admin' } });

  // ── The one admin user ────────────────────────────────────────────────
  const existingByEmail = await prisma.user.findUnique({ where: { email } });
  const existingByPhone = existingByEmail
    ? null
    : await prisma.user.findUnique({ where: { phone } });
  const existing = existingByEmail ?? existingByPhone;

  let userId: string;
  let created = false;
  let passwordRotated = false;

  if (!existing) {
    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: {
        phone,
        email,
        passwordHash,
        userType: UserType.ADMIN,
        roles: { create: [{ roleId: adminRole.id }, { roleId: superAdminRole.id }] },
        admin: { create: { firstName: 'Flyt', lastName: 'Admin' } },
      },
    });
    userId = user.id;
    created = true;
  } else {
    if (existing.userType !== UserType.ADMIN) {
      throw new Error(
        `Refusing to bootstrap: ${email} / ${phone} already belongs to a non-admin user. Choose a different BOOTSTRAP_ADMIN_EMAIL/PHONE.`,
      );
    }
    userId = existing.id;
    await prisma.user.update({
      where: { id: userId },
      data: {
        email,
        status: 'ACTIVE',
        deletedAt: null,
        ...(resetPassword ? { passwordHash: await hashPassword(password) } : {}),
      },
    });
    passwordRotated = resetPassword;
    await prisma.admin.upsert({
      where: { userId },
      create: { userId, firstName: 'Flyt', lastName: 'Admin' },
      update: {},
    });
  }

  for (const roleId of [adminRole.id, superAdminRole.id]) {
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId, roleId } },
      create: { userId, roleId },
      update: {},
    });
  }

  const adminCount = await prisma.user.count({
    where: { userType: UserType.ADMIN, deletedAt: null },
  });

  // Never print the password or its hash.
  console.log(
    `Production admin bootstrap complete: email=${email} created=${created} ` +
      `passwordRotated=${passwordRotated} roles=admin,super_admin totalAdmins=${adminCount}. ` +
      'Sign in, then ROTATE this password and delete the BOOTSTRAP_ADMIN_PASSWORD secret.',
  );
}

main()
  .catch((error) => {
    console.error('Production admin bootstrap failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
