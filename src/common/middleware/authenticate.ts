import type { NextFunction, Request, Response } from 'express';
import { UserType } from '@prisma/client';
import { AppError } from '../errors/AppError';
import { verifyAccessToken } from '../../modules/auth/token.service';
import { prisma } from '../../config/database';
import {
  hasAllPermissions,
  hasAnyPermission,
  isCityAllowed,
  parseAllowedCityIds,
  resolvePermissionsForRoles,
} from '../../modules/rbac/rbac.service';

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.header('authorization');
    if (!header?.startsWith('Bearer ')) {
      throw AppError.unauthorized('Missing or invalid authorization header');
    }

    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      throw AppError.unauthorized('Missing access token');
    }

    const payload = verifyAccessToken(token);

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        roles: { include: { role: true } },
        customer: true,
        pilot: true,
        admin: true,
      },
    });

    if (!user || user.status !== 'ACTIVE' || user.deletedAt) {
      throw AppError.unauthorized('User is not active');
    }

    const roles = user.roles.map((r) => r.role.name);
    const isAdmin = user.userType === UserType.ADMIN;

    req.user = {
      id: user.id,
      userType: user.userType,
      roles,
      customerId: user.customer?.id,
      pilotId: user.pilot?.id,
      adminId: user.admin?.id,
      permissions: isAdmin ? await resolvePermissionsForRoles(roles) : [],
      allowedCityIds: isAdmin ? parseAllowedCityIds(user.admin?.allowedCityIds) : null,
    };

    next();
  } catch (error) {
    if (error instanceof AppError) {
      next(error);
      return;
    }
    next(AppError.unauthorized('Invalid or expired token'));
  }
}

export function authorize(...allowed: UserType[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    if (allowed.length > 0 && !allowed.includes(req.user.userType)) {
      next(AppError.forbidden('Insufficient permissions for this resource'));
      return;
    }
    next();
  };
}

export function requireRoles(...roles: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    const hasRole = roles.some((role) => req.user!.roles.includes(role));
    if (!hasRole) {
      next(AppError.forbidden('Missing required role'));
      return;
    }
    next();
  };
}

/**
 * Require ANY of the listed permission codes (OR semantics).
 * Super admins (`super_admin` / legacy `admin`) always pass.
 * Use `requireAllPermissions` when every code is needed.
 */
export function requirePermission(...codes: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    if (req.user.userType !== UserType.ADMIN || !hasAnyPermission(req.user, codes)) {
      next(AppError.forbidden('Missing required permission'));
      return;
    }
    next();
  };
}

/** Require ALL of the listed permission codes. Super admins always pass. */
export function requireAllPermissions(...codes: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(AppError.unauthorized());
      return;
    }
    if (req.user.userType !== UserType.ADMIN || !hasAllPermissions(req.user, codes)) {
      next(AppError.forbidden('Missing required permission'));
      return;
    }
    next();
  };
}

/**
 * City scoping helper: allowed when the admin's `allowedCityIds` is null/empty (all cities)
 * or contains `cityId`. Throws 403 otherwise.
 */
export function assertCityAccess(req: Request, cityId: string | null | undefined): void {
  if (!req.user) throw AppError.unauthorized();
  if (!cityId) return;
  if (!isCityAllowed(req.user.allowedCityIds, cityId)) {
    throw AppError.forbidden('You do not have access to this city');
  }
}

/** Middleware form of `assertCityAccess`; `getCityId` reads the city from the request. */
export function requireCityAccess(getCityId: (req: Request) => string | null | undefined) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      assertCityAccess(req, getCityId(req));
      next();
    } catch (error) {
      next(error);
    }
  };
}
