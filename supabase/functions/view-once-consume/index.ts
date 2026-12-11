// Supabase Edge Function: view-once-consume
// Atomically consumes a View Once message via SQL FOR UPDATE lock and returns a 45s signed URL.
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
    const { data: consumed, error: rpcErr } = await userClient.rpc('consume_view_once', { p_message_id: messageId });
    if (rpcErr) {
      return new Response(JSON.stringify({ error: rpcErr.message }), { status: 410, headers: corsHeaders });
    }

    const adminClient = createClient(supabaseUrl, serviceKey);
    const { data: signed, error: signErr } = await adminClient.storage
      .from('chat-media')
      .createSignedUrl(consumed.storage_path, 45);

    if (signErr) throw signErr;
    return new Response(JSON.stringify({
      signedUrl: signed.signedUrl,
      mimeType: consumed.mime_type,
      mediaKind: consumed.media_kind,
    }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: corsHeaders });
  }
});
