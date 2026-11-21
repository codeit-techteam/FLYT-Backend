import { describe, expect, it } from 'vitest';
import { customersService } from '../../src/modules/customers/customers.service';

describe('CustomersService avatar validation (unit-ish guards)', () => {
  it('rejects non-image mime types without touching the database', async () => {
    await expect(
      customersService.uploadAvatar('00000000-0000-4000-8000-000000000000', {
        imageBase64: 'aaaa',
        mimeType: 'application/pdf',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
