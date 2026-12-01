import { getSocketGateway, type SocketEvents } from './socket';
import {
  emitToCustomerRoom,
  emitToPilotRoom,
  emitToRideRoom,
  emitViaRedis,
} from './socket-emitter';

/**
 * Emit to Socket.IO rooms from either the API process (in-memory gateway)
 * or a BullMQ worker (Redis emitter). Prefer gateway when present.
 */
export function emitRealtime(
  target: { customerId?: string; pilotId?: string; rideId?: string; admin?: boolean },
  event: SocketEvents | string,
  data: unknown,
): void {
  const gateway = getSocketGateway();
  if (gateway) {
    if (target.customerId) gateway.emitToCustomer(target.customerId, event as SocketEvents, data);
    if (target.pilotId) gateway.emitToPilot(target.pilotId, event as SocketEvents, data);
    if (target.rideId) gateway.emitToRide(target.rideId, event as SocketEvents, data);
    if (target.admin) gateway.emitToAdmin(event as SocketEvents, data);
    return;
  }

  if (target.customerId) emitToCustomerRoom(target.customerId, event, data);
  if (target.pilotId) emitToPilotRoom(target.pilotId, event, data);
  if (target.rideId) emitToRideRoom(target.rideId, event, data);
  if (target.admin) {
    emitViaRedis('admin', event, data);
    emitViaRedis('admin:safety-operations', event, data);
  }
}

/** Room emit that works from API (gateway) or worker (Redis emitter). */
export function emitRoomRealtime(
  room: string,
  event: SocketEvents | string,
  data: unknown,
): void {
  const gateway = getSocketGateway();
  if (gateway) {
    gateway.emitToRoom(room, event as SocketEvents, data);
    return;
  }
  emitViaRedis(room, event, data);
}

/** Admin emit that works from API or worker. */
export function emitAdminRealtime(event: SocketEvents | string, data: unknown): void {
  emitRealtime({ admin: true }, event, data);
}
