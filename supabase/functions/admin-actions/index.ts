// Supabase Edge Function: admin-actions
// Server-side RBAC enforcement + mandatory audit logging for sensitive administrative operations.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders });

    const adminClient = createClient(supabaseUrl, serviceKey);
    const { data: roleRow } = await adminClient
      .from('admin_roles')
      .select('role')
      .eq('user_id', user.id)
      .single();

    if (!roleRow) {
      return new Response(JSON.stringify({ error: 'Forbidden: Administrator role required' }), { status: 403, headers: corsHeaders });
    }

    const body = await req.json();
    const { action, reason, payload } = body;

    const sensitiveActions = ['inspect_unsent', 'inspect_view_once', 'inspect_conversation', 'suspend_user', 'reactivate_user', 'delete_user', 'update_settings'];
    if (sensitiveActions.includes(action) && (!reason || String(reason).trim().length < 3)) {
      return new Response(JSON.stringify({ error: 'An audit reason (min 3 chars) is required for this action' }), { status: 400, headers: corsHeaders });
    }

    if (action === 'inspect_unsent') {
      await adminClient.from('admin_audit_logs').insert({
        admin_id: user.id,
        action: 'inspect_unsent_message',
        target_type: 'unsent_message_archive',
        target_id: payload.archiveId,
        reason,
        metadata: payload,
      });
      const { data: record } = await adminClient
        .from('unsent_message_archive')
        .select('*')
        .eq('id', payload.archiveId)
        .single();
      let signedUrl: string | null = null;
      if (record?.original_storage_path) {
        const { data: signed } = await adminClient.storage.from('chat-media').createSignedUrl(record.original_storage_path, 60);
        signedUrl = signed?.signedUrl ?? null;
      }
      return new Response(JSON.stringify({ record, signedUrl }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (action === 'inspect_view_once') {
      await adminClient.from('admin_audit_logs').insert({
        admin_id: user.id,
        action: 'inspect_view_once_media',
        target_type: 'view_once_consumption',
        target_id: payload.messageId,
        reason,
        metadata: payload,
      });
      const { data: media } = await adminClient
        .from('message_media')
        .select('storage_bucket, storage_path, mime_type')
        .eq('message_id', payload.messageId)
        .single();
      let signedUrl: string | null = null;
      if (media?.storage_path) {
        const { data: signed } = await adminClient.storage.from(media.storage_bucket).createSignedUrl(media.storage_path, 60);
        signedUrl = signed?.signedUrl ?? null;
      }
      return new Response(JSON.stringify({ media, signedUrl }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (action === 'suspend_user' || action === 'reactivate_user') {
      const nextStatus = action === 'suspend_user' ? 'suspended' : 'active';
      await adminClient.from('profiles').update({ status: nextStatus }).eq('id', payload.userId);
      await adminClient.from('admin_audit_logs').insert({
        admin_id: user.id,
        action,
        target_type: 'profile',
        target_id: payload.userId,
        reason,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (action === 'delete_user') {
      await adminClient.from('admin_audit_logs').insert({
        admin_id: user.id,
        action: 'delete_user',
        target_type: 'profile',
        target_id: payload.userId,
        reason,
      });
      await adminClient.auth.admin.deleteUser(payload.userId);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({ error: 'Unknown action' }), { status: 400, headers: corsHeaders });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: corsHeaders });
  }
});
