import { createServer } from 'http';
import { loadEnv, env, isDevFixedOtpEnabled } from './config/env';
import { logger } from './config/logger';
import { connectDatabase, disconnectDatabase } from './config/database';
import { connectRedis, disconnectRedis } from './config/redis';
import { createApp } from './app';
import { initSocketGateway, getSocketGateway } from './config/socket';
import { getStorageProvider } from './infrastructure/storage';
import { ensureCoreRoles } from './modules/auth/core-roles';

async function bootstrap(): Promise<void> {
  const config = loadEnv();

  if (config.APP_ROLE && config.APP_ROLE !== 'api') {
    throw new Error(
      `APP_ROLE=${config.APP_ROLE} is not valid for the API entrypoint (expected api or unset)`,
    );
  }

  if (isDevFixedOtpEnabled(config)) {
    logger.warn(
      { otpProvider: config.OTP_PROVIDER, nodeEnv: config.NODE_ENV },
      'Fixed development OTP is ENABLED (MSG91 not in use) — any phone can sign in with DEV_FIXED_OTP. Disable ALLOW_DEV_FIXED_OTP_IN_PRODUCTION and set OTP_PROVIDER=msg91 before public launch.',
    );
  }

  await connectDatabase();
  // Login depends on core role rows existing in the DB; a migrated-but-never-
  // seeded production DB has none and OTP verify fails with "Role … is not
  // configured". Upsert them (idempotent, no demo data) before serving.
  await ensureCoreRoles();
  await connectRedis();

  const app = createApp();
  const httpServer = createServer(app);
  initSocketGateway(httpServer);

  const port = env().PORT;
  let shuttingDown = false;

  httpServer.listen(port, '0.0.0.0', () => {
    logger.info(
      {
        port,
        host: '0.0.0.0',
        env: env().NODE_ENV,
        role: env().APP_ROLE ?? 'api',
        version: env().DEPLOYMENT_VERSION || undefined,
        docs: `${env().API_BASE_URL}/docs`,
      },
      'FLYT API server started',
    );
    // Warm the storage credential path: first-call Managed Identity token
    // acquisition can exceed the /health probe budget on a cold process, which
    // made storage report false until the credential cache warmed. Fire and
    // forget — never blocks or fails startup.
    void getStorageProvider()
      .checkHealth()
      .then((result) =>
        logger.info(
          { storageOk: result.ok, ...(result.ok ? {} : { storageError: result.error }) },
          'Storage health warm-up completed',
        ),
      )
      .catch(() => undefined);
  });

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');

    // Stop accepting new HTTP connections; in-flight requests can finish.
    httpServer.close(async () => {
      try {
        await getSocketGateway()?.close();
        await disconnectRedis();
        await disconnectDatabase();
        logger.info('Shutdown complete');
        process.exit(0);
      } catch (err) {
        logger.error({ err }, 'Error during shutdown');
        process.exit(1);
      }
    });

    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 15_000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Failed to start server');
  process.exit(1);
});
