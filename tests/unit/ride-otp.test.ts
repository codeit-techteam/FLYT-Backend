import { describe, expect, it } from 'vitest';
import { generateOtp, hashOtp, safeEqualHex } from '../../src/common/utils/crypto';
import { rideStateService } from '../../src/modules/rides/ride-state.service';

describe('Pickup OTP crypto', () => {
  it('hashes OTP with ride salt', () => {
    const rideId = '11111111-1111-1111-1111-111111111111';
    const otp = '123456';
    const a = hashOtp(otp, rideId);
    const b = hashOtp(otp, rideId);
    expect(a).toBe(b);
    expect(a).not.toBe(hashOtp(otp, 'other-ride'));
    expect(a).not.toBe(hashOtp('654321', rideId));
  });

  it('compares hashes in constant time', () => {
    const rideId = '22222222-2222-2222-2222-222222222222';
    const hash = hashOtp('987654', rideId);
    expect(safeEqualHex(hash, hash)).toBe(true);
    expect(safeEqualHex(hash, hashOtp('000000', rideId))).toBe(false);
    expect(safeEqualHex(hash, 'not-hex')).toBe(false);
    expect(safeEqualHex('', hash)).toBe(false);
  });

  it('generates numeric OTPs of configured length', () => {
    const otp = generateOtp(6);
    expect(otp).toMatch(/^\d{6}$/);
  });
});

describe('Ride DTO sanitization', () => {
  it('strips startOtpHash from API payloads', () => {
    const sanitized = rideStateService.sanitizeRide({
      id: 'r1',
      status: 'ARRIVED',
      startOtpHash: 'abc123',
      estimatedFare: 100,
    });
    expect(sanitized).toEqual({
      id: 'r1',
      status: 'ARRIVED',
      estimatedFare: 100,
    });
    expect('startOtpHash' in sanitized).toBe(false);
  });
});
