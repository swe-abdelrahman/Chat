import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createDatabase } from '../server/db.js';
import { createServerApp } from '../server/app.js';

// Minimal valid 1x1 PNG buffer with authentic PNG magic bytes
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fe0dcce5390000000049454e44ae426082',
  'hex'
);

let baseUrl = '';
let wsBaseUrl = '';
let httpServer: http.Server;
let tempDir: string;

async function api(pathUrl: string, opts: { method?: string; token?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = {
    'X-Requested-With': 'INBOX-Test',
    ...(opts.headers || {}),
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let reqBody: any;
  if (opts.raw) {
    reqBody = opts.raw;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    reqBody = JSON.stringify(opts.body);
  }
  const resp = await fetch(`${baseUrl}${pathUrl}`, {
    method: opts.method || 'GET',
    headers,
    body: reqBody,
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: resp.status, data: json };
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-test-'));
  const db = createDatabase(':memory:');
  const { app, attachWebSockets } = createServerApp(db, path.join(tempDir, 'media'));
  httpServer = http.createServer(app);
  attachWebSockets(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('INBOX End-to-End Platform Verification', () => {
  let aliceToken = '';
  let aliceId = '';
  let bobToken = '';
  let bobId = '';
  let charlieToken = '';
  let charlieId = '';
  let convId = '';
  let textMsgId = '';
  let viewOnceMsgId = '';

  it('registers users, enforces password rules, and supports password reset', async () => {
    const bad = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', displayName: 'Alice', password: 'password123', confirmPassword: 'mismatch' },
    });
    expect(bad.status).toBe(400);

    const regAlice = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', displayName: 'Alice Chen', password: 'password123', confirmPassword: 'password123' },
    });
    expect(regAlice.status).toBe(201);
    aliceToken = regAlice.data.token;
    aliceId = regAlice.data.user.id;

    const regBob = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'bob', displayName: 'Bob Patel', password: 'password123', confirmPassword: 'password123' },
    });
    expect(regBob.status).toBe(201);
    bobToken = regBob.data.token;
    bobId = regBob.data.user.id;

    const regCharlie = await api('/api/auth/register', {
      method: 'POST',
      body: { username: 'charlie', displayName: 'Charlie', password: 'password123', confirmPassword: 'password123' },
    });
    expect(regCharlie.status).toBe(201);
    charlieToken = regCharlie.data.token;
    charlieId = regCharlie.data.user.id;

    // Forgot & reset flow
    const forgot = await api('/api/auth/forgot-password', { method: 'POST', body: { username: 'bob' } });
    expect(forgot.status).toBe(200);
    expect(forgot.data.resetToken).toBeTruthy();

    const reset = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { token: forgot.data.resetToken, newPassword: 'newpassword456', confirmPassword: 'newpassword456' },
    });
    expect(reset.status).toBe(200);

    const loginBob = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'bob', password: 'newpassword456' },
    });
    expect(loginBob.status).toBe(200);
    bobToken = loginBob.data.token;
  });

  it('creates 1-to-1 conversation, isolates third parties, and delivers messages in real time over WebSocket', async () => {
    const convRes = await api('/api/conversations/direct', {
      method: 'POST',
      token: aliceToken,
      body: { targetUserId: bobId },
    });
    expect(convRes.status).toBe(201);
    convId = convRes.data.conversationId;

    // Charlie cannot read Alice & Bob's conversation
    const unauthorizedRead = await api(`/api/conversations/${convId}/messages`, { token: charlieToken });
    expect(unauthorizedRead.status).toBe(403);

    // Connect Bob to WebSocket and wait for real-time message:new
    const bobWs = new WebSocket(`${wsBaseUrl}/ws?token=${encodeURIComponent(bobToken)}`);
    await new Promise<void>((resolve) => bobWs.once('open', () => resolve()));

    const wsEventPromise = new Promise<any>((resolve) => {
      bobWs.on('message', (raw) => {
        const parsed = JSON.parse(String(raw));
        if (parsed.event === 'message:new') resolve(parsed.payload);
      });
    });

    const sent = await api(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: aliceToken,
      body: { body: 'Hello Bob in real time!' },
    });
    expect(sent.status).toBe(201);
    textMsgId = sent.data.message.id;

    const wsPayload = await wsEventPromise;
    expect(wsPayload.message.id).toBe(textMsgId);
    expect(wsPayload.message.body).toBe('Hello Bob in real time!');

    bobWs.close();
  });

  it('validates media magic bytes, issues short-lived signed URLs, and enforces single-open View Once', async () => {
    // Reject spoofed file masquerading as PNG
    const spoofed = await api('/api/media/upload', {
      method: 'POST',
      token: aliceToken,
      raw: Buffer.from('MZ_NOT_A_PNG_EXECUTABLE_PAYLOAD'),
      headers: { 'X-Mime-Type': 'image/png', 'Content-Type': 'image/png' },
    });
    expect(spoofed.status).toBe(400);

    // Valid PNG upload for View Once
    const upload = await api('/api/media/upload', {
      method: 'POST',
      token: aliceToken,
      raw: VALID_PNG,
      headers: { 'X-Mime-Type': 'image/png', 'Content-Type': 'image/png' },
    });
    expect(upload.status).toBe(201);

    const sentVo = await api(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: aliceToken,
      body: { uploadId: upload.data.uploadId, isViewOnce: true },
    });
    expect(sentVo.status).toBe(201);
    viewOnceMsgId = sentVo.data.message.id;

    // Standard media sign endpoint must reject View Once
    const standardSignBlocked = await api('/api/media/sign', {
      method: 'POST',
      token: bobToken,
      body: { messageId: viewOnceMsgId },
    });
    expect(standardSignBlocked.status).toBe(403);

    // Sender cannot consume their own View Once
    const senderConsumeBlocked = await api(`/api/messages/${viewOnceMsgId}/consume-view-once`, {
      method: 'POST',
      token: aliceToken,
    });
    expect(senderConsumeBlocked.status).toBe(403);

    // Recipient consumes View Once once -> succeeds
    const firstConsume = await api(`/api/messages/${viewOnceMsgId}/consume-view-once`, {
      method: 'POST',
      token: bobToken,
    });
    expect(firstConsume.status).toBe(200);
    expect(firstConsume.data.signedUrl).toContain('/api/media/access?token=');

    // Fetch actual bytes via signed URL
    const mediaResp = await fetch(`${baseUrl}${firstConsume.data.signedUrl}`);
    expect(mediaResp.status).toBe(200);

    // Reopening the same View Once must be rejected (410 Gone)
    const secondConsume = await api(`/api/messages/${viewOnceMsgId}/consume-view-once`, {
      method: 'POST',
      token: bobToken,
    });
    expect(secondConsume.status).toBe(410);
  });

  it('archives unsent messages to protected vault and blocks ordinary users from admin endpoints', async () => {
    const unsend = await api(`/api/messages/${textMsgId}/unsend`, {
      method: 'POST',
      token: aliceToken,
    });
    expect(unsend.status).toBe(200);

    // Normal user history no longer contains the unsent message
    const bobHistory = await api(`/api/conversations/${convId}/messages`, { token: bobToken });
    expect(bobHistory.status).toBe(200);
    expect(bobHistory.data.messages.some((m: any) => m.id === textMsgId)).toBe(false);

    // Ordinary user cannot access admin archives or overview
    const bobAdminUnsent = await api('/api/admin/unsent-messages', { token: bobToken });
    expect(bobAdminUnsent.status).toBe(403);
    const bobAdminOverview = await api('/api/admin/overview', { token: bobToken });
    expect(bobAdminOverview.status).toBe(403);
  });

  it('enforces admin RBAC, one-time claim lock, mandatory audit reason, and user suspension', async () => {
    const claimAlice = await api('/api/admin/claim', { method: 'POST', token: aliceToken, body: {} });
    expect(claimAlice.status).toBe(200);

    // Second claim attempt by Bob must be permanently blocked
    const claimBob = await api('/api/admin/claim', { method: 'POST', token: bobToken, body: {} });
    expect(claimBob.status).toBe(403);

    const unsentList = await api('/api/admin/unsent-messages', { token: aliceToken });
    expect(unsentList.status).toBe(200);
    expect(unsentList.data.records.length).toBe(1);
    const archiveId = unsentList.data.records[0].id;

    // Inspect without reason fails
    const noReason = await api(`/api/admin/unsent-messages/${archiveId}/inspect`, {
      method: 'POST',
      token: aliceToken,
      body: { reason: '' },
    });
    expect(noReason.status).toBe(400);

    // Inspect with valid reason reveals original message and logs audit event
    const withReason = await api(`/api/admin/unsent-messages/${archiveId}/inspect`, {
      method: 'POST',
      token: aliceToken,
      body: { reason: 'Abuse investigation #104' },
    });
    expect(withReason.status).toBe(200);
    expect(withReason.data.originalBody).toBe('Hello Bob in real time!');

    const logs = await api('/api/admin/audit-logs', { token: aliceToken });
    expect(logs.status).toBe(200);
    expect(logs.data.logs.some((l: any) => l.action === 'inspect_unsent_message')).toBe(true);

    // Suspend Charlie -> Charlie's token immediately rejected
    const suspend = await api(`/api/admin/users/${charlieId}/suspend`, {
      method: 'POST',
      token: aliceToken,
      body: { reason: 'Spam enforcement' },
    });
    expect(suspend.status).toBe(200);

    const charlieSession = await api('/api/auth/session', { token: charlieToken });
    expect(charlieSession.data.authenticated).toBe(false);
  });
});
