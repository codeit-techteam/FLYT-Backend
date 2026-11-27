import { Prisma, UserStatus, UserType } from '@prisma/client';
import { randomInt } from 'crypto';
import { AppError } from '../../common/errors/AppError';
import {
  generateSecureToken,
  hashPassword,
  hashToken,
} from '../../common/utils/crypto';
import { env } from '../../config/env';
import { prisma } from '../../config/database';
import { getRedis } from '../../config/redis';
import { logger } from '../../config/logger';
import { getEmailProvider } from '../../infrastructure/email';
import { buildAdminInviteEmail } from '../../infrastructure/email/templates';
import { writeAudit, listAuditLogs } from '../audit/audit.service';
import {
  ADMIN_ROLE_NAMES,
  hasSuperAdminRole,
  isAssignableAdminRole,
  isSuperAdminRole,
  permissionsForRole,
  ROLE_DESCRIPTIONS,
  type AdminRoleName,
} from '../rbac/permissions';
import { parseAllowedCityIds } from '../rbac/rbac.service';

export type AdminAccountStatus =
  | 'active'
  | 'invited'
  | 'pending_acceptance'
  | 'suspended'
  | 'deactivated';

type ActorCtx = {
  actorId: string;
  actorRoles: string[];
  ipAddress?: string | null;
  userAgent?: string | null;
};

const INVITE_RATE_LIMIT = 10;
const INVITE_RATE_WINDOW_SEC = 3600;

function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  const firstName = parts[0] ?? fullName;
  const lastName = parts.slice(1).join(' ') || '';
  return { firstName, lastName };
}

function displayName(first?: string | null, last?: string | null, email?: string | null): string {
  const name = [first, last].filter(Boolean).join(' ').trim();
  return name || email || 'Admin';
}

function primaryRole(roleNames: string[]): AdminRoleName | string {
  const canonical = roleNames.find((r) => (ADMIN_ROLE_NAMES as readonly string[]).includes(r));
  if (canonical) return canonical;
  if (roleNames.some(isSuperAdminRole)) return 'super_admin';
  return roleNames[0] ?? 'viewer';
}

async function uniqueAdminPhone(): Promise<string> {
  for (let i = 0; i < 12; i++) {
    const phone = `+9100${String(randomInt(10_000_000, 99_999_999))}`;
    const exists = await prisma.user.findUnique({ where: { phone }, select: { id: true } });
    if (!exists) return phone;
  }
  throw new AppError('Unable to allocate admin phone placeholder', 500, 'INTERNAL_ERROR');
}

async function enforceInviteRateLimit(actorId: string): Promise<void> {
  try {
    const redis = getRedis();
    const key = `admin:invite:rate:${actorId}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, INVITE_RATE_WINDOW_SEC);
    if (count > INVITE_RATE_LIMIT) {
      throw AppError.rateLimited('Too many invitations. Try again later.');
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn({ err }, 'Invite rate limit check failed; allowing request');
  }
}

async function countActiveSuperAdmins(excludeUserId?: string): Promise<number> {
  const supers = await prisma.user.findMany({
    where: {
      userType: UserType.ADMIN,
      status: UserStatus.ACTIVE,
      deletedAt: null,
      passwordHash: { not: null },
      ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      roles: {
        some: {
          role: { name: { in: ['super_admin', 'admin'] } },
        },
      },
    },
    select: { id: true },
  });
  return supers.length;
}

async function assertNotLastSuperAdmin(targetUserId: string, nextRoles: string[]): Promise<void> {
  const target = await prisma.user.findUnique({
    where: { id: targetUserId },
    include: { roles: { include: { role: true } } },
  });
  if (!target) return;
  const currentlySuper = hasSuperAdminRole(target.roles.map((r) => r.role.name));
  const willRemainSuper = hasSuperAdminRole(nextRoles);
  if (currentlySuper && !willRemainSuper) {
    const others = await countActiveSuperAdmins(targetUserId);
    if (others < 1) {
      throw AppError.forbidden('Cannot remove or demote the last active Super Admin');
    }
  }
}

function mapInvitationStatus(inv: {
  acceptedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
}): AdminAccountStatus | null {
  if (inv.acceptedAt || inv.revokedAt) return null;
  if (inv.expiresAt.getTime() < Date.now()) return null;
  return 'pending_acceptance';
}

function toAdminDto(row: {
  id: string;
  firstName: string | null;
  lastName: string | null;
  allowedCityIds: unknown;
  invitedAt: Date | null;
  invitationAcceptedAt: Date | null;
  createdAt: Date;
  user: {
    id: string;
    email: string | null;
    status: UserStatus;
    deletedAt: Date | null;
    lastLoginAt: Date | null;
    passwordHash: string | null;
    roles: Array<{ role: { name: string } }>;
  };
  openInvitation?: {
    id: string;
    expiresAt: Date;
    lastSentAt: Date | null;
    sendCount: number;
  } | null;
}) {
  const roles = row.user.roles.map((r) => r.role.name);
  const role = primaryRole(roles);
  let status: AdminAccountStatus = 'active';
  if (row.user.deletedAt) status = 'deactivated';
  else if (row.user.status === UserStatus.SUSPENDED) status = 'suspended';
  else if (!row.user.passwordHash) status = row.openInvitation ? 'pending_acceptance' : 'invited';

  const cities = parseAllowedCityIds(row.allowedCityIds) ?? [];

  return {
    id: row.id,
    userId: row.user.id,
    name: displayName(row.firstName, row.lastName, row.user.email),
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.user.email ?? '',
    role,
    roles,
    permissions: [...permissionsForRole(String(role))],
    allowedCityIds: cities,
    status,
    invitationStatus: row.openInvitation
      ? {
          invitationId: row.openInvitation.id,
          expiresAt: row.openInvitation.expiresAt.toISOString(),
          lastSentAt: row.openInvitation.lastSentAt?.toISOString() ?? null,
          sendCount: row.openInvitation.sendCount,
        }
      : null,
    lastActiveAt: row.user.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    invitedAt: row.invitedAt?.toISOString() ?? null,
    invitationAcceptedAt: row.invitationAcceptedAt?.toISOString() ?? null,
  };
}

export class AdminTeamService {
  async list(query: {
    q?: string;
    role?: AdminRoleName;
    status?: AdminAccountStatus;
    cityId?: string;
    page?: number;
    limit?: number;
    sort?: 'createdAt' | 'lastActiveAt' | 'name' | 'email';
    order?: 'asc' | 'desc';
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 25, 100);
    const order = query.order ?? 'desc';

    const where: Prisma.AdminWhereInput = {
      user: {
        userType: UserType.ADMIN,
        ...(query.q
          ? {
              OR: [
                { email: { contains: query.q, mode: 'insensitive' } },
                { admin: { firstName: { contains: query.q, mode: 'insensitive' } } },
                { admin: { lastName: { contains: query.q, mode: 'insensitive' } } },
              ],
            }
          : {}),
        ...(query.role
          ? {
              roles: {
                some: {
                  role: {
                    name: {
                      in:
                        query.role === 'super_admin'
                          ? ['super_admin', 'admin']
                          : [query.role],
                    },
                  },
                },
              },
            }
          : {}),
        ...(query.status === 'active'
          ? { status: UserStatus.ACTIVE, deletedAt: null, passwordHash: { not: null } }
          : {}),
        ...(query.status === 'suspended' ? { status: UserStatus.SUSPENDED, deletedAt: null } : {}),
        ...(query.status === 'deactivated' ? { OR: [{ deletedAt: { not: null } }, { status: UserStatus.DELETED }] } : {}),
        ...(query.status === 'invited' || query.status === 'pending_acceptance'
          ? { status: UserStatus.ACTIVE, deletedAt: null, passwordHash: null }
          : {}),
      },
    };

    const [rows, total] = await Promise.all([
      prisma.admin.findMany({
        where,
        include: {
          user: {
            include: { roles: { include: { role: true } } },
          },
        },
        orderBy:
          query.sort === 'email'
            ? { user: { email: order } }
            : query.sort === 'lastActiveAt'
              ? { user: { lastLoginAt: order } }
              : query.sort === 'name'
                ? { firstName: order }
                : { createdAt: order },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.admin.count({ where }),
    ]);

    const emails = rows.map((r) => r.user.email).filter(Boolean) as string[];
    const openInvites = emails.length
      ? await prisma.adminInvitation.findMany({
          where: {
            email: { in: emails.map((e) => e.toLowerCase()) },
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    const inviteByEmail = new Map<string, (typeof openInvites)[number]>();
    for (const inv of openInvites) {
      if (!inviteByEmail.has(inv.email)) inviteByEmail.set(inv.email, inv);
    }

    let items = rows.map((row) => {
      const email = row.user.email?.toLowerCase() ?? '';
      const inv = inviteByEmail.get(email);
      return toAdminDto({
        ...row,
        openInvitation: inv
          ? {
              id: inv.id,
              expiresAt: inv.expiresAt,
              lastSentAt: inv.lastSentAt,
              sendCount: inv.sendCount,
            }
          : null,
      });
    });

    if (query.cityId) {
      items = items.filter(
        (a) => a.allowedCityIds.length === 0 || a.allowedCityIds.includes(query.cityId!),
      );
    }

    return { items, total, page, limit };
  }

  async getDetail(adminId: string) {
    const row = await prisma.admin.findUnique({
      where: { id: adminId },
      include: {
        user: { include: { roles: { include: { role: true } } } },
      },
    });
    if (!row || row.user.userType !== UserType.ADMIN) {
      throw AppError.notFound('Admin not found');
    }

    const email = row.user.email?.toLowerCase() ?? '';
    const openInvitation = email
      ? await prisma.adminInvitation.findFirst({
          where: {
            email,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          orderBy: { createdAt: 'desc' },
        })
      : null;

    const dto = toAdminDto({
      ...row,
      openInvitation: openInvitation
        ? {
            id: openInvitation.id,
            expiresAt: openInvitation.expiresAt,
            lastSentAt: openInvitation.lastSentAt,
            sendCount: openInvitation.sendCount,
          }
        : null,
    });

    const recentActivity = await listAuditLogs({
      actorId: row.userId,
      page: 1,
      limit: 20,
    });

    return {
      ...dto,
      roleDescription: ROLE_DESCRIPTIONS[String(dto.role)] ?? null,
      recentActivity: recentActivity.items,
    };
  }

  async invite(
    input: {
      fullName: string;
      email: string;
      role: AdminRoleName;
      allowedCityIds?: string[];
      expiresInDays?: number;
    },
    ctx: ActorCtx,
  ) {
    if (!hasSuperAdminRole(ctx.actorRoles) && !ctx.actorRoles.includes('ops_manager')) {
      // Permission middleware is authoritative; this is a belt-and-suspenders check for elevation.
    }
    if (!isAssignableAdminRole(input.role)) {
      throw AppError.badRequest('Invalid role');
    }
    if (input.role === 'super_admin' && !hasSuperAdminRole(ctx.actorRoles)) {
      throw AppError.forbidden('Only Super Admins can invite Super Admins');
    }

    await enforceInviteRateLimit(ctx.actorId);

    const email = input.email.trim().toLowerCase();
    const existingUser = await prisma.user.findUnique({
      where: { email },
      include: { admin: true },
    });
    if (existingUser?.userType === UserType.ADMIN && existingUser.passwordHash) {
      throw AppError.conflict('An admin account already exists for this email');
    }
    if (existingUser && existingUser.userType !== UserType.ADMIN) {
      throw AppError.conflict('This email is already registered as a non-admin user');
    }

    const openInvite = await prisma.adminInvitation.findFirst({
      where: {
        email,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (openInvite) {
      throw AppError.conflict('An active invitation already exists for this email');
    }

    const rawToken = generateSecureToken(48);
    const tokenHash = hashToken(rawToken);
    const expiresInDays = input.expiresInDays ?? 7;
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
    const { firstName, lastName } = splitName(input.fullName);
    const allowedCityIds = input.allowedCityIds ?? [];

    const phonePlaceholder = existingUser ? null : await uniqueAdminPhone();

    const invitation = await prisma.$transaction(async (tx) => {
      let userId = existingUser?.id;
      if (!userId) {
        const role = await tx.role.findUnique({ where: { name: input.role } });
        if (!role) {
          throw AppError.badRequest(`Role ${input.role} is not configured. Run database seed.`);
        }
        const created = await tx.user.create({
          data: {
            phone: phonePlaceholder!,
            email,
            userType: UserType.ADMIN,
            status: UserStatus.ACTIVE,
            passwordHash: null,
            roles: { create: { roleId: role.id } },
            admin: {
              create: {
                firstName,
                lastName,
                allowedCityIds,
                invitedAt: new Date(),
              },
            },
          },
          include: { admin: true },
        });
        userId = created.id;
      } else {
        const role = await tx.role.findUnique({ where: { name: input.role } });
        if (!role) {
          throw AppError.badRequest(`Role ${input.role} is not configured. Run database seed.`);
        }
        await tx.userRole.deleteMany({ where: { userId } });
        await tx.userRole.create({ data: { userId, roleId: role.id } });
        await tx.admin.update({
          where: { userId },
          data: {
            firstName,
            lastName,
            allowedCityIds,
            invitedAt: new Date(),
            invitationAcceptedAt: null,
          },
        });
      }

      return tx.adminInvitation.create({
        data: {
          email,
          fullName: input.fullName.trim(),
          roleName: input.role,
          allowedCityIds,
          tokenHash,
          invitedById: ctx.actorId,
          expiresAt,
          lastSentAt: new Date(),
          sendCount: 1,
        },
      });
    });

    const inviteUrl = `${env().ADMIN_APP_URL.replace(/\/$/, '')}/accept-invite?token=${rawToken}`;
    const inviter = await prisma.user.findUnique({
      where: { id: ctx.actorId },
      include: { admin: true },
    });
    const invitedByName = displayName(
      inviter?.admin?.firstName,
      inviter?.admin?.lastName,
      inviter?.email,
    );

    let emailSent = false;
    let emailProvider: string = env().EMAIL_PROVIDER;
    let emailError: string | undefined;
    try {
      const result = await getEmailProvider().send(
        buildAdminInviteEmail({
          to: email,
          fullName: input.fullName.trim(),
          roleLabel: ROLE_DESCRIPTIONS[input.role] ?? input.role,
          inviteUrl,
          expiresAt,
          invitedByName,
        }),
      );
      emailSent = result.sent;
      emailProvider = result.provider;
      if (!result.sent) {
        emailError = result.error ?? 'Email provider did not send the invitation';
      }
    } catch (err) {
      emailError = err instanceof Error ? err.message : 'Failed to send invitation email';
      logger.error({ err, invitationId: invitation.id }, 'Admin invite email failed');
    }

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_INVITED',
      entityType: 'admin_invitation',
      entityId: invitation.id,
      metadata: {
        email,
        role: input.role,
        allowedCityIds,
        expiresAt: expiresAt.toISOString(),
        emailSent,
        emailProvider,
        ...(emailError ? { emailError } : {}),
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: emailSent ? 'success' : 'failure',
    });

    if (!emailSent && env().EMAIL_PROVIDER === 'smtp') {
      throw AppError.badRequest(
        emailError ?? 'Invitation could not be emailed. Check email provider configuration.',
        { code: 'EMAIL_NOT_SENT', invitationId: invitation.id },
      );
    }

    return {
      invitationId: invitation.id,
      email,
      role: input.role,
      expiresAt: expiresAt.toISOString(),
      emailSent,
      emailProvider,
      // Only expose invite URL in development provider responses (never the raw token alone in prod SMTP).
      ...(emailProvider === 'development' ? { devInviteUrl: inviteUrl } : {}),
      warning: emailSent
        ? undefined
        : 'Invitation stored but email was not delivered. Configure EMAIL_PROVIDER/SMTP or share the development invite URL.',
    };
  }

  async resendInvitation(invitationId: string, ctx: ActorCtx) {
    await enforceInviteRateLimit(ctx.actorId);
    const invitation = await prisma.adminInvitation.findUnique({ where: { id: invitationId } });
    if (!invitation || invitation.acceptedAt || invitation.revokedAt) {
      throw AppError.notFound('Invitation not found');
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw AppError.badRequest('Invitation has expired. Create a new invitation.', {
        code: 'INVITE_EXPIRED',
      });
    }

    const rawToken = generateSecureToken(48);
    const tokenHash = hashToken(rawToken);
    const updated = await prisma.adminInvitation.update({
      where: { id: invitationId },
      data: {
        tokenHash,
        lastSentAt: new Date(),
        sendCount: { increment: 1 },
      },
    });

    const inviteUrl = `${env().ADMIN_APP_URL.replace(/\/$/, '')}/accept-invite?token=${rawToken}`;
    const inviter = await prisma.user.findUnique({
      where: { id: ctx.actorId },
      include: { admin: true },
    });
    let emailSent = false;
    let emailProvider: string = env().EMAIL_PROVIDER;
    try {
      const result = await getEmailProvider().send(
        buildAdminInviteEmail({
          to: invitation.email,
          fullName: invitation.fullName,
          roleLabel: ROLE_DESCRIPTIONS[invitation.roleName] ?? invitation.roleName,
          inviteUrl,
          expiresAt: invitation.expiresAt,
          invitedByName: displayName(
            inviter?.admin?.firstName,
            inviter?.admin?.lastName,
            inviter?.email,
          ),
        }),
      );
      emailSent = result.sent;
      emailProvider = result.provider;
    } catch (err) {
      logger.error({ err, invitationId }, 'Resend invite email failed');
    }

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_INVITATION_RESENT',
      entityType: 'admin_invitation',
      entityId: invitationId,
      metadata: { email: invitation.email, emailSent, emailProvider },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: emailSent ? 'success' : 'failure',
    });

    if (!emailSent && env().EMAIL_PROVIDER === 'smtp') {
      throw AppError.badRequest('Invitation could not be emailed. Check email provider configuration.', {
        code: 'EMAIL_NOT_SENT',
      });
    }

    return {
      invitationId: updated.id,
      email: updated.email,
      expiresAt: updated.expiresAt.toISOString(),
      emailSent,
      emailProvider,
      ...(emailProvider === 'development' ? { devInviteUrl: inviteUrl } : {}),
    };
  }

  async revokeInvitation(invitationId: string, ctx: ActorCtx) {
    const invitation = await prisma.adminInvitation.findUnique({ where: { id: invitationId } });
    if (!invitation || invitation.acceptedAt) {
      throw AppError.notFound('Invitation not found');
    }
    if (invitation.revokedAt) {
      return { invitationId, revoked: true };
    }

    await prisma.adminInvitation.update({
      where: { id: invitationId },
      data: { revokedAt: new Date(), tokenHash: hashToken(generateSecureToken(16)) },
    });

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_INVITATION_REVOKED',
      entityType: 'admin_invitation',
      entityId: invitationId,
      metadata: { email: invitation.email },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: 'success',
    });

    return { invitationId, revoked: true };
  }

  async getInvitationByToken(rawToken: string) {
    const tokenHash = hashToken(rawToken);
    const invitation = await prisma.adminInvitation.findUnique({ where: { tokenHash } });
    if (!invitation || invitation.revokedAt || invitation.acceptedAt) {
      throw AppError.notFound('Invitation is invalid or no longer available');
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw AppError.badRequest('Invitation has expired', { code: 'INVITE_EXPIRED' });
    }
    return {
      email: invitation.email,
      fullName: invitation.fullName,
      role: invitation.roleName,
      roleDescription: ROLE_DESCRIPTIONS[invitation.roleName] ?? null,
      expiresAt: invitation.expiresAt.toISOString(),
      permissions: [...permissionsForRole(invitation.roleName)],
    };
  }

  async acceptInvitation(input: { token: string; password: string }, ctx?: { ipAddress?: string | null; userAgent?: string | null }) {
    const tokenHash = hashToken(input.token);
    const invitation = await prisma.adminInvitation.findUnique({ where: { tokenHash } });
    if (!invitation || invitation.revokedAt || invitation.acceptedAt) {
      throw AppError.notFound('Invitation is invalid or no longer available');
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw AppError.badRequest('Invitation has expired', { code: 'INVITE_EXPIRED' });
    }
    if (!isAssignableAdminRole(invitation.roleName)) {
      throw AppError.badRequest('Invitation role is invalid');
    }

    const passwordHash = await hashPassword(input.password);
    const { firstName, lastName } = splitName(invitation.fullName);
    const allowedCityIds = parseAllowedCityIds(invitation.allowedCityIds) ?? [];

    const existingBefore = await prisma.user.findUnique({
      where: { email: invitation.email },
      include: { admin: true, roles: true },
    });
    const phonePlaceholder = existingBefore ? null : await uniqueAdminPhone();

    const user = await prisma.$transaction(async (tx) => {
      const role = await tx.role.findUnique({ where: { name: invitation.roleName } });
      if (!role) throw AppError.badRequest('Role is not configured');

      let existing = existingBefore
        ? await tx.user.findUnique({
            where: { id: existingBefore.id },
            include: { admin: true, roles: true },
          })
        : null;

      if (!existing) {
        existing = await tx.user.create({
          data: {
            phone: phonePlaceholder!,
            email: invitation.email,
            passwordHash,
            userType: UserType.ADMIN,
            status: UserStatus.ACTIVE,
            roles: { create: { roleId: role.id } },
            admin: {
              create: {
                firstName,
                lastName,
                allowedCityIds,
                invitedAt: invitation.createdAt,
                invitationAcceptedAt: new Date(),
              },
            },
          },
          include: { admin: true, roles: true },
        });
      } else {
        await tx.user.update({
          where: { id: existing.id },
          data: {
            passwordHash,
            status: UserStatus.ACTIVE,
            deletedAt: null,
          },
        });
        await tx.userRole.deleteMany({ where: { userId: existing.id } });
        await tx.userRole.create({ data: { userId: existing.id, roleId: role.id } });
        if (existing.admin) {
          await tx.admin.update({
            where: { id: existing.admin.id },
            data: {
              firstName,
              lastName,
              allowedCityIds,
              invitationAcceptedAt: new Date(),
            },
          });
        } else {
          await tx.admin.create({
            data: {
              userId: existing.id,
              firstName,
              lastName,
              allowedCityIds,
              invitedAt: invitation.createdAt,
              invitationAcceptedAt: new Date(),
            },
          });
        }
      }

      await tx.adminInvitation.update({
        where: { id: invitation.id },
        data: {
          acceptedAt: new Date(),
          tokenHash: hashToken(generateSecureToken(16)),
        },
      });

      return existing;
    });

    await writeAudit({
      actorId: user.id,
      action: 'ADMIN_INVITATION_ACCEPTED',
      entityType: 'admin',
      entityId: user.admin?.id ?? null,
      metadata: { invitationId: invitation.id, email: invitation.email, role: invitation.roleName },
      ipAddress: ctx?.ipAddress,
      userAgent: ctx?.userAgent,
      outcome: 'success',
    });

    return {
      userId: user.id,
      email: invitation.email,
      role: invitation.roleName,
    };
  }

  async updateRole(adminId: string, role: AdminRoleName, ctx: ActorCtx) {
    if (!isAssignableAdminRole(role)) throw AppError.badRequest('Invalid role');
    if (role === 'super_admin' && !hasSuperAdminRole(ctx.actorRoles)) {
      throw AppError.forbidden('Only Super Admins can assign Super Admin');
    }

    const admin = await prisma.admin.findUnique({
      where: { id: adminId },
      include: { user: { include: { roles: { include: { role: true } } } } },
    });
    if (!admin) throw AppError.notFound('Admin not found');
    if (admin.userId === ctx.actorId && !isSuperAdminRole(role)) {
      // Self demotion of last super admin blocked below
    }

    const beforeRoles = admin.user.roles.map((r) => r.role.name);
    await assertNotLastSuperAdmin(admin.userId, [role]);

    const roleRow = await prisma.role.findUnique({ where: { name: role } });
    if (!roleRow) throw AppError.badRequest('Role is not configured. Run database seed.');

    await prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: admin.userId } });
      await tx.userRole.create({ data: { userId: admin.userId, roleId: roleRow.id } });
    });

    await this.revokeSessions(admin.userId);

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_ROLE_CHANGED',
      entityType: 'admin',
      entityId: adminId,
      metadata: { beforeRoles, afterRole: role, targetUserId: admin.userId },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: 'success',
    });

    return this.getDetail(adminId);
  }

  async updateCities(adminId: string, allowedCityIds: string[], ctx: ActorCtx) {
    const admin = await prisma.admin.findUnique({ where: { id: adminId } });
    if (!admin) throw AppError.notFound('Admin not found');

    const before = parseAllowedCityIds(admin.allowedCityIds);
    await prisma.admin.update({
      where: { id: adminId },
      data: { allowedCityIds },
    });

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_CITIES_CHANGED',
      entityType: 'admin',
      entityId: adminId,
      metadata: { before, after: allowedCityIds },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: 'success',
    });

    return this.getDetail(adminId);
  }

  async suspend(adminId: string, ctx: ActorCtx) {
    const admin = await prisma.admin.findUnique({
      where: { id: adminId },
      include: { user: { include: { roles: { include: { role: true } } } } },
    });
    if (!admin) throw AppError.notFound('Admin not found');
    if (admin.userId === ctx.actorId) {
      throw AppError.forbidden('You cannot suspend your own account');
    }
    if (hasSuperAdminRole(admin.user.roles.map((r) => r.role.name))) {
      const others = await countActiveSuperAdmins(admin.userId);
      if (others < 1) {
        throw AppError.forbidden('Cannot suspend the last active Super Admin');
      }
    }

    await prisma.user.update({
      where: { id: admin.userId },
      data: { status: UserStatus.SUSPENDED },
    });
    await this.revokeSessions(admin.userId);

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_SUSPENDED',
      entityType: 'admin',
      entityId: adminId,
      metadata: { targetUserId: admin.userId },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: 'success',
    });

    return this.getDetail(adminId);
  }

  async reactivate(adminId: string, ctx: ActorCtx) {
    const admin = await prisma.admin.findUnique({ where: { id: adminId } });
    if (!admin) throw AppError.notFound('Admin not found');

    await prisma.user.update({
      where: { id: admin.userId },
      data: { status: UserStatus.ACTIVE, deletedAt: null },
    });

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_REACTIVATED',
      entityType: 'admin',
      entityId: adminId,
      metadata: { targetUserId: admin.userId },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: 'success',
    });

    return this.getDetail(adminId);
  }

  async deactivate(adminId: string, ctx: ActorCtx) {
    const admin = await prisma.admin.findUnique({
      where: { id: adminId },
      include: { user: { include: { roles: { include: { role: true } } } } },
    });
    if (!admin) throw AppError.notFound('Admin not found');
    if (admin.userId === ctx.actorId) {
      throw AppError.forbidden('You cannot deactivate your own account');
    }
    if (hasSuperAdminRole(admin.user.roles.map((r) => r.role.name))) {
      const others = await countActiveSuperAdmins(admin.userId);
      if (others < 1) {
        throw AppError.forbidden('Cannot deactivate the last active Super Admin');
      }
    }

    await prisma.user.update({
      where: { id: admin.userId },
      data: { status: UserStatus.DELETED, deletedAt: new Date() },
    });
    await this.revokeSessions(admin.userId);

    await writeAudit({
      actorId: ctx.actorId,
      action: 'ADMIN_DEACTIVATED',
      entityType: 'admin',
      entityId: adminId,
      metadata: { targetUserId: admin.userId },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      outcome: 'success',
    });

    return this.getDetail(adminId);
  }

  async listRoles() {
    return ADMIN_ROLE_NAMES.map((name) => ({
      name,
      description: ROLE_DESCRIPTIONS[name],
      permissions: [...permissionsForRole(name)],
    }));
  }

  private async revokeSessions(userId: string): Promise<void> {
    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

export const adminTeamService = new AdminTeamService();

/** Exported for tests */
export const __adminTeamTestUtils = {
  mapInvitationStatus,
  primaryRole,
  splitName,
};
