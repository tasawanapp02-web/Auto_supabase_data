import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

const FALLBACK_KEY = crypto.randomBytes(32);

function getEncryptionKey(): Buffer {
  const envKey = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (envKey && envKey.length > 0) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  return FALLBACK_KEY;
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string): string | null {
  try {
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, authTagHex, encryptedHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const encrypted = Buffer.from(encryptedHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 10) {
    return '••••••••';
  }
  return `${trimmed.slice(0, 5)}••••••${trimmed.slice(-4)}`;
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString('hex')}`;
}

export function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const cleanIp = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (cleanIp === '::1' || cleanIp === '::' || cleanIp === '0.0.0.0') {
    return true;
  }
  if (cleanIp.startsWith('::ffff:')) {
    const v4 = cleanIp.slice(7);
    return isPrivateOrBlockedIp(v4);
  }
  if (net.isIPv4(cleanIp)) {
    const parts = cleanIp.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(cleanIp)) {
    if (cleanIp.startsWith('fe80:') || cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return true;
}

export async function validateSupabaseUrl(rawUrl: string): Promise<{ ok: true; normalizedUrl: string } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'รูปแบบ Supabase URL ไม่ถูกต้อง' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Supabase URL ต้องใช้โปรโตคอล https:// เท่านั้น' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'ไม่อนุญาตให้ระบุข้อมูลยืนยันตัวตนใน URL' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    return { ok: false, error: 'ไม่อนุญาตให้เชื่อมต่อโฮสต์ภายในหรือ localhost' };
  }

  if (net.isIP(hostname) && isPrivateOrBlockedIp(hostname)) {
    return { ok: false, error: 'ไม่อนุญาตให้เชื่อมต่อ IP เครือข่ายภายใน' };
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      return { ok: false, error: 'ไม่สามารถแปลงชื่อโดเมนของ Supabase URL ได้' };
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        return { ok: false, error: 'โดเมนปลายทางชี้ไปยัง IP เครือข่ายภายในที่ถูกจำกัด' };
      }
    }
  } catch {
    return { ok: false, error: 'ไม่สามารถตรวจสอบ DNS ของ Supabase URL ได้ กรุณาตรวจสอบ URL อีกครั้ง' };
  }

  const normalizedUrl = `${parsed.protocol}//${parsed.host}`;
  return { ok: true, normalizedUrl };
}
