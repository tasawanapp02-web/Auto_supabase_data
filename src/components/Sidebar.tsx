import {
  Activity,
  Bell,
  Code2,
  Database,
  LayoutDashboard,
  LogOut,
  ScrollText,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuthUser } from '../types';

export type NavTab = 'overview' | 'databases' | 'logs' | 'notifications' | 'auth' | 'setup';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  projectCount: number;
  activeCount: number;
  unreadCount: number;
  wsConnected: boolean;
  supabaseUrl?: string | null;
  supabaseReady?: boolean;
  currentUser: AuthUser;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'ภาพรวม Dashboard', icon: LayoutDashboard },
  { id: 'databases', label: 'ฐานข้อมูล Supabase', icon: Database },
  { id: 'logs', label: 'บันทึก Log สถานะ', icon: ScrollText },
  { id: 'notifications', label: 'ศูนย์แจ้งเตือน', icon: Bell },
  { id: 'auth', label: 'ผู้ใช้ & Log การเข้าใช้', icon: ShieldCheck },
  { id: 'setup', label: 'Edge Function & GitHub', icon: Code2 },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  projectCount,
  activeCount,
  unreadCount,
  wsConnected,
  supabaseUrl,
  supabaseReady,
  currentUser,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const supabaseHost = supabaseUrl ? supabaseUrl.replace(/^https?:\/\//, '') : '';
  const navContent = (
    <div className="flex h-full flex-col justify-between bg-white border-r border-slate-200 px-4 py-5">
      <div>
        <div className="flex items-center justify-between px-2 pb-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
              <Activity className="h-5 w-5" />
            </div>
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              SupaPulse
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="ปิดเมนู"
            className="lg:hidden rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="space-y-1" aria-label="เมนูหลัก">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectTab(item.id);
                  onCloseMobile();
                }}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? 'text-emerald-600' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'databases' && projectCount > 0 && (
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {projectCount}
                  </span>
                )}
                {item.id === 'notifications' && unreadCount > 0 && (
                  <span className="text-xs font-mono font-semibold tabular-nums text-rose-600">
                    {unreadCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-4 border-t border-slate-100 px-2 space-y-3 text-xs text-slate-500">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0">Supabase หลัก</span>
            <span
              title={supabaseUrl || ''}
              className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-slate-700 truncate"
            >
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  supabaseReady ? 'bg-emerald-500' : 'bg-amber-400'
                }`}
                aria-hidden="true"
              />
              <span className="truncate">{supabaseHost || (supabaseReady ? 'เชื่อมต่อแล้ว' : 'ยังไม่เชื่อมต่อ')}</span>
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>ฐานข้อมูลที่เปิดทำงาน</span>
            <span className="font-mono tabular-nums font-medium text-slate-800">
              {activeCount} / {projectCount}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Realtime WebSocket</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
              <span
                className={`h-2 w-2 rounded-full ${
                  wsConnected ? 'bg-emerald-500' : 'bg-amber-400'
                }`}
                aria-hidden="true"
              />
              {wsConnected ? 'เชื่อมต่อแล้ว' : 'กำลังเชื่อมต่อ'}
            </span>
          </div>
        </div>

        <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 truncate">{currentUser.username}</div>
            <div className="text-[11px] text-slate-400">{currentUser.role}</div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            title="ออกจากระบบ"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-rose-600 whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            ออก
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen">
        {navContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/35 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[85vw] h-full shadow-xl">
            {navContent}
          </div>
        </div>
      )}
    </>
  );
}
