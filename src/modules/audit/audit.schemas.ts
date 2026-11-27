import { z } from 'zod';

export const auditLogListQuerySchema = z.object({
  actorId: z.string().uuid().optional(),
  action: z.string().max(128).optional(),
  entityType: z.string().max(64).optional(),
  entityId: z.string().uuid().optional(),
  q: z.string().max(200).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  outcome: z.enum(['success', 'failure', 'denied']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const auditLogParamsSchema = z.object({ id: z.string().uuid() });
