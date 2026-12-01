import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { decryptSecret, validateSupabaseUrl } from './crypto.ts';
import type { ProjectRecord } from './db.ts';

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

export function resolveSafeRpcName(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(trimmed)) {
    return trimmed;
  }
  return 'supapulse_get_project_metrics';
}

function extractProjectRef(supabaseUrl: string): string | null {
  try {
    const u = new URL(supabaseUrl);
    const match = u.hostname.match(/^([a-z0-9]{10,32})\.supabase\.(co|in|net)$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function detectKeyPrivilege(apiKey: string): 'secret' | 'publishable' | 'unknown' {
  const trimmed = apiKey.trim();
  if (trimmed.startsWith('sb_secret_')) return 'secret';
  if (trimmed.startsWith('sb_publishable_')) return 'publishable';
  if (trimmed.startsWith('eyJ')) {
    const parts = trimmed.split('.');
    if (parts.length >= 2) {
      try {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
          role?: string;
        };
        if (payload.role === 'service_role') return 'secret';
        if (payload.role === 'anon') return 'publishable';
      } catch {
        return 'unknown';
      }
    }
  }
  return 'unknown';
}

async function computeBucketStorageBytes(supabase: SupabaseClient): Promise<number | null> {
  try {
    const { data: buckets, error } = await supabase.storage.listBuckets();
    if (error || !buckets) return null;

    let totalBytes = 0;

    async function walkFolder(bucketName: string, prefix: string, depth = 0): Promise<void> {
      if (depth > 3) return;
      const { data: items, error: listErr } = await supabase.storage
        .from(bucketName)
        .list(prefix, { limit: 1000 });
      if (listErr || !items) return;

      for (const item of items) {
        const meta = item.metadata as { size?: number } | null;
        if (meta && typeof meta.size === 'number') {
          totalBytes += meta.size;
        } else if (!item.id) {
          const nextPrefix = prefix ? `${prefix}/${item.name}` : item.name;
          await walkFolder(bucketName, nextPrefix, depth + 1);
        }
      }
    }

    for (const bucket of buckets) {
      await walkFolder(bucket.name, '', 0);
    }

    return totalBytes;
  } catch {
    return null;
  }
}

async function computeMonthlyActiveUsers(supabase: SupabaseClient): Promise<number | null> {
  try {
    const now = new Date();
    const monthStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    let page = 1;
    let mau = 0;

    while (page <= 10) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
      if (error || !data?.users) return page === 1 ? null : mau;

      for (const u of data.users) {
        if (u.last_sign_in_at) {
          const t = Date.parse(u.last_sign_in_at);
          if (!Number.isNaN(t) && t >= monthStartMs) {
            mau += 1;
          }
        }
      }

      if (data.users.length < 1000) break;
      page += 1;
    }

    return mau;
  } catch {
    return null;
  }
}

export async function collectProjectUsageMetrics(
  record: ProjectRecord
): Promise<ProjectUsageMetrics> {
  const projectRef = extractProjectRef(record.supabase_url);
  const fetchedAt = new Date().toISOString();
  const rpcName = resolveSafeRpcName(record.metrics_rpc_name);
  const dbLimitMb =
    typeof record.database_limit_mb === 'number' && record.database_limit_mb >= 50
      ? record.database_limit_mb
      : 500;

  const base: ProjectUsageMetrics = {
    project_id: record.id,
    project_ref: projectRef,
    fetched_at: fetchedAt,
    key_privilege: 'unknown',
    metrics_rpc_name: rpcName,
    rpc_installed: false,
    rpc_error: null,
    database_size_mb: null,
    database_limit_mb: dbLimitMb,
    monthly_active_users: null,
    mau_limit: 50000,
    file_storage_gb: null,
    file_storage_mb: null,
    file_storage_limit_gb: 1,
    egress_gb: null,
    egress_limit_gb: 5,
    log_ingestion_gb: null,
    log_ingestion_limit_gb: 1,
    log_query_gb: null,
    log_query_limit_gb: 100,
    platform_billing_note:
      'Supabase เปิดให้อ่าน Database size, Monthly active users และ File storage ผ่านโปรเจคได้โดยตรง ส่วน Egress, Log Ingestion และ Log Query เป็นตัววัดระดับ Organization Billing บนหน้า Supabase Dashboard',
    error: null,
  };

  const apiKey = decryptSecret(record.api_key_encrypted);
  if (!apiKey) {
    return { ...base, error: 'ไม่สามารถถอดรหัส API Key เพื่อดึงโควต้าได้' };
  }

  const keyPrivilege = detectKeyPrivilege(apiKey);
  base.key_privilege = keyPrivilege;

  const urlCheck = await validateSupabaseUrl(record.supabase_url);
  if (!urlCheck.ok) {
    return { ...base, error: urlCheck.error };
  }

  const supabase = createClient(urlCheck.normalizedUrl, apiKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Prefer real single-shot RPC if installed on target project
  try {
    const { data, error } = await supabase.rpc(rpcName);
    if (!error && data && typeof data === 'object') {
      const payload = data as {
        db_size_bytes?: number | string;
        monthly_active_users?: number | string;
        storage_bytes?: number | string;
      };
      const dbBytes = Number(payload.db_size_bytes ?? 0);
      const storageBytes = Number(payload.storage_bytes ?? 0);
      const mauCount = Number(payload.monthly_active_users ?? 0);

      base.rpc_installed = true;
      base.database_size_mb = Math.round((dbBytes / (1024 * 1024)) * 10) / 10;
      base.monthly_active_users = Number.isFinite(mauCount) ? mauCount : 0;
      base.file_storage_mb = Math.round((storageBytes / (1024 * 1024)) * 100) / 100;
      base.file_storage_gb = Math.round((storageBytes / (1024 * 1024 * 1024)) * 100) / 100;
      return base;
    }
    if (error) {
      base.rpc_error = error.message;
    }
  } catch (err) {
    base.rpc_error = err instanceof Error ? err.message : 'ไม่สามารถเรียกฟังก์ชัน SQL RPC ได้';
  }

  // 2. Fallback when RPC isn't installed yet (requires secret / service_role key)
  if (keyPrivilege === 'secret') {
    const [mau, storageBytes] = await Promise.all([
      computeMonthlyActiveUsers(supabase),
      computeBucketStorageBytes(supabase),
    ]);
    base.monthly_active_users = mau;
    if (storageBytes !== null) {
      base.file_storage_mb = Math.round((storageBytes / (1024 * 1024)) * 100) / 100;
      base.file_storage_gb = Math.round((storageBytes / (1024 * 1024 * 1024)) * 100) / 100;
    }
  } else {
    base.error =
      'โปรเจคนี้ใช้ Publishable/Anon Key จึงไม่สามารถอ่านข้อมูล Storage หรือ Auth Admin ได้ กรุณาใช้ Secret Key (sb_secret_ / service_role)';
  }

  return base;
}
