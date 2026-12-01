import { useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Server,
  ShieldCheck,
  User,
} from 'lucide-react';
import { apiFetch, getActiveClientMode, getRemoteServerUrl, isStaticHostMode } from '../lib/clientApi';
import type { AuthUser, SupabaseSchemaDiagnostics } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface LoginViewProps {
  needsBootstrap: boolean;
  defaultAdminUsername: string;
  supabaseDiagnostics?: SupabaseSchemaDiagnostics | null;
  onAuthenticated: (token: string, user: AuthUser) => void;
  onOpenSetup?: () => void;
}

export function LoginView({
  needsBootstrap,
  defaultAdminUsername,
  supabaseDiagnostics,
  onAuthenticated,
  onOpenSetup,
}: LoginViewProps) {
  const [username, setUsername] = useState(defaultAdminUsername || 'admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');

    if (needsBootstrap && password !== confirmPassword) {
      setErrorMsg('รหัสผ่านทั้งสองช่องไม่ตรงกัน');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = needsBootstrap ? '/api/auth/bootstrap' : '/api/auth/login';
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          password,
        }),
      });
      const rawText = await res.text();
      let data: {
        error?: string;
        message?: string;
        token?: string;
        user?: AuthUser;
      } = {};
      if (rawText) {
        try {
          data = JSON.parse(rawText) as typeof data;
        } catch {
          data = {};
        }
      }

      if (!res.ok) {
        setErrorMsg(
          data.error ||
            data.message ||
            (res.status >= 500
              ? 'ไม่สามารถติดต่อฐานข้อมูล Supabase หรือ Backend Server ได้'
              : 'ไม่สามารถเข้าสู่ระบบได้')
        );
        return;
      }
      if (!data.token || !data.user) {
        setErrorMsg('เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง (อาจติดหน้ายืนยันตัวตนหรือ CORS)');
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch {
      const activeMode = getActiveClientMode();
      setErrorMsg(
        activeMode === 'remote_server'
          ? 'ไม่สามารถเชื่อมต่อ Backend Server URL ที่ระบุได้ (กรุณาตรวจสอบว่า Server เปิดสาธารณะและรองรับ CORS)'
          : 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้'
      );
    } finally {
      setSubmitting(false);
    }
  }

  const activeMode = getActiveClientMode();
  const remoteServerUrl = getRemoteServerUrl();

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
        <div className="flex items-center gap-3 pb-5 border-b border-slate-100">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">SupaPulse</h1>
            <p className="text-xs text-slate-500">
              {needsBootstrap
                ? 'ตั้งค่าผู้ดูแลระบบครั้งแรกก่อนเข้าใช้งาน'
                : 'เข้าสู่ระบบเพื่อจัดการ Supabase Auto-Trigger & Logs'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {supabaseDiagnostics && !supabaseDiagnostics.ready && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                  {supabaseDiagnostics.errorDetail
                    ? 'การเชื่อมต่อฐานข้อมูลยังไม่พร้อม'
                    : 'ยังไม่ได้เชื่อมต่อฐานข้อมูล Supabase หลัก'}
                </span>
                {onOpenSetup && (
                  <button
                    type="button"
                    onClick={onOpenSetup}
                    className="font-semibold text-amber-950 underline underline-offset-2 whitespace-nowrap shrink-0"
                  >
                    ตั้งค่า Supabase
                  </button>
                )}
              </div>
              {supabaseDiagnostics.errorDetail && (
                <div className="text-[11px] text-amber-900 break-words">
                  {supabaseDiagnostics.errorDetail}
                </div>
              )}
            </div>
          )}

          {supabaseDiagnostics?.ready && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-950 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  เชื่อมต่อฐานข้อมูล Supabase แล้ว
                </span>
                {onOpenSetup && (
                  <button
                    type="button"
                    onClick={onOpenSetup}
                    className="font-semibold text-emerald-800 hover:text-emerald-950 underline underline-offset-2 whitespace-nowrap shrink-0"
                  >
                    ตรวจสอบ
                  </button>
                )}
              </div>
              {supabaseDiagnostics.supabaseUrl && (
                <div className="font-mono text-[11px] text-emerald-900 truncate">
                  {supabaseDiagnostics.supabaseUrl}
                </div>
              )}
              {activeMode === 'remote_server' && remoteServerUrl && (
                <div className="inline-flex items-center gap-1 text-[11px] text-emerald-800 font-mono truncate max-w-full">
                  <Server className="h-3 w-3 shrink-0" />
                  <span className="truncate">Backend: {remoteServerUrl}</span>
                </div>
              )}
              {typeof supabaseDiagnostics.connectedProjectsCount === 'number' && (
                <div className="text-[11px] text-emerald-800">
                  ฐานข้อมูล Supabase ที่เชื่อมต่อ: {supabaseDiagnostics.connectedProjectsCount} โปรเจค
                  {typeof supabaseDiagnostics.activeProjectsCount === 'number'
                    ? ` (เปิดอัตโนมัติ ${supabaseDiagnostics.activeProjectsCount})`
                    : ''}
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              <div className="space-y-1 flex-1 min-w-0">
                <div className="break-words">{errorMsg}</div>
                {onOpenSetup && (
                  <button
                    type="button"
                    onClick={onOpenSetup}
                    className="font-semibold text-rose-900 underline underline-offset-2"
                  >
                    เปิดหน้าตั้งค่าเชื่อมต่อ Supabase / Backend Server
                  </button>
                )}
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              ชื่อผู้ใช้ (Username)
            </label>
            <div className="relative">
              <User className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full rounded-xl border border-slate-200 pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              {needsBootstrap ? 'กำหนดรหัสผ่านผู้ดูแลระบบ (อย่างน้อย 8 ตัวอักษร)' : 'รหัสผ่าน (Password)'}
            </label>
            <div className="relative">
              <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-slate-200 pl-10 pr-10 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {needsBootstrap && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ยืนยันรหัสผ่านอีกครั้ง
              </label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-slate-200 pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {needsBootstrap ? 'สร้างบัญชีผู้ดูแลระบบและเข้าใช้งาน' : 'เข้าสู่ระบบ'}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-100 flex items-start gap-2 text-[11px] text-slate-500">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
          <span>
            รหัสผ่านเข้าสู่ระบบถูกอ่านและตรวจสอบด้วย Salted scrypt จากตาราง <code className="font-mono">app_users</code>{' '}
            ในฐานข้อมูล Supabase เท่านั้น พร้อมบันทึก Log การเข้าใช้งานลง Supabase โดยตรง
          </span>
        </div>

        <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-center gap-3">
          {onOpenSetup && (
            <button
              type="button"
              onClick={onOpenSetup}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:text-sky-800"
            >
              <Database className="h-3.5 w-3.5" />
              {isStaticHostMode()
                ? 'ตั้งค่าเชื่อมต่อ Supabase / Backend Server'
                : 'ตั้งค่าการเชื่อมต่อฐานข้อมูล Supabase'}
            </button>
          )}
          <PWAInstallButton compact />
        </div>
      </div>
    </div>
  );
}
