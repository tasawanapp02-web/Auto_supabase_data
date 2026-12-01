import { useEffect, useMemo, useState } from 'react';
import { Check, CheckCircle2, Code2, Copy, Database, GitBranch, Terminal } from 'lucide-react';
import type { SupabaseProject } from '../types';

interface SetupTemplatesViewProps {
  projects: SupabaseProject[];
  initialProjectId?: string;
  initialCodeTab?: 'edge' | 'sql' | 'github';
}

export function SetupTemplatesView({
  projects,
  initialProjectId,
  initialCodeTab,
}: SetupTemplatesViewProps) {
  const [selectedId, setSelectedId] = useState<string>(
    initialProjectId || projects[0]?.id || ''
  );
  const [activeCodeTab, setActiveCodeTab] = useState<'edge' | 'sql' | 'github'>(
    initialCodeTab ?? 'edge'
  );
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    if (initialProjectId) setSelectedId(initialProjectId);
  }, [initialProjectId]);

  useEffect(() => {
    if (initialCodeTab) setActiveCodeTab(initialCodeTab);
  }, [initialCodeTab]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? projects[0] ?? null,
    [projects, selectedId]
  );

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://your-app-domain';
  const projectId = selectedProject?.id ?? 'YOUR_PROJECT_ID';
  const projectName = selectedProject?.project_name ?? 'Primary Supabase';
  const fnSlug =
    selectedProject?.target_resource &&
    (selectedProject.trigger_mode === 'edge_function' ||
      selectedProject.trigger_mode === 'edge_and_db')
      ? selectedProject.target_resource
      : 'auto-trigger-notify';
  const metricsRpcName = selectedProject?.metrics_rpc_name || 'supapulse_get_project_metrics';
  const webhookUrl = `${originUrl}/api/webhooks/supabase/${projectId}`;
  const webhookSecret = selectedProject?.webhook_secret ?? 'YOUR_PROJECT_WEBHOOK_SECRET';

  const edgeFunctionCode = `// supabase/functions/${fnSlug}/index.ts
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const startedAt = Date.now();

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const supabase = createClient(supabaseUrl, key);

    const payload = await req.json().catch(() => ({}));
    const { data, error } = await supabase
      .from("supapulse_heartbeats")
      .insert({
        project_name: "${projectName}",
        source: payload.source ?? "edge_function",
        metadata: payload,
      })
      .select("id, triggered_at")
      .single();

    await supabase.channel("supapulse-realtime").send({
      type: "broadcast",
      event: "trigger_executed",
      payload: { project_name: "${projectName}", heartbeat_id: data?.id ?? null },
    });

    const latencyMs = Date.now() - startedAt;

    // ส่งแจ้งเตือนกลับเข้าสู่ Dashboard แบบเรียลไทม์
    await fetch("${webhookUrl}", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-supapulse-secret": "${webhookSecret}",
      },
      body: JSON.stringify({
        event: "edge_function_completed",
        table: "supapulse_heartbeats",
        status: error ? "error" : "success",
        latency_ms: latencyMs,
        message: error ? error.message : "Edge Function ทำงานสำเร็จ (" + latencyMs + "ms)",
      }),
    }).catch(() => {});

    return new Response(JSON.stringify({ ok: !error, latency_ms: latencyMs, data, error }), {
      status: error ? 500 : 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});`;

  const sqlTriggerCode = `-- รันใน Supabase Dashboard -> SQL Editor สำหรับโปรเจค: ${projectName}
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS public.supapulse_projects (
  id TEXT PRIMARY KEY,
  project_name TEXT NOT NULL,
  operation_desc TEXT NOT NULL,
  project_email TEXT NOT NULL,
  app_page_url TEXT NOT NULL DEFAULT '',
  supabase_url TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,
  key_preview TEXT NOT NULL,
  trigger_mode TEXT NOT NULL DEFAULT 'rest_heartbeat',
  target_resource TEXT NOT NULL DEFAULT '',
  schedule_minutes INTEGER NOT NULL DEFAULT 360,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notify_on_success BOOLEAN NOT NULL DEFAULT TRUE,
  notify_on_error BOOLEAN NOT NULL DEFAULT TRUE,
  latency_threshold_ms INTEGER NOT NULL DEFAULT 2500,
  color_tag TEXT NOT NULL DEFAULT '#10B981',
  webhook_secret TEXT NOT NULL,
  metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics',
  database_limit_mb INTEGER NOT NULL DEFAULT 500,
  last_db_size_mb DOUBLE PRECISION,
  last_mau_count INTEGER,
  last_storage_mb DOUBLE PRECISION,
  metrics_rpc_installed BOOLEAN NOT NULL DEFAULT FALSE,
  metrics_updated_at TIMESTAMPTZ,
  last_triggered_at TIMESTAMPTZ,
  last_status TEXT,
  last_latency_ms INTEGER,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.supapulse_projects
  ADD COLUMN IF NOT EXISTS app_page_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS metrics_rpc_name TEXT NOT NULL DEFAULT 'supapulse_get_project_metrics',
  ADD COLUMN IF NOT EXISTS database_limit_mb INTEGER NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS last_db_size_mb DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS last_mau_count INTEGER,
  ADD COLUMN IF NOT EXISTS last_storage_mb DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS metrics_rpc_installed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS metrics_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.supapulse_trigger_logs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES public.supapulse_projects(id) ON DELETE CASCADE,
  project_name TEXT NOT NULL,
  color_tag TEXT NOT NULL DEFAULT '#10B981',
  trigger_source TEXT NOT NULL,
  trigger_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  http_status INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  response_summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.supapulse_notifications (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  project_name TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'realtime',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.supapulse_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  realtime_toast BOOLEAN NOT NULL DEFAULT TRUE,
  sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  browser_push BOOLEAN NOT NULL DEFAULT FALSE,
  email_alert_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  default_alert_email TEXT NOT NULL DEFAULT '',
  webhook_forward_url TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.supapulse_heartbeats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_name TEXT NOT NULL DEFAULT '${projectName}',
  source TEXT NOT NULL DEFAULT 'auto_schedule',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.app_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.app_auth_logs (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
GRANT SELECT, INSERT, UPDATE ON public.supapulse_heartbeats TO anon, authenticated;

ALTER TABLE public.supapulse_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_trigger_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supapulse_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_auth_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_heartbeats' AND policyname = 'Allow service and anon heartbeat') THEN
    CREATE POLICY "Allow service and anon heartbeat" ON public.supapulse_heartbeats FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_projects' AND policyname = 'Service role full access projects') THEN
    CREATE POLICY "Service role full access projects" ON public.supapulse_projects FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_trigger_logs' AND policyname = 'Service role full access logs') THEN
    CREATE POLICY "Service role full access logs" ON public.supapulse_trigger_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_notifications' AND policyname = 'Service role full access notifications') THEN
    CREATE POLICY "Service role full access notifications" ON public.supapulse_notifications FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'supapulse_settings' AND policyname = 'Service role full access settings') THEN
    CREATE POLICY "Service role full access settings" ON public.supapulse_settings FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'app_users' AND policyname = 'Service role full access app_users') THEN
    CREATE POLICY "Service role full access app_users" ON public.app_users FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'app_auth_logs' AND policyname = 'Service role full access app_auth_logs') THEN
    CREATE POLICY "Service role full access app_auth_logs" ON public.app_auth_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.notify_supapulse_trigger()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  PERFORM net.http_post(
    url := '${webhookUrl}',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-supapulse-secret', '${webhookSecret}'
    ),
    body := jsonb_build_object(
      'event', TG_OP,
      'table', TG_TABLE_NAME,
      'status', 'success',
      'message', format('Trigger %s บนตาราง %s เวลา %s', TG_OP, TG_TABLE_NAME, NOW())
    )
  );
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_supapulse_login_trigger()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  payload_status TEXT := 'success';
  payload_msg TEXT := '';
BEGIN
  IF TG_TABLE_NAME = 'app_auth_logs' THEN
    payload_status := CASE WHEN NEW.status = 'error' THEN 'error' ELSE 'success' END;
    payload_msg := format('[Login/Usage] %s โดยผู้ใช้ %s (%s): %s', NEW.action, NEW.username, NEW.status, NEW.detail);
  ELSE
    payload_msg := format('[User] บัญชี %s (%s) อัปเดตเมื่อ %s', NEW.username, NEW.role, COALESCE(NEW.last_login_at::text, NOW()::text));
  END IF;

  PERFORM net.http_post(
    url := '${webhookUrl}',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-supapulse-secret', '${webhookSecret}'
    ),
    body := jsonb_build_object(
      'event', TG_OP || '_' || TG_TABLE_NAME,
      'table', TG_TABLE_NAME,
      'status', payload_status,
      'username', NEW.username,
      'message', payload_msg
    )
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_supapulse_heartbeat_notify ON public.supapulse_heartbeats;
CREATE TRIGGER trg_supapulse_heartbeat_notify
  AFTER INSERT OR UPDATE ON public.supapulse_heartbeats
  FOR EACH ROW EXECUTE FUNCTION public.notify_supapulse_trigger();

DROP TRIGGER IF EXISTS trg_app_auth_logs_notify ON public.app_auth_logs;
CREATE TRIGGER trg_app_auth_logs_notify
  AFTER INSERT ON public.app_auth_logs
  FOR EACH ROW EXECUTE FUNCTION public.notify_supapulse_login_trigger();

DROP TRIGGER IF EXISTS trg_app_users_notify ON public.app_users;
CREATE TRIGGER trg_app_users_notify
  AFTER INSERT OR UPDATE ON public.app_users
  FOR EACH ROW EXECUTE FUNCTION public.notify_supapulse_login_trigger();

CREATE OR REPLACE FUNCTION public.${metricsRpcName}()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, storage
AS $$
DECLARE
  db_bytes BIGINT := 0;
  mau_count BIGINT := 0;
  storage_bytes BIGINT := 0;
BEGIN
  SELECT COALESCE(pg_database_size(current_database()), 0) INTO db_bytes;
  BEGIN
    SELECT COUNT(*) INTO mau_count FROM auth.users WHERE last_sign_in_at >= date_trunc('month', NOW());
  EXCEPTION WHEN OTHERS THEN
    mau_count := 0;
  END;
  BEGIN
    SELECT COALESCE(SUM((metadata->>'size')::bigint), 0) INTO storage_bytes FROM storage.objects;
  EXCEPTION WHEN OTHERS THEN
    storage_bytes := 0;
  END;
  RETURN jsonb_build_object(
    'db_size_bytes', db_bytes,
    'monthly_active_users', mau_count,
    'storage_bytes', storage_bytes,
    'collected_at', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.${metricsRpcName}() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.${metricsRpcName}() TO service_role;`;

  const githubActionCode = `# .github/workflows/supabase-auto-trigger.yml
name: Supabase Auto-Trigger & Keep-Alive

on:
  schedule:
    - cron: '0 */6 * * *'
  workflow_dispatch:

jobs:
  trigger-supabase:
    runs-on: ubuntu-latest
    steps:
      - name: Invoke Supabase Edge Function (${fnSlug})
        env:
          SUPABASE_URL: \${{ secrets.SUPABASE_URL }}
          SUPABASE_ANON_KEY: \${{ secrets.SUPABASE_ANON_KEY }}
        run: |
          SUPABASE_URL="\${SUPABASE_URL%/}"
          curl -fsS -X POST \\
            -H "Content-Type: application/json" \\
            -H "apikey: $SUPABASE_ANON_KEY" \\
            -H "Authorization: Bearer $SUPABASE_ANON_KEY" \\
            -d '{"source":"github_action","project_name":"${projectName}"}' \\
            "$SUPABASE_URL/functions/v1/${fnSlug}"`;

  const currentCode =
    activeCodeTab === 'edge'
      ? edgeFunctionCode
      : activeCodeTab === 'sql'
        ? sqlTriggerCode
        : githubActionCode;

  async function copyText(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1800);
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2 text-slate-900">
              <Code2 className="h-5 w-5 text-emerald-600 shrink-0" />
              <h2 className="text-base sm:text-lg font-semibold">
                ติดตั้ง Edge Function, Postgres Trigger และ GitHub Actions
              </h2>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-slate-500">
              ระบบสร้างโค้ดพร้อม Webhook URL และ Secret ของโปรเจคให้โดยอัตโนมัติ
            </p>
          </div>

          {projects.length > 0 && (
            <select
              aria-label="เลือกโปรเจคสำหรับสร้างโค้ด"
              value={selectedProject?.id ?? ''}
              onChange={(e) => setSelectedId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 focus:border-emerald-500 focus:outline-none"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  โปรเจค: {p.project_name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Code Selector Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveCodeTab('edge')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeCodeTab === 'edge'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Terminal className="h-3.5 w-3.5" />
              1. Supabase Edge Function
            </button>
            <button
              type="button"
              onClick={() => setActiveCodeTab('sql')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeCodeTab === 'sql'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Database className="h-3.5 w-3.5" />
              2. PostgreSQL Trigger (pg_net)
            </button>
            <button
              type="button"
              onClick={() => setActiveCodeTab('github')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeCodeTab === 'github'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              3. GitHub Actions Workflow
            </button>
          </div>

          <button
            type="button"
            onClick={() => copyText(activeCodeTab, currentCode)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            {copiedKey === activeCodeTab ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                คัดลอกแล้ว
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                คัดลอกโค้ดนี้
              </>
            )}
          </button>
        </div>

        <pre className="rounded-2xl bg-slate-950 text-slate-100 p-4 sm:p-5 text-xs font-mono overflow-x-auto leading-relaxed">
          <code>{currentCode}</code>
        </pre>
      </section>

      {/* GitHub Deployment Guide */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-slate-900">
            <GitBranch className="h-5 w-5 text-sky-600 shrink-0" />
            <h3 className="text-base font-semibold">ขั้นตอนติดตั้งและตรวจสอบความพร้อมก่อน Upload ขึ้น GitHub</h3>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            เชื่อมต่อฐานข้อมูลแล้ว {projects.length} โปรเจค
          </span>
        </div>

        {projects.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2">
            <div className="text-xs font-semibold text-slate-800">
              ฐานข้อมูล Supabase ที่เชื่อมต่อพร้อมใช้งาน ({projects.length})
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {projects.map((proj) => (
                <div
                  key={proj.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: proj.color_tag }}
                    />
                    <span className="font-semibold text-slate-900 truncate">{proj.project_name}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 truncate max-w-[180px]">
                    {proj.supabase_url.replace(/^https?:\/\//, '')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
          <div className="rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="font-semibold text-slate-900">01. Push โปรเจคขึ้น GitHub</div>
            <p>
              ไฟล์ <code className="font-mono text-slate-800">.github/workflows/supabase-auto-trigger.yml</code> และ{' '}
              <code className="font-mono text-slate-800">supabase/</code> ถูกเตรียมไว้ในโปรเจคเรียบร้อยแล้ว
            </p>
            <pre className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 font-mono text-[11px] text-slate-800 overflow-x-auto">
              {`git init\ngit add .\ngit commit -m "Deploy SupaPulse"\ngit push -u origin main`}
            </pre>
          </div>

          <div className="rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="font-semibold text-slate-900">02. ตั้งค่า GitHub Repository Secrets</div>
            <p>
              ไปที่ <span className="font-medium text-slate-800">Settings → Secrets and variables → Actions</span> แล้วเพิ่ม:
            </p>
            <ul className="space-y-1 font-mono text-[11px] text-slate-800">
              <li>• SUPABASE_URL</li>
              <li>• SUPABASE_ANON_KEY</li>
              <li>• SUPABASE_EDGE_FUNCTION</li>
              <li>• SUPAPULSE_WEBHOOK_URL</li>
              <li>• SUPAPULSE_WEBHOOK_SECRET</li>
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="font-semibold text-slate-900">03. Deploy Supabase Edge Function</div>
            <p>ใช้ Supabase CLI เพื่ออัปโหลดฟังก์ชันและรันสคริปต์ SQL Trigger:</p>
            <pre className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 font-mono text-[11px] text-slate-800 overflow-x-auto">
              {`supabase login\nsupabase functions deploy ${fnSlug}`}
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
