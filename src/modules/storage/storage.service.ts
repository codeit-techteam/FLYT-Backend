import { randomUUID } from 'crypto';
import { DocumentStatus, DocumentType, StoredFileCategory, StoredFileOwnerType, StoredFileUploadStatus, UserType } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError } from '../../common/errors/AppError';
import type { AuthUser } from '../../common/types/express.d';
import { getStorageProvider } from '../../infrastructure/storage';
import { CATEGORY_CONTAINER, SENSITIVE_CATEGORIES, type StoredFileCategoryValue } from '../../infrastructure/storage/containers';
import {
  MIME_EXT,
  assertBytesMatchMime,
  assertDeclaredMimeAllowed,
  ruleForCategory,
  sanitizeOriginalFileName,
  sha256Hex,
} from '../../infrastructure/storage/file-validation';
import { writeAudit } from '../audit/audit.service';

export type Actor = { user: AuthUser; ip?: string | null };

const PILOT_KYC_TYPES: Record<string, DocumentType> = {
  DRIVING_LICENSE: DocumentType.DRIVING_LICENSE,
  DRIVING_LICENSE_BACK: DocumentType.DRIVING_LICENSE,
  AADHAAR: DocumentType.AADHAAR,
  PAN: DocumentType.PAN,
  VEHICLE_RC: DocumentType.VEHICLE_RC,
  VEHICLE_INSURANCE: DocumentType.VEHICLE_INSURANCE,
  VEHICLE_PERMIT: DocumentType.VEHICLE_PERMIT,
  PROFILE_PHOTO: DocumentType.PROFILE_PHOTO,
  IDENTITY_KYC: DocumentType.AADHAAR,
  REGISTRATION_CERTIFICATE: DocumentType.VEHICLE_RC,
  COMMERCIAL_PERMIT: DocumentType.VEHICLE_PERMIT,
  VEHICLE_INSURANCE_DOC: DocumentType.VEHICLE_INSURANCE,
  FITNESS_CERTIFICATE: DocumentType.OTHER,
  OWNERSHIP_AUTHORISATION: DocumentType.OTHER,
  OTHER: DocumentType.OTHER,
};
const VEHICLE_PHOTO_TYPES = new Set(['VEHICLE_FRONT', 'VEHICLE_REAR', 'VEHICLE_SIDE', 'VEHICLE_PLATE', 'VEHICLE_INTERIOR', 'OTHER_PHOTO']);

export function publicFileDto(file: {
  id: string; ownerId: string; ownerType: StoredFileOwnerType; category: StoredFileCategory;
  documentType: string | null; containerName: string; originalFileName: string; mimeType: string;
  fileSize: bigint | null; checksum: string | null; uploadStatus: StoredFileUploadStatus;
  verificationStatus: DocumentStatus | null; uploadedAt: Date | null; verifiedAt: Date | null;
  verifiedBy: string | null; rejectionReason: string | null; expiresAt: Date | null; createdAt: Date; updatedAt: Date;
}) {
  // Deliberately excludes blobName / container internals beyond what clients need for display.
  return {
    id: file.id,
    ownerId: file.ownerId,
    ownerType: file.ownerType,
    category: file.category,
    documentType: file.documentType,
    originalFileName: file.originalFileName,
    mimeType: file.mimeType,
    fileSize: file.fileSize != null ? Number(file.fileSize) : null,
    checksum: file.checksum,
    uploadStatus: file.uploadStatus,
    verificationStatus: file.verificationStatus,
    uploadedAt: file.uploadedAt?.toISOString() ?? null,
    verifiedAt: file.verifiedAt?.toISOString() ?? null,
    verifiedBy: file.verifiedBy,
    rejectionReason: file.rejectionReason,
    expiresAt: file.expiresAt?.toISOString() ?? null,
    createdAt: file.createdAt.toISOString(),
    updatedAt: file.updatedAt.toISOString(),
  };
}

function resolveOwner(actor: AuthUser, input: { category: StoredFileCategoryValue; documentType?: string; ownerId?: string }): { ownerId: string; ownerType: StoredFileOwnerType } {
  if (actor.userType === UserType.CUSTOMER) {
    if (!actor.customerId) throw AppError.forbidden('Customer profile not found');
    if (input.category !== 'CUSTOMER_PROFILE' && input.category !== 'CUSTOMER_DOCUMENT') {
      throw AppError.forbidden('Customers may only upload profile or customer documents');
    }
    return { ownerId: actor.customerId, ownerType: StoredFileOwnerType.CUSTOMER };
  }
  if (actor.userType === UserType.PILOT) {
    if (!actor.pilotId) throw AppError.forbidden('Pilot profile not found');
    if (!['PILOT_PROFILE', 'PILOT_KYC', 'PILOT_VEHICLE'].includes(input.category)) {
      throw AppError.forbidden('Pilots may only upload profile, KYC or vehicle files');
    }
    return { ownerId: actor.pilotId, ownerType: StoredFileOwnerType.PILOT };
  }
  if (actor.userType === UserType.ADMIN) {
    if (input.category !== 'ADMIN_UPLOAD' && !input.ownerId) {
      throw AppError.forbidden('Admin uploads require an explicit owner or ADMIN_UPLOAD category');
    }
    // Admins uploading on behalf of an owner must use the admin pilot/customer endpoints;
    // the generic endpoint only creates ADMIN_UPLOAD files owned by the admin user.
    return { ownerId: actor.id, ownerType: StoredFileOwnerType.ADMIN };
  }
  throw AppError.forbidden();
}

function blobPathFor(ownerType: StoredFileOwnerType, ownerId: string, category: StoredFileCategoryValue, documentType: string | undefined, ext: string): string {
  const uuid = randomUUID();
  if (ownerType === StoredFileOwnerType.CUSTOMER) return `customers/${ownerId}/profile/${uuid}.${ext}`;
  if (ownerType === StoredFileOwnerType.PILOT) {
    if (category === 'PILOT_KYC') return `pilots/${ownerId}/kyc/${(documentType ?? 'OTHER').toLowerCase()}/${uuid}.${ext}`;
    if (category === 'PILOT_VEHICLE') return `pilots/${ownerId}/vehicle/${uuid}.${ext}`;
    return `pilots/${ownerId}/profile/${uuid}.${ext}`;
  }
  return `admin/${ownerId}/${uuid}.${ext}`;
}

function assertDocumentType(category: StoredFileCategoryValue, documentType?: string): string | undefined {
  if (category === 'PILOT_KYC') {
    const key = (documentType ?? '').toUpperCase();
    if (!PILOT_KYC_TYPES[key]) throw AppError.validation(`documentType is required for KYC and must be one of: ${Object.keys(PILOT_KYC_TYPES).join(', ')}`);
    return key;
  }
  if (category === 'PILOT_VEHICLE' && documentType) {
    const key = documentType.toUpperCase();
    if (!VEHICLE_PHOTO_TYPES.has(key)) throw AppError.validation(`documentType must be one of: ${[...VEHICLE_PHOTO_TYPES].join(', ')}`);
    return key;
  }
  return documentType?.toUpperCase().slice(0, 64);
}

export class StorageService {
  async createUploadAuthorization(actor: Actor, input: { category: StoredFileCategoryValue; documentType?: string; fileName: string; mimeType: string; fileSize?: number; expiresAt?: string }) {
    const { user } = actor;
    const { ownerId, ownerType } = resolveOwner(user, input);
    const documentType = assertDocumentType(input.category, input.documentType);
    const rule = assertDeclaredMimeAllowed(input.category, input.mimeType, env().STORAGE_MAX_FILE_BYTES);
    if (input.fileSize != null && input.fileSize > rule.maxBytes) {
      throw AppError.badRequest(`File is too large (max ${Math.round(rule.maxBytes / (1024 * 1024))} MB for this category)`);
    }
    const mime = input.mimeType.toLowerCase().split(';')[0]!.trim();
    const ext = MIME_EXT[mime]!;
    const container = CATEGORY_CONTAINER[input.category];
    const blobName = blobPathFor(ownerType, ownerId, input.category, documentType, ext);
    const provider = getStorageProvider();
    await provider.ensureContainers([container]);

    const file = await prisma.storedFile.create({
      data: {
        ownerId, ownerType, category: input.category as StoredFileCategory, documentType: documentType ?? null,
        storageProvider: provider.name === 'azure-blob' ? 'AZURE_BLOB' : provider.name.toUpperCase(),
        containerName: container, blobName,
        originalFileName: sanitizeOriginalFileName(input.fileName, ext),
        mimeType: mime, fileSize: input.fileSize != null ? BigInt(input.fileSize) : null,
        uploadStatus: StoredFileUploadStatus.PENDING_UPLOAD,
        verificationStatus: DocumentStatus.PENDING,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      },
    });

    const presigned = await provider.createPresignedUpload({
      key: `${container}/${blobName}`, contentType: mime, expiresInSeconds: env().AZURE_STORAGE_UPLOAD_SAS_EXPIRY_SECONDS,
    });

    await writeAudit({ actorId: user.id, action: 'STORAGE_UPLOAD_AUTHORIZED', entityType: 'StoredFile', entityId: file.id, ipAddress: actor.ip ?? null, metadata: { category: input.category, documentType: documentType ?? null, ownerType, ownerId } });
    // Never log or persist the SAS URL.
    return {
      file: publicFileDto(file),
      upload: { url: presigned.uploadUrl, method: presigned.method ?? 'PUT', headers: presigned.headers ?? { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': mime }, expiresAt: presigned.expiresAt.toISOString() },
    };
  }

  async completeUpload(actor: Actor, fileId: string, input: { checksum?: string; fileSize?: number }) {
    const file = await prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!file) throw AppError.notFound('File not found');
    this.assertCanAccess(actor.user, file, 'write');

    // Idempotency / replay protection: completing an already-completed file returns it unchanged.
    if (file.uploadStatus !== StoredFileUploadStatus.PENDING_UPLOAD) {
      return { file: publicFileDto(file), pilotDocumentId: await this.pilotDocumentIdFor(file.id), idempotentReplay: true };
    }

    const provider = getStorageProvider();
    const key = `${file.containerName}/${file.blobName}`;
    const head = await provider.headObject(key);
    if (!head.exists) throw AppError.badRequest('Uploaded file was not found in storage. Upload it first, then complete.');
    const rule = ruleForCategory(file.category as StoredFileCategoryValue, env().STORAGE_MAX_FILE_BYTES);
    const actualSize = head.contentLength ?? input.fileSize;
    if (actualSize != null && actualSize > rule.maxBytes) {
      await provider.deleteObject(key).catch(() => undefined);
      await prisma.storedFile.update({ where: { id: file.id }, data: { uploadStatus: StoredFileUploadStatus.REJECTED, rejectionReason: 'File exceeds size limit' } });
      throw AppError.badRequest(`Uploaded file exceeds the size limit for this category`);
    }
    if (head.contentType && !rule.allowedMimeTypes.includes(head.contentType.toLowerCase().split(';')[0]!.trim())) {
      await provider.deleteObject(key).catch(() => undefined);
      throw AppError.badRequest('Uploaded file type is not allowed for this category');
    }

    // Verify real bytes (signature + checksum). Small enough (<=25MB cap) to inspect server-side.
    let checksum = head.checksumSha256 ?? null;
    const bytes = await provider.getObjectBytes(key);
    if (bytes) {
      assertBytesMatchMime(bytes, file.mimeType);
      checksum = sha256Hex(bytes);
      if (input.checksum && input.checksum.toLowerCase() !== checksum) throw AppError.badRequest('Checksum mismatch — file may be corrupted, please re-upload');
      if (bytes.length > rule.maxBytes) throw AppError.badRequest('Uploaded file exceeds the size limit for this category');
    }

    const isKyc = SENSITIVE_CATEGORIES.has(file.category as StoredFileCategoryValue);
    // No malware scanner is wired yet: sensitive files stay PENDING_SCAN/PENDING_REVIEW and are
    // never auto-verified. Profile/vehicle images go straight to PENDING_REVIEW as well — an
    // upload alone never marks anything VERIFIED/APPROVED.
    const nextStatus = isKyc ? StoredFileUploadStatus.PENDING_SCAN : StoredFileUploadStatus.PENDING_REVIEW;

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.storedFile.update({
        where: { id: file.id },
        data: {
          uploadStatus: nextStatus, verificationStatus: DocumentStatus.PENDING,
          fileSize: actualSize != null ? BigInt(actualSize) : file.fileSize,
          checksum, uploadedAt: new Date(),
        },
      });
      let pilotDocumentId: string | null = null;
      if (file.ownerType === StoredFileOwnerType.PILOT && (file.category === StoredFileCategory.PILOT_KYC || file.category === StoredFileCategory.PILOT_PROFILE)) {
        const docType = file.category === StoredFileCategory.PILOT_PROFILE ? DocumentType.PROFILE_PHOTO : PILOT_KYC_TYPES[file.documentType ?? 'OTHER'] ?? DocumentType.OTHER;
        const doc = await tx.pilotDocument.create({
          data: { pilotId: file.ownerId, type: docType, storedFileId: file.id, storageKey: key, fileName: file.originalFileName, mimeType: file.mimeType, status: DocumentStatus.PENDING, expiresAt: file.expiresAt },
        });
        pilotDocumentId = doc.id;
        if (file.category === StoredFileCategory.PILOT_PROFILE) {
          await tx.pilot.update({ where: { id: file.ownerId }, data: { avatarUrl: key } });
        }
      }
      if (file.ownerType === StoredFileOwnerType.CUSTOMER && file.category === StoredFileCategory.CUSTOMER_PROFILE) {
        await tx.customer.update({ where: { id: file.ownerId }, data: { avatarUrl: key } });
      }
      return { next, pilotDocumentId };
    });

    await writeAudit({ actorId: actor.user.id, action: 'STORAGE_UPLOAD_COMPLETED', entityType: 'StoredFile', entityId: file.id, ipAddress: actor.ip ?? null, metadata: { category: file.category, uploadStatus: nextStatus, pilotDocumentId: updated.pilotDocumentId } });
    return { file: publicFileDto(updated.next), pilotDocumentId: updated.pilotDocumentId, idempotentReplay: false };
  }

  private async pilotDocumentIdFor(storedFileId: string): Promise<string | null> {
    const doc = await prisma.pilotDocument.findUnique({ where: { storedFileId }, select: { id: true } });
    return doc?.id ?? null;
  }

  assertCanAccess(user: AuthUser, file: { ownerId: string; ownerType: StoredFileOwnerType; category: StoredFileCategory }, mode: 'read' | 'write'): void {
    if (user.userType === UserType.ADMIN) {
      if (mode === 'write' && SENSITIVE_CATEGORIES.has(file.category as StoredFileCategoryValue)) {
        // Admins review KYC; they do not overwrite owner files through owner endpoints.
        // (access endpoint separately enforces pilots:read / customers:read permissions)
      }
      return;
    }
    const ownerId = user.userType === UserType.CUSTOMER ? user.customerId : user.userType === UserType.PILOT ? user.pilotId : null;
    const expectedType = user.userType === UserType.CUSTOMER ? StoredFileOwnerType.CUSTOMER : StoredFileOwnerType.PILOT;
    if (!ownerId || file.ownerId !== ownerId || file.ownerType !== expectedType) {
      throw AppError.forbidden('You do not have access to this file');
    }
    if (mode === 'read' && SENSITIVE_CATEGORIES.has(file.category as StoredFileCategoryValue) && user.userType === UserType.CUSTOMER) {
      // Customers may read their own documents; pilots may read their own KYC status/files.
      // Cross-owner access is already blocked above.
    }
  }

  async getFile(actor: Actor, fileId: string) {
    const file = await prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!file || file.uploadStatus === StoredFileUploadStatus.DELETED) throw AppError.notFound('File not found');
    this.assertCanAccess(actor.user, file, 'read');
    return { file: publicFileDto(file), pilotDocumentId: await this.pilotDocumentIdFor(file.id) };
  }

  async createAccessUrl(actor: Actor, fileId: string, purpose: 'view' | 'download' = 'view') {
    const file = await prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!file || file.uploadStatus === StoredFileUploadStatus.DELETED) throw AppError.notFound('File not found');
    if (file.uploadStatus === StoredFileUploadStatus.PENDING_UPLOAD) throw AppError.badRequest('File has not been uploaded yet');
    this.assertCanAccess(actor.user, file, 'read');
    if (actor.user.userType === UserType.ADMIN) {
      const perms = actor.user.permissions ?? [];
      const isSuper = actor.user.roles?.some((r) => ['super_admin', 'admin'].includes(r));
      const needed = file.ownerType === StoredFileOwnerType.PILOT ? 'pilots:read' : file.ownerType === StoredFileOwnerType.CUSTOMER ? 'customers:read' : 'dashboard:read';
      if (!isSuper && perms.length > 0 && !perms.includes(needed)) throw AppError.forbidden(`Missing required permission: ${needed}`);
    }
    const url = await getStorageProvider().createPresignedDownload(`${file.containerName}/${file.blobName}`, env().AZURE_STORAGE_READ_SAS_EXPIRY_SECONDS);
    await writeAudit({ actorId: actor.user.id, action: purpose === 'download' ? 'STORAGE_FILE_DOWNLOAD_ACCESS' : 'STORAGE_FILE_VIEW_ACCESS', entityType: 'StoredFile', entityId: file.id, ipAddress: actor.ip ?? null, metadata: { category: file.category, ownerType: file.ownerType, ownerId: file.ownerId } });
    return { url, expiresInSeconds: env().AZURE_STORAGE_READ_SAS_EXPIRY_SECONDS, mimeType: file.mimeType, fileName: file.originalFileName };
  }

  async deleteFile(actor: Actor, fileId: string) {
    const file = await prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!file || file.uploadStatus === StoredFileUploadStatus.DELETED) throw AppError.notFound('File not found');
    this.assertCanAccess(actor.user, file, 'write');
    if (SENSITIVE_CATEGORIES.has(file.category as StoredFileCategoryValue) && file.verificationStatus === DocumentStatus.APPROVED) {
      throw AppError.forbidden('Verified KYC documents cannot be deleted by the owner. Contact support / an authorised admin.');
    }
    await prisma.storedFile.update({ where: { id: file.id }, data: { uploadStatus: StoredFileUploadStatus.DELETED, deletedAt: new Date() } });
    await getStorageProvider().deleteObject(`${file.containerName}/${file.blobName}`).catch((err) => logger.warn({ err, fileId }, 'blob_delete_failed_after_soft_delete'));
    await writeAudit({ actorId: actor.user.id, action: 'STORAGE_FILE_DELETED', entityType: 'StoredFile', entityId: file.id, ipAddress: actor.ip ?? null, metadata: { category: file.category } });
    return { deleted: true, id: file.id };
  }

  async listMyPilotDocuments(pilotId: string) {
    const [docs, files] = await Promise.all([
      prisma.pilotDocument.findMany({ where: { pilotId }, orderBy: { createdAt: 'desc' }, include: { storedFile: true } }),
      prisma.storedFile.findMany({ where: { ownerType: StoredFileOwnerType.PILOT, ownerId: pilotId, category: StoredFileCategory.PILOT_VEHICLE, uploadStatus: { not: StoredFileUploadStatus.DELETED } }, orderBy: { createdAt: 'desc' } }),
    ]);
    return {
      documents: docs.map((d) => ({
        id: d.id, storedFileId: d.storedFileId, type: d.type, status: d.status, fileName: d.fileName, mimeType: d.mimeType,
        expiresAt: d.expiresAt?.toISOString() ?? null, reviewedAt: d.reviewedAt?.toISOString() ?? null,
        rejectionReason: d.rejectionReason, uploadedAt: d.createdAt.toISOString(),
        uploadStatus: d.storedFile?.uploadStatus ?? null, fileSize: d.storedFile?.fileSize != null ? Number(d.storedFile.fileSize) : null,
      })),
      vehiclePhotos: files.map((f) => publicFileDto(f)),
    };
  }

  /** Server-side upload for legacy base64/binary endpoints, now backed by Azure/dev storage. */
  async storeBytesDirect(input: { ownerId: string; ownerType: StoredFileOwnerType; category: StoredFileCategoryValue; documentType?: string; buffer: Buffer; mimeType: string; fileName?: string }) {
    const documentType = assertDocumentType(input.category, input.documentType);
    const rule = assertDeclaredMimeAllowed(input.category, input.mimeType, env().STORAGE_MAX_FILE_BYTES);
    if (input.buffer.length > rule.maxBytes) throw AppError.badRequest('File exceeds the size limit for this category');
    const sniffed = assertBytesMatchMime(input.buffer, input.mimeType);
    const ext = MIME_EXT[sniffed]!;
    const container = CATEGORY_CONTAINER[input.category];
    const blobName = blobPathFor(input.ownerType, input.ownerId, input.category, documentType, ext);
    const provider = getStorageProvider();
    await provider.ensureContainers([container]);
    await provider.putObject(`${container}/${blobName}`, input.buffer, sniffed);
    const file = await prisma.storedFile.create({
      data: {
        ownerId: input.ownerId, ownerType: input.ownerType, category: input.category as StoredFileCategory, documentType: documentType ?? null,
        storageProvider: provider.name === 'azure-blob' ? 'AZURE_BLOB' : provider.name.toUpperCase(),
        containerName: container, blobName, originalFileName: sanitizeOriginalFileName(input.fileName, ext),
        mimeType: sniffed, fileSize: BigInt(input.buffer.length), checksum: sha256Hex(input.buffer),
        uploadStatus: StoredFileUploadStatus.PENDING_REVIEW, verificationStatus: DocumentStatus.PENDING, uploadedAt: new Date(),
      },
    });
    return file;
  }

  /** Remove blobs for upload authorisations that were never completed. Blob deletion only for PENDING_UPLOAD rows. */
  async cleanupAbandonedUploads(): Promise<{ checked: number; deleted: number }> {
    const ttlHours = env().STORAGE_ABANDONED_UPLOAD_TTL_HOURS;
    const cutoff = new Date(Date.now() - ttlHours * 3600_000);
    const stale = await prisma.storedFile.findMany({ where: { uploadStatus: StoredFileUploadStatus.PENDING_UPLOAD, createdAt: { lt: cutoff } }, take: 200 });
    let deleted = 0;
    for (const file of stale) {
      // Orphan guard: PilotDocument links are only created on completion, so PENDING_UPLOAD rows are unreferenced by definition.
      await getStorageProvider().deleteObject(`${file.containerName}/${file.blobName}`).catch(() => undefined);
      await prisma.storedFile.update({ where: { id: file.id }, data: { uploadStatus: StoredFileUploadStatus.DELETED, deletedAt: new Date() } });
      deleted += 1;
    }
    if (deleted) logger.info({ deleted }, 'storage_abandoned_uploads_cleaned');
    return { checked: stale.length, deleted };
  }
}

export const storageService = new StorageService();
