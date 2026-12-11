# INBOX — High-Performance Real-Time Messaging Platform

INBOX is a private, mobile-first real-time messaging platform built with React, TypeScript, Tailwind CSS, Zustand, React Query, Motion, and a dual-runtime backend supporting **Supabase (PostgreSQL, Auth, Realtime, Storage, Edge Functions)** for Vercel serverless deployment as well as an integrated local Express + WebSocket + SQLite server for immediate local development.

## Architecture

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, TanStack React Query, Motion, Lucide Icons.
- **Production Backend (Vercel + Supabase Free Tier)**:
  - **Authentication**: Supabase Auth (Google OAuth + Email/Username & Password with reset flow).
  - **Database**: Supabase PostgreSQL (`supabase/migrations/`).
  - **Real-Time**: Supabase Realtime (Postgres Changes, Presence, Broadcast typing).
  - **Private Media**: Private `chat-media` bucket with short-lived signed URLs issued via Edge Functions.
  - **View Once & Unsend**: Atomic PostgreSQL `SECURITY DEFINER` transactions (`consume_view_once`, `unsend_message_atomic`) and isolated `unsent_message_archive` table.
- **Local Preview Runtime**:
  - `server.ts` provides Express REST endpoints, native Node 22 SQLite (`node:sqlite`), private disk media storage with magic-byte validation, and WebSockets (`ws`) on port 3000.

## Deployment Instructions (Supabase + Vercel)

### 1. Supabase Setup
1. Create a free project on [Supabase](https://supabase.com).
2. Run the SQL migrations in order inside the Supabase SQL Editor (or via `supabase db push`):
   - `supabase/migrations/0001_initial_schema.sql`
   - `supabase/migrations/0002_rls_and_functions.sql`
   - `supabase/migrations/0003_storage_buckets.sql`
   - `supabase/migrations/0004_seed_settings.sql`
3. Deploy the Edge Functions:
   ```bash
   supabase functions deploy media-sign
   supabase functions deploy view-once-consume
   supabase functions deploy unsend-message
   supabase functions deploy admin-actions
   ```
4. Enable **Google OAuth** in Supabase Dashboard → Authentication → Providers → Google, and add your Vercel domain (`https://<your-app>.vercel.app`) to **Redirect URLs**.

### 2. Initial Admin Creation
After registering your administrator user in INBOX, promote that user in the Supabase SQL Editor:
```sql
insert into public.admin_roles (user_id, role)
select id, 'super_admin'
from public.profiles
where username = 'your_admin_username'
on conflict (user_id) do update set role = 'super_admin';
```
In local preview mode (`server.ts`), when no administrator exists yet, the first authenticated user can claim the initial `super_admin` role directly from the Admin Setup prompt (locked permanently once claimed).

### 3. Vercel Deployment
1. Push the repository to GitHub/GitLab/Bitbucket and import into Vercel.
2. Framework Preset: **Vite** (`npm run build`, output directory `dist`).
3. Configure Environment Variables in Vercel:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Deploy. `vercel.json` handles SPA routing automatically without any persistent Node.js server.

## Testing

Run the automated test suite covering authentication, permissions, admin RBAC, conversation creation, messaging, View Once single-open locking, and Unsend archival isolation:

```bash
npm test
```
