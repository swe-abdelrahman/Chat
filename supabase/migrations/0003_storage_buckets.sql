-- Migration 0003: Private Storage Buckets & Policies

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('chat-media', 'chat-media', false, 26214400, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime']),
  ('avatars', 'avatars', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Authenticated users can upload into their own folder prefix inside chat-media
create policy "Users upload chat media to own prefix"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Direct storage SELECT on chat-media is disabled for standard clients;
-- short-lived signed URLs are issued exclusively via the media-sign / view-once-consume Edge Functions
-- after verifying conversation membership, non-unsent status, and View Once state.

create policy "Anyone views public avatars"
  on storage.objects for select
  to public
  using (bucket_id = 'avatars');

create policy "Users upload own avatar"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
