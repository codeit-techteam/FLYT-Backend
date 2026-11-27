import type {
  Customer,
  Pilot,
  Ride,
  SafetyAssistanceSession,
  SafetyCall,
  SafetyOperator,
  SOSIncident,
  User,
  Vehicle,
} from '@prisma/client';
import { getSafetyCallProvider } from '../../infrastructure/voice';
import { env } from '../../config/env';
import type { SafetyAssistanceSessionDto } from './safety-assistance.types';
import { toOperatorDto } from './operator-workforce';

export { toOperatorDto };

type SessionWithRelations = SafetyAssistanceSession & {
  assignedOperator?: SafetyOperator | null;
  calls?: SafetyCall[];
  ride?: Ride | null;
  customer?: (Customer & { user?: Pick<User, 'phone'> | null }) | null;
  pilot?:
    | (Pilot & {
        user?: Pick<User, 'phone'> | null;
        vehicles?: Vehicle[];
      })
    | null;
  sosIncident?: Pick<SOSIncident, 'id'> | null;
};

function computeWaitingSeconds(session: SafetyAssistanceSession): number | null {
  const end = session.assignedAt ?? (session.closedAt ? session.closedAt : new Date());
  if (session.status === 'REQUESTED' || session.status === 'QUEUED') {
    return Math.max(0, Math.floor((Date.now() - session.requestedAt.getTime()) / 1000));
  }
  if (session.assignedAt) {
    return Math.max(0, Math.floor((session.assignedAt.getTime() - session.requestedAt.getTime()) / 1000));
  }
  if (session.closedAt) {
    return Math.max(0, Math.floor((end.getTime() - session.requestedAt.getTime()) / 1000));
  }
  return null;
}

function secondsBetween(from: Date | null | undefined, to: Date | null | undefined): number | null {
  if (!from || !to) return null;
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 1000));
}

export function toSessionDto(
  session: SessionWithRelations,
  options?: { includeSensitive?: boolean },
): SafetyAssistanceSessionDto {
  const includeSensitive = options?.includeSensitive ?? false;
  const latestCall = session.calls?.[0];
  const provider = getSafetyCallProvider();
  const vehicle = session.pilot?.vehicles?.[0];
  const waitingSeconds = computeWaitingSeconds(session);
  const warnSeconds = env().SAFETY_ASSISTANCE_SLA_WARN_SECONDS;
  const isWaiting = session.status === 'REQUESTED' || session.status === 'QUEUED';

  return {
    id: session.id,
    rideId: session.rideId,
    customerId: session.customerId,
    pilotId: session.pilotId,
    assignedOperatorId: session.assignedOperatorId,
    status: session.status,
    priority: session.priority,
    requestReason: session.requestReason,
    resolutionNotes: session.resolutionNotes,
    requestedAt: session.requestedAt.toISOString(),
    assignedAt: session.assignedAt?.toISOString() ?? null,
    callInitiatedAt: session.callInitiatedAt?.toISOString() ?? null,
    callConnectedAt: session.callConnectedAt?.toISOString() ?? null,
    callEndedAt: session.callEndedAt?.toISOString() ?? null,
    closedAt: session.closedAt?.toISOString() ?? null,
    closedReason: session.closedReason,
    waitingSeconds,
    slaOverdue: isWaiting && waitingSeconds != null && waitingSeconds >= warnSeconds,
    linkedIncidentId: session.sosIncident?.id ?? null,
    city: session.assignedOperator?.city ?? null,
    responseSeconds: secondsBetween(session.requestedAt, session.assignedAt),
    handleSeconds: secondsBetween(session.assignedAt, session.closedAt),
    operator: session.assignedOperator
      ? {
          id: session.assignedOperator.id,
          displayName: session.assignedOperator.displayName,
          avatarUrl: session.assignedOperator.avatarUrl,
          operatorStatus: session.assignedOperator.operatorStatus,
          phone: includeSensitive ? session.assignedOperator.phone : undefined,
          city: session.assignedOperator.city,
        }
      : null,
    call: latestCall
      ? {
          id: latestCall.id,
          provider: latestCall.provider,
          status: latestCall.status,
          providerCallId: latestCall.providerCallId,
          startedAt: latestCall.startedAt?.toISOString() ?? null,
          connectedAt: latestCall.connectedAt?.toISOString() ?? null,
          endedAt: latestCall.endedAt?.toISOString() ?? null,
          durationSeconds: latestCall.durationSeconds,
          failureReason: latestCall.failureReason,
          isProductionVoice: provider.isProductionReady && latestCall.provider !== 'development',
        }
      : null,
    ride: session.ride
      ? {
          rideNumber: session.ride.rideNumber,
          status: session.ride.status,
          mode: session.ride.mode,
          pickupAddress: session.ride.pickupAddress,
          dropAddress: session.ride.dropAddress,
          pickupLat: Number(session.ride.pickupLat),
          pickupLng: Number(session.ride.pickupLng),
          dropLat: Number(session.ride.dropLat),
          dropLng: Number(session.ride.dropLng),
        }
      : undefined,
    customer: session.customer
      ? {
          id: session.customer.id,
          firstName: session.customer.firstName,
          lastName: session.customer.lastName,
          phone: includeSensitive ? session.customer.user?.phone : undefined,
          avatarUrl: session.customer.avatarUrl,
        }
      : undefined,
    pilot: session.pilot
      ? {
          id: session.pilot.id,
          firstName: session.pilot.firstName,
          lastName: session.pilot.lastName,
          phone: includeSensitive ? session.pilot.user?.phone : undefined,
          vehicle: vehicle
            ? {
                make: vehicle.make,
                model: vehicle.model,
                color: vehicle.color,
                plateNumber: vehicle.plateNumber,
              }
            : null,
        }
      : null,
  };
}

export const sessionInclude = {
  assignedOperator: true,
  calls: { orderBy: { createdAt: 'desc' as const }, take: 1 },
  ride: true,
  customer: { include: { user: { select: { phone: true } } } },
  pilot: {
    include: {
      user: { select: { phone: true } },
      vehicles: { where: { status: 'ACTIVE' as const }, take: 1 },
    },
  },
  sosIncident: { select: { id: true } },
};

export const sessionIncludeWithCalls = {
  ...sessionInclude,
  calls: { orderBy: { createdAt: 'desc' as const } },
  sosIncident: {
    select: {
      id: true,
      status: true,
      incidentType: true,
      createdAt: true,
      resolvedAt: true,
      responderAssignment: {
        select: { pilotId: true, status: true },
      },
    },
  },
};
