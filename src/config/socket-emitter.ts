import { Emitter } from '@socket.io/redis-emitter';
import { getRedis } from './redis';
import type { SocketEvents } from './socket';

/**
 * Cross-process Socket.IO emitter for BullMQ workers.
 * The API process uses SocketGateway; workers use this Redis emitter so
 * offer expiry / dispatch retries still reach connected clients.
 */
let emitter: Emitter | null = null;

export function getSocketEmitter(): Emitter {
  if (!emitter) {
    emitter = new Emitter(getRedis());
  }
  return emitter;
}

export function emitViaRedis(room: string, event: SocketEvents | string, data: unknown): void {
  try {
    getSocketEmitter().to(room).emit(event, data);
  } catch {
    // Workers should not crash if Redis emitter fails momentarily.
  }
}

export function emitToPilotRoom(pilotId: string, event: SocketEvents | string, data: unknown): void {
  emitViaRedis(`pilot:${pilotId}`, event, data);
}

export function emitToCustomerRoom(
  customerId: string,
  event: SocketEvents | string,
  data: unknown,
): void {
  emitViaRedis(`customer:${customerId}`, event, data);
}

export function emitToRideRoom(rideId: string, event: SocketEvents | string, data: unknown): void {
  emitViaRedis(`ride:${rideId}`, event, data);
}
