import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  extractBearerToken,
  getEnvAdminUsername,
  hashPasswordScrypt,
  recordLoginFailure,
  requireAuth,
  revokeSessionToken,
  signSessionToken,
  verifyPasswordScrypt,
  verifySessionToken,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  encryptSecret,
  generateWebhookSecret,
  maskSecret,
  timingSafeCompare,
  validateSupabaseUrl,
} from './server/crypto.ts';
import {
  checkSupabaseSchemaDiagnostics,
  clearOldNotifications,
  countUsers,
  createProjectRecord,
  createUserRecord,
  deleteProjectRecord,
  findProjectByUrl,
  getAnalyticsDaily,
  getNotificationSettings,
  getPrimarySupabaseConfig,
  getProjectPublicById,
  getProjectRecordById,
  getUserByUsername,
  insertAuthLog,
  insertNotification,
  insertTriggerLog,
  isEnvSupabaseConfigured,
  listAllProjectRecords,
  listAuthLogs,
  listNotifications,
  listProjectsPublic,
  listTriggerLogs,
  listUsersPublic,
  markAllNotificationsRead,
  markNotificationRead,
  setRuntimeSupabaseConnection,
  updateNotificationSettings,
  updateProjectExecutionStatus,
  updateProjectMetricsSnapshot,
  updateProjectRecord,
  updateUserLastLogin,
  updateUserPasswordHash,
  type TriggerMode,
} from './server/db.ts';
import { collectProjectUsageMetrics } from './server/metrics.ts';
import {
  broadcastEvent,
  computeNextRunIso,
  executeProjectTrigger,
  setRealtimeBroadcaster,
  startAutoScheduler,
  testSupabaseConnection,
} from './server/triggerEngine.ts';

dotenv.config();

const PORT = 3000;
const VALID_MODES: TriggerMode[] = ['rest_heartbeat', 'edge_function', 'rpc_function', 'edge_and_db'];
const COLOR_PALETTE = ['#10B981', '#0284C7', '#8B5CF6', '#F59E0B', '#EC4899', '#14B8A6'];

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function normalizeAppPageUrl(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: true, value: '' };
  }
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'URL หน้าเพจของระบบต้องขึ้นต้นด้วย https:// หรือ http://' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'ไม่อนุญาตให้ระบุรหัสผ่านใน URL หน้าเพจ' };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: 'รูปแบบ URL หน้าเพจของระบบไม่ถูกต้อง' };
  }
}

function normalizeMetricsRpcName(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: true, value: 'supapulse_get_project_metrics' };
  }
  const trimmed = raw.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(trimmed)) {
    return {
      ok: false,
      error: 'ชื่อฟังก์ชัน SQL RPC ต้องประกอบด้วยตัวอักษรภาษาอังกฤษ ตัวเลข หรือ _ เท่านั้น (ไม่เกิน 63 ตัวอักษร)',
    };
  }
  return { ok: true, value: trimmed };
}

function normalizeDatabaseLimitMb(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 500;
  return Math.max(50, Math.min(Math.round(num), 10_000_000));
}

function getRequestAppUrl(req?: Request): string {
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL;
  }
  if (req) {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = (req.headers['x-forwarded-host'] as string) || req.get('host');
    if (host) return `${proto}://${host}`;
  }
  return `http://localhost:${PORT}`;
}

let bootstrapInFlight: Promise<boolean> | null = null;

async function bootstrapEnvSupabase(): Promise<boolean> {
  if (bootstrapInFlight) return bootstrapInFlight;
  bootstrapInFlight = (async () => {
    try {
      const cfg = getPrimarySupabaseConfig();
      if (!cfg) return false;

      const diagnostics = await checkSupabaseSchemaDiagnostics();
      if (!diagnostics.ready) return false;

      const defaultUrl = process.env.DEFAULT_SUPABASE_URL?.trim() || cfg.url;
      const defaultKey = process.env.DEFAULT_SUPABASE_API_KEY?.trim() || cfg.key;
      if (!defaultUrl || !defaultKey) return false;

      const check = await validateSupabaseUrl(defaultUrl);
      if (!check.ok) {
        console.warn('Skipping DEFAULT_SUPABASE_URL bootstrap:', check.error);
        return false;
      }

      const existing = await findProjectByUrl(check.normalizedUrl);
      if (existing) return false;

      const fnName = process.env.DEFAULT_SUPABASE_EDGE_FUNCTION?.trim() || '';
      const email = process.env.DEFAULT_SUPABASE_EMAIL?.trim() || 'devops@supabase-project.local';
      const mode: TriggerMode = fnName ? 'edge_and_db' : 'rest_heartbeat';

      await createProjectRecord({
        id: crypto.randomUUID(),
        project_name: 'Primary Supabase Database',
        operation_desc: fnName
          ? `Edge Function (${fnName}) & Database Keep-Alive`
          : 'Supabase Primary Database Keep-Alive Heartbeat',
        project_email: email,
        supabase_url: check.normalizedUrl,
        api_key_encrypted: encryptSecret(defaultKey),
        key_preview: maskSecret(defaultKey),
        trigger_mode: mode,
        target_resource: fnName,
        schedule_minutes: 360,
        is_active: true,
        notify_on_success: true,
        notify_on_error: true,
        latency_threshold_ms: 2500,
        color_tag: '#10B981',
        webhook_secret: generateWebhookSecret(),
        next_run_at: computeNextRunIso(360),
      });
      return true;
    } catch (err) {
      console.warn('Supabase bootstrap deferred until schema is ready:', err instanceof Error ? err.message : err);
      return false;
    } finally {
      bootstrapInFlight = null;
    }
  })();
  return bootstrapInFlight;
}

async function recordUsageAudit(
  req: Request,
  username: string,
  action: string,
  status: 'success' | 'error',
  detail: string
): Promise<void> {
  try {
    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';
    const ua = (req.headers['user-agent'] ?? '').slice(0, 180);
    await insertAuthLog({
      id: crypto.randomUUID(),
      username,
      action,
      status,
      detail,
      ip_address: ip,
      user_agent: ua,
      created_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal if audit insert fails during setup transitions
  }
}

function isAllowedCorsOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }

  const normalizedOrigin = `${parsed.protocol}//${parsed.host}`;
  const hostname = parsed.hostname.toLowerCase();

  // GitHub Pages user/org origins (https://<owner>.github.io)
  if (parsed.protocol === 'https:' && /^[a-z0-9-]+\.github\.io$/i.test(hostname)) {
    return normalizedOrigin;
  }

  // Local development origins
  if (
    parsed.protocol === 'http:' &&
    (hostname === 'localhost' || hostname === '127.0.0.1') &&
    (parsed.port === '3000' || parsed.port === '5173' || parsed.port === '4173')
  ) {
    return normalizedOrigin;
  }

  // Configured APP_URL / ALLOWED_ORIGINS
  const extraOrigins = [
    process.env.APP_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : []),
  ]
    .map((v) => (v || '').trim())
    .filter((v) => v && v !== 'MY_APP_URL');

  for (const candidate of extraOrigins) {
    try {
      const candidateUrl = new URL(candidate);
      if (`${candidateUrl.protocol}//${candidateUrl.host}` === normalizedOrigin) {
        return normalizedOrigin;
      }
    } catch {
      // ignore invalid origin entries
    }
  }

  return null;
}

async function startServer() {
  await bootstrapEnvSupabase();

  const app = express();
  app.set('trust proxy', true);
  app.use((req: Request, res: Response, next) => {
    const allowedOrigin = isAllowedCorsOrigin(req.headers.origin);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS' && req.path.startsWith('/api/')) {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '512kb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (reqUrl.pathname === '/ws') {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws, req) => {
    try {
      const reqUrl = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
      const token = reqUrl.searchParams.get('token') ?? '';
      const user = verifySessionToken(token);
      if (!user) {
        ws.close(4001, 'Unauthorized');
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'connected',
          payload: { serverTime: new Date().toISOString() },
        })
      );
    } catch {
      ws.close(4001, 'Unauthorized');
    }
  });

  setRealtimeBroadcaster((event) => {
    const raw = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  });

  // Health check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, database: 'supabase-only', serverTime: new Date().toISOString() });
  });

  // Primary Supabase Database Connection & Schema Status
  app.get('/api/system/status', async (_req: Request, res: Response) => {
    let diagnostics = await checkSupabaseSchemaDiagnostics();
    if (diagnostics.ready) {
      const created = await bootstrapEnvSupabase();
      if (created) {
        diagnostics = await checkSupabaseSchemaDiagnostics();
      }
    }
    res.json({
      ...diagnostics,
      envConfigured: isEnvSupabaseConfigured(),
    });
  });

  app.post('/api/system/connect-supabase', async (req: Request, res: Response) => {
    if (isEnvSupabaseConfigured()) {
      res.status(409).json({
        error: 'การเชื่อมต่อ Supabase ถูกกำหนดค่าผ่านตัวแปรสภาพแวดล้อม (Secrets) แล้ว',
      });
      return;
    }

    const currentDiag = await checkSupabaseSchemaDiagnostics();
    if (currentDiag.ready) {
      const token = extractBearerToken(req);
      const user = token ? verifySessionToken(token) : null;
      if (!user || user.role !== 'admin') {
        res.status(403).json({
          error: 'ระบบเชื่อมต่อ Supabase พร้อมใช้งานแล้ว เฉพาะผู้ดูแลระบบที่เข้าสู่ระบบเท่านั้นจึงจะเปลี่ยนปลายทางได้',
        });
        return;
      }
    }

    const body = req.body ?? {};
    const supabaseUrl = typeof body.supabase_url === 'string' ? body.supabase_url.trim() : '';
    const secretKey = typeof body.secret_key === 'string' ? body.secret_key.trim() : '';

    if (!supabaseUrl || !secretKey) {
      res.status(400).json({ error: 'กรุณาระบุ SUPABASE_URL และ SUPABASE_SECRET_KEY ให้ครบถ้วน' });
      return;
    }

    const result = await setRuntimeSupabaseConnection(supabaseUrl, secretKey);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    let finalDiagnostics = result.diagnostics;
    if (finalDiagnostics.ready) {
      const created = await bootstrapEnvSupabase();
      if (created) {
        finalDiagnostics = await checkSupabaseSchemaDiagnostics();
      }
    }

    res.json({
      ...finalDiagnostics,
      envConfigured: isEnvSupabaseConfigured(),
    });
  });

  // Authentication & Usage Audit Endpoints (Backed directly by Supabase)
  app.get('/api/auth/status', async (req: Request, res: Response) => {
    const diagnostics = await checkSupabaseSchemaDiagnostics();
    if (!diagnostics.ready) {
      res.json({
        authenticated: false,
        user: null,
        needsBootstrap: false,
        defaultAdminUsername: getEnvAdminUsername(),
        supabaseReady: false,
      });
      return;
    }

    const token = extractBearerToken(req);
    const user = token ? verifySessionToken(token) : null;
    try {
      const totalUsers = await countUsers();
      const needsBootstrap = totalUsers === 0;
      res.json({
        authenticated: Boolean(user),
        user,
        needsBootstrap,
        defaultAdminUsername: getEnvAdminUsername(),
        supabaseReady: true,
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบผู้ใช้ใน Supabase ได้',
        supabaseReady: false,
      });
    }
  });

  app.post('/api/auth/bootstrap', async (req: Request, res: Response) => {
    const diagnostics = await checkSupabaseSchemaDiagnostics();
    if (!diagnostics.ready) {
      res.status(503).json({ error: 'ฐานข้อมูล Supabase ยังไม่พร้อม กรุณารันสคริปต์ SQL สร้างตารางก่อน' });
      return;
    }

    const existingCount = await countUsers();
    if (existingCount > 0) {
      res.status(409).json({ error: 'ระบบได้ตั้งค่าผู้ดูแลระบบเรียบร้อยแล้ว กรุณาเข้าสู่ระบบปกติ' });
      return;
    }

    const body = req.body ?? {};
    const username =
      typeof body.username === 'string' && body.username.trim()
        ? body.username.trim()
        : getEnvAdminUsername();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) {
      res.status(400).json({ error: 'ชื่อผู้ใช้ต้องมีความยาว 3-40 ตัวอักษร (a-z, 0-9, _, ., -)' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 8 ตัวอักษร' });
      return;
    }

    try {
      const userRecord = await createUserRecord({
        id: crypto.randomUUID(),
        username,
        password_hash: hashPasswordScrypt(password),
        role: 'admin',
      });

      const nowIso = new Date().toISOString();
      await updateUserLastLogin(userRecord.id, nowIso);
      await recordUsageAudit(
        req,
        userRecord.username,
        'bootstrap_admin',
        'success',
        'ตั้งค่าผู้ดูแลระบบเริ่มต้นบนฐานข้อมูล Supabase สำเร็จ'
      );

      const sessionUser = { id: userRecord.id, username: userRecord.username, role: userRecord.role };
      const { token, expiresAt } = signSessionToken(sessionUser);
      res.status(201).json({ token, expiresAt, user: sessionUser, supabaseSynced: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ไม่สามารถสร้างบัญชีผู้ดูแลระบบใน Supabase ได้',
      });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const diagnostics = await checkSupabaseSchemaDiagnostics();
    if (!diagnostics.ready) {
      res.status(503).json({ error: 'ฐานข้อมูล Supabase ยังไม่พร้อมใช้งาน กรุณาตรวจสอบตารางและสิทธิ์' });
      return;
    }

    const body = req.body ?? {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
      return;
    }

    const rateKey = `${req.ip}:${username.toLowerCase()}`;
    const rate = checkLoginRateLimit(rateKey);
    if (!rate.allowed) {
      res.status(429).json({
        error: `พยายามเข้าสู่ระบบผิดหลายครั้ง กรุณารอ ${rate.retryAfterSec} วินาที`,
      });
      return;
    }

    try {
      const dbUser = await getUserByUsername(username);
      if (!dbUser || !verifyPasswordScrypt(password, dbUser.password_hash)) {
        recordLoginFailure(rateKey);
        await recordUsageAudit(req, username, 'login_failed', 'error', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
        res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        return;
      }

      clearLoginFailures(rateKey);
      const nowIso = new Date().toISOString();
      await updateUserLastLogin(dbUser.id, nowIso);
      await recordUsageAudit(req, dbUser.username, 'login_success', 'success', 'เข้าสู่ระบบสำเร็จ');

      const sessionUser = { id: dbUser.id, username: dbUser.username, role: dbUser.role };
      const { token, expiresAt } = signSessionToken(sessionUser);
      res.json({ token, expiresAt, user: sessionUser });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างตรวจสอบการเข้าสู่ระบบบน Supabase',
      });
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    if (req.authToken) {
      revokeSessionToken(req.authToken);
    }
    if (req.authUser) {
      await recordUsageAudit(req, req.authUser.username, 'logout', 'success', 'ออกจากระบบ');
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/users', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const [users, supabaseStatus] = await Promise.all([
        listUsersPublic(),
        checkSupabaseSchemaDiagnostics(),
      ]);
      res.json({ users, supabaseStatus });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'โหลดข้อมูลผู้ใช้ไม่สำเร็จ' });
    }
  });

  app.post('/api/auth/users', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบเท่านั้นที่สามารถเพิ่มผู้ใช้ได้' });
      return;
    }

    const body = req.body ?? {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const role = body.role === 'operator' ? 'operator' : 'admin';

    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) {
      res.status(400).json({ error: 'ชื่อผู้ใช้ต้องมีความยาว 3-40 ตัวอักษร (a-z, 0-9, _, ., -)' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 8 ตัวอักษร' });
      return;
    }

    try {
      if (await getUserByUsername(username)) {
        res.status(409).json({ error: 'มีชื่อผู้ใช้นี้ในระบบแล้ว' });
        return;
      }

      const created = await createUserRecord({
        id: crypto.randomUUID(),
        username,
        password_hash: hashPasswordScrypt(password),
        role,
      });

      await recordUsageAudit(
        req,
        req.authUser.username,
        'user_created',
        'success',
        `สร้างบัญชีผู้ใช้ ${created.username} (${created.role}) บน Supabase`
      );

      res.status(201).json({
        user: {
          id: created.id,
          username: created.username,
          role: created.role,
          supabase_synced: true,
          last_login_at: created.last_login_at,
          created_at: created.created_at,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'เพิ่มผู้ใช้ไม่สำเร็จ' });
    }
  });

  app.patch('/api/auth/users/:id/password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const targetId = String(req.params.id);
    if (req.authUser?.role !== 'admin' && req.authUser?.id !== targetId) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เปลี่ยนรหัสผ่านของบัญชีนี้' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8) {
      res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 8 ตัวอักษร' });
      return;
    }

    try {
      const updated = await updateUserPasswordHash(targetId, hashPasswordScrypt(password));
      if (!updated) {
        res.status(404).json({ error: 'ไม่พบบัญชีผู้ใช้' });
        return;
      }

      await recordUsageAudit(
        req,
        req.authUser?.username || 'system',
        'password_updated',
        'success',
        `เปลี่ยนรหัสผ่านบัญชี ${updated.username} บน Supabase`
      );

      res.json({ ok: true, supabaseSynced: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'เปลี่ยนรหัสผ่านไม่สำเร็จ' });
    }
  });

  app.get('/api/auth/logs', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const [logs, supabaseStatus] = await Promise.all([
        listAuthLogs(),
        checkSupabaseSchemaDiagnostics(),
      ]);
      res.json({ logs, supabaseStatus });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'โหลด Log ไม่สำเร็จ' });
    }
  });

  app.post('/api/auth/verify-supabase', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const supabaseStatus = await checkSupabaseSchemaDiagnostics();
    await recordUsageAudit(
      req,
      req.authUser?.username || 'admin',
      'supabase_sync',
      supabaseStatus.ready ? 'success' : 'error',
      supabaseStatus.ready
        ? 'ตรวจสอบการเชื่อมต่อตาราง Supabase ทั้งหมดพร้อมใช้งาน'
        : `พบตารางไม่สมบูรณ์: ${[...supabaseStatus.missingTables, ...supabaseStatus.permissionErrors].join(', ')}`
    );
    res.json({ ok: supabaseStatus.ready, supabaseStatus });
  });

  // Projects CRUD (Protected, Backed 100% by Supabase)
  app.get('/api/projects', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const projects = await listProjectsPublic();
      res.json({ projects });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'โหลดรายการฐานข้อมูลไม่สำเร็จ' });
    }
  });

  app.get('/api/projects/metrics/all', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const records = await listAllProjectRecords();
      const metrics = await Promise.all(
        records.map(async (rec) => {
          const m = await collectProjectUsageMetrics(rec);
          await updateProjectMetricsSnapshot(rec.id, m).catch(() => {});
          return m;
        })
      );
      res.json({ metrics });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ไม่สามารถดึงสถิติการใช้งานฐานข้อมูลได้',
      });
    }
  });

  app.get('/api/projects/:id/metrics', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id);
    const record = await getProjectRecordById(id);
    if (!record) {
      res.status(404).json({ error: 'ไม่พบฐานข้อมูลโปรเจคที่ระบุ' });
      return;
    }
    const metrics = await collectProjectUsageMetrics(record);
    await updateProjectMetricsSnapshot(record.id, metrics).catch(() => {});
    const refreshed = await getProjectPublicById(record.id).catch(() => null);
    if (refreshed) {
      broadcastEvent({ type: 'project:updated', payload: refreshed });
    }
    res.json({ metrics, project: refreshed });
  });

  app.post('/api/projects/test-connection', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const { supabase_url, api_key, trigger_mode, target_resource } = req.body ?? {};
    if (typeof supabase_url !== 'string' || typeof api_key !== 'string' || !api_key.trim()) {
      res.status(400).json({ error: 'กรุณาระบุ Supabase URL และ API Key ให้ครบถ้วน' });
      return;
    }
    const mode: TriggerMode = VALID_MODES.includes(trigger_mode) ? trigger_mode : 'rest_heartbeat';
    const result = await testSupabaseConnection({
      supabaseUrl: supabase_url,
      apiKey: api_key.trim(),
      triggerMode: mode,
      targetResource: typeof target_resource === 'string' ? target_resource : '',
    });
    res.json(result);
  });

  app.post('/api/projects', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const projectName = typeof body.project_name === 'string' ? body.project_name.trim() : '';
    const operationDesc = typeof body.operation_desc === 'string' ? body.operation_desc.trim() : '';
    const projectEmail = typeof body.project_email === 'string' ? body.project_email.trim() : '';
    const supabaseUrl = typeof body.supabase_url === 'string' ? body.supabase_url.trim() : '';
    const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';

    if (!projectName || projectName.length > 100) {
      res.status(400).json({ error: 'กรุณาระบุชื่อโปรเจค (ไม่เกิน 100 ตัวอักษร)' });
      return;
    }
    if (!operationDesc || operationDesc.length > 240) {
      res.status(400).json({ error: 'กรุณาระบุรายละเอียดการทำงานของฐานข้อมูล' });
      return;
    }
    if (!isValidEmail(projectEmail)) {
      res.status(400).json({ error: 'รูปแบบอีเมลโปรเจคไม่ถูกต้อง' });
      return;
    }
    if (!apiKey || apiKey.length < 12) {
      res.status(400).json({ error: 'กรุณาระบุ Supabase API Key ที่ถูกต้อง' });
      return;
    }

    const urlCheck = await validateSupabaseUrl(supabaseUrl);
    if (!urlCheck.ok) {
      res.status(400).json({ error: urlCheck.error });
      return;
    }

    const pageUrlCheck = normalizeAppPageUrl(body.app_page_url);
    if (!pageUrlCheck.ok) {
      res.status(400).json({ error: pageUrlCheck.error });
      return;
    }

    const rpcNameCheck = normalizeMetricsRpcName(body.metrics_rpc_name);
    if (!rpcNameCheck.ok) {
      res.status(400).json({ error: rpcNameCheck.error });
      return;
    }
    const databaseLimitMb = normalizeDatabaseLimitMb(body.database_limit_mb);

    try {
      const triggerMode: TriggerMode = VALID_MODES.includes(body.trigger_mode)
        ? body.trigger_mode
        : 'rest_heartbeat';
      const targetResource = typeof body.target_resource === 'string' ? body.target_resource.trim() : '';
      const scheduleMinutes = Math.max(0, Math.min(Number(body.schedule_minutes ?? 360) || 0, 10080));
      const isActive = body.is_active !== false;
      const notifyOnSuccess = body.notify_on_success !== false;
      const notifyOnError = body.notify_on_error !== false;
      const latencyThresholdMs = Math.max(200, Math.min(Number(body.latency_threshold_ms ?? 2500) || 2500, 30000));
      const existingCount = (await listProjectsPublic()).length;
      const colorTag =
        typeof body.color_tag === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.color_tag)
          ? body.color_tag
          : COLOR_PALETTE[existingCount % COLOR_PALETTE.length];

      const created = await createProjectRecord({
        id: crypto.randomUUID(),
        project_name: projectName,
        operation_desc: operationDesc,
        project_email: projectEmail,
        app_page_url: pageUrlCheck.value,
        supabase_url: urlCheck.normalizedUrl,
        api_key_encrypted: encryptSecret(apiKey),
        key_preview: maskSecret(apiKey),
        trigger_mode: triggerMode,
        target_resource: targetResource,
        schedule_minutes: scheduleMinutes,
        is_active: isActive,
        notify_on_success: notifyOnSuccess,
        notify_on_error: notifyOnError,
        latency_threshold_ms: latencyThresholdMs,
        color_tag: colorTag,
        webhook_secret: generateWebhookSecret(),
        metrics_rpc_name: rpcNameCheck.value,
        database_limit_mb: databaseLimitMb,
        next_run_at: isActive ? computeNextRunIso(scheduleMinutes) : null,
      });

      broadcastEvent({ type: 'project:updated', payload: created });
      await recordUsageAudit(
        req,
        req.authUser?.username || 'admin',
        'project_created',
        'success',
        `เพิ่มฐานข้อมูล ${created.project_name} (${created.supabase_url})`
      );

      let initialRun = null;
      if (body.trigger_immediately === true) {
        initialRun = await executeProjectTrigger(created.id, 'manual', getRequestAppUrl(req));
      }

      res.status(201).json({ project: initialRun?.project ?? created, initialRun });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'บันทึกฐานข้อมูลไม่สำเร็จ' });
    }
  });

  app.patch('/api/projects/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id);
    const existing = await getProjectRecordById(id);
    if (!existing) {
      res.status(404).json({ error: 'ไม่พบฐานข้อมูลโปรเจคที่ระบุ' });
      return;
    }

    const body = req.body ?? {};
    const updates: Parameters<typeof updateProjectRecord>[1] = {};

    if (body.project_name !== undefined) {
      const val = String(body.project_name).trim();
      if (!val || val.length > 100) {
        res.status(400).json({ error: 'ชื่อโปรเจคไม่ถูกต้อง' });
        return;
      }
      updates.project_name = val;
    }
    if (body.operation_desc !== undefined) {
      const val = String(body.operation_desc).trim();
      if (!val || val.length > 240) {
        res.status(400).json({ error: 'รายละเอียดการทำงานไม่ถูกต้อง' });
        return;
      }
      updates.operation_desc = val;
    }
    if (body.project_email !== undefined) {
      const val = String(body.project_email).trim();
      if (!isValidEmail(val)) {
        res.status(400).json({ error: 'อีเมลโปรเจคไม่ถูกต้อง' });
        return;
      }
      updates.project_email = val;
    }
    if (body.app_page_url !== undefined) {
      const pageUrlCheck = normalizeAppPageUrl(body.app_page_url);
      if (!pageUrlCheck.ok) {
        res.status(400).json({ error: pageUrlCheck.error });
        return;
      }
      updates.app_page_url = pageUrlCheck.value;
    }
    if (body.supabase_url !== undefined) {
      const urlCheck = await validateSupabaseUrl(String(body.supabase_url));
      if (!urlCheck.ok) {
        res.status(400).json({ error: urlCheck.error });
        return;
      }
      updates.supabase_url = urlCheck.normalizedUrl;
    }
    if (typeof body.api_key === 'string' && body.api_key.trim().length > 0) {
      const key = body.api_key.trim();
      if (key.length < 12) {
        res.status(400).json({ error: 'API Key สั้นเกินไป' });
        return;
      }
      updates.api_key_encrypted = encryptSecret(key);
      updates.key_preview = maskSecret(key);
    }
    if (body.trigger_mode !== undefined && VALID_MODES.includes(body.trigger_mode)) {
      updates.trigger_mode = body.trigger_mode;
    }
    if (body.target_resource !== undefined) {
      updates.target_resource = String(body.target_resource).trim();
    }
    if (body.schedule_minutes !== undefined) {
      updates.schedule_minutes = Math.max(0, Math.min(Number(body.schedule_minutes) || 0, 10080));
    }
    if (body.is_active !== undefined) {
      updates.is_active = Boolean(body.is_active);
    }
    if (body.notify_on_success !== undefined) {
      updates.notify_on_success = Boolean(body.notify_on_success);
    }
    if (body.notify_on_error !== undefined) {
      updates.notify_on_error = Boolean(body.notify_on_error);
    }
    if (body.latency_threshold_ms !== undefined) {
      updates.latency_threshold_ms = Math.max(200, Math.min(Number(body.latency_threshold_ms) || 2500, 30000));
    }
    if (typeof body.color_tag === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.color_tag)) {
      updates.color_tag = body.color_tag;
    }
    if (body.regenerate_webhook_secret === true) {
      updates.webhook_secret = generateWebhookSecret();
    }
    if (body.metrics_rpc_name !== undefined) {
      const rpcCheck = normalizeMetricsRpcName(body.metrics_rpc_name);
      if (!rpcCheck.ok) {
        res.status(400).json({ error: rpcCheck.error });
        return;
      }
      updates.metrics_rpc_name = rpcCheck.value;
    }
    if (body.database_limit_mb !== undefined) {
      updates.database_limit_mb = normalizeDatabaseLimitMb(body.database_limit_mb);
    }

    const effectiveActive = updates.is_active ?? Boolean(existing.is_active);
    const effectiveSchedule = updates.schedule_minutes ?? existing.schedule_minutes;
    updates.next_run_at = effectiveActive ? computeNextRunIso(effectiveSchedule) : null;

    try {
      const updated = await updateProjectRecord(id, updates);
      if (updated) {
        broadcastEvent({ type: 'project:updated', payload: updated });
        await recordUsageAudit(
          req,
          req.authUser?.username || 'admin',
          'project_updated',
          'success',
          `อัปเดตฐานข้อมูล ${updated.project_name}`
        );
      }
      res.json({ project: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'อัปเดตฐานข้อมูลไม่สำเร็จ' });
    }
  });

  app.delete('/api/projects/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id);
    const existing = await getProjectRecordById(id);
    const deleted = await deleteProjectRecord(id);
    if (!deleted || !existing) {
      res.status(404).json({ error: 'ไม่พบโปรเจคที่ต้องการลบ' });
      return;
    }
    broadcastEvent({ type: 'project:deleted', payload: { id } });
    await recordUsageAudit(
      req,
      req.authUser?.username || 'admin',
      'project_deleted',
      'success',
      `ลบฐานข้อมูล ${existing.project_name}`
    );
    res.json({ ok: true });
  });

  // Trigger Now (single project)
  app.post('/api/projects/:id/trigger', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id);
    const source = req.body?.source === 'github_action' ? 'github_action' : 'manual';
    const result = await executeProjectTrigger(id, source, getRequestAppUrl(req));
    if (!result) {
      res.status(404).json({ error: 'ไม่พบฐานข้อมูลโปรเจคที่ระบุ' });
      return;
    }
    await recordUsageAudit(
      req,
      req.authUser?.username || 'admin',
      'project_triggered',
      result.log.status === 'error' ? 'error' : 'success',
      `กระตุ้น ${result.project.project_name} (${result.log.latency_ms}ms)`
    );
    res.json(result);
  });

  // Trigger All Active Projects
  app.post('/api/projects/trigger-all', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const projects = (await listProjectsPublic()).filter((p) => p.is_active);
    const results = [];
    for (const proj of projects) {
      const r = await executeProjectTrigger(proj.id, 'manual', getRequestAppUrl(req));
      if (r) results.push(r);
    }
    await recordUsageAudit(
      req,
      req.authUser?.username || 'admin',
      'projects_trigger_all',
      'success',
      `สั่งกระตุ้นฐานข้อมูลที่เปิดใช้งานทั้งหมด ${results.length} โปรเจค`
    );
    res.json({ triggeredCount: results.length, results });
  });

  // Inbound Webhook from Supabase Database Trigger (pg_net) or Edge Function
  app.post('/api/webhooks/supabase/:projectId', async (req: Request, res: Response) => {
    const projectId = String(req.params.projectId);
    const project = await getProjectRecordById(projectId);
    if (!project) {
      res.status(404).json({ error: 'Unknown project' });
      return;
    }

    const headerSig =
      (req.headers['x-supapulse-secret'] as string) ||
      (req.headers['authorization']?.replace(/^Bearer\s+/i, '') ?? '');

    if (!headerSig || !timingSafeCompare(headerSig.trim(), project.webhook_secret)) {
      res.status(401).json({ error: 'Invalid webhook secret' });
      return;
    }

    const body = req.body ?? {};
    const eventName = typeof body.event === 'string' ? body.event : 'postgres_trigger';
    const table = typeof body.table === 'string' ? body.table : 'database';
    const summaryText =
      typeof body.message === 'string'
        ? body.message.slice(0, 500)
        : `ได้รับเหตุการณ์ "${eventName}" จากตาราง ${table} ใน Supabase`;

    const nowIso = new Date().toISOString();
    const latency = Math.max(0, Number(body.latency_ms ?? 0) || 0);

    const log = await insertTriggerLog({
      id: crypto.randomUUID(),
      project_id: project.id,
      project_name: project.project_name,
      color_tag: project.color_tag,
      trigger_source: 'edge_webhook',
      trigger_mode: project.trigger_mode,
      status: body.status === 'error' ? 'error' : 'success',
      http_status: 200,
      latency_ms: latency,
      response_summary: summaryText,
      error_message: body.status === 'error' ? summaryText : null,
      triggered_at: nowIso,
    });

    await updateProjectExecutionStatus(
      project.id,
      log.status,
      latency,
      nowIso,
      project.is_active ? computeNextRunIso(project.schedule_minutes) : null
    );

    const notification = await insertNotification({
      id: crypto.randomUUID(),
      project_id: project.id,
      project_name: project.project_name,
      severity: log.status === 'error' ? 'error' : 'info',
      title: `Trigger แบบเรียลไทม์จาก ${project.project_name}`,
      message: `${summaryText} · ผู้ดูแล: ${project.project_email}`,
      channel: 'edge_trigger',
      created_at: nowIso,
    });

    const updatedProject = await getProjectPublicById(project.id);
    broadcastEvent({ type: 'trigger:log', payload: log });
    broadcastEvent({ type: 'notification:new', payload: notification });
    if (updatedProject) {
      broadcastEvent({ type: 'project:updated', payload: updatedProject });
    }

    res.json({ ok: true, logId: log.id, notificationId: notification.id });
  });

  // Logs & Analytics (Protected)
  app.get('/api/logs', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const logs = await listTriggerLogs({
        projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        source: typeof req.query.source === 'string' ? req.query.source : undefined,
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : 150,
      });
      res.json({ logs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'โหลด Log ไม่สำเร็จ' });
    }
  });

  app.get('/api/analytics', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const days = typeof req.query.days === 'string' ? Number(req.query.days) : 14;
      const result = await getAnalyticsDaily(Number.isFinite(days) ? days : 14);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'โหลดสถิติไม่สำเร็จ' });
    }
  });

  // Notifications & Settings (Protected)
  app.get('/api/notifications', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const [notifications, settings] = await Promise.all([
        listNotifications(),
        getNotificationSettings(),
      ]);
      res.json({ notifications, settings });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'โหลดแจ้งเตือนไม่สำเร็จ' });
    }
  });

  app.post('/api/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    await markNotificationRead(String(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    await markAllNotificationsRead();
    res.json({ ok: true });
  });

  app.delete('/api/notifications', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    await clearOldNotifications();
    res.json({ ok: true });
  });

  app.patch('/api/notification-settings', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    if (typeof body.webhook_forward_url === 'string' && body.webhook_forward_url.trim()) {
      const check = await validateSupabaseUrl(body.webhook_forward_url.trim());
      if (!check.ok) {
        res.status(400).json({ error: `Webhook URL ไม่ถูกต้อง: ${check.error}` });
        return;
      }
    }
    const updated = await updateNotificationSettings({
      realtime_toast: body.realtime_toast !== undefined ? Boolean(body.realtime_toast) : undefined,
      sound_enabled: body.sound_enabled !== undefined ? Boolean(body.sound_enabled) : undefined,
      browser_push: body.browser_push !== undefined ? Boolean(body.browser_push) : undefined,
      email_alert_enabled: body.email_alert_enabled !== undefined ? Boolean(body.email_alert_enabled) : undefined,
      default_alert_email:
        typeof body.default_alert_email === 'string' ? body.default_alert_email.trim() : undefined,
      webhook_forward_url:
        typeof body.webhook_forward_url === 'string' ? body.webhook_forward_url.trim() : undefined,
    });
    res.json({ settings: updated });
  });

  // Vite / Static middleware
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SupaPulse server running on http://0.0.0.0:${PORT} (100% Supabase mode)`);
    startAutoScheduler(() => getRequestAppUrl());
  });
}

startServer().catch((err) => {
  console.error('Failed to start SupaPulse server:', err);
  process.exit(1);
});
