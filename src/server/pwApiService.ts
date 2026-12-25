import crypto from 'node:crypto';
import { getStudyRatnaOrigin, studyRatnaService } from './studyRatnaService.ts';
import { pwRatnaService } from './pwRatnaService.ts';

export interface PwBatchItem {
  batch_id: string;
  language?: string;
  exam?: string;
  name: string;
  byName?: string;
  photo?: string;
  class?: string;
  start_date?: string;
  end_date?: string;
  amount?: number;
}

export interface PwCourseItem {
  course_id: string;
  title: string;
  image?: string;
  description?: string;
  raw?: Record<string, unknown>;
}

export interface PwSavedPdfItem {
  id: string;
  name: string;
  note?: string;
  topic?: string;
  homework_id?: string;
  batch_id: string;
  subject_id?: string;
  schedule_id?: string;
  schedule_topic?: string;
  base_url: string;
  key: string;
  url: string;
  cloudfront_url: string;
  saved_at?: number;
}

export interface PwVideoQuality {
  label: string;
  height?: number;
  width?: number;
  bandwidth?: number;
  codecs?: string;
  url?: string;
}

export interface PwVideoStreamResult {
  ok: boolean;
  provider?: string;
  kind?: 'hls' | 'dash' | 'mp4' | 'youtube';
  manifestUrl?: string;
  proxiedManifestUrl?: string;
  clearKeys?: Record<string, string> | null;
  licenseUrl?: string | null;
  licenseToken?: string | null;
  corsDirectAllowed?: boolean;
  extraQuery?: string | null;
  refererHint?: string | null;
  qualities?: PwVideoQuality[];
  sourceId?: string;
  metadata?: {
    batchId: string;
    effectiveBatchId: string;
    subjectId?: string;
    scheduleId?: string;
    lectureId?: string;
    title?: string;
    poster?: string;
    duration?: string;
    drmProtected?: boolean;
  };
  expiresAt?: number;
  refreshed?: boolean;
  refreshUrl?: string;
  error?: string;
}

export interface PwCircuitStatus {
  host: string;
  open: boolean;
  failures: number;
  openUntil: number;
  lastError: string | null;
  lastCheckedAt: number;
}

export interface PwServiceConfig {
  rolexComBaseUrl: string;
  rolexInBaseUrl: string;
  penpencilPwBaseUrl: string;
  rolexPwBatchesUrl: string;
  samfygrosOrigin: string;
  samfygrosBatchesUrl: string;
  pwMarcoOrigin: string;
  pwMarcoEnvSalt: string;
  penpencilBaseUrl: string;
  studyStarkBatchesUrl: string;
  pwAuthToken: string;
  pwRefreshToken: string;
  pwClientType: string;
  pwClientVersion: string;
  pwVideoApiUrl: string;
  pwVideoApiKey: string;
  userAgent: string;
}

function readEnv(key: string, fallback = ''): string {
  const val = process.env[key];
  return typeof val === 'string' && val.trim() ? val.trim() : fallback;
}

export function getPwServiceConfig(): PwServiceConfig {
  return {
    rolexComBaseUrl: readEnv('ROLEX_COM_BASE_URL', 'https://rolexcoderz.com').replace(/\/+$/, ''),
    rolexInBaseUrl: readEnv('ROLEX_IN_BASE_URL', 'https://rolexcoderz.in').replace(/\/+$/, ''),
    penpencilPwBaseUrl: readEnv('PENPENCIL_PW_BASE_URL', 'https://api.penpencil.pw').replace(/\/+$/, ''),
    rolexPwBatchesUrl: readEnv('ROLEX_PW_BATCHES_URL', 'https://rolexcoderz.com/PW/batches/'),
    samfygrosOrigin: readEnv('PW_SAMFYGROS_ORIGIN', 'https://s4-cdn.samfygros.com').replace(/\/+$/, ''),
    samfygrosBatchesUrl: readEnv(
      'PW_SAMFYGROS_BATCHES_URL',
      'https://semfy-gros.github.io/batches/batcha.json',
    ),
    pwMarcoOrigin: readEnv('PW_MARCO_ORIGIN', 'https://web.pwmarco.xyz').replace(/\/+$/, ''),
    pwMarcoEnvSalt: readEnv('PW_MARCO_ENV_SALT', 'pwm-env-7c1e'),
    penpencilBaseUrl: readEnv('PW_API_BASE_URL', 'https://api.penpencil.co').replace(/\/+$/, ''),
    studyStarkBatchesUrl: readEnv(
      'PW_STUDYSTARK_BATCHES_URL',
      'https://studystark.github.io/batches/batches.json',
    ),
    pwAuthToken: readEnv('PW_AUTH_TOKEN', ''),
    pwRefreshToken: readEnv('PW_REFRESH_TOKEN', ''),
    pwClientType: readEnv('PW_CLIENT_TYPE', 'WEB'),
    pwClientVersion: readEnv('PW_CLIENT_VERSION', '300'),
    pwVideoApiUrl: readEnv('PW_VIDEO_API_URL', ''),
    pwVideoApiKey: readEnv('PW_VIDEO_API_KEY', ''),
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
}

// Validation helpers (SSRF & input safety)
const SAFE_ID_REGEX = /^[a-zA-Z0-9._:@\-|% ]{1,160}$/;
export const ALLOWED_CONTENT_TYPES = new Set([
  'videos',
  'notes',
  'DppNotes',
  'DppVideos',
  'exercises',
]);

export function sanitizeIdentifier(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 160 || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return '';
  }
  return SAFE_ID_REGEX.test(trimmed) ? trimmed : '';
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function validateExternalHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function toCloudfrontUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === 'static.pw.live' || host === 'www.static.pw.live') {
      parsed.protocol = 'https:';
      parsed.hostname = 'd2bps9p1kiy4ka.cloudfront.net';
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

// Structured logger that never leaks tokens/cookies/keys
function pwLog(level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown> = {}) {
  const safeMeta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    const kl = k.toLowerCase();
    if (kl.includes('token') || kl.includes('key') || kl.includes('cookie') || kl.includes('secret') || kl.includes('auth')) {
      safeMeta[k] = '[REDACTED]';
    } else {
      safeMeta[k] = v;
    }
  }
  const line = `[PW-API] ${event} ${JSON.stringify(safeMeta)}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else if (process.env.PW_API_DEBUG === '1') console.info(line);
}

// Bounded TTL Cache with stale-while-error fallback & metrics
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
}

class TtlCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();
  public hits = 0;
  public misses = 0;

  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt > Date.now()) {
      this.hits += 1;
      return entry.value;
    }
    this.misses += 1;
    return undefined;
  }

  getStale(key: string): T | undefined {
    const entry = this.map.get(key);
    if (entry && entry.staleUntil > Date.now()) {
      return entry.value;
    }
    return undefined;
  }

  set(key: string, value: T, ttlMs: number, staleMs = Math.max(ttlMs * 6, 30 * 60 * 1000)): void {
    if (this.map.size >= this.maxEntries && !this.map.has(key)) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    const now = Date.now();
    this.map.set(key, {
      value,
      expiresAt: now + ttlMs,
      staleUntil: now + staleMs,
    });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

// Per-host Circuit Breaker to avoid stalling on 503/timeout hosts (e.g. rolexcoderz.com when overloaded)
interface CircuitRecord {
  failures: number;
  openUntil: number;
  lastError: string | null;
  lastCheckedAt: number;
}

const circuits = new Map<string, CircuitRecord>();

function getHostKey(urlOrHost: string): string {
  try {
    return new URL(urlOrHost).hostname.toLowerCase();
  } catch {
    return urlOrHost.toLowerCase();
  }
}

export function isCircuitOpen(urlOrHost: string): boolean {
  const host = getHostKey(urlOrHost);
  const rec = circuits.get(host);
  if (!rec) return false;
  if (rec.openUntil > Date.now()) return true;
  return false;
}

function recordCircuitSuccess(urlOrHost: string): void {
  const host = getHostKey(urlOrHost);
  circuits.set(host, {
    failures: 0,
    openUntil: 0,
    lastError: null,
    lastCheckedAt: Date.now(),
  });
}

function recordCircuitFailure(urlOrHost: string, reason: string, cooldownMs = 90_000, threshold = 4): void {
  const host = getHostKey(urlOrHost);
  const now = Date.now();
  const prev = circuits.get(host) || { failures: 0, openUntil: 0, lastError: null, lastCheckedAt: 0 };
  const wasOpen = prev.openUntil > now;
  const failures = prev.failures + 1;
  const shouldOpen = failures >= threshold;
  circuits.set(host, {
    failures,
    openUntil: shouldOpen ? now + cooldownMs : prev.openUntil,
    lastError: reason,
    lastCheckedAt: now,
  });
  if (shouldOpen && !wasOpen) {
    pwLog('info', 'circuit_opened', { host, failures, cooldownMs, reason });
  }
}

export function getCircuitStatuses(): PwCircuitStatus[] {
  const now = Date.now();
  return Array.from(circuits.entries()).map(([host, rec]) => ({
    host,
    open: rec.openUntil > now,
    failures: rec.failures,
    openUntil: rec.openUntil > now ? rec.openUntil : 0,
    lastError: rec.lastError,
    lastCheckedAt: rec.lastCheckedAt,
  }));
}

// Fetch with timeout + automatic retry with jittered exponential backoff for transient errors
export async function fetchWithRetry(
  url: string,
  init: RequestInit & { timeoutMs?: number; retries?: number; retryDelayMs?: number } = {},
): Promise<globalThis.Response> {
  const { timeoutMs = 8000, retries = 1, retryDelayMs = 280, ...fetchInit } = init;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      const jitter = Math.floor(Math.random() * 120);
      await new Promise((r) => setTimeout(r, retryDelayMs * attempt + jitter));
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { ...fetchInit, signal: ctrl.signal });
      clearTimeout(timer);
      if ((resp.status === 429 || resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt < retries) {
        lastError = new Error(`HTTP ${resp.status}`);
        continue;
      }
      return resp;
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt >= retries) throw lastError;
    }
  }
  throw lastError || new Error('Upstream fetch failed');
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = '==='.slice((normalized.length + 3) % 4);
  return Buffer.from(normalized + pad, 'base64');
}

function decryptPwMarcoEnvelope(payload: unknown, salt: string): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const env = payload as { n?: unknown; i?: unknown; d?: unknown };
  if (typeof env.n !== 'string' || typeof env.i !== 'string' || typeof env.d !== 'string') {
    return null;
  }
  try {
    const nonce = decodeBase64Url(env.n);
    const iv = decodeBase64Url(env.i);
    const raw = decodeBase64Url(env.d);
    if (raw.length < 17) return null;
    const key = crypto
      .createHash('sha256')
      .update(Buffer.concat([nonce, Buffer.from(salt, 'utf8')]))
      .digest();
    const authTag = raw.subarray(raw.length - 16);
    const ciphertext = raw.subarray(0, raw.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function normalizeRolexList(val: unknown): unknown[] | null {
  if (Array.isArray(val)) return val;
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const numKeys = Object.keys(obj)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b));
    if (numKeys.length > 0) {
      return numKeys.map((k) => obj[k]);
    }
  }
  return null;
}

// Parse HLS master playlist or DASH MPD into structured quality ladder
export function parseQualitiesFromManifest(manifestText: string, manifestUrl: string): PwVideoQuality[] {
  const qualities: PwVideoQuality[] = [];
  const seen = new Set<string>();
  const trimmed = manifestText.trimStart();

  if (trimmed.startsWith('#EXTM3U')) {
    const lines = manifestText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
      const codecsMatch = /CODECS="([^"]+)"/i.exec(line);
      const width = resMatch ? Number(resMatch[1]) : undefined;
      const height = resMatch ? Number(resMatch[2]) : undefined;
      const bandwidth = bwMatch ? Number(bwMatch[1]) : undefined;
      let nextUri = '';
      for (let j = i + 1; j < lines.length; j += 1) {
        const cand = lines[j].trim();
        if (cand && !cand.startsWith('#')) {
          try {
            nextUri = new URL(cand, manifestUrl).toString();
          } catch {
            nextUri = cand;
          }
          break;
        }
      }
      const label = height ? `${height}p` : bandwidth ? `${Math.round(bandwidth / 1000)} kbps` : 'Auto';
      const dedupKey = `${label}_${bandwidth || 0}`;
      if (!seen.has(dedupKey)) {
        seen.add(dedupKey);
        qualities.push({
          label,
          ...(height ? { height } : {}),
          ...(width ? { width } : {}),
          ...(bandwidth ? { bandwidth } : {}),
          ...(codecsMatch?.[1] ? { codecs: codecsMatch[1] } : {}),
          ...(nextUri ? { url: nextUri } : {}),
        });
      }
    }
    if (qualities.length === 0 && /#EXTINF:/i.test(manifestText)) {
      qualities.push({ label: 'Auto (Adaptive HLS)' });
    }
  } else if (trimmed.includes('<MPD')) {
    const repRegex = /<Representation\b([^>]+)>/gi;
    for (const match of manifestText.matchAll(repRegex)) {
      const attrs = match[1] || '';
      const mimeMatch = /mimeType=["']([^"']+)["']/i.exec(attrs);
      if (mimeMatch && mimeMatch[1].toLowerCase().startsWith('audio/')) continue;
      const hMatch = /height=["'](\d+)["']/i.exec(attrs);
      const wMatch = /width=["'](\d+)["']/i.exec(attrs);
      const bwMatch = /bandwidth=["'](\d+)["']/i.exec(attrs);
      const codecsMatch = /codecs=["']([^"']+)["']/i.exec(attrs);
      const height = hMatch ? Number(hMatch[1]) : undefined;
      const width = wMatch ? Number(wMatch[1]) : undefined;
      const bandwidth = bwMatch ? Number(bwMatch[1]) : undefined;
      if (!height && !bandwidth) continue;
      const label = height ? `${height}p` : `${Math.round((bandwidth || 0) / 1000)} kbps`;
      const dedupKey = `${label}_${bandwidth || 0}`;
      if (!seen.has(dedupKey)) {
        seen.add(dedupKey);
        qualities.push({
          label,
          ...(height ? { height } : {}),
          ...(width ? { width } : {}),
          ...(bandwidth ? { bandwidth } : {}),
          ...(codecsMatch?.[1] ? { codecs: codecsMatch[1] } : {}),
        });
      }
    }
  }

  return qualities.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
}

// ============================================================================
// Reusable Singleton PW API Service (RolexCoderz + Authorized PW Upstreams)
// ============================================================================

export interface RolexPwxResponse<T = unknown> {
  success: boolean;
  message?: string;
  tokenExpired?: boolean;
  source?: string;
  total?: number;
  count?: number;
  data?: T;
}

class PwApiService {
  private readonly apiCache = new TtlCache<unknown>(600);
  private readonly streamCache = new TtlCache<PwVideoStreamResult>(400);
  private readonly savedPdfsCache = new TtlCache<PwSavedPdfItem[]>(200);
  private readonly inFlight = new Map<string, Promise<unknown>>();

  private catalogCache: {
    items: PwBatchItem[];
    byId: Map<string, PwBatchItem>;
    exams: string[];
    source: string;
    generatedAt: string;
    fetchedAt: number;
  } | null = null;
  private catalogInflight: Promise<NonNullable<PwApiService['catalogCache']>> | null = null;

  private samfygrosToken: { token: string; fetchedAt: number; expiresAt: number } | null = null;
  private samfygrosTokenInflight: Promise<string> | null = null;

  private pwRuntimeToken: { accessToken: string; refreshToken: string; updatedAt: number } | null = null;
  private pwMarcoSvsToken = '';
  private readonly pwMarcoLastSourceByKey = new Map<string, string>();

  // Combo batch relational mappings
  public readonly comboSubjectBatchMap = new Map<string, string>();
  public readonly comboChildrenMap = new Map<string, string[]>();

  public getPwMarcoSvsCookie(): string {
    return this.pwMarcoSvsToken;
  }

  public setPwMarcoSvsCookie(val: string): void {
    if (val && val.trim()) this.pwMarcoSvsToken = val.trim();
  }

  private captureSvsFromResponse(headers: Headers): void {
    const rawList = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const raw of rawList) {
      const parts = raw.split(';').map((p) => p.trim());
      const first = parts[0] || '';
      const eqIdx = first.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = first.slice(0, eqIdx).trim();
      const val = first.slice(eqIdx + 1).trim();
      const isClearing = !val || val === 'deleted' || parts.some((p) => /^max-age\s*=\s*0$/i.test(p));
      if (name === '_svs' && !isClearing) {
        this.pwMarcoSvsToken = val;
      }
    }
  }

  private deduplicate<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const work = fn().finally(() => {
      if (this.inFlight.get(key) === work) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, work);
    return work;
  }

  // --------------------------------------------------------------------------
  // Token Management (Samfygros + Optional Direct PW Auth/Refresh Token)
  // --------------------------------------------------------------------------

  public async getSamfygrosToken(forceRefresh = false): Promise<string> {
    const cfg = getPwServiceConfig();
    const now = Date.now();
    if (!forceRefresh && this.samfygrosToken && this.samfygrosToken.expiresAt > now) {
      return this.samfygrosToken.token;
    }
    if (!forceRefresh && this.samfygrosTokenInflight) {
      return this.samfygrosTokenInflight;
    }

    const work = (async () => {
      const url = `${cfg.samfygrosOrigin}/api/token-manager.php`;
      const resp = await fetchWithRetry(url, {
        timeoutMs: 6000,
        retries: 1,
        headers: {
          'User-Agent': cfg.userAgent,
          Accept: 'application/json',
          Origin: cfg.samfygrosOrigin,
          Referer: `${cfg.samfygrosOrigin}/`,
        },
      });
      if (!resp.ok) {
        recordCircuitFailure(url, `HTTP ${resp.status}`);
        throw new Error(`Token manager returned HTTP ${resp.status}`);
      }
      const text = await resp.text();
      if (!text.trim() || text.trimStart().startsWith('<')) {
        throw new Error('Token manager returned non-JSON payload');
      }
      const parsed = JSON.parse(text) as { enc_token?: string; token?: string; access_token?: string };
      const token = (parsed.enc_token || parsed.token || parsed.access_token || '').trim();
      if (!token) throw new Error('Token missing in token-manager response');
      recordCircuitSuccess(url);
      this.samfygrosToken = {
        token,
        fetchedAt: Date.now(),
        expiresAt: Date.now() + 10 * 60 * 1000,
      };
      return token;
    })()
      .catch((err) => {
        if (this.samfygrosToken?.token) return this.samfygrosToken.token;
        throw err;
      })
      .finally(() => {
        if (this.samfygrosTokenInflight === work) {
          this.samfygrosTokenInflight = null;
        }
      });

    this.samfygrosTokenInflight = work;
    return work;
  }

  public async getDirectPwToken(forceRefresh = false): Promise<string> {
    const cfg = getPwServiceConfig();
    if (!this.pwRuntimeToken && cfg.pwAuthToken) {
      this.pwRuntimeToken = {
        accessToken: cfg.pwAuthToken,
        refreshToken: cfg.pwRefreshToken,
        updatedAt: Date.now(),
      };
    }
    if (!forceRefresh && this.pwRuntimeToken?.accessToken) {
      return this.pwRuntimeToken.accessToken;
    }
    const refreshTok = this.pwRuntimeToken?.refreshToken || cfg.pwRefreshToken;
    if (forceRefresh && refreshTok) {
      try {
        const resp = await fetchWithRetry(`${cfg.penpencilBaseUrl}/v3/oauth/refresh-token`, {
          method: 'POST',
          timeoutMs: 6500,
          retries: 1,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'client-type': cfg.pwClientType,
            'client-version': cfg.pwClientVersion,
            Origin: 'https://www.pw.live',
            Referer: 'https://www.pw.live/',
            'User-Agent': cfg.userAgent,
          },
          body: JSON.stringify({ refresh_token: refreshTok }),
        });
        if (resp.ok) {
          const json = (await resp.json().catch(() => null)) as {
            data?: { access_token?: string; refresh_token?: string };
            access_token?: string;
          } | null;
          const nextAccess = (json?.data?.access_token || json?.access_token || '').trim();
          const nextRefresh = (json?.data?.refresh_token || refreshTok).trim();
          if (nextAccess) {
            this.pwRuntimeToken = {
              accessToken: nextAccess,
              refreshToken: nextRefresh,
              updatedAt: Date.now(),
            };
            pwLog('info', 'pw_direct_token_refreshed', { ok: true });
            return nextAccess;
          }
        }
      } catch (err) {
        pwLog('warn', 'pw_direct_token_refresh_failed', {
          error: err instanceof Error ? err.message : 'refresh error',
        });
      }
    }
    return this.pwRuntimeToken?.accessToken || '';
  }

  // --------------------------------------------------------------------------
  // RolexCoderz Unified PWx Client (rolexcoderz.in/PWx + rolexcoderz.com/PWx)
  // Supports ALL verified PWx actions:
  //   get_topics, get_contents, get_schedule_details, get_slides,
  //   get_saved_pdfs, today_schedule, get_dpp, get_tests,
  //   get_test_filters, get_test_instructions, get_community_channels,
  //   get_community_posts
  // --------------------------------------------------------------------------

  private readonly pwxHostActive = new Map<string, number>();
  private readonly pwxHostQueue = new Map<string, Array<() => void>>();
  private readonly pwxHostCooldownUntil = new Map<string, number>();

  private async acquirePwxHostSlot(host: string, maxConcurrent = 2): Promise<() => void> {
    const waitCooldown = async () => {
      const until = this.pwxHostCooldownUntil.get(host) || 0;
      const diff = until - Date.now();
      if (diff > 0) {
        await new Promise((r) => setTimeout(r, Math.min(diff, 3500)));
      }
    };

    const current = this.pwxHostActive.get(host) || 0;
    if (current >= maxConcurrent) {
      await new Promise<void>((resolve) => {
        const q = this.pwxHostQueue.get(host) || [];
        q.push(resolve);
        this.pwxHostQueue.set(host, q);
      });
    }
    this.pwxHostActive.set(host, (this.pwxHostActive.get(host) || 0) + 1);
    await waitCooldown();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const nextCount = Math.max(0, (this.pwxHostActive.get(host) || 1) - 1);
      this.pwxHostActive.set(host, nextCount);
      const q = this.pwxHostQueue.get(host);
      if (q && q.length > 0) {
        const next = q.shift();
        if (next) next();
      }
    };
  }

  private bumpPwxHostCooldown(host: string, ms: number): void {
    const target = Date.now() + ms;
    const prev = this.pwxHostCooldownUntil.get(host) || 0;
    if (target > prev) {
      this.pwxHostCooldownUntil.set(host, target);
    }
  }

  public async callRolexPwx<T = unknown>(
    action: string,
    body: Record<string, unknown>,
    opts: { timeoutMs?: number } = {},
  ): Promise<RolexPwxResponse<T>> {
    const cfg = getPwServiceConfig();
    const bases = [
      {
        label: 'api.penpencil.pw',
        url: `${cfg.penpencilPwBaseUrl}/PWx/?action=${encodeURIComponent(action)}`,
        origin: cfg.penpencilPwBaseUrl,
        referer: `${cfg.penpencilPwBaseUrl}/PW/`,
      },
      {
        label: 'rolexcoderz.in',
        url: `${cfg.rolexInBaseUrl}/PWx/?action=${encodeURIComponent(action)}`,
        origin: cfg.rolexInBaseUrl,
        referer: `${cfg.rolexInBaseUrl}/PW/`,
      },
      {
        label: 'rolexcoderz.com',
        url: `${cfg.rolexComBaseUrl}/PWx/?action=${encodeURIComponent(action)}`,
        origin: cfg.rolexComBaseUrl,
        referer: `${cfg.rolexComBaseUrl}/RC/content/`,
      },
    ];

    const perHostTimeout = Math.min(opts.timeoutMs ?? 6000, 7500);
    let sawTokenExpired = false;
    let sawRateLimit = false;
    let lastMsg = 'Upstream PWx unavailable';

    const queryHost = async (
      candidate: (typeof bases)[number],
    ): Promise<RolexPwxResponse<T>> => {
      const release = await this.acquirePwxHostSlot(candidate.label, 2);
      const t0 = Date.now();
      try {
        const resp = await fetchWithRetry(candidate.url, {
          method: 'POST',
          timeoutMs: perHostTimeout,
          retries: 0,
          headers: {
            'User-Agent': cfg.userAgent,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Origin: candidate.origin,
            Referer: candidate.referer,
          },
          body: JSON.stringify(body),
        });

        if (resp.status === 429) {
          sawRateLimit = true;
          this.bumpPwxHostCooldown(candidate.label, 8_000);
          lastMsg = `${candidate.label} HTTP 429`;
          throw new Error(lastMsg);
        }

        if (resp.status === 403 || resp.status === 406) {
          recordCircuitFailure(candidate.url, `HTTP ${resp.status}`, 5 * 60_000, 1);
          lastMsg = `${candidate.label} HTTP ${resp.status}`;
          throw new Error(lastMsg);
        }

        if (resp.status === 503 || resp.status === 502 || resp.status === 504) {
          recordCircuitFailure(candidate.url, `HTTP ${resp.status}`, 90_000, 2);
          lastMsg = `${candidate.label} HTTP ${resp.status}`;
          throw new Error(lastMsg);
        }

        if (!resp.ok) {
          lastMsg = `${candidate.label} HTTP ${resp.status}`;
          throw new Error(lastMsg);
        }

        const raw = await resp.text();
        if (!raw.trim() || raw.trimStart().startsWith('<')) {
          recordCircuitFailure(candidate.url, 'Non-JSON HTML response', 3 * 60_000, 1);
          throw new Error(`${candidate.label} non-JSON response`);
        }

        const parsed = JSON.parse(raw) as {
          success?: boolean;
          message?: string;
          total?: number;
          count?: number;
          data?: T;
        };

        if (parsed.success === false) {
          const msg = String(parsed.message || 'Action failed');
          const isRateLimited = /\b429\b|pw:429|rate\s*limit|too\s*many/i.test(msg);
          const isClientOrMissingResource =
            /\bpw:(?:400|404|422)\b|not\s*found|invalid\s*id|no\s*slides|failed\s*to\s*fetch\s*slides/i.test(msg);
          const isTokenExpired =
            !isClientOrMissingResource && /token\s*expired|unauthorized|invalid\s*token/i.test(msg);

          if (isRateLimited) {
            sawRateLimit = true;
            this.bumpPwxHostCooldown(candidate.label, 8_000);
          } else if (isTokenExpired) {
            sawTokenExpired = true;
            recordCircuitFailure(candidate.url, msg, 5 * 60_000, 2);
          }
          lastMsg = msg;
          throw new Error(msg);
        }

        recordCircuitSuccess(candidate.url);
        pwLog('info', 'rolex_pwx_ok', { action, host: candidate.label, ms: Date.now() - t0 });
        return {
          success: true,
          source: candidate.label,
          total: parsed.total,
          count: parsed.count,
          data: parsed.data,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const skipCircuitTrip =
          /HTTP (?:400|403|404|406|422|429)|non-JSON|\b429\b|\bpw:(?:400|404|422|429)\b|rate\s*limit|too\s*many|not\s*found|failed\s*to\s*fetch\s*slides/i.test(
            msg,
          );
        if (!skipCircuitTrip) {
          recordCircuitFailure(candidate.url, msg, 60_000, 4);
        }
        lastMsg = `${candidate.label}: ${msg}`;
        throw err;
      } finally {
        release();
      }
    };

    const pickReadyTargets = () => {
      const now = Date.now();
      return bases.filter(
        (c) => !isCircuitOpen(c.url) && (this.pwxHostCooldownUntil.get(c.label) || 0) <= now,
      );
    };

    const runHedged = async (): Promise<RolexPwxResponse<T>> => {
      const now = Date.now();
      let targets = pickReadyTargets();
      if (targets.length === 0) {
        // Check if any non-circuit-open host has a brief (<1500ms) rate-limit cooldown; otherwise fail fast
        const soonest = bases
          .filter((c) => !isCircuitOpen(c.url))
          .map((c) => ({ c, waitMs: Math.max(0, (this.pwxHostCooldownUntil.get(c.label) || 0) - now) }))
          .sort((a, b) => a.waitMs - b.waitMs)[0];
        if (soonest && soonest.waitMs <= 1500) {
          targets = [soonest.c];
        } else {
          throw new Error('All PWx hosts cooling down');
        }
      }
      if (targets.length === 1) return queryHost(targets[0]);

      return new Promise<RolexPwxResponse<T>>((resolve, reject) => {
        let settled = false;
        let launched = 0;
        let failures = 0;
        let lastErr: unknown = new Error(lastMsg);
        const timers: ReturnType<typeof setTimeout>[] = [];

        const clearAllTimers = () => {
          for (const t of timers) clearTimeout(t);
          timers.length = 0;
        };

        const launch = (idx: number) => {
          if (settled || idx >= targets.length) return;
          launched += 1;
          queryHost(targets[idx])
            .then((res) => {
              if (settled) return;
              settled = true;
              clearAllTimers();
              resolve(res);
            })
            .catch((err) => {
              lastErr = err;
              failures += 1;
              if (settled) return;
              // If primary fails early, launch remaining backups immediately
              if (idx === 0 && launched < targets.length) {
                clearAllTimers();
                for (let j = launched; j < targets.length; j += 1) {
                  launch(j);
                }
              } else if (failures >= targets.length) {
                settled = true;
                clearAllTimers();
                reject(lastErr);
              }
            });
        };

        // Fire primary host immediately; only hedge backups if primary takes >1300ms
        launch(0);
        timers.push(
          setTimeout(() => {
            if (!settled && launched < targets.length) {
              for (let j = launched; j < targets.length; j += 1) {
                launch(j);
              }
            }
          }, 1300),
        );
      });
    };

    try {
      return await runHedged();
    } catch {
      if (sawRateLimit && pickReadyTargets().length > 0) {
        await new Promise((r) => setTimeout(r, 650));
        try {
          return await runHedged();
        } catch {
          // return failure below
        }
      }
    }

    return {
      success: false,
      tokenExpired: sawTokenExpired,
      message: lastMsg,
    };
  }

  // --------------------------------------------------------------------------
  // 1. RolexCoderz Courses API (rolexcoderz.in/api/?get=courses & course-detail)
  // --------------------------------------------------------------------------

  public async getCourses(): Promise<{
    success: boolean;
    source: string;
    courses: PwCourseItem[];
    examCategories: Array<{ exam: string; batchCount: number }>;
    totalBatches: number;
  }> {
    const cacheKey = 'pw:courses:v1';
    const cached = this.apiCache.get(cacheKey) as
      | {
          success: boolean;
          source: string;
          courses: PwCourseItem[];
          examCategories: Array<{ exam: string; batchCount: number }>;
          totalBatches: number;
        }
      | undefined;
    if (cached) return cached;

    return this.deduplicate(cacheKey, async () => {
      const cfg = getPwServiceConfig();
      const coursesUrl = `${cfg.rolexInBaseUrl}/api/?get=courses`;

      const [rolexCoursesRes, catalog] = await Promise.all([
        (async (): Promise<PwCourseItem[]> => {
          if (isCircuitOpen(coursesUrl)) return [];
          try {
            const resp = await fetchWithRetry(coursesUrl, {
              timeoutMs: 6500,
              retries: 1,
              headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' },
            });
            if (!resp.ok) return [];
            const json = (await resp.json().catch(() => null)) as {
              success?: boolean;
              data?: Array<Record<string, unknown>>;
            } | null;
            if (!json?.success || !Array.isArray(json.data)) return [];
            recordCircuitSuccess(coursesUrl);
            return json.data.map((item) => ({
              course_id: String(item.course_id || item.id || '').trim(),
              title: String(item.title || item.name || 'Untitled Course').trim(),
              image: typeof item.image === 'string' ? item.image.trim() : undefined,
              description: typeof item.description === 'string' ? item.description.trim() : undefined,
              raw: item,
            }));
          } catch (err) {
            recordCircuitFailure(coursesUrl, err instanceof Error ? err.message : 'fetch error');
            return [];
          }
        })(),
        this.loadCatalog(false).catch(() => null),
      ]);

      const examCounts = new Map<string, number>();
      if (catalog) {
        for (const item of catalog.items) {
          if (item.exam) {
            examCounts.set(item.exam, (examCounts.get(item.exam) || 0) + 1);
          }
        }
      }
      const examCategories = Array.from(examCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([exam, batchCount]) => ({ exam, batchCount }));

      const result = {
        success: true,
        source: rolexCoursesRes.length > 0 ? 'rolexcoderz.in+catalog' : catalog?.source || 'catalog',
        courses: rolexCoursesRes,
        examCategories,
        totalBatches: catalog?.items.length || 0,
      };
      this.apiCache.set(cacheKey, result, 10 * 60 * 1000);
      return result;
    });
  }

  public async getCourseDetail(courseIdRaw: string): Promise<{
    success: boolean;
    courseId: string;
    data: unknown | null;
    error?: string;
  }> {
    const courseId = sanitizeIdentifier(courseIdRaw);
    if (!courseId) {
      return { success: false, courseId: '', data: null, error: 'Invalid courseId' };
    }
    const cacheKey = `pw:course-detail:${courseId}`;
    const cached = this.apiCache.get(cacheKey) as
      | { success: boolean; courseId: string; data: unknown | null; error?: string }
      | undefined;
    if (cached) return cached;

    return this.deduplicate(cacheKey, async () => {
      const cfg = getPwServiceConfig();
      const url = `${cfg.rolexInBaseUrl}/api/?get=course-detail&courseid=${encodeURIComponent(courseId)}`;
      try {
        const resp = await fetchWithRetry(url, {
          timeoutMs: 7000,
          retries: 1,
          headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' },
        });
        const text = await resp.text();
        if (!text.trim() || text.trimStart().startsWith('<')) {
          return { success: false, courseId, data: null, error: `Upstream returned HTTP ${resp.status}` };
        }
        const json = JSON.parse(text) as { success?: boolean; data?: unknown; message?: string };
        if (!resp.ok || json.success === false) {
          return {
            success: false,
            courseId,
            data: null,
            error: json.message || `Course detail unavailable (HTTP ${resp.status})`,
          };
        }
        const result = { success: true, courseId, data: json.data ?? json };
        this.apiCache.set(cacheKey, result, 10 * 60 * 1000);
        return result;
      } catch (err) {
        return {
          success: false,
          courseId,
          data: null,
          error: err instanceof Error ? err.message : 'Failed to fetch course detail',
        };
      }
    });
  }

  // --------------------------------------------------------------------------
  // 2. PW Batches Catalog (RolexCoderz PW/batches -> Samfygros -> StudyStark)
  // --------------------------------------------------------------------------

  private normalizeCatalogItems(rawList: Array<Record<string, unknown>>): {
    items: PwBatchItem[];
    byId: Map<string, PwBatchItem>;
    exams: string[];
  } {
    const seenIds = new Set<string>();
    const normalized: PwBatchItem[] = [];

    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.batch_id || raw.batchId || raw._id || raw.id || '').trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);

      const photoRaw =
        (typeof raw.thumbnail === 'string' && raw.thumbnail.trim()) ||
        (typeof raw.photo === 'string' && raw.photo.trim()) ||
        undefined;
      const startRaw =
        (typeof raw.start_date === 'string' && raw.start_date) ||
        (typeof raw.startDate === 'string' && raw.startDate) ||
        undefined;
      const endRaw =
        (typeof raw.end_date === 'string' && raw.end_date) ||
        (typeof raw.endDate === 'string' && raw.endDate) ||
        undefined;

      normalized.push({
        batch_id: id,
        name: String(raw.name || 'Untitled Batch').trim(),
        byName: typeof raw.byName === 'string' ? raw.byName.trim() : undefined,
        photo: photoRaw ? toCloudfrontUrl(photoRaw) : undefined,
        exam: typeof raw.exam === 'string' && raw.exam.trim() ? raw.exam.trim() : undefined,
        class: typeof raw.class === 'string' && raw.class.trim() ? raw.class.trim() : undefined,
        language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : undefined,
        start_date: startRaw,
        end_date: endRaw,
        amount: typeof raw.amount === 'number' && Number.isFinite(raw.amount) ? raw.amount : undefined,
      });
    }

    normalized.sort((a, b) => {
      const hasA = a.photo && a.photo.trim() ? 1 : 0;
      const hasB = b.photo && b.photo.trim() ? 1 : 0;
      if (hasA !== hasB) return hasB - hasA;
      const da = a.start_date ? Date.parse(a.start_date) || 0 : 0;
      const db = b.start_date ? Date.parse(b.start_date) || 0 : 0;
      return db - da;
    });

    const byId = new Map<string, PwBatchItem>();
    const examCounts = new Map<string, number>();
    for (const item of normalized) {
      byId.set(item.batch_id, item);
      if (item.exam) {
        examCounts.set(item.exam, (examCounts.get(item.exam) || 0) + 1);
      }
    }
    const exams = Array.from(examCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);

    return { items: normalized, byId, exams };
  }

  public async loadCatalog(forceRefresh = false): Promise<NonNullable<PwApiService['catalogCache']>> {
    const now = Date.now();
    if (!forceRefresh && this.catalogCache && now - this.catalogCache.fetchedAt < 15 * 60 * 1000) {
      return this.catalogCache;
    }
    if (!forceRefresh && this.catalogInflight) {
      return this.catalogInflight;
    }

    const work = (async () => {
      const cfg = getPwServiceConfig();
      const sources = [
        {
          name: 'samfygros',
          url: cfg.samfygrosBatchesUrl,
          timeoutMs: 14000,
          headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' } as Record<string, string>,
        },
        {
          name: 'rolexcoderz-pw',
          url: cfg.rolexPwBatchesUrl,
          timeoutMs: 8000,
          headers: {
            'User-Agent': cfg.userAgent,
            Accept: 'application/json',
            Origin: cfg.rolexComBaseUrl,
            Referer: `${cfg.rolexComBaseUrl}/PW/`,
          } as Record<string, string>,
        },
        {
          name: 'studystark-static',
          url: cfg.studyStarkBatchesUrl,
          timeoutMs: 12000,
          headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' } as Record<string, string>,
        },
      ];

      let lastErr: Error | null = null;
      for (const src of sources) {
        if (isCircuitOpen(src.url)) continue;
        try {
          const resp = await fetchWithRetry(src.url, {
            timeoutMs: src.timeoutMs,
            retries: 1,
            headers: src.headers,
          });
          if (!resp.ok) {
            recordCircuitFailure(src.url, `HTTP ${resp.status}`, 90_000, 1);
            lastErr = new Error(`${src.name} returned HTTP ${resp.status}`);
            continue;
          }
          const json = (await resp.json()) as {
            generated_at?: string;
            batches?: Array<Record<string, unknown>>;
            data?: Array<Record<string, unknown>>;
          };
          const rawList = Array.isArray(json.batches)
            ? json.batches
            : Array.isArray(json.data)
              ? json.data
              : [];
          if (rawList.length === 0) {
            lastErr = new Error(`${src.name} returned empty batch list`);
            continue;
          }
          recordCircuitSuccess(src.url);
          const { items, byId, exams } = this.normalizeCatalogItems(rawList);
          const state = {
            items,
            byId,
            exams,
            source: src.name,
            generatedAt: typeof json.generated_at === 'string' ? json.generated_at : '',
            fetchedAt: Date.now(),
          };
          this.catalogCache = state;
          return state;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          recordCircuitFailure(src.url, msg, 90_000, 1);
          lastErr = err instanceof Error ? err : new Error(msg);
        }
      }

      if (this.catalogCache) return this.catalogCache;
      throw lastErr || new Error('Unable to load PW batches catalog');
    })().finally(() => {
      if (this.catalogInflight === work) {
        this.catalogInflight = null;
      }
    });

    this.catalogInflight = work;
    return work;
  }

  public async getBatches(opts: {
    q?: string;
    exam?: string;
    classLevel?: string;
    language?: string;
    ids?: string[];
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(opts.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(opts.limit) || 24));
    const qRaw = (opts.q || '').trim();
    const q = qRaw.toLowerCase();
    const exam = (opts.exam || '').trim().toLowerCase();
    const classLevel = (opts.classLevel || '').trim().toLowerCase();
    const language = (opts.language || '').trim().toLowerCase();

    const catalog = await this.loadCatalog(false);
    let pool = catalog.items;

    if (opts.ids && opts.ids.length > 0) {
      const requested = Array.from(new Set(opts.ids.map(sanitizeIdentifier).filter(Boolean)));
      const found: PwBatchItem[] = [];
      const missing: string[] = [];
      for (const id of requested) {
        const hit = catalog.byId.get(id);
        if (hit) found.push(hit);
        else missing.push(id);
      }
      if (missing.length > 0) {
        const fetched = await Promise.all(
          missing.slice(0, 10).map(async (id) => {
            const det = await this.getBatchDetails(id).catch(() => null);
            const d = det?.data as Record<string, unknown> | undefined;
            if (!d) return null;
            const preview = d.previewImage as { baseUrl?: string; key?: string } | undefined;
            const photo =
              preview?.baseUrl && preview?.key
                ? toCloudfrontUrl(`${preview.baseUrl.replace(/\/+$/, '')}/${preview.key.replace(/^\/+/, '')}`)
                : undefined;
            return {
              batch_id: id,
              name: String(d.name || d.batchName || 'Untitled Batch').trim(),
              byName: typeof d.byName === 'string' ? d.byName : undefined,
              photo,
              exam: Array.isArray(d.exam) ? String(d.exam[0] || '') : typeof d.exam === 'string' ? d.exam : undefined,
              class: typeof d.class === 'string' ? d.class : undefined,
              language: typeof d.language === 'string' ? d.language : undefined,
              start_date: typeof d.startDate === 'string' ? d.startDate : undefined,
              end_date: typeof d.endDate === 'string' ? d.endDate : undefined,
            } as PwBatchItem;
          }),
        );
        for (const item of fetched) {
          if (item) found.push(item);
        }
      }
      pool = found;
    }

    let filtered = pool;
    if (exam && exam !== 'all') {
      filtered = filtered.filter((b) => (b.exam || '').toLowerCase() === exam);
    }
    if (classLevel && classLevel !== 'all') {
      filtered = filtered.filter((b) => (b.class || '').toLowerCase() === classLevel);
    }
    if (language && language !== 'all') {
      filtered = filtered.filter((b) => (b.language || '').toLowerCase() === language);
    }
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      filtered = filtered
        .filter((b) => {
          const hay = `${b.name || ''} ${b.byName || ''} ${b.exam || ''} ${b.class || ''} ${b.language || ''}`.toLowerCase();
          return hay.includes(q) || (tokens.length > 1 && tokens.every((t) => hay.includes(t)));
        })
        .sort((a, b) => {
          const aName = (a.name || '').toLowerCase();
          const bName = (b.name || '').toLowerCase();
          const aExact = aName === q ? 3 : aName.startsWith(q) ? 2 : aName.includes(q) ? 1 : 0;
          const bExact = bName === q ? 3 : bName.startsWith(q) ? 2 : bName.includes(q) ? 1 : 0;
          return bExact - aExact;
        });
    }

    const start = (page - 1) * limit;
    const data = filtered.slice(start, start + limit);
    return {
      success: true,
      source: catalog.source,
      total: catalog.items.length,
      filteredTotal: filtered.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
      hasMore: start + limit < filtered.length,
      exams: catalog.exams.slice(0, 20),
      data,
    };
  }

  // --------------------------------------------------------------------------
  // Core PenPencil / Radha / RolexCoderz Upstream Fetcher
  // --------------------------------------------------------------------------

  private async fetchFromSamfygrosRadha(apiPath: string): Promise<unknown | null> {
    const cfg = getPwServiceConfig();
    const url = `${cfg.samfygrosOrigin}/radha${apiPath}`;
    if (isCircuitOpen(url)) return null;

    try {
      let token = await this.getSamfygrosToken(false);
      const run = async (bearer: string) =>
        fetchWithRetry(url, {
          timeoutMs: 8500,
          retries: 1,
          headers: {
            Authorization: `Bearer ${bearer}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'Client-Type': cfg.pwClientType,
            'Client-Version': cfg.pwClientVersion,
            Origin: cfg.samfygrosOrigin,
            Referer: `${cfg.samfygrosOrigin}/`,
            'User-Agent': cfg.userAgent,
          },
        });

      let resp = await run(token);
      if (resp.status === 401) {
        token = await this.getSamfygrosToken(true);
        resp = await run(token);
      }
      if (!resp.ok) {
        if (resp.status >= 500) recordCircuitFailure(url, `HTTP ${resp.status}`);
        return null;
      }
      const raw = await resp.text();
      if (!raw.trim() || raw.trimStart().startsWith('<')) return null;
      const parsed = JSON.parse(raw) as { success?: boolean; data?: unknown };
      if (!parsed || typeof parsed !== 'object' || parsed.success === false || !('data' in parsed)) {
        return null;
      }
      recordCircuitSuccess(url);
      return parsed;
    } catch (err) {
      recordCircuitFailure(url, err instanceof Error ? err.message : 'radha fetch error');
      return null;
    }
  }

  private async fetchFromDirectPenPencil(apiPath: string): Promise<unknown | null> {
    const cfg = getPwServiceConfig();
    const token = await this.getDirectPwToken(false);
    const isPublicDetails = /^\/v3\/batches\/[^/]+\/details$/i.test(apiPath);
    if (!token && !isPublicDetails) return null;

    const url = `${cfg.penpencilBaseUrl}${apiPath}`;
    if (isCircuitOpen(url)) return null;

    const doReq = async (bearer: string) =>
      fetchWithRetry(url, {
        timeoutMs: 7500,
        retries: 1,
        headers: {
          Accept: 'application/json',
          'client-type': cfg.pwClientType,
          'client-version': cfg.pwClientVersion,
          Origin: 'https://www.pw.live',
          Referer: 'https://www.pw.live/',
          'User-Agent': cfg.userAgent,
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
      });

    try {
      let resp = await doReq(token);
      if (resp.status === 401 && token) {
        const refreshed = await this.getDirectPwToken(true);
        if (refreshed && refreshed !== token) {
          resp = await doReq(refreshed);
        }
      }
      if (!resp.ok) return null;
      const raw = await resp.text();
      if (!raw.trim() || raw.trimStart().startsWith('<')) return null;
      const parsed = JSON.parse(raw) as { success?: boolean; data?: unknown };
      if (parsed && parsed.success !== false && 'data' in parsed) {
        recordCircuitSuccess(url);
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  public async fetchRolexPxwBatchDetails(batchId: string): Promise<Record<string, unknown> | null> {
    const cfg = getPwServiceConfig();
    const url = `${cfg.rolexInBaseUrl}/PxW/?batchId=${encodeURIComponent(batchId)}`;
    if (isCircuitOpen(url)) return null;

    try {
      const resp = await fetchWithRetry(url, {
        timeoutMs: 6500,
        retries: 1,
        headers: {
          'User-Agent': cfg.userAgent,
          Accept: 'application/json',
          Origin: cfg.rolexComBaseUrl,
          Referer: `${cfg.rolexComBaseUrl}/PW/`,
        },
      });
      if (!resp.ok) return null;
      const raw = await resp.text();
      if (!raw.trim() || raw.trimStart().startsWith('<')) return null;
      const parsed = JSON.parse(raw) as { success?: boolean; data?: Record<string, unknown> };
      if (parsed && parsed.success !== false && parsed.data && typeof parsed.data === 'object') {
        recordCircuitSuccess(url);
        return parsed.data;
      }
      return null;
    } catch (err) {
      recordCircuitFailure(url, err instanceof Error ? err.message : 'PxW error');
      return null;
    }
  }

  // Unified upstream API call with RolexCoderz + Samfygros + Direct PW failover, caching & deduplication
  public async fetchPwApi(apiPath: string, ttlMs = 6 * 60 * 1000): Promise<unknown | null> {
    if (!apiPath.startsWith('/') || apiPath.startsWith('//')) return null;

    const cached = this.apiCache.get(apiPath);
    if (cached !== undefined) return cached;

    return this.deduplicate(`api:${apiPath}`, async () => {
      const store = (val: unknown) => {
        this.apiCache.set(apiPath, val, ttlMs);
        return val;
      };

      // 1. Batch details: RolexCoderz PxW (rolexcoderz.in/PxW, ~300ms) -> Samfygros -> PenPencil direct
      const batchDetailMatch = /^\/v3\/batches\/([^/?]+)\/details$/i.exec(apiPath);
      if (batchDetailMatch?.[1]) {
        const bId = decodeURIComponent(batchDetailMatch[1]).trim();
        const pxw = await this.fetchRolexPxwBatchDetails(bId);
        if (pxw) return store({ success: true, source: 'rolexcoderz-pxw', data: pxw });
      }

      // 2. Direct PenPencil when user configured authorized PW_AUTH_TOKEN
      if (getPwServiceConfig().pwAuthToken) {
        const direct = await this.fetchFromDirectPenPencil(apiPath);
        if (direct) return store(direct);
      }

      // 3. Fast PWx actions first (api.penpencil.pw/PWx -> rolexcoderz.in -> rolexcoderz.com)
      const unwrapListEntries = (list: unknown[]) =>
        list.map((entry) => {
          if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const rec = entry as Record<string, unknown>;
            if (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) {
              const nested = rec.data as Record<string, unknown>;
              return {
                ...rec,
                ...nested,
                _id: nested._id || rec._id,
              };
            }
          }
          return entry;
        });

      const topicsMatch = /^\/v2\/batches\/([^/?]+)\/subject\/([^/?]+)\/topics(?:\?(.*))?$/i.exec(apiPath);
      if (topicsMatch?.[1] && topicsMatch?.[2]) {
        const qs = new URLSearchParams(topicsMatch[3] || '');
        const pwx = await this.callRolexPwx('get_topics', {
          batch_id: decodeURIComponent(topicsMatch[1]),
          subject_slug: decodeURIComponent(topicsMatch[2]),
          page: Math.max(1, Number(qs.get('page')) || 1),
        });
        if (pwx.success && pwx.data) {
          const inner = (pwx.data as { data?: unknown })?.data ?? pwx.data;
          const list = normalizeRolexList(inner);
          if (list) return store({ success: true, source: pwx.source, data: list });
        }
      }

      const contentsMatch = /^\/v2\/batches\/([^/?]+)\/subject\/([^/?]+)\/contents(?:\?(.*))?$/i.exec(apiPath);
      if (contentsMatch?.[1] && contentsMatch?.[2]) {
        const qs = new URLSearchParams(contentsMatch[3] || '');
        const tagId = (qs.get('tag') || qs.get('tagId') || '').trim();
        if (tagId) {
          const page = Math.max(1, Number(qs.get('page')) || 1);
          const limit = 20;
          const pwx = await this.callRolexPwx('get_contents', {
            batch_id: decodeURIComponent(contentsMatch[1]),
            subject_id: decodeURIComponent(contentsMatch[2]),
            content_type: (qs.get('contentType') || 'videos').trim(),
            tag_id: tagId,
            skip: (page - 1) * limit,
            limit,
          });
          if (pwx.success && pwx.data) {
            const inner = (pwx.data as { data?: unknown })?.data ?? pwx.data;
            const list = normalizeRolexList(inner);
            if (list) return store({ success: true, source: pwx.source, data: unwrapListEntries(list) });
          }
        }
      }

      const schedMatch = /^\/v1\/batches\/([^/?]+)\/subject\/([^/?]+)\/schedule\/([^/?]+)\/schedule-details$/i.exec(
        apiPath,
      );
      if (schedMatch?.[1] && schedMatch?.[3]) {
        const schedId = decodeURIComponent(schedMatch[3]);
        const pwx = await this.callRolexPwx('get_schedule_details', {
          batch_id: decodeURIComponent(schedMatch[1]),
          subject_id: decodeURIComponent(schedMatch[2]),
          schedule_id: schedId,
          child_id: schedId,
        });
        if (pwx.success && pwx.data) {
          const inner = (pwx.data as { data?: unknown })?.data ?? pwx.data;
          if (inner && typeof inner === 'object') {
            return store({ success: true, source: pwx.source, data: inner });
          }
        }
      }

      const slidesMatch = /^\/v1\/batches\/([^/?]+)\/subject\/([^/?]+)\/schedule\/([^/?]+)\/slides$/i.exec(apiPath);
      if (slidesMatch?.[1] && slidesMatch?.[3]) {
        const pwx = await this.callRolexPwx('get_slides', {
          batch_id: decodeURIComponent(slidesMatch[1]),
          subject_id: decodeURIComponent(slidesMatch[2]),
          schedule_id: decodeURIComponent(slidesMatch[3]),
        });
        if (pwx.success && pwx.data) {
          const inner = (pwx.data as { data?: unknown })?.data ?? pwx.data;
          if (inner && typeof inner === 'object') {
            return store({ success: true, source: pwx.source, data: inner });
          }
        }
      }

      const todayMatch = /^\/v[12]\/batches\/([^/?]+)\/todays-schedule/i.exec(apiPath);
      if (todayMatch?.[1]) {
        const pwx = await this.callRolexPwx('today_schedule', {
          batch_id: decodeURIComponent(todayMatch[1]),
        });
        if (pwx.success && pwx.data) {
          const inner = (pwx.data as { data?: unknown })?.data ?? pwx.data;
          const list = normalizeRolexList(inner);
          if (list) return store({ success: true, source: pwx.source, data: unwrapListEntries(list) });
        }
      }

      // 4. Samfygros Radha fallback
      const radha = await this.fetchFromSamfygrosRadha(apiPath);
      if (radha) return store(radha);

      // 5. Public PenPencil batch details last resort
      const publicDirect = await this.fetchFromDirectPenPencil(apiPath);
      if (publicDirect) return store(publicDirect);

      const stale = this.apiCache.getStale(apiPath);
      if (stale !== undefined) return stale;
      return null;
    });
  }

  // --------------------------------------------------------------------------
  // 3. Batch Details & Subjects (with automatic combo batch child resolution)
  // --------------------------------------------------------------------------

  public async getBatchDetails(rawBatchId: string): Promise<{
    success: boolean;
    source?: string;
    data: (Record<string, unknown> & { subjects?: Array<Record<string, unknown>> }) | null;
  }> {
    const batchId = sanitizeIdentifier(rawBatchId);
    if (!batchId) return { success: false, data: null };

    const resp = (await this.fetchPwApi(`/v3/batches/${encodeURIComponent(batchId)}/details`, 10 * 60 * 1000)) as {
      success?: boolean;
      source?: string;
      data?: Record<string, unknown> & {
        subjects?: Array<Record<string, unknown>>;
        config?: { comboItems?: string[] };
      };
    } | null;

    if (!resp?.data || typeof resp.data !== 'object') {
      return { success: false, data: null };
    }

    const currentSubjects = Array.isArray(resp.data.subjects) ? resp.data.subjects : [];
    const comboItems = Array.isArray(resp.data.config?.comboItems)
      ? resp.data.config!.comboItems.map((id) => sanitizeIdentifier(id)).filter(Boolean)
      : [];

    if (currentSubjects.length === 0 && comboItems.length > 0) {
      this.comboChildrenMap.set(batchId, comboItems);
      const childDetails = await Promise.all(
        comboItems.slice(0, 4).map(async (childId) => {
          const cResp = (await this.fetchPwApi(
            `/v3/batches/${encodeURIComponent(childId)}/details`,
            10 * 60 * 1000,
          ).catch(() => null)) as { data?: { subjects?: Array<Record<string, unknown>> } } | null;
          return { childId, subjects: Array.isArray(cResp?.data?.subjects) ? cResp!.data!.subjects : [] };
        }),
      );

      const mergedSubjects: Array<Record<string, unknown>> = [];
      const seenSlugs = new Set<string>();
      for (const child of childDetails) {
        for (const sub of child.subjects) {
          const slug = typeof sub.slug === 'string' ? sub.slug.trim() : '';
          const id = typeof sub._id === 'string' ? sub._id.trim() : '';
          const dedupKey = slug || id;
          if (!dedupKey || seenSlugs.has(dedupKey)) continue;
          seenSlugs.add(dedupKey);
          if (slug) this.comboSubjectBatchMap.set(`${batchId}::${slug}`, child.childId);
          if (id) this.comboSubjectBatchMap.set(`${batchId}::${id}`, child.childId);
          mergedSubjects.push({ ...sub, sourceBatchId: child.childId });
        }
      }

      if (mergedSubjects.length > 0) {
        return {
          success: true,
          source: resp.source,
          data: {
            ...resp.data,
            subjects: mergedSubjects,
          },
        };
      }
    }

    return { success: true, source: resp.source, data: resp.data };
  }

  public async resolveEffectiveBatchId(rawBatchId: string, rawSubjectSlug: string): Promise<string> {
    const batchId = sanitizeIdentifier(rawBatchId);
    const subjectSlug = sanitizeIdentifier(rawSubjectSlug);
    if (!batchId) return '';
    let effective = this.comboSubjectBatchMap.get(`${batchId}::${subjectSlug}`) || '';
    if (!effective) {
      await this.getBatchDetails(batchId).catch(() => null);
      effective = this.comboSubjectBatchMap.get(`${batchId}::${subjectSlug}`) || batchId;
    }
    return effective;
  }

  public async getSubjects(rawBatchId: string) {
    const details = await this.getBatchDetails(rawBatchId);
    if (!details.success || !details.data) {
      return { success: false, batchId: rawBatchId, subjects: [], error: 'Batch not found' };
    }
    const subjects = Array.isArray(details.data.subjects) ? details.data.subjects : [];
    return {
      success: true,
      source: details.source,
      batchId: rawBatchId,
      batchName: String(details.data.name || details.data.batchName || ''),
      count: subjects.length,
      subjects,
    };
  }

  // --------------------------------------------------------------------------
  // 4. Chapters / Topics
  // --------------------------------------------------------------------------

  public async getChapters(rawBatchId: string, rawSubjectSlug: string, page = 1) {
    const batchId = sanitizeIdentifier(rawBatchId);
    const subjectSlug = sanitizeIdentifier(rawSubjectSlug);
    if (!batchId || !subjectSlug) {
      return { success: false, data: [], error: 'Invalid batchId or subjectSlug' };
    }
    const effectiveBatchId = await this.resolveEffectiveBatchId(batchId, subjectSlug);
    const safePage = Math.max(1, Number(page) || 1);
    const raw = (await this.fetchPwApi(
      `/v2/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/topics?page=${safePage}`,
      6 * 60 * 1000,
    )) as { success?: boolean; data?: unknown[]; paginate?: Record<string, unknown> } | null;

    const list = Array.isArray(raw?.data) ? raw!.data : [];
    return {
      success: Boolean(raw),
      batchId,
      effectiveBatchId,
      subjectSlug,
      page: safePage,
      count: list.length,
      hasMore: list.length >= 20,
      paginate: raw?.paginate || null,
      data: list,
    };
  }

  // --------------------------------------------------------------------------
  // 5. Saved PDFs (LIVE via rolexcoderz.in/PWx/?action=get_saved_pdfs)
  // --------------------------------------------------------------------------

  public async getSavedPdfs(rawBatchId: string, opts: { subjectId?: string; page?: number; limit?: number } = {}) {
    const batchId = sanitizeIdentifier(rawBatchId);
    if (!batchId) {
      return { success: false, total: 0, page: 1, limit: 50, hasMore: false, data: [] as PwSavedPdfItem[] };
    }
    const page = Math.max(1, Number(opts.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(opts.limit) || 50));
    const subjectFilter = sanitizeIdentifier(opts.subjectId || '');

    let allPdfs = this.savedPdfsCache.get(batchId);
    if (!allPdfs) {
      const pwx = await this.callRolexPwx<Array<Record<string, unknown>>>('get_saved_pdfs', {
        batch_id: batchId,
      });
      const rawArr = Array.isArray(pwx.data) ? pwx.data : [];
      allPdfs = rawArr
        .map((item): PwSavedPdfItem | null => {
          const key = typeof item.key === 'string' ? item.key.trim() : '';
          const baseUrl = typeof item.base_url === 'string' ? item.base_url.trim() : 'https://static.pw.live/';
          const rawUrl =
            typeof item.url === 'string' && item.url.trim()
              ? item.url.trim()
              : key
                ? `${baseUrl.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`
                : '';
          if (!rawUrl) return null;
          return {
            id: String(item.id || item._id || ''),
            name: String(item.name || 'Class Notes.pdf'),
            note: typeof item.note === 'string' ? item.note : undefined,
            topic: typeof item.topic === 'string' ? item.topic : undefined,
            homework_id: typeof item.homework_id === 'string' ? item.homework_id : undefined,
            batch_id: String(item.batch_id || batchId),
            subject_id: typeof item.subject_id === 'string' ? item.subject_id : undefined,
            schedule_id: typeof item.schedule_id === 'string' ? item.schedule_id : undefined,
            schedule_topic: typeof item.schedule_topic === 'string' ? item.schedule_topic : undefined,
            base_url: baseUrl,
            key,
            url: rawUrl,
            cloudfront_url: toCloudfrontUrl(rawUrl),
            saved_at: typeof item.saved_at === 'number' ? item.saved_at : undefined,
          };
        })
        .filter((x): x is PwSavedPdfItem => Boolean(x));

      if (allPdfs.length > 0) {
        this.savedPdfsCache.set(batchId, allPdfs, 15 * 60 * 1000);
      }
    }

    const filtered = subjectFilter
      ? allPdfs.filter((p) => p.subject_id === subjectFilter)
      : allPdfs;
    const start = (page - 1) * limit;
    return {
      success: true,
      source: 'rolexcoderz-pwx',
      batchId,
      total: filtered.length,
      page,
      limit,
      hasMore: start + limit < filtered.length,
      data: filtered.slice(start, start + limit),
    };
  }

  // --------------------------------------------------------------------------
  // 6. Lectures / Contents (Videos, Notes, DPP Notes, DPP Videos, Exercises)
  // --------------------------------------------------------------------------

  private normalizeAttachments(item: Record<string, unknown>): Record<string, unknown> {
    const rewriteArr = (rawList: unknown): unknown => {
      if (!Array.isArray(rawList)) return rawList;
      return rawList.map((entry) => {
        if (!entry || typeof entry !== 'object') return entry;
        const att = entry as Record<string, unknown>;
        const base = typeof att.baseUrl === 'string' ? att.baseUrl : '';
        if (/^https?:\/\/(?:www\.)?static\.pw\.live\/?/i.test(base)) {
          return { ...att, baseUrl: 'https://d2bps9p1kiy4ka.cloudfront.net/' };
        }
        return att;
      });
    };

    const out: Record<string, unknown> = { ...item };
    if (Array.isArray(item.attachmentIds)) out.attachmentIds = rewriteArr(item.attachmentIds);
    if (Array.isArray(item.attachments)) out.attachments = rewriteArr(item.attachments);
    if (Array.isArray(item.homeworkIds)) {
      out.homeworkIds = (item.homeworkIds as Array<Record<string, unknown>>).map((hw) =>
        hw && typeof hw === 'object' && Array.isArray(hw.attachmentIds)
          ? { ...hw, attachmentIds: rewriteArr(hw.attachmentIds) }
          : hw,
      );
    }
    if (item.videoDetails && typeof item.videoDetails === 'object') {
      const vd = item.videoDetails as Record<string, unknown>;
      if (typeof vd.image === 'string' && vd.image.trim()) {
        out.videoDetails = { ...vd, image: toCloudfrontUrl(vd.image) };
      }
    }
    return out;
  }

  public async getLectures(
    rawBatchId: string,
    rawSubjectSlug: string,
    opts: { tag?: string; contentType?: string; page?: number } = {},
  ) {
    const batchId = sanitizeIdentifier(rawBatchId);
    const subjectSlug = sanitizeIdentifier(rawSubjectSlug);
    if (!batchId || !subjectSlug) {
      return { success: false, data: [], error: 'Invalid batchId or subjectSlug' };
    }
    const contentType = ALLOWED_CONTENT_TYPES.has(opts.contentType || 'videos')
      ? (opts.contentType || 'videos')
      : 'videos';
    const page = Math.max(1, Number(opts.page) || 1);
    const tag = (opts.tag || '').trim();
    const effectiveBatchId = await this.resolveEffectiveBatchId(batchId, subjectSlug);

    const qs = new URLSearchParams({
      page: String(page),
      contentType,
      ...(tag ? { tag } : {}),
    });

    const [raw, batchDetails] = await Promise.all([
      this.fetchPwApi(
        `/v2/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/contents?${qs.toString()}`,
        6 * 60 * 1000,
      ) as Promise<{ success?: boolean; data?: Array<Record<string, unknown>>; paginate?: Record<string, unknown> } | null>,
      this.getBatchDetails(effectiveBatchId).catch(() => null),
    ]);

    const teacherById = new Map<string, { name: string; image?: string }>();
    const detailSubjects = Array.isArray(batchDetails?.data?.subjects) ? batchDetails!.data!.subjects : [];
    for (const s of detailSubjects) {
      const teachers = Array.isArray(s.teacherIds) ? (s.teacherIds as Array<Record<string, unknown>>) : [];
      for (const t of teachers) {
        const tid = typeof t._id === 'string' ? t._id.trim() : '';
        const name =
          (typeof t.name === 'string' && t.name.trim()) ||
          [t.firstName, t.lastName].filter((x) => typeof x === 'string' && x.trim()).join(' ').trim();
        const imgObj = t.imageId as { baseUrl?: string; key?: string } | undefined;
        const image =
          imgObj?.baseUrl && imgObj?.key
            ? toCloudfrontUrl(`${imgObj.baseUrl.replace(/\/+$/, '')}/${imgObj.key.replace(/^\/+/, '')}`)
            : undefined;
        if (tid && (name || image)) {
          teacherById.set(tid, { name: name || 'Faculty', ...(image ? { image } : {}) });
        }
      }
    }

    const rawList = Array.isArray(raw?.data) ? raw!.data : [];
    const list = rawList.map((item) => {
      const normalized = this.normalizeAttachments(item);
      let teacherName = typeof normalized.teacherName === 'string' ? normalized.teacherName : '';
      let teacherImage = typeof normalized.teacherImage === 'string' ? normalized.teacherImage : '';
      const teachersArr = Array.isArray(normalized.teachers) ? normalized.teachers : [];
      for (const entry of teachersArr) {
        if (typeof entry === 'string') {
          const hit = teacherById.get(entry.trim());
          if (hit) {
            if (!teacherName) teacherName = hit.name;
            if (!teacherImage && hit.image) teacherImage = hit.image;
          }
        }
      }
      return {
        ...normalized,
        batchId,
        effectiveBatchId,
        subjectSlug,
        ...(tag ? { chapterSlug: tag } : {}),
        ...(teacherName ? { teacherName } : {}),
        ...(teacherImage ? { teacherImage } : {}),
      };
    });

    return {
      success: Boolean(raw),
      batchId,
      effectiveBatchId,
      subjectSlug,
      chapterSlug: tag || null,
      contentType,
      page,
      count: list.length,
      hasMore: list.length >= 20,
      paginate: raw?.paginate || null,
      data: list,
    };
  }

  // --------------------------------------------------------------------------
  // 7. Lecture Details + Saved PDF Attachment Enrichment
  // --------------------------------------------------------------------------

  public async getLectureDetails(rawBatchId: string, rawSubjectSlug: string, rawScheduleId: string) {
    const batchId = sanitizeIdentifier(rawBatchId);
    const subjectSlug = sanitizeIdentifier(rawSubjectSlug);
    const scheduleId = sanitizeIdentifier(rawScheduleId);
    if (!batchId || !subjectSlug || !scheduleId) {
      return { success: false, data: null, error: 'Invalid batchId, subjectSlug, or scheduleId' };
    }

    const effectiveBatchId = await this.resolveEffectiveBatchId(batchId, subjectSlug);
    const [detailResp, savedPdfs] = await Promise.all([
      this.fetchPwApi(
        `/v1/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/schedule/${encodeURIComponent(scheduleId)}/schedule-details`,
        10 * 60 * 1000,
      ) as Promise<{ data?: Record<string, unknown> } | null>,
      this.getSavedPdfs(effectiveBatchId, { limit: 100 }).catch(() => null),
    ]);

    const data = detailResp?.data && typeof detailResp.data === 'object' ? { ...detailResp.data } : null;
    const matchingPdfs = (savedPdfs?.data || []).filter((p) => p.schedule_id === scheduleId);

    if (!data && matchingPdfs.length === 0) {
      return { success: false, data: null, error: 'Lecture details not found' };
    }

    const merged: Record<string, unknown> = data
      ? this.normalizeAttachments(data)
      : { _id: scheduleId, batchId: effectiveBatchId };

    if (matchingPdfs.length > 0) {
      merged.savedPdfs = matchingPdfs;
    }

    return {
      success: true,
      batchId,
      effectiveBatchId,
      subjectSlug,
      scheduleId,
      data: merged,
    };
  }

  // --------------------------------------------------------------------------
  // 8. Lecture Board Slides & Topic Timeline
  // --------------------------------------------------------------------------

  public async getLectureSlides(rawBatchId: string, rawSubjectSlug: string, rawScheduleId: string) {
    const batchId = sanitizeIdentifier(rawBatchId);
    const subjectSlug = sanitizeIdentifier(rawSubjectSlug);
    const scheduleId = sanitizeIdentifier(rawScheduleId);
    if (!batchId || !subjectSlug || !scheduleId) {
      return { success: false, slides: [], timeline: [], error: 'Invalid parameters' };
    }
    const effectiveBatchId = await this.resolveEffectiveBatchId(batchId, subjectSlug);
    const raw = (await this.fetchPwApi(
      `/v1/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/schedule/${encodeURIComponent(scheduleId)}/slides`,
      15 * 60 * 1000,
    )) as {
      data?: {
        slides?: Array<Record<string, unknown>>;
        timeline?: Array<Record<string, unknown>>;
      };
    } | null;

    const parseSec = (val: unknown): { sec: number; hasTimestamp: boolean } => {
      if (typeof val === 'number' && Number.isFinite(val)) {
        return { sec: Math.max(0, Math.floor(val)), hasTimestamp: val > 0 };
      }
      if (typeof val === 'string' && val.trim()) {
        const t = val.trim();
        if (t.includes(':')) {
          const parts = t.split(':').map(Number);
          if (parts.every(Number.isFinite)) {
            const total =
              parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + (parts[1] || 0);
            return { sec: Math.max(0, Math.floor(total)), hasTimestamp: total > 0 };
          }
        }
        const n = Number(t);
        if (Number.isFinite(n)) return { sec: Math.max(0, Math.floor(n)), hasTimestamp: n > 0 };
      }
      return { sec: 0, hasTimestamp: false };
    };

    const rawSlides = Array.isArray(raw?.data?.slides) ? raw!.data!.slides : [];
    const slides = rawSlides
      .map((s, idx) => {
        const img = s.img as { baseUrl?: string; key?: string } | undefined;
        let imageUrl = '';
        if (img?.baseUrl && img?.key) {
          imageUrl = toCloudfrontUrl(`${img.baseUrl.replace(/\/+$/, '')}/${img.key.replace(/^\/+/, '')}`);
        } else if (typeof s.imageUrl === 'string' && /^https?:\/\//i.test(s.imageUrl)) {
          imageUrl = toCloudfrontUrl(s.imageUrl);
        }
        const ts = parseSec(s.timeStamp ?? s.time);
        return {
          id: String(s._id || `slide_${idx}`),
          serialNumber: typeof s.serialNumber === 'number' ? s.serialNumber : idx + 1,
          title: String(s.name || `Slide ${idx + 1}`),
          imageUrl,
          timeSec: ts.sec,
          hasTimestamp: ts.hasTimestamp,
        };
      })
      .filter((s) => Boolean(s.imageUrl))
      .sort((a, b) => a.serialNumber - b.serialNumber);

    const rawTimeline = Array.isArray(raw?.data?.timeline) ? raw!.data!.timeline : [];
    const timeline = rawTimeline.map((tl, idx) => {
      const ts = parseSec(tl.timeStamp ?? tl.time);
      return {
        id: String(tl._id || `tl_${idx}`),
        serialNumber: idx + 1,
        title: String(tl.title || tl.topic || `Topic ${idx + 1}`),
        timeSec: ts.sec,
        hasTimestamp: ts.hasTimestamp || ts.sec === 0,
      };
    });

    return { success: true, batchId, effectiveBatchId, subjectSlug, scheduleId, slides, timeline };
  }

  // --------------------------------------------------------------------------
  // 9. Chapter DPP (RolexCoderz PWx get_dpp + parallel DppNotes/DppVideos fallback)
  // --------------------------------------------------------------------------

  public async getChapterDpp(rawBatchId: string, rawSubjectSlug: string, rawChapterId: string) {
    const batchId = sanitizeIdentifier(rawBatchId);
    const subjectSlug = sanitizeIdentifier(rawSubjectSlug);
    const chapterId = sanitizeIdentifier(rawChapterId);
    if (!batchId || !subjectSlug || !chapterId) {
      return { success: false, dppNotes: [], dppVideos: [], exercises: [], error: 'Invalid parameters' };
    }
    const effectiveBatchId = await this.resolveEffectiveBatchId(batchId, subjectSlug);

    const [pwxDpp, dppNotesRes, dppVideosRes, exercisesRes] = await Promise.all([
      this.callRolexPwx('get_dpp', {
        batch_id: effectiveBatchId,
        subject_id: subjectSlug,
        chapter_id: chapterId,
      }).catch(() => null),
      this.getLectures(effectiveBatchId, subjectSlug, { tag: chapterId, contentType: 'DppNotes', page: 1 }).catch(
        () => null,
      ),
      this.getLectures(effectiveBatchId, subjectSlug, { tag: chapterId, contentType: 'DppVideos', page: 1 }).catch(
        () => null,
      ),
      this.getLectures(effectiveBatchId, subjectSlug, { tag: chapterId, contentType: 'exercises', page: 1 }).catch(
        () => null,
      ),
    ]);

    return {
      success: true,
      batchId,
      effectiveBatchId,
      subjectSlug,
      chapterId,
      pwxDpp: pwxDpp?.success ? pwxDpp.data : null,
      dppNotes: dppNotesRes?.data || [],
      dppVideos: dppVideosRes?.data || [],
      exercises: exercisesRes?.data || [],
    };
  }

  // --------------------------------------------------------------------------
  // 10. Today's Schedule
  // --------------------------------------------------------------------------

  public async getTodaysSchedule(rawBatchId: string) {
    const batchId = sanitizeIdentifier(rawBatchId);
    if (!batchId) return { success: false, data: [], error: 'Invalid batchId' };
    const encoded = encodeURIComponent(batchId);

    const resp = (await this.fetchPwApi(`/v2/batches/${encoded}/todays-schedule?batchId=${encoded}`, 60 * 1000)) as {
      data?: unknown[];
    } | null;
    let events = Array.isArray(resp?.data) ? resp!.data : [];

    if (events.length === 0) {
      const v1 = (await this.fetchPwApi(
        `/v1/batches/${encoded}/todays-schedule?isNewStudyMaterial=true`,
        60 * 1000,
      )) as { data?: unknown[] } | null;
      if (Array.isArray(v1?.data)) events = v1!.data;
    }

    return {
      success: true,
      batchId,
      count: events.length,
      data: events,
    };
  }

  // --------------------------------------------------------------------------
  // 11. Dynamic Video Playback URL Resolution + Quality Ladder + Refresh
  // --------------------------------------------------------------------------

  private async resolveFromPwMarco(opts: {
    batchId: string;
    subjectId: string;
    scheduleId: string;
    lectureId: string;
    altLectureId: string;
    excludeSourceId?: string;
    userAgent: string;
  }): Promise<{
    manifestUrl: string;
    kind: 'hls' | 'dash';
    clearKeys?: Record<string, string>;
    sourceId?: string;
  } | null> {
    const cfg = getPwServiceConfig();
    const query = new URLSearchParams({
      batchId: opts.batchId,
      subjectId: opts.subjectId,
      lectureId: opts.lectureId,
      altLectureId: opts.altLectureId,
      scheduleId: opts.scheduleId,
    });
    if (opts.excludeSourceId) {
      query.set('exclude', opts.excludeSourceId);
      query.set('format', 'hls');
    }

    const endpoint = `${cfg.pwMarcoOrigin}/api/primary-stream?${query.toString()}`;
    if (isCircuitOpen(endpoint)) return null;

    try {
      const resp = await fetchWithRetry(endpoint, {
        timeoutMs: 5500,
        retries: 1,
        headers: {
          'User-Agent': opts.userAgent || cfg.userAgent,
          Accept: 'application/json',
          Origin: cfg.pwMarcoOrigin,
          Referer: `${cfg.pwMarcoOrigin}/watch`,
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Dest': 'empty',
          ...(this.pwMarcoSvsToken ? { Cookie: `_svs=${this.pwMarcoSvsToken}` } : {}),
        },
      });
      this.captureSvsFromResponse(resp.headers);
      if (!resp.ok) {
        if (resp.status >= 500 && !opts.excludeSourceId) recordCircuitFailure(endpoint, `HTTP ${resp.status}`);
        return null;
      }
      const rawText = await resp.text();
      if (!rawText.trim() || rawText.trimStart().startsWith('<')) return null;
      const rawJson = JSON.parse(rawText) as Record<string, unknown>;
      const decoded =
        typeof rawJson.n === 'string' && typeof rawJson.i === 'string' && typeof rawJson.d === 'string'
          ? decryptPwMarcoEnvelope(rawJson, cfg.pwMarcoEnvSalt)
          : rawJson;

      if (!decoded || decoded.success !== true) return null;
      recordCircuitSuccess(endpoint);

      const resolveUri = (cand: unknown): string | null => {
        if (typeof cand !== 'string' || !cand.trim()) return null;
        const c = cand.trim();
        if (c.startsWith('/api/v/')) {
          const abs = `${cfg.pwMarcoOrigin}${c}`;
          return validateExternalHttpUrl(abs) ? abs : null;
        }
        return validateExternalHttpUrl(c) ? c : null;
      };

      const hlsUrl = resolveUri(decoded.src);
      const dashUrl = resolveUri(decoded.dash);

      let manifestUrl = '';
      let kind: 'hls' | 'dash' = 'hls';
      if (hlsUrl && !/\.mpd(\?|$)/i.test(hlsUrl)) {
        manifestUrl = hlsUrl;
        kind = 'hls';
      } else if (dashUrl) {
        manifestUrl = dashUrl;
        kind = 'dash';
      } else if (hlsUrl) {
        manifestUrl = hlsUrl;
        kind = /\.mpd(\?|$)/i.test(hlsUrl) ? 'dash' : 'hls';
      }
      if (!manifestUrl) return null;

      let clearKeys: Record<string, string> | undefined;
      if (kind === 'dash' && decoded.clearKeys && typeof decoded.clearKeys === 'object') {
        const entries = Object.entries(decoded.clearKeys as Record<string, unknown>).filter(
          ([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim(),
        );
        if (entries.length > 0) {
          clearKeys = Object.fromEntries(entries.map(([k, v]) => [k.trim(), String(v).trim()]));
        }
      }

      return {
        manifestUrl,
        kind,
        clearKeys,
        sourceId: typeof decoded.sourceId === 'string' ? decoded.sourceId.trim() : undefined,
      };
    } catch (err) {
      recordCircuitFailure(endpoint, err instanceof Error ? err.message : 'pwmarco error');
      return null;
    }
  }

  public async resolveVideoStream(opts: {
    batchId: string;
    subjectId?: string;
    scheduleId: string;
    lectureId?: string;
    videoUrl?: string;
    videoType?: string;
    title?: string;
    poster?: string;
    duration?: string;
    fresh?: boolean;
    inspectQualities?: boolean;
    userAgent?: string;
  }): Promise<PwVideoStreamResult> {
    const batchId = sanitizeIdentifier(opts.batchId);
    const subjectId = sanitizeIdentifier(opts.subjectId || '');
    const scheduleId = sanitizeIdentifier(opts.scheduleId || opts.lectureId || '');
    const lectureId = sanitizeIdentifier(opts.lectureId || opts.scheduleId || '');

    if (!batchId || !scheduleId) {
      return { ok: false, error: 'batchId and scheduleId (or lectureId) are required.' };
    }

    const cacheKey = `${batchId}::${subjectId}::${scheduleId}::${lectureId}`;
    if (!opts.fresh) {
      const cached = this.streamCache.get(cacheKey);
      if (cached) return cached;
    }

    return this.deduplicate(`stream:${cacheKey}:${opts.fresh ? 'fresh' : 'cached'}`, async () => {
      const cfg = getPwServiceConfig();
      const ua = opts.userAgent || cfg.userAgent;
      const effectiveBatchId = subjectId
        ? await this.resolveEffectiveBatchId(batchId, subjectId)
        : batchId;

      let manifestUrl = '';
      let kind: 'hls' | 'dash' | 'mp4' | 'youtube' = 'hls';
      let clearKeys: Record<string, string> | null = null;
      let licenseUrl: string | null = null;
      let licenseToken: string | null = null;
      let refererHint: string | null = null;
      let extraQuery: string | null = null;
      let studyRatnaCorsDirect: boolean | null = null;
      let provider = '';
      let sourceId: string | undefined;
      let title = opts.title || '';
      let poster = opts.poster ? toCloudfrontUrl(opts.poster) : '';
      let duration = opts.duration || '';
      let drmProtected = false;

      // 1. Direct YouTube lecture
      if (opts.videoType?.toLowerCase() === 'youtube' && opts.videoUrl && validateExternalHttpUrl(opts.videoUrl)) {
        manifestUrl = opts.videoUrl;
        kind = 'youtube';
        provider = 'youtube';
      }

      // 2. Server env-configured authorized PW Video API (highest priority when configured)
      if (!manifestUrl && cfg.pwVideoApiUrl) {
        const validEndpoint = validateExternalHttpUrl(cfg.pwVideoApiUrl);
        if (validEndpoint) {
          try {
            const headers: Record<string, string> = {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'User-Agent': ua,
            };
            if (cfg.pwVideoApiKey) {
              headers.Authorization = `Bearer ${cfg.pwVideoApiKey}`;
              headers['x-api-key'] = cfg.pwVideoApiKey;
            }
            const resp = await fetchWithRetry(validEndpoint.toString(), {
              method: 'POST',
              timeoutMs: 6000,
              retries: 1,
              headers,
              body: JSON.stringify({
                batchId: effectiveBatchId,
                batch_id: effectiveBatchId,
                subjectId,
                subject_id: subjectId,
                scheduleId,
                schedule_id: scheduleId,
                videoId: lectureId,
                video_id: lectureId,
                fresh: Boolean(opts.fresh),
              }),
            });
            if (resp.ok) {
              const json = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
              const inner = (json?.data && typeof json.data === 'object' ? json.data : json) as Record<string, unknown> | null;
              const found = String(
                inner?.manifestUrl || inner?.hls_url || inner?.videoUrl || inner?.video_url || inner?.url || '',
              ).trim();
              if (found && validateExternalHttpUrl(found)) {
                manifestUrl = found;
                provider = 'custom-pw-video-api';
                kind = /\.m3u8(\?|$)/i.test(found)
                  ? 'hls'
                  : /\.mpd(\?|$)/i.test(found)
                    ? 'dash'
                    : /\.mp4(\?|$)/i.test(found)
                      ? 'mp4'
                      : 'hls';
                if (inner?.clearKeys && typeof inner.clearKeys === 'object') {
                  clearKeys = inner.clearKeys as Record<string, string>;
                }
                if (typeof inner?.licenseUrl === 'string') licenseUrl = inner.licenseUrl;
              }
            }
          } catch (err) {
            pwLog('warn', 'custom_video_api_error', {
              error: err instanceof Error ? err.message : 'fetch error',
            });
          }
        }
      }

      if (!manifestUrl && !cfg.pwVideoApiUrl && pwRatnaService.isConnected()) {
        const prRes = await pwRatnaService
          .resolveStream({
            batchId: effectiveBatchId,
            subjectId,
            scheduleId,
            extraScheduleIds: lectureId && lectureId !== scheduleId ? [lectureId] : undefined,
            fresh: Boolean(opts.fresh),
            userAgent: ua,
          })
          .catch(() => null);
        if (prRes?.ok && prRes.manifestUrl) {
          manifestUrl = prRes.manifestUrl;
          kind = prRes.kind;
          clearKeys = prRes.clearKeys;
          licenseUrl = prRes.licenseUrl;
          licenseToken = prRes.licenseToken;
          studyRatnaCorsDirect = prRes.corsDirectAllowed;
          refererHint = prRes.refererHint;
          provider = 'pwratna';
        }
      }

      if (!manifestUrl && !cfg.pwVideoApiUrl) {
        const srRes = await studyRatnaService
          .resolveVideo({
            batchId: effectiveBatchId,
            subjectId,
            videoId: scheduleId,
            videoKey: lectureId || scheduleId,
            videoUrl: opts.videoUrl,
            videoType: opts.videoType || 'pw',
            title: opts.title,
            poster: opts.poster,
            fresh: Boolean(opts.fresh),
            userAgent: ua,
          })
          .catch(() => null);
        if (srRes?.ok && srRes.manifestUrl) {
          manifestUrl = srRes.manifestUrl;
          kind = srRes.kind;
          clearKeys = srRes.clearKeys;
          licenseUrl = srRes.licenseUrl;
          licenseToken = srRes.licenseToken;
          studyRatnaCorsDirect = srRes.corsDirectAllowed;
          refererHint = srRes.refererHint;
          provider = 'studyratna';
        }
      }

      // 3. Parallel metadata fetch + fallback stream resolution (PW-MARCO)
      const [pwmRes, schedDetails] = await Promise.all([
        !manifestUrl
          ? (async () => {
              const prevSourceId = opts.fresh ? this.pwMarcoLastSourceByKey.get(cacheKey) : undefined;
              const firstTry = await this.resolveFromPwMarco({
                batchId: effectiveBatchId,
                subjectId,
                scheduleId,
                lectureId,
                altLectureId: scheduleId,
                excludeSourceId: prevSourceId,
                userAgent: ua,
              });
              if (firstTry?.manifestUrl) return firstTry;
              // If lecture only has a single upstream source, re-fetch a fresh signed URL without excluding it
              if (prevSourceId) {
                return this.resolveFromPwMarco({
                  batchId: effectiveBatchId,
                  subjectId,
                  scheduleId,
                  lectureId,
                  altLectureId: scheduleId,
                  userAgent: ua,
                });
              }
              return null;
            })()
          : Promise.resolve(null),
        subjectId
          ? this.getLectureDetails(effectiveBatchId, subjectId, scheduleId).catch(() => null)
          : Promise.resolve(null),
      ]);

      // Extract lecture metadata from schedule details
      const sd = schedDetails?.data as Record<string, unknown> | undefined;
      const vd = (sd?.videoDetails && typeof sd.videoDetails === 'object'
        ? sd.videoDetails
        : {}) as Record<string, unknown>;
      if (!title) title = String(vd.name || sd?.topic || '').trim();
      if (!poster && typeof vd.image === 'string' && vd.image.trim()) poster = toCloudfrontUrl(vd.image);
      if (!duration && typeof vd.duration === 'string') duration = vd.duration.trim();
      drmProtected = Boolean(vd.drmProtected || sd?.isDrmEnabled);

      if (!manifestUrl && pwmRes?.manifestUrl) {
        manifestUrl = pwmRes.manifestUrl;
        kind = pwmRes.kind;
        clearKeys = pwmRes.clearKeys || null;
        sourceId = pwmRes.sourceId;
        provider = 'pw-stream-primary';
        if (sourceId) {
          if (this.pwMarcoLastSourceByKey.size >= 400) {
            const first = this.pwMarcoLastSourceByKey.keys().next().value;
            if (first) this.pwMarcoLastSourceByKey.delete(first);
          }
          this.pwMarcoLastSourceByKey.set(cacheKey, sourceId);
        }
      }

      // 4. Fallback to direct non-DRM URL from schedule details (or RolexCoderz PWx schedule details)
      if (!manifestUrl && sd) {
        const cand = [vd.hls_url, sd.newCdnLink, vd.videoUrl, vd.embedCode, sd.url]
          .find((v) => typeof v === 'string' && validateExternalHttpUrl(v.trim()));
        if (typeof cand === 'string' && (!drmProtected || /\.m3u8(\?|$)/i.test(cand) || /youtu\.?be/i.test(cand))) {
          manifestUrl = cand.trim();
          provider = 'pw-schedule-direct';
          kind = /youtu\.?be/i.test(manifestUrl)
            ? 'youtube'
            : /\.m3u8(\?|$)/i.test(manifestUrl)
              ? 'hls'
              : /\.mpd(\?|$)/i.test(manifestUrl)
                ? 'dash'
                : 'mp4';
        }
      }

      if (!manifestUrl) {
        return {
          ok: false,
          metadata: {
            batchId,
            effectiveBatchId,
            subjectId: subjectId || undefined,
            scheduleId,
            lectureId,
            title: title || undefined,
            poster: poster || undefined,
            duration: duration || undefined,
            drmProtected,
          },
          error: 'No active authorized playback URL returned for this lecture. Try refreshing or check PW_AUTH_TOKEN / PW_VIDEO_API_URL.',
        };
      }

      // Inspect manifest for playability + quality ladder (fast, non-blocking fallback)
      let qualities: PwVideoQuality[] = [];
      let corsDirectAllowed =
        studyRatnaCorsDirect !== null ? studyRatnaCorsDirect : kind === 'youtube';
      const isPwMarco = manifestUrl.startsWith(cfg.pwMarcoOrigin);
      const effectiveReferer = isPwMarco
        ? `${cfg.pwMarcoOrigin}/watch`
        : refererHint || `${cfg.rolexComBaseUrl}/`;

      if (kind !== 'youtube' && opts.inspectQualities !== false) {
        let effectiveOrigin = cfg.rolexComBaseUrl;
        try {
          effectiveOrigin = isPwMarco ? cfg.pwMarcoOrigin : new URL(effectiveReferer).origin;
        } catch {
          effectiveOrigin = cfg.rolexComBaseUrl;
        }
        try {
          const sniffResp = await fetchWithRetry(manifestUrl, {
            timeoutMs: 3500,
            retries: 0,
            headers: {
              'User-Agent': ua,
              Origin: effectiveOrigin,
              Referer: effectiveReferer,
              ...(isPwMarco && this.pwMarcoSvsToken ? { Cookie: `_svs=${this.pwMarcoSvsToken}` } : {}),
            },
          });
          this.captureSvsFromResponse(sniffResp.headers);

          if (sniffResp.status === 401 || sniffResp.status === 403 || sniffResp.status === 404 || sniffResp.status === 410) {
            return {
              ok: false,
              error: `Resolved media URL was rejected or expired (HTTP ${sniffResp.status}). Retry with fresh=1.`,
            };
          }

          const acao = (sniffResp.headers.get('access-control-allow-origin') || '').trim();
          if (acao === '*' && !isPwMarco) corsDirectAllowed = true;

          const bodySample = (await sniffResp.text().catch(() => '')).slice(0, 64_000);
          if (/<Code>\s*(?:MissingKey|AccessDenied|ExpiredToken|InvalidKey)\s*<\/Code>/i.test(bodySample)) {
            return {
              ok: false,
              error: 'Signed media URL expired or access denied. Retry with fresh=1.',
            };
          }
          if (/<ContentProtection\b/i.test(bodySample) && !clearKeys && !licenseUrl) {
            return {
              ok: false,
              error: 'Stream is DRM-protected and requires authorized license keys.',
            };
          }

          if (bodySample.trimStart().startsWith('#EXTM3U')) kind = 'hls';
          else if (bodySample.includes('<MPD')) kind = 'dash';

          qualities = parseQualitiesFromManifest(bodySample, manifestUrl);
        } catch {
          // Keep resolved URL even if optional manifest inspection timed out
        }
      }

      const proxiedManifestUrl =
        kind === 'youtube'
          ? manifestUrl
          : `/api/proxy?url=${encodeURIComponent(manifestUrl)}&referer=${encodeURIComponent(effectiveReferer)}`;

      const refreshQs = new URLSearchParams({
        batchId,
        scheduleId,
        ...(subjectId ? { subjectId } : {}),
        ...(lectureId && lectureId !== scheduleId ? { lectureId } : {}),
        fresh: '1',
      });

      const expiresAt = Date.now() + 14 * 60 * 1000;
      const result: PwVideoStreamResult = {
        ok: true,
        provider,
        kind,
        manifestUrl,
        proxiedManifestUrl,
        clearKeys,
        licenseUrl,
        licenseToken,
        corsDirectAllowed,
        extraQuery,
        refererHint: effectiveReferer,
        qualities,
        ...(sourceId ? { sourceId } : {}),
        metadata: {
          batchId,
          effectiveBatchId,
          ...(subjectId ? { subjectId } : {}),
          scheduleId,
          lectureId,
          ...(title ? { title } : {}),
          ...(poster ? { poster } : {}),
          ...(duration ? { duration } : {}),
          drmProtected,
        },
        expiresAt,
        refreshed: Boolean(opts.fresh),
        refreshUrl: `/api/pw/video/stream?${refreshQs.toString()}`,
      };

      this.streamCache.set(cacheKey, result, 14 * 60 * 1000, 14 * 60 * 1000);
      return result;
    });
  }

  // --------------------------------------------------------------------------
  // 12. Diagnostics & Status (Never exposes raw tokens or credentials!)
  // --------------------------------------------------------------------------

  public getStatus() {
    const cfg = getPwServiceConfig();
    return {
      ok: true,
      timestamp: new Date().toISOString(),
      upstreams: {
        studyRatna: getStudyRatnaOrigin(),
        studyRatnaHealth: studyRatnaService.getStatus(),
        rolexIn: cfg.rolexInBaseUrl,
        rolexCom: cfg.rolexComBaseUrl,
        samfygros: cfg.samfygrosOrigin,
        pwMarco: cfg.pwMarcoOrigin,
        penpencil: cfg.penpencilBaseUrl,
        customVideoApiConfigured: Boolean(cfg.pwVideoApiUrl),
      },
      auth: {
        hasPwAuthToken: Boolean(cfg.pwAuthToken || this.pwRuntimeToken?.accessToken),
        hasPwRefreshToken: Boolean(cfg.pwRefreshToken || this.pwRuntimeToken?.refreshToken),
        hasSamfygrosToken: Boolean(this.samfygrosToken?.token),
        samfygrosTokenExpiresAt: this.samfygrosToken?.expiresAt || 0,
        hasPwMarcoSession: Boolean(this.pwMarcoSvsToken),
      },
      catalog: {
        loaded: Boolean(this.catalogCache),
        source: this.catalogCache?.source || null,
        totalBatches: this.catalogCache?.items.length || 0,
        examsCount: this.catalogCache?.exams.length || 0,
        generatedAt: this.catalogCache?.generatedAt || null,
        fetchedAt: this.catalogCache?.fetchedAt || 0,
      },
      cache: {
        apiEntries: this.apiCache.size,
        apiHits: this.apiCache.hits,
        apiMisses: this.apiCache.misses,
        streamEntries: this.streamCache.size,
        streamHits: this.streamCache.hits,
        streamMisses: this.streamCache.misses,
        savedPdfsBatchesCached: this.savedPdfsCache.size,
      },
      circuits: getCircuitStatuses(),
    };
  }

  public clearCaches(): void {
    this.apiCache.clear();
    this.streamCache.clear();
    this.savedPdfsCache.clear();
  }
}

export const pwApiService = new PwApiService();
