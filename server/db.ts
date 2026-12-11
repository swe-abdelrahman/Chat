import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      email TEXT UNIQUE,
      password_hash TEXT,
      google_sub TEXT UNIQUE,
      avatar_url TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
      token_version INTEGER NOT NULL DEFAULT 1,
      last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_profiles_username ON profiles(username);
    CREATE INDEX IF NOT EXISTS idx_profiles_status ON profiles(status);

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      direct_pair_key TEXT UNIQUE,
      created_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      last_message_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_message_preview TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_last_msg ON conversations(last_message_at DESC);

    CREATE TABLE IF NOT EXISTS conversation_participants (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
      last_read_at TEXT,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (conversation_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_conv_participants_user ON conversation_participants(user_id, conversation_id);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      message_type TEXT NOT NULL CHECK (message_type IN ('text', 'image', 'video')),
      body TEXT,
      is_view_once INTEGER NOT NULL DEFAULT 0 CHECK (is_view_once IN (0, 1)),
      is_unsent INTEGER NOT NULL DEFAULT 0 CHECK (is_unsent IN (0, 1)),
      unsent_at TEXT,
      reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conv_page ON messages(conversation_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pending_uploads (
      id TEXT PRIMARY KEY,
      uploader_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video')),
      byte_size INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      duration_seconds REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS message_media (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      uploader_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime')),
      media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video')),
      byte_size INTEGER NOT NULL CHECK (byte_size > 0),
      width INTEGER,
      height INTEGER,
      duration_seconds REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_message_media_uploader ON message_media(uploader_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS message_receipts (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'read')),
      delivered_at TEXT,
      read_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS user_presence (
      user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      is_online INTEGER NOT NULL DEFAULT 0 CHECK (is_online IN (0, 1)),
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS typing_status (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      is_typing INTEGER NOT NULL DEFAULT 0 CHECK (is_typing IN (0, 1)),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (conversation_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS unsent_message_archive (
      id TEXT PRIMARY KEY,
      original_message_id TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      recipient_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      message_type TEXT NOT NULL CHECK (message_type IN ('text', 'image', 'video')),
      original_body TEXT,
      original_storage_path TEXT,
      original_mime_type TEXT,
      original_metadata TEXT NOT NULL DEFAULT '{}',
      original_created_at TEXT NOT NULL,
      unsend_actor_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      unsent_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_unsent_archive_unsent_at ON unsent_message_archive(unsent_at DESC);

    CREATE TABLE IF NOT EXISTS view_once_consumption (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      recipient_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video')),
      status TEXT NOT NULL DEFAULT 'unopened' CHECK (status IN ('unopened', 'opened', 'expired')),
      first_opened_at TEXT,
      consumed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_roles (
      user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('super_admin', 'moderator', 'auditor')),
      granted_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS user_reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      reported_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed')),
      reviewed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      view_once_retention_hours INTEGER NOT NULL DEFAULT 72,
      max_upload_mb INTEGER NOT NULL DEFAULT 20,
      allow_registration INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT OR IGNORE INTO app_settings (id, view_once_retention_hours, max_upload_mb, allow_registration)
    VALUES (1, 72, 20, 1);

    CREATE TABLE IF NOT EXISTS firebase_media_blobs (
      id TEXT PRIMARY KEY,
      uploader_uid TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video')),
      byte_size INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS firebase_view_once_grants (
      msg_id TEXT PRIMARY KEY,
      recipient_uid TEXT NOT NULL,
      granted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  return db;
}
