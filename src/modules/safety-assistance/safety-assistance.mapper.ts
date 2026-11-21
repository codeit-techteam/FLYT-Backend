import type {
  Customer,
  Pilot,
  Ride,
  SafetyAssistanceSession,
  SafetyCall,
  SafetyOperator,
  User,
  Vehicle,
} from '@prisma/client';
import { getSafetyCallProvider } from '../../infrastructure/voice';
import type { SafetyAssistanceSessionDto, SafetyOperatorDto } from './safety-assistance.types';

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
};

export function toOperatorDto(op: SafetyOperator): SafetyOperatorDto {
  return {
    id: op.id,
    userId: op.userId,
    displayName: op.displayName,
    phone: op.phone,
    avatarUrl: op.avatarUrl,
    operatorStatus: op.operatorStatus,
    isAvailable: op.isAvailable,
    activeSessionId: op.activeSessionId,
  };
}

export function toSessionDto(
  session: SessionWithRelations,
  options?: { includeSensitive?: boolean },
): SafetyAssistanceSessionDto {
  const includeSensitive = options?.includeSensitive ?? false;
  const latestCall = session.calls?.[0];
  const provider = getSafetyCallProvider();
  const vehicle = session.pilot?.vehicles?.[0];

  return {
    id: session.id,
    rideId: session.rideId,
    customerId: session.customerId,
    pilotId: session.pilotId,
    assignedOperatorId: session.assignedOperatorId,
    status: session.status,
    requestedAt: session.requestedAt.toISOString(),
    assignedAt: session.assignedAt?.toISOString() ?? null,
    callInitiatedAt: session.callInitiatedAt?.toISOString() ?? null,
    callConnectedAt: session.callConnectedAt?.toISOString() ?? null,
    callEndedAt: session.callEndedAt?.toISOString() ?? null,
    closedAt: session.closedAt?.toISOString() ?? null,
    closedReason: session.closedReason,
    operator: session.assignedOperator
      ? {
          id: session.assignedOperator.id,
          displayName: session.assignedOperator.displayName,
          avatarUrl: session.assignedOperator.avatarUrl,
          operatorStatus: session.assignedOperator.operatorStatus,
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
};
