-- SupaPulse Complete Schema + Grants + pg_net Triggers for Supabase
-- Run this in your Supabase Dashboard -> SQL Editor

CREATE EXTENSION IF NOT EXISTS pg_net;

-- 1. ตารางหลักเก็บโปรเจคฐานข้อมูล Supabase ที่ต้องการกระตุ้น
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

-- 2. ตารางบันทึกประวัติการกระตุ้น (Execution Logs)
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

CREATE INDEX IF NOT EXISTS idx_supapulse_logs_triggered ON public.supapulse_trigger_logs(triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_supapulse_logs_project ON public.supapulse_trigger_logs(project_id);

-- 3. ตารางศูนย์แจ้งเตือนแบบเรียลไทม์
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

CREATE INDEX IF NOT EXISTS idx_supapulse_notif_created ON public.supapulse_notifications(created_at DESC);

-- 4. ตารางตั้งค่าการแจ้งเตือนส่วนกลาง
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

-- 5. ตารางบันทึก Heartbeat จาก Edge Function / Auto Scheduler
CREATE TABLE IF NOT EXISTS public.supapulse_heartbeats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_name TEXT NOT NULL DEFAULT 'Primary Supabase',
  source TEXT NOT NULL DEFAULT 'auto_schedule',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. ตารางเก็บชื่อผู้ใช้และรหัสผ่านที่แฮชด้วย Salted scrypt จากระบบ Login
CREATE TABLE IF NOT EXISTS public.app_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. ตารางเก็บ Log การเข้าสู่ระบบและการใช้งานระบบ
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

CREATE INDEX IF NOT EXISTS idx_app_auth_logs_created ON public.app_auth_logs(created_at DESC);

-- มอบสิทธิ์ให้ service_role (และ postgres) ใช้งานทุกตารางใน schema public ได้ครบถ้วน
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL ROUTINES IN SCHEMA public TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, service_role;
GRANT SELECT, INSERT, UPDATE ON public.supapulse_heartbeats TO anon, authenticated;

-- เปิดใช้งาน Row Level Security (RLS)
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

-- 8. Trigger function สำหรับ Heartbeat -> ส่งแจ้งเตือนเข้า SupaPulse Dashboard ผ่าน pg_net
CREATE OR REPLACE FUNCTION public.notify_supapulse_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  webhook_url TEXT := 'https://YOUR_SUPAPULSE_DOMAIN/api/webhooks/supabase/YOUR_PROJECT_ID';
  webhook_secret TEXT := 'YOUR_PROJECT_WEBHOOK_SECRET';
BEGIN
  PERFORM net.http_post(
    url := webhook_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-supapulse-secret', webhook_secret
    ),
    body := jsonb_build_object(
      'event', TG_OP,
      'table', TG_TABLE_NAME,
      'status', 'success',
      'message', format('Trigger %s on %s at %s', TG_OP, TG_TABLE_NAME, NOW())
    )
  );
  RETURN NEW;
END;
$$;

-- 9. Trigger function สำหรับข้อมูลล็อกอิน (app_auth_logs และ app_users) -> แจ้งเตือนเรียลไทม์ผ่าน pg_net
CREATE OR REPLACE FUNCTION public.notify_supapulse_login_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  webhook_url TEXT := 'https://YOUR_SUPAPULSE_DOMAIN/api/webhooks/supabase/YOUR_PROJECT_ID';
  webhook_secret TEXT := 'YOUR_PROJECT_WEBHOOK_SECRET';
  payload_status TEXT := 'success';
  payload_msg TEXT := '';
BEGIN
  IF TG_TABLE_NAME = 'app_auth_logs' THEN
    payload_status := CASE WHEN NEW.status = 'error' THEN 'error' ELSE 'success' END;
    payload_msg := format('[Login/Usage] %s โดยผู้ใช้ %s (%s): %s', NEW.action, NEW.username, NEW.status, NEW.detail);
  ELSE
    payload_msg := format('[User] บัญชี %s (%s) ถูกอัปเดตเมื่อ %s', NEW.username, NEW.role, COALESCE(NEW.last_login_at::text, NOW()::text));
  END IF;

  PERFORM net.http_post(
    url := webhook_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-supapulse-secret', webhook_secret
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
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_supapulse_trigger();

DROP TRIGGER IF EXISTS trg_app_auth_logs_notify ON public.app_auth_logs;
CREATE TRIGGER trg_app_auth_logs_notify
  AFTER INSERT ON public.app_auth_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_supapulse_login_trigger();

DROP TRIGGER IF EXISTS trg_app_users_notify ON public.app_users;
CREATE TRIGGER trg_app_users_notify
  AFTER INSERT OR UPDATE ON public.app_users
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_supapulse_login_trigger();

-- 10. RPC Function สำหรับดึงขนาดฐานข้อมูล (Database size), Monthly Active Users และ File Storage จริง
CREATE OR REPLACE FUNCTION public.supapulse_get_project_metrics()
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
    SELECT COUNT(*) INTO mau_count
    FROM auth.users
    WHERE last_sign_in_at >= date_trunc('month', NOW());
  EXCEPTION WHEN OTHERS THEN
    mau_count := 0;
  END;

  BEGIN
    SELECT COALESCE(SUM((metadata->>'size')::bigint), 0) INTO storage_bytes
    FROM storage.objects;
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

REVOKE ALL ON FUNCTION public.supapulse_get_project_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.supapulse_get_project_metrics() TO service_role;
