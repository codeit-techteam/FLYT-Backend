#!/usr/bin/env node
/**
 * Production-safe API smoke checks.
 * Does not create rides, send OTPs, or trigger payments.
 *
 * Usage: SMOKE_API_BASE_URL=https://flyt-api.azurewebsites.net node scripts/smoke-api.mjs
 */
const base = (process.env.SMOKE_API_BASE_URL || process.env.API_BASE_URL || '').replace(/\/$/, '');

function redact(value) {
  return String(value)
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-db-url]')
    .replace(/rediss?:\/\/\S+/gi, '[redacted-redis-url]')
    .replace(/(secret|password|key)=([^&\s]+)/gi, '$1=[redacted]');
}

if (!base) {
  console.error('SMOKE_API_BASE_URL (or API_BASE_URL) is required');
  console.error('Example: SMOKE_API_BASE_URL=https://flyt-api.azurewebsites.net npm run smoke:api');
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(base);
} catch {
  console.error('SMOKE_API_BASE_URL is not a valid URL');
  process.exit(1);
}

if (parsed.protocol !== 'https:' && process.env.ALLOW_INSECURE_SMOKE !== 'true') {
  console.error(`Refusing non-HTTPS API smoke URL (got ${parsed.protocol}).`);
  console.error('Use the public https:// host of flyt-api.');
  process.exit(1);
}

async function get(path) {
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new Error(`connection failed (${err.message}). Check HTTPS, DNS, and that flyt-api is running.`);
  }
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: redact(text.slice(0, 180)) };
  }
  return { status: res.status, body };
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const failures = [];

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}: ${redact(err.message)}`);
    failures.push(name);
  }
}

await check('GET /live', async () => {
  const { status, body } = await get('/live');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.live === true, 'live flag missing');
});

await check('GET /health/live', async () => {
  const { status, body } = await get('/health/live');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.live === true, 'live flag missing');
});

await check('GET /ready', async () => {
  const { status, body } = await get('/ready');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.ready === true, 'not ready');
});

await check('GET /health/ready', async () => {
  const { status, body } = await get('/health/ready');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.ready === true, 'not ready');
});

await check('GET /health (db+redis)', async () => {
  const { status, body } = await get('/health');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.checks?.database === true, 'database unhealthy');
  assert(body?.data?.checks?.redis === true, 'redis unhealthy');
});

await check('Auth endpoint responds (no OTP send)', async () => {
  let res;
  try {
    res = await fetch(`${base}/api/v1/auth/send-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new Error(`connection failed (${err.message})`);
  }
  assert([400, 422, 429].includes(res.status), `expected 400, 422, or 429, got ${res.status}`);
});

if (failures.length) {
  console.error(`\n${failures.length} smoke check(s) failed against ${parsed.origin}`);
  process.exit(1);
}

console.log(`\nAPI smoke checks passed against ${parsed.origin}`);
