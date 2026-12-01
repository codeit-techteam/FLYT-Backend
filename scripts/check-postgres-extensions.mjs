#!/usr/bin/env node
/**
 * Read-only check that production PostgreSQL already has the extensions
 * Prisma migrations expect. Does not CREATE EXTENSION and does not migrate.
 *
 * Requires DATABASE_URL. Prints extension names and PostGIS_Version() only.
 */
import { PrismaClient } from '@prisma/client';

const required = ['postgis', 'uuid-ossp', 'pgcrypto'];

function redact(message) {
  return String(message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-db-url]');
}

const prisma = new PrismaClient();

try {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT extname::text AS extname FROM pg_extension WHERE extname IN ('postgis', 'uuid-ossp', 'pgcrypto')",
  );
  const have = new Set(rows.map((row) => row.extname));
  console.log(`Extensions present: ${[...have].sort().join(', ') || '(none)'}`);

  const missing = required.filter((name) => !have.has(name));
  if (missing.length) {
    console.error(`Missing extensions: ${missing.join(', ')}`);
    console.error('Enable them manually on Azure PostgreSQL before migrate.');
    console.error('This check does not run CREATE EXTENSION.');
    process.exitCode = 1;
  } else {
    const versionRows = await prisma.$queryRawUnsafe('SELECT PostGIS_Version() AS version');
    const version = versionRows[0]?.version;
    console.log(`PostGIS_Version: ${version ?? 'unknown'}`);
  }
} catch (err) {
  const message = err instanceof Error ? err.message : 'extension check failed';
  console.error(redact(message));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
