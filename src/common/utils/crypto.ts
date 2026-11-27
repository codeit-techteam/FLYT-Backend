import { createHash, randomInt, randomBytes, timingSafeEqual } from 'crypto';
import * as argon2 from 'argon2';

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateOtp(length = 6): string {
  const max = 10 ** length;
  const min = 10 ** (length - 1);
  return String(randomInt(min, max));
}

export function hashOtp(otp: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${otp}`).digest('hex');
}

/** Constant-time hex hash comparison to prevent timing attacks. */
export function safeEqualHex(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function generateSecureToken(bytes = 48): string {
  return randomBytes(bytes).toString('base64url');
}

export function generateRideNumber(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = randomBytes(3).toString('hex').toUpperCase();
  return `FLT${ts}${rand}`;
}

/**
 * Production display IDs for ops (Customer / Pilot / Vehicle).
 * UUID remains the database primary key and foreign-key target.
 * Format mirrors rideNumber: PREFIX + base36 timestamp + random hex.
 */
export function generateEntityNumber(prefix: 'CUS' | 'PLT' | 'VEH'): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}${ts}${rand}`;
}

export function generateCustomerNumber(): string {
  return generateEntityNumber('CUS');
}

export function generatePilotNumber(): string {
  return generateEntityNumber('PLT');
}

export function generateVehicleNumber(): string {
  return generateEntityNumber('VEH');
}
