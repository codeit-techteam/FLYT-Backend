# Azure App Settings — Environment Variables

Values come from `src/config/env.ts` plus the few `process.env` reads outside that schema. Do not commit real secrets.

Both App Services call `loadEnv()` at startup. Production guards therefore apply to **flyt-api and flyt-worker**, including OTP, Maps, CORS, public HTTPS URLs, Redis TLS, and database TLS.

Store secrets as Key Vault references in App Settings (`@Microsoft.KeyVault(SecretUri=...)`). Store non-secrets as plain App Settings. The deployment workflows set only `APP_ROLE`, `DEPLOYMENT_VERSION`, `SCM_DO_BUILD_DURING_DEPLOYMENT`, and `ENABLE_ORYX_BUILD`. They do not overwrite connection strings.

Startup does not run Prisma migrations.

## flyt-api

Startup command: `node dist/server.js`

Azure Health check path: `/health/ready`

Required production set: `NODE_ENV`, `APP_ROLE=api`, `API_BASE_URL`, `ADMIN_APP_URL`, `DATABASE_URL`, `REDIS_URL` (TLS), JWT secrets, `CORS_ORIGINS`, `OTP_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MAPS_PROVIDER=google`, and a Maps server key.

Also set payment, email, storage, voice, and push variables for the providers you enable. `PORT` is injected by Azure.

## flyt-worker

Startup command: `node dist/workers/index.js`

Azure Health check path: `/health`

The worker process does not start Express or Socket.IO. It still loads the shared environment schema, so it needs the same production guards as the API, plus `APP_ROLE=worker`.

Worker-specific behavior uses `WORKER_CONCURRENCY`, `BULLMQ_PREFIX`, Redis, Postgres, Maps (dispatch ETA), push credentials when `PUSH_PROVIDER` is `firebase` or `expo`, and Razorpay credentials when payment jobs process live webhooks.

`CORS_ORIGINS` is not used for browser traffic on the worker. It is still required because production validation rejects the localhost default.

## GitHub Environment `production` (not App Settings)

| Name | Required | Secret | Purpose |
|---|---|---|---|
| `AZURE_CLIENT_ID` | Yes, for deploy | Yes | Application (client) ID of the existing federated identity. Do not create a new ID. |
| `AZURE_TENANT_ID` | Yes, for deploy | Yes | Directory (tenant) ID of that identity. |
| `AZURE_SUBSCRIPTION_ID` | Yes, for deploy | Yes | Subscription that contains `flyt-api` and `flyt-worker`. |
| `DATABASE_URL` | Yes, for migrate | Yes | Production Postgres URL used only by `database-migrate.yml`. |
| `DIRECT_URL` | Optional | Yes | Direct Postgres URL. When unset, the workflow uses `DATABASE_URL`. |
| `API_BASE_URL` | Yes, for API smoke | No (variable or secret) | Public `https://` origin of flyt-api. |
| `WORKER_BASE_URL` | Optional | No (variable or secret) | Set only when GitHub-hosted runners can reach the worker over HTTPS. Leave unset when the worker is private. |
| `MIGRATION_RUNNER` | Optional variable | No | GitHub-hosted runner label override. Set to a self-hosted runner label inside the VNet when Postgres has no public endpoint. |

Federated credential subject (existing, do not change the identity):

`repo:codeit-techteam/FLYT-Backend:environment:production`

## Application settings

| Name | Required | App | Secret | Store | Production format | Description |
|---|---|---|---|---|---|---|
| `NODE_ENV` | Required | Both | No | App Settings | `production` | Enables production validation. |
| `PORT` | Required | Both | No | Azure injects | Integer, typically `8080` | Listen port. Do not hard-code it. |
| `APP_ROLE` | Required | api or worker | No | App Settings | `api` or `worker` | Rejects the wrong entrypoint. |
| `DEPLOYMENT_VERSION` | Recommended | Both | No | App Settings | Git SHA | Shown in logs and health. The deploy workflow sets `GITHUB_SHA`. |
| `API_BASE_URL` | Required | Both | No | App Settings | `https://<flyt-api-host>` | Public API origin. Production rejects `http` and localhost. Used for links, voice callbacks, and SOS share fallback. |
| `LOG_LEVEL` | Optional | Both | No | App Settings | `info` | Pino level. |
| `DATABASE_URL` | Required | Both | Yes | Key Vault | `postgresql://USER:PASSWORD@HOST:5432/DB?sslmode=require` | Prisma runtime connection. Production requires `sslmode=require`, `verify-ca`, `verify-full`, or `ssl=true`. |
| `DIRECT_URL` | Optional on apps; required for Prisma CLI | Migrate | Yes | Key Vault / GitHub secret | Same shape as `DATABASE_URL` | Schema `directUrl`. Not read by the running API client. |
| `REDIS_URL` | Required | Both | Yes | Key Vault | `rediss://:PASSWORD@HOST:10000` | BullMQ, cache, and Socket.IO adapter/emitter. Production requires TLS, an explicit port, and a password (in the URL or `REDIS_PASSWORD`). |
| `REDIS_PASSWORD` | Required if omitted from URL | Both | Yes | Key Vault | Password string | Applied by ioredis and BullMQ when the password is not in `REDIS_URL`. |
| `REDIS_TLS` | Required unless the URL is `rediss://` | Both | No | App Settings | `true` | Production rejects plaintext Redis. |
| `BULLMQ_PREFIX` | Optional | Both | No | App Settings | Empty | Set on both apps together or queues will not meet. |
| `WORKER_CONCURRENCY` | Optional | Worker | No | App Settings | `5` | BullMQ concurrency on each processor. |
| `JWT_ACCESS_SECRET` | Required | Both | Yes | Key Vault | Random string, at least 32 characters | Access token secret. Worker startup validates it. |
| `JWT_REFRESH_SECRET` | Required | Both | Yes | Key Vault | Random string, at least 32 characters | Refresh token secret. Distinct from the access secret. |
| `JWT_ACCESS_EXPIRES_IN` | Optional | API | No | App Settings | `15m` | Access token TTL. |
| `JWT_REFRESH_EXPIRES_IN` | Optional | API | No | App Settings | `30d` | Refresh token TTL. |
| `CORS_ORIGINS` | Required | Both | No | App Settings | `https://app.example,https://admin.example` | Comma-separated HTTPS origins. Production rejects `*` and localhost. Worker must set it because validation is shared. |
| `OTP_PROVIDER` | Required | Both | No | App Settings | `msg91` | Production rejects `development` unless `ALLOW_DEV_FIXED_OTP_IN_PRODUCTION=true` (temporary pre-launch mode). |
| `OTP_EXPIRY_SECONDS` | Optional | API | No | App Settings | `300` | OTP lifetime. |
| `OTP_RESEND_COOLDOWN_SECONDS` | Optional | API | No | App Settings | `60` | Resend cooldown. |
| `OTP_MAX_ATTEMPTS` | Optional | API | No | App Settings | `5` | Verify attempts. |
| `OTP_LENGTH` | Optional | API | No | App Settings | `6` | Digits, 4–8. |
| `DEV_FIXED_OTP` | Do not set in production (except temporary mode below) | API | Yes if set | Key Vault | Unset | Fixed OTP (`123456`). Ignored when provider is `msg91`. |
| `ALLOW_DEV_FIXED_OTP_IN_PRODUCTION` | Temporary only | API | No | App Settings | `false` | Pre-launch while MSG91 is not onboarded: `true` + `OTP_PROVIDER=development` lets any phone sign in with `DEV_FIXED_OTP` (OTP still stored hashed in DB, no SMS sent). Set `false` + `OTP_PROVIDER=msg91` before public launch. |
| `MSG91_AUTH_KEY` | Required | Both | Yes | Key Vault | MSG91 auth key | Required when `OTP_PROVIDER=msg91`. |
| `MSG91_SENDER_ID` | Recommended | API | No | App Settings | Sender id | SMS sender. |
| `MSG91_TEMPLATE_ID` | Recommended | API | No | App Settings | Template id | OTP template. |
| `MAPS_PROVIDER` | Required | Both | No | App Settings | `google` | Production rejects `development`. Worker uses Maps for dispatch ETA. |
| `GOOGLE_MAPS_SERVER_API_KEY` | Required | Both | Yes | Key Vault | Server key | Preferred Maps key. Restrict by API and server IP. |
| `GOOGLE_MAPS_API_KEY` | Optional alias | Both | Yes | Key Vault | Server key | Used only when `GOOGLE_MAPS_SERVER_API_KEY` is empty. |
| `SERVICE_AREA_ENFORCEMENT` | Optional | API | No | App Settings | Ignored in production | Production always enforces service areas. |
| `SERVICE_AREA_COUNTRY` | Optional | API | No | App Settings | `IN` | ISO country code. |
| `PAYMENT_PROVIDER` | Optional | Both | No | App Settings | `development` or `razorpay` | `razorpay` requires the key id. |
| `RAZORPAY_KEY_ID` | Required if razorpay | Both | Yes | Key Vault | `rzp_live_...` | Live key id. |
| `RAZORPAY_KEY_SECRET` | Required if razorpay | Both | Yes | Key Vault | Secret | Server secret. |
| `RAZORPAY_WEBHOOK_SECRET` | Required if razorpay | API | Yes | Key Vault | Webhook secret | HMAC for payment webhooks. |
| `PUSH_PROVIDER` | Optional | Both | No | App Settings | `development`, `firebase`, or `expo` | `development` logs and does not deliver. |
| `FIREBASE_PROJECT_ID` | Required if firebase | Worker (API if it enqueues only) | No | App Settings | Project id | FCM project. |
| `FIREBASE_CLIENT_EMAIL` | Required if firebase | Worker | Yes | Key Vault | `name@project.iam.gserviceaccount.com` | Service account email. |
| `FIREBASE_PRIVATE_KEY` | Required if firebase | Worker | Yes | Key Vault | PEM with escaped newlines | Service account private key. |
| `EMAIL_PROVIDER` | Optional | API | No | App Settings | `development` or `smtp` | `smtp` requires `SMTP_URL`. Invites are not delivered in `development`. |
| `SMTP_URL` | Required if smtp | API | Yes | Key Vault | `smtps://USER:PASSWORD@HOST:465` | Nodemailer URL. |
| `EMAIL_FROM` | Optional | API | No | App Settings | `FLYT <no-reply@domain>` | From header. |
| `ADMIN_APP_URL` | Required | Both | No | App Settings | `https://<admin-host>` | Invite links. Production rejects `http` and localhost. |
| `STORAGE_PROVIDER` | Optional | API | No | App Settings | `development` or `r2` | Use `r2` in production. App Service disk is not durable shared storage. |
| `R2_ACCOUNT_ID` | Required if r2 | API | No | App Settings | Account id | Cloudflare account. |
| `R2_ACCESS_KEY_ID` | Required if r2 | API | Yes | Key Vault | Access key id | R2 S3 access key. |
| `R2_SECRET_ACCESS_KEY` | Required if r2 | API | Yes | Key Vault | Secret | R2 secret. |
| `R2_BUCKET_NAME` | Optional | API | No | App Settings | `flyt-private` | Bucket name. |
| `R2_ENDPOINT` | Required if r2 | API | No | App Settings | `https://<account>.r2.cloudflarestorage.com` | S3 endpoint. |
| `R2_PUBLIC_BASE_URL` | Optional | API | No | App Settings | `https://...` | Public object base, if used. |
| `VOICE_PROVIDER` | Optional | API | No | App Settings | `development` or `exotel` | `exotel` places live assistance calls. |
| `VOICE_DEV_AUTO_CONNECT` | Must be unset or `false` | API | No | App Settings | Unset | Read outside the schema. Production startup fails when it is `true`. |
| `EXOTEL_SID` | Required if exotel | API | Yes | Key Vault | Account SID | Required when `VOICE_PROVIDER=exotel`. |
| `EXOTEL_API_KEY` | Required if exotel | API | Yes | Key Vault | API key | Exotel key. |
| `EXOTEL_API_TOKEN` | Required if exotel | API | Yes | Key Vault | Token | Exotel token. |
| `EXOTEL_SUBDOMAIN` | Optional | API | No | App Settings | `api.exotel.com` | API host. |
| `EXOTEL_CALLER_ID` | Required if exotel | API | No | App Settings | Caller id | Outbound caller id. |
| `EXOTEL_WEBHOOK_SECRET` | Required if exotel | API | Yes | Key Vault | Secret | Voice webhook secret. |
| `RUN_MIGRATIONS_ON_START` | Must stay unset or `false` | Neither on Azure | No | Do not set | `false` | Docker entrypoint only. Zip deploy does not use it. Do not migrate on boot. |

### Tuning variables (optional, both apps, non-secret, App Settings)

Leave these unset to use the defaults in `src/config/env.ts`.

| Name | Default | Description |
|---|---|---|
| `MATCHING_RADIUS_METERS` | `5000` | Initial match radius. |
| `MATCH_RADIUS_EXPANSION_STEP_METERS` | `1000` | Radius growth per attempt. |
| `MATCH_MAX_RADIUS_METERS` | `10000` | Radius cap. Must be at least the initial radius. |
| `MATCHING_WEIGHT_ETA` | `0.4` | Standard ranking weight. |
| `MATCHING_WEIGHT_DISTANCE` | `0.2` | Standard ranking weight. |
| `MATCHING_WEIGHT_ELIGIBILITY` | `0.15` | Standard ranking weight. |
| `MATCHING_WEIGHT_AVAILABILITY` | `0.15` | Standard ranking weight. |
| `MATCHING_WEIGHT_QUALITY` | `0.1` | Standard ranking weight. |
| `MATCHING_WEIGHT_FRESHNESS` | `0` | Standard ranking weight. |
| `MATCHING_ALLOW_HAVERSINE_ETA_FALLBACK` | `true` | Allow haversine ETA when Routes API fails. |
| `DISPATCH_OFFER_TIMEOUT_SECONDS` | `30` | Immediate offer TTL. |
| `DISPATCH_MAX_RETRIES` | `5` | Dispatch retries. |
| `DISPATCH_SEARCH_TIMEOUT_SECONDS` | `180` | Search wall clock before no pilot found. |
| `DISPATCH_RETRY_DELAY_SECONDS` | `5` | Delay between retries. |
| `DISPATCH_RECOVERY_STALE_SECONDS` | `20` | Stuck-search recovery age. |
| `LOCATION_FRESH_SECONDS` | `15` | Fresh GPS window. Must be ≤ degraded. |
| `LOCATION_DEGRADED_SECONDS` | `30` | Degraded GPS window. Must be ≤ stale. |
| `LOCATION_STALE_SECONDS` | `120` | GPS older than this is excluded. |
| `LOCATION_MATCH_ALLOW_DEGRADED` | `true` | Allow degraded GPS in matching. |
| `LOCATION_MAX_ACCURACY_METERS` | `1000` | Reject poor accuracy. |
| `LOCATION_MAX_SPEED_MPS` | `55` | Reject impossible speed. |
| `LOCATION_MAX_FIX_AGE_MS` | `120000` | Maximum fix age. |
| `SILVER_MIN_AGE_YEARS` | `60` | Silver eligibility age. |
| `SILVER_DISCOUNT_PERCENT` | `10` | Silver fare discount. |
| `SILVER_MATCHING_WEIGHT_ETA` | `0.5` | Silver ranking weight. |
| `SILVER_MATCHING_WEIGHT_DISTANCE` | `0.2` | Silver ranking weight. |
| `SILVER_MATCHING_WEIGHT_AVAILABILITY` | `0.15` | Silver ranking weight. |
| `SILVER_MATCHING_WEIGHT_QUALITY` | `0.1` | Silver ranking weight. |
| `SILVER_MATCHING_WEIGHT_FRESHNESS` | `0.05` | Silver ranking weight. |
| `SILVER_MATCHING_RADIUS_MULTIPLIER` | `1.2` | Silver radius multiplier. |
| `SILVER_DISPATCH_RETRY_BONUS` | `2` | Extra Silver retries. |
| `SILVER_SEARCH_TIMEOUT_BONUS_SECONDS` | `60` | Extra Silver search time. |
| `DEFAULT_COMMISSION_PERCENT` | `20` | Default commission. |
| `FARE_QUOTE_TTL_SECONDS` | `300` | Immediate quote lock. |
| `SCHEDULE_FARE_QUOTE_TTL_SECONDS` | `900` | Scheduled quote lock. |
| `SCHEDULE_ENABLED` | `true` | Scheduled rides master switch. |
| `SCHEDULE_MIN_LEAD_MINUTES` | `30` | Minimum lead time. |
| `SCHEDULE_MAX_HOURS_AHEAD` | `24` | Maximum schedule horizon. |
| `SCHEDULE_DISPATCH_LEAD_MINUTES` | `15` | When dispatch starts before pickup. |
| `SCHEDULE_OFFER_TIMEOUT_SECONDS` | `90` | Scheduled offer TTL. |
| `SCHEDULE_ARRIVAL_BUFFER_MINUTES` | `5` | Arrive-by buffer. |
| `SCHEDULE_FREE_CANCEL_MINUTES` | `60` | Free cancellation window. |
| `SCHEDULE_PILOT_PREP_MINUTES` | `15` | Pilot conflict buffer. |
| `SCHEDULE_REMINDER_MINUTES` | `60,30,15` | Reminder offsets. |
| `SCHEDULE_MAX_RESCHEDULES` | `3` | Reschedule cap. |
| `SCHEDULE_RESCHEDULE_CUTOFF_MINUTES` | `30` | Reschedule cutoff. |
| `SCHEDULE_LATE_CANCEL_FEE` | `50` | Late cancel fee in INR. `0` disables. |
| `SURGE_PRICING_ENABLED` | `true` | Surge master switch. Policies still required. |
| `SURGE_RECALC_INTERVAL_MS` | `30000` | Surge recalc job interval. |
| `SURGE_SNAPSHOT_INTERVAL_SECONDS` | `60` | Surge snapshot interval. |
| `SURGE_QUOTE_EXPIRY_INTERVAL_MS` | `60000` | Quote expiry sweep. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | API rate-limit window. |
| `RATE_LIMIT_MAX` | `100` | API requests per window. |
| `OTP_RATE_LIMIT_MAX` | `5` | OTP route limit. |
| `SOCKET_PING_INTERVAL` | `25000` | Socket.IO ping interval on the API. |
| `SOCKET_PING_TIMEOUT` | `20000` | Socket.IO ping timeout on the API. |
| `SAFETY_OPERATOR_ASSIGNMENT_TIMEOUT_SECONDS` | `60` | Assistance assignment timeout. |
| `SAFETY_ASSISTANCE_QUEUE_WHEN_BUSY` | `true` | Queue assistance when operators are busy. |
| `SAFETY_ASSISTANCE_SLA_WARN_SECONDS` | `30` | Assistance wait warning. |
| `SAFETY_ASSISTANCE_SLA_ALERT_SECONDS` | `60` | Assistance wait alert. |
| `SAFETY_ASSISTANCE_SLA_SUPERVISOR_SECONDS` | `120` | Assistance supervisor threshold. |
| `SOS_OFFER_TIMEOUT_SECONDS` | `18` | SOS offer TTL. |
| `SOS_OFFER_BATCH_SIZE` | `3` | SOS offer batch. |
| `SOS_WEIGHT_ETA` | `0.45` | SOS ranking weight. |
| `SOS_WEIGHT_DISTANCE` | `0.25` | SOS ranking weight. |
| `SOS_WEIGHT_AVAILABILITY` | `0.15` | SOS ranking weight. |
| `SOS_WEIGHT_QUALITY` | `0.15` | SOS ranking weight. |
| `SOS_BASE_REWARD_INR` | `100` | SOS base reward. |
| `SOS_ADDITIONAL_REWARD_INR` | `50` | SOS extra reward. |
| `SOS_MAX_REWARD_INR` | `250` | SOS reward cap. |
| `SOS_COOLDOWN_MINUTES` | `60` | SOS cooldown. |
| `SOS_MAX_EMERGENCY_CONTACTS` | `5` | Contact cap. |
| `SOS_LOCATION_SHARE_TTL_MINUTES` | `120` | Live-share TTL. |
| `SOS_STALE_LOCATION_SECONDS` | `90` | Stale SOS location. |
| `SOS_ALLOW_UNVERIFIED_LIVE_LINK` | `false` | Allow unverified live links. |
| `SOS_PUBLIC_SHARE_BASE_URL` | Empty | Public share origin. Falls back to `API_BASE_URL`. |
| `HEATMAP_ENABLED` | `true` | Heatmap master switch. |
| `HEATMAP_DEFAULT_CITY_ID` | `hyderabad` | Default heatmap city. |
| `HEATMAP_DEFAULT_RESOLUTION` | `8` | H3 resolution, 8 or 9. |
| `HEATMAP_DEMAND_WINDOW_SECONDS` | `300` | Demand window. |
| `HEATMAP_PILOT_FRESHNESS_SECONDS` | `60` | Pilot freshness for heatmap. |
| `HEATMAP_BROADCAST_INTERVAL_MS` | `5000` | Broadcast interval. |
| `HEATMAP_AGGREGATION_INTERVAL_MS` | `15000` | Aggregation interval. |
| `HEATMAP_SNAPSHOT_INTERVAL_SECONDS` | `60` | Snapshot interval. |

## Platform settings the workflows write

| Name | App | Value | Why |
|---|---|---|---|
| `SCM_DO_BUILD_DURING_DEPLOYMENT` | Both | `false` | The zip already contains `node_modules` and the generated Prisma Client. Oryx must not rebuild it. |
| `ENABLE_ORYX_BUILD` | Both | `false` | Same as above. |
| `APP_ROLE` | api / worker | `api` or `worker` | Entrypoint guard. |
| `DEPLOYMENT_VERSION` | Both | Commit SHA | Health and logs. |

Do not set `WEBSITES_PORT`. Azure sets `PORT`, and both processes bind to it.

`APPLICATIONINSIGHTS_CONNECTION_STRING` is not read by application code. Add it in the Portal if you want the Azure agent to collect logs.

## Not application settings

`REDIS_PORT` appears in `.env.example` and is not read. Put the port in `REDIS_URL`.

`GITHUB_SHA` is a GitHub Actions variable. The running app reads `DEPLOYMENT_VERSION`.
