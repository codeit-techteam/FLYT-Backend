import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'fs';
import { join } from 'path';
import YAML from 'yaml';
import { corsOrigins, env } from './config/env';
import { logger } from './config/logger';
import { requestId } from './common/middleware/requestId';
import { errorHandler, notFoundHandler } from './common/middleware/errorHandler';
import { apiRouter, healthRouter } from './routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: {
        ignore: (req) => {
          const url = req.url ?? '';
          return (
            url === '/health' ||
            url === '/live' ||
            url === '/ready' ||
            url.startsWith('/health/')
          );
        },
      },
      customProps: (req) => ({ requestId: (req as express.Request).requestId }),
      serializers: {
        req: (req) => ({
          id: req.id,
          method: req.method,
          url: req.url,
        }),
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: env().NODE_ENV === 'production' ? undefined : false,
    }),
  );

  app.use(
    cors({
      // In development, allow Expo Go / LAN origins without enumerating every Metro port.
      origin:
        env().NODE_ENV === 'production'
          ? corsOrigins()
          : (origin, callback) => {
              if (!origin) {
                callback(null, true);
                return;
              }
              const allowed = corsOrigins();
              if (
                allowed.includes(origin) ||
                /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/i.test(
                  origin,
                ) ||
                /^exp:\/\//i.test(origin)
              ) {
                callback(null, true);
                return;
              }
              callback(null, allowed.includes(origin));
            },
      credentials: true,
    }),
  );

  if (env().NODE_ENV !== 'test') {
    app.use(
      rateLimit({
        windowMs: env().RATE_LIMIT_WINDOW_MS,
        max: env().RATE_LIMIT_MAX,
        standardHeaders: true,
        legacyHeaders: false,
      }),
    );
  }

  app.use(compression());

  // Raw body for Razorpay webhooks — mounted before JSON parser for that path
  app.use(
    '/api/v1/payments/webhooks/razorpay',
    express.raw({ type: 'application/json' }),
    (req, _res, next) => {
      if (Buffer.isBuffer(req.body)) {
        (req as express.Request & { rawBody?: string }).rawBody = req.body.toString('utf8');
        try {
          req.body = JSON.parse((req as express.Request & { rawBody?: string }).rawBody ?? '{}');
        } catch {
          req.body = {};
        }
      }
      next();
    },
  );

  // 8mb allows Pilot identity selfie base64 payloads (max ~5 MB image).
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: true, limit: '8mb' }));

  // Local development / selfie media (customer avatars, pilot selfies).
  app.use('/uploads', express.static(join(process.cwd(), 'uploads'), { maxAge: '7d', index: false }));

  app.use(healthRouter);

  try {
    const openapiPath = join(process.cwd(), 'openapi.yaml');
    const document = YAML.parse(readFileSync(openapiPath, 'utf8')) as object;
    app.use(
      '/docs',
      swaggerUi.serve,
      swaggerUi.setup(document, {
        customSiteTitle: 'FLYT API Docs',
        swaggerOptions: {
          persistAuthorization: true,
          displayRequestDuration: true,
          tryItOutEnabled: true,
          filter: true,
          docExpansion: 'none',
          tagsSorter: 'alpha',
          operationsSorter: 'alpha',
        },
      }),
    );
    app.get('/openapi.yaml', (_req, res) => {
      res.type('text/yaml').send(readFileSync(openapiPath, 'utf8'));
    });
  } catch {
    logger.warn('OpenAPI document not found; Swagger UI disabled');
  }

  app.use('/api/v1', apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
