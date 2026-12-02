import { Router, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { UserType } from '@prisma/client';
import { authenticate, authorize, requirePermission } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { sendSuccess } from '../../common/utils/response';
import { AppError } from '../../common/errors/AppError';
import { env } from '../../config/env';
import { storageService } from './storage.service';
import { consumeDevStorageToken } from '../../infrastructure/storage/development.storage';
import { getStorageProvider } from '../../infrastructure/storage';

const uploadLimiter = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false, message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many upload requests' } } });
const accessLimiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });

const authorizationBody = z.object({
  category: z.enum(['CUSTOMER_PROFILE', 'PILOT_PROFILE', 'PILOT_KYC', 'PILOT_VEHICLE', 'CUSTOMER_DOCUMENT', 'RIDE_ATTACHMENT', 'ADMIN_UPLOAD']),
  documentType: z.string().min(1).max(64).optional(),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(128),
  fileSize: z.number().int().positive().optional(),
  expiresAt: z.string().datetime().optional(),
}).strict();

function actor(req: Request) { return { user: req.user!, ip: req.ip ?? null }; }

export const storageRouter = Router();
storageRouter.use(authenticate);

storageRouter.post('/upload-authorizations', uploadLimiter, validateRequest({ body: authorizationBody }), async (req, res, next) => {
  try { sendSuccess(res, await storageService.createUploadAuthorization(actor(req), req.body), 201); } catch (e) { next(e); }
});

storageRouter.post('/uploads/:id/complete', uploadLimiter, validateRequest({ params: z.object({ id: z.string().uuid() }), body: z.object({ checksum: z.string().max(128).optional(), fileSize: z.number().int().positive().optional() }).strict() }), async (req, res, next) => {
  try { sendSuccess(res, await storageService.completeUpload(actor(req), req.params.id!, req.body)); } catch (e) { next(e); }
});

storageRouter.get('/files/:id', validateRequest({ params: z.object({ id: z.string().uuid() }) }), async (req, res, next) => {
  try { sendSuccess(res, await storageService.getFile(actor(req), req.params.id!)); } catch (e) { next(e); }
});

storageRouter.get('/files/:id/access', accessLimiter, validateRequest({ params: z.object({ id: z.string().uuid() }), query: z.object({ purpose: z.enum(['view', 'download']).optional() }) }), async (req, res, next) => {
  try { sendSuccess(res, await storageService.createAccessUrl(actor(req), req.params.id!, (req.query.purpose as 'view' | 'download' | undefined) ?? 'view')); } catch (e) { next(e); }
});

storageRouter.delete('/files/:id', validateRequest({ params: z.object({ id: z.string().uuid() }) }), async (req, res, next) => {
  try { sendSuccess(res, await storageService.deleteFile(actor(req), req.params.id!)); } catch (e) { next(e); }
});

// ─── Pilot self-service document list (also mounted under /pilots/me/documents via storageRouter) ───
storageRouter.get('/pilots/me/documents', authorize(UserType.PILOT), async (req, res, next) => {
  try {
    if (!req.user!.pilotId) throw AppError.forbidden();
    sendSuccess(res, await storageService.listMyPilotDocuments(req.user!.pilotId));
  } catch (e) { next(e); }
});

// Admin file lists by owner (permission-checked; no permanent URLs — use /files/:id/access per file)
storageRouter.get('/admin/pilots/:pilotId/documents', authorize(UserType.ADMIN), requirePermission('pilots:read'), validateRequest({ params: z.object({ pilotId: z.string().uuid() }) }), async (req, res, next) => {
  try { sendSuccess(res, await storageService.listMyPilotDocuments(req.params.pilotId!)); } catch (e) { next(e); }
});

storageRouter.get('/admin/customers/:customerId/media', authorize(UserType.ADMIN), requirePermission('customers:read'), validateRequest({ params: z.object({ customerId: z.string().uuid() }) }), async (req, res, next) => {
  try {
    const { prisma } = await import('../../config/database');
    const { StoredFileOwnerType, StoredFileUploadStatus } = await import('@prisma/client');
    const { publicFileDto } = await import('./storage.service');
    const customer = await prisma.customer.findUnique({ where: { id: req.params.customerId! }, select: { id: true, avatarUrl: true } });
    if (!customer) throw AppError.notFound('Customer not found');
    const files = await prisma.storedFile.findMany({ where: { ownerType: StoredFileOwnerType.CUSTOMER, ownerId: customer.id, uploadStatus: { not: StoredFileUploadStatus.DELETED } }, orderBy: { createdAt: 'desc' } });
    sendSuccess(res, { customerId: customer.id, legacyAvatarKey: customer.avatarUrl && !customer.avatarUrl.includes('/') ? customer.avatarUrl : null, files: files.map(publicFileDto) });
  } catch (e) { next(e); }
});

// ─── Dev-only blob endpoints (STORAGE_PROVIDER=development). Tokens are one-shot/short lived. ───
export const devStorageRouter = Router();

devStorageRouter.put('/blob-upload/:token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (env().STORAGE_PROVIDER !== 'development') throw AppError.notFound('Not found');
    const key = consumeDevStorageToken(req.params.token!, 'upload');
    if (!key) throw AppError.unauthorized('Upload token expired or invalid');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      try {
        await getStorageProvider().putObject(key, Buffer.concat(chunks), String(req.headers['content-type'] ?? 'application/octet-stream'));
        res.json({ success: true });
      } catch (e) { next(e); }
    });
  } catch (e) { next(e); }
});

devStorageRouter.get('/blob-download/:token', async (req, res, next) => {
  try {
    if (env().STORAGE_PROVIDER !== 'development') throw AppError.notFound('Not found');
    const key = consumeDevStorageToken(req.params.token!, 'download');
    if (!key) throw AppError.unauthorized('Download token expired or invalid');
    const bytes = await getStorageProvider().getObjectBytes(key);
    if (!bytes) throw AppError.notFound('File not found');
    const ext = key.split('.').pop()?.toLowerCase();
    res.type(ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg').send(bytes);
  } catch (e) { next(e); }
});
