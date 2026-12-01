#!/usr/bin/env node
/**
 * Production-safe worker smoke checks against the worker health HTTP server.
 * Does not enqueue jobs, send OTPs, or create rides.
 *
 * Usage: SMOKE_WORKER_BASE_URL=https://flyt-worker.azurewebsites.net node scripts/smoke-worker.mjs
 *
 * If flyt-worker is private, do not expose it for this script. Run the same
 * requests from a host inside the production VNet, or read App Service logs.
 */
const base = (process.env.SMOKE_WORKER_BASE_URL || '').replace(/\/$/, '');

function redact(value) {
  return String(value)
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-db-url]')
    .replace(/rediss?:\/\/\S+/gi, '[redacted-redis-url]')
    .replace(/(secret|password|key)=([^&\s]+)/gi, '$1=[redacted]');
}

if (!base) {
  console.error('SMOKE_WORKER_BASE_URL is required');
  console.error('Example: SMOKE_WORKER_BASE_URL=https://flyt-worker.azurewebsites.net npm run smoke:worker');
  console.error('If the worker is private, run this from the VNet instead of publishing the site.');
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(base);
} catch {
  console.error('SMOKE_WORKER_BASE_URL is not a valid URL');
  process.exit(1);
}

if (parsed.protocol !== 'https:' && process.env.ALLOW_INSECURE_SMOKE !== 'true') {
  console.error(`Refusing non-HTTPS worker smoke URL (got ${parsed.protocol}).`);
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
    throw new Error(`connection failed (${err.message}). Check HTTPS, private DNS, and that flyt-worker is running.`);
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
  assert(body?.data?.role === 'worker', 'role is not worker');
});

await check('GET /health', async () => {
  const { status, body } = await get('/health');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.initialized === true, 'worker not initialized');
  assert(body?.data?.workersStarted === true, 'workers not started');
  assert(body?.data?.checks?.database === true, 'database unhealthy');
  assert(body?.data?.checks?.redis === true, 'redis unhealthy');
  assert(Array.isArray(body?.data?.queues) && body.data.queues.length >= 4, 'queues not registered');
  assert(!body?.data?.error, 'worker reported initialization error');
});

await check('GET /ready', async () => {
  const { status, body } = await get('/ready');
  assert(status === 200, `expected 200, got ${status}`);
  assert(body?.data?.ready === true, 'worker not ready');
});

if (failures.length) {
  console.error(`\n${failures.length} worker smoke check(s) failed against ${parsed.origin}`);
  process.exit(1);
}

console.log(`\nWorker smoke checks passed against ${parsed.origin}`);
