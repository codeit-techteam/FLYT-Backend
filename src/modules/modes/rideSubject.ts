import { Gender } from '@prisma/client';

/**
 * Who a fare is priced for. The mode flag from the app is never enough —
 * Silver and SHE are computed here from the passenger's date of birth and gender.
 *
 * Self rides use the customer row (a client-supplied date of birth is ignored).
 * Guest rides use the details submitted with the quote; that snapshot is what
 * booking re-checks, so the fare cannot be swapped onto a different passenger.
 */
export interface StoredRidePassenger {
  bookingFor: 'self' | 'someone_else';
  name?: string;
  phone?: string;
  gender?: Gender;
  /** Calendar date YYYY-MM-DD. */
  dateOfBirth?: string;
}

export interface RideSubject {
  bookingFor: 'self' | 'someone_else';
  gender: Gender | null;
  dateOfBirth: Date | null;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

export function ageInYearsUtc(dob: Date, now = new Date()): number {
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - dob.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < dob.getUTCDate())) {
    age -= 1;
  }
  return age;
}

export function toIsoDate(value: Date | null | undefined): string | undefined {
  if (!value || Number.isNaN(value.getTime())) return undefined;
  return value.toISOString().slice(0, 10);
}

/** Strict calendar date at UTC midnight. Rejects 2001-02-30 and timezone-shifted strings. */
export function parseIsoDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    return null;
  }
  return utc;
}

export function normalizeIndianMobile(value: string | undefined): string | null {
  if (!value) return null;
  let digits = value.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return INDIAN_MOBILE.test(digits) ? digits : null;
}

function isGender(value: unknown): value is Gender {
  return value === Gender.MALE || value === Gender.FEMALE || value === Gender.OTHER || value === Gender.UNSPECIFIED;
}

export function asStoredPassenger(value: unknown): StoredRidePassenger | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (row.bookingFor !== 'self' && row.bookingFor !== 'someone_else') return null;
  return {
    bookingFor: row.bookingFor,
    ...(typeof row.name === 'string' ? { name: row.name } : {}),
    ...(typeof row.phone === 'string' ? { phone: row.phone } : {}),
    ...(isGender(row.gender) ? { gender: row.gender } : {}),
    ...(typeof row.dateOfBirth === 'string' ? { dateOfBirth: row.dateOfBirth } : {}),
  };
}

export interface BuiltRideSubject {
  subject: RideSubject;
  /** Persisted on the fare quote. Null when a guest claim is not usable. */
  snapshot: StoredRidePassenger | null;
  /** Set when a guest claim is present but name, phone, or date of birth cannot be used. */
  guestError?: string;
}

export function buildRideSubject(input: {
  customer: { gender: Gender; dateOfBirth: Date | null };
  claim?: StoredRidePassenger | null;
}): BuiltRideSubject {
  const claim = input.claim;
  if (!claim || claim.bookingFor === 'self') {
    const iso = toIsoDate(input.customer.dateOfBirth);
    return {
      subject: {
        bookingFor: 'self',
        gender: input.customer.gender,
        dateOfBirth: input.customer.dateOfBirth,
      },
      snapshot: {
        bookingFor: 'self',
        gender: input.customer.gender,
        ...(iso ? { dateOfBirth: iso } : {}),
      },
    };
  }

  const name = claim.name?.trim() ?? '';
  const phone = normalizeIndianMobile(claim.phone);
  const dateOfBirth = parseIsoDate(claim.dateOfBirth);
  const gender = claim.gender && claim.gender !== Gender.UNSPECIFIED ? claim.gender : undefined;

  if (name.length < 2) {
    return {
      subject: { bookingFor: 'someone_else', gender: null, dateOfBirth: null },
      snapshot: null,
      guestError: 'Enter the passenger’s name.',
    };
  }
  if (!phone) {
    return {
      subject: { bookingFor: 'someone_else', gender: null, dateOfBirth: null },
      snapshot: null,
      guestError: 'Enter a valid 10-digit Indian mobile number.',
    };
  }

  return {
    subject: {
      bookingFor: 'someone_else',
      gender: gender ?? null,
      dateOfBirth,
    },
    snapshot: {
      bookingFor: 'someone_else',
      name,
      phone,
      ...(gender ? { gender } : {}),
      ...(dateOfBirth ? { dateOfBirth: toIsoDate(dateOfBirth) } : {}),
    },
  };
}

export function subjectCapabilities(
  subject: RideSubject,
  silverMinAge: number,
  now = new Date(),
): { sheEligible: boolean; silverEligible: boolean } {
  const sheEligible = subject.gender === Gender.FEMALE;
  if (!subject.dateOfBirth) return { sheEligible, silverEligible: false };
  const age = ageInYearsUtc(subject.dateOfBirth, now);
  const silverEligible = age >= silverMinAge && age <= 120;
  return { sheEligible, silverEligible };
}
