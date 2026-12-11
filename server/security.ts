import crypto from 'node:crypto';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

export function getSigningSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export interface SessionTokenPayload {
  sub: string;
  tv: number;
  exp: number;
}

export interface MediaAccessTokenPayload {
  mediaId: string;
  userId: string;
  purpose: 'chat' | 'view_once' | 'admin_inspect' | 'avatar';
  exp: number;
}

export interface GooglePendingPayload {
  sub: string;
  email: string;
  suggestedName: string;
  exp: number;
}

export function signPayload<T extends object>(payload: T): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySignedPayload<T extends { exp?: number }>(token: string): T | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export const ALLOWED_MEDIA_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

export function validateMagicBytes(buffer: Buffer, declaredMime: string): { valid: boolean; kind: 'image' | 'video' | null } {
  if (!buffer || buffer.length < 12) return { valid: false, kind: null };

  // JPEG: FF D8 FF
  if (declaredMime === 'image/jpeg') {
    const ok = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    return { valid: ok, kind: ok ? 'image' : null };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (declaredMime === 'image/png') {
    const ok =
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;
    return { valid: ok, kind: ok ? 'image' : null };
  }

  // WebP: RIFF....WEBP
  if (declaredMime === 'image/webp') {
    const ok =
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    return { valid: ok, kind: ok ? 'image' : null };
  }

  // MP4 / MOV: 'ftyp' box at offset 4
  if (declaredMime === 'video/mp4' || declaredMime === 'video/quicktime') {
    const ok = buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    return { valid: ok, kind: ok ? 'video' : null };
  }

  // WebM: EBML header 1A 45 DF A3
  if (declaredMime === 'video/webm') {
    const ok =
      buffer[0] === 0x1a &&
      buffer[1] === 0x45 &&
      buffer[2] === 0xdf &&
      buffer[3] === 0xa3;
    return { valid: ok, kind: ok ? 'video' : null };
  }

  return { valid: false, kind: null };
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return /^[a-z0-9_]{3,24}$/.test(username);
}

export function isValidDisplayName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 50;
}

// Simple in-memory sliding window rate limiter
export class RateLimiter {
  private hits = new Map<string, number[]>();

  allow(key: string, maxRequests: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.hits.get(key) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
