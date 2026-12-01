import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Database,
  GitBranch,
  Loader2,
  Menu,
  Plus,
  RefreshCw,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { AnalyticsCharts } from './components/AnalyticsCharts';
import { AuthLogsView } from './components/AuthLogsView';
import { DatabaseCards } from './components/DatabaseCards';
import { DatabaseDetailDrawer } from './components/DatabaseDetailDrawer';
import { LoginView } from './components/LoginView';
import { LogsView } from './components/LogsView';
import { NotificationCenter } from './components/NotificationCenter';
import { ProjectModal, type ProjectFormValues } from './components/ProjectModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SetupTemplatesView } from './components/SetupTemplatesView';
import { Sidebar, type NavTab } from './components/Sidebar';
import { SupabaseSetupGate } from './components/SupabaseSetupGate';
import {
  apiFetch,
  getRemoteServerUrl,
  isStaticHostMode,
  startStaticAutoScheduler,
  stopStaticAutoScheduler,
  subscribeStaticEvents,
} from './lib/clientApi';
import type {
  AnalyticsResponse,
  AppUserItem,
  AuthUsageLog,
  AuthUser,
  NotificationItem,
  NotificationSettings,
  ProjectUsageMetrics,
  SupabaseProject,
  SupabaseSchemaDiagnostics,
  TriggerLog,
} from './types';
import { playNotificationChime } from './utils/sound';

const DEFAULT_SETTINGS: NotificationSettings = {
  realtime_toast: true,
  sound_enabled: true,
  browser_push: false,
  email_alert_enabled: true,
  default_alert_email: '',
  webhook_forward_url: '',
  updated_at: '',
};

const TAB_TITLES: Record<NavTab, string> = {
  overview: 'ภาพรวมการทำงานและสถิติ',
  databases: 'จัดการฐานข้อมูล Supabase',
  logs: 'บันทึก Log สถานะการทำงาน',
  notifications: 'ศูนย์แจ้งเตือนเรียลไทม์',
  auth: 'ผู้ใช้งาน & Log การเข้าใช้งาน',
  setup: 'Edge Functions, Trigger SQL & GitHub',
};

export default function App() {
  // Auth state held strictly in JS/React memory (never localStorage/sessionStorage)
  const [systemDiagnostics, setSystemDiagnostics] = useState<SupabaseSchemaDiagnostics | null>(null);
  const [showSetupGate, setShowSetupGate] = useState(false);
  const [dismissedSetupGate, setDismissedSetupGate] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [defaultAdminUsername, setDefaultAdminUsername] = useState('admin');
  const [authToken, setAuthToken] = useState('');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [projects, setProjects] = useState<SupabaseProject[]>([]);
  const [logs, setLogs] = useState<TriggerLog[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [settings, setSettings] = useState<NotificationSettings>(DEFAULT_SETTINGS);

  const [users, setUsers] = useState<AppUserItem[]>([]);
  const [authLogs, setAuthLogs] = useState<AuthUsageLog[]>([]);
  const [supabaseSyncStatus, setSupabaseSyncStatus] = useState<SupabaseSchemaDiagnostics | null>(null);
  const [metricsMap, setMetricsMap] = useState<Record<string, ProjectUsageMetrics>>({});
  const [metricsLoading, setMetricsLoading] = useState(false);

  const [loading, setLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedDays, setSelectedDays] = useState(14);
  const [selectedDateFilter, setSelectedDateFilter] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<SupabaseProject | null>(null);
  const [inspectedProjectId, setInspectedProjectId] = useState<string | null>(null);
  const [setupProjectId, setSetupProjectId] = useState<string | undefined>(undefined);
  const [setupCodeTab, setSetupCodeTab] = useState<'edge' | 'sql' | 'github'>('edge');

  const [triggeringId, setTriggeringId] = useState<string | null>(null);
  const [triggeringAll, setTriggeringAll] = useState(false);
  const [toasts, setToasts] = useState<NotificationItem[]>([]);

  const settingsRef = useRef<NotificationSettings>(DEFAULT_SETTINGS);
  settingsRef.current = settings;

  const inspectedProject = useMemo(
    () => projects.find((p) => p.id === inspectedProjectId) ?? null,
    [projects, inspectedProjectId]
  );

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications]
  );

  const checkSystemAndAuth = useCallback(async () => {
    setAuthChecking(true);
    try {
      const sysRes = await apiFetch('/api/system/status');
      const sysCt = sysRes.headers.get('content-type') || '';
      if (sysRes.ok && sysCt.includes('application/json')) {
        const sysData = (await sysRes.json()) as SupabaseSchemaDiagnostics;
        setSystemDiagnostics(sysData);
        setSupabaseSyncStatus(sysData);
        if (!sysData.ready) {
          if (!dismissedSetupGate) {
            setShowSetupGate(true);
          }
          return;
        }
      } else {
        const fallbackDiag: SupabaseSchemaDiagnostics = {
          configured: Boolean(getRemoteServerUrl()),
          supabaseUrl: null,
          ready: false,
          missingTables: [],
          permissionErrors: [],
          errorDetail: `ไม่สามารถอ่านสถานะระบบจากเซิร์ฟเวอร์ได้ (HTTP ${sysRes.status})`,
        };
        setSystemDiagnostics(fallbackDiag);
        if (!dismissedSetupGate) {
          setShowSetupGate(true);
        }
        return;
      }

      const authRes = await apiFetch('/api/auth/status');
      if (authRes.ok) {
        const data = await authRes.json();
        setNeedsBootstrap(Boolean(data.needsBootstrap));
        if (data.defaultAdminUsername) {
          setDefaultAdminUsername(data.defaultAdminUsername);
        }
      }
    } catch {
      const networkDiag: SupabaseSchemaDiagnostics = {
        configured: Boolean(getRemoteServerUrl()),
        supabaseUrl: null,
        ready: false,
        missingTables: [],
        permissionErrors: [],
        errorDetail: getRemoteServerUrl()
          ? 'ไม่สามารถเชื่อมต่อ Backend Server URL ได้ (อาจติด CORS หรือ URL ไม่เปิดสาธารณะ)'
          : 'ไม่สามารถตรวจสอบการเชื่อมต่อฐานข้อมูลได้',
      };
      setSystemDiagnostics(networkDiag);
      if (!dismissedSetupGate) {
        setShowSetupGate(true);
      }
    } finally {
      setAuthChecking(false);
    }
  }, [dismissedSetupGate]);

  // Check primary Supabase schema & auth bootstrap status on initial load
  useEffect(() => {
    void checkSystemAndAuth();
  }, [checkSystemAndAuth]);

  const authFetch = useCallback(
    async (url: string, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      const res = await apiFetch(url, { ...init, headers });
      if (res.status === 401) {
        setAuthToken('');
        setCurrentUser(null);
      }
      return res;
    },
    [authToken]
  );

  const fetchAnalytics = useCallback(
    async (days: number) => {
      if (!authToken) return;
      const res = await authFetch(`/api/analytics?days=${days}`);
      if (res.ok) {
        const data = (await res.json()) as AnalyticsResponse;
        setAnalytics(data);
      }
    },
    [authFetch, authToken]
  );

  const fetchAuthAuditData = useCallback(async () => {
    if (!authToken) return;
    const [usersRes, authLogsRes] = await Promise.all([
      authFetch('/api/auth/users'),
      authFetch('/api/auth/logs'),
    ]);
    if (usersRes.ok) {
      const data = await usersRes.json();
      setUsers(data.users ?? []);
      if (data.supabaseStatus) setSupabaseSyncStatus(data.supabaseStatus);
    }
    if (authLogsRes.ok) {
      const data = await authLogsRes.json();
      setAuthLogs(data.logs ?? []);
      if (data.supabaseStatus) setSupabaseSyncStatus(data.supabaseStatus);
    }
  }, [authFetch, authToken]);

  const fetchAllMetrics = useCallback(async () => {
    if (!authToken) return;
    setMetricsLoading(true);
    try {
      const res = await authFetch('/api/projects/metrics/all');
      if (res.ok) {
        const data = (await res.json()) as { metrics?: ProjectUsageMetrics[] };
        const nextMap: Record<string, ProjectUsageMetrics> = {};
        for (const item of data.metrics ?? []) {
          nextMap[item.project_id] = item;
        }
        setMetricsMap(nextMap);
      }
    } finally {
      setMetricsLoading(false);
    }
  }, [authFetch, authToken]);

  const fetchSingleProjectMetrics = useCallback(
    async (projectId: string) => {
      if (!authToken) return;
      setMetricsLoading(true);
      try {
        const res = await authFetch(`/api/projects/${projectId}/metrics`);
        if (res.ok) {
          const data = (await res.json()) as {
            metrics?: ProjectUsageMetrics;
            project?: SupabaseProject | null;
          };
          if (data.metrics) {
            setMetricsMap((prev) => ({
              ...prev,
              [data.metrics!.project_id]: data.metrics!,
            }));
          }
          if (data.project) {
            setProjects((prev) =>
              prev.map((p) => (p.id === projectId ? (data.project as SupabaseProject) : p))
            );
          }
        }
      } finally {
        setMetricsLoading(false);
      }
    },
    [authFetch, authToken]
  );

  const fetchAllData = useCallback(
    async (days = selectedDays) => {
      if (!authToken) return;
      try {
        const [projRes, logsRes, notifRes, analyticsRes] = await Promise.all([
          authFetch('/api/projects'),
          authFetch('/api/logs?limit=200'),
          authFetch('/api/notifications'),
          authFetch(`/api/analytics?days=${days}`),
        ]);

        if (projRes.ok) {
          const data = await projRes.json();
          setProjects(data.projects ?? []);
        }
        if (logsRes.ok) {
          const data = await logsRes.json();
          setLogs(data.logs ?? []);
        }
        if (notifRes.ok) {
          const data = await notifRes.json();
          setNotifications(data.notifications ?? []);
          if (data.settings) setSettings(data.settings);
        }
        if (analyticsRes.ok) {
          const data = (await analyticsRes.json()) as AnalyticsResponse;
          setAnalytics(data);
        }
        await fetchAuthAuditData();
        void fetchAllMetrics();
      } finally {
        setLoading(false);
      }
    },
    [authFetch, authToken, fetchAllMetrics, fetchAuthAuditData, selectedDays]
  );

  useEffect(() => {
    if (!authToken || !currentUser) return;
    setLoading(true);
    void fetchAllData(selectedDays);
  }, [authToken, currentUser, fetchAllData, selectedDays]);

  // Authenticated Real-time WebSocket Connection (or Static Browser Scheduler + Event Bus on GitHub Pages)
  useEffect(() => {
    if (!authToken || !currentUser) {
      setWsConnected(false);
      return;
    }

    function handleRealtimeEvent(msg: { type: string; payload: unknown }) {
      if (msg.type === 'trigger:log') {
        const newLog = msg.payload as TriggerLog;
        setLogs((prev) => {
          if (prev.some((l) => l.id === newLog.id)) return prev;
          return [newLog, ...prev].slice(0, 250);
        });
        void fetchAnalytics(selectedDays);
      } else if (msg.type === 'project:updated') {
        const updatedProj = msg.payload as SupabaseProject;
        setProjects((prev) => {
          const idx = prev.findIndex((p) => p.id === updatedProj.id);
          if (idx === -1) return [updatedProj, ...prev];
          const copy = [...prev];
          copy[idx] = updatedProj;
          return copy;
        });
      } else if (msg.type === 'project:deleted') {
        const { id } = msg.payload as { id: string };
        setProjects((prev) => prev.filter((p) => p.id !== id));
        setInspectedProjectId((cur) => (cur === id ? null : cur));
      } else if (msg.type === 'notification:new') {
        const item = msg.payload as NotificationItem;
        setNotifications((prev) => {
          if (prev.some((n) => n.id === item.id)) return prev;
          return [item, ...prev].slice(0, 100);
        });

        const curSettings = settingsRef.current;
        if (curSettings.sound_enabled) {
          playNotificationChime(item.severity);
        }
        if (curSettings.realtime_toast) {
          setToasts((prev) => [item, ...prev].slice(0, 4));
          setTimeout(() => {
            setToasts((prev) => prev.filter((t) => t.id !== item.id));
          }, 6000);
        }
        if (
          curSettings.browser_push &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          new Notification(item.title, { body: item.message });
        }
      }
    }

    if (isStaticHostMode()) {
      setWsConnected(true);
      startStaticAutoScheduler();
      const unsubscribe = subscribeStaticEvents(handleRealtimeEvent);
      return () => {
        unsubscribe();
        stopStaticAutoScheduler();
      };
    }

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let isUnmounted = false;

    function connect() {
      if (isUnmounted) return;
      const remoteBase = getRemoteServerUrl();
      let wsBase = '';
      if (remoteBase) {
        const u = new URL(remoteBase);
        wsBase = `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
      } else {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        wsBase = `${protocol}//${window.location.host}`;
      }

      ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(authToken)}`);

      ws.onopen = () => {
        if (!isUnmounted) setWsConnected(true);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type: string;
            payload: unknown;
          };
          handleRealtimeEvent(msg);
        } catch {
          // Ignore malformed message
        }
      };

      ws.onclose = () => {
        if (isUnmounted) return;
        setWsConnected(false);
        reconnectTimer = setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws?.close();
      };
    }

    connect();

    return () => {
      isUnmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [authToken, currentUser, fetchAnalytics, selectedDays]);

  async function handleLogout() {
    try {
      await authFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setAuthToken('');
      setCurrentUser(null);
      setProjects([]);
      setLogs([]);
      setNotifications([]);
      setAuthLogs([]);
      setUsers([]);
      setActiveTab('overview');
      void checkSystemAndAuth();
    }
  }

  async function handleSaveProject(values: ProjectFormValues, projectId?: string) {
    const endpoint = projectId ? `/api/projects/${projectId}` : '/api/projects';
    const method = projectId ? 'PATCH' : 'POST';

    const res = await authFetch(endpoint, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'บันทึกฐานข้อมูลไม่สำเร็จ');
    }

    await fetchAllData(selectedDays);
  }

  async function handleTriggerNow(id: string) {
    setTriggeringId(id);
    try {
      await authFetch(`/api/projects/${id}/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'manual' }),
      });
      await fetchAnalytics(selectedDays);
      await fetchAuthAuditData();
    } finally {
      setTriggeringId(null);
    }
  }

  async function handleTriggerAll() {
    setTriggeringAll(true);
    try {
      await authFetch('/api/projects/trigger-all', { method: 'POST' });
      await fetchAnalytics(selectedDays);
      await fetchAuthAuditData();
    } finally {
      setTriggeringAll(false);
    }
  }

  async function handleToggleActive(project: SupabaseProject) {
    await authFetch(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !project.is_active }),
    });
    await fetchAllData(selectedDays);
  }

  async function handleDeleteProject(project: SupabaseProject) {
    await authFetch(`/api/projects/${project.id}`, { method: 'DELETE' });
    setInspectedProjectId(null);
    await fetchAllData(selectedDays);
  }

  async function handleRegenerateWebhookSecret(projectId: string) {
    await authFetch(`/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate_webhook_secret: true }),
    });
    await fetchAllData(selectedDays);
  }

  async function handleUpdateSecretKey(projectId: string, secretKey: string) {
    const res = await authFetch(`/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: secretKey }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'บันทึก Secret Key ไม่สำเร็จ');
    }
    if (data.project) {
      setProjects((prev) =>
        prev.map((p) => (p.id === projectId ? (data.project as SupabaseProject) : p))
      );
    }
    await fetchSingleProjectMetrics(projectId);
    await fetchAuthAuditData();
  }

  async function handleSaveMetricsConfig(
    projectId: string,
    config: { metrics_rpc_name: string; database_limit_mb: number }
  ) {
    const res = await authFetch(`/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'บันทึกการตั้งค่า SQL RPC ไม่สำเร็จ');
    }
    if (data.project) {
      setProjects((prev) =>
        prev.map((p) => (p.id === projectId ? (data.project as SupabaseProject) : p))
      );
    }
    await fetchSingleProjectMetrics(projectId);
  }

  async function handleMarkNotificationRead(id: string) {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))
    );
    await authFetch(`/api/notifications/${id}/read`, { method: 'POST' });
  }

  async function handleMarkAllRead() {
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await authFetch('/api/notifications/read-all', { method: 'POST' });
  }

  async function handleClearNotifications() {
    setNotifications([]);
    await authFetch('/api/notifications', { method: 'DELETE' });
  }

  async function handleUpdateSettings(updates: Partial<NotificationSettings>) {
    const res = await authFetch('/api/notification-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'อัปเดตการตั้งค่าไม่สำเร็จ');
    }
    setSettings(data.settings);
  }

  async function handleCreateUser(input: {
    username: string;
    password: string;
    role: 'admin' | 'operator';
  }) {
    const res = await authFetch('/api/auth/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'สร้างบัญชีผู้ใช้ไม่สำเร็จ');
    }
    await fetchAuthAuditData();
  }

  async function handleUpdateUserPassword(userId: string, newPassword: string) {
    const res = await authFetch(`/api/auth/users/${userId}/password`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: newPassword }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
    }
    await fetchAuthAuditData();
  }

  async function handleVerifySupabaseAuth() {
    const res = await authFetch('/api/auth/verify-supabase', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      if (data.supabaseStatus) {
        setSupabaseSyncStatus(data.supabaseStatus);
        setSystemDiagnostics(data.supabaseStatus);
      }
      await fetchAuthAuditData();
    }
  }

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
      </div>
    );
  }

  if (showSetupGate && systemDiagnostics) {
    return (
      <SupabaseSetupGate
        diagnostics={systemDiagnostics}
        authToken={authToken}
        onDiagnosticsUpdated={(next) => {
          setSystemDiagnostics(next);
          setSupabaseSyncStatus(next);
          if (next.ready) {
            void apiFetch('/api/auth/status')
              .then((r) => (r.ok ? r.json() : null))
              .then((data) => {
                if (!data) return;
                setNeedsBootstrap(Boolean(data.needsBootstrap));
                if (data.defaultAdminUsername) {
                  setDefaultAdminUsername(data.defaultAdminUsername);
                }
              })
              .catch(() => {});
          }
        }}
        onRecheck={async () => {
          const sysRes = await apiFetch('/api/system/status');
          const sysCt = sysRes.headers.get('content-type') || '';
          if (!sysRes.ok || !sysCt.includes('application/json')) {
            throw new Error(`ไม่สามารถตรวจสอบสถานะได้ (HTTP ${sysRes.status})`);
          }
          const sysData = (await sysRes.json()) as SupabaseSchemaDiagnostics;
          setSystemDiagnostics(sysData);
          setSupabaseSyncStatus(sysData);
          if (sysData.ready) {
            const authRes = await apiFetch('/api/auth/status');
            if (authRes.ok) {
              const data = await authRes.json();
              setNeedsBootstrap(Boolean(data.needsBootstrap));
              if (data.defaultAdminUsername) {
                setDefaultAdminUsername(data.defaultAdminUsername);
              }
            }
          }
        }}
        onBackToLogin={() => {
          setDismissedSetupGate(true);
          setShowSetupGate(false);
          void checkSystemAndAuth();
          if (authToken && currentUser) {
            void fetchAllData(selectedDays);
          }
        }}
        backButtonLabel={
          currentUser
            ? 'กลับสู่แดชบอร์ด'
            : systemDiagnostics.ready
              ? 'ดำเนินการต่อ → เข้าสู่ระบบและดูฐานข้อมูล'
              : 'กลับหน้า Login'
        }
      />
    );
  }

  if (!authToken || !currentUser) {
    return (
      <LoginView
        needsBootstrap={needsBootstrap}
        defaultAdminUsername={defaultAdminUsername}
        supabaseDiagnostics={systemDiagnostics}
        onAuthenticated={(token, user) => {
          setNeedsBootstrap(false);
          setAuthToken(token);
          setCurrentUser(user);
        }}
        onOpenSetup={() => {
          setDismissedSetupGate(false);
          setShowSetupGate(true);
        }}
      />
    );
  }

  const activeProjectsCount = projects.filter((p) => p.is_active).length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        projectCount={projects.length}
        activeCount={activeProjectsCount}
        unreadCount={unreadCount}
        wsConnected={wsConnected}
        supabaseUrl={systemDiagnostics?.supabaseUrl}
        supabaseReady={systemDiagnostics?.ready}
        currentUser={currentUser}
        onLogout={() => void handleLogout()}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, primary actions on right */}
        <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="เปิดเมนูนำทาง"
              className="lg:hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm sm:text-base font-semibold text-slate-900 truncate">
                <span className="text-slate-400 font-normal hidden sm:inline">SupaPulse /</span>
                <span className="truncate">{TAB_TITLES[activeTab]}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:block">
              <PWAInstallButton compact />
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              aria-label="ศูนย์แจ้งเตือน"
              className="relative rounded-xl border border-slate-200 bg-white p-2.5 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-rose-600 text-[10px] font-mono font-bold text-white flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {projects.length > 0 && (
              <button
                type="button"
                onClick={handleTriggerAll}
                disabled={triggeringAll}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {triggeringAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                ) : (
                  <Zap className="h-3.5 w-3.5 text-emerald-600" />
                )}
                กระตุ้นทั้งหมด
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setEditingProject(null);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>เพิ่มฐานข้อมูล</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {loading ? (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="h-24 rounded-2xl bg-white border border-slate-200 animate-pulse"
                  />
                ))}
              </div>
              <div className="h-80 rounded-2xl bg-white border border-slate-200 animate-pulse" />
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <div className="space-y-6">
                  {/* KPI Summary Row */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
                      <div className="text-xs font-medium text-slate-500">
                        ฐานข้อมูลที่เชื่อมต่อ
                      </div>
                      <div className="mt-2 flex items-baseline gap-2">
                        <span className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
                          {projects.length}
                        </span>
                        <span className="text-xs text-emerald-700 font-medium">
                          เปิดอัตโนมัติ {activeProjectsCount}
                        </span>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
                      <div className="text-xs font-medium text-slate-500">
                        การกระตุ้นทั้งหมด
                      </div>
                      <div className="mt-2 flex items-baseline gap-2">
                        <span className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
                          {analytics?.summary.totalTriggers ?? 0}
                        </span>
                        <span className="text-xs text-slate-500">ครั้ง</span>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
                      <div className="text-xs font-medium text-slate-500">อัตราความสำเร็จ</div>
                      <div className="mt-2 flex items-baseline gap-2">
                        <span className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-emerald-700">
                          {analytics?.summary.totalTriggers
                            ? `${analytics.summary.successRate}%`
                            : '—'}
                        </span>
                        <span className="text-xs text-slate-500">
                          เฉลี่ย {analytics?.summary.avgLatencyMs ?? 0}ms
                        </span>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
                      <div className="text-xs font-medium text-slate-500">
                        แจ้งเตือนยังไม่อ่าน
                      </div>
                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
                          {unreadCount}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTab('notifications')}
                          className="text-xs font-medium text-sky-600 hover:text-sky-700 whitespace-nowrap shrink-0"
                        >
                          เปิดศูนย์แจ้งเตือน
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Primary Supabase Connection & Pre-GitHub Status Strip */}
                  <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 shrink-0">
                        <Database className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            ฐานข้อมูลหลัก Supabase (Primary Database)
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                            <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                            {systemDiagnostics?.ready ? 'เชื่อมต่อสมบูรณ์' : 'รอตรวจสอบการเชื่อมต่อ'}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs font-mono text-slate-600 truncate">
                          {systemDiagnostics?.supabaseUrl || 'ยังไม่ได้กำหนด Supabase URL'}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSetupCodeTab('github');
                          setActiveTab('setup');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <GitBranch className="h-3.5 w-3.5 text-sky-600" />
                        เตรียม Upload ขึ้น GitHub
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDismissedSetupGate(false);
                          setShowSetupGate(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                      >
                        ตรวจการเชื่อมต่อ DB
                      </button>
                    </div>
                  </section>

                  {/* Connected Databases */}
                  <DatabaseCards
                    projects={projects}
                    metricsMap={metricsMap}
                    metricsLoading={metricsLoading}
                    triggeringId={triggeringId}
                    onAddProject={() => {
                      setEditingProject(null);
                      setModalOpen(true);
                    }}
                    onRefreshMetrics={fetchAllMetrics}
                    onTriggerNow={handleTriggerNow}
                    onToggleActive={handleToggleActive}
                    onInspect={(proj) => setInspectedProjectId(proj.id)}
                    onEdit={(proj) => {
                      setEditingProject(proj);
                      setModalOpen(true);
                    }}
                    onOpenSqlSetup={(pid) => {
                      setSetupProjectId(pid);
                      setSetupCodeTab('sql');
                      setActiveTab('setup');
                    }}
                    onUpdateSecretKey={handleUpdateSecretKey}
                    onSaveMetricsConfig={handleSaveMetricsConfig}
                  />

                  {/* Interactive Daily Analytics Charts */}
                  <AnalyticsCharts
                    days={analytics?.days ?? []}
                    projects={projects}
                    selectedDays={selectedDays}
                    onChangeDays={(d) => setSelectedDays(d)}
                    selectedDateFilter={selectedDateFilter}
                    onSelectDateFilter={(date) => setSelectedDateFilter(date)}
                    onSelectProject={(proj) => setInspectedProjectId(proj.id)}
                  />

                  {/* Live Logs Preview */}
                  <LogsView
                    logs={logs}
                    projects={projects}
                    dateFilter={selectedDateFilter}
                    onChangeDateFilter={setSelectedDateFilter}
                  />
                </div>
              )}

              {activeTab === 'databases' && (
                <DatabaseCards
                  projects={projects}
                  metricsMap={metricsMap}
                  metricsLoading={metricsLoading}
                  triggeringId={triggeringId}
                  onAddProject={() => {
                    setEditingProject(null);
                    setModalOpen(true);
                  }}
                  onRefreshMetrics={fetchAllMetrics}
                  onTriggerNow={handleTriggerNow}
                  onToggleActive={handleToggleActive}
                  onInspect={(proj) => setInspectedProjectId(proj.id)}
                  onEdit={(proj) => {
                    setEditingProject(proj);
                    setModalOpen(true);
                  }}
                  onOpenSqlSetup={(pid) => {
                    setSetupProjectId(pid);
                    setSetupCodeTab('sql');
                    setActiveTab('setup');
                  }}
                  onUpdateSecretKey={handleUpdateSecretKey}
                  onSaveMetricsConfig={handleSaveMetricsConfig}
                />
              )}

              {activeTab === 'logs' && (
                <div className="space-y-4">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void fetchAllData(selectedDays)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      รีเฟรชข้อมูล
                    </button>
                  </div>
                  <LogsView
                    logs={logs}
                    projects={projects}
                    dateFilter={selectedDateFilter}
                    onChangeDateFilter={setSelectedDateFilter}
                  />
                </div>
              )}

              {activeTab === 'notifications' && (
                <NotificationCenter
                  notifications={notifications}
                  settings={settings}
                  onMarkRead={handleMarkNotificationRead}
                  onMarkAllRead={handleMarkAllRead}
                  onClearAll={handleClearNotifications}
                  onUpdateSettings={handleUpdateSettings}
                />
              )}

              {activeTab === 'auth' && (
                <AuthLogsView
                  currentUser={currentUser}
                  users={users}
                  authLogs={authLogs}
                  supabaseStatus={supabaseSyncStatus}
                  onCreateUser={handleCreateUser}
                  onUpdatePassword={handleUpdateUserPassword}
                  onVerifySupabase={handleVerifySupabaseAuth}
                  onOpenSetupSql={() => {
                    setSetupCodeTab('sql');
                    setActiveTab('setup');
                  }}
                />
              )}

              {activeTab === 'setup' && (
                <SetupTemplatesView
                  projects={projects}
                  initialProjectId={setupProjectId}
                  initialCodeTab={setupCodeTab}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Add / Edit Project Modal */}
      <ProjectModal
        open={modalOpen}
        authToken={authToken}
        editingProject={editingProject}
        onClose={() => {
          setModalOpen(false);
          setEditingProject(null);
        }}
        onSave={handleSaveProject}
      />

      {/* Database Detail Slide-over Drawer */}
      <DatabaseDetailDrawer
        project={inspectedProject}
        metrics={inspectedProject ? metricsMap[inspectedProject.id] ?? null : null}
        metricsLoading={metricsLoading}
        logs={logs}
        triggeringId={triggeringId}
        onClose={() => setInspectedProjectId(null)}
        onRefreshMetrics={fetchSingleProjectMetrics}
        onUpdateSecretKey={handleUpdateSecretKey}
        onSaveMetricsConfig={handleSaveMetricsConfig}
        onTriggerNow={handleTriggerNow}
        onToggleActive={handleToggleActive}
        onEdit={(proj) => {
          setInspectedProjectId(null);
          setEditingProject(proj);
          setModalOpen(true);
        }}
        onDelete={handleDeleteProject}
        onRegenerateWebhookSecret={handleRegenerateWebhookSecret}
        onOpenSetupCode={(pid, tab = 'edge') => {
          setInspectedProjectId(null);
          setSetupProjectId(pid);
          setSetupCodeTab(tab);
          setActiveTab('setup');
        }}
      />

      {/* Live Real-Time Notification Toasts */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 flex flex-col gap-2.5 w-[calc(100vw-2rem)] max-w-sm"
        >
          {toasts.map((toast) => {
            const Icon =
              toast.severity === 'error'
                ? XCircle
                : toast.severity === 'warning'
                  ? AlertTriangle
                  : CheckCircle2;
            const accent =
              toast.severity === 'error'
                ? 'border-rose-200 bg-white text-rose-700'
                : toast.severity === 'warning'
                  ? 'border-amber-200 bg-white text-amber-700'
                  : 'border-emerald-200 bg-white text-emerald-700';

            return (
              <div
                key={toast.id}
                className={`rounded-2xl border shadow-lg p-3.5 flex items-start gap-3 ${accent}`}
              >
                <Icon className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-slate-900 truncate">{toast.title}</div>
                  <div className="text-xs text-slate-600 mt-0.5 line-clamp-2">
                    {toast.message}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                  aria-label="ปิดการแจ้งเตือน"
                  className="text-slate-400 hover:text-slate-700 p-0.5"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
