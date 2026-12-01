export type TriggerMode = 'rest_heartbeat' | 'edge_function' | 'rpc_function' | 'edge_and_db';
export type TriggerSource = 'auto_schedule' | 'manual' | 'edge_webhook' | 'github_action';
export type LogStatus = 'success' | 'warning' | 'error';
export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';

export interface SupabaseProject {
  id: string;
  project_name: string;
  operation_desc: string;
  project_email: string;
  app_page_url: string;
  supabase_url: string;
  key_preview: string;
  trigger_mode: TriggerMode;
  target_resource: string;
  schedule_minutes: number;
  is_active: boolean;
  notify_on_success: boolean;
  notify_on_error: boolean;
  latency_threshold_ms: number;
  color_tag: string;
  webhook_secret: string;
  metrics_rpc_name: string;
  database_limit_mb: number;
  last_db_size_mb: number | null;
  last_mau_count: number | null;
  last_storage_mb: number | null;
  metrics_rpc_installed: boolean;
  metrics_updated_at: string | null;
  last_triggered_at: string | null;
  last_status: LogStatus | null;
  last_latency_ms: number | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
  total_runs: number;
  success_runs: number;
  avg_latency_ms: number;
}

export interface TriggerLog {
  id: string;
  project_id: string;
  project_name: string;
  color_tag: string;
  trigger_source: TriggerSource;
  trigger_mode: TriggerMode;
  status: LogStatus;
  http_status: number | null;
  latency_ms: number;
  response_summary: string;
  error_message: string | null;
  triggered_at: string;
}

export interface NotificationItem {
  id: string;
  project_id: string | null;
  project_name: string;
  severity: NotificationSeverity;
  title: string;
  message: string;
  channel: string;
  is_read: boolean;
  created_at: string;
}

export interface NotificationSettings {
  realtime_toast: boolean;
  sound_enabled: boolean;
  browser_push: boolean;
  email_alert_enabled: boolean;
  default_alert_email: string;
  webhook_forward_url: string;
  updated_at: string;
}

export interface DailyAnalyticsPoint {
  date: string;
  total: number;
  success: number;
  warning: number;
  error: number;
  avgLatencyMs: number;
  byProject: Array<{
    projectId: string;
    projectName: string;
    colorTag: string;
    count: number;
    errors: number;
  }>;
}

export interface AnalyticsResponse {
  days: DailyAnalyticsPoint[];
  summary: {
    totalTriggers: number;
    successRate: number;
    avgLatencyMs: number;
    activeProjects: number;
    totalProjects: number;
    unreadNotifications: number;
  };
}

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'operator';
}

export interface AppUserItem {
  id: string;
  username: string;
  role: 'admin' | 'operator';
  supabase_synced: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface AuthUsageLog {
  id: string;
  username: string;
  action: string;
  status: 'success' | 'error';
  detail: string;
  ip_address: string;
  user_agent: string;
  created_at: string;
}

export interface SupabaseSchemaDiagnostics {
  configured: boolean;
  envConfigured?: boolean;
  keyPrivilege?: 'secret' | 'publishable' | 'unknown';
  supabaseUrl: string | null;
  ready: boolean;
  missingTables: string[];
  permissionErrors: string[];
  errorDetail: string | null;
  connectedProjectsCount?: number;
  activeProjectsCount?: number;
}

export interface ProjectUsageMetrics {
  project_id: string;
  project_ref: string | null;
  fetched_at: string;
  key_privilege: 'secret' | 'publishable' | 'unknown';
  metrics_rpc_name: string;
  rpc_installed: boolean;
  rpc_error?: string | null;
  database_size_mb: number | null;
  database_limit_mb: number;
  monthly_active_users: number | null;
  mau_limit: number;
  file_storage_gb: number | null;
  file_storage_mb: number | null;
  file_storage_limit_gb: number;
  egress_gb: number | null;
  egress_limit_gb: number;
  log_ingestion_gb: number | null;
  log_ingestion_limit_gb: number;
  log_query_gb: number | null;
  log_query_limit_gb: number;
  platform_billing_note: string;
  error: string | null;
}

export const TRIGGER_MODE_LABELS: Record<TriggerMode, string> = {
  rest_heartbeat: 'REST Heartbeat (DB Keep-Alive)',
  edge_function: 'Edge Function Invoke',
  rpc_function: 'PostgreSQL RPC Function',
  edge_and_db: 'Edge Function + DB Check',
};

export const TRIGGER_SOURCE_LABELS: Record<TriggerSource, string> = {
  auto_schedule: 'ตั้งเวลาอัตโนมัติ',
  manual: 'กระตุ้นด้วยตนเอง',
  edge_webhook: 'Edge / DB Trigger',
  github_action: 'GitHub Actions',
};

export const STATUS_LABELS: Record<LogStatus, string> = {
  success: 'สำเร็จ',
  warning: 'ช้ากว่าเกณฑ์',
  error: 'ล้มเหลว',
};

export const SCHEDULE_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 5, label: 'ทุก 5 นาที' },
  { value: 15, label: 'ทุก 15 นาที' },
  { value: 60, label: 'ทุก 1 ชั่วโมง' },
  { value: 360, label: 'ทุก 6 ชั่วโมง' },
  { value: 720, label: 'ทุก 12 ชั่วโมง' },
  { value: 1440, label: 'ทุก 24 ชั่วโมง (วันละครั้ง)' },
  { value: 0, label: 'กระตุ้นด้วยตนเองเท่านั้น' },
];

export const COLOR_OPTIONS = [
  '#10B981',
  '#0284C7',
  '#8B5CF6',
  '#F59E0B',
  '#EC4899',
  '#14B8A6',
];

export function formatThaiDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('th-TH', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatShortDate(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('th-TH', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export function formatScheduleLabel(minutes: number): string {
  if (!minutes || minutes <= 0) return 'Manual';
  if (minutes < 60) return `ทุก ${minutes} นาที`;
  const hrs = minutes / 60;
  return Number.isInteger(hrs) ? `ทุก ${hrs} ชม.` : `ทุก ${minutes} นาที`;
}
