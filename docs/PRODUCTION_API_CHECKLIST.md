# Production API Checklist

## Environment

- [ ] `NODE_ENV=production`
- [ ] `PORT` / reverse proxy TLS
- [ ] `DATABASE_URL` + `DIRECT_URL` (migrations)
- [ ] `REDIS_URL` (+ password)
- [ ] `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` (≥32 chars, unique)
- [ ] `CORS_ORIGINS` exact app origins (no `*`)
- [ ] `OTP_PROVIDER=msg91` + MSG91 keys (not development)
- [ ] `MAPS_PROVIDER=google` + key
- [ ] Razorpay live keys + webhook secret
- [ ] Voice provider production credentials
- [ ] Disable `DEV_FIXED_OTP` / never ship fixed OTP

## Apps

- [ ] Customer/Pilot: `EXPO_PUBLIC_DEMO_MODE=false`, HTTPS `EXPO_PUBLIC_API_URL`
- [ ] Admin: `NEXT_PUBLIC_DEMO_MODE=false`, HTTPS API URL
- [ ] No secrets in Expo/Next public env (only public keys)
- [ ] EAS/build profiles without demo OTP flags

## Security

- [ ] Helmet CSP in production
- [ ] Rate limits enabled
- [ ] Role checks on admin/SOS/pilot routes
- [ ] Idempotency on payments + SOS
- [ ] Webhook signature verification
- [ ] Swagger `/docs` restricted or disabled in production if desired

## Ops

- [ ] API + worker processes both running
- [ ] Health `/health` / `/ready` monitored
- [ ] Heatmap + SOS queues processed
- [ ] Log aggregation + error alerting
- [ ] Backup / migrate strategy for Postgres

## Functional smoke

- [ ] Customer OTP → quote → book → pay  
- [ ] Pilot online → offer → trip complete  
- [ ] Admin login → SOS acknowledge  
- [ ] Heatmap cells after real demand  
- [ ] Surge quote multiplier under load  
