import { ExperienceMode, Gender, SheFallbackPolicy } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { env } from '../../config/env';
import {
  ageInYearsUtc,
  buildRideSubject,
  subjectCapabilities,
  type StoredRidePassenger,
} from './rideSubject';

export interface ModeResolution {
  effectiveMode: ExperienceMode;
  sheRulesApply: boolean;
  silverDiscountEligible: boolean;
  sheFallbackPolicy: SheFallbackPolicy;
  reasons: string[];
  /** Passenger the fare was priced for. Null when a guest claim could not be used. */
  passenger: StoredRidePassenger | null;
}

export class ModesService {
  async resolveRideMode(
    customerId: string,
    requestedMode?: ExperienceMode,
    passenger?: StoredRidePassenger | null,
  ): Promise<ModeResolution> {
    return this.resolveMode(customerId, requestedMode, { softFallback: false, passenger });
  }

  /**
   * Browse/rate-card path: never blank the Choose a ride sheet when the client
   * requests SHE/SILVER without eligibility — fall back to STANDARD fares.
   */
  async resolveRideModeForBrowse(
    customerId: string,
    requestedMode?: ExperienceMode,
    passenger?: StoredRidePassenger | null,
  ): Promise<ModeResolution> {
    return this.resolveMode(customerId, requestedMode, { softFallback: true, passenger });
  }

  private async resolveMode(
    customerId: string,
    requestedMode: ExperienceMode | undefined,
    opts: { softFallback: boolean; passenger?: StoredRidePassenger | null },
  ): Promise<ModeResolution> {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        modeSetting: true,
        modeEligibilities: true,
      },
    });

    if (!customer) {
      throw AppError.notFound('Customer not found');
    }

    const reasons: string[] = [];
    const built = buildRideSubject({
      customer: { gender: customer.gender, dateOfBirth: customer.dateOfBirth },
      claim: opts.passenger ?? null,
    });
    if (built.guestError) reasons.push('GUEST_PASSENGER_INCOMPLETE');
    const rideCaps = subjectCapabilities(built.subject, this.silverMinAgeYears());
    // Ride capabilities follow the passenger. Account eligibility (below) still
    // requires an admin-verified date of birth before Silver can be the saved default.
    const sheEligible = rideCaps.sheEligible;
    const silverEligible = rideCaps.silverEligible;
    const accountShe = this.isSheEligible(customer);
    const accountSilver = this.isSilverEligible(customer);

    // Never trust client mode claims — verify eligibility server-side
    let effectiveMode: ExperienceMode = ExperienceMode.STANDARD;
    const preferred: ExperienceMode =
      requestedMode ?? customer.modeSetting?.preferredMode ?? customer.experience;

    if (preferred === ExperienceMode.SHE) {
      if (!sheEligible) {
        if (!opts.softFallback) {
          throw new AppError(
            'SHE preferences apply when the passenger is a woman.',
            403,
            'ELIGIBILITY_DENIED',
          );
        }
        effectiveMode = ExperienceMode.STANDARD;
        reasons.push('SHE_DENIED_FALLBACK_STANDARD');
      } else {
        effectiveMode = ExperienceMode.SHE;
        reasons.push('SHE_ELIGIBLE');
      }
    } else if (preferred === ExperienceMode.SILVER) {
      if (!silverEligible) {
        if (!opts.softFallback) {
          throw new AppError(
            'Silver Mode requires a passenger aged 60 or over.',
            403,
            'ELIGIBILITY_DENIED',
          );
        }
        effectiveMode = ExperienceMode.STANDARD;
        reasons.push('SILVER_DENIED_FALLBACK_STANDARD');
      } else {
        effectiveMode = ExperienceMode.SILVER;
        reasons.push('SILVER_ELIGIBLE');
      }
    } else {
      effectiveMode = ExperienceMode.STANDARD;
      reasons.push('STANDARD_DEFAULT');
    }

    // Combined: female 60+ can have She safety rules + Silver discount together
    const sheRulesApply =
      sheEligible && (effectiveMode === ExperienceMode.SHE || preferred === ExperienceMode.SHE);
    // If they requested She but are also silver-eligible, keep She as primary experience
    // while still applying silver discount
    if (effectiveMode === ExperienceMode.SHE && silverEligible) {
      reasons.push('COMBINED_SHE_SILVER');
    }
    if (effectiveMode === ExperienceMode.SILVER && sheEligible) {
      reasons.push('COMBINED_SILVER_SHE_SAFETY_AVAILABLE');
    }

    // Persist eligibility snapshots
    await this.upsertEligibility(
      customerId,
      ExperienceMode.SHE,
      accountShe,
      accountShe ? 'GENDER_FEMALE' : 'NOT_FEMALE',
    );
    await this.upsertEligibility(
      customerId,
      ExperienceMode.SILVER,
      accountSilver,
      accountSilver ? 'AGE_60_PLUS_VERIFIED' : 'AGE_OR_DOB_NOT_VERIFIED',
    );

    return {
      effectiveMode,
      sheRulesApply: sheRulesApply || effectiveMode === ExperienceMode.SHE,
      // Silver discount follows the passenger's age, including a declared guest DOB.
      // Account-default Silver still requires dobVerified via isSilverEligible.
      silverDiscountEligible:
        silverEligible &&
        (effectiveMode === ExperienceMode.SILVER || effectiveMode === ExperienceMode.SHE),
      sheFallbackPolicy:
        customer.modeSetting?.sheFallbackPolicy ?? SheFallbackPolicy.FAIL_WITH_MESSAGE,
      reasons,
      passenger: built.snapshot,
    };
  }

  isSheEligible(customer: { gender: Gender }): boolean {
    return customer.gender === Gender.FEMALE;
  }

  /**
   * Backend-authoritative Silver eligibility.
   * Requires admin-verified DOB and age >= SILVER_MIN_AGE_YEARS (default 60).
   * Never trust a client-selected age or Silver toggle alone.
   */
  isSilverEligible(customer: {
    dateOfBirth: Date | null;
    dobVerified: boolean;
  }): boolean {
    if (!customer.dateOfBirth || !customer.dobVerified) {
      return false;
    }
    return this.ageInYears(customer.dateOfBirth) >= this.silverMinAgeYears();
  }

  silverMinAgeYears(): number {
    return env().SILVER_MIN_AGE_YEARS;
  }

  /** UTC calendar-age calculation that correctly handles birthday boundaries. */
  ageInYears(dob: Date, now = new Date()): number {
    return ageInYearsUtc(dob, now);
  }

  private async upsertEligibility(
    customerId: string,
    mode: ExperienceMode,
    eligible: boolean,
    reason: string,
  ): Promise<void> {
    await prisma.modeEligibility.upsert({
      where: { customerId_mode: { customerId, mode } },
      create: {
        customerId,
        mode,
        eligible,
        reason,
        verifiedAt: eligible ? new Date() : null,
      },
      update: {
        eligible,
        reason,
        verifiedAt: eligible ? new Date() : null,
      },
    });
  }
}

export const modesService = new ModesService();
