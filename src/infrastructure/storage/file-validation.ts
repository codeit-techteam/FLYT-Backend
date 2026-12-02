import { createHash } from 'crypto';
import { AppError } from '../../common/errors/AppError';
import type { StoredFileCategoryValue } from './containers';

export interface FileRule {
  allowedMimeTypes: readonly string[];
  maxBytes: number;
}

const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const KYC_MIMES = ['application/pdf', 'image/jpeg', 'image/png'] as const;

export function ruleForCategory(category: StoredFileCategoryValue, maxFileBytes: number): FileRule {
  switch (category) {
    case 'CUSTOMER_PROFILE':
    case 'PILOT_PROFILE':
    case 'PILOT_VEHICLE':
      return { allowedMimeTypes: IMAGE_MIMES, maxBytes: Math.min(maxFileBytes, 5 * 1024 * 1024) };
    case 'PILOT_KYC':
    case 'CUSTOMER_DOCUMENT':
      return { allowedMimeTypes: KYC_MIMES, maxBytes: maxFileBytes };
    default:
      return { allowedMimeTypes: [...IMAGE_MIMES, 'application/pdf'], maxBytes: maxFileBytes };
  }
}

export const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/** Detect real file type from magic bytes. Returns null when the signature is unknown. */
export function sniffMimeType(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return 'image/png';
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) return 'image/webp';
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

export function assertDeclaredMimeAllowed(category: StoredFileCategoryValue, mimeType: string, maxFileBytes: number): FileRule {
  const rule = ruleForCategory(category, maxFileBytes);
  const mime = mimeType.toLowerCase().split(';')[0]!.trim();
  if (!rule.allowedMimeTypes.includes(mime)) {
    throw AppError.badRequest(
      `File type ${mime || '(empty)'} is not allowed for this upload. Allowed: ${rule.allowedMimeTypes.join(', ')}`,
    );
  }
  return rule;
}

/** Validate actual bytes against the declared type. Returns the sniffed (authoritative) mime. */
export function assertBytesMatchMime(buf: Buffer, declaredMime: string): string {
  if (!buf.length) throw AppError.badRequest('File is empty');
  const sniffed = sniffMimeType(buf);
  if (!sniffed) throw AppError.badRequest('File content is not a supported image or PDF (signature check failed)');
  const declared = declaredMime.toLowerCase().split(';')[0]!.trim();
  // JPEG declared as image/jpg etc. is normalised by callers; require exact sniffed match.
  if (sniffed !== declared) {
    throw AppError.badRequest(`File content (${sniffed}) does not match declared type (${declared})`);
  }
  return sniffed;
}

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Safe display name: strip paths/control chars, cap length. Never used as the blob name. */
export function sanitizeOriginalFileName(name: string | undefined, fallbackExt: string): string {
  const cleaned = (name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 180);
  return cleaned || `file.${fallbackExt}`;
}
