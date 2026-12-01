# FLYT Production Backup and Recovery

## Azure PostgreSQL (`flyt-prod-postgres`)

### Backup configuration

Azure Database for PostgreSQL Flexible Server provides automated backups:

- **Automated backups** — enabled by default on Flexible Server.
- **Retention** — configure in Azure Portal (typically 7–35 days depending on tier). Set retention to meet business RPO.
- **Geo-redundant backup** — enable if cross-region recovery is required (tier-dependent).
- **Point-in-time restore (PITR)** — restore to a new server at a timestamp within the retention window.

Document the actual retention setting after checking:

Portal → `flyt-prod-postgres` → Settings → Backup and restore.

### Before risky migrations

1. Note current UTC time (PITR marker).
2. Optionally create an on-demand backup / export if available on your tier.
3. Ensure no overlapping migrate workflows (concurrency group enforced).
4. Prefer expand/contract migrations over DROP COLUMN in the same release.

### Restore procedure (high level)

1. Portal → Flexible Server → **Restore** → Point-in-time → new server name.
2. Update private DNS / VNet rules for the restored server if needed.
3. Point a **staging** App Service slot or temporary app at the restored `DATABASE_URL` first.
4. Validate schema (`prisma migrate status`) and smoke reads.
5. Only after validation, cut production `DATABASE_URL` / DNS (maintenance window).
6. Redeploy API + worker if connection strings change.
7. **Do not** automatically delete the old primary until business confirms.

This document does **not** authorize automated restore scripts against production.

## Prisma migration recovery

- Failed `migrate deploy`: inspect Azure/Postgres logs and Prisma error code.
- Do not manually insert rows into `_prisma_migrations` unless following Prisma’s recovery docs for a known failed migration.
- If schema is partially applied and unknown: prefer PITR to pre-migrate timestamp, fix migration SQL on a branch, re-run.

## API rollback

1. Azure Portal / GitHub: redeploy previous known-good artifact to `flyt-api` (or swap deployment slot if configured).
2. Confirm startup command remains `node dist/server.js`.
3. Verify `/health/ready`.
4. If rollback is due to schema incompatibility, schema may need PITR or a forward fix migration — rolling back code alone is insufficient when columns were dropped.

## Worker rollback

1. Redeploy previous artifact to `flyt-worker`.
2. Startup must remain `node dist/workers/index.js` with `APP_ROLE=worker`.
3. Verify `/health` shows `initialized` + Redis/DB checks.
4. Inspect BullMQ failed counts via API `/health` queue section or Redis tooling.

## Queue compatibility

- BullMQ job payloads must remain backward compatible across deploys when possible.
- Changing queue **names** or `BULLMQ_PREFIX` isolates old jobs — coordinate API+worker cutover.
- Delayed scheduled-dispatch jobs use stable jobIds (`scheduled-dispatch__{rideId}`) — preserve naming.

## Database schema compatibility

Prefer:

1. Add nullable columns / new tables  
2. Deploy code that reads/writes both old and new  
3. Backfill  
4. Switch reads  
5. Drop old columns in a later release  

## Redis

Redis is **not** a durable system of record. After Redis flush:

- Worker startup recovery re-queues due scheduled / stuck immediate dispatches.
- Repeatable jobs are re-ensured on worker boot.
- Active Socket.IO rooms reconnect from clients.
