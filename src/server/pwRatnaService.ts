import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface PwRatnaResolvedStream {
  ok: boolean;
  provider: 'pwratna';
  kind: 'hls' | 'dash' | 'mp4' | 'youtube';
  manifestUrl: string;
  clearKeys: Record<string, string> | null;
  licenseUrl: string | null;
  licenseToken: string | null;
  corsDirectAllowed: boolean;
  refererHint: string;
  isLive?: boolean;
  expiresAtMs?: number | null;
  playerUrl?: string;
  error?: string;
}

export interface PwRatnaResolveOptions {
  batchId: string;
  subjectId?: string;
  subjectSlug?: string;
  scheduleId: string;
  extraScheduleIds?: string[];
  isLive?: boolean;
  fresh?: boolean;
  userAgent?: string;
  onLog?: (msg: string) => void;
}

interface PersistedPwRatnaSession {
  origin: string;
  cookieHeader: string;
  cookies?: Record<string, string>;
  expiresAt?: number;
  savedAt: number;
}

interface PendingPwRatnaSession {
  origin: string;
  redirectUrl: string;
  cookies: string[];
  createdAt: number;
}

interface StreamCacheEntry {
  result: PwRatnaResolvedStream | null;
  expiresAt: number;
}

const PWRATNA_ORIGIN = 'https://pwratna.akkistudyx.in';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_PERSIST_PATH = path.resolve(process.cwd(), 'data', 'pwratna-session.json');
const PENDING_PERSIST_PATH = path.resolve(process.cwd(), 'data', 'pwratna-pending.json');
const MAX_STREAM_CACHE = 500;
const VOD_CACHE_TTL_MS = 10 * 60 * 1000;
const LIVE_CACHE_TTL_MS = 20 * 1000;
const NEGATIVE_CACHE_TTL_MS = 45 * 1000;

function sanitizeHeaderValue(raw: string): string {
  return String(raw || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (lower.includes(':')) {
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('::ffff:') ||
      lower.startsWith('0:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      /^fe[89ab]/.test(lower)
    ) {
      return true;
    }
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function validatePublicHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseSetCookiesIntoJar(jar: Map<string, string>, headers: Headers): void {
  const list =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') || '').split(/,(?=\s*[^;=,\s]+=)/);
  for (const raw of list) {
    const pair = raw.split(';')[0]?.trim() || '';
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = sanitizeHeaderValue(pair.slice(0, eq));
    const val = sanitizeHeaderValue(pair.slice(eq + 1));
    if (!name) continue;
    if (!val || val.toLowerCase() === 'deleted') {
      jar.delete(name);
    } else {
      jar.set(name, val);
    }
  }
}

function serializeJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function parseCookieString(raw: string): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of sanitizeHeaderValue(raw).split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (k && v) jar.set(k, v);
    }
  }
  return jar;
}

function decodeJwtExpiryMs(jwt: string): number {
  try {
    const parts = jwt.trim().split('.');
    if (parts.length < 2) return 0;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = '==='.slice((b64.length + 3) % 4);
    const json = JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8')) as {
      exp?: unknown;
    } | null;
    const exp = Number(json?.exp || 0);
    if (Number.isFinite(exp) && exp > 1_000_000_000) {
      return exp < 10_000_000_000 ? exp * 1000 : exp;
    }
  } catch {
    // ignore invalid JWT payload
  }
  return 0;
}

function normalizeClearKeyHex(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/-/g, '');
  if (!trimmed) return '';
  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  try {
    const normalizedB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const pad = '==='.slice((normalizedB64.length + 3) % 4);
    const bytes = Buffer.from(normalizedB64 + pad, 'base64');
    if (bytes.length === 16) {
      return bytes.toString('hex').toLowerCase();
    }
  } catch {
    // ignore invalid base64
  }
  return '';
}

function parseClearKeys(payload: Record<string, unknown>, data: Record<string, unknown>): Record<string, string> | null {
  const result: Record<string, string> = {};
  const candidates = [
    data.clearKeys,
    payload.clearKeys,
    data.keys,
    payload.keys,
    (data.drmDetails as Record<string, unknown> | undefined)?.clearKeys,
  ];

  for (const cand of candidates) {
    if (!cand) continue;
    if (Array.isArray(cand)) {
      for (const item of cand) {
        if (typeof item === 'string') {
          const idx = item.indexOf(':');
          if (idx > 0) {
            const nk = normalizeClearKeyHex(item.slice(0, idx));
            const nv = normalizeClearKeyHex(item.slice(idx + 1));
            if (nk && nv) result[nk] = nv;
          }
        } else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          const nk = normalizeClearKeyHex(String(rec.kid || rec.keyId || rec.key_id || ''));
          const nv = normalizeClearKeyHex(String(rec.k || rec.key || rec.keyValue || rec.key_value || ''));
          if (nk && nv) result[nk] = nv;
        }
      }
    } else if (typeof cand === 'object') {
      for (const [k, v] of Object.entries(cand as Record<string, unknown>)) {
        if (typeof v !== 'string') continue;
        const nk = normalizeClearKeyHex(k);
        const nv = normalizeClearKeyHex(v);
        if (nk && nv) result[nk] = nv;
      }
    }
  }

  const drm = (data.drmDetails && typeof data.drmDetails === 'object' ? data.drmDetails : {}) as Record<
    string,
    unknown
  >;
  const pairs: Array<[unknown, unknown]> = [
    [drm.keyId, drm.key],
    [drm.kid, drm.keyValue],
    [data.keyId, data.key],
    [data.kid, data.keyValue],
  ];
  for (const [rawId, rawVal] of pairs) {
    if (typeof rawId !== 'string' || typeof rawVal !== 'string') continue;
    const nk = normalizeClearKeyHex(rawId);
    const nv = normalizeClearKeyHex(rawVal);
    if (nk && nv) result[nk] = nv;
  }

  return Object.keys(result).length > 0 ? result : null;
}

function detectContainerKind(
  url: string,
  videoContainer?: string,
): 'hls' | 'dash' | 'mp4' | 'youtube' {
  const lower = url.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be') || lower.includes('youtube-nocookie.com')) {
    return 'youtube';
  }
  const cleanPath = lower.split('?')[0];
  if (cleanPath.endsWith('.m3u8') || cleanPath.includes('/hls/') || cleanPath.includes('m3u8')) {
    return 'hls';
  }
  if (cleanPath.endsWith('.mpd') || cleanPath.includes('.mpd')) {
    return 'dash';
  }
  if (/\.(?:mp4|webm|ogg|mov)$/.test(cleanPath)) {
    return 'mp4';
  }
  const vc = (videoContainer || '').toUpperCase();
  if (vc === 'HLS') return 'hls';
  if (vc === 'MP4') return 'mp4';
  if (vc === 'DASH') return 'dash';
  return 'hls';
}

export function isStreamVideoCdnHost(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === 'streamvideo.co.in' || h.endsWith('.streamvideo.co.in');
  } catch {
    return false;
  }
}

class PwRatnaService {
  private jar = new Map<string, string>();
  private expiresAt = 0;
  private savedAt = 0;
  private keyGateBlockedUntil = 0;
  private lastError: string | null = null;
  private readonly streamCache = new Map<string, StreamCacheEntry>();
  private readonly inflight = new Map<string, Promise<PwRatnaResolvedStream | null>>();
  private readonly pendingMap = new Map<string, { jar: Map<string, string>; redirectUrl: string; expiresAt: number }>();

  constructor() {
    this.loadPersistedSession();
  }

  private loadPersistedSession(): void {
    const envCookie = sanitizeHeaderValue(process.env.PWRATNA_SESSION_COOKIE || '');
    if (envCookie) {
      const parsed = parseCookieString(envCookie);
      if (parsed.size > 0) {
        this.jar = parsed;
        this.savedAt = Date.now();
        this.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
        return;
      }
    }

    try {
      if (!fs.existsSync(SESSION_PERSIST_PATH)) return;
      const raw = fs.readFileSync(SESSION_PERSIST_PATH, 'utf8');
      const parsed = JSON.parse(raw) as PersistedPwRatnaSession | null;
      if (!parsed || typeof parsed.cookieHeader !== 'string' || !parsed.cookieHeader.trim()) return;
      const cookieJar = parseCookieString(parsed.cookieHeader);
      if (cookieJar.size === 0 && parsed.cookies) {
        for (const [k, v] of Object.entries(parsed.cookies)) {
          if (k && v) cookieJar.set(k, v);
        }
      }
      if (cookieJar.size === 0) return;
      this.jar = cookieJar;
      this.savedAt = Number(parsed.savedAt || Date.now());
      this.expiresAt = Number(parsed.expiresAt || this.savedAt + 24 * 60 * 60 * 1000);
    } catch {
      // ignore corrupted session file
    }
  }

  private savePersistedSession(): void {
    try {
      if (this.jar.size === 0) return;
      const dir = path.dirname(SESSION_PERSIST_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      const payload: PersistedPwRatnaSession = {
        origin: PWRATNA_ORIGIN,
        cookieHeader: serializeJar(this.jar),
        cookies: Object.fromEntries(this.jar.entries()),
        expiresAt: this.expiresAt,
        savedAt: this.savedAt || Date.now(),
      };
      fs.writeFileSync(SESSION_PERSIST_PATH, JSON.stringify(payload, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // non-fatal
    }
  }

  private clearPersistedFiles(): void {
    try {
      if (fs.existsSync(SESSION_PERSIST_PATH)) {
        fs.unlinkSync(SESSION_PERSIST_PATH);
      }
    } catch {
      // non-fatal
    }
  }

  private loadPendingFallbackJar(): Map<string, string> | null {
    try {
      if (!fs.existsSync(PENDING_PERSIST_PATH)) return null;
      const parsed = JSON.parse(fs.readFileSync(PENDING_PERSIST_PATH, 'utf8')) as PendingPwRatnaSession | null;
      if (!parsed || !Array.isArray(parsed.cookies) || parsed.cookies.length === 0) return null;
      const jar = new Map<string, string>();
      for (const pair of parsed.cookies) {
        const eq = pair.indexOf('=');
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
      return jar.size > 0 ? jar : null;
    } catch {
      return null;
    }
  }

  public isConnected(): boolean {
    return this.jar.size > 0 && Date.now() >= this.keyGateBlockedUntil;
  }

  public isReadyForFastPath(): boolean {
    return this.isConnected();
  }

  public getCachedCookieHeader(): string {
    return serializeJar(this.jar);
  }

  public getStatus() {
    const now = Date.now();
    return {
      ok: true,
      origin: PWRATNA_ORIGIN,
      keyGenerateUrl: `${PWRATNA_ORIGIN}/keygenerate`,
      connected: this.isConnected(),
      hasCookie: this.jar.size > 0,
      needsVerification: !this.isConnected(),
      savedAt: this.savedAt,
      expiresAt: this.expiresAt > now ? this.expiresAt : 0,
      cachedStreams: this.streamCache.size,
      keyGateBlocked: this.keyGateBlockedUntil > now,
      lastError: this.lastError,
    };
  }

  public clearSession(): void {
    this.jar.clear();
    this.expiresAt = 0;
    this.savedAt = 0;
    this.keyGateBlockedUntil = 0;
    this.lastError = null;
    this.streamCache.clear();
    this.clearPersistedFiles();
  }

  public async startKeyVerification(): Promise<{
    ok: boolean;
    origin: string;
    verifyUrl: string;
    sessionId: string;
    expiresAt: number;
    message: string;
  }> {
    const resp = await fetch(`${PWRATNA_ORIGIN}/api/start-key-generation`, {
      method: 'POST',
      signal: AbortSignal.timeout(7000),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': DEFAULT_UA,
        Origin: PWRATNA_ORIGIN,
        Referer: `${PWRATNA_ORIGIN}/keygenerate`,
      },
    });
    const pendingJar = new Map<string, string>();
    parseSetCookiesIntoJar(pendingJar, resp.headers);
    const json = (await resp.json().catch(() => null)) as {
      success?: boolean;
      redirect_url?: string;
      error?: string;
    } | null;

    if (!resp.ok || !json?.success || !json.redirect_url) {
      throw new Error(json?.error || 'Could not generate verification link on pwratna.');
    }

    const sessionId = crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    this.pendingMap.set(sessionId, {
      jar: pendingJar,
      redirectUrl: json.redirect_url,
      expiresAt: now + 30 * 60 * 1000,
    });
    while (this.pendingMap.size > 20) {
      const oldest = this.pendingMap.keys().next().value;
      if (!oldest) break;
      this.pendingMap.delete(oldest);
    }

    try {
      const dir = path.dirname(PENDING_PERSIST_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        PENDING_PERSIST_PATH,
        JSON.stringify(
          {
            origin: PWRATNA_ORIGIN,
            redirectUrl: json.redirect_url,
            cookies: Array.from(pendingJar.entries()).map(([k, v]) => `${k}=${v}`),
            createdAt: now,
          } satisfies PendingPwRatnaSession,
          null,
          2,
        ),
        { encoding: 'utf8', mode: 0o600 },
      );
    } catch {
      // non-fatal
    }

    return {
      ok: true,
      origin: PWRATNA_ORIGIN,
      verifyUrl: json.redirect_url,
      sessionId,
      expiresAt: now + 30 * 60 * 1000,
      message:
        'Open the TipsGuru short link, complete steps until pwratna.akkistudyx.in/keyloginsuccess?key=..., then paste that URL below.',
    };
  }

  public async redeemVerificationInput(
    rawInput: string,
    sessionId?: string,
  ): Promise<{
    ok: boolean;
    connected: boolean;
    expiresAt: number;
    origin: string;
    error?: string;
  }> {
    const cleaned = sanitizeHeaderValue(rawInput || '');
    if (!cleaned) {
      return {
        ok: false,
        connected: false,
        expiresAt: 0,
        origin: PWRATNA_ORIGIN,
        error: 'Paste the final keyloginsuccess?key=... URL, JWT key, or session cookie.',
      };
    }

    // Direct cookie header input (e.g., "session=.eJw...")
    if (cleaned.includes('session=') && !/^https?:\/\//i.test(cleaned)) {
      const cookieJar = parseCookieString(cleaned);
      if (!cookieJar.has('session')) {
        return {
          ok: false,
          connected: false,
          expiresAt: 0,
          origin: PWRATNA_ORIGIN,
          error: 'Invalid session cookie format.',
        };
      }
      this.jar = cookieJar;
      this.savedAt = Date.now();
      this.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
      this.keyGateBlockedUntil = 0;
      this.lastError = null;
      this.streamCache.clear();
      this.savePersistedSession();
      return {
        ok: true,
        connected: true,
        expiresAt: this.expiresAt,
        origin: PWRATNA_ORIGIN,
      };
    }

    let key = '';
    if (/^https?:\/\//i.test(cleaned)) {
      const parsed = validatePublicHttpUrl(cleaned);
      if (!parsed || parsed.hostname.toLowerCase() !== 'pwratna.akkistudyx.in') {
        return {
          ok: false,
          connected: false,
          expiresAt: 0,
          origin: PWRATNA_ORIGIN,
          error: 'Destination URL must belong to pwratna.akkistudyx.in.',
        };
      }
      key = (parsed.searchParams.get('key') || '').trim();
    } else {
      key = cleaned;
    }

    if (!key) {
      return {
        ok: false,
        connected: false,
        expiresAt: 0,
        origin: PWRATNA_ORIGIN,
        error: 'Missing ?key=... JWT token in the destination URL.',
      };
    }

    const pending =
      (sessionId ? this.pendingMap.get(sessionId)?.jar : undefined) ||
      this.loadPendingFallbackJar() ||
      new Map(this.jar);

    const jar = new Map(pending);
    if (jar.size === 0) {
      // Prime a fresh session if none existed
      try {
        const startResp = await fetch(`${PWRATNA_ORIGIN}/api/start-key-generation`, {
          method: 'POST',
          signal: AbortSignal.timeout(5000),
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': DEFAULT_UA,
            Origin: PWRATNA_ORIGIN,
            Referer: `${PWRATNA_ORIGIN}/keygenerate`,
          },
        });
        parseSetCookiesIntoJar(jar, startResp.headers);
      } catch {
        // continue with verify-key attempt
      }
    }

    try {
      const step1 = await fetch(`${PWRATNA_ORIGIN}/keyloginsuccess?key=${encodeURIComponent(key)}`, {
        method: 'GET',
        signal: AbortSignal.timeout(7000),
        headers: {
          'User-Agent': DEFAULT_UA,
          Referer: 'https://tipsguru.in/',
          ...(jar.size > 0 ? { Cookie: serializeJar(jar) } : {}),
        },
      });
      parseSetCookiesIntoJar(jar, step1.headers);

      const step2 = await fetch(`${PWRATNA_ORIGIN}/api/verify-key`, {
        method: 'POST',
        signal: AbortSignal.timeout(7000),
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': DEFAULT_UA,
          Origin: PWRATNA_ORIGIN,
          Referer: `${PWRATNA_ORIGIN}/keyloginsuccess?key=${encodeURIComponent(key)}`,
          ...(jar.size > 0 ? { Cookie: serializeJar(jar) } : {}),
        },
        body: JSON.stringify({
          referrer: 'https://tipsguru.in/',
          key,
        }),
      });
      parseSetCookiesIntoJar(jar, step2.headers);

      const vJson = (await step2.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        error?: string;
      } | null;

      if (!step2.ok || !vJson?.success || !jar.has('session')) {
        return {
          ok: false,
          connected: false,
          expiresAt: 0,
          origin: PWRATNA_ORIGIN,
          error: vJson?.error || 'Key rejected by pwratna.akkistudyx.in. Generate a fresh link and try again.',
        };
      }

      const jwtExp = decodeJwtExpiryMs(key);
      this.jar = jar;
      this.savedAt = Date.now();
      this.expiresAt = jwtExp > Date.now() ? jwtExp : Date.now() + 24 * 60 * 60 * 1000;
      this.keyGateBlockedUntil = 0;
      this.lastError = null;
      this.streamCache.clear();
      this.savePersistedSession();
      if (sessionId) this.pendingMap.delete(sessionId);

      return {
        ok: true,
        connected: true,
        expiresAt: this.expiresAt,
        origin: PWRATNA_ORIGIN,
      };
    } catch (err) {
      return {
        ok: false,
        connected: false,
        expiresAt: 0,
        origin: PWRATNA_ORIGIN,
        error: err instanceof Error ? err.message : 'Network error verifying key',
      };
    }
  }

  private setStreamCache(key: string, result: PwRatnaResolvedStream | null, ttlMs: number): void {
    if (this.streamCache.size >= MAX_STREAM_CACHE) {
      const oldest = this.streamCache.keys().next().value;
      if (oldest) this.streamCache.delete(oldest);
    }
    this.streamCache.set(key, {
      result,
      expiresAt: Date.now() + ttlMs,
    });
  }

  public async warmSession(): Promise<boolean> {
    if (!this.isConnected()) return false;
    try {
      const resp = await fetch(`${PWRATNA_ORIGIN}/`, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(4500),
        headers: {
          'User-Agent': DEFAULT_UA,
          Cookie: serializeJar(this.jar),
        },
      });
      parseSetCookiesIntoJar(this.jar, resp.headers);
      const loc = resp.headers.get('location') || '';
      if (loc.includes('/keygenerate')) {
        this.keyGateBlockedUntil = Date.now() + 60_000;
        this.lastError = 'PwRatna key expired — generate a fresh link in Admin Panel -> Controls.';
        return false;
      }
      if (resp.ok) {
        this.keyGateBlockedUntil = 0;
        this.lastError = null;
        return true;
      }
    } catch {
      // non-fatal warmup error
    }
    return false;
  }

  public async resolveStream(opts: PwRatnaResolveOptions): Promise<PwRatnaResolvedStream | null> {
    const batchId = (opts.batchId || '').trim();
    const primaryScheduleId = (opts.scheduleId || '').trim();
    if (!batchId || !primaryScheduleId) return null;
    if (!this.isConnected() && !opts.fresh) return null;

    const subjectId = (opts.subjectId || opts.subjectSlug || 'ABC').trim();
    const ua = opts.userAgent || DEFAULT_UA;
    const isLive = Boolean(opts.isLive);
    const cacheKey = `${batchId}::${subjectId}::${primaryScheduleId}::${isLive ? 'live' : 'vod'}`;

    if (!opts.fresh) {
      const cached = this.streamCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
      }
    }

    const existing = this.inflight.get(cacheKey);
    if (existing && !opts.fresh) {
      return existing;
    }

    const work = (async (): Promise<PwRatnaResolvedStream | null> => {
      if (this.jar.size === 0) return null;

      const scheduleCandidates = Array.from(
        new Set(
          [primaryScheduleId, ...(opts.extraScheduleIds || [])].filter(
            (x) => typeof x === 'string' && x.trim().length > 0,
          ),
        ),
      );

      let mediaToken = '';
      let directYoutubeUrl = '';
      let gateRedirected = false;

      const subjectCandidates = Array.from(
        new Set(
          [subjectId, /^[a-f0-9]{24}$/i.test(subjectId) ? '' : 'ABC'].filter(Boolean),
        ),
      );
      let usedPageUrl = '';

      for (const schedCand of scheduleCandidates.slice(0, 3)) {
        for (const subjCand of subjectCandidates) {
          const pageUrl = new URL('/schedule-details', PWRATNA_ORIGIN);
          pageUrl.searchParams.set('batchId', batchId);
          pageUrl.searchParams.set('subjectId', subjCand);
          pageUrl.searchParams.set('scheduleId', schedCand);
          pageUrl.searchParams.set('tap', 'video');

          try {
            opts.onLog?.('Querying primary PwRatna stream node...');
            const pageResp = await fetch(pageUrl.toString(), {
              method: 'GET',
              redirect: 'manual',
              signal: AbortSignal.timeout(4800),
              headers: {
                'User-Agent': ua,
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                Referer: `${PWRATNA_ORIGIN}/`,
                Cookie: serializeJar(this.jar),
              },
            });
            parseSetCookiesIntoJar(this.jar, pageResp.headers);

          const loc = pageResp.headers.get('location') || '';
          if (loc.includes('/keygenerate')) {
            gateRedirected = true;
            break;
          }
          if (!pageResp.ok) {
            await pageResp.body?.cancel().catch(() => {});
            continue;
          }

          const html = await pageResp.text();
          if (html.includes('/api/start-key-generation') || html.includes('Generate Access Key')) {
            gateRedirected = true;
            break;
          }

          const tokMatch = /const\s+MEDIA_TOKEN\s*=\s*"([^"]+)"/.exec(html);
          if (tokMatch?.[1]) {
            mediaToken = tokMatch[1].trim();
            usedPageUrl = pageUrl.toString();
            break;
          }

          const ytMatch =
            /https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|live\/)|youtu\.be\/)[^\s"'<>`]+/i.exec(
              html,
            );
          if (ytMatch?.[0] && validatePublicHttpUrl(ytMatch[0])) {
            directYoutubeUrl = ytMatch[0];
            usedPageUrl = pageUrl.toString();
            break;
          }
        } catch {
          // try next candidate
        }
        }
        if (mediaToken || directYoutubeUrl || gateRedirected) break;
      }

      if (gateRedirected) {
        this.keyGateBlockedUntil = Date.now() + 90_000;
        this.lastError = 'PwRatna key expired — verify again in Admin Panel -> Controls.';
        this.setStreamCache(cacheKey, null, NEGATIVE_CACHE_TTL_MS);
        return null;
      }

      if (directYoutubeUrl) {
        const ytResult: PwRatnaResolvedStream = {
          ok: true,
          provider: 'pwratna',
          kind: 'youtube',
          manifestUrl: directYoutubeUrl,
          clearKeys: null,
          licenseUrl: null,
          licenseToken: null,
          corsDirectAllowed: true,
          refererHint: `${PWRATNA_ORIGIN}/`,
          isLive,
        };
        this.setStreamCache(cacheKey, ytResult, isLive ? LIVE_CACHE_TTL_MS : VOD_CACHE_TTL_MS);
        return ytResult;
      }

      if (!mediaToken) {
        this.setStreamCache(cacheKey, null, NEGATIVE_CACHE_TTL_MS);
        return null;
      }

      // Query video-url-details: HLS first (supports live HLS & often returns CloudFront/DASH+clearKeys),
      // falling back to DASH if HLS misses.
      const containers: Array<'HLS' | 'DASH'> = isLive ? ['HLS', 'DASH'] : ['HLS', 'DASH'];
      for (const ct of containers) {
        try {
          const apiUrl = new URL('/v1/videos/video-url-details', PWRATNA_ORIGIN);
          apiUrl.searchParams.set('mediaToken', mediaToken);
          apiUrl.searchParams.set('videoContainerType', ct);

          const apiResp = await fetch(apiUrl.toString(), {
            method: 'GET',
            signal: AbortSignal.timeout(5500),
            headers: {
              'User-Agent': ua,
              Accept: 'application/json, text/plain, */*',
              Referer: `${PWRATNA_ORIGIN}/`,
              Cookie: serializeJar(this.jar),
            },
          });
          parseSetCookiesIntoJar(this.jar, apiResp.headers);

          if (!apiResp.ok) {
            await apiResp.body?.cancel().catch(() => {});
            continue;
          }

          const rawText = await apiResp.text();
          if (!rawText || rawText.trimStart().startsWith('<')) continue;
          const json = JSON.parse(rawText) as Record<string, unknown> | null;
          if (!json || json.success !== true || !json.data || typeof json.data !== 'object') {
            const errCode = typeof json?.error === 'string' ? json.error : '';
            if (errCode === 'ALL_BATCH_USERS_FAILED') {
              this.setStreamCache(cacheKey, null, NEGATIVE_CACHE_TTL_MS);
              return null;
            }
            continue;
          }

          const data = json.data as Record<string, unknown>;
          const streamUrlRaw = typeof data.url === 'string' ? data.url.trim() : '';
          const parsedStream = validatePublicHttpUrl(streamUrlRaw);
          if (!parsedStream) continue;

          const clearKeys = parseClearKeys(json, data);
          const drmDetails =
            data.drmDetails && typeof data.drmDetails === 'object'
              ? (data.drmDetails as Record<string, unknown>)
              : {};
          const licenseUrl =
            typeof drmDetails.licenseUrl === 'string' && validatePublicHttpUrl(drmDetails.licenseUrl)
              ? drmDetails.licenseUrl.trim()
              : null;
          const licenseToken =
            typeof drmDetails.licenseToken === 'string' ? drmDetails.licenseToken.trim() : null;
          const kind = detectContainerKind(
            parsedStream.toString(),
            typeof data.videoContainer === 'string' ? data.videoContainer : undefined,
          );
          const isStreamVideo = isStreamVideoCdnHost(parsedStream.toString());
          const corsDirectAllowed =
            kind === 'youtube' ||
            isStreamVideo ||
            parsedStream.hostname.toLowerCase().includes('proxy.studyparcham.in') ||
            parsedStream.hostname.toLowerCase().includes('sec1.pw.live');

          const expiresAtMs =
            typeof data.signatureExpireAt === 'number' && Number.isFinite(data.signatureExpireAt)
              ? data.signatureExpireAt
              : null;
          const serverTimeMs =
            typeof data.serverTime === 'number' && Number.isFinite(data.serverTime)
              ? data.serverTime
              : Date.now();
          const lifetimeMs =
            expiresAtMs && expiresAtMs > serverTimeMs
              ? expiresAtMs - serverTimeMs
              : isStreamVideo
                ? 90_000
                : VOD_CACHE_TTL_MS;
          const safeCacheTtlMs = isLive
            ? Math.min(LIVE_CACHE_TTL_MS, Math.max(12_000, lifetimeMs - 20_000))
            : isStreamVideo || lifetimeMs < VOD_CACHE_TTL_MS
              ? Math.max(15_000, Math.min(75_000, lifetimeMs - 25_000))
              : VOD_CACHE_TTL_MS;

          const result: PwRatnaResolvedStream = {
            ok: true,
            provider: 'pwratna',
            kind,
            manifestUrl: parsedStream.toString(),
            clearKeys,
            licenseUrl,
            licenseToken,
            corsDirectAllowed,
            refererHint: `${PWRATNA_ORIGIN}/`,
            isLive,
            expiresAtMs,
            playerUrl: usedPageUrl || undefined,
          };

          this.lastError = null;
          this.setStreamCache(cacheKey, result, safeCacheTtlMs);
          return result;
        } catch {
          // try next container
        }
      }

      this.setStreamCache(cacheKey, null, NEGATIVE_CACHE_TTL_MS);
      return null;
    })().finally(() => {
      if (this.inflight.get(cacheKey) === work) {
        this.inflight.delete(cacheKey);
      }
    });

    this.inflight.set(cacheKey, work);
    return work;
  }
}

export const pwRatnaService = new PwRatnaService();
