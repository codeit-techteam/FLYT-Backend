/**
 * Service catalogue seed — categories ONLY, never fares.
 *
 * Dry-run by default (prints what would be upserted, writes nothing).
 * To apply, business approval is required:
 *
 *   CONFIRM_SERVICE_CATALOGUE_SEED=APPROVED npx tsx scripts/seed-service-catalogue.ts --apply scripts/service-catalogue.template.json
 *
 * After categories exist, an admin enters approved fares in the Admin
 * console (Pricing) — POST /admin/pricing-configurations. Until then
 * GET /service-categories returns bookable=false for every category.
 */
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

type Template = {
  vehicleCategories: Array<{ code: string; name: string; description?: string; capacity: number; sortOrder?: number }>;
  serviceCategories: Array<{ code: string; name: string; description?: string; vehicleCategoryCode: string }>;
};

async function main() {
  const apply = process.argv.includes('--apply');
  const file = process.argv.find((a) => a.endsWith('.json')) ?? 'scripts/service-catalogue.template.json';
  const template = JSON.parse(readFileSync(file, 'utf8')) as Template;

  if (!apply) {
    console.log(`[dry-run] ${template.vehicleCategories.length} vehicle + ${template.serviceCategories.length} service categories from ${file}`);
    console.log('[dry-run] No database writes. Re-run with --apply and CONFIRM_SERVICE_CATALOGUE_SEED=APPROVED after business approval.');
    return;
  }
  if (process.env.CONFIRM_SERVICE_CATALOGUE_SEED !== 'APPROVED') {
    throw new Error('Refusing to write: set CONFIRM_SERVICE_CATALOGUE_SEED=APPROVED (business approval gate).');
  }

  const prisma = new PrismaClient();
  try {
    const vehicleIds = new Map<string, string>();
    for (const v of template.vehicleCategories) {
      const row = await prisma.vehicleCategory.upsert({
        where: { code: v.code },
        create: v,
        update: { name: v.name, description: v.description, capacity: v.capacity, sortOrder: v.sortOrder ?? 0 },
      });
      vehicleIds.set(v.code, row.id);
    }
    for (const s of template.serviceCategories) {
      const vehicleCategoryId = vehicleIds.get(s.vehicleCategoryCode);
      if (!vehicleCategoryId) throw new Error(`Unknown vehicleCategoryCode ${s.vehicleCategoryCode}`);
      await prisma.serviceCategory.upsert({
        where: { code: s.code },
        create: { code: s.code, name: s.name, description: s.description, vehicleCategoryId },
        update: { name: s.name, description: s.description, vehicleCategoryId },
      });
    }
    const count = await prisma.serviceCategory.count({ where: { isActive: true } });
    console.log(`[applied] Active service categories now: ${count}. Next: Admin > Pricing > Create configuration with approved fares.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
