import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Template = {
  vehicleCategories: Array<{ code: string; capacity: number }>;
  serviceCategories: Array<{ code: string; vehicleCategoryCode: string }>;
};

const template = JSON.parse(
  readFileSync(new URL('../../scripts/service-catalogue.template.json', import.meta.url), 'utf8'),
) as Template & Record<string, unknown>;

describe('service catalogue seed template', () => {
  it('contains no fare values (pricing requires business approval via Admin)', () => {
    const fareFields = ['baseFare', 'perKmRate', 'perMinuteRate', 'minimumFare', 'price', 'fare'];
    for (const row of [...template.vehicleCategories, ...template.serviceCategories]) {
      for (const field of fareFields) {
        expect(row).not.toHaveProperty(field);
      }
    }
  });

  it('has unique codes and valid vehicle references', () => {
    const vehicleCodes = template.vehicleCategories.map((v) => v.code);
    expect(new Set(vehicleCodes).size).toBe(vehicleCodes.length);
    const serviceCodes = template.serviceCategories.map((s) => s.code);
    expect(new Set(serviceCodes).size).toBe(serviceCodes.length);
    for (const s of template.serviceCategories) {
      expect(vehicleCodes).toContain(s.vehicleCategoryCode);
    }
    for (const v of template.vehicleCategories) {
      expect(v.capacity).toBeGreaterThan(0);
    }
  });
});
