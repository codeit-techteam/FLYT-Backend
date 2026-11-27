import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { AppError } from '../../common/errors/AppError';

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface WriteAuditInput {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  outcome?: AuditOutcome;
}

export const REDACTED = '[REDACTED]';

const SENSITIVE_WORDS = new Set([
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'token',
  'tokens',
  'secret',
  'secrets',
  'otp',
  'authorization',
  'cookie',
  'cookies',
  'credential',
  'credentials',
  'apikey',
  'signature',
]);

const SENSITIVE_COMPACT_FRAGMENTS = [
  'password',
  'secret',
  'apikey',
  'privatekey',
  'accesskey',
  'secretkey',
  'authtoken',
];

/** True when a metadata key name looks like it carries a secret. */
export function isSensitiveKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.some((w) => SENSITIVE_WORDS.has(w))) return true;
  for (let i = 0; i < words.length - 1; i += 1) {
    if (words[i + 1] === 'key' && ['api', 'private', 'access', 'secret', 'signing'].includes(words[i]!)) {
      return true;
    }
  }
  const compact = words.join('');
  if (compact.endsWith('token')) return true;
  return SENSITIVE_COMPACT_FRAGMENTS.some((f) => compact.includes(f));
}

const MAX_DEPTH = 8;

/** Recursively replaces values of sensitive keys; returns a JSON-safe clone. */
export function redactSensitive(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[TRUNCATED]';
  if (seen.has(value as object)) return '[CIRCULAR]';
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((v) => redactSensitive(v, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSensitiveKey(k) ? REDACTED : redactSensitive(v, depth + 1, seen);
  }
  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Persist an audit entry. Never throws: audit failure must not break the business operation.
 * `outcome` and `userAgent` live in metadata (no schema churn); sensitive keys are redacted.
 */
export async function writeAudit(input: WriteAuditInput): Promise<void> {
  try {
    const metadata = (redactSensitive(input.metadata ?? {}) ?? {}) as Record<string, unknown>;
    metadata.outcome = input.outcome ?? 'success';
    if (input.userAgent) metadata.userAgent = input.userAgent.slice(0, 512);

    let entityId: string | null = null;
    if (input.entityId) {
      if (UUID_RE.test(input.entityId)) entityId = input.entityId;
      else metadata.entityRef = input.entityId;
    }

    await prisma.auditLog.create({
      data: {
        actorId: input.actorId ?? null,
        action: input.action.slice(0, 128),
        entityType: input.entityType.slice(0, 64),
        entityId,
        metadata: metadata as Prisma.InputJsonValue,
        ipAddress: input.ipAddress ? input.ipAddress.slice(0, 64) : null,
      },
    });
  } catch (err) {
    logger.error(
      { err, action: input.action, entityType: input.entityType },
      'Failed to write audit log (non-fatal)',
    );
  }
}

export interface AuditLogDto {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actor: { id: string; email: string | null; name: string | null } | null;
  ipAddress: string | null;
  userAgent: string | null;
  outcome: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

type AuditRow = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Prisma.JsonValue | null;
  ipAddress: string | null;
  createdAt: Date;
  actor?: {
    id: string;
    email: string | null;
    admin?: { firstName: string | null; lastName: string | null } | null;
  } | null;
};

export function toAuditLogDto(row: AuditRow): AuditLogDto {
  const redacted = redactSensitive(
    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {},
  ) as Record<string, unknown>;
  const { outcome, userAgent, ...rest } = redacted;
  const name = row.actor?.admin
    ? [row.actor.admin.firstName, row.actor.admin.lastName].filter(Boolean).join(' ') || null
    : null;
  return {
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    actor: row.actor
      ? { id: row.actor.id, email: row.actor.email ?? null, name }
      : null,
    ipAddress: row.ipAddress,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
    outcome: typeof outcome === 'string' ? outcome : 'success',
    metadata: rest,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ListAuditLogsQuery {
  actorId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  q?: string;
  from?: Date;
  to?: Date;
  outcome?: AuditOutcome;
  page?: number;
  limit?: number;
}

const actorSelect = {
  id: true,
  email: true,
  admin: { select: { firstName: true, lastName: true } },
} as const;

export function buildAuditWhere(query: ListAuditLogsQuery): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (query.actorId) and.push({ actorId: query.actorId });
  if (query.action) and.push({ action: { contains: query.action, mode: 'insensitive' } });
  if (query.entityType) and.push({ entityType: query.entityType });
  if (query.entityId) and.push({ entityId: query.entityId });
  if (query.from || query.to) {
    and.push({
      createdAt: {
        ...(query.from ? { gte: query.from } : {}),
        ...(query.to ? { lte: query.to } : {}),
      },
    });
  }
  if (query.outcome) {
    and.push({ metadata: { path: ['outcome'], equals: query.outcome } });
  }
  const q = query.q?.trim();
  if (q) {
    and.push({
      OR: [
        { action: { contains: q, mode: 'insensitive' } },
        { entityType: { contains: q, mode: 'insensitive' } },
        { ipAddress: { contains: q } },
        { actor: { email: { contains: q, mode: 'insensitive' } } },
        ...(UUID_RE.test(q) ? [{ entityId: q }, { actorId: q }] : []),
      ],
    });
  }
  return and.length ? { AND: and } : {};
}

export async function listAuditLogs(query: ListAuditLogsQuery) {
  const page = Math.max(query.page ?? 1, 1);
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const where = buildAuditWhere(query);

  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { actor: { select: actorSelect } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.auditLog.count({ where }),
  ]);

  return { items: rows.map(toAuditLogDto), total, page, limit };
}

export async function getAuditLog(id: string): Promise<AuditLogDto> {
  const row = await prisma.auditLog.findUnique({
    where: { id },
    include: { actor: { select: actorSelect } },
  });
  if (!row) throw AppError.notFound('Audit log not found');
  return toAuditLogDto(row);
}
