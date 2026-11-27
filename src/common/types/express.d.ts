import type { UserType } from '@prisma/client';

export interface AuthUser {
  id: string;
  userType: UserType;
  roles: string[];
  customerId?: string;
  pilotId?: string;
  adminId?: string;
  /** Effective permission codes (admins only; [] for customers/pilots). */
  permissions: string[];
  /** City scope for admins. null = all cities. */
  allowedCityIds: string[] | null;
}

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: AuthUser;
    }
  }
}

export {};
