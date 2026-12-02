#!/usr/bin/env node
/**
 * Verify the production service catalogue without any database writes.
 * Usage: API_BASE_URL=https://flyt-api-fweyaaf7g3d9ggck.centralindia-01.azurewebsites.net/api/v1 node scripts/verify-service-catalogue.mjs
 * Exit 1 when no bookable category exists (the current production blocker).
 */
const base = (process.env.API_BASE_URL || 'http://localhost:5050/api/v1').replace(/\/$/, '');

let res;
try {
  res = await fetch(`${base}/service-categories`);
} catch (err) {
  console.error(`GET ${base}/service-categories unreachable: ${err.cause?.code ?? err.message}`);
  process.exit(1);
}
if (!res.ok) {
  console.error(`GET /service-categories -> HTTP ${res.status}`);
  process.exit(1);
}
const body = await res.json();
const items = Array.isArray(body.data) ? body.data : [];
console.log(`service-categories: ${items.length}`);
for (const c of items) {
  console.log(`- ${c.code} bookable=${Boolean(c.bookable)} pricing=${c.pricing ? c.pricing.pricingConfigurationId : 'none'}`);
}
const bookable = items.filter((c) => c.bookable);
if (bookable.length === 0) {
  console.error('BLOCKED: no bookable category. Create categories (Admin catalogue API / approved seed) then approved pricing in Admin > Pricing.');
  process.exit(1);
}
console.log(`OK: ${bookable.length} bookable categor${bookable.length === 1 ? 'y' : 'ies'}`);
