/**
 * Azure Blob containers for FLYT. All containers are PRIVATE (no anonymous access).
 * Create them once in Azure (see docs/AZURE_BLOB_STORAGE.md) or let the API create
 * them on first use via `ensureContainers` (requires Storage Blob Data Contributor).
 */
export const STORAGE_CONTAINERS = {
  CUSTOMER_PROFILES: 'customer-profiles',
  PILOT_PROFILES: 'pilot-profiles',
  PILOT_KYC: 'pilot-kyc-documents',
  PILOT_VEHICLES: 'pilot-vehicles',
  CUSTOMER_DOCUMENTS: 'customer-documents',
  RIDE_ATTACHMENTS: 'ride-attachments',
  ADMIN_UPLOADS: 'admin-uploads',
} as const;

export type StorageContainerName = (typeof STORAGE_CONTAINERS)[keyof typeof STORAGE_CONTAINERS];

export const ALL_STORAGE_CONTAINERS: StorageContainerName[] = Object.values(STORAGE_CONTAINERS);

export type StoredFileCategoryValue =
  | 'CUSTOMER_PROFILE'
  | 'PILOT_PROFILE'
  | 'PILOT_KYC'
  | 'PILOT_VEHICLE'
  | 'CUSTOMER_DOCUMENT'
  | 'RIDE_ATTACHMENT'
  | 'ADMIN_UPLOAD';

export const CATEGORY_CONTAINER: Record<StoredFileCategoryValue, StorageContainerName> = {
  CUSTOMER_PROFILE: STORAGE_CONTAINERS.CUSTOMER_PROFILES,
  PILOT_PROFILE: STORAGE_CONTAINERS.PILOT_PROFILES,
  PILOT_KYC: STORAGE_CONTAINERS.PILOT_KYC,
  PILOT_VEHICLE: STORAGE_CONTAINERS.PILOT_VEHICLES,
  CUSTOMER_DOCUMENT: STORAGE_CONTAINERS.CUSTOMER_DOCUMENTS,
  RIDE_ATTACHMENT: STORAGE_CONTAINERS.RIDE_ATTACHMENTS,
  ADMIN_UPLOAD: STORAGE_CONTAINERS.ADMIN_UPLOADS,
};

/** Categories whose files are KYC/sensitive: admin-only read access, never owner-public. */
export const SENSITIVE_CATEGORIES: ReadonlySet<StoredFileCategoryValue> = new Set([
  'PILOT_KYC',
  'CUSTOMER_DOCUMENT',
]);
