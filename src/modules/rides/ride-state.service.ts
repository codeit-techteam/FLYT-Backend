import {
  type Prisma,
  type Ride,
  RideStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { canTransition } from '../../common/constants/ride';
import { getSocketGateway, type SocketEvents } from '../../config/socket';

export type TransitionActor = {
  type: 'customer' | 'pilot' | 'admin' | 'system';
  id?: string;
};

export type TransitionInput = {
  rideId: string;
  to: RideStatus;
  /** Expected current status(es). Defaults to whatever canTransition allows from DB status. */
  allowFrom?: RideStatus[];
  actor: TransitionActor;
  eventType: string;
  payload?: Record<string, unknown>;
  /** Extra ride column updates applied with the status change. */
  data?: Prisma.RideUpdateInput;
  /** When true, if ride is already at `to`, return without error (idempotent). */
  idempotent?: boolean;
  /** Skip socket emission (caller will emit). */
  silent?: boolean;
};

export type RideStatusEnvelope = {
  rideId: string;
  status: RideStatus;
  statusVersion: number;
  at: string;
  message?: string;
  startOtp?: string;
  finalFare?: number;
  pilotId?: string | null;
  /** Present on cancellation envelopes. */
  cancelledBy?: string;
  cancelledAt?: string;
  reasonCode?: string;
  reasonText?: string;
  offerId?: string;
};

/**
 * Centralized, atomic ride status transitions.
 * All lifecycle writers should route through this service.
 */
export class RideStateService {
  async transition(input: TransitionInput): Promise<Ride> {
    const result = await prisma.$transaction(async (tx) => {
      return this.transitionInTx(tx, input);
    });

    if (!input.silent) {
      this.emitLifecycle(result.ride, result.fromStatus, input);
    }

    return result.ride;
  }

  /**
   * Run a transition inside an existing Prisma transaction.
   * Caller is responsible for socket emission after commit (or pass silent:false only after commit).
   */
  async transitionInTx(
    tx: Prisma.TransactionClient,
    input: TransitionInput,
  ): Promise<{ ride: Ride; fromStatus: RideStatus; alreadyAtTarget: boolean }> {
    const ride = await tx.ride.findUnique({ where: { id: input.rideId } });
    if (!ride) throw AppError.notFound('Ride not found');

    if (ride.status === input.to) {
      if (input.idempotent !== false) {
        return { ride, fromStatus: ride.status, alreadyAtTarget: true };
      }
      throw new AppError(
        `Ride is already ${input.to}`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    const allowedFrom = input.allowFrom;
    if (allowedFrom && !allowedFrom.includes(ride.status)) {
      throw new AppError(
        `Invalid transition from ${ride.status} to ${input.to}`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    if (!allowedFrom && !canTransition(ride.status, input.to)) {
      throw new AppError(
        `Invalid transition from ${ride.status} to ${input.to}`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    if (allowedFrom && !canTransition(ride.status, input.to)) {
      throw new AppError(
        `Invalid transition from ${ride.status} to ${input.to}`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    const fromStatus = ride.status;
    const timestampPatch = this.timestampFields(input.to);
    const { status: _ignoreStatus, statusVersion: _ignoreVersion, ...restData } =
      (input.data ?? {}) as Prisma.RideUpdateInput & {
        status?: unknown;
        statusVersion?: unknown;
      };

    const updated = await tx.ride.updateMany({
      where: { id: input.rideId, status: fromStatus },
      data: {
        status: input.to,
        statusVersion: { increment: 1 },
        ...timestampPatch,
        ...restData,
      },
    });

    if (updated.count !== 1) {
      const current = await tx.ride.findUnique({ where: { id: input.rideId } });
      if (current && current.status === input.to && input.idempotent !== false) {
        return { ride: current, fromStatus, alreadyAtTarget: true };
      }
      throw new AppError(
        `Concurrent status change rejected (${fromStatus} → ${input.to})`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    await tx.rideEvent.create({
      data: {
        rideId: input.rideId,
        type: input.eventType,
        actorType: input.actor.type,
        actorId: input.actor.id,
        fromStatus,
        toStatus: input.to,
        payload: (input.payload ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });

    const next = await tx.ride.findUniqueOrThrow({ where: { id: input.rideId } });
    return { ride: next, fromStatus, alreadyAtTarget: false };
  }

  assertTransition(from: RideStatus, to: RideStatus): void {
    if (!canTransition(from, to)) {
      throw new AppError(
        `Invalid transition from ${from} to ${to}`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }
  }

  /** Strip secrets before returning rides over HTTP. */
  sanitizeRide<T extends Record<string, unknown>>(ride: T): Omit<T, 'startOtpHash'> {
    const { startOtpHash: _hash, ...safe } = ride as T & { startOtpHash?: unknown };
    return safe;
  }

  buildEnvelope(
    ride: Pick<Ride, 'id' | 'status' | 'statusVersion' | 'pilotId' | 'finalFare'>,
    extras?: Partial<RideStatusEnvelope>,
  ): RideStatusEnvelope {
    return {
      rideId: ride.id,
      status: ride.status,
      statusVersion: ride.statusVersion,
      at: new Date().toISOString(),
      pilotId: ride.pilotId,
      finalFare: ride.finalFare != null ? Number(ride.finalFare) : undefined,
      ...extras,
    };
  }

  emitLifecycle(
    ride: Ride,
    fromStatus: RideStatus,
    input: Pick<TransitionInput, 'payload' | 'to'> & {
      /** Extra pilots to notify on cancel (e.g. pending-offer recipients). */
      notifyPilotIds?: string[];
    },
  ): void {
    const gateway = getSocketGateway();
    if (!gateway) return;

    const payload = input.payload ?? {};
    const envelope = this.buildEnvelope(ride, {
      message: typeof payload.message === 'string' ? payload.message : undefined,
      startOtp: typeof payload.startOtp === 'string' ? payload.startOtp : undefined,
      finalFare:
        typeof payload.finalFare === 'number'
          ? payload.finalFare
          : ride.finalFare != null
            ? Number(ride.finalFare)
            : undefined,
      cancelledBy: typeof payload.cancelledBy === 'string' ? payload.cancelledBy : undefined,
      reasonCode: typeof payload.reasonCode === 'string' ? payload.reasonCode : undefined,
      reasonText: typeof payload.reasonText === 'string' ? payload.reasonText : undefined,
      cancelledAt:
        ride.status === RideStatus.CANCELLED
          ? (ride.cancelledAt?.toISOString() ?? new Date().toISOString())
          : undefined,
      offerId: typeof payload.offerId === 'string' ? payload.offerId : undefined,
    });

    gateway.emitToCustomer(ride.customerId, 'customer:ride:status', envelope);
    gateway.emitToRide(ride.id, 'ride:status_updated', envelope);
    gateway.emitToAdmin('admin:ride:update', {
      rideId: ride.id,
      status: ride.status,
      statusVersion: ride.statusVersion,
      fromStatus,
      cancelledBy: envelope.cancelledBy,
      cancelledAt: envelope.cancelledAt,
      reasonCode: envelope.reasonCode,
    });

    if (ride.status === RideStatus.CANCELLED) {
      gateway.emitToCustomer(ride.customerId, 'customer:ride:cancelled', envelope);
      gateway.emitToRide(ride.id, 'ride:cancelled', envelope);
      const pilotIds = new Set<string>();
      if (ride.pilotId) pilotIds.add(ride.pilotId);
      for (const id of input.notifyPilotIds ?? []) {
        if (id) pilotIds.add(id);
      }
      for (const pilotId of pilotIds) {
        gateway.emitToPilot(pilotId, 'pilot:ride:cancelled', envelope);
      }
    }

    if (ride.status === RideStatus.ARRIVED) {
      gateway.emitToRide(ride.id, 'ride:pilot_arrived', envelope);
    }

    if (ride.status === RideStatus.IN_PROGRESS) {
      gateway.emitToRide(ride.id, 'ride:started', envelope);
      if (ride.pilotId) {
        gateway.emitToPilot(ride.pilotId, 'pilot:trip:started', { rideId: ride.id });
      }
    }

    if (
      ride.status === RideStatus.COMPLETED ||
      ride.status === RideStatus.PAYMENT_PENDING ||
      ride.status === RideStatus.PAID
    ) {
      if (fromStatus === RideStatus.IN_PROGRESS || fromStatus === RideStatus.COMPLETED) {
        gateway.emitToCustomer(ride.customerId, 'customer:trip:completed', envelope);
        gateway.emitToRide(ride.id, 'ride:completed', envelope);
        if (ride.pilotId) {
          gateway.emitToPilot(ride.pilotId, 'pilot:trip:completed', envelope);
        }
      }
    }

    if (ride.status === RideStatus.ACCEPTED && ride.pilotId) {
      gateway.emitToRide(ride.id, 'ride:assigned', {
        ...envelope,
        pilotId: ride.pilotId,
      });
    }
  }

  emitToParticipants(
    ride: Pick<Ride, 'id' | 'customerId' | 'pilotId'>,
    event: SocketEvents,
    data: unknown,
  ): void {
    const gateway = getSocketGateway();
    if (!gateway) return;
    gateway.emitToCustomer(ride.customerId, event, data);
    gateway.emitToRide(ride.id, event, data);
    if (ride.pilotId) gateway.emitToPilot(ride.pilotId, event, data);
  }

  private timestampFields(to: RideStatus): Prisma.RideUpdateInput {
    const now = new Date();
    switch (to) {
      case RideStatus.ACCEPTED:
        return { acceptedAt: now };
      case RideStatus.ARRIVED:
        return { arrivedAt: now };
      case RideStatus.IN_PROGRESS:
        return { startedAt: now };
      case RideStatus.COMPLETED:
      case RideStatus.PAYMENT_PENDING:
      case RideStatus.PAID:
        return { completedAt: now };
      case RideStatus.CANCELLED:
      case RideStatus.EXPIRED:
        return { cancelledAt: now };
      default:
        return {};
    }
  }
}

export const rideStateService = new RideStateService();
