import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  API_BASE_URL: z.string().url().default('http://localhost:5000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  /**
   * Process role for Azure App Service separation.
   * - api: Express + Socket.IO (flyt-api)
   * - worker: BullMQ processors + minimal health HTTP (flyt-worker)
   * Empty/unset is allowed for local single-process usage of the matching entrypoint.
   */
  APP_ROLE: z.enum(['api', 'worker']).optional(),
  /** Optional deploy identifier (Git SHA / build id) for logs and health. */
  DEPLOYMENT_VERSION: z.string().optional().default(''),

  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().min(1).optional(),

  REDIS_URL: z.string().min(1),
  REDIS_PASSWORD: z.string().optional(),
  /**
   * Force TLS for Redis even when URL uses redis:// (some Azure portals emit non-rediss URLs).
   * Automatically true when REDIS_URL protocol is rediss:.
   */
  REDIS_TLS: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),

  /** BullMQ worker concurrency per queue processor (flyt-worker). */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),
  /** Optional BullMQ key prefix — leave empty for backward-compatible queue names. */
  BULLMQ_PREFIX: z.string().optional().default(''),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('30d'),

  CORS_ORIGINS: z.string().default('http://localhost:3000'),

  OTP_EXPIRY_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().positive().default(60),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  OTP_LENGTH: z.coerce.number().int().min(4).max(8).default(6),
  OTP_PROVIDER: z.enum(['development', 'msg91']).default('development'),
  /**
   * Fixed OTP used only when the development provider is active
   * (see `isDevFixedOtpEnabled`). Empty string = generate a random OTP
   * (still returned as `devOtp` in the API response in that mode).
   */
  DEV_FIXED_OTP: z.string().regex(/^\d{4,8}$/).optional().default('123456'),
  /**
   * Explicit, temporary opt-in to the fixed development OTP on a deployed
   * (NODE_ENV=production) environment — e.g. pre-launch Azure testing while
   * MSG91 is not yet onboarded. Default false: production rejects
   * OTP_PROVIDER=development unless this is exactly 'true'. Anyone who can
   * request an OTP can sign in with DEV_FIXED_OTP while this is on, so it
   * must be switched off (and OTP_PROVIDER=msg91) before public launch.
   */
  ALLOW_DEV_FIXED_OTP_IN_PRODUCTION: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  MSG91_AUTH_KEY: z.string().optional().default(''),
  MSG91_SENDER_ID: z.string().optional().default(''),
  MSG91_TEMPLATE_ID: z.string().optional().default(''),

  /** Preferred server-side Maps key name. */
  GOOGLE_MAPS_SERVER_API_KEY: z.string().optional().default(''),
  /** Legacy alias — still supported. */
  GOOGLE_MAPS_API_KEY: z.string().optional().default(''),
  MAPS_PROVIDER: z.enum(['development', 'google']).default('development'),
  /**
   * When false, pickups anywhere in SERVICE_AREA_COUNTRY are allowed.
   * Ignored when NODE_ENV=production — production always enforces zones.
   */
  SERVICE_AREA_ENFORCEMENT: z.enum(['true', 'false']).optional(),
  SERVICE_AREA_COUNTRY: z.string().min(2).max(2).default('IN'),

  RAZORPAY_KEY_ID: z.string().optional().default(''),
  RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),
  PAYMENT_PROVIDER: z.enum(['development', 'razorpay']).default('development'),

  FIREBASE_PROJECT_ID: z.string().optional().default(''),
  FIREBASE_CLIENT_EMAIL: z.string().optional().default(''),
  FIREBASE_PRIVATE_KEY: z.string().optional().default(''),
  /** development = log only; firebase = FCM + Expo composite; expo = Expo Push (+ log for native). */
  PUSH_PROVIDER: z.enum(['development', 'firebase', 'expo']).default('development'),

  // Legacy Cloudflare R2 vars — retained only so old deployments fail loudly.
  // FLYT production storage is Azure Blob (below); do not configure R2 for new deploys.
  R2_ACCOUNT_ID: z.string().optional().default(''),
  R2_ACCESS_KEY_ID: z.string().optional().default(''),
  R2_SECRET_ACCESS_KEY: z.string().optional().default(''),
  R2_BUCKET_NAME: z.string().optional().default('flyt-private'),
  R2_ENDPOINT: z.string().optional().default(''),
  R2_PUBLIC_BASE_URL: z.string().optional().default(''),
  /** development = local disk (dev only) | azure = Azure Blob (production) | r2 = legacy/deprecated */
  STORAGE_PROVIDER: z.enum(['development', 'r2', 'azure']).default('development'),
  /** Azure Blob — account `flytproductionstorage` (Central India, StorageV2, LRS). */
  AZURE_STORAGE_ACCOUNT_NAME: z.string().optional().default(''),
  /** Optional override; defaults to https://{account}.blob.core.windows.net */
  AZURE_STORAGE_ENDPOINT: z.string().optional().default(''),
  /** LOCAL DEVELOPMENT ONLY — never set on Azure App Service; use Managed Identity there. */
  AZURE_STORAGE_CONNECTION_STRING: z.string().optional().default(''),
  AZURE_STORAGE_UPLOAD_SAS_EXPIRY_SECONDS: z.coerce.number().int().min(60).max(900).default(600),
  AZURE_STORAGE_READ_SAS_EXPIRY_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  /** Hard cap for KYC/document uploads (profile/vehicle images are capped lower in code). */
  STORAGE_MAX_FILE_BYTES: z.coerce.number().int().positive().max(25 * 1024 * 1024).default(10 * 1024 * 1024),
  /** Pending upload authorisations older than this are abandoned and cleaned up. */
  STORAGE_ABANDONED_UPLOAD_TTL_HOURS: z.coerce.number().int().positive().max(720).default(24),
  /**
   * Business-approved KYC retention in days. Empty/unset = retain (no automatic
   * permanent deletion). Must be approved by the business/legal team before setting.
   */
  STORAGE_KYC_RETENTION_DAYS: z.coerce.number().int().positive().optional(),

  /** development = log only (cannot deliver in production); smtp = nodemailer via SMTP_URL. */
  EMAIL_PROVIDER: z.enum(['development', 'smtp']).default('development'),
  SMTP_URL: z.string().optional().default(''),
  EMAIL_FROM: z.string().default('FLYT Admin <no-reply@flyt.local>'),
  /** Base URL of the Admin web app; invite links are `${ADMIN_APP_URL}/accept-invite?token=...`. */
  ADMIN_APP_URL: z.string().url().default('http://localhost:3000'),

  MATCHING_RADIUS_METERS: z.coerce.number().positive().default(5000),
  /** Optional stepwise expansion when no candidates (capped by MATCH_MAX_RADIUS_METERS). */
  MATCH_RADIUS_EXPANSION_STEP_METERS: z.coerce.number().positive().default(1000),
  MATCH_MAX_RADIUS_METERS: z.coerce.number().positive().default(10000),
  MATCHING_WEIGHT_ETA: z.coerce.number().default(0.4),
  MATCHING_WEIGHT_DISTANCE: z.coerce.number().default(0.2),
  MATCHING_WEIGHT_ELIGIBILITY: z.coerce.number().default(0.15),
  MATCHING_WEIGHT_AVAILABILITY: z.coerce.number().default(0.15),
  MATCHING_WEIGHT_QUALITY: z.coerce.number().default(0.1),
  /** Soft ranking only; hard eligibility is SQL. Default 0 preserves ETA-first Standard behavior. */
  MATCHING_WEIGHT_FRESHNESS: z.coerce.number().default(0),
  /**
   * When false, matching fails the candidate ETA if Routes API is down (no haversine).
   * Default true so a Maps blip does not empty the candidate set.
   */
  MATCHING_ALLOW_HAVERSINE_ETA_FALLBACK: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  DISPATCH_OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(30),
  DISPATCH_MAX_RETRIES: z.coerce.number().int().positive().default(5),
  /** Wall-clock limit for a ride to stay in REQUESTED/SEARCHING/OFFERED before NO_PILOT_FOUND. */
  DISPATCH_SEARCH_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(180),
  DISPATCH_RETRY_DELAY_SECONDS: z.coerce.number().int().positive().default(5),
  /** Seconds before a stuck SEARCHING/REQUESTED ride (no pending offer) is re-dispatched. */
  DISPATCH_RECOVERY_STALE_SECONDS: z.coerce.number().int().positive().default(20),
  /** Fresh GPS (matching / ranking). */
  LOCATION_FRESH_SECONDS: z.coerce.number().int().positive().default(15),
  /** Degraded but still matchable when LOCATION_MATCH_ALLOW_DEGRADED=true. */
  LOCATION_DEGRADED_SECONDS: z.coerce.number().int().positive().default(30),
  /**
   * Absolute stale cutoff — pilots older than this are excluded from matching.
   * Must exceed Pilot idle heartbeat (~25–45s) plus network jitter so a single
   * missed upload does not empty the candidate set (PILOT_GPS_STALE storms).
   */
  LOCATION_STALE_SECONDS: z.coerce.number().int().positive().default(120),
  LOCATION_MATCH_ALLOW_DEGRADED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  LOCATION_MAX_ACCURACY_METERS: z.coerce.number().positive().default(1000),
  LOCATION_MAX_SPEED_MPS: z.coerce.number().positive().default(55),
  LOCATION_MAX_FIX_AGE_MS: z.coerce.number().int().positive().default(120_000),

  /** Verified DOB minimum age for Silver Mode (backend-authoritative). */
  SILVER_MIN_AGE_YEARS: z.coerce.number().int().min(50).max(100).default(60),
  SILVER_DISCOUNT_PERCENT: z.coerce.number().min(0).max(100).default(10),
  /** Silver ranking: ETA-first for senior pickup priority (must not bypass hard filters). */
  SILVER_MATCHING_WEIGHT_ETA: z.coerce.number().default(0.5),
  SILVER_MATCHING_WEIGHT_DISTANCE: z.coerce.number().default(0.2),
  SILVER_MATCHING_WEIGHT_AVAILABILITY: z.coerce.number().default(0.15),
  SILVER_MATCHING_WEIGHT_QUALITY: z.coerce.number().default(0.1),
  SILVER_MATCHING_WEIGHT_FRESHNESS: z.coerce.number().default(0.05),
  /** Modest search-radius multiplier for Silver (e.g. 1.2 = +20%). Does not starve other modes. */
  SILVER_MATCHING_RADIUS_MULTIPLIER: z.coerce.number().min(1).max(2).default(1.2),
  /** Extra dispatch retries for Silver rides on top of DISPATCH_MAX_RETRIES. */
  SILVER_DISPATCH_RETRY_BONUS: z.coerce.number().int().min(0).max(10).default(2),
  /** Extra search wall-clock seconds for Silver rides. */
  SILVER_SEARCH_TIMEOUT_BONUS_SECONDS: z.coerce.number().int().min(0).max(300).default(60),
  DEFAULT_COMMISSION_PERCENT: z.coerce.number().min(0).max(100).default(20),
  /** Fare quote lock TTL (seconds). Spec target 2–5 minutes. */
  FARE_QUOTE_TTL_SECONDS: z.coerce.number().int().min(60).max(600).default(300),
  /** Longer TTL for scheduled-ride fare quotes. */
  SCHEDULE_FARE_QUOTE_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(900),
  SCHEDULE_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  SCHEDULE_MIN_LEAD_MINUTES: z.coerce.number().int().min(5).max(180).default(30),
  SCHEDULE_MAX_HOURS_AHEAD: z.coerce.number().int().min(1).max(168).default(24),
  /** Start dispatch this many minutes before scheduled pickup. */
  SCHEDULE_DISPATCH_LEAD_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
  /** Pilot acceptance window for scheduled offers (seconds). */
  SCHEDULE_OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(90),
  /** Extra buffer subtracted when customer chooses Arrive-by timing. */
  SCHEDULE_ARRIVAL_BUFFER_MINUTES: z.coerce.number().int().min(0).max(30).default(5),
  SCHEDULE_FREE_CANCEL_MINUTES: z.coerce.number().int().min(0).max(240).default(60),
  /** Preparation buffer used for pilot schedule-conflict checks (minutes). */
  SCHEDULE_PILOT_PREP_MINUTES: z.coerce.number().int().min(0).max(60).default(15),
  /** Comma-separated reminder offsets in minutes before pickup (e.g. 60,30,15). */
  SCHEDULE_REMINDER_MINUTES: z
    .string()
    .default('60,30,15')
    .transform((v) =>
      v
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => b - a),
    ),
  SCHEDULE_MAX_RESCHEDULES: z.coerce.number().int().min(0).max(20).default(3),
  /** Minutes before pickup after which reschedule is blocked. */
  SCHEDULE_RESCHEDULE_CUTOFF_MINUTES: z.coerce.number().int().min(0).max(240).default(30),
  /** Flat late-cancel fee (INR) when free-cancel window has passed. 0 disables. */
  SCHEDULE_LATE_CANCEL_FEE: z.coerce.number().min(0).max(5000).default(50),
  /** Demand-based surge pricing master switch (policies still required). */
  SURGE_PRICING_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  SURGE_RECALC_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  SURGE_SNAPSHOT_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
  SURGE_QUOTE_EXPIRY_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
  OTP_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),

  SOCKET_PING_INTERVAL: z.coerce.number().int().positive().default(25_000),
  SOCKET_PING_TIMEOUT: z.coerce.number().int().positive().default(20_000),

  /** development = labelled mock (never a real voice bridge); exotel = production India voice */
  VOICE_PROVIDER: z.enum(['development', 'exotel']).default('development'),
  EXOTEL_SID: z.string().optional().default(''),
  EXOTEL_API_KEY: z.string().optional().default(''),
  EXOTEL_API_TOKEN: z.string().optional().default(''),
  EXOTEL_SUBDOMAIN: z.string().optional().default('api.exotel.com'),
  EXOTEL_CALLER_ID: z.string().optional().default(''),
  EXOTEL_WEBHOOK_SECRET: z.string().optional().default(''),
  SAFETY_OPERATOR_ASSIGNMENT_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(60),
  /** When true, busy operators enqueue the request as QUEUED instead of FAILED. */
  SAFETY_ASSISTANCE_QUEUE_WHEN_BUSY: z.enum(['true', 'false']).default('true'),
  /** Wait-time SLA thresholds (seconds) for Live Assistance queue monitoring. */
  SAFETY_ASSISTANCE_SLA_WARN_SECONDS: z.coerce.number().int().positive().default(30),
  SAFETY_ASSISTANCE_SLA_ALERT_SECONDS: z.coerce.number().int().positive().default(60),
  SAFETY_ASSISTANCE_SLA_SUPERVISOR_SECONDS: z.coerce.number().int().positive().default(120),

  /** SOS Emergency Response configuration (overridable via sos_config table). */
  SOS_OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(18),
  SOS_OFFER_BATCH_SIZE: z.coerce.number().int().positive().default(3),
  SOS_WEIGHT_ETA: z.coerce.number().default(0.45),
  SOS_WEIGHT_DISTANCE: z.coerce.number().default(0.25),
  SOS_WEIGHT_AVAILABILITY: z.coerce.number().default(0.15),
  SOS_WEIGHT_QUALITY: z.coerce.number().default(0.15),
  SOS_BASE_REWARD_INR: z.coerce.number().nonnegative().default(100),
  SOS_ADDITIONAL_REWARD_INR: z.coerce.number().nonnegative().default(50),
  SOS_MAX_REWARD_INR: z.coerce.number().positive().default(250),
  SOS_COOLDOWN_MINUTES: z.coerce.number().int().positive().default(60),
  SOS_MAX_EMERGENCY_CONTACTS: z.coerce.number().int().positive().default(5),
  SOS_LOCATION_SHARE_TTL_MINUTES: z.coerce.number().int().positive().default(120),
  SOS_STALE_LOCATION_SECONDS: z.coerce.number().int().positive().default(90),
  SOS_ALLOW_UNVERIFIED_LIVE_LINK: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SOS_PUBLIC_SHARE_BASE_URL: z.string().optional().default(''),

  /** Live H3 demand heatmap (overridable via heatmap_configurations table). */
  HEATMAP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  HEATMAP_DEFAULT_CITY_ID: z.string().default('hyderabad'),
  HEATMAP_DEFAULT_RESOLUTION: z.coerce.number().int().min(8).max(9).default(8),
  HEATMAP_DEMAND_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  HEATMAP_PILOT_FRESHNESS_SECONDS: z.coerce.number().int().positive().default(60),
  HEATMAP_BROADCAST_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  HEATMAP_AGGREGATION_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
  HEATMAP_SNAPSHOT_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
});

export type Env = z.infer<typeof envSchema>;

function assertPublicHttps(value: string, name: string): void {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid https URL in production`);
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error(`${name} must use https in production`);
  }
  const host = parsedUrl.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    throw new Error(`${name} must not use localhost in production`);
  }
}

let cachedEnv: Env | null = null;

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  if (parsed.data.NODE_ENV === 'production') {
    if (parsed.data.OTP_PROVIDER === 'development' && !parsed.data.ALLOW_DEV_FIXED_OTP_IN_PRODUCTION) {
      throw new Error(
        'OTP_PROVIDER=development is not allowed in production (use msg91, or set ALLOW_DEV_FIXED_OTP_IN_PRODUCTION=true for pre-launch fixed-OTP testing)',
      );
    }
    if (parsed.data.ALLOW_DEV_FIXED_OTP_IN_PRODUCTION && parsed.data.OTP_PROVIDER !== 'development') {
      throw new Error(
        'ALLOW_DEV_FIXED_OTP_IN_PRODUCTION=true requires OTP_PROVIDER=development (it has no effect with msg91)',
      );
    }
    if (parsed.data.OTP_PROVIDER === 'msg91' && !parsed.data.MSG91_AUTH_KEY) {
      throw new Error('MSG91_AUTH_KEY is required when OTP_PROVIDER=msg91 in production');
    }
    if (parsed.data.MAPS_PROVIDER !== 'google') {
      throw new Error('MAPS_PROVIDER=google is required in production');
    }
    const mapsKey =
      parsed.data.GOOGLE_MAPS_SERVER_API_KEY || parsed.data.GOOGLE_MAPS_API_KEY || '';
    if (!mapsKey) {
      throw new Error('GOOGLE_MAPS_SERVER_API_KEY (or GOOGLE_MAPS_API_KEY) is required in production');
    }
    if (parsed.data.EMAIL_PROVIDER === 'smtp' && !parsed.data.SMTP_URL) {
      throw new Error('SMTP_URL is required when EMAIL_PROVIDER=smtp in production');
    }
    if (parsed.data.PAYMENT_PROVIDER === 'razorpay' && !parsed.data.RAZORPAY_KEY_ID) {
      throw new Error('RAZORPAY credentials required when PAYMENT_PROVIDER=razorpay in production');
    }
    if (parsed.data.VOICE_PROVIDER === 'exotel' && !parsed.data.EXOTEL_SID) {
      throw new Error('EXOTEL credentials required when VOICE_PROVIDER=exotel in production');
    }
    if (parsed.data.LOCATION_DEGRADED_SECONDS > parsed.data.LOCATION_STALE_SECONDS) {
      throw new Error('LOCATION_DEGRADED_SECONDS must be <= LOCATION_STALE_SECONDS');
    }
    if (parsed.data.LOCATION_FRESH_SECONDS > parsed.data.LOCATION_DEGRADED_SECONDS) {
      throw new Error('LOCATION_FRESH_SECONDS must be <= LOCATION_DEGRADED_SECONDS');
    }
    if (parsed.data.MATCHING_RADIUS_METERS > parsed.data.MATCH_MAX_RADIUS_METERS) {
      throw new Error('MATCHING_RADIUS_METERS must be <= MATCH_MAX_RADIUS_METERS');
    }
    if (parsed.data.CORS_ORIGINS.includes('*')) {
      throw new Error('CORS_ORIGINS must not use wildcard (*) in production');
    }
    if (
      parsed.data.CORS_ORIGINS.split(',')
        .map((o) => o.trim())
        .some((o) => o.includes('localhost') || o.includes('127.0.0.1'))
    ) {
      throw new Error('CORS_ORIGINS must not include localhost in production');
    }

    assertPublicHttps(parsed.data.API_BASE_URL, 'API_BASE_URL');
    assertPublicHttps(parsed.data.ADMIN_APP_URL, 'ADMIN_APP_URL');

    const redisTls =
      parsed.data.REDIS_TLS === true || parsed.data.REDIS_URL.startsWith('rediss://');
    if (!redisTls) {
      throw new Error('Production Redis must use rediss:// or REDIS_TLS=true');
    }
    try {
      const redisUrl = new URL(parsed.data.REDIS_URL);
      if (!redisUrl.port) {
        throw new Error(
          'REDIS_URL must include an explicit port in production (Azure Cache for Redis: 6380; Azure Managed Redis: often 10000)',
        );
      }
      if (!redisUrl.password && !parsed.data.REDIS_PASSWORD) {
        throw new Error('Production Redis requires a password in REDIS_URL or REDIS_PASSWORD');
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('REDIS_URL')) throw err;
      if (err instanceof Error && err.message.startsWith('Production Redis')) throw err;
      throw new Error('REDIS_URL must be a valid URL in production');
    }

    if (
      !/[?&]sslmode=(require|verify-ca|verify-full)(?:&|$)/i.test(parsed.data.DATABASE_URL) &&
      !/[?&]ssl=true(?:&|$)/i.test(parsed.data.DATABASE_URL)
    ) {
      throw new Error('DATABASE_URL must enable TLS (sslmode=require or ssl=true) in production');
    }

    if (raw.VOICE_DEV_AUTO_CONNECT === 'true') {
      throw new Error('VOICE_DEV_AUTO_CONNECT must not be true in production');
    }
    if (parsed.data.STORAGE_PROVIDER !== 'azure') {
      throw new Error(
        'STORAGE_PROVIDER=azure is required in production (Azure Blob Storage; local/R2 storage must not hold production uploads)',
      );
    }
    if (!parsed.data.AZURE_STORAGE_ACCOUNT_NAME.trim()) {
      throw new Error(
        'AZURE_STORAGE_ACCOUNT_NAME is required in production (flytproductionstorage) — authenticate with Managed Identity, not account keys',
      );
    }
    if (parsed.data.AZURE_STORAGE_CONNECTION_STRING.trim()) {
      throw new Error(
        'AZURE_STORAGE_CONNECTION_STRING must not be set in production — use Managed Identity (Storage Blob Data Contributor)',
      );
    }
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function env(): Env {
  if (!cachedEnv) {
    return loadEnv();
  }
  return cachedEnv;
}

/**
 * Fixed development OTP (`DEV_FIXED_OTP`, default `123456`) is in effect only
 * with the development SMS provider (no MSG91 call is made) and either a
 * non-production NODE_ENV or the explicit pre-launch production opt-in above.
 * The OTP is still stored hashed in the database (`otp_verifications`) and
 * verified/consumed like a real OTP — only delivery is stubbed.
 */
export function isDevFixedOtpEnabled(
  config: Pick<Env, 'OTP_PROVIDER' | 'NODE_ENV' | 'DEV_FIXED_OTP' | 'ALLOW_DEV_FIXED_OTP_IN_PRODUCTION'> = env(),
): boolean {
  return (
    config.OTP_PROVIDER === 'development' &&
    Boolean(config.DEV_FIXED_OTP) &&
    (config.NODE_ENV !== 'production' || config.ALLOW_DEV_FIXED_OTP_IN_PRODUCTION)
  );
}

export function corsOrigins(): string[] {
  return env()
    .CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/** Server-side Google Maps key (never send to clients). */
export function googleMapsServerApiKey(): string {
  const e = env();
  return e.GOOGLE_MAPS_SERVER_API_KEY || e.GOOGLE_MAPS_API_KEY || '';
}
