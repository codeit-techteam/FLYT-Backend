import { prisma } from '../../config/database';
import { env } from '../../config/env';

export interface SosRuntimeConfig {
  searchRadiiMeters: number[];
  offerTimeoutSeconds: number;
  offerBatchSize: number;
  weightEta: number;
  weightDistance: number;
  weightAvailability: number;
  weightQuality: number;
  baseRewardInr: number;
  additionalRewardInr: number;
  maxRewardInr: number;
  cooldownMinutes: number;
  maxEmergencyContacts: number;
  locationShareTtlMinutes: number;
  staleLocationSeconds: number;
  allowUnverifiedLiveLink: boolean;
  publicShareBaseUrl: string;
}

const DEFAULTS: SosRuntimeConfig = {
  searchRadiiMeters: [2000, 5000, 10000],
  offerTimeoutSeconds: 18,
  offerBatchSize: 3,
  weightEta: 0.45,
  weightDistance: 0.25,
  weightAvailability: 0.15,
  weightQuality: 0.15,
  baseRewardInr: 100,
  additionalRewardInr: 50,
  maxRewardInr: 250,
  cooldownMinutes: 60,
  maxEmergencyContacts: 5,
  locationShareTtlMinutes: 120,
  staleLocationSeconds: 90,
  allowUnverifiedLiveLink: false,
  publicShareBaseUrl: '',
};

let cached: { value: SosRuntimeConfig; at: number } | null = null;

export async function getSosConfig(): Promise<SosRuntimeConfig> {
  const now = Date.now();
  if (cached && now - cached.at < 30_000) return cached.value;

  const row = await prisma.sosConfig.findUnique({ where: { key: 'default' } });
  const value: SosRuntimeConfig = {
    searchRadiiMeters: row?.searchRadiiMeters?.length
      ? row.searchRadiiMeters
      : DEFAULTS.searchRadiiMeters,
    offerTimeoutSeconds: row?.offerTimeoutSeconds ?? env().SOS_OFFER_TIMEOUT_SECONDS,
    offerBatchSize: row?.offerBatchSize ?? env().SOS_OFFER_BATCH_SIZE,
    weightEta: Number(row?.weightEta ?? env().SOS_WEIGHT_ETA),
    weightDistance: Number(row?.weightDistance ?? env().SOS_WEIGHT_DISTANCE),
    weightAvailability: Number(row?.weightAvailability ?? env().SOS_WEIGHT_AVAILABILITY),
    weightQuality: Number(row?.weightQuality ?? env().SOS_WEIGHT_QUALITY),
    baseRewardInr: Number(row?.baseRewardInr ?? env().SOS_BASE_REWARD_INR),
    additionalRewardInr: Number(row?.additionalRewardInr ?? env().SOS_ADDITIONAL_REWARD_INR),
    maxRewardInr: Number(row?.maxRewardInr ?? env().SOS_MAX_REWARD_INR),
    cooldownMinutes: row?.cooldownMinutes ?? env().SOS_COOLDOWN_MINUTES,
    maxEmergencyContacts: row?.maxEmergencyContacts ?? env().SOS_MAX_EMERGENCY_CONTACTS,
    locationShareTtlMinutes:
      row?.locationShareTtlMinutes ?? env().SOS_LOCATION_SHARE_TTL_MINUTES,
    staleLocationSeconds: row?.staleLocationSeconds ?? env().SOS_STALE_LOCATION_SECONDS,
    allowUnverifiedLiveLink:
      row?.allowUnverifiedLiveLink ?? env().SOS_ALLOW_UNVERIFIED_LIVE_LINK,
    publicShareBaseUrl: env().SOS_PUBLIC_SHARE_BASE_URL || env().API_BASE_URL,
  };

  cached = { value, at: now };
  return value;
}

export function invalidateSosConfigCache(): void {
  cached = null;
}
