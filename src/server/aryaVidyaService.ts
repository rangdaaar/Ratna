import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AryaVidyaResolvedStream {
  ok: boolean;
  provider: 'aryavidya';
  kind: 'hls' | 'dash' | 'mp4' | 'youtube';
  manifestUrl: string;
  clearKeys: Record<string, string> | null;
  licenseUrl: string | null;
  licenseToken: string | null;
  corsDirectAllowed: boolean;
  refererHint: string;
  playUrl: string;
  title?: string;
  poster?: string;
  latencyMs?: number;
  cached?: boolean;
  error?: string;
}

export interface AryaVidyaResolveOptions {
  batchId?: string;
  subjectId?: string;
  subjectObjId?: string;
  subjectSlug?: string;
  topicId?: string;
  topicSlug?: string;
  videoId?: string;
  videoKey?: string;
  videoUrl?: string;
  videoType?: string;
  urlType?: string;
  playType?: string;
  title?: string;
  poster?: string;
  rawPlayUrl?: string;
  fresh?: boolean;
  userAgent?: string;
  onLog?: (msg: string) => void;
}

export interface AryaVidyaParsedUrl {
  batchId: string;
  subjectId: string;
  subjectObjId: string;
  subjectSlug: string;
  topicId: string;
  topicSlug: string;
  videoId: string;
  videoKey: string;
  videoUrl: string;
  videoType: string;
  urlType: string;
  playType: string;
  title: string;
  poster: string;
}

interface AryaVidyaSession {
  phpsessid: string;
  secChk: string;
  cookieHeader: string;
  fetchedAt: number;
  expiresAt: number;
}

interface CacheRecord {
  result: AryaVidyaResolvedStream;
  expiresAt: number;
}

interface PersistedConfig {
  enabled: boolean;
  updatedAt: number;
}

export const ARYAVIDYA_ORIGIN = 'https://stream.aryavidya.cc';
export const ARYAVIDYA_HOST = 'stream.aryavidya.cc';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SESSION_TTL_MS = 48 * 60 * 1000;
const STREAM_CACHE_TTL_MS = 14 * 60 * 1000;
const LIVE_CACHE_TTL_MS = 45 * 1000;
const MAX_CACHE_ENTRIES = 180;
const CIRCUIT_FAIL_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 20 * 1000;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_PERSIST_PATH = path.resolve(DATA_DIR, 'aryavidya-config.json');

const SAMPLE_DIAGNOSTIC_OPTS: AryaVidyaResolveOptions = {
  batchId: '698de475543bcb25f95449b8',
  subjectId: '69d39a1b04de6061ebb9dee3',
  subjectObjId: '69d39a1b04de6061ebb9dee3',
  subjectSlug: 'science-by-akshay-sir-017738',
  topicId: '69ef6ff1f17f7efe291971bd',
  topicSlug: 'describing-motion-around-us-450021',
  videoId: '69fcd42995939b24db89b1ef',
  videoType: 'pw',
  urlType: 'penpencilvdo',
  playType: 'Lecture',
  title: 'Describing Motion Around Us 04 : Equations Of Motion Practice Class',
  poster: 'https://static.pw.live/5eb393ee95fab7468a79d189/ADMIN/15a0e3d4-fdcb-485f-9b08-060094cd6edc.png',
};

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

function validateExternalHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isAryaVidyaHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  return lower === 'aryavidya.cc' || lower.endsWith('.aryavidya.cc');
}

export function parseAryaVidyaPlayUrl(rawUrl: string): AryaVidyaParsedUrl | null {
  const parsed = validateExternalHttpUrl(rawUrl);
  if (!parsed || !isAryaVidyaHost(parsed.hostname)) return null;
  const sp = parsed.searchParams;
  const videoId = (sp.get('video_id') || sp.get('videoId') || '').trim();
  const batchId = (sp.get('batch_id') || sp.get('batchId') || '').trim();
  const subjectId = (sp.get('subject_id') || sp.get('subjectId') || '').trim();
  const subjectObjId = (sp.get('subject_id_original') || subjectId || '').trim();
  if (!videoId && !batchId && !(sp.get('video_url') || '').trim()) return null;
  return {
    batchId,
    subjectId,
    subjectObjId,
    subjectSlug: (sp.get('subject_slug') || '').trim(),
    topicId: (sp.get('topic_id') || '').trim(),
    topicSlug: (sp.get('topic_slug') || '').trim(),
    videoId,
    videoKey: (sp.get('video_key') || videoId || '').trim(),
    videoUrl: (sp.get('video_url') || '').trim(),
    videoType: (sp.get('video_type') || 'pw').trim(),
    urlType: (sp.get('urlType') || 'penpencilvdo').trim(),
    playType: (sp.get('play_type') || 'Lecture').trim(),
    title: (sp.get('title') || '').trim(),
    poster: (sp.get('poster') || '').trim(),
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function extractHiddenInput(html: string, id: string): string {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m1 = new RegExp(`id=["']${escaped}["'][^>]*value=["']([^"']*)["']`, 'i').exec(html);
  if (m1?.[1] !== undefined) return m1[1];
  const m2 = new RegExp(`value=["']([^"']*)["'][^>]*id=["']${escaped}["']`, 'i').exec(html);
  return m2?.[1] ?? '';
}

function extractSetCookies(headers: Headers): Record<string, string> {
  const jar: Record<string, string> = {};
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of list) {
    const first = raw.split(';')[0]?.trim() || '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (val && val !== 'deleted') {
      jar[name] = val;
    }
  }
  return jar;
}

function solveDomCookieChallenge(html: string): string {
  if (!html.includes('_p') || !html.includes('getElementById')) return '';
  const spans: Record<string, string> = {};
  const spanRegex =
    /<span\s+id=['"]([^'"]+)['"](?:\s+data-[^=]+=['"]([^'"]*)['"])?[^>]*>([^<]*)<\/span>/gi;
  for (const match of html.matchAll(spanRegex)) {
    spans[match[1]] = match[2] !== undefined && match[2] !== '' ? match[2] : (match[3] ?? '');
  }
  const parts: string[] = [];
  const pushRegex =
    /_p(?:\.push\(|\[_p\.length\]\s*=\s*)document\.getElementById\(['"]([^'"]+)['"]\)\.(?:innerHTML|getAttribute\(['"]([^'"]+)['"]\))/g;
  for (const match of html.matchAll(pushRegex)) {
    const val = spans[match[1]];
    if (typeof val === 'string') {
      parts.push(val);
    }
  }
  const joined = parts.join('');
  return /^[a-zA-Z0-9_-]{8,128}$/.test(joined) ? joined : '';
}

interface PowSpec {
  algo: 'sha256' | 'sha1' | 'sha512' | 'md5';
  doubleNonce: boolean;
  toHex: boolean;
  reverseNonce: boolean;
  base64Nonce: boolean;
  order: 'seed_first' | 'nonce_first';
  separator: string;
  doubleHash: boolean;
}

function parseSysXFuncSpec(base64Spec: string): PowSpec {
  const fallback: PowSpec = {
    algo: 'sha1',
    doubleNonce: false,
    toHex: false,
    reverseNonce: false,
    base64Nonce: false,
    order: 'seed_first',
    separator: '',
    doubleHash: false,
  };
  if (!base64Spec) return fallback;
  let src = '';
  try {
    src = Buffer.from(base64Spec, 'base64').toString('utf8');
  } catch {
    return fallback;
  }
  let algo: PowSpec['algo'] = 'sha1';
  if (/CryptoJS\.SHA256\b/i.test(src)) algo = 'sha256';
  else if (/CryptoJS\.SHA512\b/i.test(src)) algo = 'sha512';
  else if (/CryptoJS\.MD5\b/i.test(src)) algo = 'md5';
  else if (/CryptoJS\.SHA1\b/i.test(src)) algo = 'sha1';

  const doubleNonce = /\*\s*2\b/.test(src);
  const toHex = /\.toString\s*\(\s*16\s*\)/i.test(src);
  const reverseNonce = /\.reverse\s*\(\s*\)/i.test(src);
  const base64Nonce = /\bbtoa\s*\(/i.test(src);

  let order: PowSpec['order'] = 'seed_first';
  let separator = '';
  const concatMatch =
    /(?:hashInput|input|str)\s*=\s*([a-zA-Z0-9_]+)\s*\+\s*(?:['"]([^'"]*)['"]\s*\+\s*)?([a-zA-Z0-9_]+)/.exec(
      src,
    );
  if (concatMatch) {
    if (concatMatch[1].toLowerCase().includes('nonce')) {
      order = 'nonce_first';
    }
    separator = concatMatch[2] || '';
  }
  const hashCalls = (src.match(/CryptoJS\.(?:SHA1|SHA256|SHA512|MD5)\b/gi) || []).length;
  return {
    algo,
    doubleNonce,
    toHex,
    reverseNonce,
    base64Nonce,
    order,
    separator,
    doubleHash: hashCalls >= 2,
  };
}

function solveProofOfWork(fullSeed: string, prefix: string, sysXFuncBase64: string): number {
  const targetPrefix = (prefix || '0000').toLowerCase();
  const spec = parseSysXFuncSpec(sysXFuncBase64);
  const maxIter = 400_000;
  for (let nonce = 0; nonce < maxIter; nonce += 1) {
    const numVal = spec.doubleNonce ? nonce * 2 : nonce;
    let mutated = spec.toHex ? numVal.toString(16) : String(numVal);
    if (spec.reverseNonce) mutated = mutated.split('').reverse().join('');
    if (spec.base64Nonce) mutated = Buffer.from(mutated, 'utf8').toString('base64');

    const input =
      spec.order === 'nonce_first'
        ? `${mutated}${spec.separator}${fullSeed}`
        : `${fullSeed}${spec.separator}${mutated}`;

    let digest = crypto.createHash(spec.algo).update(input, 'utf8').digest('hex');
    if (spec.doubleHash) {
      digest = crypto.createHash(spec.algo).update(digest, 'utf8').digest('hex');
    }
    if (digest.startsWith(targetPrefix)) {
      return nonce;
    }
  }
  return 0;
}

function decryptPayload(encBase64: string, vStamp: number, secChkCookie: string): string | null {
  if (!encBase64 || !secChkCookie) return null;
  try {
    const key = crypto
      .createHash('sha256')
      .update(`${vStamp}${secChkCookie}pw_secure_resp`, 'utf8')
      .digest();
    const iv = crypto
      .createHash('md5')
      .update(`${secChkCookie}${vStamp}pw_secure_iv`, 'utf8')
      .digest();
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const buf = Buffer.from(encBase64, 'base64');
    return Buffer.concat([decipher.update(buf), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function normalizeClearKeyHex(raw: string): string {
  const trimmed = raw.trim().replace(/-/g, '');
  if (!trimmed) return '';
  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) return trimmed.toLowerCase();
  try {
    const normalizedB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const pad = '==='.slice((normalizedB64.length + 3) % 4);
    const bytes = Buffer.from(normalizedB64 + pad, 'base64');
    if (bytes.length === 16) return bytes.toString('hex').toLowerCase();
  } catch {
    // ignore
  }
  return '';
}

function parseClearKeysFromPayload(data: Record<string, unknown>): Record<string, string> | null {
  const result: Record<string, string> = {};
  if (data.clearKeys && typeof data.clearKeys === 'object' && !Array.isArray(data.clearKeys)) {
    for (const [k, v] of Object.entries(data.clearKeys as Record<string, unknown>)) {
      const kid = normalizeClearKeyHex(String(k));
      const key = normalizeClearKeyHex(String(v));
      if (kid && key) result[kid] = key;
    }
  }
  const kidCandidates = [data.key_id, data.signed_key_id, data.kid];
  const keyCandidates = [data.key_value, data.signed_key, data.key];
  for (let i = 0; i < kidCandidates.length; i += 1) {
    const rawKid = typeof kidCandidates[i] === 'string' ? (kidCandidates[i] as string) : '';
    const rawKey = typeof keyCandidates[i] === 'string' ? (keyCandidates[i] as string) : '';
    const kid = normalizeClearKeyHex(rawKid);
    const key = normalizeClearKeyHex(rawKey);
    if (kid && key) result[kid] = key;
  }
  return Object.keys(result).length > 0 ? result : null;
}

function detectStreamKind(manifestUrl: string): 'hls' | 'dash' | 'mp4' | 'youtube' {
  const lower = manifestUrl.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be') || lower.includes('youtube-nocookie.com')) {
    return 'youtube';
  }
  if (lower.includes('.mpd')) return 'dash';
  if (lower.includes('.mp4') || lower.includes('.webm')) return 'mp4';
  return 'hls';
}

function inferCorsDirect(manifestUrl: string, kind: 'hls' | 'dash' | 'mp4' | 'youtube'): boolean {
  if (kind === 'youtube') return true;
  const parsed = validateExternalHttpUrl(manifestUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host.includes('testwave.cc') ||
    host.includes('pwmarco.xyz') ||
    host.endsWith('.de5.net') ||
    host.endsWith('.cloudfront.net') ||
    host.includes('samfygros.com') ||
    host.includes('studyratna.cc') ||
    host.includes('aryavidya.cc')
  ) {
    return false;
  }
  return (
    kind === 'mp4' ||
    host.endsWith('.streamfiles.eu.org') ||
    host === 'streamfiles.eu.org' ||
    host.endsWith('.fastly.net') ||
    host.endsWith('.akamaized.net') ||
    host.endsWith('.b-cdn.net') ||
    host.endsWith('.r2.dev') ||
    host.endsWith('.workers.dev') ||
    host === 'sec1.pw.live'
  );
}

function sanitizeQueryParam(val: string | undefined, maxLen = 512): string {
  return (val || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

export class AryaVidyaService {
  private enabled = true;
  private session: AryaVidyaSession | null = null;
  private sessionInflight: Promise<AryaVidyaSession | null> | null = null;
  private streamCache = new Map<string, CacheRecord>();
  private inflight = new Map<string, Promise<AryaVidyaResolvedStream | null>>();
  private circuitFailures = 0;
  private circuitOpenUntil = 0;
  private lastError: string | null = null;
  private lastLatencyMs: number | null = null;
  private lastOkAt = 0;

  constructor() {
    this.loadConfig();
  }

  private loadConfig(): void {
    try {
      if (!CONFIG_PERSIST_PATH.startsWith(DATA_DIR + path.sep)) return;
      if (!fs.existsSync(CONFIG_PERSIST_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(CONFIG_PERSIST_PATH, 'utf8')) as Partial<PersistedConfig>;
      if (typeof raw.enabled === 'boolean') {
        this.enabled = raw.enabled;
      }
    } catch {
      // keep default enabled = true
    }
  }

  private saveConfig(): void {
    try {
      if (!CONFIG_PERSIST_PATH.startsWith(DATA_DIR + path.sep)) return;
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const payload: PersistedConfig = { enabled: this.enabled, updatedAt: Date.now() };
      fs.writeFileSync(CONFIG_PERSIST_PATH, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // non-fatal disk write failure
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean): void {
    this.enabled = Boolean(next);
    if (!this.enabled) {
      this.circuitFailures = 0;
      this.circuitOpenUntil = 0;
    }
    this.saveConfig();
  }

  public isCircuitOpen(): boolean {
    if (this.circuitOpenUntil <= 0) return false;
    if (Date.now() >= this.circuitOpenUntil) {
      this.circuitOpenUntil = 0;
      this.circuitFailures = 0;
      return false;
    }
    return true;
  }

  public isReadyForFastPath(): boolean {
    return this.enabled && !this.isCircuitOpen();
  }

  private recordSuccess(latencyMs?: number): void {
    this.circuitFailures = 0;
    this.circuitOpenUntil = 0;
    this.lastError = null;
    this.lastOkAt = Date.now();
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
      this.lastLatencyMs = Math.max(0, Math.round(latencyMs));
    }
  }

  private recordFailure(message: string): void {
    this.lastError = message;
    this.circuitFailures += 1;
    if (this.circuitFailures >= CIRCUIT_FAIL_THRESHOLD) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    }
  }

  public buildPlayUrl(opts: AryaVidyaResolveOptions): string {
    if (opts.rawPlayUrl) {
      const parsed = validateExternalHttpUrl(opts.rawPlayUrl);
      if (parsed && isAryaVidyaHost(parsed.hostname)) {
        const clean = new URL('/play.php', ARYAVIDYA_ORIGIN);
        parsed.searchParams.forEach((v, k) => {
          clean.searchParams.set(k, sanitizeQueryParam(v, 1024));
        });
        return clean.toString();
      }
    }
    const url = new URL('/play.php', ARYAVIDYA_ORIGIN);
    const videoId = sanitizeQueryParam(opts.videoId || opts.videoKey, 128);
    const videoKey = sanitizeQueryParam(opts.videoKey || opts.videoId, 128);
    const batchId = sanitizeQueryParam(opts.batchId, 128);
    const subjectId = sanitizeQueryParam(opts.subjectId || opts.subjectObjId, 128);
    const subjectOrig = sanitizeQueryParam(opts.subjectObjId || opts.subjectId, 128);
    url.searchParams.set('video_url', sanitizeQueryParam(opts.videoUrl, 1024));
    if (opts.title) url.searchParams.set('title', sanitizeQueryParam(opts.title, 320));
    if (opts.poster && validateExternalHttpUrl(opts.poster)) {
      url.searchParams.set('poster', opts.poster.trim());
    }
    if (videoId) url.searchParams.set('video_id', videoId);
    if (videoKey) url.searchParams.set('video_key', videoKey);
    if (batchId) url.searchParams.set('batch_id', batchId);
    if (subjectId) url.searchParams.set('subject_id', subjectId);
    url.searchParams.set('video_type', sanitizeQueryParam(opts.videoType || 'pw', 32));
    if (subjectOrig) url.searchParams.set('subject_id_original', subjectOrig);
    if (opts.topicId) url.searchParams.set('topic_id', sanitizeQueryParam(opts.topicId, 128));
    if (opts.subjectSlug) url.searchParams.set('subject_slug', sanitizeQueryParam(opts.subjectSlug, 160));
    if (opts.topicSlug) url.searchParams.set('topic_slug', sanitizeQueryParam(opts.topicSlug, 160));
    url.searchParams.set('urlType', sanitizeQueryParam(opts.urlType || 'penpencilvdo', 64));
    if (opts.playType) url.searchParams.set('play_type', sanitizeQueryParam(opts.playType, 32));
    return url.toString();
  }

  private async acquireSession(playUrl: string, force = false): Promise<AryaVidyaSession | null> {
    if (!force && this.session && this.session.expiresAt > Date.now() && this.session.secChk) {
      return this.session;
    }
    if (!force && this.sessionInflight) {
      return this.sessionInflight;
    }

    const work = (async (): Promise<AryaVidyaSession | null> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const resp = await fetch(playUrl, {
          signal: ctrl.signal,
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: `${ARYAVIDYA_ORIGIN}/`,
          },
        });
        clearTimeout(timer);
        if (!resp.ok) {
          this.recordFailure(`Challenge page HTTP ${resp.status}`);
          return null;
        }
        const cookies = extractSetCookies(resp.headers);
        const html = await resp.text();
        const secChk = solveDomCookieChallenge(html);
        if (!secChk) {
          this.lastError = 'Security cookie challenge not recognized';
          return null;
        }
        const phpsessid = cookies.PHPSESSID || this.session?.phpsessid || '';
        const cookieHeader = phpsessid
          ? `PHPSESSID=${phpsessid}; _pw_sec_chk=${secChk}`
          : `_pw_sec_chk=${secChk}`;
        const session: AryaVidyaSession = {
          phpsessid,
          secChk,
          cookieHeader,
          fetchedAt: Date.now(),
          expiresAt: Date.now() + SESSION_TTL_MS,
        };
        this.session = session;
        return session;
      } catch (err) {
        clearTimeout(timer);
        this.lastError = err instanceof Error ? err.message : 'Session challenge failed';
        return null;
      }
    })().finally(() => {
      if (this.sessionInflight === work) this.sessionInflight = null;
    });

    this.sessionInflight = work;
    return work;
  }

  private async fetchPlayPage(
    playUrl: string,
    forceSessionRefresh: boolean,
  ): Promise<{ html: string; session: AryaVidyaSession } | null> {
    let session = await this.acquireSession(playUrl, forceSessionRefresh);
    if (!session) return null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const resp = await fetch(playUrl, {
          signal: ctrl.signal,
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: playUrl,
            Cookie: session.cookieHeader,
          },
        });
        clearTimeout(timer);
        if (!resp.ok) {
          if (attempt === 0 && (resp.status === 403 || resp.status === 429)) {
            session = (await this.acquireSession(playUrl, true)) || session;
            continue;
          }
          return null;
        }
        const html = await resp.text();
        if (html.includes('pw_chk_') && !html.includes('data-jwt-token')) {
          const solved = solveDomCookieChallenge(html);
          if (solved && attempt === 0) {
            const nextCookies = extractSetCookies(resp.headers);
            const phpsessid: string = nextCookies.PHPSESSID || session.phpsessid;
            session = {
              phpsessid,
              secChk: solved,
              cookieHeader: phpsessid
                ? `PHPSESSID=${phpsessid}; _pw_sec_chk=${solved}`
                : `_pw_sec_chk=${solved}`,
              fetchedAt: Date.now(),
              expiresAt: Date.now() + SESSION_TTL_MS,
            };
            this.session = session;
            continue;
          }
          return null;
        }
        return { html, session };
      } catch {
        clearTimeout(timer);
        if (attempt === 0) {
          session = (await this.acquireSession(playUrl, true)) || session;
          continue;
        }
        return null;
      }
    }
    return null;
  }

  private async pollFallbackJob(
    jobId: string,
    vStamp: number,
    secChk: string,
    session: AryaVidyaSession,
  ): Promise<string | null> {
    const endpoint = `${ARYAVIDYA_ORIGIN}/api/e2e-status-proxy.php?job_id=${encodeURIComponent(jobId)}`;
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setTimeout(r, i === 0 ? 450 : 750));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3200);
      try {
        const resp = await fetch(endpoint, {
          signal: ctrl.signal,
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'application/json',
            Referer: `${ARYAVIDYA_ORIGIN}/`,
            Cookie: session.cookieHeader,
          },
        });
        clearTimeout(timer);
        if (!resp.ok) continue;
        const json = (await resp.json().catch(() => null)) as {
          c?: number;
          s?: string;
          e?: number;
          video_url?: string;
        } | null;
        if (!json) continue;
        if (json.video_url && validateExternalHttpUrl(json.video_url)) {
          return json.video_url.trim();
        }
        if (json.c === 1 && typeof json.s === 'string' && json.s.trim()) {
          const decrypted = decryptPayload(json.s.trim(), vStamp, secChk);
          if (decrypted && decrypted.startsWith('http') && validateExternalHttpUrl(decrypted)) {
            return decrypted.trim();
          }
        }
        if (json.e === 1) return null;
      } catch {
        clearTimeout(timer);
      }
    }
    return null;
  }

  public async resolveVideo(opts: AryaVidyaResolveOptions): Promise<AryaVidyaResolvedStream | null> {
    if (!this.enabled && !opts.fresh) return null;
    if (this.isCircuitOpen() && !opts.fresh) return null;

    const startedAt = Date.now();
    const playUrl = this.buildPlayUrl(opts);
    const cacheKey = `${opts.batchId || ''}:${opts.subjectObjId || opts.subjectId || ''}:${opts.videoId || opts.videoKey || ''}:${opts.playType || 'Lecture'}`;

    if (!opts.fresh) {
      const hit = this.streamCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return { ...hit.result, cached: true, latencyMs: Date.now() - startedAt };
      }
      const existing = this.inflight.get(cacheKey);
      if (existing) return existing;
    }

    const work = (async (): Promise<AryaVidyaResolvedStream | null> => {
      try {
        let payload: Record<string, unknown> | null = null;
        let vStamp = 0;
        let activeSession: AryaVidyaSession | null = null;

        for (let attempt = 0; attempt < 2; attempt += 1) {
          const page = await this.fetchPlayPage(playUrl, attempt > 0);
          if (!page) {
            if (attempt === 0) {
              this.session = null;
              continue;
            }
            this.recordFailure('play.php session unavailable');
            return null;
          }

          activeSession = page.session;
          const jwtToken = decodeHtmlEntities(extractHiddenInput(page.html, 'data-jwt-token'));
          const trcId = decodeHtmlEntities(extractHiddenInput(page.html, 'sys-trc-id'));
          const authLvl = decodeHtmlEntities(extractHiddenInput(page.html, 'sys-auth-lvl')) || '0000';
          const sysXFunc = decodeHtmlEntities(extractHiddenInput(page.html, 'sys-x-func'));

          if (!jwtToken || !trcId) {
            if (attempt === 0) {
              this.session = null;
              continue;
            }
            this.lastError = 'Missing challenge parameters on play.php';
            return null;
          }

          const envSig = 'env_1_ok';
          opts.onLog?.('Connecting AryaVidya Primary stream...');
          vStamp = solveProofOfWork(`${trcId}_${envSig}`, authLvl, sysXFunc);

          const apiCtrl = new AbortController();
          const apiTimer = setTimeout(() => apiCtrl.abort(), 5000);
          let apiJson: Record<string, unknown> | null = null;
          try {
            const apiResp = await fetch(`${ARYAVIDYA_ORIGIN}/api/video-url-details.php`, {
              method: 'POST',
              signal: apiCtrl.signal,
              headers: {
                'User-Agent': DEFAULT_UA,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                Origin: ARYAVIDYA_ORIGIN,
                Referer: playUrl,
                Cookie: page.session.cookieHeader,
              },
              body: JSON.stringify({
                token: jwtToken,
                v_stamp: vStamp,
                env_sig: envSig,
              }),
            });
            clearTimeout(apiTimer);
            if (!apiResp.ok) {
              if (attempt === 0 && (apiResp.status === 403 || apiResp.status >= 500)) {
                this.session = null;
                continue;
              }
              this.lastError = `AryaVidya API HTTP ${apiResp.status}`;
              if (apiResp.status === 403 || apiResp.status === 429 || apiResp.status === 503) {
                this.recordFailure(this.lastError);
              }
              return null;
            }
            apiJson = (await apiResp.json().catch(() => null)) as Record<string, unknown> | null;
          } catch (err) {
            clearTimeout(apiTimer);
            if (attempt === 0) {
              this.session = null;
              continue;
            }
            this.lastError = err instanceof Error ? err.message : 'AryaVidya API timeout';
            return null;
          }

          if (!apiJson || apiJson.success === false) {
            if (attempt === 0) {
              this.session = null;
              continue;
            }
            this.lastError = String(apiJson?.error || 'AryaVidya returned empty response');
            return null;
          }

          if (typeof apiJson.enc_payload === 'string' && apiJson.enc_payload.trim()) {
            const plain = decryptPayload(apiJson.enc_payload.trim(), vStamp, page.session.secChk);
            if (!plain) {
              if (attempt === 0) {
                this.session = null;
                continue;
              }
              this.lastError = 'Payload decryption failed';
              return null;
            }
            const parsed = JSON.parse(plain) as unknown;
            if (!parsed || typeof parsed !== 'object') {
              this.lastError = 'Invalid decrypted payload';
              return null;
            }
            payload = parsed as Record<string, unknown>;
          } else {
            payload = apiJson;
          }
          break;
        }

        if (!activeSession || !payload) {
          return null;
        }

        let manifestUrl = String(
          payload.video_url || payload.signed_url || payload.original_url || payload.url || '',
        ).trim();

        if ((!manifestUrl || payload.fallback_polling) && typeof payload.job_id === 'string' && payload.job_id.trim()) {
          const polled = await this.pollFallbackJob(
            payload.job_id.trim(),
            vStamp,
            activeSession.secChk,
            activeSession,
          );
          if (polled) manifestUrl = polled;
        }

        if (!manifestUrl || !validateExternalHttpUrl(manifestUrl)) {
          this.lastError = 'AryaVidya returned no valid stream URL';
          return null;
        }

        const kind = detectStreamKind(manifestUrl);
        const clearKeys = parseClearKeysFromPayload(payload);
        const rawLicenseUrl = typeof payload.license_url === 'string' ? payload.license_url.trim() : '';
        const licenseUrl = rawLicenseUrl && validateExternalHttpUrl(rawLicenseUrl) ? rawLicenseUrl : null;
        const licenseToken =
          typeof payload.license_token === 'string' && payload.license_token.trim()
            ? payload.license_token.trim()
            : null;
        const latencyMs = Date.now() - startedAt;
        const result: AryaVidyaResolvedStream = {
          ok: true,
          provider: 'aryavidya',
          kind,
          manifestUrl,
          clearKeys,
          licenseUrl,
          licenseToken,
          corsDirectAllowed: inferCorsDirect(manifestUrl, kind),
          refererHint: `${ARYAVIDYA_ORIGIN}/`,
          playUrl,
          title: opts.title || (typeof payload.title === 'string' ? payload.title : undefined),
          poster: opts.poster || (typeof payload.poster === 'string' ? payload.poster : undefined),
          latencyMs,
          cached: false,
        };

        this.recordSuccess(latencyMs);
        if (this.streamCache.size >= MAX_CACHE_ENTRIES) {
          const oldest = this.streamCache.keys().next().value;
          if (oldest) this.streamCache.delete(oldest);
        }
        const isLive = (opts.playType || '').toLowerCase() === 'live';
        this.streamCache.set(cacheKey, {
          result,
          expiresAt: Date.now() + (isLive ? LIVE_CACHE_TTL_MS : STREAM_CACHE_TTL_MS),
        });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'AryaVidya resolve error';
        this.lastError = msg;
        if (!/abort|timeout|network|fetch failed/i.test(msg)) {
          this.recordFailure(msg);
        }
        return null;
      }
    })().finally(() => {
      if (this.inflight.get(cacheKey) === work) {
        this.inflight.delete(cacheKey);
      }
    });

    this.inflight.set(cacheKey, work);
    return work;
  }

  public primeSession(): void {
    if (!this.enabled) return;
    const warmUrl = this.buildPlayUrl(SAMPLE_DIAGNOSTIC_OPTS);
    void this.acquireSession(warmUrl, false).catch(() => {});
  }

  public clearCacheAndSession(): void {
    this.session = null;
    this.streamCache.clear();
    this.circuitFailures = 0;
    this.circuitOpenUntil = 0;
    this.lastError = null;
  }

  public async testConnection(): Promise<{
    ok: boolean;
    latencyMs: number;
    kind: string | null;
    host: string | null;
    cached: boolean;
    error: string | null;
  }> {
    const start = Date.now();
    const res = await this.resolveVideo({ ...SAMPLE_DIAGNOSTIC_OPTS, fresh: true });
    const latencyMs = Date.now() - start;
    if (!res?.ok || !res.manifestUrl) {
      return {
        ok: false,
        latencyMs,
        kind: null,
        host: null,
        cached: false,
        error: this.lastError || 'AryaVidya did not return a playable stream',
      };
    }
    let host: string | null = null;
    try {
      host = new URL(res.manifestUrl).hostname;
    } catch {
      host = null;
    }
    return {
      ok: true,
      latencyMs,
      kind: res.kind,
      host,
      cached: Boolean(res.cached),
      error: null,
    };
  }

  public getStatus() {
    return {
      origin: ARYAVIDYA_ORIGIN,
      enabled: this.enabled,
      primaryActive: this.isReadyForFastPath(),
      hasWarmSession: Boolean(this.session && this.session.expiresAt > Date.now()),
      sessionExpiresAt: this.session?.expiresAt ?? 0,
      cachedStreams: this.streamCache.size,
      circuitOpen: this.isCircuitOpen(),
      circuitFailures: this.circuitFailures,
      lastLatencyMs: this.lastLatencyMs,
      lastOkAt: this.lastOkAt,
      lastError: this.lastError,
    };
  }
}

export const aryaVidyaService = new AryaVidyaService();
