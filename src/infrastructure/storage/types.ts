export interface PresignUploadInput {
  /** Container-qualified key: `{container}/{blobName}` (Azure) — legacy callers may pass a bare key. */
  key: string;
  contentType: string;
  expiresInSeconds?: number;
}

export interface PresignResult {
  uploadUrl: string;
  key: string;
  expiresAt: Date;
  /** HTTP method the client must use for the direct upload. */
  method?: 'PUT';
  /** Headers the client must send verbatim with the direct upload (e.g. x-ms-blob-type). */
  headers?: Record<string, string>;
}

export interface BlobHead {
  exists: boolean;
  contentLength?: number;
  contentType?: string;
  /** Lower-case hex SHA-256 when the provider stored it as metadata, else undefined. */
  checksumSha256?: string;
}

export interface StorageProvider {
  readonly name: string;
  createPresignedUpload(input: PresignUploadInput): Promise<PresignResult>;
  createPresignedDownload(key: string, expiresInSeconds?: number): Promise<string>;
  deleteObject(key: string): Promise<void>;
  /** Verify a blob exists and read its real properties (size / content-type). */
  headObject(key: string): Promise<BlobHead>;
  /** Download bytes server-side (validation / legacy streaming). Never expose to clients directly. */
  getObjectBytes(key: string): Promise<Buffer | null>;
  /** Server-side upload (legacy base64/binary endpoints migrated onto the same provider). */
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Create containers if missing (private access only). Idempotent. */
  ensureContainers(containerNames: string[]): Promise<void>;
  /** Read-only reachability/auth check for /health. Must never create or mutate anything. */
  checkHealth(): Promise<StorageHealthResult>;
}

export interface StorageHealthResult {
  ok: boolean;
  /**
   * Short machine-readable failure detail (`ErrorName:code`), e.g.
   * `RestError:403`. Never contains credentials, tokens or SAS material.
   */
  error?: string;
}

/** Split a container-qualified key into container + blob name. Bare keys use `defaultContainer`. */
export function splitStorageKey(
  key: string,
  defaultContainer: string,
): { container: string; blobName: string } {
  const clean = key.replace(/^\/+/, '');
  const idx = clean.indexOf('/');
  if (idx <= 0) return { container: defaultContainer, blobName: clean };
  return { container: clean.slice(0, idx), blobName: clean.slice(idx + 1) };
}
