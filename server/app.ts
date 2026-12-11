import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { DatabaseSync } from 'node:sqlite';
import {
  ALLOWED_MEDIA_MIMES,
  type GooglePendingPayload,
  type MediaAccessTokenPayload,
  RateLimiter,
  type SessionTokenPayload,
  hashPassword,
  isValidDisplayName,
  isValidUsername,
  normalizeUsername,
  sha256Hex,
  signPayload,
  validateMagicBytes,
  verifyPassword,
  verifySignedPayload,
} from './security.js';
import {
  extractFirestoreField,
  fetchFirestoreDocAsUser,
  verifyFirebaseIdToken,
} from './firebaseAuth.js';

export interface ServerContext {
  app: express.Express;
  db: DatabaseSync;
  broadcastToUsers: (userIds: string[], event: string, payload: unknown) => void;
  disconnectUser: (userId: string, reason: string) => void;
  attachWebSockets: (httpServer: HttpServer) => WebSocketServer;
}

interface AuthedRequest extends Request {
  authUser?: {
    id: string;
    username: string;
    display_name: string;
    avatar_url: string | null;
    status: string;
    created_at: string;
    last_active_at: string;
  };
  authAdminRole?: string | null;
  usedCookieAuth?: boolean;
}

const SESSION_COOKIE_NAME = 'inbox_session';

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

export function createServerApp(db: DatabaseSync, mediaDir: string): ServerContext {
  const resolvedMediaDir = path.resolve(mediaDir);
  fs.mkdirSync(resolvedMediaDir, { recursive: true });

  const app = express();
  app.set('trust proxy', 1);

  const limiter = new RateLimiter();
  const socketsByUser = new Map<string, Set<WebSocket>>();

  function broadcastToUsers(userIds: string[], event: string, payload: unknown): void {
    const frame = JSON.stringify({ event, payload });
    for (const uid of new Set(userIds)) {
      const set = socketsByUser.get(uid);
      if (!set) continue;
      for (const ws of set) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(frame);
        }
      }
    }
  }

  function broadcastAllOnline(event: string, payload: unknown): void {
    const frame = JSON.stringify({ event, payload });
    for (const set of socketsByUser.values()) {
      for (const ws of set) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(frame);
        }
      }
    }
  }

  function disconnectUser(userId: string, reason: string): void {
    const set = socketsByUser.get(userId);
    if (!set) return;
    const frame = JSON.stringify({ event: 'account:status', payload: { status: 'suspended', reason } });
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(frame);
      }
      ws.close(4003, reason);
    }
    socketsByUser.delete(userId);
    db.prepare('UPDATE user_presence SET is_online = 0, last_seen_at = datetime(\'now\'), updated_at = datetime(\'now\') WHERE user_id = ?').run(userId);
  }

  function getAdminCount(): number {
    const row = db.prepare('SELECT COUNT(*) as cnt FROM admin_roles').get() as { cnt: number };
    return row.cnt;
  }

  function getSettings() {
    return db.prepare('SELECT view_once_retention_hours, max_upload_mb, allow_registration FROM app_settings WHERE id = 1').get() as {
      view_once_retention_hours: number;
      max_upload_mb: number;
      allow_registration: number;
    };
  }

  function issueUserSession(userId: string, tokenVersion: number): string {
    return signPayload<SessionTokenPayload>({
      sub: userId,
      tv: tokenVersion,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });
  }

  function resolveTokenUser(token: string | undefined) {
    if (!token) return null;
    const payload = verifySignedPayload<SessionTokenPayload>(token);
    if (!payload) return null;
    const user = db.prepare(
      'SELECT id, username, display_name, avatar_url, status, token_version, created_at, last_active_at FROM profiles WHERE id = ?'
    ).get(payload.sub) as
      | {
          id: string;
          username: string;
          display_name: string;
          avatar_url: string | null;
          status: string;
          token_version: number;
          created_at: string;
          last_active_at: string;
        }
      | undefined;
    if (!user || user.status !== 'active' || user.token_version !== payload.tv) return null;
    const roleRow = db.prepare('SELECT role FROM admin_roles WHERE user_id = ?').get(user.id) as { role: string } | undefined;
    return { user, adminRole: roleRow?.role ?? null };
  }

  function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization;
    let token: string | undefined;
    let usedCookie = false;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else {
      const cookies = parseCookies(req.headers.cookie);
      token = cookies[SESSION_COOKIE_NAME];
      usedCookie = Boolean(token);
    }

    if (usedCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.headers.origin;
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const hasCustomHeader = Boolean(req.headers['x-requested-with']);
      let originMatches = false;
      if (origin && host) {
        try {
          originMatches = new URL(origin).host === host;
        } catch {
          originMatches = false;
        }
      }
      if (!originMatches && !hasCustomHeader) {
        res.status(403).json({ error: 'CSRF check failed' });
        return;
      }
    }

    const resolved = resolveTokenUser(token);
    if (!resolved) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    db.prepare('UPDATE profiles SET last_active_at = datetime(\'now\') WHERE id = ?').run(resolved.user.id);
    req.authUser = resolved.user;
    req.authAdminRole = resolved.adminRole;
    req.usedCookieAuth = usedCookie;
    next();
  }

  function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
    if (!req.authUser || !req.authAdminRole) {
      res.status(403).json({ error: 'Administrator permission required' });
      return;
    }
    next();
  }

  // Raw binary media upload route BEFORE express.json
  app.post(
    '/api/media/upload',
    requireAuth,
    (req, _res, next) => {
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/octet-stream';
      }
      next();
    },
    express.raw({ limit: '52mb', type: '*/*' }),
    (req: AuthedRequest, res: Response) => {
      try {
        const userId = req.authUser!.id;
        if (!limiter.allow(`upload:${userId}`, 30, 60_000)) {
          res.status(429).json({ error: 'Upload rate limit exceeded' });
          return;
        }
        const mimeType = String(req.headers['x-mime-type'] || req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (!ALLOWED_MEDIA_MIMES.has(mimeType)) {
          res.status(400).json({ error: 'Unsupported media format. Allowed: JPG, PNG, WebP, MP4, WebM, MOV.' });
          return;
        }
        const buffer = req.body;
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
          res.status(400).json({ error: 'Empty upload payload' });
          return;
        }
        const settings = getSettings();
        const maxBytes = settings.max_upload_mb * 1024 * 1024;
        if (buffer.length > maxBytes) {
          res.status(413).json({ error: `File exceeds ${settings.max_upload_mb} MB limit` });
          return;
        }

        const magic = validateMagicBytes(buffer, mimeType);
        if (!magic.valid || !magic.kind) {
          res.status(400).json({ error: 'File signature does not match declared media type' });
          return;
        }

        const uploadId = crypto.randomUUID();
        const safeName = `${uploadId}.bin`;
        const targetPath = path.resolve(resolvedMediaDir, safeName);
        if (!targetPath.startsWith(resolvedMediaDir + path.sep)) {
          res.status(400).json({ error: 'Invalid storage path' });
          return;
        }
        fs.writeFileSync(targetPath, buffer);

        const width = req.headers['x-media-width'] ? Number(req.headers['x-media-width']) : null;
        const height = req.headers['x-media-height'] ? Number(req.headers['x-media-height']) : null;
        const duration = req.headers['x-media-duration'] ? Number(req.headers['x-media-duration']) : null;

        db.prepare(
          `INSERT INTO pending_uploads (id, uploader_id, storage_path, mime_type, media_kind, byte_size, width, height, duration_seconds)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(uploadId, userId, safeName, mimeType, magic.kind, buffer.length, width, height, duration);

        res.status(201).json({
          uploadId,
          mimeType,
          mediaKind: magic.kind,
          byteSize: buffer.length,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Upload failed' });
      }
    }
  );

  // Avatar upload route
  app.post(
    '/api/profile/avatar',
    requireAuth,
    express.raw({ limit: '6mb', type: '*/*' }),
    (req: AuthedRequest, res: Response) => {
      try {
        const userId = req.authUser!.id;
        const mimeType = String(req.headers['x-mime-type'] || req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
          res.status(400).json({ error: 'Avatar must be JPG, PNG, or WebP' });
          return;
        }
        const buffer = req.body;
        if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
          res.status(400).json({ error: 'Avatar must be under 5 MB' });
          return;
        }
        const magic = validateMagicBytes(buffer, mimeType);
        if (!magic.valid || magic.kind !== 'image') {
          res.status(400).json({ error: 'Invalid image file signature' });
          return;
        }
        const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
        const fileName = `avatar_${userId}_${Date.now()}.${ext}`;
        const targetPath = path.resolve(resolvedMediaDir, fileName);
        if (!targetPath.startsWith(resolvedMediaDir + path.sep)) {
          res.status(400).json({ error: 'Invalid path' });
          return;
        }
        fs.writeFileSync(targetPath, buffer);
        const avatarUrl = `/api/avatars/${fileName}`;
        db.prepare('UPDATE profiles SET avatar_url = ?, updated_at = datetime(\'now\') WHERE id = ?').run(avatarUrl, userId);
        res.json({ avatarUrl });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Avatar upload failed' });
      }
    }
  );

  // Firebase-authenticated private media upload
  app.post(
    '/api/media/firebase-upload',
    (req, _res, next) => {
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/octet-stream';
      }
      next();
    },
    express.raw({ limit: '52mb', type: '*/*' }),
    async (req: Request, res: Response) => {
      try {
        const authHeader = req.headers.authorization || '';
        const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const fbUser = await verifyFirebaseIdToken(idToken);
        if (!fbUser) {
          res.status(401).json({ error: 'Firebase authentication required' });
          return;
        }
        if (!limiter.allow(`fb-upload:${fbUser.uid}`, 30, 60_000)) {
          res.status(429).json({ error: 'Upload rate limit exceeded' });
          return;
        }
        const mimeType = String(req.headers['x-mime-type'] || req.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!ALLOWED_MEDIA_MIMES.has(mimeType)) {
          res.status(400).json({ error: 'Unsupported media format. Allowed: JPG, PNG, WebP, MP4, WebM, MOV.' });
          return;
        }
        const buffer = req.body;
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
          res.status(400).json({ error: 'Empty upload payload' });
          return;
        }
        if (buffer.length > 50 * 1024 * 1024) {
          res.status(413).json({ error: 'File exceeds 50 MB limit' });
          return;
        }
        const magic = validateMagicBytes(buffer, mimeType);
        if (!magic.valid || !magic.kind) {
          res.status(400).json({ error: 'File signature does not match declared media type' });
          return;
        }
        const mediaId = crypto.randomUUID();
        const safeName = `fb_${mediaId}.bin`;
        const targetPath = path.resolve(resolvedMediaDir, safeName);
        if (!targetPath.startsWith(resolvedMediaDir + path.sep)) {
          res.status(400).json({ error: 'Invalid storage path' });
          return;
        }
        fs.writeFileSync(targetPath, buffer);
        db.prepare(
          `INSERT INTO firebase_media_blobs (id, uploader_uid, storage_path, mime_type, media_kind, byte_size)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(mediaId, fbUser.uid, safeName, mimeType, magic.kind, buffer.length);

        res.status(201).json({
          mediaId,
          mimeType,
          mediaKind: magic.kind,
          byteSize: buffer.length,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Upload failed' });
      }
    }
  );

  // Firebase-authenticated avatar upload
  app.post(
    '/api/profile/firebase-avatar',
    (req, _res, next) => {
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/octet-stream';
      }
      next();
    },
    express.raw({ limit: '6mb', type: '*/*' }),
    async (req: Request, res: Response) => {
      try {
        const authHeader = req.headers.authorization || '';
        const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const fbUser = await verifyFirebaseIdToken(idToken);
        if (!fbUser) {
          res.status(401).json({ error: 'Firebase authentication required' });
          return;
        }
        const mimeType = String(req.headers['x-mime-type'] || req.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
          res.status(400).json({ error: 'Avatar must be JPG, PNG, or WebP' });
          return;
        }
        const buffer = req.body;
        if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
          res.status(400).json({ error: 'Avatar must be under 5 MB' });
          return;
        }
        const magic = validateMagicBytes(buffer, mimeType);
        if (!magic.valid || magic.kind !== 'image') {
          res.status(400).json({ error: 'Invalid image signature' });
          return;
        }
        const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
        const fileName = `avatar_${fbUser.uid}_${Date.now()}.${ext}`;
        const targetPath = path.resolve(resolvedMediaDir, fileName);
        if (!targetPath.startsWith(resolvedMediaDir + path.sep)) {
          res.status(400).json({ error: 'Invalid path' });
          return;
        }
        fs.writeFileSync(targetPath, buffer);
        res.json({ avatarUrl: `/api/avatars/${fileName}` });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Avatar upload failed' });
      }
    }
  );

  app.get('/api/avatars/:fileName', (req: Request, res: Response) => {
    const safeName = path.basename(String(req.params.fileName || ''));
    if (!safeName.startsWith('avatar_')) {
      res.status(404).end();
      return;
    }
    const targetPath = path.resolve(resolvedMediaDir, safeName);
    if (!targetPath.startsWith(resolvedMediaDir + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).end();
      return;
    }
    const ext = path.extname(safeName).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(targetPath).pipe(res);
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, mode: 'local-server' });
  });

  // AUTH ROUTES
  app.get('/api/auth/session', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    let token: string | undefined;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else {
      token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    }
    const resolved = resolveTokenUser(token);
    if (!resolved) {
      res.json({
        authenticated: false,
        user: null,
        token: null,
        isAdmin: false,
        adminRole: null,
        canClaimAdmin: getAdminCount() === 0,
      });
      return;
    }
    const freshToken = issueUserSession(resolved.user.id, resolved.user.token_version);
    res.json({
      authenticated: true,
      user: {
        id: resolved.user.id,
        username: resolved.user.username,
        displayName: resolved.user.display_name,
        avatarUrl: resolved.user.avatar_url,
        status: resolved.user.status,
        createdAt: resolved.user.created_at,
        lastActiveAt: resolved.user.last_active_at,
      },
      token: freshToken,
      isAdmin: Boolean(resolved.adminRole),
      adminRole: resolved.adminRole,
      canClaimAdmin: !resolved.adminRole && getAdminCount() === 0,
    });
  });

  app.post('/api/auth/register', (req: Request, res: Response) => {
    const ipKey = req.ip || 'local';
    if (!limiter.allow(`reg:${ipKey}`, 15, 60_000)) {
      res.status(429).json({ error: 'Too many registration attempts. Please wait a minute.' });
      return;
    }
    const settings = getSettings();
    if (!settings.allow_registration) {
      res.status(403).json({ error: 'New registrations are currently disabled by an administrator.' });
      return;
    }

    const username = normalizeUsername(String(req.body?.username || ''));
    const displayName = String(req.body?.displayName || '').trim();
    const password = String(req.body?.password || '');
    const confirmPassword = String(req.body?.confirmPassword || '');
    const avatarUrl = typeof req.body?.avatarUrl === 'string' && req.body.avatarUrl.startsWith('/src/assets/')
      ? req.body.avatarUrl
      : null;

    if (!isValidUsername(username)) {
      res.status(400).json({ error: 'Username must be 3–24 characters using lowercase letters, numbers, or underscores.' });
      return;
    }
    if (!isValidDisplayName(displayName)) {
      res.status(400).json({ error: 'Display name must be 1–50 characters.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const existing = db.prepare('SELECT id FROM profiles WHERE username = ?').get(username);
    if (existing) {
      res.status(409).json({ error: 'Username is already taken.' });
      return;
    }

    const userId = crypto.randomUUID();
    const passwordHash = hashPassword(password);

    db.prepare(
      `INSERT INTO profiles (id, username, display_name, password_hash, avatar_url, status)
       VALUES (?, ?, ?, ?, ?, 'active')`
    ).run(userId, username, displayName, passwordHash, avatarUrl);

    db.prepare(
      `INSERT INTO user_presence (user_id, is_online, last_seen_at) VALUES (?, 1, datetime('now'))`
    ).run(userId);

    const token = issueUserSession(userId, 1);
    setSessionCookie(res, token);

    const user = db.prepare('SELECT id, username, display_name, avatar_url, status, created_at, last_active_at FROM profiles WHERE id = ?').get(userId) as {
      id: string;
      username: string;
      display_name: string;
      avatar_url: string | null;
      status: string;
      created_at: string;
      last_active_at: string;
    };

    res.status(201).json({
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        avatarUrl: user.avatar_url,
        status: user.status,
        createdAt: user.created_at,
        lastActiveAt: user.last_active_at,
      },
      isAdmin: false,
      adminRole: null,
      canClaimAdmin: getAdminCount() === 0,
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const ipKey = req.ip || 'local';
    if (!limiter.allow(`login:${ipKey}`, 25, 60_000)) {
      res.status(429).json({ error: 'Too many login attempts. Please try again shortly.' });
      return;
    }

    const username = normalizeUsername(String(req.body?.username || ''));
    const password = String(req.body?.password || '');

    const user = db.prepare(
      'SELECT id, username, display_name, password_hash, avatar_url, status, token_version, created_at, last_active_at FROM profiles WHERE username = ?'
    ).get(username) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          avatar_url: string | null;
          status: string;
          token_version: number;
          created_at: string;
          last_active_at: string;
        }
      | undefined;

    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (user.status === 'suspended') {
      res.status(403).json({ error: 'This account has been suspended by an administrator.' });
      return;
    }
    if (user.status === 'deleted') {
      res.status(403).json({ error: 'This account is no longer active.' });
      return;
    }

    db.prepare('UPDATE profiles SET last_active_at = datetime(\'now\') WHERE id = ?').run(user.id);
    const roleRow = db.prepare('SELECT role FROM admin_roles WHERE user_id = ?').get(user.id) as { role: string } | undefined;

    const token = issueUserSession(user.id, user.token_version);
    setSessionCookie(res, token);

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        avatarUrl: user.avatar_url,
        status: user.status,
        createdAt: user.created_at,
        lastActiveAt: user.last_active_at,
      },
      isAdmin: Boolean(roleRow),
      adminRole: roleRow?.role ?? null,
      canClaimAdmin: !roleRow && getAdminCount() === 0,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    const resolved = resolveTokenUser(token);
    if (resolved) {
      db.prepare('UPDATE user_presence SET is_online = 0, last_seen_at = datetime(\'now\') WHERE user_id = ?').run(resolved.user.id);
      broadcastAllOnline('presence:update', { userId: resolved.user.id, isOnline: false, lastSeenAt: new Date().toISOString() });
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.post('/api/auth/forgot-password', (req: Request, res: Response) => {
    const username = normalizeUsername(String(req.body?.username || ''));
    const user = db.prepare('SELECT id, status FROM profiles WHERE username = ?').get(username) as { id: string; status: string } | undefined;
    if (!user || user.status !== 'active') {
      res.status(404).json({ error: 'No active account found for that username.' });
      return;
    }
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    db.prepare('INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)').run(
      crypto.randomUUID(),
      user.id,
      tokenHash,
      expiresAt
    );

    // In local preview mode without an external email server, return the short-lived reset code directly so the flow is testable end-to-end.
    res.json({
      ok: true,
      resetToken: rawToken,
      expiresInMinutes: 15,
    });
  });

  app.post('/api/auth/reset-password', (req: Request, res: Response) => {
    const rawToken = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    const confirmPassword = String(req.body?.confirmPassword || '');

    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const tokenHash = sha256Hex(rawToken);
    const resetRow = db.prepare(
      'SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?'
    ).get(tokenHash) as { id: string; user_id: string; expires_at: string; used_at: string | null } | undefined;

    if (!resetRow || resetRow.used_at || new Date(resetRow.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'Reset token is invalid or expired.' });
      return;
    }

    const passwordHash = hashPassword(newPassword);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE profiles SET password_hash = ?, token_version = token_version + 1, updated_at = datetime(\'now\') WHERE id = ?').run(
        passwordHash,
        resetRow.user_id
      );
      db.prepare('UPDATE password_resets SET used_at = datetime(\'now\') WHERE id = ?').run(resetRow.id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    res.json({ ok: true });
  });

  // Google OAuth Status & Flow (works with real GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET when configured)
  app.get('/api/auth/google/status', (_req, res) => {
    const configured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
    res.json({ configured });
  });

  app.get('/api/auth/google/url', (req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      res.status(503).json({
        error: 'Google OAuth requires VITE_SUPABASE_URL (with Google provider enabled) or GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in environment settings.',
      });
      return;
    }
    const appUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const redirectUri = `${appUrl}/api/auth/google/callback`;
    const state = signPayload({ nonce: crypto.randomBytes(12).toString('hex'), exp: Date.now() + 10 * 60_000 });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  });

  app.get('/api/auth/google/callback', async (req, res) => {
    try {
      const code = String(req.query.code || '');
      const state = String(req.query.state || '');
      if (!code || !verifySignedPayload(state)) {
        res.status(400).send('Invalid OAuth state');
        return;
      }
      const clientId = process.env.GOOGLE_CLIENT_ID!;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET!;
      const appUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const redirectUri = `${appUrl}/api/auth/google/callback`;

      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      const tokenJson = (await tokenResp.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        res.status(400).send('OAuth token exchange failed');
        return;
      }

      const userResp = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      const profile = (await userResp.json()) as { sub: string; email: string; name?: string };

      const existing = db.prepare('SELECT id, token_version, status FROM profiles WHERE google_sub = ?').get(profile.sub) as
        | { id: string; token_version: number; status: string }
        | undefined;

      if (existing) {
        if (existing.status !== 'active') {
          res.status(403).send('Account suspended');
          return;
        }
        const sessionToken = issueUserSession(existing.id, existing.token_version);
        setSessionCookie(res, sessionToken);
        res.redirect('/');
        return;
      }

      const pendingToken = signPayload<GooglePendingPayload>({
        sub: profile.sub,
        email: profile.email,
        suggestedName: profile.name || profile.email.split('@')[0],
        exp: Date.now() + 15 * 60_000,
      });
      res.redirect(`/?google_onboarding=${encodeURIComponent(pendingToken)}`);
    } catch {
      res.status(500).send('Google authentication error');
    }
  });

  app.post('/api/auth/google/complete', (req: Request, res: Response) => {
    const pendingToken = String(req.body?.pendingToken || '');
    const payload = verifySignedPayload<GooglePendingPayload>(pendingToken);
    if (!payload) {
      res.status(400).json({ error: 'Onboarding session expired. Please sign in with Google again.' });
      return;
    }
    const username = normalizeUsername(String(req.body?.username || ''));
    const displayName = String(req.body?.displayName || '').trim();
    if (!isValidUsername(username)) {
      res.status(400).json({ error: 'Username must be 3–24 characters (lowercase letters, numbers, underscores).' });
      return;
    }
    if (!isValidDisplayName(displayName)) {
      res.status(400).json({ error: 'Display name must be 1–50 characters.' });
      return;
    }
    if (db.prepare('SELECT id FROM profiles WHERE username = ?').get(username)) {
      res.status(409).json({ error: 'Username is already taken.' });
      return;
    }

    const userId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO profiles (id, username, display_name, email, google_sub, status)
       VALUES (?, ?, ?, ?, ?, 'active')`
    ).run(userId, username, displayName, payload.email, payload.sub);

    db.prepare(`INSERT INTO user_presence (user_id, is_online, last_seen_at) VALUES (?, 1, datetime('now'))`).run(userId);
    const token = issueUserSession(userId, 1);
    setSessionCookie(res, token);

    res.status(201).json({
      token,
      user: {
        id: userId,
        username,
        displayName,
        avatarUrl: null,
        status: 'active',
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
      },
      isAdmin: false,
      adminRole: null,
      canClaimAdmin: getAdminCount() === 0,
    });
  });

  // PROFILE UPDATE (Display Name only + optional avatar preset)
  app.patch('/api/profile', requireAuth, (req: AuthedRequest, res: Response) => {
    const displayName = String(req.body?.displayName || '').trim();
    if (!isValidDisplayName(displayName)) {
      res.status(400).json({ error: 'Display name must be 1–50 characters.' });
      return;
    }
    const avatarUrl = req.body?.avatarUrl !== undefined ? (typeof req.body.avatarUrl === 'string' ? req.body.avatarUrl : null) : req.authUser!.avatar_url;
    db.prepare('UPDATE profiles SET display_name = ?, avatar_url = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
      displayName,
      avatarUrl,
      req.authUser!.id
    );
    res.json({
      user: {
        id: req.authUser!.id,
        username: req.authUser!.username,
        displayName,
        avatarUrl,
        status: req.authUser!.status,
        createdAt: req.authUser!.created_at,
        lastActiveAt: req.authUser!.last_active_at,
      },
    });
  });

  // USER SEARCH
  app.get('/api/users/search', requireAuth, (req: AuthedRequest, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const myId = req.authUser!.id;
    const rows = db
      .prepare(
        `SELECT p.id, p.username, p.display_name, p.avatar_url, p.last_active_at,
                COALESCE(up.is_online, 0) as is_online,
                COALESCE(up.last_seen_at, p.last_active_at) as last_seen_at
         FROM profiles p
         LEFT JOIN user_presence up ON up.user_id = p.id
         WHERE p.status = 'active'
           AND p.id <> ?
           AND (? = '' OR lower(p.username) LIKE ? OR lower(p.display_name) LIKE ?)
         ORDER BY COALESCE(up.is_online, 0) DESC, p.username ASC
         LIMIT 25`
      )
      .all(myId, q, `%${q}%`, `%${q}%`) as Array<{
      id: string;
      username: string;
      display_name: string;
      avatar_url: string | null;
      last_active_at: string;
      is_online: number;
      last_seen_at: string;
    }>;

    res.json({
      users: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        avatarUrl: r.avatar_url,
        isOnline: r.is_online === 1,
        lastSeenAt: r.last_seen_at,
      })),
    });
  });

  // CONVERSATIONS
  app.post('/api/conversations/direct', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const targetUserId = String(req.body?.targetUserId || '');
    if (!targetUserId || targetUserId === myId) {
      res.status(400).json({ error: 'Valid target user required.' });
      return;
    }
    const target = db.prepare('SELECT id, status FROM profiles WHERE id = ?').get(targetUserId) as { id: string; status: string } | undefined;
    if (!target || target.status !== 'active') {
      res.status(404).json({ error: 'User not found or unavailable.' });
      return;
    }

    const pairKey = myId < targetUserId ? `${myId}:${targetUserId}` : `${targetUserId}:${myId}`;
    const existing = db.prepare('SELECT id FROM conversations WHERE direct_pair_key = ?').get(pairKey) as { id: string } | undefined;
    if (existing) {
      res.json({ conversationId: existing.id });
      return;
    }

    const convId = crypto.randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO conversations (id, direct_pair_key, created_by) VALUES (?, ?, ?)').run(convId, pairKey, myId);
      db.prepare('INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?, ?), (?, ?)').run(
        convId,
        myId,
        convId,
        targetUserId
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.status(201).json({ conversationId: convId });
  });

  app.get('/api/conversations', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const rows = db
      .prepare(
        `SELECT c.id, c.last_message_at, c.last_message_preview, cp_me.unread_count,
                other_p.id as peer_id, other_p.username as peer_username,
                other_p.display_name as peer_display_name, other_p.avatar_url as peer_avatar_url,
                other_p.status as peer_status,
                COALESCE(up.is_online, 0) as peer_is_online,
                COALESCE(up.last_seen_at, other_p.last_active_at) as peer_last_seen_at
         FROM conversation_participants cp_me
         JOIN conversations c ON c.id = cp_me.conversation_id
         JOIN conversation_participants cp_other ON cp_other.conversation_id = c.id AND cp_other.user_id <> ?
         JOIN profiles other_p ON other_p.id = cp_other.user_id
         LEFT JOIN user_presence up ON up.user_id = other_p.id
         WHERE cp_me.user_id = ?
         ORDER BY c.last_message_at DESC`
      )
      .all(myId, myId) as Array<{
      id: string;
      last_message_at: string;
      last_message_preview: string | null;
      unread_count: number;
      peer_id: string;
      peer_username: string;
      peer_display_name: string;
      peer_avatar_url: string | null;
      peer_status: string;
      peer_is_online: number;
      peer_last_seen_at: string;
    }>;

    res.json({
      conversations: rows.map((r) => ({
        id: r.id,
        lastMessageAt: r.last_message_at,
        lastMessagePreview: r.last_message_preview,
        unreadCount: r.unread_count,
        peer: {
          id: r.peer_id,
          username: r.peer_username,
          displayName: r.peer_display_name,
          avatarUrl: r.peer_avatar_url,
          status: r.peer_status,
          isOnline: r.peer_is_online === 1,
          lastSeenAt: r.peer_last_seen_at,
        },
      })),
    });
  });

  // MESSAGES PAGINATION (Strictly filters is_unsent = 0)
  app.get('/api/conversations/:id/messages', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const convId = String(req.params.id);
    const member = db.prepare('SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').get(convId, myId);
    if (!member) {
      res.status(403).json({ error: 'Not a participant in this conversation' });
      return;
    }

    const limit = Math.min(50, Math.max(10, Number(req.query.limit || 30)));
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : null;

    const sql = `
      SELECT m.id, m.conversation_id, m.sender_id, m.message_type, m.body, m.is_view_once, m.created_at,
             mm.id as media_id, mm.mime_type, mm.media_kind, mm.byte_size, mm.width, mm.height, mm.duration_seconds,
             vo.status as view_once_status, vo.first_opened_at as view_once_opened_at, vo.expires_at as view_once_expires_at,
             (SELECT mr.status FROM message_receipts mr WHERE mr.message_id = m.id AND mr.user_id <> m.sender_id LIMIT 1) as receipt_status
      FROM messages m
      LEFT JOIN message_media mm ON mm.message_id = m.id
      LEFT JOIN view_once_consumption vo ON vo.message_id = m.id
      WHERE m.conversation_id = ?
        AND m.is_unsent = 0
        ${before ? 'AND m.created_at < ?' : ''}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ?
    `;

    const rows = (before
      ? db.prepare(sql).all(convId, before, limit + 1)
      : db.prepare(sql).all(convId, limit + 1)) as Array<{
      id: string;
      conversation_id: string;
      sender_id: string;
      message_type: 'text' | 'image' | 'video';
      body: string | null;
      is_view_once: number;
      created_at: string;
      media_id: string | null;
      mime_type: string | null;
      media_kind: 'image' | 'video' | null;
      byte_size: number | null;
      width: number | null;
      height: number | null;
      duration_seconds: number | null;
      view_once_status: 'unopened' | 'opened' | 'expired' | null;
      view_once_opened_at: string | null;
      view_once_expires_at: string | null;
      receipt_status: 'sent' | 'delivered' | 'read' | null;
    }>;

    const hasMore = rows.length > limit;
    const sliced = rows.slice(0, limit).reverse();

    res.json({
      hasMore,
      messages: sliced.map((r) => ({
        id: r.id,
        conversationId: r.conversation_id,
        senderId: r.sender_id,
        messageType: r.message_type,
        body: r.body,
        isViewOnce: r.is_view_once === 1,
        createdAt: r.created_at,
        receiptStatus: r.receipt_status || 'sent',
        media: r.media_id
          ? {
              id: r.media_id,
              mimeType: r.mime_type,
              mediaKind: r.media_kind,
              byteSize: r.byte_size,
              width: r.width,
              height: r.height,
              durationSeconds: r.duration_seconds,
            }
          : null,
        viewOnce: r.is_view_once === 1
          ? {
              status:
                r.view_once_status === 'unopened' && r.view_once_expires_at && new Date(r.view_once_expires_at).getTime() <= Date.now()
                  ? 'expired'
                  : r.view_once_status || 'unopened',
              firstOpenedAt: r.view_once_opened_at,
              expiresAt: r.view_once_expires_at,
            }
          : null,
      })),
    });
  });

  // SEND MESSAGE
  app.post('/api/conversations/:id/messages', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const convId = String(req.params.id);
    if (!limiter.allow(`msg:${myId}`, 60, 60_000)) {
      res.status(429).json({ error: 'Sending too fast. Please slow down.' });
      return;
    }

    const participants = db
      .prepare('SELECT user_id FROM conversation_participants WHERE conversation_id = ?')
      .all(convId) as Array<{ user_id: string }>;

    if (!participants.some((p) => p.user_id === myId)) {
      res.status(403).json({ error: 'Not a participant in this conversation' });
      return;
    }

    const peerId = participants.find((p) => p.user_id !== myId)?.user_id;
    if (!peerId) {
      res.status(400).json({ error: 'Recipient not found' });
      return;
    }

    const uploadId = typeof req.body?.uploadId === 'string' && req.body.uploadId ? req.body.uploadId : null;
    const rawBody = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const isViewOnce = Boolean(req.body?.isViewOnce) && Boolean(uploadId);

    if (!uploadId && rawBody.length === 0) {
      res.status(400).json({ error: 'Message text or media attachment is required' });
      return;
    }
    if (rawBody.length > 4000) {
      res.status(400).json({ error: 'Message exceeds 4,000 character limit' });
      return;
    }

    let pending:
      | {
          id: string;
          uploader_id: string;
          storage_path: string;
          mime_type: string;
          media_kind: 'image' | 'video';
          byte_size: number;
          width: number | null;
          height: number | null;
          duration_seconds: number | null;
        }
      | undefined;

    if (uploadId) {
      pending = db.prepare('SELECT * FROM pending_uploads WHERE id = ? AND uploader_id = ?').get(uploadId, myId) as typeof pending;
      if (!pending) {
        res.status(404).json({ error: 'Uploaded media not found or expired' });
        return;
      }
    }

    const messageType: 'text' | 'image' | 'video' = pending ? pending.media_kind : 'text';
    const msgId = crypto.randomUUID();
    const mediaId = pending ? crypto.randomUUID() : null;
    const nowIso = new Date().toISOString();
    const preview = isViewOnce
      ? pending?.media_kind === 'video'
        ? 'View once video'
        : 'View once photo'
      : pending
        ? pending.media_kind === 'video'
          ? 'Sent a video'
          : 'Sent a photo'
        : rawBody.slice(0, 80);

    const peerOnlineRow = db.prepare('SELECT is_online FROM user_presence WHERE user_id = ?').get(peerId) as { is_online: number } | undefined;
    const initialReceipt = peerOnlineRow?.is_online === 1 ? 'delivered' : 'sent';
    const settings = getSettings();
    const expiresAt = new Date(Date.now() + settings.view_once_retention_hours * 3600 * 1000).toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO messages (id, conversation_id, sender_id, message_type, body, is_view_once, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(msgId, convId, myId, messageType, rawBody || null, isViewOnce ? 1 : 0, nowIso);

      if (pending && mediaId) {
        db.prepare(
          `INSERT INTO message_media (id, message_id, uploader_id, storage_path, mime_type, media_kind, byte_size, width, height, duration_seconds, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          mediaId,
          msgId,
          myId,
          pending.storage_path,
          pending.mime_type,
          pending.media_kind,
          pending.byte_size,
          pending.width,
          pending.height,
          pending.duration_seconds,
          nowIso
        );
        db.prepare('DELETE FROM pending_uploads WHERE id = ?').run(pending.id);
      }

      if (isViewOnce && pending) {
        db.prepare(
          `INSERT INTO view_once_consumption (message_id, sender_id, recipient_id, media_kind, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'unopened', ?, ?)`
        ).run(msgId, myId, peerId, pending.media_kind, expiresAt, nowIso);
      }

      db.prepare(
        `INSERT INTO message_receipts (message_id, user_id, status, delivered_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(msgId, peerId, initialReceipt, initialReceipt === 'delivered' ? nowIso : null, nowIso);

      db.prepare(
        `UPDATE conversations SET last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?`
      ).run(nowIso, preview, nowIso, convId);

      db.prepare(
        `UPDATE conversation_participants SET unread_count = unread_count + 1 WHERE conversation_id = ? AND user_id = ?`
      ).run(convId, peerId);

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const messagePayload = {
      id: msgId,
      conversationId: convId,
      senderId: myId,
      messageType,
      body: rawBody || null,
      isViewOnce,
      createdAt: nowIso,
      receiptStatus: initialReceipt,
      media: pending && mediaId
        ? {
            id: mediaId,
            mimeType: pending.mime_type,
            mediaKind: pending.media_kind,
            byteSize: pending.byte_size,
            width: pending.width,
            height: pending.height,
            durationSeconds: pending.duration_seconds,
          }
        : null,
      viewOnce: isViewOnce
        ? {
            status: 'unopened',
            firstOpenedAt: null,
            expiresAt,
          }
        : null,
    };

    broadcastToUsers([myId, peerId], 'message:new', {
      conversationId: convId,
      preview,
      message: messagePayload,
    });

    res.status(201).json({ message: messagePayload });
  });

  // MARK CONVERSATION READ
  app.post('/api/conversations/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const convId = String(req.params.id);
    const participants = db
      .prepare('SELECT user_id FROM conversation_participants WHERE conversation_id = ?')
      .all(convId) as Array<{ user_id: string }>;
    if (!participants.some((p) => p.user_id === myId)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const nowIso = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE conversation_participants SET unread_count = 0, last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(
        nowIso,
        convId,
        myId
      );
      db.prepare(
        `UPDATE message_receipts
         SET status = 'read', read_at = ?, updated_at = ?
         WHERE user_id = ? AND status <> 'read'
           AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)`
      ).run(nowIso, nowIso, myId, convId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const peerId = participants.find((p) => p.user_id !== myId)?.user_id;
    if (peerId) {
      broadcastToUsers([peerId, myId], 'message:receipt', { conversationId: convId, readerId: myId, status: 'read', readAt: nowIso });
    }
    res.json({ ok: true });
  });

  // ATOMIC UNSEND (Never erases from DB; archives into protected admin-only table)
  app.post('/api/messages/:id/unsend', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const msgId = String(req.params.id);

    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId) as
      | {
          id: string;
          conversation_id: string;
          sender_id: string;
          message_type: 'text' | 'image' | 'video';
          body: string | null;
          is_view_once: number;
          is_unsent: number;
          created_at: string;
        }
      | undefined;

    if (!msg) {
      res.status(404).json({ error: 'Message not found' });
      return;
    }
    if (msg.sender_id !== myId) {
      res.status(403).json({ error: 'Only the sender can unsend a message' });
      return;
    }
    if (msg.is_unsent === 1) {
      res.json({ ok: true, alreadyUnsent: true });
      return;
    }

    const media = db.prepare('SELECT * FROM message_media WHERE message_id = ?').get(msgId) as
      | { id: string; storage_path: string; mime_type: string; byte_size: number }
      | undefined;
    const participants = db
      .prepare('SELECT user_id FROM conversation_participants WHERE conversation_id = ?')
      .all(msg.conversation_id) as Array<{ user_id: string }>;
    const peerId = participants.find((p) => p.user_id !== myId)?.user_id ?? null;
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO unsent_message_archive (
          id, original_message_id, conversation_id, sender_id, recipient_id,
          message_type, original_body, original_storage_path, original_mime_type,
          original_metadata, original_created_at, unsend_actor_id, unsent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        msg.id,
        msg.conversation_id,
        msg.sender_id,
        peerId,
        msg.message_type,
        msg.body,
        media?.storage_path ?? null,
        media?.mime_type ?? null,
        JSON.stringify({ is_view_once: msg.is_view_once === 1, byte_size: media?.byte_size ?? null }),
        msg.created_at,
        myId,
        nowIso
      );

      db.prepare('UPDATE messages SET is_unsent = 1, unsent_at = ?, body = NULL WHERE id = ?').run(nowIso, msg.id);

      const latestRemaining = db
        .prepare(
          `SELECT body, message_type, is_view_once FROM messages
           WHERE conversation_id = ? AND is_unsent = 0
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(msg.conversation_id) as { body: string | null; message_type: string; is_view_once: number } | undefined;

      const nextPreview = latestRemaining
        ? latestRemaining.is_view_once
          ? latestRemaining.message_type === 'video'
            ? 'View once video'
            : 'View once photo'
          : latestRemaining.message_type === 'text'
            ? (latestRemaining.body || '').slice(0, 80)
            : latestRemaining.message_type === 'video'
              ? 'Sent a video'
              : 'Sent a photo'
        : null;

      db.prepare('UPDATE conversations SET last_message_preview = ?, updated_at = ? WHERE id = ?').run(
        nextPreview,
        nowIso,
        msg.conversation_id
      );

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    broadcastToUsers(
      participants.map((p) => p.user_id),
      'message:unsent',
      { conversationId: msg.conversation_id, messageId: msg.id }
    );

    res.json({ ok: true, messageId: msg.id, conversationId: msg.conversation_id });
  });

  // ATOMIC VIEW ONCE CONSUMPTION
  app.post('/api/messages/:id/consume-view-once', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const msgId = String(req.params.id);

    db.exec('BEGIN IMMEDIATE');
    let vo:
      | {
          message_id: string;
          sender_id: string;
          recipient_id: string;
          media_kind: 'image' | 'video';
          status: string;
          expires_at: string;
        }
      | undefined;
    let media: { id: string; mime_type: string; media_kind: 'image' | 'video' } | undefined;
    let convId: string | undefined;

    try {
      const msg = db.prepare('SELECT conversation_id, is_unsent, is_view_once FROM messages WHERE id = ?').get(msgId) as
        | { conversation_id: string; is_unsent: number; is_view_once: number }
        | undefined;
      if (!msg || msg.is_unsent === 1 || msg.is_view_once !== 1) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'View Once message not available' });
        return;
      }
      convId = msg.conversation_id;

      vo = db.prepare('SELECT * FROM view_once_consumption WHERE message_id = ?').get(msgId) as typeof vo;
      if (!vo) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'View Once record not found' });
        return;
      }
      if (vo.recipient_id !== myId) {
        db.exec('ROLLBACK');
        res.status(403).json({ error: 'Only the recipient can open this View Once media' });
        return;
      }
      if (new Date(vo.expires_at).getTime() <= Date.now()) {
        db.prepare('UPDATE view_once_consumption SET status = \'expired\' WHERE message_id = ?').run(msgId);
        db.exec('COMMIT');
        res.status(410).json({ error: 'This View Once media has expired' });
        return;
      }
      if (vo.status !== 'unopened') {
        db.exec('ROLLBACK');
        res.status(410).json({ error: 'This View Once media has already been opened' });
        return;
      }

      const nowIso = new Date().toISOString();
      const upd = db
        .prepare(
          `UPDATE view_once_consumption
           SET status = 'opened', first_opened_at = ?, consumed_by = ?
           WHERE message_id = ? AND status = 'unopened'`
        )
        .run(nowIso, myId, msgId);

      if (upd.changes !== 1) {
        db.exec('ROLLBACK');
        res.status(410).json({ error: 'This View Once media was already opened' });
        return;
      }

      media = db.prepare('SELECT id, mime_type, media_kind FROM message_media WHERE message_id = ?').get(msgId) as typeof media;
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (!media || !vo || !convId) {
      res.status(404).json({ error: 'Media missing' });
      return;
    }

    const signedToken = signPayload<MediaAccessTokenPayload>({
      mediaId: media.id,
      userId: myId,
      purpose: 'view_once',
      exp: Date.now() + 45 * 1000,
    });

    broadcastToUsers([vo.sender_id, vo.recipient_id], 'message:view_once_consumed', {
      conversationId: convId,
      messageId: msgId,
      firstOpenedAt: new Date().toISOString(),
    });

    res.json({
      signedUrl: `/api/media/access?token=${encodeURIComponent(signedToken)}`,
      mimeType: media.mime_type,
      mediaKind: media.media_kind,
    });
  });

  // SHORT-LIVED SIGNED MEDIA URL (For standard non-View-Once, non-unsent media)
  app.post('/api/media/sign', requireAuth, (req: AuthedRequest, res: Response) => {
    const myId = req.authUser!.id;
    const messageId = String(req.body?.messageId || '');

    const row = db
      .prepare(
        `SELECT m.id, m.conversation_id, m.is_unsent, m.is_view_once, mm.id as media_id, mm.mime_type, mm.media_kind
         FROM messages m
         JOIN message_media mm ON mm.message_id = m.id
         WHERE m.id = ?`
      )
      .get(messageId) as
      | {
          id: string;
          conversation_id: string;
          is_unsent: number;
          is_view_once: number;
          media_id: string;
          mime_type: string;
          media_kind: string;
        }
      | undefined;

    if (!row || row.is_unsent === 1) {
      res.status(404).json({ error: 'Media unavailable' });
      return;
    }
    if (row.is_view_once === 1) {
      res.status(403).json({ error: 'View Once media must be consumed via consume-view-once' });
      return;
    }

    const member = db
      .prepare('SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?')
      .get(row.conversation_id, myId);
    if (!member) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const token = signPayload<MediaAccessTokenPayload>({
      mediaId: row.media_id,
      userId: myId,
      purpose: 'chat',
      exp: Date.now() + 60 * 1000,
    });

    res.json({ signedUrl: `/api/media/access?token=${encodeURIComponent(token)}` });
  });

  // FIREBASE-AUTHENTICATED SHORT-LIVED MEDIA SIGNING
  app.post('/api/media/firebase-sign', async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization || '';
      const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const fbUser = await verifyFirebaseIdToken(idToken);
      if (!fbUser) {
        res.status(401).json({ error: 'Firebase authentication required' });
        return;
      }

      const convId = String(req.body?.convId || '');
      const msgId = String(req.body?.msgId || '');
      const purpose = String(req.body?.purpose || 'chat');
      const mediaIdParam = String(req.body?.mediaId || '');

      if (purpose === 'admin_inspect') {
        const isAllowedAdmin =
          fbUser.email?.toLowerCase() === 'man9000442@gmail.com' && fbUser.emailVerified === true;
        if (!isAllowedAdmin) {
          res.status(403).json({ error: 'Forbidden' });
          return;
        }
        if (!mediaIdParam) {
          res.status(400).json({ error: 'mediaId required' });
          return;
        }
        const token = signPayload<MediaAccessTokenPayload>({
          mediaId: mediaIdParam,
          userId: fbUser.uid,
          purpose: 'admin_inspect',
          exp: Date.now() + 90 * 1000,
        });
        res.json({ signedUrl: `/api/media/access?token=${encodeURIComponent(token)}` });
        return;
      }

      if (!convId || !msgId) {
        res.status(400).json({ error: 'convId and msgId required' });
        return;
      }

      // Fetch via Firestore REST using caller's ID token (enforces firestore.rules!)
      const msgFields = await fetchFirestoreDocAsUser(`conversations/${convId}/messages/${msgId}`, idToken);
      if (!msgFields) {
        res.status(404).json({ error: 'Message unavailable or access denied' });
        return;
      }

      const mediaId = extractFirestoreField(msgFields.mediaId) as string | null;
      const isUnsent = Boolean(extractFirestoreField(msgFields.isUnsent));
      const isViewOnce = Boolean(extractFirestoreField(msgFields.isViewOnce));
      const viewOnceStatus = extractFirestoreField(msgFields.viewOnceStatus) as string | null;
      const consumedBy = extractFirestoreField(msgFields.consumedBy) as string | null;

      if (!mediaId || isUnsent) {
        res.status(404).json({ error: 'Media unavailable' });
        return;
      }

      if (isViewOnce) {
        if (purpose !== 'view_once' || viewOnceStatus !== 'opened' || consumedBy !== fbUser.uid) {
          res.status(403).json({ error: 'View Once access denied' });
          return;
        }
        // Single-use grant check to prevent replay requests
        const existingGrant = db
          .prepare('SELECT msg_id FROM firebase_view_once_grants WHERE msg_id = ?')
          .get(msgId);
        if (existingGrant) {
          res.status(410).json({ error: 'This View Once media has already been opened' });
          return;
        }
        db.prepare('INSERT INTO firebase_view_once_grants (msg_id, recipient_uid) VALUES (?, ?)').run(
          msgId,
          fbUser.uid
        );
      }

      const token = signPayload<MediaAccessTokenPayload>({
        mediaId,
        userId: fbUser.uid,
        purpose: isViewOnce ? 'view_once' : 'chat',
        exp: Date.now() + (isViewOnce ? 45 : 60) * 1000,
      });

      res.json({ signedUrl: `/api/media/access?token=${encodeURIComponent(token)}` });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Signing failed' });
    }
  });

  // SERVE PRIVATE MEDIA VIA SIGNED TOKEN (Supports HTTP Range for video scrubbing)
  app.get('/api/media/access', (req: Request, res: Response) => {
    const token = String(req.query.token || '');
    const payload = verifySignedPayload<MediaAccessTokenPayload>(token);
    if (!payload) {
      res.status(403).json({ error: 'Signed media link is invalid or expired' });
      return;
    }

    let storagePath: string | null = null;
    let mimeType: string | null = null;

    const fbBlob = db
      .prepare('SELECT storage_path, mime_type FROM firebase_media_blobs WHERE id = ?')
      .get(payload.mediaId) as { storage_path: string; mime_type: string } | undefined;

    if (fbBlob) {
      storagePath = fbBlob.storage_path;
      mimeType = fbBlob.mime_type;
    } else {
      const media = db
        .prepare(
          `SELECT mm.storage_path, mm.mime_type, mm.byte_size, m.is_unsent, m.is_view_once
           FROM message_media mm
           JOIN messages m ON m.id = mm.message_id
           WHERE mm.id = ?`
        )
        .get(payload.mediaId) as
        | { storage_path: string; mime_type: string; byte_size: number; is_unsent: number; is_view_once: number }
        | undefined;

      if (!media) {
        res.status(404).end();
        return;
      }

      if (payload.purpose !== 'admin_inspect') {
        if (media.is_unsent === 1) {
          res.status(404).json({ error: 'Media unavailable' });
          return;
        }
        if (media.is_view_once === 1 && payload.purpose !== 'view_once') {
          res.status(403).json({ error: 'Forbidden' });
          return;
        }
      }
      storagePath = media.storage_path;
      mimeType = media.mime_type;
    }

    const targetPath = path.resolve(resolvedMediaDir, path.basename(storagePath));
    if (!targetPath.startsWith(resolvedMediaDir + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).end();
      return;
    }

    const stat = fs.statSync(targetPath);
    const total = stat.size;
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', payload.purpose === 'view_once' ? 'private, no-store, max-age=0' : 'private, max-age=60');
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        if (start >= total || end < start) {
          res.status(416).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(targetPath, { start, end }).pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(targetPath).pipe(res);
  });

  // REPORTS (Normal users can report abuse)
  app.post('/api/reports', requireAuth, (req: AuthedRequest, res: Response) => {
    const reportedUserId = String(req.body?.reportedUserId || '');
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : null;
    const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId : null;
    const reason = String(req.body?.reason || '').trim();
    if (!reportedUserId || reason.length < 3) {
      res.status(400).json({ error: 'Reported user and reason (min 3 chars) are required.' });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO user_reports (id, reporter_id, reported_user_id, conversation_id, message_id, reason)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, req.authUser!.id, reportedUserId, conversationId, messageId, reason);
    res.status(201).json({ ok: true, reportId: id });
  });

  // FIRST-RUN ADMIN CLAIM (One-time atomic lock when zero admins exist)
  app.post('/api/admin/claim', requireAuth, (req: AuthedRequest, res: Response) => {
    const requiredKey = process.env.ADMIN_BOOTSTRAP_KEY?.trim();
    if (requiredKey) {
      const provided = String(req.body?.bootstrapKey || '').trim();
      if (provided !== requiredKey) {
        res.status(403).json({ error: 'Invalid admin bootstrap key.' });
        return;
      }
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const countRow = db.prepare('SELECT COUNT(*) as cnt FROM admin_roles').get() as { cnt: number };
      if (countRow.cnt > 0) {
        db.exec('ROLLBACK');
        res.status(403).json({ error: 'Initial administrator has already been claimed.' });
        return;
      }
      db.prepare('INSERT INTO admin_roles (user_id, role, granted_by) VALUES (?, \'super_admin\', ?)').run(
        req.authUser!.id,
        req.authUser!.id
      );
      db.prepare(
        `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason)
         VALUES (?, ?, 'claim_initial_admin', 'admin_roles', ?, 'First-run administrator initialization')`
      ).run(crypto.randomUUID(), req.authUser!.id, req.authUser!.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({ ok: true, adminRole: 'super_admin' });
  });

  // PROTECTED ADMIN ROUTES
  app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
    const totalUsers = (db.prepare('SELECT COUNT(*) as c FROM profiles WHERE status <> \'deleted\'').get() as { c: number }).c;
    const activeUsers = (db.prepare('SELECT COUNT(*) as c FROM profiles WHERE status = \'active\'').get() as { c: number }).c;
    const onlineUsers = (db.prepare('SELECT COUNT(*) as c FROM user_presence WHERE is_online = 1').get() as { c: number }).c;
    const totalConversations = (db.prepare('SELECT COUNT(*) as c FROM conversations').get() as { c: number }).c;
    const totalMessages = (db.prepare('SELECT COUNT(*) as c FROM messages').get() as { c: number }).c;
    const messagesToday = (db.prepare("SELECT COUNT(*) as c FROM messages WHERE date(created_at) = date('now')").get() as { c: number }).c;
    const imagesUploaded = (db.prepare("SELECT COUNT(*) as c FROM message_media WHERE media_kind = 'image'").get() as { c: number }).c;
    const videosUploaded = (db.prepare("SELECT COUNT(*) as c FROM message_media WHERE media_kind = 'video'").get() as { c: number }).c;
    const unsentCount = (db.prepare('SELECT COUNT(*) as c FROM unsent_message_archive').get() as { c: number }).c;
    const viewOnceOpened = (db.prepare("SELECT COUNT(*) as c FROM view_once_consumption WHERE status = 'opened'").get() as { c: number }).c;
    const viewOnceUnopened = (db.prepare("SELECT COUNT(*) as c FROM view_once_consumption WHERE status = 'unopened'").get() as { c: number }).c;
    const viewOnceExpired = (db.prepare("SELECT COUNT(*) as c FROM view_once_consumption WHERE status = 'expired'").get() as { c: number }).c;

    const dailySeries = db
      .prepare(
        `SELECT date(created_at) as day,
                COUNT(*) as messages,
                SUM(CASE WHEN message_type IN ('image', 'video') THEN 1 ELSE 0 END) as media
         FROM messages
         WHERE created_at >= datetime('now', '-6 days')
         GROUP BY date(created_at)
         ORDER BY day ASC`
      )
      .all() as Array<{ day: string; messages: number; media: number }>;

    res.json({
      stats: {
        totalUsers,
        activeUsers,
        onlineUsers,
        totalConversations,
        totalMessages,
        messagesToday,
        imagesUploaded,
        videosUploaded,
        unsentCount,
        viewOnce: {
          opened: viewOnceOpened,
          unopened: viewOnceUnopened,
          expired: viewOnceExpired,
        },
      },
      dailySeries,
    });
  });

  app.get('/api/admin/users', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = db
      .prepare(
        `SELECT p.id, p.username, p.display_name, p.avatar_url, p.status, p.created_at, p.last_active_at,
                COALESCE(up.is_online, 0) as is_online, ar.role as admin_role,
                (SELECT COUNT(*) FROM messages m WHERE m.sender_id = p.id) as message_count
         FROM profiles p
         LEFT JOIN user_presence up ON up.user_id = p.id
         LEFT JOIN admin_roles ar ON ar.user_id = p.id
         WHERE (? = '' OR lower(p.username) LIKE ? OR lower(p.display_name) LIKE ?)
         ORDER BY p.created_at DESC`
      )
      .all(q, `%${q}%`, `%${q}%`) as Array<{
      id: string;
      username: string;
      display_name: string;
      avatar_url: string | null;
      status: string;
      created_at: string;
      last_active_at: string;
      is_online: number;
      admin_role: string | null;
      message_count: number;
    }>;

    res.json({
      users: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        avatarUrl: r.avatar_url,
        status: r.status,
        createdAt: r.created_at,
        lastActiveAt: r.last_active_at,
        isOnline: r.is_online === 1,
        adminRole: r.admin_role,
        messageCount: r.message_count,
      })),
    });
  });

  app.post('/api/admin/users/:id/suspend', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const targetId = String(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required.' });
      return;
    }
    if (targetId === req.authUser!.id) {
      res.status(400).json({ error: 'You cannot suspend your own administrator account.' });
      return;
    }
    db.prepare('UPDATE profiles SET status = \'suspended\', token_version = token_version + 1, updated_at = datetime(\'now\') WHERE id = ?').run(targetId);
    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason)
       VALUES (?, ?, 'suspend_user', 'profile', ?, ?)`
    ).run(crypto.randomUUID(), req.authUser!.id, targetId, reason);
    disconnectUser(targetId, reason);
    res.json({ ok: true });
  });

  app.post('/api/admin/users/:id/reactivate', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const targetId = String(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required.' });
      return;
    }
    db.prepare('UPDATE profiles SET status = \'active\', updated_at = datetime(\'now\') WHERE id = ?').run(targetId);
    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason)
       VALUES (?, ?, 'reactivate_user', 'profile', ?, ?)`
    ).run(crypto.randomUUID(), req.authUser!.id, targetId, reason);
    res.json({ ok: true });
  });

  app.delete('/api/admin/users/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const targetId = String(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required.' });
      return;
    }
    if (targetId === req.authUser!.id) {
      res.status(400).json({ error: 'Cannot delete own administrator account.' });
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason)
         VALUES (?, ?, 'delete_user', 'profile', ?, ?)`
      ).run(crypto.randomUUID(), req.authUser!.id, targetId, reason);
      // Mark account permanently deleted while preserving referential audit integrity
      db.prepare(
        `UPDATE profiles
         SET status = 'deleted',
             display_name = 'Deleted User',
             username = 'deleted_' || substr(id, 1, 8),
             password_hash = NULL,
             google_sub = NULL,
             avatar_url = NULL,
             token_version = token_version + 1,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(targetId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    disconnectUser(targetId, 'Account permanently deleted');
    res.json({ ok: true });
  });

  app.get('/api/admin/users/:id/activity', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const targetId = String(req.params.id);
    const recentMessages = db
      .prepare(
        `SELECT id, conversation_id, message_type, is_view_once, is_unsent, created_at
         FROM messages WHERE sender_id = ? ORDER BY created_at DESC LIMIT 20`
      )
      .all(targetId);
    const auditLogs = db
      .prepare(
        `SELECT id, admin_id, action, reason, created_at
         FROM admin_audit_logs WHERE target_id = ? ORDER BY created_at DESC LIMIT 20`
      )
      .all(targetId);
    res.json({ recentMessages, auditLogs });
  });

  app.get('/api/admin/conversations', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const convs = db
      .prepare(
        `SELECT c.id, c.last_message_at, c.last_message_preview, c.created_at,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) as message_count,
                GROUP_CONCAT(p.username || '|' || p.display_name || '|' || p.id, ',') as participants_raw
         FROM conversations c
         JOIN conversation_participants cp ON cp.conversation_id = c.id
         JOIN profiles p ON p.id = cp.user_id
         GROUP BY c.id
         HAVING (? = '' OR lower(GROUP_CONCAT(p.username, ' ')) LIKE ? OR lower(GROUP_CONCAT(p.display_name, ' ')) LIKE ?)
         ORDER BY c.last_message_at DESC`
      )
      .all(q, `%${q}%`, `%${q}%`) as Array<{
      id: string;
      last_message_at: string;
      last_message_preview: string | null;
      created_at: string;
      message_count: number;
      participants_raw: string;
    }>;

    res.json({
      conversations: convs.map((c) => ({
        id: c.id,
        lastMessageAt: c.last_message_at,
        lastMessagePreview: c.last_message_preview,
        createdAt: c.created_at,
        messageCount: c.message_count,
        participants: (c.participants_raw || '').split(',').map((item) => {
          const [username, displayName, id] = item.split('|');
          return { id, username, displayName };
        }),
      })),
    });
  });

  app.post('/api/admin/conversations/:id/inspect', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const convId = String(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required before viewing private conversations.' });
      return;
    }

    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason)
       VALUES (?, ?, 'inspect_conversation', 'conversation', ?, ?)`
    ).run(crypto.randomUUID(), req.authUser!.id, convId, reason);

    const typeFilter = typeof req.body?.type === 'string' ? req.body.type : '';
    const searchFilter = typeof req.body?.search === 'string' ? req.body.search.trim().toLowerCase() : '';
    const dateFilter = typeof req.body?.date === 'string' ? req.body.date : '';

    const participants = db
      .prepare(
        `SELECT p.id, p.username, p.display_name, p.status
         FROM conversation_participants cp
         JOIN profiles p ON p.id = cp.user_id
         WHERE cp.conversation_id = ?`
      )
      .all(convId);

    const msgs = db
      .prepare(
        `SELECT m.id, m.sender_id, p.username as sender_username, m.message_type, m.body,
                m.is_view_once, m.is_unsent, m.unsent_at, m.created_at,
                ua.original_body as archived_body, mm.id as media_id, mm.mime_type
         FROM messages m
         JOIN profiles p ON p.id = m.sender_id
         LEFT JOIN unsent_message_archive ua ON ua.original_message_id = m.id
         LEFT JOIN message_media mm ON mm.message_id = m.id
         WHERE m.conversation_id = ?
           AND (? = '' OR m.message_type = ?)
           AND (? = '' OR date(m.created_at) = ?)
           AND (? = '' OR lower(COALESCE(m.body, ua.original_body, '')) LIKE ?)
         ORDER BY m.created_at ASC`
      )
      .all(convId, typeFilter, typeFilter, dateFilter, dateFilter, searchFilter, `%${searchFilter}%`) as Array<{
      id: string;
      sender_id: string;
      sender_username: string;
      message_type: string;
      body: string | null;
      is_view_once: number;
      is_unsent: number;
      unsent_at: string | null;
      created_at: string;
      archived_body: string | null;
      media_id: string | null;
      mime_type: string | null;
    }>;

    res.json({
      participants,
      messages: msgs.map((m) => ({
        id: m.id,
        senderId: m.sender_id,
        senderUsername: m.sender_username,
        messageType: m.message_type,
        body: m.is_unsent === 1 ? m.archived_body : m.body,
        isViewOnce: m.is_view_once === 1,
        isUnsent: m.is_unsent === 1,
        unsentAt: m.unsent_at,
        createdAt: m.created_at,
        mediaUrl: m.media_id
          ? `/api/media/access?token=${encodeURIComponent(
              signPayload<MediaAccessTokenPayload>({
                mediaId: m.media_id,
                userId: req.authUser!.id,
                purpose: 'admin_inspect',
                exp: Date.now() + 120 * 1000,
              })
            )}`
          : null,
        mimeType: m.mime_type,
      })),
    });
  });

  app.get('/api/admin/messages', requireAuth, requireAdmin, (req: Request, res: Response) => {
    const typeFilter = String(req.query.type || '');
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = db
      .prepare(
        `SELECT m.id, m.conversation_id, m.sender_id, p.username as sender_username,
                m.message_type, m.body, m.is_view_once, m.is_unsent, m.created_at
         FROM messages m
         JOIN profiles p ON p.id = m.sender_id
         WHERE (? = '' OR m.message_type = ?)
           AND (? = '' OR lower(COALESCE(m.body, '')) LIKE ? OR lower(p.username) LIKE ?)
         ORDER BY m.created_at DESC
         LIMIT 100`
      )
      .all(typeFilter, typeFilter, q, `%${q}%`, `%${q}%`);
    res.json({ messages: rows });
  });

  // ADMIN UNSENT ARCHIVE (Metadata first; content/media requires audit reason!)
  app.get('/api/admin/unsent-messages', requireAuth, requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT ua.id, ua.original_message_id, ua.conversation_id, ua.message_type,
                ua.original_created_at, ua.unsent_at, ua.original_mime_type,
                s.username as sender_username, r.username as recipient_username, a.username as actor_username
         FROM unsent_message_archive ua
         JOIN profiles s ON s.id = ua.sender_id
         LEFT JOIN profiles r ON r.id = ua.recipient_id
         JOIN profiles a ON a.id = ua.unsend_actor_id
         ORDER BY ua.unsent_at DESC
         LIMIT 100`
      )
      .all();
    res.json({ records: rows });
  });

  app.post('/api/admin/unsent-messages/:id/inspect', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const archiveId = String(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required to inspect unsent content.' });
      return;
    }

    const record = db
      .prepare(
        `SELECT ua.*, mm.id as media_id
         FROM unsent_message_archive ua
         LEFT JOIN message_media mm ON mm.message_id = ua.original_message_id
         WHERE ua.id = ?`
      )
      .get(archiveId) as
      | {
          id: string;
          original_message_id: string;
          original_body: string | null;
          original_mime_type: string | null;
          original_metadata: string;
          media_id: string | null;
        }
      | undefined;

    if (!record) {
      res.status(404).json({ error: 'Archive record not found.' });
      return;
    }

    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason, metadata)
       VALUES (?, ?, 'inspect_unsent_message', 'unsent_message_archive', ?, ?, ?)`
    ).run(crypto.randomUUID(), req.authUser!.id, archiveId, reason, JSON.stringify({ messageId: record.original_message_id }));

    const signedUrl = record.media_id
      ? `/api/media/access?token=${encodeURIComponent(
          signPayload<MediaAccessTokenPayload>({
            mediaId: record.media_id,
            userId: req.authUser!.id,
            purpose: 'admin_inspect',
            exp: Date.now() + 90 * 1000,
          })
        )}`
      : null;

    res.json({
      originalBody: record.original_body,
      originalMimeType: record.original_mime_type,
      metadata: JSON.parse(record.original_metadata || '{}'),
      signedUrl,
    });
  });

  // ADMIN VIEW ONCE ARCHIVE
  app.get('/api/admin/view-once', requireAuth, requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT vo.*, s.username as sender_username, r.username as recipient_username
         FROM view_once_consumption vo
         JOIN profiles s ON s.id = vo.sender_id
         JOIN profiles r ON r.id = vo.recipient_id
         ORDER BY vo.created_at DESC
         LIMIT 100`
      )
      .all();
    res.json({ records: rows });
  });

  app.post('/api/admin/view-once/:messageId/inspect', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const messageId = String(req.params.messageId);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required to inspect View Once media.' });
      return;
    }

    const media = db.prepare('SELECT id, mime_type, media_kind FROM message_media WHERE message_id = ?').get(messageId) as
      | { id: string; mime_type: string; media_kind: string }
      | undefined;

    if (!media) {
      res.status(404).json({ error: 'Media record not found.' });
      return;
    }

    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason)
       VALUES (?, ?, 'inspect_view_once_media', 'view_once_consumption', ?, ?)`
    ).run(crypto.randomUUID(), req.authUser!.id, messageId, reason);

    const signedUrl = `/api/media/access?token=${encodeURIComponent(
      signPayload<MediaAccessTokenPayload>({
        mediaId: media.id,
        userId: req.authUser!.id,
        purpose: 'admin_inspect',
        exp: Date.now() + 90 * 1000,
      })
    )}`;

    res.json({ signedUrl, mimeType: media.mime_type, mediaKind: media.media_kind });
  });

  // ADMIN MEDIA LIBRARY
  app.get('/api/admin/media', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT mm.id, mm.message_id, mm.mime_type, mm.media_kind, mm.byte_size, mm.created_at,
                m.is_view_once, m.is_unsent, p.username as uploader_username
         FROM message_media mm
         JOIN messages m ON m.id = mm.message_id
         JOIN profiles p ON p.id = mm.uploader_id
         ORDER BY mm.created_at DESC
         LIMIT 60`
      )
      .all() as Array<{
      id: string;
      message_id: string;
      mime_type: string;
      media_kind: string;
      byte_size: number;
      created_at: string;
      is_view_once: number;
      is_unsent: number;
      uploader_username: string;
    }>;

    res.json({
      items: rows.map((r) => ({
        ...r,
        isViewOnce: r.is_view_once === 1,
        isUnsent: r.is_unsent === 1,
        previewUrl:
          r.is_view_once === 0 && r.is_unsent === 0
            ? `/api/media/access?token=${encodeURIComponent(
                signPayload<MediaAccessTokenPayload>({
                  mediaId: r.id,
                  userId: req.authUser!.id,
                  purpose: 'admin_inspect',
                  exp: Date.now() + 120 * 1000,
                })
              )}`
            : null,
      })),
    });
  });

  // ADMIN REPORTS
  app.get('/api/admin/reports', requireAuth, requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT ur.*, rep.username as reporter_username, tgt.username as reported_username
         FROM user_reports ur
         JOIN profiles rep ON rep.id = ur.reporter_id
         JOIN profiles tgt ON tgt.id = ur.reported_user_id
         ORDER BY ur.created_at DESC`
      )
      .all();
    res.json({ reports: rows });
  });

  app.post('/api/admin/reports/:id/status', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const reportId = String(req.params.id);
    const status = String(req.body?.status || '');
    const reason = String(req.body?.reason || '').trim();
    if (!['reviewed', 'resolved', 'dismissed'].includes(status) || reason.length < 3) {
      res.status(400).json({ error: 'Valid status and audit reason required.' });
      return;
    }
    db.prepare('UPDATE user_reports SET status = ?, reviewed_by = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
      status,
      req.authUser!.id,
      reportId
    );
    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason, metadata)
       VALUES (?, ?, 'update_report_status', 'user_reports', ?, ?, ?)`
    ).run(crypto.randomUUID(), req.authUser!.id, reportId, reason, JSON.stringify({ status }));
    res.json({ ok: true });
  });

  // ADMIN AUDIT LOGS
  app.get('/api/admin/audit-logs', requireAuth, requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT l.*, p.username as admin_username
         FROM admin_audit_logs l
         JOIN profiles p ON p.id = l.admin_id
         ORDER BY l.created_at DESC
         LIMIT 200`
      )
      .all();
    res.json({ logs: rows });
  });

  // ADMIN SETTINGS
  app.get('/api/admin/settings', requireAuth, requireAdmin, (_req, res) => {
    res.json({ settings: getSettings() });
  });

  app.patch('/api/admin/settings', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
    const retention = Number(req.body?.view_once_retention_hours);
    const maxMb = Number(req.body?.max_upload_mb);
    const allowReg = req.body?.allow_registration ? 1 : 0;
    const reason = String(req.body?.reason || '').trim();

    if (reason.length < 3) {
      res.status(400).json({ error: 'Audit reason (min 3 chars) required when updating system settings.' });
      return;
    }
    if (!Number.isFinite(retention) || retention < 1 || retention > 720) {
      res.status(400).json({ error: 'View Once retention must be between 1 and 720 hours.' });
      return;
    }
    if (!Number.isFinite(maxMb) || maxMb < 1 || maxMb > 50) {
      res.status(400).json({ error: 'Max upload size must be between 1 and 50 MB.' });
      return;
    }

    db.prepare(
      `UPDATE app_settings
       SET view_once_retention_hours = ?, max_upload_mb = ?, allow_registration = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = 1`
    ).run(retention, maxMb, allowReg, req.authUser!.id);

    db.prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, reason, metadata)
       VALUES (?, ?, 'update_settings', 'app_settings', '1', ?, ?)`
    ).run(
      crypto.randomUUID(),
      req.authUser!.id,
      reason,
      JSON.stringify({ view_once_retention_hours: retention, max_upload_mb: maxMb, allow_registration: allowReg === 1 })
    );

    res.json({ settings: getSettings() });
  });

  // WEBSOCKET SERVER ATTACHMENT
  function attachWebSockets(httpServer: HttpServer): WebSocketServer {
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (request, socket, head) => {
      const reqUrl = new URL(request.url || '/', 'http://localhost');
      if (reqUrl.pathname !== '/ws') return;

      let token = reqUrl.searchParams.get('token') || undefined;
      if (!token) {
        token = parseCookies(request.headers.cookie)[SESSION_COOKIE_NAME];
      }
      const resolved = resolveTokenUser(token);
      if (!resolved) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, resolved.user.id);
      });
    });

    wss.on('connection', (ws: WebSocket, userId: string) => {
      let set = socketsByUser.get(userId);
      if (!set) {
        set = new Set();
        socketsByUser.set(userId, set);
      }
      set.add(ws);

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO user_presence (user_id, is_online, last_seen_at, updated_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET is_online = 1, last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at`
      ).run(userId, nowIso, nowIso);

      // Mark pending 'sent' messages to this user as 'delivered'
      const undelivered = db
        .prepare(
          `SELECT mr.message_id, m.conversation_id, m.sender_id
           FROM message_receipts mr
           JOIN messages m ON m.id = mr.message_id
           WHERE mr.user_id = ? AND mr.status = 'sent' AND m.is_unsent = 0`
        )
        .all(userId) as Array<{ message_id: string; conversation_id: string; sender_id: string }>;

      if (undelivered.length > 0) {
        db.prepare(`UPDATE message_receipts SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE user_id = ? AND status = 'sent'`).run(
          nowIso,
          nowIso,
          userId
        );
        for (const item of undelivered) {
          broadcastToUsers([item.sender_id], 'message:receipt', {
            conversationId: item.conversation_id,
            messageId: item.message_id,
            status: 'delivered',
          });
        }
      }

      broadcastAllOnline('presence:update', { userId, isOnline: true, lastSeenAt: nowIso });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as { event?: string; payload?: { conversationId?: string; isTyping?: boolean } };
          if (msg.event === 'typing' && msg.payload?.conversationId) {
            const convId = msg.payload.conversationId;
            const isTyping = Boolean(msg.payload.isTyping);
            const peers = db
              .prepare('SELECT user_id FROM conversation_participants WHERE conversation_id = ?')
              .all(convId) as Array<{ user_id: string }>;
            if (!peers.some((p) => p.user_id === userId)) return;
            const peerIds = peers.filter((p) => p.user_id !== userId).map((p) => p.user_id);
            broadcastToUsers(peerIds, 'typing:update', { conversationId: convId, userId, isTyping });
          } else if (msg.event === 'ping') {
            ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
          }
        } catch {
          // Ignore malformed WS frames
        }
      });

      ws.on('close', () => {
        const userSet = socketsByUser.get(userId);
        if (userSet) {
          userSet.delete(ws);
          if (userSet.size === 0) {
            socketsByUser.delete(userId);
            const seenAt = new Date().toISOString();
            db.prepare('UPDATE user_presence SET is_online = 0, last_seen_at = ?, updated_at = ? WHERE user_id = ?').run(
              seenAt,
              seenAt,
              userId
            );
            broadcastAllOnline('presence:update', { userId, isOnline: false, lastSeenAt: seenAt });
          }
        }
      });
    });

    return wss;
  }

  return {
    app,
    db,
    broadcastToUsers,
    disconnectUser,
    attachWebSockets,
  };
}
