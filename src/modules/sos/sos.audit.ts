import { prisma } from '../../config/database';
import type { Prisma } from '@prisma/client';

export async function recordSosEvent(input: {
  incidentId: string;
  eventType: string;
  actorId?: string | null;
  actorRole?: string | null;
  metadata?: Prisma.InputJsonValue;
  tx?: Prisma.TransactionClient;
}): Promise<void> {
  const client = input.tx ?? prisma;
  await client.sosIncidentEvent.create({
    data: {
      incidentId: input.incidentId,
      eventType: input.eventType,
      actorId: input.actorId ?? null,
      actorRole: input.actorRole ?? null,
      metadata: input.metadata ?? undefined,
    },
  });
}
