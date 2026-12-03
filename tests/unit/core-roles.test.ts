import { describe, expect, it, vi } from 'vitest';
import { ensureCoreRoles } from '../../src/modules/auth/core-roles';

describe('ensureCoreRoles', () => {
  it('upserts customer, pilot and admin roles by name (idempotent)', async () => {
    const upsert = vi.fn(async () => ({}));
    const names = await ensureCoreRoles({ role: { upsert } } as never);

    expect(names).toContain('customer');
    expect(names).toContain('pilot');
    expect(names).toContain('super_admin');
    expect(names).toContain('admin');
    expect(upsert).toHaveBeenCalledTimes(names.length);
    expect(upsert).toHaveBeenCalledWith({
      where: { name: 'customer' },
      create: { name: 'customer', description: 'Customer role' },
      update: { description: 'Customer role' },
    });
    expect(upsert).toHaveBeenCalledWith({
      where: { name: 'pilot' },
      create: { name: 'pilot', description: 'Pilot role' },
      update: { description: 'Pilot role' },
    });
  });
});
