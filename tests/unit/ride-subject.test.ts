import { describe, expect, it } from 'vitest';
import { Gender } from '@prisma/client';
import {
  ageInYearsUtc,
  buildRideSubject,
  subjectCapabilities,
} from '../../src/modules/modes/rideSubject';

const customer = {
  gender: Gender.MALE,
  dateOfBirth: new Date(Date.UTC(1990, 0, 1)),
};

describe('buildRideSubject', () => {
  it('prices a self ride from the customer profile and ignores a client date of birth', () => {
    const built = buildRideSubject({
      customer,
      claim: {
        bookingFor: 'self',
        dateOfBirth: '1940-01-01',
        gender: Gender.FEMALE,
      },
    });
    expect(built.subject.gender).toBe(Gender.MALE);
    expect(built.subject.dateOfBirth?.toISOString().slice(0, 10)).toBe('1990-01-01');
    expect(built.guestError).toBeUndefined();
    expect(subjectCapabilities(built.subject, 60).silverEligible).toBe(false);
  });

  it('treats a guest aged 60 or over as Silver-eligible', () => {
    const built = buildRideSubject({
      customer,
      claim: {
        bookingFor: 'someone_else',
        name: 'Ramesh Rao',
        phone: '9123456781',
        gender: Gender.MALE,
        dateOfBirth: '1955-06-07',
      },
    });
    expect(built.guestError).toBeUndefined();
    expect(built.snapshot?.phone).toBe('9123456781');
    expect(subjectCapabilities(built.subject, 60, new Date('2026-11-21T00:00:00Z')).silverEligible).toBe(true);
  });

  it('rejects a guest Silver claim when the phone is not a real Indian mobile', () => {
    const built = buildRideSubject({
      customer,
      claim: {
        bookingFor: 'someone_else',
        name: 'Ramesh Rao',
        phone: '12345',
        dateOfBirth: '1955-06-07',
      },
    });
    expect(built.snapshot).toBeNull();
    expect(built.guestError).toMatch(/mobile/i);
    expect(subjectCapabilities(built.subject, 60).silverEligible).toBe(false);
  });

  it('keeps SHE eligibility for a woman guest under 60', () => {
    const built = buildRideSubject({
      customer,
      claim: {
        bookingFor: 'someone_else',
        name: 'Priya Rao',
        phone: '+91 91234 56780',
        gender: Gender.FEMALE,
        dateOfBirth: '1995-06-01',
      },
    });
    const caps = subjectCapabilities(built.subject, 60, new Date('2026-11-21T00:00:00Z'));
    expect(built.snapshot?.phone).toBe('9123456780');
    expect(caps.sheEligible).toBe(true);
    expect(caps.silverEligible).toBe(false);
  });
});

describe('ageInYearsUtc', () => {
  it('counts a birthday on the UTC calendar', () => {
    const dob = new Date(Date.UTC(1960, 5, 15));
    expect(ageInYearsUtc(dob, new Date(Date.UTC(2020, 5, 14)))).toBe(59);
    expect(ageInYearsUtc(dob, new Date(Date.UTC(2020, 5, 15)))).toBe(60);
  });
});
