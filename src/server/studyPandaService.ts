import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array {
  let s = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return new Uint8Array(Buffer.from(s, 'base64'));
}

const PROXY_WRAPPER_HOSTS = new Set([
  'thunderstudy.site',
  'pw.thunderstudy.site',
  'batches.thunderstudy.site',
  'proxy.studypanda.study',
  'pw.studypanda.study',
  'physicswalla.studypanda.study',
  'physicswalla.studypanda.live',
  'streampw.studypanda.live',
  'proxy.studybeepro.site',
  'pw.studybeepro.site',
  'physicswallah.studybeepro.site',
  'proxy.studybeepro.in',
  'pw.studybeepro.in',
  'physicswallah.studybeepro.in',
  'pw.primestudy.site',
  'pw.primestudy.live',
  'batches.primestudy.live',
  'studyhulk.primestudy.live',
  'pw.nexthope.site',
  'asmultiverse.site',
  'cdn.bidweb.lol',
  'bidweb.lol',
  'pwakki.akkistudyx.in',
  'pw.akkistudyx.in',
  'akkistudyx.in',
  'pw.pwakki.in',
  'pwakki.in',
  'litestudys.site',
  'physicswallah.litestudys.site',
  'pw.litestudys.site',
]);

function isSafePublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '::1' ||
      h.startsWith('127.') ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      h.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function unwrapStudyPandaStreamUrl(raw: string): string {
  let current = raw.trim();
  if (!current) return '';
  if (current.startsWith('/api/pw-proxy/')) {
    const inner = current.slice('/api/pw-proxy/'.length).replace(/^\/+/, '');
    current = /^https?:\/\//i.test(inner) ? inner : `https://${inner}`;
  }
  if (!/^https?:\/\//i.test(current)) return '';
  for (let i = 0; i < 4; i++) {
    try {
      const parsed = new URL(current);
      const host = parsed.hostname.toLowerCase();
      if (!PROXY_WRAPPER_HOSTS.has(host)) break;
      let innerPath = parsed.pathname.replace(/^\/+/, '');
      if (innerPath.toLowerCase().startsWith('api/pw-proxy/')) {
        innerPath = innerPath.slice('api/pw-proxy/'.length).replace(/^\/+/, '');
      }
      if (innerPath.toLowerCase().startsWith('cdn/')) {
        innerPath = innerPath.slice(4).replace(/^\/+/, '');
      }
      if (!innerPath.includes('/')) break;
      current = /^https?:\/\//i.test(innerPath)
        ? `${innerPath}${parsed.search}`
        : `https://${innerPath}${parsed.search}`;
    } catch {
      break;
    }
  }
  return isSafePublicHttpUrl(current) ? current : '';
}

async function createSecurePlayerHandshake(batchId: string, childId: string) {
  const cleanBatch = String(batchId || '').trim();
  const cleanChild = String(childId || '').trim();
  const ts = String(Date.now());
  const nonceBytes = webcrypto.getRandomValues(new Uint8Array(16));
  const nonce = toBase64Url(nonceBytes);
  const keyPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pubKeyRaw = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
  const pubKey = toBase64Url(pubKeyRaw);
  const encoder = new TextEncoder();
  const proofInput = `StudyBeePlayerShield::v2|${cleanBatch}|${cleanChild}|${ts}|${nonce}|${pubKey}`;
  const proofDigest = new Uint8Array(await subtle.digest('SHA-256', encoder.encode(proofInput)));
  const proof = toBase64Url(proofDigest);

  return {
    headers: {
      'X-Player-Key': pubKey,
      'X-Player-Ts': ts,
      'X-Player-Nonce': nonce,
      'X-Player-Proof': proof,
    } as Record<string, string>,
    decrypt: async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (!payload || !payload.encrypted) return payload;
      const epk = typeof payload.epk === 'string' ? payload.epk : '';
      const salt = typeof payload.salt === 'string' ? payload.salt : '';
      const iv = typeof payload.iv === 'string' ? payload.iv : '';
      const cipher = typeof payload.payload === 'string' ? payload.payload : '';
      if (!epk || !salt || !iv || !cipher) {
        throw new Error('Invalid encrypted stream payload');
      }
      const serverPub = await subtle.importKey(
        'raw',
        fromBase64Url(epk),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        [],
      );
      const sharedBits = await subtle.deriveBits({ name: 'ECDH', public: serverPub }, keyPair.privateKey, 256);
      const serverSalt = fromBase64Url(salt);
      const combinedSalt = new Uint8Array(nonceBytes.length + serverSalt.length);
      combinedSalt.set(nonceBytes, 0);
      combinedSalt.set(serverSalt, nonceBytes.length);
      const info = encoder.encode(`sb-vdo-v2|${cleanBatch}|${cleanChild}|${ts}`);
      const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
      const aesKey = await subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: combinedSalt, info },
        hkdfKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt'],
      );
      const plainBuf = await subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: info },
        aesKey,
        fromBase64Url(cipher),
      );
      return JSON.parse(new TextDecoder().decode(plainBuf)) as Record<string, unknown>;
    },
  };
}

export interface StudyPandaResolvedStream {
  ok: boolean;
  provider: 'studypanda';
  kind: 'hls' | 'dash' | 'mp4' | 'youtube';
  manifestUrl: string;
  clearKeys: Record<string, string> | null;
  licenseUrl: string | null;
  licenseToken: string | null;
  corsDirectAllowed: boolean;
  refererHint: string;
  extraQuery?: string | null;
  expiresAtMs?: number | null;
  error?: string;
}

export interface StudyPandaResolveOptions {
  batchId: string;
  subjectId?: string;
  subjectObjId?: string;
  childId: string;
  extraChildIds?: string[];
  videoDetailsId?: string;
  videoType?: string;
  playType?: string;
  fresh?: boolean;
  userAgent?: string;
  onLog?: (msg: string) => void;
}

interface PersistedStudyPandaSession {
  origin: string;
  cookies: Record<string, string>;
  userName?: string;
  phoneMasked?: string;
  savedAt: number;
  updatedAt: number;
}

interface StreamCacheEntry {
  result: StudyPandaResolvedStream;
  expiresAt: number;
}

const DEFAULT_ORIGIN = 'https://streampw.studypanda.live';
const ALLOWED_ORIGINS = new Set([
  'https://streampw.studypanda.live',
  'https://physicswallah.studybeepro.in',
]);
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_PERSIST_PATH = path.resolve(process.cwd(), 'data', 'studypanda-session.json');
const MAX_STREAM_CACHE = 400;

function normalizeOrigin(raw?: string): string {
  const cleaned = (raw || process.env.STUDYPANDA_ORIGIN || DEFAULT_ORIGIN).trim().replace(/\/+$/, '');
  if (ALLOWED_ORIGINS.has(cleaned)) return cleaned;
  return DEFAULT_ORIGIN;
}

function sanitizeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '';
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

function extractSetCookiePairs(headers: Headers): Record<string, string> {
  const pairs: Record<string, string> = {};
  const list =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') || '').split(/,(?=\s*[^;=,\s]+=)/);

  for (const raw of list) {
    const first = raw.split(';')[0]?.trim() || '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = sanitizeHeaderValue(first.slice(0, eq));
    const val = sanitizeHeaderValue(first.slice(eq + 1));
    if (!name) continue;
    if (!val || val === 'deleted') {
      delete pairs[name];
    } else {
      pairs[name] = val;
    }
  }
  return pairs;
}

function normalizeStudyPandaCookies(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...raw };
  if (out.access_token && !out.accessToken) {
    out.accessToken = out.access_token;
  }
  if (out.refresh_token && !out.refreshToken) {
    out.refreshToken = out.refresh_token;
  }
  if (out.token && !out.accessToken) {
    out.accessToken = out.token;
  }
  return out;
}

function parseRawCookieString(raw: string): Record<string, string> {
  const cleaned = sanitizeHeaderValue(raw).replace(/^cookie:\s*/i, '');
  if (!cleaned) return {};
  // Allow pasting a raw JWT access token directly (e.g. "Bearer eyJ..." or "eyJ...")
  const bareJwt = cleaned.replace(/^bearer\s+/i, '').trim();
  if (!cleaned.includes('=') && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(bareJwt)) {
    return { accessToken: bareJwt };
  }
  const out: Record<string, string> = {};
  for (const part of cleaned.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (k && v) out[k] = v;
  }
  return normalizeStudyPandaCookies(out);
}

function serializeCookies(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([k, v]) => Boolean(k && v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function appendSignedQuery(baseUrl: string, signedQuery?: string | null): string {
  const url = baseUrl.trim();
  const q = (signedQuery || '').trim();
  if (!url || !q) return url;
  if (/^https?:\/\//i.test(q)) return q;
  const cleanQ = q.replace(/^[?&]+/, '');
  if (!cleanQ) return url;
  if (url.includes('Signature=') || url.includes('Policy=')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${cleanQ}`;
}

function normalizeClearKeys(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const kid = String((item as Record<string, unknown>).kid || (item as Record<string, unknown>).keyId || '').trim();
        const key = String((item as Record<string, unknown>).k || (item as Record<string, unknown>).key || '').trim();
        if (kid && key) out[kid] = key;
      }
    }
  } else {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.keyId === 'string' && typeof rec.key === 'string' && rec.keyId.trim() && rec.key.trim()) {
      out[rec.keyId.trim()] = rec.key.trim();
    } else if (typeof rec.kid === 'string' && typeof rec.key === 'string' && rec.kid.trim() && rec.key.trim()) {
      out[rec.kid.trim()] = rec.key.trim();
    } else {
      for (const [k, v] of Object.entries(rec)) {
        if (typeof v === 'string' && k.trim().length >= 8 && v.trim().length >= 8) {
          out[k.trim()] = v.trim();
        }
      }
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function detectStreamKind(url: string, explicitType?: string): 'hls' | 'dash' | 'mp4' | 'youtube' {
  const lowerUrl = url.toLowerCase();
  const lowerType = (explicitType || '').toLowerCase();
  if (lowerType === 'youtube' || /youtu\.?be|youtube\.com/i.test(lowerUrl)) return 'youtube';
  if (lowerType === 'dash' || lowerUrl.includes('.mpd')) return 'dash';
  if (lowerType === 'mp4' || /\.(?:mp4|webm|mkv)(?:\?|$)/i.test(lowerUrl)) return 'mp4';
  if (lowerType === 'hls' || lowerUrl.includes('.m3u8')) return 'hls';
  return lowerUrl.includes('dash') ? 'dash' : 'hls';
}

class StudyPandaService {
  private origin: string = normalizeOrigin();
  private cookies: Record<string, string> = {};
  private pendingLoginCookies: Record<string, string> = {};
  private userName = '';
  private phoneMasked = '';
  private savedAt = 0;
  private updatedAt = 0;
  private lastError: string | null = null;
  private sessionExpired = false;
  private needsVerification = false;
  private verifyUrl: string | null = null;
  private fastPathBlockedUntil = 0;
  private lastSuccessAt = 0;
  private verifiedBatches = new Set<string>();
  private unverifiedBatchUntil = new Map<string, number>();
  private streamCache = new Map<string, StreamCacheEntry>();
  private inflight = new Map<string, Promise<StudyPandaResolvedStream | null>>();

  constructor() {
    this.loadPersistedSession();
  }

  private loadPersistedSession(): void {
    try {
      const envCookie = (process.env.STUDYPANDA_COOKIE || '').trim();
      const envAccessToken = (process.env.STUDYPANDA_ACCESS_TOKEN || '').trim();
      const envRefreshToken = (process.env.STUDYPANDA_REFRESH_TOKEN || '').trim();
      const envParsed: Record<string, string> = envCookie ? parseRawCookieString(envCookie) : {};
      if (envAccessToken && !envParsed.accessToken) {
        envParsed.accessToken = sanitizeHeaderValue(envAccessToken);
      }
      if (envRefreshToken && !envParsed.refreshToken) {
        envParsed.refreshToken = sanitizeHeaderValue(envRefreshToken);
      }
      if (Object.keys(envParsed).length > 0) {
        this.cookies = normalizeStudyPandaCookies(envParsed);
        this.savedAt = Date.now();
        this.updatedAt = Date.now();
      }
      if (!fs.existsSync(SESSION_PERSIST_PATH)) return;
      const raw = fs.readFileSync(SESSION_PERSIST_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedStudyPandaSession>;
      if (parsed && typeof parsed === 'object' && parsed.cookies && typeof parsed.cookies === 'object') {
        const validCookies: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed.cookies)) {
          if (typeof v === 'string' && v.trim()) {
            validCookies[k] = v.trim();
          }
        }
        if (Object.keys(validCookies).length > 0) {
          this.origin = normalizeOrigin(parsed.origin);
          this.cookies = validCookies;
          this.userName = typeof parsed.userName === 'string' ? parsed.userName : '';
          this.phoneMasked = typeof parsed.phoneMasked === 'string' ? parsed.phoneMasked : '';
          this.savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now();
          this.updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : this.savedAt;
        }
      }
    } catch {
      // ignore corrupted session file
    }
  }

  private persistSession(): void {
    try {
      const dir = path.dirname(SESSION_PERSIST_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const payload: PersistedStudyPandaSession = {
        origin: this.origin,
        cookies: this.cookies,
        userName: this.userName,
        phoneMasked: this.phoneMasked,
        savedAt: this.savedAt,
        updatedAt: this.updatedAt,
      };
      fs.writeFileSync(SESSION_PERSIST_PATH, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // non-fatal on read-only FS
    }
  }

  private absorbCookies(headers: Headers): boolean {
    const incoming = extractSetCookiePairs(headers);
    const keys = Object.keys(incoming);
    if (keys.length === 0) return false;
    Object.assign(this.cookies, incoming);
    this.updatedAt = Date.now();
    this.persistSession();
    return true;
  }

  private isJwtExpired(token?: string): boolean {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        exp?: number;
        ActualToken?: string;
      };
      const nowSec = Math.floor(Date.now() / 1000);
      if (typeof payload.exp === 'number' && payload.exp <= nowSec + 30) {
        return true;
      }
      if (typeof payload.ActualToken === 'string' && payload.ActualToken.split('.').length === 3) {
        const inner = JSON.parse(
          Buffer.from(payload.ActualToken.split('.')[1], 'base64url').toString('utf8'),
        ) as { exp?: number };
        if (typeof inner.exp === 'number' && inner.exp <= nowSec + 30) {
          return true;
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  public isSessionExpired(): boolean {
    if (this.sessionExpired) return true;
    const token = this.cookies.accessToken || this.cookies.access_token || this.cookies.token;
    if (token && this.isJwtExpired(token)) {
      this.sessionExpired = true;
      this.lastError = 'StudyPanda session expired — please re-verify OTP to resume primary streams.';
      return true;
    }
    return false;
  }

  public isConnected(): boolean {
    return Object.keys(this.cookies).length > 0 && !this.isSessionExpired();
  }

  public isReadyForFastPath(batchId?: string): boolean {
    if (!this.isConnected()) return false;
    if (this.fastPathBlockedUntil > Date.now()) return false;
    if (batchId) {
      const blockedUntil = this.unverifiedBatchUntil.get(batchId.trim());
      if (blockedUntil && blockedUntil > Date.now()) return false;
    }
    return true;
  }

  public isBatchVerified(batchId?: string): boolean {
    if (!batchId || !this.isConnected()) return false;
    return this.verifiedBatches.has(batchId.trim());
  }

  public getOrigin(): string {
    return this.origin;
  }

  public getStatus() {
    const expired = this.isSessionExpired();
    const anonId = this.cookies.anon_id || '';
    const defaultVerifyUrl =
      this.isConnected() && anonId
        ? `${this.origin}/key-generate?anon_id=${encodeURIComponent(anonId)}&batchId=698ad3519549b300a5e1cc6a`
        : null;
    return {
      ok: true,
      connected: this.isConnected(),
      sessionExpired: expired,
      origin: this.origin,
      userName: this.userName || null,
      phoneMasked: this.phoneMasked || null,
      cookieCount: Object.keys(this.cookies).length,
      savedAt: this.savedAt,
      updatedAt: this.updatedAt,
      lastSuccessAt: this.lastSuccessAt,
      cachedStreams: this.streamCache.size,
      needsVerification: this.needsVerification,
      verifyUrl: this.verifyUrl || defaultVerifyUrl,
      lastError: this.lastError,
    };
  }

  public clearSession(): void {
    this.cookies = {};
    this.pendingLoginCookies = {};
    this.userName = '';
    this.phoneMasked = '';
    this.savedAt = 0;
    this.updatedAt = 0;
    this.lastError = null;
    this.sessionExpired = false;
    this.needsVerification = false;
    this.verifyUrl = null;
    this.fastPathBlockedUntil = 0;
    this.streamCache.clear();
    try {
      if (fs.existsSync(SESSION_PERSIST_PATH)) {
        fs.unlinkSync(SESSION_PERSIST_PATH);
      }
    } catch {
      // ignore
    }
  }

  private async bootstrapAnonCookies(origin: string): Promise<Record<string, string>> {
    try {
      const r = await fetch(`${origin}/auth`, {
        method: 'GET',
        signal: AbortSignal.timeout(7_000),
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      return extractSetCookiePairs(r.headers);
    } catch {
      return {};
    }
  }

  public async sendOtp(
    rawPhone: string,
    smsType: '0' | '1' = '0',
    targetOrigin?: string,
  ): Promise<{ ok: boolean; message: string; origin: string }> {
    const phoneNumber = rawPhone.replace(/\D/g, '').slice(-10);
    const origin = normalizeOrigin(targetOrigin || this.origin);
    if (!/^\d{10}$/.test(phoneNumber)) {
      return { ok: false, message: 'Please enter a valid 10-digit mobile number.', origin };
    }

    try {
      const anonCookies = this.pendingLoginCookies.anon_id
        ? this.pendingLoginCookies
        : { ...this.pendingLoginCookies, ...(await this.bootstrapAnonCookies(origin)) };
      const reqHeaders: Record<string, string> = {
        'User-Agent': DEFAULT_UA,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: origin,
        Referer: `${origin}/auth`,
      };
      const initCookie = serializeCookies(anonCookies);
      if (initCookie) reqHeaders.Cookie = initCookie;

      const resp = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers: reqHeaders,
        body: JSON.stringify({
          phoneNumber,
          smsType: smsType === '1' ? '1' : '0',
          fallback: 'false',
        }),
      });

      const preCookies = { ...anonCookies, ...extractSetCookiePairs(resp.headers) };
      this.pendingLoginCookies = preCookies;

      const json = (await resp.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        error?: string;
      } | null;

      if (!resp.ok || !json?.success) {
        const msg = json?.message || json?.error || `Failed to send OTP (HTTP ${resp.status}).`;
        this.lastError = msg;
        return { ok: false, message: msg, origin };
      }

      this.origin = origin;
      this.lastError = null;
      return {
        ok: true,
        message: json.message || `OTP sent via ${smsType === '1' ? 'WhatsApp' : 'SMS'}!`,
        origin,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error sending OTP.';
      this.lastError = msg;
      return { ok: false, message: msg, origin };
    }
  }

  public async verifyOtp(
    rawPhone: string,
    rawOtp: string,
    targetOrigin?: string,
  ): Promise<{ ok: boolean; message: string; status: ReturnType<StudyPandaService['getStatus']> }> {
    const phoneNumber = rawPhone.replace(/\D/g, '').slice(-10);
    const otp = rawOtp.replace(/\D/g, '').trim();
    const origin = normalizeOrigin(targetOrigin || this.origin);

    if (!/^\d{10}$/.test(phoneNumber)) {
      return { ok: false, message: 'Valid 10-digit mobile number required.', status: this.getStatus() };
    }
    if (otp.length < 4 || otp.length > 8) {
      return { ok: false, message: 'Enter the 6-digit OTP code.', status: this.getStatus() };
    }

    try {
      const headers: Record<string, string> = {
        'User-Agent': DEFAULT_UA,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: origin,
        Referer: `${origin}/auth`,
      };
      const pendingHeader = serializeCookies(this.pendingLoginCookies);
      if (pendingHeader) headers.Cookie = pendingHeader;

      const resp = await fetch(`${origin}/api/auth/verify-otp`, {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers,
        body: JSON.stringify({ phoneNumber, otp }),
      });

      const newCookies = {
        ...this.pendingLoginCookies,
        ...extractSetCookiePairs(resp.headers),
      };

      const json = (await resp.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        error?: string;
        accessToken?: string;
        refreshToken?: string;
        token?: string;
        user?: { name?: string; firstName?: string; username?: string };
      } | null;

      if (!resp.ok || !json?.success) {
        const msg = json?.message || json?.error || `OTP verification failed (HTTP ${resp.status}).`;
        this.lastError = msg;
        return { ok: false, message: msg, status: this.getStatus() };
      }

      if (typeof json.accessToken === 'string' && json.accessToken.trim() && !newCookies.accessToken) {
        newCookies.accessToken = json.accessToken.trim();
      }
      if (typeof json.refreshToken === 'string' && json.refreshToken.trim() && !newCookies.refreshToken) {
        newCookies.refreshToken = json.refreshToken.trim();
      }
      if (typeof json.token === 'string' && json.token.trim() && !newCookies.token && !newCookies.accessToken) {
        newCookies.token = json.token.trim();
      }

      if (Object.keys(newCookies).length === 0) {
        const msg = 'OTP verified, but server did not issue session cookies.';
        this.lastError = msg;
        return { ok: false, message: msg, status: this.getStatus() };
      }

      this.origin = origin;
      this.cookies = newCookies;
      this.pendingLoginCookies = {};
      this.userName =
        json.user?.name || json.user?.firstName || json.user?.username || 'Connected Account';
      this.phoneMasked = maskPhone(phoneNumber);
      this.savedAt = Date.now();
      this.updatedAt = Date.now();
      this.lastError = null;
      this.sessionExpired = false;
      this.needsVerification = false;
      this.verifyUrl = null;
      this.fastPathBlockedUntil = 0;
      this.streamCache.clear();
      this.persistSession();

      // Immediately probe once so needsVerification + verifyUrl appear right away in Admin Panel
      await this.resolveStream({
        batchId: '698ad3519549b300a5e1cc6a',
        subjectId: '69b5698ee506a608ee297ed1',
        childId: '6a01eda5a15fce38297fb573',
        fresh: true,
      }).catch(() => null);

      const postStatus = this.getStatus();
      return {
        ok: true,
        message: postStatus.needsVerification
          ? 'OTP verified! Now tap "Complete 24h Verification" below to unlock HD streams.'
          : 'Primary Stream Engine connected and ready!',
        status: postStatus,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OTP verification network error.';
      this.lastError = msg;
      return { ok: false, message: msg, status: this.getStatus() };
    }
  }

  public async connectManualCookie(
    rawCookie: string,
    targetOrigin?: string,
  ): Promise<{ ok: boolean; message: string; status: ReturnType<StudyPandaService['getStatus']> }> {
    const origin = normalizeOrigin(targetOrigin || this.origin);
    const parsed = parseRawCookieString(rawCookie);
    if (Object.keys(parsed).length === 0) {
      return {
        ok: false,
        message: 'Paste valid cookie pairs (accessToken=...; refreshToken=...) or your accessToken JWT.',
        status: this.getStatus(),
      };
    }

    if (!parsed.anon_id) {
      const anon = await this.bootstrapAnonCookies(origin);
      if (anon.anon_id) parsed.anon_id = anon.anon_id;
    }

    const hasAuthCookie = Boolean(
      parsed.accessToken || parsed.refreshToken || parsed.access_token || parsed.refresh_token,
    );
    try {
      const checkResp = await fetch(`${origin}/api/AboutMe`, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'application/json',
          Origin: origin,
          Referer: `${origin}/study/batches`,
          Cookie: serializeCookies(parsed),
        },
      }).catch(() => null);
      if (checkResp && (checkResp.status === 401 || checkResp.status === 403) && !hasAuthCookie) {
        return { ok: false, message: 'Cookies rejected. Please copy fresh logged-in session cookies (accessToken & refreshToken).', status: this.getStatus() };
      }
      const aboutJson = checkResp?.ok
        ? ((await checkResp.json().catch(() => null)) as {
            user?: { name?: string; firstName?: string };
            data?: { name?: string; firstName?: string };
            name?: string;
          } | null)
        : null;

      this.origin = origin;
      this.cookies = normalizeStudyPandaCookies({
        ...parsed,
        ...(checkResp ? extractSetCookiePairs(checkResp.headers) : {}),
      });
      this.userName =
        aboutJson?.user?.name ||
        aboutJson?.user?.firstName ||
        aboutJson?.data?.name ||
        aboutJson?.name ||
        'Primary Session';
      this.phoneMasked = '';
      this.savedAt = Date.now();
      this.updatedAt = Date.now();
      this.lastError = null;
      this.sessionExpired = false;
      this.needsVerification = false;
      this.verifyUrl = null;
      this.fastPathBlockedUntil = 0;
      this.streamCache.clear();
      this.persistSession();

      return {
        ok: true,
        message: 'Session cookies saved and connected to Primary Stream Engine.',
        status: this.getStatus(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to verify cookies.';
      return { ok: false, message: msg, status: this.getStatus() };
    }
  }

  public async applyVerifyUrl(
    rawVerifyUrl: string,
  ): Promise<{ ok: boolean; message: string; status: ReturnType<StudyPandaService['getStatus']> }> {
    if (!this.isConnected()) {
      return { ok: false, message: 'Connect OTP login first before applying verification link.', status: this.getStatus() };
    }
    const trimmed = String(rawVerifyUrl || '').trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      return { ok: false, message: 'Please paste a valid verification URL.', status: this.getStatus() };
    }
    if (!ALLOWED_ORIGINS.has(parsedUrl.origin) || !parsedUrl.pathname.startsWith('/verify/')) {
      return {
        ok: false,
        message: 'Invalid verification URL. Paste the final /verify/... destination link.',
        status: this.getStatus(),
      };
    }

    try {
      const resp = await fetch(parsedUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml,*/*',
          Cookie: serializeCookies(this.cookies),
        },
      });
      this.absorbCookies(resp.headers);
      const location = resp.headers.get('location') || '';
      const verifiedHint =
        resp.status === 307 ||
        resp.status === 302 ||
        /verified\s+successfully/i.test(decodeURIComponent(location || ''));

      const batchFromQuery = parsedUrl.searchParams.get('batchId')?.trim() || '698ad3519549b300a5e1cc6a';
      this.needsVerification = false;
      this.fastPathBlockedUntil = 0;
      this.lastError = null;
      if (verifiedHint && batchFromQuery) {
        this.verifiedBatches.add(batchFromQuery);
        this.unverifiedBatchUntil.delete(batchFromQuery);
      }
      this.streamCache.clear();

      // Probe a live schedule lecture right away to confirm unlocked stream!
      const probe = await this.resolveStream({
        batchId: batchFromQuery,
        subjectId: '69b5698ee506a608ee297ed1',
        childId: '69ff18a7ef0d5bb3113d55b1',
        videoDetailsId: '6a01eda5a15fce38297fb573',
        fresh: true,
      }).catch(() => null);

      const st = this.getStatus();
      if (probe && probe.ok) {
        return {
          ok: true,
          message: '24h verification applied! Primary HD streams are now live.',
          status: st,
        };
      }
      if (verifiedHint) {
        return {
          ok: true,
          message: '24h verification applied for this session! Tap any lecture to stream.',
          status: st,
        };
      }
      return {
        ok: false,
        message: st.lastError || 'Verification link may have expired. Generate a fresh link and try again.',
        status: st,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply verification link.';
      return { ok: false, message: msg, status: this.getStatus() };
    }
  }

  private parseStreamPayload(json: Record<string, unknown>, origin: string): StudyPandaResolvedStream | null {
    const inner =
      json.data && typeof json.data === 'object' && !Array.isArray(json.data)
        ? (json.data as Record<string, unknown>)
        : json;

    const rawUrlCandidates = [
      inner.directUrl,
      inner.signedUrl,
      json.directUrl,
      json.signedUrl,
      inner.url,
      inner.streamUrl,
      inner.manifestUrl,
      inner.hlsUrl,
      inner.mpdUrl,
      inner.videoUrl,
      json.url,
      json.streamUrl,
      json.manifestUrl,
      json.hlsUrl,
      json.mpdUrl,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

    const signedQueryCandidates = [
      inner.signedUrl,
      inner.signedUrlQuery,
      inner.urlType === 'signed' ? inner.query : null,
      json.signedUrl,
      json.signedUrlQuery,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

    const signedQuery = signedQueryCandidates[0] || '';
    let manifestUrl = '';
    for (const cand of rawUrlCandidates) {
      const unwrapped = unwrapStudyPandaStreamUrl(cand);
      if (unwrapped) {
        manifestUrl = appendSignedQuery(unwrapped, signedQuery);
        break;
      }
    }
    if (!manifestUrl && /^https?:\/\//i.test(signedQuery)) {
      manifestUrl = unwrapStudyPandaStreamUrl(signedQuery);
    }
    if (!manifestUrl) return null;

    const drmObj =
      (inner.drmConfig && typeof inner.drmConfig === 'object'
        ? (inner.drmConfig as Record<string, unknown>)
        : null) ||
      (inner.drmDetails && typeof inner.drmDetails === 'object'
        ? (inner.drmDetails as Record<string, unknown>)
        : null) ||
      (json.drmConfig && typeof json.drmConfig === 'object'
        ? (json.drmConfig as Record<string, unknown>)
        : null) ||
      (json.drmDetails && typeof json.drmDetails === 'object'
        ? (json.drmDetails as Record<string, unknown>)
        : null);

    const clearKeys =
      normalizeClearKeys(drmObj?.clearKeys) ||
      normalizeClearKeys(inner.clearKeys) ||
      normalizeClearKeys(json.clearKeys) ||
      normalizeClearKeys(drmObj) ||
      null;

    const licenseUrl =
      (typeof drmObj?.licenseUrl === 'string' && drmObj.licenseUrl.trim()) ||
      (typeof inner.licenseUrl === 'string' && inner.licenseUrl.trim()) ||
      (typeof json.licenseUrl === 'string' && json.licenseUrl.trim()) ||
      null;

    const licenseToken =
      (typeof drmObj?.licenseToken === 'string' && drmObj.licenseToken.trim()) ||
      (typeof inner.licenseToken === 'string' && inner.licenseToken.trim()) ||
      (typeof json.licenseToken === 'string' && json.licenseToken.trim()) ||
      null;

    const explicitType =
      (typeof inner.type === 'string' && inner.type) ||
      (typeof inner.streamType === 'string' && inner.streamType) ||
      (typeof json.type === 'string' && json.type) ||
      '';

    const kind = detectStreamKind(manifestUrl, explicitType);

    const rawSigExp = Number(inner.signatureExpireAt ?? json.signatureExpireAt ?? 0);
    const rawServerNow = Number(inner.serverNow ?? json.serverNow ?? 0);
    let expiresAtMs: number | null = null;
    if (Number.isFinite(rawSigExp) && rawSigExp > 0) {
      const remaining =
        Number.isFinite(rawServerNow) && rawServerNow > 0
          ? rawSigExp - rawServerNow
          : rawSigExp - Date.now();
      if (remaining > 10_000 && remaining < 6 * 3600 * 1000) {
        expiresAtMs = Date.now() + remaining;
      }
    }

    return {
      ok: true,
      provider: 'studypanda',
      kind,
      manifestUrl,
      clearKeys,
      licenseUrl,
      licenseToken,
      corsDirectAllowed: false,
      refererHint: `${origin}/`,
      extraQuery: signedQuery && !/^https?:\/\//i.test(signedQuery) ? signedQuery : null,
      expiresAtMs,
    };
  }

  public async resolveStream(opts: StudyPandaResolveOptions): Promise<StudyPandaResolvedStream | null> {
    if (!this.isConnected()) return null;
    const batchId = (opts.batchId || '').trim();
    const childId = (opts.childId || '').trim();
    if (!batchId || !childId) return null;
    if (!opts.fresh) {
      const batchBlockedUntil = this.unverifiedBatchUntil.get(batchId);
      if (batchBlockedUntil && batchBlockedUntil > Date.now()) {
        return null;
      }
    }

    const cacheKey = `${this.origin}::${batchId}::${opts.subjectObjId || opts.subjectId || ''}::${childId}`;
    if (!opts.fresh) {
      const cached = this.streamCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
      }
      const existing = this.inflight.get(cacheKey);
      if (existing) return existing;
    }

    const job = (async (): Promise<StudyPandaResolvedStream | null> => {
      const origin = this.origin;
      const cookieHeader = serializeCookies(this.cookies);
      if (!cookieHeader) return null;

      const subjectCandidates = Array.from(
        new Set([opts.subjectObjId, opts.subjectId].filter((v): v is string => Boolean(v && v.trim()))),
      );
      const videoCandidates = Array.from(
        new Set(
          [childId, ...(opts.extraChildIds || []), opts.videoDetailsId].filter(
            (v): v is string => Boolean(v && v.trim()),
          ),
        ),
      );

      // Build candidate parameter sets matching upstream /api/get-video-url variants
      const queryVariants: Array<{ qs: URLSearchParams; vid: string }> = [];
      for (const vid of videoCandidates.slice(0, 3)) {
        const sub = subjectCandidates[0] || '';
        const q1 = new URLSearchParams({
          batchId,
          subjectId: sub,
          childId: vid,
          videoId: opts.videoDetailsId && opts.videoDetailsId !== vid ? opts.videoDetailsId : '',
          topicId: '',
        });
        if (opts.fresh) q1.set('refresh', '1');
        queryVariants.push({ qs: q1, vid });
      }

      for (const { qs, vid } of queryVariants) {
        try {
          const handshake = await createSecurePlayerHandshake(batchId, vid);
          const endpoint = `${origin}/api/get-video-url?${qs.toString()}`;
          opts.onLog?.('Querying Study Ace primary stream node...');
          const resp = await fetch(endpoint, {
            method: 'GET',
            signal: AbortSignal.timeout(8500),
            headers: {
              'User-Agent': opts.userAgent || DEFAULT_UA,
              Accept: 'application/json',
              Origin: origin,
              Referer: `${origin}/watch`,
              Cookie: serializeCookies(this.cookies),
              ...handshake.headers,
            },
          });

          this.absorbCookies(resp.headers);

          if (resp.status === 401) {
            this.sessionExpired = true;
            this.lastError = 'StudyPanda session expired — please re-verify OTP to resume primary streams.';
            this.fastPathBlockedUntil = Date.now() + 5 * 60 * 1000;
            return null;
          }
          if (resp.status === 403) {
            const errJson = (await resp.json().catch(() => null)) as {
              needsVerification?: boolean;
              message?: string;
            } | null;
            if (errJson?.needsVerification) {
              const anonId = this.cookies.anon_id || '';
              this.verifiedBatches.delete(batchId);
              this.unverifiedBatchUntil.set(batchId, Date.now() + 10 * 60 * 1000);
              if (this.verifiedBatches.size === 0) {
                this.needsVerification = true;
              }
              this.verifyUrl = `${origin}/key-generate?${anonId ? `anon_id=${encodeURIComponent(anonId)}&` : ''}batchId=${encodeURIComponent(batchId)}`;
              this.lastError = '24h batch access key verification required for this batch on StudyPanda.';
            } else {
              this.lastError = errJson?.message || 'Primary stream node returned 403 Forbidden.';
              this.fastPathBlockedUntil = Date.now() + 2 * 60 * 1000;
            }
            return null;
          }
          if (resp.status === 429) {
            this.lastError = 'Primary stream node is temporarily rate-limited; using backup stream.';
            this.fastPathBlockedUntil = Date.now() + 90 * 1000;
            return null;
          }
          if (!resp.ok) continue;

          const rawJson = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
          if (!rawJson || typeof rawJson !== 'object') continue;

          const json = rawJson.encrypted ? await handshake.decrypt(rawJson) : rawJson;
          const parsed = this.parseStreamPayload(json, origin);
          if (parsed && parsed.manifestUrl) {
            this.verifiedBatches.add(batchId);
            this.unverifiedBatchUntil.delete(batchId);
            this.lastError = null;
            this.needsVerification = false;
            this.verifyUrl = null;
            this.fastPathBlockedUntil = 0;
            this.lastSuccessAt = Date.now();
            if (this.streamCache.size >= MAX_STREAM_CACHE) {
              const oldestKey = this.streamCache.keys().next().value;
              if (oldestKey) this.streamCache.delete(oldestKey);
            }
            const defaultTtlMs = /[?&](?:Signature|Policy)=/i.test(parsed.manifestUrl)
              ? 45 * 1000
              : 14 * 60 * 1000;
            const ttlMs =
              parsed.expiresAtMs && parsed.expiresAtMs > Date.now() + 25_000
                ? Math.min(defaultTtlMs, Math.max(20_000, parsed.expiresAtMs - Date.now() - 25_000))
                : defaultTtlMs;
            this.streamCache.set(cacheKey, {
              result: parsed,
              expiresAt: Date.now() + ttlMs,
            });
            return parsed;
          }
        } catch (err) {
          this.lastError = err instanceof Error ? err.message : 'Primary stream request failed';
        }
      }

      return null;
    })();

    this.inflight.set(cacheKey, job);
    try {
      return await job;
    } finally {
      this.inflight.delete(cacheKey);
    }
  }
}

export const studyPandaService = new StudyPandaService();
