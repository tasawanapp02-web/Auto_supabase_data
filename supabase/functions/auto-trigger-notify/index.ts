// Supabase Edge Function: auto-trigger-notify
// Deploy: supabase functions deploy auto-trigger-notify
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const startedAt = Date.now();

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey =
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";

    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("Missing SUPABASE_URL or service key in Edge Function environment");
    }

    const payload = await req.json().catch(() => ({}));
    const source = typeof payload.source === "string" ? payload.source : "edge_function";
    const projectName = typeof payload.project_name === "string" ? payload.project_name : "Supabase";
    const callbackUrl = typeof payload.callback_url === "string" ? payload.callback_url : "";
    const webhookSecret = Deno.env.get("SUPAPULSE_WEBHOOK_SECRET") ?? "";

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // 1. Keep-alive write to supapulse_heartbeats (if table exists) or lightweight auth/rest check
    const { data: heartbeatData, error: insertError } = await supabase
      .from("supapulse_heartbeats")
      .insert({
        source,
        project_name: projectName,
        triggered_at: new Date().toISOString(),
        metadata: payload,
      })
      .select("id, triggered_at")
      .single();

    // 2. Broadcast real-time notification via Supabase Realtime channel
    const channel = supabase.channel("supapulse-realtime");
    await channel.send({
      type: "broadcast",
      event: "trigger_executed",
      payload: {
        project_name: projectName,
        source,
        triggered_at: new Date().toISOString(),
        heartbeat_id: heartbeatData?.id ?? null,
      },
    });

    const latencyMs = Date.now() - startedAt;

    // 3. Optional callback to SupaPulse Dashboard Webhook
    if (callbackUrl && webhookSecret) {
      await fetch(callbackUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-supapulse-secret": webhookSecret,
        },
        body: JSON.stringify({
          event: "edge_function_completed",
          table: "supapulse_heartbeats",
          status: insertError ? "error" : "success",
          latency_ms: latencyMs,
          message: insertError
            ? `Edge Function warning: ${insertError.message}`
            : `Edge Function executed & broadcasted realtime event (${latencyMs}ms)`,
        }),
      }).catch(() => {});
    }

    return new Response(
      JSON.stringify({
        ok: true,
        project_name: projectName,
        source,
        latency_ms: latencyMs,
        heartbeat_recorded: !insertError,
        note: insertError ? insertError.message : "Heartbeat & Realtime broadcast complete",
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : "Unknown Edge Function error",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
