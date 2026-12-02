# FLYT — Azure Blob Storage (production file storage)

Account: `flytproductionstorage` · Resource group: `rg-flyt-production` · Central India · StorageV2 · LRS.
All files live in **private** containers. Postgres (`stored_files`) stores metadata only — never bytes, Base64, or SAS URLs.

## Containers (private, no anonymous access)

| Container | Purpose |
|---|---|
| `customer-profiles` | Customer profile pictures |
| `pilot-profiles` | Pilot profile pictures / identity selfie |
| `pilot-kyc-documents` | DL, RC, insurance, permits (sensitive, admin-only reads) |
| `pilot-vehicles` | Vehicle photographs |
| `customer-documents` | Customer verification documents |
| `ride-attachments` | Ride-related attachments |
| `admin-uploads` | Administrative uploads |

Blob names are UUID-based, e.g. `pilots/{pilotId}/kyc/driving_license/{uuid}.pdf`. Original filenames are kept only as sanitized display metadata.

## Required Azure configuration (manual — not done by code)

1. **Managed Identity**: enable system-assigned identity on App Services `flyt-api` and `flyt-worker`.
2. **RBAC**: assign `Storage Blob Data Contributor` to each identity, scoped to the storage account (or narrower, per container). Least privilege; no account keys in production.
3. **Containers**: create the 7 containers above with private access, or let the API create them (`createIfNotExists`, private by default) under the same RBAC.
4. **Storage account**: disable public blob access (`allowBlobPublicAccess=false`), minimum TLS 1.2.
5. **App Settings** (`flyt-api`, and `flyt-worker` if it ever needs blob access):
   - `STORAGE_PROVIDER=azure`
   - `AZURE_STORAGE_ACCOUNT_NAME=flytproductionstorage`
   - Do **not** set `AZURE_STORAGE_CONNECTION_STRING` in production (the API refuses to boot with it in production).
   - Optional: `AZURE_STORAGE_UPLOAD_SAS_EXPIRY_SECONDS=600`, `AZURE_STORAGE_READ_SAS_EXPIRY_SECONDS=300`, `STORAGE_MAX_FILE_BYTES=10485760`.
6. **CORS (Blob service, narrow)**: allowed origins = Admin origin + API origin only; methods `PUT, GET, HEAD`; allowed headers `x-ms-blob-type, Content-Type`; exposed headers `ETag`; max age 600. Mobile apps upload via SAS from the device — add no wildcard origins.
7. **Local development**: either `az login` (DefaultAzureCredential picks it up) or set `AZURE_STORAGE_CONNECTION_STRING` locally only, or simply use `STORAGE_PROVIDER=development` (local disk under `uploads/.blob/`).

## Flow

Authorize (`POST /api/v1/storage/upload-authorizations`, owner/role checked) → direct PUT to blob-scoped write-only SAS (≤10 min) → `POST /api/v1/storage/uploads/:id/complete` (existence, size, content-type, magic-byte signature, SHA-256 verified; idempotent) → metadata `PENDING_SCAN` (KYC) / `PENDING_REVIEW`; **upload ≠ verified**. Reads: `GET /api/v1/storage/files/:id/access` → short-lived read SAS after owner/admin-permission check, audit-logged.

## Malware scanning (required before KYC can be considered verified)

No scanner is wired yet, so KYC stays `PENDING_SCAN`/`PENDING_REVIEW` and Admin verification is a human decision. To automate: enable Microsoft Defender for Storage (malware scanning on upload) on `flytproductionstorage`, consume scan results (Event Grid → worker), and only then transition `PENDING_SCAN → PENDING_REVIEW`. Do not auto-verify unscanned files.

## Lifecycle

- `StorageService.cleanupAbandonedUploads()` deletes blobs for `PENDING_UPLOAD` rows older than `STORAGE_ABANDONED_UPLOAD_TTL_HOURS` (default 24h) — those rows are unreferenced by definition. Schedule it from the worker; never delete blobs without checking DB references first.
- Profile replacement marks nothing automatically: the new file becomes the avatar on completion; the old StoredFile can be soft-deleted via `DELETE /api/v1/storage/files/:id` (audited).
- KYC retention: `STORAGE_KYC_RETENTION_DAYS` is intentionally unset. The business/legal team must approve a retention period before any automatic deletion is enabled. Verified KYC cannot be owner-deleted.
