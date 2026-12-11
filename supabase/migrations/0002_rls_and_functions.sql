-- Migration 0002: Strict Row Level Security & Atomic Security-Definer Functions

alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_participants enable row level security;
alter table public.messages enable row level security;
alter table public.message_media enable row level security;
alter table public.message_receipts enable row level security;
alter table public.user_presence enable row level security;
alter table public.typing_status enable row level security;
alter table public.unsent_message_archive enable row level security;
alter table public.view_once_consumption enable row level security;
alter table public.admin_roles enable row level security;
alter table public.admin_audit_logs enable row level security;
alter table public.user_reports enable row level security;
alter table public.app_settings enable row level security;

-- Helper: Check if user is active (not suspended/deleted)
create or replace function public.is_active_user(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = uid and status = 'active'
  );
$$;

-- Helper: Check if user holds an admin role
create or replace function public.is_admin(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admin_roles ar
    join public.profiles p on p.id = ar.user_id
    where ar.user_id = uid and p.status = 'active'
  );
$$;

-- Helper: Check conversation membership
create or replace function public.is_conversation_member(cid uuid, uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.conversation_participants
    where conversation_id = cid and user_id = uid
  );
$$;

-- PROFILES RLS
create policy "Active users can search active profiles"
  on public.profiles for select
  to authenticated
  using (status = 'active' or id = auth.uid() or public.is_admin(auth.uid()));

create policy "Users can create own profile"
  on public.profiles for insert
  to authenticated
  with check (id = auth.uid());

create policy "Users can update own display name and avatar"
  on public.profiles for update
  to authenticated
  using (id = auth.uid() and status = 'active')
  with check (id = auth.uid() and status = 'active');

-- CONVERSATIONS & PARTICIPANTS RLS
create policy "Participants can view their conversations"
  on public.conversations for select
  to authenticated
  using (public.is_conversation_member(id, auth.uid()) and public.is_active_user(auth.uid()));

create policy "Participants can view conversation roster"
  on public.conversation_participants for select
  to authenticated
  using (public.is_conversation_member(conversation_id, auth.uid()) and public.is_active_user(auth.uid()));

create policy "Participants can update own read cursor"
  on public.conversation_participants for update
  to authenticated
  using (user_id = auth.uid() and public.is_active_user(auth.uid()))
  with check (user_id = auth.uid());

-- MESSAGES RLS (Strictly blocks unsent messages from ordinary users)
create policy "Participants read non-unsent messages"
  on public.messages for select
  to authenticated
  using (
    is_unsent = false
    and public.is_conversation_member(conversation_id, auth.uid())
    and public.is_active_user(auth.uid())
  );

create policy "Participants send messages in their conversations"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and is_unsent = false
    and public.is_conversation_member(conversation_id, auth.uid())
    and public.is_active_user(auth.uid())
  );

-- MESSAGE MEDIA RLS (Blocks unsent media)
create policy "Participants read non-unsent media metadata"
  on public.message_media for select
  to authenticated
  using (
    exists (
      select 1 from public.messages m
      where m.id = message_id
        and m.is_unsent = false
        and public.is_conversation_member(m.conversation_id, auth.uid())
    )
    and public.is_active_user(auth.uid())
  );

create policy "Uploader attaches media to own message"
  on public.message_media for insert
  to authenticated
  with check (uploader_id = auth.uid() and public.is_active_user(auth.uid()));

-- RECEIPTS, PRESENCE, TYPING, VIEW ONCE
create policy "Participants manage receipts"
  on public.message_receipts for all
  to authenticated
  using (
    exists (
      select 1 from public.messages m
      where m.id = message_id and public.is_conversation_member(m.conversation_id, auth.uid())
    )
  )
  with check (user_id = auth.uid());

create policy "Authenticated read presence"
  on public.user_presence for select
  to authenticated
  using (public.is_active_user(auth.uid()));

create policy "Users upsert own presence"
  on public.user_presence for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "Participants read and update typing"
  on public.typing_status for all
  to authenticated
  using (public.is_conversation_member(conversation_id, auth.uid()))
  with check (user_id = auth.uid() and public.is_conversation_member(conversation_id, auth.uid()));

create policy "Participants read view once status"
  on public.view_once_consumption for select
  to authenticated
  using (sender_id = auth.uid() or recipient_id = auth.uid());

create policy "Users submit reports"
  on public.user_reports for insert
  to authenticated
  with check (reporter_id = auth.uid() and public.is_active_user(auth.uid()));

create policy "Users read public settings"
  on public.app_settings for select
  to authenticated
  using (true);

-- UNSENT ARCHIVE & ADMIN TABLES: ZERO direct access for ordinary users!
-- All access to unsent_message_archive, admin_roles, and admin_audit_logs
-- happens strictly via service_role Edge Functions after verifying admin_roles + logging audit reason.
create policy "Only admins read admin_roles self"
  on public.admin_roles for select
  to authenticated
  using (user_id = auth.uid());

-- ATOMIC FUNCTION: Get or create 1-to-1 conversation
create or replace function public.get_or_create_direct_conversation(p_target_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_pair_key text;
  v_conv_id uuid;
begin
  if v_me is null or not public.is_active_user(v_me) then
    raise exception 'Unauthorized or suspended account';
  end if;
  if v_me = p_target_user_id then
    raise exception 'Cannot start conversation with yourself';
  end if;
  if not public.is_active_user(p_target_user_id) then
    raise exception 'Target user unavailable';
  end if;

  if v_me::text < p_target_user_id::text then
    v_pair_key := v_me::text || ':' || p_target_user_id::text;
  else
    v_pair_key := p_target_user_id::text || ':' || v_me::text;
  end if;

  select id into v_conv_id from public.conversations where direct_pair_key = v_pair_key;
  if v_conv_id is not null then
    return v_conv_id;
  end if;

  insert into public.conversations (direct_pair_key, created_by)
  values (v_pair_key, v_me)
  on conflict (direct_pair_key) do update set updated_at = now()
  returning id into v_conv_id;

  insert into public.conversation_participants (conversation_id, user_id)
  values (v_conv_id, v_me), (v_conv_id, p_target_user_id)
  on conflict do nothing;

  return v_conv_id;
end;
$$;

-- ATOMIC FUNCTION: Unsend Message (Archives content first, wipes client-visible payload)
create or replace function public.unsend_message_atomic(p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_msg public.messages%rowtype;
  v_media public.message_media%rowtype;
  v_recipient uuid;
begin
  if v_me is null or not public.is_active_user(v_me) then
    raise exception 'Unauthorized';
  end if;

  select * into v_msg from public.messages where id = p_message_id for update;
  if not found then
    raise exception 'Message not found';
  end if;
  if v_msg.sender_id <> v_me then
    raise exception 'Only the sender can unsend this message';
  end if;
  if v_msg.is_unsent then
    return jsonb_build_object('ok', true, 'already_unsent', true);
  end if;

  select user_id into v_recipient
  from public.conversation_participants
  where conversation_id = v_msg.conversation_id and user_id <> v_me
  limit 1;

  select * into v_media from public.message_media where message_id = v_msg.id;

  insert into public.unsent_message_archive (
    original_message_id, conversation_id, sender_id, recipient_id,
    message_type, original_body, original_storage_path, original_mime_type,
    original_metadata, original_created_at, unsend_actor_id
  ) values (
    v_msg.id, v_msg.conversation_id, v_msg.sender_id, v_recipient,
    v_msg.message_type, v_msg.body, v_media.storage_path, v_media.mime_type,
    jsonb_build_object('is_view_once', v_msg.is_view_once, 'byte_size', v_media.byte_size),
    v_msg.created_at, v_me
  );

  update public.messages
  set is_unsent = true,
      unsent_at = now(),
      body = null
  where id = v_msg.id;

  return jsonb_build_object('ok', true, 'message_id', v_msg.id, 'conversation_id', v_msg.conversation_id);
end;
$$;

-- ATOMIC FUNCTION: Consume View Once Media (Strictly single-open with row-level lock)
create or replace function public.consume_view_once(p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_vo public.view_once_consumption%rowtype;
  v_media public.message_media%rowtype;
begin
  if v_me is null or not public.is_active_user(v_me) then
    raise exception 'Unauthorized';
  end if;

  select * into v_vo from public.view_once_consumption where message_id = p_message_id for update;
  if not found then
    raise exception 'View Once record not found';
  end if;

  if v_vo.recipient_id <> v_me then
    raise exception 'Only the intended recipient can open View Once media';
  end if;

  if v_vo.expires_at <= now() then
    update public.view_once_consumption set status = 'expired' where message_id = p_message_id;
    raise exception 'View Once media has expired';
  end if;

  if v_vo.status <> 'unopened' then
    raise exception 'View Once media has already been opened';
  end if;

  update public.view_once_consumption
  set status = 'opened',
      first_opened_at = now(),
      consumed_by = v_me
  where message_id = p_message_id;

  select * into v_media from public.message_media where message_id = p_message_id;

  return jsonb_build_object(
    'ok', true,
    'storage_path', v_media.storage_path,
    'mime_type', v_media.mime_type,
    'media_kind', v_media.media_kind
  );
end;
$$;
