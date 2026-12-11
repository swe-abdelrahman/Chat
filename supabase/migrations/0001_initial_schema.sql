-- INBOX: Normalized PostgreSQL Schema for Supabase
-- Migration 0001: Core tables, foreign keys, check constraints, and pagination indexes

create extension if not exists "pgcrypto";
create extension if not exists "pg_trgm";

-- 1. Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null check (char_length(display_name) between 1 and 50),
  avatar_url text,
  status text not null default 'active' check (status in ('active', 'suspended', 'deleted')),
  last_active_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_username_trgm on public.profiles using gin (username gin_trgm_ops);
create index if not exists idx_profiles_display_name_trgm on public.profiles using gin (display_name gin_trgm_ops);
create index if not exists idx_profiles_status on public.profiles (status);

-- 2. Conversations (1-to-1 private conversations with canonical pair key)
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  direct_pair_key text unique,
  created_by uuid not null references public.profiles(id) on delete restrict,
  last_message_at timestamptz not null default now(),
  last_message_preview text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_conversations_last_message_at on public.conversations (last_message_at desc);

-- 3. Conversation Participants
create table if not exists public.conversation_participants (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  unread_count integer not null default 0 check (unread_count >= 0),
  last_read_at timestamptz,
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create index if not exists idx_conv_participants_user on public.conversation_participants (user_id, conversation_id);

-- 4. Messages
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete restrict,
  message_type text not null check (message_type in ('text', 'image', 'video')),
  body text check (body is null or char_length(body) <= 4000),
  is_view_once boolean not null default false,
  is_unsent boolean not null default false,
  unsent_at timestamptz,
  reply_to_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_conv_pagination on public.messages (conversation_id, created_at desc, id desc) where is_unsent = false;
create index if not exists idx_messages_sender on public.messages (sender_id, created_at desc);

-- 5. Message Media (Private storage metadata)
create table if not exists public.message_media (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null unique references public.messages(id) on delete cascade,
  uploader_id uuid not null references public.profiles(id) on delete restrict,
  storage_bucket text not null default 'chat-media',
  storage_path text not null,
  thumbnail_path text,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime')),
  media_kind text not null check (media_kind in ('image', 'video')),
  byte_size bigint not null check (byte_size > 0 and byte_size <= 26214400),
  width integer,
  height integer,
  duration_seconds numeric,
  created_at timestamptz not null default now()
);

create index if not exists idx_message_media_uploader on public.message_media (uploader_id, created_at desc);

-- 6. Message Receipts
create table if not exists public.message_receipts (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null check (status in ('sent', 'delivered', 'read')),
  delivered_at timestamptz,
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create index if not exists idx_receipts_user_status on public.message_receipts (user_id, status);

-- 7. User Presence
create table if not exists public.user_presence (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  is_online boolean not null default false,
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. Typing Status
create table if not exists public.typing_status (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  is_typing boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

-- 9. Unsent Message Archive (Protected Admin-Only Audit Table)
create table if not exists public.unsent_message_archive (
  id uuid primary key default gen_random_uuid(),
  original_message_id uuid not null unique,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete restrict,
  recipient_id uuid references public.profiles(id) on delete set null,
  message_type text not null check (message_type in ('text', 'image', 'video')),
  original_body text,
  original_storage_path text,
  original_mime_type text,
  original_metadata jsonb not null default '{}'::jsonb,
  original_created_at timestamptz not null,
  unsend_actor_id uuid not null references public.profiles(id) on delete restrict,
  unsent_at timestamptz not null default now()
);

create index if not exists idx_unsent_archive_unsent_at on public.unsent_message_archive (unsent_at desc);
create index if not exists idx_unsent_archive_sender on public.unsent_message_archive (sender_id);

-- 10. View Once Consumption (Atomic single-open state & expiration)
create table if not exists public.view_once_consumption (
  message_id uuid primary key references public.messages(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete restrict,
  recipient_id uuid not null references public.profiles(id) on delete restrict,
  media_kind text not null check (media_kind in ('image', 'video')),
  status text not null default 'unopened' check (status in ('unopened', 'opened', 'expired')),
  first_opened_at timestamptz,
  consumed_by uuid references public.profiles(id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_view_once_status on public.view_once_consumption (status, expires_at);

-- 11. Admin Roles
create table if not exists public.admin_roles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role text not null check (role in ('super_admin', 'moderator', 'auditor')),
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 12. Admin Audit Logs (Immutable)
create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references public.profiles(id) on delete restrict,
  action text not null,
  target_type text not null,
  target_id text not null,
  reason text not null check (char_length(trim(reason)) >= 3),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_admin_audit_created on public.admin_audit_logs (created_at desc);

-- 13. User Reports
create table if not exists public.user_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reported_user_id uuid not null references public.profiles(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  message_id uuid references public.messages(id) on delete set null,
  reason text not null check (char_length(trim(reason)) >= 3),
  status text not null default 'open' check (status in ('open', 'reviewed', 'resolved', 'dismissed')),
  reviewed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 14. App Settings
create table if not exists public.app_settings (
  id integer primary key default 1 check (id = 1),
  view_once_retention_hours integer not null default 72 check (view_once_retention_hours between 1 and 720),
  max_upload_mb integer not null default 20 check (max_upload_mb between 1 and 50),
  allow_registration boolean not null default true,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Enable Realtime on messaging tables (NEVER on unsent_message_archive or admin tables)
alter publication supabase_realtime add table public.messages;
alter publication supabase_realtime add table public.message_receipts;
alter publication supabase_realtime add table public.user_presence;
alter publication supabase_realtime add table public.typing_status;
alter publication supabase_realtime add table public.view_once_consumption;
alter publication supabase_realtime add table public.conversation_participants;
