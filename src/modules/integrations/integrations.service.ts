import nodemailer from 'nodemailer';
import { checkDatabaseHealth } from '../../config/database';
import { checkRedisHealth } from '../../config/redis';
import { env, googleMapsServerApiKey } from '../../config/env';
import { getSocketGateway } from '../../config/socket';
import { checkQueueHealth } from '../../infrastructure/queues/health';
import { getStorageProvider } from '../../infrastructure/storage';

export type IntegrationStatus =
  | 'connected'
  | 'degraded'
  | 'not_configured'
  | 'disconnected'
  | 'unavailable'
  | 'unknown';

export interface IntegrationHealthItem {
  key: string;
  name: string;
  category: 'core' | 'infrastructure' | 'third_party';
  status: IntegrationStatus;
  /** Provider mode from configuration (e.g. development | google). Never a credential. */
  provider: string | null;
  /** True when required credentials are present (third-party only). */
  configured: boolean | null;
  /** True when status came from a live probe rather than configuration inspection. */
  liveChecked: boolean;
  message: string;
  lastChecked: string;
}

const PROBE_TTL_MS = 60_000;
const probeCache = new Map<string, { at: number; value: Promise<Probe> }>();
type Probe = { status: IntegrationStatus; message: string };

function cached(key: string, fn: () => Promise<Probe>): Promise<Probe> {
  const hit = probeCache.get(key);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.value;
  const value = fn().catch(
    (): Probe => ({ status: 'unavailable', message: 'Health probe failed' }),
  );
  probeCache.set(key, { at: Date.now(), value });
  return value;
}

export function clearIntegrationProbeCache(): void {
  probeCache.clear();
}

/**
 * Status for a third-party provider that is NOT live-probed:
 * development mock → not_configured; live mode without credentials → not_configured;
 * live mode with credentials → unknown (configured, but connectivity not verified).
 */
export function configOnlyStatus(input: {
  mode: string;
  developmentMode: string;
  hasCredentials: boolean;
  label: string;
}): { status: IntegrationStatus; configured: boolean; message: string } {
  if (input.mode === input.developmentMode) {
    return {
      status: 'not_configured',
      configured: false,
      message: `${input.label}: development mock (no live provider)`,
    };
  }
  if (!input.hasCredentials) {
    return {
      status: 'not_configured',
      configured: false,
      message: `${input.label}: provider "${input.mode}" selected but credentials are missing`,
    };
  }
  return {
    status: 'unknown',
    configured: true,
    message: `${input.label}: credentials configured; live connectivity not verified`,
  };
}

async function probeGoogleMaps(): Promise<Probe> {
  const key = googleMapsServerApiKey();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/geocode/json?address=Hyderabad&key=${encodeURIComponent(key)}`,
      { signal: controller.signal },
    );
    if (!res.ok) return { status: 'degraded', message: `Google Maps responded HTTP ${res.status}` };
    const body = (await res.json()) as { status?: string };
    if (body.status === 'OK' || body.status === 'ZERO_RESULTS') {
      return { status: 'connected', message: 'Google Maps API reachable' };
    }
    return {
      status: 'degraded',
      message: `Google Maps API responded ${body.status ?? 'UNKNOWN'} (check API enablement / key restrictions)`,
    };
  } catch {
    return { status: 'disconnected', message: 'Google Maps API unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live Azure Blob probe (Azure track: Storage). Read-only container
 * `getProperties` via Managed Identity — same check as `GET /health`,
 * bounded so a bad endpoint can never hang the integrations page.
 * Error detail is class/code only (no secrets), mirroring /health.
 */
async function probeStorage(): Promise<Probe> {
  try {
    const result = await Promise.race([
      getStorageProvider().checkHealth(),
      new Promise<{ ok: boolean; error?: string }>((resolve) =>
        setTimeout(() => resolve({ ok: false, error: 'HealthCheckTimeout:3000ms' }), 3000),
      ),
    ]);
    return result.ok
      ? { status: 'connected', message: 'Azure Blob Storage reachable (container probe succeeded)' }
      : {
          status: 'disconnected',
          message: `Azure Blob Storage unreachable${result.error ? ` (${result.error})` : ''}`,
        };
  } catch {
    return { status: 'unavailable', message: 'Azure Blob Storage health probe failed' };
  }
}

async function probeSmtp(): Promise<Probe> {
  const transporter = nodemailer.createTransport(env().SMTP_URL);
  try {
    await Promise.race([
      transporter.verify(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('SMTP probe timeout')), 4000)),
    ]);
    return { status: 'connected', message: 'SMTP server accepted connection' };
  } catch {
    return { status: 'disconnected', message: 'SMTP server connection failed' };
  } finally {
    transporter.close();
  }
}

export async function getIntegrationHealth() {
  const e = env();
  const lastChecked = new Date().toISOString();
  const item = (
    partial: Omit<IntegrationHealthItem, 'lastChecked' | 'liveChecked' | 'configured' | 'provider'> &
      Partial<Pick<IntegrationHealthItem, 'liveChecked' | 'configured' | 'provider'>>,
  ): IntegrationHealthItem => ({
    liveChecked: false,
    configured: null,
    provider: null,
    ...partial,
    lastChecked,
  });

  const [db, redis, queues] = await Promise.all([
    checkDatabaseHealth().catch(() => false),
    checkRedisHealth().catch(() => false),
    checkQueueHealth().catch(() => null),
  ]);

  const mapsKey = googleMapsServerApiKey();
  const mapsProbe =
    e.MAPS_PROVIDER === 'google' && mapsKey ? await cached('maps', probeGoogleMaps) : null;
  const mapsCfg = configOnlyStatus({
    mode: e.MAPS_PROVIDER,
    developmentMode: 'development',
    hasCredentials: Boolean(mapsKey),
    label: 'Maps',
  });

  const sms = configOnlyStatus({
    mode: e.OTP_PROVIDER,
    developmentMode: 'development',
    hasCredentials: Boolean(e.MSG91_AUTH_KEY),
    label: 'SMS / MSG91',
  });
  const pay = configOnlyStatus({
    mode: e.PAYMENT_PROVIDER,
    developmentMode: 'development',
    hasCredentials: Boolean(e.RAZORPAY_KEY_ID && e.RAZORPAY_KEY_SECRET),
    label: 'Payments / Razorpay',
  });
  const push = configOnlyStatus({
    mode: e.PUSH_PROVIDER,
    developmentMode: 'development',
    hasCredentials:
      e.PUSH_PROVIDER === 'expo' ||
      Boolean(e.FIREBASE_PROJECT_ID && e.FIREBASE_CLIENT_EMAIL && e.FIREBASE_PRIVATE_KEY),
    label: 'Push / FCM',
  });
  const storageCfg = configOnlyStatus({
    mode: e.STORAGE_PROVIDER,
    developmentMode: 'development',
    hasCredentials: Boolean(e.AZURE_STORAGE_ACCOUNT_NAME || e.AZURE_STORAGE_CONNECTION_STRING),
    label: 'Storage / Azure Blob',
  });
  // Azure Blob gets a LIVE probe (not just config inspection) so the Admin
  // Azure track can tell a real storage outage from a missing setting.
  const storageProbe =
    e.STORAGE_PROVIDER === 'azure' && storageCfg.configured
      ? await cached('storage', probeStorage)
      : null;
  const voice = configOnlyStatus({
    mode: e.VOICE_PROVIDER,
    developmentMode: 'development',
    hasCredentials: Boolean(e.EXOTEL_SID && e.EXOTEL_API_KEY && e.EXOTEL_API_TOKEN),
    label: 'Voice / Exotel',
  });

  let emailItem: IntegrationHealthItem;
  if (e.EMAIL_PROVIDER === 'smtp') {
    if (!e.SMTP_URL) {
      emailItem = item({
        key: 'email',
        name: 'Email',
        category: 'third_party',
        status: 'not_configured',
        provider: 'smtp',
        configured: false,
        message: 'EMAIL_PROVIDER=smtp but SMTP_URL is missing',
      });
    } else {
      const probe = await cached('smtp', probeSmtp);
      emailItem = item({
        key: 'email',
        name: 'Email',
        category: 'third_party',
        ...probe,
        provider: 'smtp',
        configured: true,
        liveChecked: true,
      });
    }
  } else {
    emailItem = item({
      key: 'email',
      name: 'Email',
      category: 'third_party',
      status: 'not_configured',
      provider: 'development',
      configured: false,
      message: 'Email: development mock (invitations are logged, not delivered)',
    });
  }

  const queueOk = queues ? queues.rideQueue && queues.notificationQueue : false;
  const queuePartial = queues ? queues.rideQueue || queues.notificationQueue : false;
  const gateway = getSocketGateway();

  const items: IntegrationHealthItem[] = [
    item({
      key: 'backend_api',
      name: 'Backend API',
      category: 'core',
      status: 'connected',
      message: 'API process is serving requests',
      liveChecked: true,
    }),
    item({
      key: 'database',
      name: 'Database',
      category: 'infrastructure',
      status: db ? 'connected' : 'disconnected',
      message: db ? 'PostgreSQL query succeeded' : 'PostgreSQL query failed',
      liveChecked: true,
    }),
    item({
      key: 'redis',
      name: 'Redis',
      category: 'infrastructure',
      status: redis ? 'connected' : 'disconnected',
      message: redis ? 'Redis PING succeeded' : 'Redis PING failed',
      liveChecked: true,
    }),
    item({
      key: 'queues',
      name: 'Job queues',
      category: 'infrastructure',
      status: !redis ? 'disconnected' : queueOk ? 'connected' : queuePartial ? 'degraded' : 'unavailable',
      message: queueOk
        ? 'Ride and notification queues responding'
        : queuePartial
          ? 'Some queues are not responding'
          : 'Queues are not responding',
      liveChecked: true,
    }),
    item({
      key: 'socket',
      name: 'Socket.IO',
      category: 'infrastructure',
      status: gateway ? 'connected' : 'unavailable',
      message: gateway
        ? 'Realtime gateway initialised in this process'
        : 'Realtime gateway not initialised in this process',
      liveChecked: true,
    }),
    item({
      key: 'auth',
      name: 'Authentication',
      category: 'core',
      status: e.JWT_ACCESS_SECRET && e.JWT_REFRESH_SECRET ? 'connected' : 'not_configured',
      message:
        e.JWT_ACCESS_SECRET && e.JWT_REFRESH_SECRET
          ? 'JWT signing secrets configured'
          : 'JWT signing secrets missing',
    }),
    item({
      key: 'maps',
      name: 'Maps',
      category: 'third_party',
      provider: e.MAPS_PROVIDER,
      ...(mapsProbe
        ? { ...mapsProbe, liveChecked: true, configured: true }
        : { status: mapsCfg.status, message: mapsCfg.message, configured: mapsCfg.configured }),
    }),
    item({ key: 'sms', name: 'SMS / OTP (MSG91)', category: 'third_party', provider: e.OTP_PROVIDER, ...sms }),
    item({ key: 'payments', name: 'Payments (Razorpay)', category: 'third_party', provider: e.PAYMENT_PROVIDER, ...pay }),
    item({ key: 'push', name: 'Push notifications (FCM)', category: 'third_party', provider: e.PUSH_PROVIDER, ...push }),
    item({
      key: 'storage',
      name: 'Storage (Azure Blob)',
      category: 'third_party',
      provider: e.STORAGE_PROVIDER,
      ...(storageProbe
        ? { ...storageProbe, liveChecked: true, configured: true }
        : { status: storageCfg.status, message: storageCfg.message, configured: storageCfg.configured }),
    }),
    item({ key: 'voice', name: 'Voice (Exotel)', category: 'third_party', provider: e.VOICE_PROVIDER, ...voice }),
    emailItem,
  ];

  const counts = items.reduce<Record<string, number>>((acc, i) => {
    acc[i.status] = (acc[i.status] ?? 0) + 1;
    return acc;
  }, {});
  const coreDown = items.some(
    (i) => i.category !== 'third_party' && (i.status === 'disconnected' || i.status === 'unavailable'),
  );
  const overall: IntegrationStatus = coreDown
    ? 'degraded'
    : items.some((i) => i.status === 'degraded' || i.status === 'disconnected')
      ? 'degraded'
      : 'connected';

  return { overall, lastChecked, counts, items };
}
