import { describe, expect, it } from 'vitest';
import {
  ADMIN_ROLE_NAMES,
  hasSuperAdminRole,
  isAssignableAdminRole,
  permissionsForRole,
  ROLE_PERMISSION_MATRIX,
} from '../../src/modules/rbac/permissions';
import { hasAnyPermission, isCityAllowed } from '../../src/modules/rbac/rbac.service';
import { redactSensitive } from '../../src/modules/audit/audit.service';
import { DEFAULT_PLATFORM_SETTINGS } from '../../src/modules/platform-settings/platform-settings.schemas';
import { AppError } from '../../src/common/errors/AppError';

describe('RBAC matrix', () => {
  it('gives super_admin every permission', () => {
    const perms = permissionsForRole('super_admin');
    expect(perms).toContain('admin_users:invite');
    expect(perms).toContain('settings:write');
    expect(perms.length).toBeGreaterThan(20);
  });

  it('maps legacy admin alias to full access', () => {
    expect(hasSuperAdminRole(['admin'])).toBe(true);
    expect(permissionsForRole('admin')).toEqual(ROLE_PERMISSION_MATRIX.super_admin);
  });

  it('keeps viewer read-only (no invite/write admin users)', () => {
    const perms = permissionsForRole('viewer');
    expect(perms).not.toContain('admin_users:invite');
    expect(perms).not.toContain('admin_users:write');
    expect(perms).toContain('rides:read');
  });

  it('blocks finance from mutating pricing', () => {
    const perms = permissionsForRole('finance');
    expect(perms).toContain('payments:read');
    expect(perms).not.toContain('pricing:write');
  });

  it('only allows assignable canonical roles via team API', () => {
    for (const role of ADMIN_ROLE_NAMES) {
      expect(isAssignableAdminRole(role)).toBe(true);
    }
    expect(isAssignableAdminRole('admin')).toBe(false);
    expect(isAssignableAdminRole('customer')).toBe(false);
  });

  it('hasAnyPermission respects super_admin bypass', () => {
    const user = {
      id: '1',
      userType: 'ADMIN' as const,
      roles: ['super_admin'],
      permissions: [] as string[],
      allowedCityIds: null as string[] | null,
    };
    expect(hasAnyPermission(user, ['settings:write'])).toBe(true);
  });

  it('enforces city scope when cities are assigned', () => {
    expect(isCityAllowed(null, 'hyderabad')).toBe(true);
    expect(isCityAllowed([], 'hyderabad')).toBe(true);
    expect(isCityAllowed(['hyderabad'], 'hyderabad')).toBe(true);
    expect(isCityAllowed(['hyderabad'], 'kolkata')).toBe(false);
  });
});

describe('audit redaction', () => {
  it('redacts secrets recursively', () => {
    const redacted = redactSensitive({
      email: 'a@b.com',
      password: 'secret',
      nested: { invitationToken: 'tok', otp: '123456', keep: true },
      apiKey: 'x',
    }) as Record<string, unknown>;
    expect(redacted.email).toBe('a@b.com');
    expect(redacted.password).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).invitationToken).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).otp).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).keep).toBe(true);
    expect(redacted.apiKey).toBe('[REDACTED]');
  });
});

describe('platform settings schema via service', () => {
  it('accepts a valid patch', async () => {
    const { applyPlatformSettingsPatch } = await import(
      '../../src/modules/platform-settings/platform-settings.service'
    );
    const next = applyPlatformSettingsPatch(DEFAULT_PLATFORM_SETTINGS, {
      supportEmail: 'help@flyt.app',
      maintenanceMode: true,
    });
    expect(next.supportEmail).toBe('help@flyt.app');
    expect(next.maintenanceMode).toBe(true);
  });

  it('rejects invalid email', async () => {
    const { applyPlatformSettingsPatch } = await import(
      '../../src/modules/platform-settings/platform-settings.service'
    );
    expect(() =>
      applyPlatformSettingsPatch(DEFAULT_PLATFORM_SETTINGS, {
        supportEmail: 'not-an-email',
      }),
    ).toThrow(AppError);
  });
});
