import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  RefreshCw,
  Shield,
  UserPlus,
  XCircle,
} from 'lucide-react';
import {
  formatThaiDateTime,
  type AppUserItem,
  type AuthUsageLog,
  type AuthUser,
  type SupabaseSchemaDiagnostics,
} from '../types';

interface AuthLogsViewProps {
  currentUser: AuthUser;
  users: AppUserItem[];
  authLogs: AuthUsageLog[];
  supabaseStatus: SupabaseSchemaDiagnostics | null;
  onCreateUser: (input: { username: string; password: string; role: 'admin' | 'operator' }) => Promise<void>;
  onUpdatePassword: (userId: string, newPassword: string) => Promise<void>;
  onVerifySupabase: () => Promise<void>;
  onOpenSetupSql: () => void;
}

const ACTION_LABELS: Record<string, string> = {
  login_success: 'เข้าสู่ระบบสำเร็จ',
  login_failed: 'เข้าสู่ระบบล้มเหลว',
  logout: 'ออกจากระบบ',
  bootstrap_admin: 'ตั้งค่า Admin เริ่มต้น',
  user_created: 'เพิ่มผู้ใช้ใหม่',
  password_updated: 'เปลี่ยนรหัสผ่าน',
  project_created: 'เพิ่มฐานข้อมูล Supabase',
  project_updated: 'แก้ไขฐานข้อมูล Supabase',
  project_deleted: 'ลบฐานข้อมูล Supabase',
  project_triggered: 'สั่งกระตุ้นฐานข้อมูล',
  projects_trigger_all: 'สั่งกระตุ้นทุกฐานข้อมูล',
  supabase_sync: 'ตรวจสอบตาราง Supabase',
};

export function AuthLogsView({
  currentUser,
  users,
  authLogs,
  supabaseStatus,
  onCreateUser,
  onUpdatePassword,
  onVerifySupabase,
  onOpenSetupSql,
}: AuthLogsViewProps) {
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'operator'>('operator');
  const [creating, setCreating] = useState(false);
  const [userError, setUserError] = useState('');
  const [userMsg, setUserMsg] = useState('');

  const [editingPassUserId, setEditingPassUserId] = useState<string | null>(null);
  const [updatedPass, setUpdatedPass] = useState('');
  const [verifying, setVerifying] = useState(false);

  async function handleAddUser(e: FormEvent) {
    e.preventDefault();
    setUserError('');
    setUserMsg('');
    setCreating(true);
    try {
      await onCreateUser({
        username: newUsername.trim(),
        password: newPassword,
        role: newRole,
      });
      setNewUsername('');
      setNewPassword('');
      setUserMsg('เพิ่มบัญชีผู้ใช้และบันทึกลง Supabase เรียบร้อยแล้ว');
      setTimeout(() => setUserMsg(''), 3000);
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'เพิ่มผู้ใช้ไม่สำเร็จ');
    } finally {
      setCreating(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (!editingPassUserId) return;
    setUserError('');
    try {
      await onUpdatePassword(editingPassUserId, updatedPass);
      setEditingPassUserId(null);
      setUpdatedPass('');
      setUserMsg('อัปเดตรหัสผ่านใหม่ลง Supabase เรียบร้อยแล้ว');
      setTimeout(() => setUserMsg(''), 3000);
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'อัปเดตรหัสผ่านไม่สำเร็จ');
    }
  }

  async function handleVerifyClick() {
    setVerifying(true);
    try {
      await onVerifySupabase();
    } finally {
      setVerifying(false);
    }
  }

  const tablesReady = Boolean(supabaseStatus?.ready);

  return (
    <div className="space-y-6">
      {/* Direct Supabase Storage Banner */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-slate-900">
              <Database className="h-5 w-5 text-emerald-600 shrink-0" />
              <h2 className="text-base sm:text-lg font-semibold">
                ฐานข้อมูลผู้ใช้และ Log บน Supabase (Direct Connection)
              </h2>
            </div>
            <p className="text-xs text-slate-500">
              {supabaseStatus?.supabaseUrl
                ? `ปลายทาง: ${supabaseStatus.supabaseUrl}`
                : 'กำลังเชื่อมต่อฐานข้อมูลหลัก Supabase'}
              {' · '}
              <span className={tablesReady ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                {tablesReady
                  ? 'เชื่อมต่อตาราง app_users และ app_auth_logs บน Supabase โดยตรง 100%'
                  : 'พบปัญหาสิทธิ์หรือโครงสร้างตารางบน Supabase'}
              </span>
            </p>
            {supabaseStatus?.errorDetail && (
              <p className="text-xs text-amber-700">{supabaseStatus.errorDetail}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenSetupSql}
              className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 whitespace-nowrap"
            >
              ดู SQL Trigger & ตาราง
            </button>
            <button
              type="button"
              onClick={handleVerifyClick}
              disabled={verifying}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              {verifying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              ตรวจสอบฐานข้อมูล
            </button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Users List + Add User */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2 text-slate-900">
              <Shield className="h-5 w-5 text-sky-600 shrink-0" />
              <h2 className="text-base font-semibold">บัญชีผู้ใช้งานระบบ ({users.length})</h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              รหัสผ่านทุกบัญชีถูกเข้ารหัสแบบ Salted scrypt ก่อนบันทึกใน Supabase
            </p>
          </div>

          <div className="space-y-2.5">
            {users.map((u) => (
              <div
                key={u.id}
                className="rounded-xl border border-slate-200 p-3.5 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-slate-900">
                    <span>{u.username}</span>
                    <span className="text-slate-400 font-normal">· {u.role}</span>
                  </div>
                  <span className="font-medium text-emerald-700">บันทึกใน Supabase</span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                  <span>เข้าใช้ล่าสุด: {formatThaiDateTime(u.last_login_at)}</span>
                  {(currentUser.role === 'admin' || currentUser.id === u.id) && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPassUserId(editingPassUserId === u.id ? null : u.id);
                        setUpdatedPass('');
                      }}
                      className="inline-flex items-center gap-1 font-sans font-medium text-sky-700 hover:text-sky-800"
                    >
                      <KeyRound className="h-3 w-3" />
                      เปลี่ยนรหัสผ่าน
                    </button>
                  )}
                </div>

                {editingPassUserId === u.id && (
                  <form onSubmit={handleChangePassword} className="pt-2 flex items-center gap-2">
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={updatedPass}
                      onChange={(e) => setUpdatedPass(e.target.value)}
                      placeholder="รหัสผ่านใหม่ (8+ ตัวอักษร)"
                      className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      บันทึก
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>

          {currentUser.role === 'admin' && (
            <form onSubmit={handleAddUser} className="pt-4 border-t border-slate-100 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <UserPlus className="h-4 w-4 text-emerald-600" />
                <span>เพิ่มผู้ใช้งานใหม่</span>
              </div>

              {userError && <p className="text-xs text-rose-600">{userError}</p>}
              {userMsg && <p className="text-xs text-emerald-700 font-medium">{userMsg}</p>}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="ชื่อผู้ใช้ (เช่น operator1)"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-emerald-500 focus:outline-none"
                />
                <select
                  aria-label="สิทธิ์ผู้ใช้"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as 'admin' | 'operator')}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus:outline-none"
                >
                  <option value="operator">Operator (ผู้ใช้งาน)</option>
                  <option value="admin">Admin (ผู้ดูแลระบบ)</option>
                </select>
              </div>

              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="รหัสผ่าน (อย่างน้อย 8 ตัวอักษร)"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-emerald-500 focus:outline-none"
              />

              <button
                type="submit"
                disabled={creating}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                เพิ่มบัญชีผู้ใช้
              </button>
            </form>
          )}
        </section>

        {/* Login & Usage Audit Log Table */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="pb-4 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">
              บันทึก Log การเข้าสู่ระบบและการใช้งาน ({authLogs.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              บันทึกทุกครั้งที่มีการ Login, Logout, จัดการผู้ใช้ และสั่งกระตุ้นฐานข้อมูลลง Supabase โดยตรง
            </p>
          </div>

          <div className="mt-4 space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
            {authLogs.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl">
                ยังไม่มีประวัติการเข้าใช้งาน
              </div>
            ) : (
              authLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border border-slate-100 p-3 text-xs hover:bg-slate-50/70"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {log.status === 'success' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-900 truncate">
                        {ACTION_LABELS[log.action] ?? log.action}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-700">{log.username}</span>
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                      {formatThaiDateTime(log.created_at)}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-600 break-words">{log.detail}</p>
                  <div className="mt-1 text-[10px] font-mono text-slate-400 truncate">
                    IP: {log.ip_address || '—'} · {log.user_agent || '—'}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
