#!/usr/bin/env node
/**
 * Scan committed Prisma migrations for destructive SQL.
 * Does not connect to a database and does not apply migrations.
 *
 * Exit 1 when destructive statements exist unless:
 *   --report                         print findings and exit 0
 *   MIGRATION_DESTRUCTIVE_ACK=acknowledge-destructive-sql
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const reportOnly = process.argv.includes('--report');
const ack = process.env.MIGRATION_DESTRUCTIVE_ACK || '';
const ACK = 'acknowledge-destructive-sql';

const rules = [
  { id: 'DROP TABLE', re: /\bDROP\s+TABLE\b/i },
  { id: 'DROP COLUMN', re: /\bDROP\s+COLUMN\b/i },
  { id: 'TRUNCATE', re: /\bTRUNCATE\b/i },
  { id: 'DELETE FROM', re: /\bDELETE\s+FROM\b/i },
];

function stripComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

const findings = [];

for (const dir of readdirSync(root)) {
  const sqlPath = join(root, dir, 'migration.sql');
  let raw;
  try {
    if (!statSync(sqlPath).isFile()) continue;
    raw = readFileSync(sqlPath, 'utf8');
  } catch {
    continue;
  }
  const lines = stripComments(raw).split('\n');
  lines.forEach((line, index) => {
    for (const rule of rules) {
      if (rule.re.test(line)) {
        findings.push({
          file: `prisma/migrations/${dir}/migration.sql`,
          line: index + 1,
          rule: rule.id,
          text: line.trim().slice(0, 180),
        });
      }
    }
  });
}

if (!findings.length) {
  console.log('No destructive migration statements found.');
  process.exit(0);
}

console.error(`Destructive migration statements: ${findings.length}`);
for (const finding of findings) {
  console.error(`${finding.file}:${finding.line} [${finding.rule}] ${finding.text}`);
}
console.error('These statements are reported for review. This script does not apply them.');

if (reportOnly) {
  process.exit(0);
}

if (ack === ACK) {
  console.error(`Acknowledgement accepted. The migrate workflow may continue.`);
  process.exit(0);
}

console.error(`Refusing to continue. After review, re-run with acknowledge_destructive=${ACK}`);
process.exit(1);
