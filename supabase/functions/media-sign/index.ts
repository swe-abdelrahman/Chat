// Supabase Edge Function: media-sign
// Issues short-lived (60s) signed URLs for non-unsent, non-view-once media after verifying membership.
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
    const { data: { user }, error: authErr } = await userClient.auth.getUser();
    if (authErr || !user) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders });

    const { messageId } = await req.json();
    const adminClient = createClient(supabaseUrl, serviceKey);

    const { data: msg } = await adminClient
      .from('messages')
      .select('id, conversation_id, is_unsent, is_view_once')
      .eq('id', messageId)
      .single();

    if (!msg || msg.is_unsent) {
      return new Response(JSON.stringify({ error: 'Message unavailable' }), { status: 404, headers: corsHeaders });
    }
    if (msg.is_view_once) {
      return new Response(JSON.stringify({ error: 'Use view-once-consume endpoint for View Once media' }), { status: 403, headers: corsHeaders });
    }

    const { data: member } = await adminClient
      .from('conversation_participants')
      .select('user_id')
      .eq('conversation_id', msg.conversation_id)
      .eq('user_id', user.id)
      .single();

    if (!member) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: corsHeaders });
    }

    const { data: media } = await adminClient
      .from('message_media')
      .select('storage_bucket, storage_path')
      .eq('message_id', messageId)
      .single();

    if (!media) return new Response(JSON.stringify({ error: 'Media not found' }), { status: 404, headers: corsHeaders });

    const { data: signed, error: signErr } = await adminClient.storage
      .from(media.storage_bucket)
      .createSignedUrl(media.storage_path, 60);

    if (signErr) throw signErr;
    return new Response(JSON.stringify({ signedUrl: signed.signedUrl }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: corsHeaders });
  }
});
