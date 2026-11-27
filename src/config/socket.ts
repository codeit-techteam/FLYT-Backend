import type { Server as HttpServer } from 'http';
import { Server, type Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { UserType } from '@prisma/client';
import { env, corsOrigins } from './env';
import { logger } from './logger';
import { getRedisPubSub } from './redis';
import { verifyAccessToken } from '../modules/auth/token.service';
import { prisma } from './database';
import { AppError } from '../common/errors/AppError';

export type SocketEvents =
  | 'customer:ride:created'
  | 'customer:ride:status'
  | 'customer:pilot:assigned'
  | 'customer:pilot:location'
  | 'customer:ride:cancelled'
  | 'customer:trip:completed'
  | 'customer:payment:updated'
  | 'customer:scheduled:created'
  | 'customer:scheduled:updated'
  | 'customer:scheduled:dispatch_started'
  | 'ride:status_updated'
  | 'ride:assigned'
  | 'ride:cancelled'
  | 'ride:pilot_arrived'
  | 'ride:pilot_location'
  | 'ride:started'
  | 'ride:completed'
  | 'pilot:ride:offer_expired'
  | 'pilot:ride:offer'
  | 'pilot:ride:accepted'
  | 'pilot:ride:rejected'
  | 'pilot:ride:cancelled'
  | 'pilot:trip:started'
  | 'pilot:trip:completed'
  | 'admin:ride:update'
  | 'admin:pilot:location'
  | 'admin:dispatch:update'
  | 'admin:sos:alert'
  | 'admin:sos:update'
  | 'admin:sos:location'
  | 'admin:sos:responder'
  | 'admin:safety-report:created'
  | 'admin:safety-report:updated'
  | 'sos:incident'
  | 'sos:location'
  | 'sos:contact'
  | 'sos:responder'
  | 'sos:responder:offer'
  | 'sos:responder:assigned'
  | 'sos:responder:compensation'
  | 'safety:request'
  | 'safety:operator'
  | 'safety:call'
  | 'safety:session'
  | 'admin:safety:request'
  | 'admin:safety:session'
  | 'admin:safety:call'
  | 'admin:safety:pilot'
  | 'admin:safety:ride'
  | 'admin:safety:operator'
  | 'heatmap:subscribe'
  | 'heatmap:unsubscribe'
  | 'heatmap:initial'
  | 'heatmap:update'
  | 'heatmap:zone:update'
  | 'heatmap:stale'
  | 'admin:heatmap:subscribe'
  | 'admin:heatmap:update'
  | 'admin:heatmap:configuration:update'
  | 'heatmap:config.updated'
  | 'pricing:surge:updated'
  | 'pricing:surge:disabled'
  | 'pricing:quote:expired'
  | 'pricing:quote:updated'
  | 'admin:pricing:surge:updated'
  | 'admin:pricing:surge:configuration:changed'
  | 'admin:pricing:surge:subscribe';

interface AuthedSocket extends Socket {
  data: {
    userId: string;
    userType: UserType;
    customerId?: string;
    pilotId?: string;
    adminId?: string;
    safetyOperatorId?: string;
  };
}

export class SocketGateway {
  private io: Server;

  constructor(httpServer: HttpServer) {
    this.io = new Server(httpServer, {
      cors: {
        origin: corsOrigins(),
        credentials: true,
      },
      pingInterval: env().SOCKET_PING_INTERVAL,
      pingTimeout: env().SOCKET_PING_TIMEOUT,
    });

    const { pub, sub } = getRedisPubSub();
    this.io.adapter(createAdapter(pub, sub));

    this.io.use(async (socket, next) => {
      try {
        const token =
          (socket.handshake.auth?.token as string | undefined) ??
          (socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '') as
            | string
            | undefined);

        if (!token) {
          next(new Error('Unauthorized'));
          return;
        }

        const payload = verifyAccessToken(token);
        const user = await prisma.user.findUnique({
          where: { id: payload.sub },
          include: { customer: true, pilot: true, admin: true, safetyOperator: true },
        });

        if (!user || user.status !== 'ACTIVE') {
          next(new Error('Unauthorized'));
          return;
        }

        (socket as AuthedSocket).data = {
          userId: user.id,
          userType: user.userType,
          customerId: user.customer?.id,
          pilotId: user.pilot?.id,
          adminId: user.admin?.id,
          safetyOperatorId: user.safetyOperator?.id,
        };

        next();
      } catch {
        next(new Error('Unauthorized'));
      }
    });

    this.io.on('connection', (socket) => this.onConnection(socket as AuthedSocket));
    logger.info('Socket.IO server initialized with Redis adapter');
  }

  private onConnection(socket: AuthedSocket): void {
    const { userId, userType, customerId, pilotId, adminId, safetyOperatorId } = socket.data;
    logger.info({ userId, userType, socketId: socket.id }, 'Socket connected');

    socket.join(`user:${userId}`);
    if (customerId) socket.join(`customer:${customerId}`);
    if (pilotId) socket.join(`pilot:${pilotId}`);
    if (adminId || userType === UserType.ADMIN) {
      socket.join('admin');
      socket.join('admin:safety-operations');
      socket.join('sos:admin');
    }
    if (safetyOperatorId) socket.join(`safety-operator:${safetyOperatorId}`);
    if (customerId) socket.join(`sos:customer:${userId}`);
    if (pilotId) {
      socket.join(`sos:pilot:${pilotId}`);
      socket.join(`sos:responder:${pilotId}`);
    }

    socket.on('customer:connect', () => {
      if (customerId) socket.join(`customer:${customerId}`);
      socket.emit('customer:connected', { customerId });
    });

    socket.on('pilot:online', async (ack?: (res: unknown) => void) => {
      if (!pilotId) {
        ack?.({ ok: false, error: 'Not a pilot' });
        return;
      }
      socket.join(`pilot:${pilotId}`);
      socket.join(`sos:pilot:${pilotId}`);
      socket.join(`sos:responder:${pilotId}`);
      ack?.({ ok: true });
    });

    socket.on('pilot:offline', (ack?: (res: unknown) => void) => {
      if (pilotId) socket.leave(`pilot:${pilotId}`);
      ack?.({ ok: true });
    });

    socket.on(
      'join:ride',
      async (payload: { rideId: string }, ack?: (res: unknown) => void) => {
        try {
          await this.authorizeRideRoom(socket, payload.rideId);
          socket.join(`ride:${payload.rideId}`);
          ack?.({ ok: true, rideId: payload.rideId });
        } catch (error) {
          ack?.({
            ok: false,
            error: error instanceof AppError ? error.message : 'Forbidden',
          });
        }
      },
    );

    socket.on(
      'leave:ride',
      (payload: { rideId: string }, ack?: (res: unknown) => void) => {
        if (payload?.rideId) socket.leave(`ride:${payload.rideId}`);
        ack?.({ ok: true });
      },
    );

    socket.on(
      'join:safety-session',
      async (payload: { sessionId: string }, ack?: (res: unknown) => void) => {
        try {
          await this.authorizeSafetySessionRoom(socket, payload.sessionId);
          socket.join(`safety-session:${payload.sessionId}`);
          ack?.({ ok: true });
        } catch (error) {
          ack?.({
            ok: false,
            error: error instanceof AppError ? error.message : 'Forbidden',
          });
        }
      },
    );

    socket.on(
      'join:sos-incident',
      async (payload: { incidentId: string }, ack?: (res: unknown) => void) => {
        try {
          await this.authorizeSosIncidentRoom(socket, payload.incidentId);
          socket.join(`sos:incident:${payload.incidentId}`);
          ack?.({ ok: true });
        } catch (error) {
          ack?.({
            ok: false,
            error: error instanceof AppError ? error.message : 'Forbidden',
          });
        }
      },
    );

    socket.on(
      'heatmap:subscribe',
      async (
        payload: { cityId?: string; categoryId?: string; zoneId?: string },
        ack?: (res: unknown) => void,
      ) => {
        try {
          if (userType !== UserType.PILOT && userType !== UserType.ADMIN) {
            ack?.({ ok: false, error: 'Forbidden' });
            return;
          }
          if (userType === UserType.PILOT && !pilotId) {
            ack?.({ ok: false, error: 'Not a pilot' });
            return;
          }
          const cityId = payload?.cityId ?? env().HEATMAP_DEFAULT_CITY_ID;
          if (payload?.categoryId) {
            socket.join(`heatmap:city:${cityId}:category:${payload.categoryId}`);
          } else {
            socket.join(`heatmap:city:${cityId}`);
          }
          if (payload?.zoneId) socket.join(`heatmap:zone:${payload.zoneId}`);
          ack?.({ ok: true, cityId, categoryId: payload?.categoryId ?? null });
        } catch (error) {
          ack?.({
            ok: false,
            error: error instanceof AppError ? error.message : 'Subscribe failed',
          });
        }
      },
    );

    socket.on(
      'heatmap:unsubscribe',
      (
        payload: { cityId?: string; categoryId?: string; zoneId?: string },
        ack?: (res: unknown) => void,
      ) => {
        const cityId = payload?.cityId ?? env().HEATMAP_DEFAULT_CITY_ID;
        if (payload?.categoryId) {
          socket.leave(`heatmap:city:${cityId}:category:${payload.categoryId}`);
        } else {
          socket.leave(`heatmap:city:${cityId}`);
        }
        if (payload?.zoneId) socket.leave(`heatmap:zone:${payload.zoneId}`);
        ack?.({ ok: true });
      },
    );

    socket.on(
      'admin:heatmap:subscribe',
      (payload: { cityId?: string; categoryId?: string }, ack?: (res: unknown) => void) => {
        if (userType !== UserType.ADMIN && !adminId) {
          ack?.({ ok: false, error: 'Forbidden' });
          return;
        }
        const cityId = payload?.cityId ?? env().HEATMAP_DEFAULT_CITY_ID;
        socket.join('admin:heatmap');
        socket.join(`heatmap:city:${cityId}`);
        if (payload?.categoryId) {
          socket.join(`heatmap:city:${cityId}:category:${payload.categoryId}`);
        }
        ack?.({ ok: true, cityId, categoryId: payload?.categoryId ?? null });
      },
    );

    socket.on(
      'admin:pricing:surge:subscribe',
      (payload: { cityId?: string; categoryId?: string }, ack?: (res: unknown) => void) => {
        if (userType !== UserType.ADMIN && !adminId) {
          ack?.({ ok: false, error: 'Forbidden' });
          return;
        }
        const cityId = payload?.cityId ?? 'hyderabad';
        socket.join('admin:pricing:surge');
        socket.join(`pricing:surge:city:${cityId}`);
        if (payload?.categoryId) {
          socket.join(`pricing:surge:city:${cityId}:category:${payload.categoryId}`);
        }
        ack?.({ ok: true });
      },
    );

    socket.on('disconnect', (reason) => {
      logger.info({ userId, reason }, 'Socket disconnected');

      // Presence: after a grace window, clear ONLINE if this pilot has no remaining sockets.
      // Avoids Admin ghost-online when the Pilot app is killed without goOffline.
      if (userType === UserType.PILOT && pilotId) {
        const graceMs = Math.max(env().LOCATION_STALE_SECONDS, 45) * 1000;
        setTimeout(() => {
          void (async () => {
            try {
              const remaining = await this.io.in(`pilot:${pilotId}`).fetchSockets();
              if (remaining.length > 0) return;
              const { pilotsService } = await import('../modules/pilots/pilots.service');
              await pilotsService.markOfflineAfterDisconnect(pilotId);
            } catch (error) {
              logger.warn(
                { pilotId, err: error instanceof Error ? error.message : error },
                'Failed to clear pilot presence after disconnect',
              );
            }
          })();
        }, graceMs);
      }
    });
  }

  private async authorizeRideRoom(socket: AuthedSocket, rideId: string): Promise<void> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw AppError.notFound('Ride not found');

    const { userType, customerId, pilotId } = socket.data;
    if (userType === UserType.ADMIN) return;
    if (userType === UserType.CUSTOMER && ride.customerId === customerId) return;
    if (userType === UserType.PILOT && ride.pilotId === pilotId) return;
    throw AppError.forbidden('Cannot subscribe to this ride');
  }

  private async authorizeSafetySessionRoom(
    socket: AuthedSocket,
    sessionId: string,
  ): Promise<void> {
    const session = await prisma.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
    if (!session) throw AppError.notFound('Assistance session not found');

    const { userType, customerId, safetyOperatorId } = socket.data;
    if (userType === UserType.ADMIN) return;
    if (userType === UserType.CUSTOMER && session.customerId === customerId) return;
    if (safetyOperatorId && session.assignedOperatorId === safetyOperatorId) return;
    throw AppError.forbidden('Cannot subscribe to this safety session');
  }

  private async authorizeSosIncidentRoom(
    socket: AuthedSocket,
    incidentId: string,
  ): Promise<void> {
    const incident = await prisma.sOSIncident.findUnique({
      where: { id: incidentId },
      include: { responderAssignment: true },
    });
    if (!incident) throw AppError.notFound('SOS incident not found');

    const { userId, userType, customerId, pilotId } = socket.data;
    if (userType === UserType.ADMIN) return;
    if (incident.triggeredByUserId === userId) return;
    if (userType === UserType.CUSTOMER && incident.customerId === customerId) return;
    if (
      userType === UserType.PILOT &&
      (incident.pilotId === pilotId ||
        incident.responderAssignment?.pilotId === pilotId)
    ) {
      return;
    }
    throw AppError.forbidden('Cannot subscribe to this SOS incident');
  }

  emitToCustomer(customerId: string, event: SocketEvents, data: unknown): void {
    this.io.to(`customer:${customerId}`).emit(event, data);
  }

  emitToPilot(pilotId: string, event: SocketEvents, data: unknown): void {
    this.io.to(`pilot:${pilotId}`).emit(event, data);
  }

  emitToAdmin(event: SocketEvents, data: unknown): void {
    this.io.to('admin').emit(event, data);
    this.io.to('admin:safety-operations').emit(event, data);
  }

  emitToRide(rideId: string, event: SocketEvents, data: unknown): void {
    this.io.to(`ride:${rideId}`).emit(event, data);
  }

  emitToRoom(room: string, event: SocketEvents, data: unknown): void {
    this.io.to(room).emit(event, data);
  }

  async close(): Promise<void> {
    await this.io.close();
  }
}

let gateway: SocketGateway | null = null;

export function initSocketGateway(httpServer: HttpServer): SocketGateway {
  gateway = new SocketGateway(httpServer);
  return gateway;
}

export function getSocketGateway(): SocketGateway | null {
  return gateway;
}
