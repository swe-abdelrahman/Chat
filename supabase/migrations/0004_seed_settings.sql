-- Migration 0004: Default App Settings Seed

insert into public.app_settings (id, view_once_retention_hours, max_upload_mb, allow_registration)
values (1, 72, 20, true)
on conflict (id) do nothing;
