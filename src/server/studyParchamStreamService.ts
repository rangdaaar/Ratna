import crypto from 'node:crypto';

const DEFAULT_ORIGIN = 'https://pw.studyparcham.in';
const EDGE_PROXY_ORIGIN =
  (process.env.STUDYPARCHAM_EDGE_PROXY || '').trim().replace(/\/+$/, '') ||
  'https://proxy.studyparcham.in';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const SP_VOD_SECRET =
  (process.env.STUDYPARCHAM_STREAM_SECRET || '').trim() || 'SP_X_NODE_V2_MASTER_2026xuthuxmadman';
const SP_LIVE_SECRET =
  (process.env.STUDYPARCHAM_LIVE_SECRET || '').trim() || 'SP_X_NODE_V2_MASTER_2026xuthuyadav';

const MAX_STREAM_CACHE = 450;
const MAX_LIVE_SESSIONS = 700;

export interface StudyParchamResolveOptions {
  batchId: string;
  subjectId?: string;
  subjectObjId?: string;
  childId: string;
  extraChildIds?: string[];
  videoDetailsId?: string;
  isLive?: boolean;
  startTimeHint?: string;
  fresh?: boolean;
  background?: boolean;
  userAgent?: string;
  onLog?: (msg: string) => void;
}

export interface StudyParchamResolvedStream {
  ok: true;
  provider: 'studyparcham';
  kind: 'hls' | 'dash' | 'mp4';
  manifestUrl: string;
  rawManifestUrl?: string;
  originalManifestUrl?: string;
  originalKind?: 'hls' | 'dash' | 'mp4';
  clearKeys: Record<string, string> | null;
  corsDirectAllowed: boolean;
  refererHint: string;
  extraQuery: string | null;
  expiresAtMs: number | null;
  isLive?: boolean;
}

interface LiveCfSession {
  key: string;
  uuid: string;
  origin: string;
  batchId: string;
  subjectId: string;
  childId: string;
  isLive: boolean;
  startTimeUnix: string | null;
  signedQuery: string;
  expiresAtMs: number;
  updatedAtMs: number;
  customRefresher?: () => Promise<string | null>;
}

interface CachedStreamEntry {
  result: StudyParchamResolvedStream;
  expiresAt: number;
}

function hmacSha256Hex(message: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

function decryptEncryptedPayload(b64: string, secret: string): Record<string, unknown> | null {
  try {
    const buf = Buffer.from(String(b64 || '').trim(), 'base64');
    if (buf.length <= 28) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(buf.length - 16);
    const ciphertext = buf.subarray(12, buf.length - 16);
    const key = crypto.createHash('sha256').update(secret).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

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

export function toStudyParchamEdgeUrl(cfUrl: string): string {
  try {
    const customEdge = (process.env.STUDYPARCHAM_EDGE_PROXY || '').trim().replace(/\/+$/, '');
    if (!customEdge) {
      return unwrapStudyParchamEdgeUrl(cfUrl);
    }
    const u = new URL(unwrapStudyParchamEdgeUrl(cfUrl));
    if (!u.hostname.toLowerCase().includes('cloudfront.net')) return u.toString();
    return `${customEdge}/${u.host}${u.pathname}${u.search}`;
  } catch {
    return cfUrl;
  }
}

export function unwrapStudyParchamEdgeUrl(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    if (u.hostname.toLowerCase() !== 'proxy.studyparcham.in') return urlStr;
    const rawPath = u.pathname.replace(/^\/+/, '');
    if (/^https?:\/\//i.test(rawPath)) {
      return `${rawPath}${u.search}`;
    }
    const slashIdx = rawPath.indexOf('/');
    if (slashIdx > 0) {
      const host = rawPath.slice(0, slashIdx);
      const rest = rawPath.slice(slashIdx);
      if (host.includes('.')) {
        return `https://${host}${rest}${u.search}`;
      }
    }
    return urlStr;
  } catch {
    return urlStr;
  }
}

export function extractCloudFrontUuid(urlStr: string): string {
  try {
    const u = new URL(unwrapStudyParchamEdgeUrl(urlStr));
    if (!u.hostname.toLowerCase().includes('cloudfront.net')) return '';
    const parts = u.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
    for (const seg of parts.slice(0, 3)) {
      if (/^[a-f0-9-]{16,64}$/i.test(seg)) {
        return seg.toLowerCase();
      }
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Computes a stable key for a CloudFront VOD or LIVE stream path (direct or via proxy.studyparcham.in)
 * so `/<uuid>/hls/720/000.ts` and `/out/v1/<liveChannelId>/index_1.m3u8` share the same refreshable session.
 */
export function extractCloudFrontSessionKey(urlStr: string): string {
  const unwrapped = unwrapStudyParchamEdgeUrl(urlStr);
  const uuid = extractCloudFrontUuid(unwrapped);
  if (uuid) return `uuid:${uuid}`;
  try {
    const u = new URL(unwrapped);
    if (!u.hostname.toLowerCase().includes('cloudfront.net')) return '';
    const parts = u.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
    if (parts.length === 0) return '';
    const prefix = parts.slice(0, Math.min(3, Math.max(1, parts.length - 1))).join('/').toLowerCase();
    return prefix ? `cf:${u.hostname.toLowerCase()}/${prefix}` : '';
  } catch {
    return '';
  }
}

function parseCloudFrontPolicyObject(signedQueryOrUrl: string): {
  epochMs: number;
  resourceHost: string;
} {
  try {
    const match = /[?&]Policy=([^&]+)/i.exec(signedQueryOrUrl);
    if (!match || !match[1]) return { epochMs: 0, resourceHost: '' };
    const decodedParam = decodeURIComponent(match[1]);
    const b64 = decodedParam.replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/');
    const jsonStr = Buffer.from(b64, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr) as {
      Statement?: Array<{
        Resource?: string;
        Condition?: { DateLessThan?: { 'AWS:EpochTime'?: number | string } };
      }>;
    };
    const stmt = parsed?.Statement?.[0];
    const epoch = Number(stmt?.Condition?.DateLessThan?.['AWS:EpochTime'] || 0);
    const epochMs = Number.isFinite(epoch) && epoch > 1_600_000_000 ? epoch * 1000 : 0;
    let resourceHost = '';
    if (typeof stmt?.Resource === 'string' && stmt.Resource) {
      const m = /^https?:\/\/([^/?#*]+)/i.exec(stmt.Resource.trim());
      if (m?.[1] && m[1].toLowerCase().includes('cloudfront.net')) {
        resourceHost = m[1].toLowerCase();
      }
    }
    return { epochMs, resourceHost };
  } catch {
    return { epochMs: 0, resourceHost: '' };
  }
}

export function parseCloudFrontPolicyExpiryMs(signedQueryOrUrl: string): number {
  return parseCloudFrontPolicyObject(signedQueryOrUrl).epochMs;
}

export function replaceCloudFrontSignedQuery(
  urlStr: string,
  newSignedQuery: string,
  startTimeUnix?: string | null,
): string {
  try {
    const cleanQ = newSignedQuery.trim().replace(/^[?&]+/, '');
    if (!cleanQ) return urlStr;
    const u = new URL(urlStr);
    const nextParams = new URLSearchParams(cleanQ);
    for (const key of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) {
      u.searchParams.delete(key);
    }
    if (startTimeUnix && !u.searchParams.has('start')) {
      u.searchParams.set('start', startTimeUnix);
    }
    for (const [k, v] of nextParams.entries()) {
      u.searchParams.set(k, v);
    }
    return u.toString();
  } catch {
    return urlStr;
  }
}

function normalizeSignedQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return u.search || '';
    } catch {
      return '';
    }
  }
  const clean = trimmed.replace(/^[?&]+/, '');
  return clean ? `?${clean}` : '';
}

function extractCleanAwsSignatureOnly(rawSigned: string): string {
  const normalized = normalizeSignedQuery(rawSigned);
  if (!normalized) return '';
  const params = new URLSearchParams(normalized.slice(1));
  const out = new URLSearchParams();
  for (const key of ['Policy', 'Signature', 'Key-Pair-Id', 'Expires']) {
    const v = params.get(key);
    if (v) out.set(key, v);
  }
  const s = out.toString();
  return s ? `?${s}` : normalized;
}

function appendSignedQuery(baseUrl: string, signedQuery: string, startTimeUnix?: string | null): string {
  const cleanBase = baseUrl.trim();
  const cleanQ = normalizeSignedQuery(signedQuery);
  if (!cleanBase) return cleanBase;
  try {
    const u = new URL(cleanBase);
    if (startTimeUnix && !u.searchParams.has('start')) {
      u.searchParams.set('start', startTimeUnix);
    }
    if (cleanQ) {
      return replaceCloudFrontSignedQuery(u.toString(), cleanQ, startTimeUnix);
    }
    return u.toString();
  } catch {
    if (!cleanQ) return cleanBase;
    return `${cleanBase}${cleanBase.includes('?') ? '&' : '?'}${cleanQ.slice(1)}`;
  }
}

class StudyParchamStreamService {
  private readonly origin = (process.env.STUDYPARCHAM_ORIGIN || DEFAULT_ORIGIN).trim().replace(/\/+$/, '');
  private streamCache = new Map<string, CachedStreamEntry>();
  private inflight = new Map<string, Promise<StudyParchamResolvedStream | null>>();
  private liveSessions = new Map<string, LiveCfSession>();
  private inflightRefresh = new Map<string, Promise<string | null>>();
  private blockedUntil = 0;
  private liveBlockedUntil = 0;
  private lastSuccessAt = 0;
  private lastError: string | null = null;
  private activeVodRequests = 0;
  private foregroundPriorityUntil = 0;

  public isForegroundBusy(): boolean {
    return Date.now() < this.foregroundPriorityUntil;
  }

  public isReadyForFastPath(): boolean {
    return Date.now() >= this.blockedUntil;
  }

  public isLiveReadyForFastPath(): boolean {
    return Date.now() >= this.liveBlockedUntil;
  }

  public hasTrackedSession(urlStr: string): boolean {
    const key = extractCloudFrontSessionKey(urlStr);
    return Boolean(key && this.liveSessions.has(key));
  }

  public getStatus() {
    return {
      ok: true,
      ready: this.isReadyForFastPath(),
      liveReady: this.isLiveReadyForFastPath(),
      lastSuccessAt: this.lastSuccessAt,
      cachedStreams: this.streamCache.size,
      liveSessions: this.liveSessions.size,
      lastError: this.lastError,
    };
  }

  private rememberLiveSession(
    manifestUrl: string,
    signedQuery: string,
    batchId: string,
    subjectId: string,
    childId: string,
    expiresAtMs: number | null,
    isLive: boolean,
    startTimeUnix: string | null = null,
  ) {
    const key = extractCloudFrontSessionKey(manifestUrl);
    if (!key || !signedQuery) return;
    try {
      const u = new URL(manifestUrl);
      const uuid = extractCloudFrontUuid(manifestUrl);
      const policyExp = parseCloudFrontPolicyExpiryMs(signedQuery);
      const resolvedExp =
        policyExp > Date.now()
          ? policyExp
          : expiresAtMs && expiresAtMs > Date.now()
            ? expiresAtMs
            : Date.now() + 2 * 60 * 1000;

      if (this.liveSessions.size >= MAX_LIVE_SESSIONS && !this.liveSessions.has(key)) {
        const oldestKey = this.liveSessions.keys().next().value;
        if (oldestKey) this.liveSessions.delete(oldestKey);
      }
      this.liveSessions.delete(key);
      this.liveSessions.set(key, {
        key,
        uuid,
        origin: u.origin,
        batchId,
        subjectId,
        childId,
        isLive,
        startTimeUnix,
        signedQuery: extractCleanAwsSignatureOnly(signedQuery),
        expiresAtMs: resolvedExp,
        updatedAtMs: Date.now(),
      });
    } catch {
      // ignore invalid URL
    }
  }

  /**
   * Registers a signed CloudFront session resolved by an external engine (e.g. StudyPanda DASH/HLS)
   * so /api/proxy & lookahead prefetch proactively auto-refresh its ~120s AWS Policy before expiry!
   */
  public registerExternalSession(params: {
    manifestUrl: string;
    batchId: string;
    subjectId?: string;
    childId: string;
    isLive?: boolean;
    customRefresher?: () => Promise<string | null>;
  }): void {
    const cleanUrl = unwrapStudyParchamEdgeUrl(params.manifestUrl);
    const key = extractCloudFrontSessionKey(cleanUrl);
    if (!key) return;
    try {
      const u = new URL(cleanUrl);
      if (!u.hostname.toLowerCase().includes('cloudfront.net')) return;
      const cleanSig = extractCleanAwsSignatureOnly(u.search || '');
      if (!cleanSig) return;
      const policyExp = parseCloudFrontPolicyExpiryMs(cleanSig);
      const resolvedExp = policyExp > Date.now() ? policyExp : Date.now() + 2 * 60 * 1000;
      const existing = this.liveSessions.get(key);
      if (existing && existing.expiresAtMs > resolvedExp + 5_000 && !params.customRefresher) {
        return;
      }
      if (this.liveSessions.size >= MAX_LIVE_SESSIONS && !this.liveSessions.has(key)) {
        const oldestKey = this.liveSessions.keys().next().value;
        if (oldestKey) this.liveSessions.delete(oldestKey);
      }
      this.liveSessions.delete(key);
      this.liveSessions.set(key, {
        key,
        uuid: extractCloudFrontUuid(cleanUrl),
        origin: u.origin,
        batchId: params.batchId,
        subjectId: params.subjectId || 'ABC',
        childId: params.childId,
        isLive: Boolean(params.isLive),
        startTimeUnix: null,
        signedQuery: cleanSig,
        expiresAtMs: resolvedExp,
        updatedAtMs: Date.now(),
        customRefresher: params.customRefresher,
      });
    } catch {
      // ignore invalid URL
    }
  }

  /**
   * Rewrites PenPencil HLS key URIs (`api.penpencil.co/v1/videos/get-hls-key?videoKey=<UUID>&key=enc.key`)
   * directly to the signed CloudFront key path (`https://<cf-host>/<UUID>/hls/enc.key?Signature=...`),
   * which serves the exact 16-byte AES-128 key with HTTP 200 without requiring PenPencil login tokens.
   */
  public resolveCloudFrontHlsKeyUrl(penpencilKeyUrl: string, manifestUrl: string): string | null {
    try {
      const keyParsed = new URL(penpencilKeyUrl);
      const videoKey = (keyParsed.searchParams.get('videoKey') || '').trim();
      const rawKeyFile = (keyParsed.searchParams.get('key') || 'enc.key').trim();
      if (!/^[a-f0-9-]{16,64}$/i.test(videoKey)) return null;
      const safeKeyFile = /^[a-zA-Z0-9._-]{1,64}$/.test(rawKeyFile) ? rawKeyFile : 'enc.key';

      const manifestParsed = new URL(manifestUrl);
      const liveSession = this.liveSessions.get(`uuid:${videoKey.toLowerCase()}`);

      let cfOrigin = '';
      let signedQuery = '';

      if (manifestParsed.hostname.toLowerCase().includes('cloudfront.net')) {
        cfOrigin = manifestParsed.origin;
        if (manifestParsed.search && /(?:Signature|Policy|Key-Pair-Id)=/i.test(manifestParsed.search)) {
          signedQuery = extractCleanAwsSignatureOnly(manifestParsed.search);
        }
      }
      if (liveSession) {
        if (!cfOrigin) cfOrigin = liveSession.origin;
        const manifestExp = signedQuery ? parseCloudFrontPolicyExpiryMs(signedQuery) : 0;
        if (!signedQuery || liveSession.expiresAtMs > manifestExp) {
          signedQuery = liveSession.signedQuery;
        }
      }

      if (!cfOrigin || !signedQuery) return null;
      return `${cfOrigin}/${videoKey}/hls/${safeKeyFile}${signedQuery.startsWith('?') ? signedQuery : `?${signedQuery}`}`;
    } catch {
      return null;
    }
  }

  /**
   * Swaps any older/expiring CloudFront signature in `urlStr` with the freshest signature we hold in RAM,
   * AND triggers a non-blocking proactive background refresh 45 seconds BEFORE expiry so playback
   * and downloads NEVER pause for a 403 refresh round-trip.
   */
  public applyFreshSignatureIfNeeded(urlStr: string, userAgent?: string): string {
    const key = extractCloudFrontSessionKey(urlStr);
    if (!key) return urlStr;
    const session = this.liveSessions.get(key);
    if (!session || !session.signedQuery) return urlStr;

    const now = Date.now();
    // Proactive silent background refresh 70s BEFORE 120s CloudFront Policy expires -> 0ms stall even when api2 takes 15-18s!
    if (
      session.expiresAtMs > 0 &&
      session.expiresAtMs - now < 70_000 &&
      now - session.updatedAtMs > 15_000 &&
      !this.inflightRefresh.has(key)
    ) {
      void this.refreshCloudFrontSignature(urlStr, userAgent).catch(() => null);
    }

    const currentExp = parseCloudFrontPolicyExpiryMs(urlStr);
    if (
      !currentExp ||
      currentExp <= now + 15_000 ||
      (session.expiresAtMs > currentExp + 5_000 && session.expiresAtMs > now + 10_000)
    ) {
      return replaceCloudFrontSignedQuery(urlStr, session.signedQuery, session.startTimeUnix);
    }
    return urlStr;
  }

  public isSignatureExpiredOrSoon(urlStr: string, bufferMs = 15_000): boolean {
    const exp = parseCloudFrontPolicyExpiryMs(urlStr);
    return exp > 0 && exp <= Date.now() + bufferMs;
  }

  /**
   * Fetches a fresh CloudFront signature for a tracked VOD or LIVE stream session (coalescing concurrent
   * segment refreshes so only 1 upstream call runs even if 16 download workers hit expiry simultaneously).
   */
  public async refreshCloudFrontSignature(urlStr: string, userAgent?: string): Promise<string | null> {
    const key = extractCloudFrontSessionKey(urlStr);
    if (!key) return null;
    const session = this.liveSessions.get(key);
    if (!session) return null;

    const urlExp = parseCloudFrontPolicyExpiryMs(urlStr);
    if (
      Date.now() - session.updatedAtMs < 12_000 &&
      session.expiresAtMs > Date.now() + 20_000 &&
      (!urlExp || session.expiresAtMs > urlExp + 5_000)
    ) {
      return replaceCloudFrontSignedQuery(urlStr, session.signedQuery, session.startTimeUnix);
    }

    const existing = this.inflightRefresh.get(key);
    if (existing) {
      const freshQuery = await existing.catch(() => null);
      return freshQuery ? replaceCloudFrontSignedQuery(urlStr, freshQuery, session.startTimeUnix) : null;
    }

    const job = (async (): Promise<string | null> => {
      try {
        // 1) If registered by a fast external provider (e.g. StudyPanda ~2-5s), refresh via it first!
        if (session.customRefresher) {
          const extFresh = await session.customRefresher().catch(() => null);
          const cleanExt = extFresh ? extractCleanAwsSignatureOnly(extFresh) : '';
          if (cleanExt) {
            const polExp = parseCloudFrontPolicyExpiryMs(cleanExt);
            const cur = this.liveSessions.get(key);
            if (cur) {
              cur.signedQuery = cleanExt;
              cur.expiresAtMs = polExp > Date.now() ? polExp : Date.now() + 2 * 60 * 1000;
              cur.updatedAtMs = Date.now();
            }
            return cleanExt;
          }
        }
        // 2) Fallback / primary StudyParcham refresh (36s hedged budget)
        const refreshed = session.isLive
          ? await this.fetchLiveCandidate({
              batchId: session.batchId,
              subjectId: session.subjectId,
              childId: session.childId,
              fresh: true,
              userAgent,
            })
          : (
              await this.fetchVodCandidate({
                batchId: session.batchId,
                subjectId: session.subjectId,
                childId: session.childId,
                fresh: true,
                deadlineMs: Date.now() + 36_000,
                userAgent,
              })
            ).result;
        if (refreshed && refreshed.extraQuery) {
          return refreshed.extraQuery;
        }
        return null;
      } catch {
        return null;
      } finally {
        this.inflightRefresh.delete(key);
      }
    })();

    this.inflightRefresh.set(key, job);
    const freshQuery = await job;
    return freshQuery ? replaceCloudFrontSignedQuery(urlStr, freshQuery, session.startTimeUnix) : null;
  }

  /**
   * Returns a fresh CloudFront signed query + expiry timestamp for direct Cloudflare Edge playback/downloads.
   */
  public async getFreshSignedQueryForUrl(
    urlStr: string,
    userAgent?: string,
  ): Promise<{ signedQuery: string; expiresAtMs: number; startTimeUnix: string | null } | null> {
    const key = extractCloudFrontSessionKey(urlStr);
    if (!key) return null;
    const session = this.liveSessions.get(key);
    if (!session) return null;

    const refreshedUrl = await this.refreshCloudFrontSignature(urlStr, userAgent);
    const updatedSession = this.liveSessions.get(key);
    if (!updatedSession || !updatedSession.signedQuery) return null;

    const finalQ = refreshedUrl
      ? extractCleanAwsSignatureOnly(refreshedUrl) || updatedSession.signedQuery
      : updatedSession.signedQuery;
    return {
      signedQuery: finalQ,
      expiresAtMs: updatedSession.expiresAtMs,
      startTimeUnix: updatedSession.startTimeUnix,
    };
  }

  private async fetchLiveCandidate(params: {
    batchId: string;
    subjectId: string;
    childId: string;
    startTimeHint?: string;
    fresh?: boolean;
    userAgent?: string;
    onLog?: (msg: string) => void;
  }): Promise<StudyParchamResolvedStream | null> {
    const { batchId, subjectId, childId, startTimeHint, fresh, userAgent, onLog } = params;
    const safeSubjectId = /^[a-f0-9]{24}$/i.test(subjectId) ? subjectId : 'ABC';

    let resp: Response | null = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const ts = Math.floor(Date.now() / 1000).toString();
      const signature = hmacSha256Hex(ts + SP_LIVE_SECRET, SP_LIVE_SECRET);

      const qs = new URLSearchParams({
        video_id: childId,
        batch_id: batchId,
        subject_id: safeSubjectId,
      });
      if (fresh || attempt > 1) {
        qs.set('_t', String(Date.now()));
      }

      const endpoint = `${this.origin}/api/live/?${qs.toString()}`;
      if (attempt === 1) onLog?.('Connecting to live broadcast node...');

      const r = await fetch(endpoint, {
        method: 'GET',
        signal: AbortSignal.timeout(attempt === 1 ? 10000 : 7500),
        headers: {
          'x-sp-time': ts,
          'x-sp-signature': signature,
          Accept: 'application/json',
          Origin: this.origin,
          Referer: `${this.origin}/live.html`,
          'User-Agent': userAgent || DEFAULT_UA,
        },
      }).catch(() => null);

      if (!r) {
        if (attempt < 3) {
          await new Promise((res) => setTimeout(res, 140 * attempt));
          continue;
        }
        return null;
      }
      if (r.status === 429) {
        this.liveBlockedUntil = Date.now() + 5 * 1000;
        return null;
      }
      if (r.status === 403) {
        // Do NOT globally block live node for a single lecture mismatch — retry once with fresh ts
        if (attempt === 1) {
          await r.body?.cancel().catch(() => {});
          await new Promise((res) => setTimeout(res, 150));
          continue;
        }
        return null;
      }
      if (r.status >= 500 && attempt < 3) {
        await r.body?.cancel().catch(() => {});
        await new Promise((res) => setTimeout(res, 180 * attempt));
        continue;
      }
      resp = r;
      break;
    }
    if (!resp || !resp.ok) return null;

    const rawJson = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
    if (!rawJson || typeof rawJson !== 'object') return null;

    const decoded =
      typeof rawJson.encryptedData === 'string' && rawJson.encryptedData
        ? decryptEncryptedPayload(rawJson.encryptedData, SP_LIVE_SECRET) || rawJson
        : rawJson;

    const inner =
      decoded.data && typeof decoded.data === 'object'
        ? (decoded.data as Record<string, unknown>)
        : decoded;

    let rawUrl =
      (typeof inner.video_url === 'string' && inner.video_url.trim()) ||
      (typeof inner.url === 'string' && inner.url.trim()) ||
      (typeof decoded.video_url === 'string' && decoded.video_url.trim()) ||
      (typeof decoded.url === 'string' && decoded.url.trim()) ||
      '';
    if (!rawUrl || !isSafePublicHttpUrl(rawUrl)) return null;

    let rawSigned =
      (typeof inner.signedUrl === 'string' && inner.signedUrl.trim()) ||
      (typeof decoded.signedUrl === 'string' && decoded.signedUrl.trim()) ||
      '';
    if (rawUrl.includes('?')) {
      const qIdx = rawUrl.indexOf('?');
      if (!rawSigned) rawSigned = rawUrl.slice(qIdx + 1);
      rawUrl = rawUrl.slice(0, qIdx);
    }

    const policyInfo = parseCloudFrontPolicyObject(normalizeSignedQuery(rawSigned));
    let targetHost = '';
    try {
      targetHost = new URL(rawUrl).hostname;
    } catch {
      targetHost = 'd1s3qm7un6hgrg.cloudfront.net';
    }
    if (policyInfo.resourceHost) {
      targetHost = policyInfo.resourceHost;
    }

    // Extract start=<unix> from signedUrl, scheduleInfo.startTime, or caller startTimeHint
    let startTimeUnix: string | null = null;
    const startMatch = /(?:^|[?&])start=(\d+)/i.exec(rawSigned);
    if (startMatch?.[1]) {
      startTimeUnix = startMatch[1];
    } else {
      const schedInfo = (decoded.scheduleInfo || inner.scheduleInfo) as { startTime?: string } | undefined;
      const startIso = schedInfo?.startTime || startTimeHint || '';
      if (startIso) {
        const parsedMs = Date.parse(startIso);
        if (Number.isFinite(parsedMs) && parsedMs > 1_600_000_000_000) {
          startTimeUnix = String(Math.floor(parsedMs / 1000));
        }
      }
    }

    const cleanSigOnly = extractCleanAwsSignatureOnly(rawSigned);
    let urlPath = '/';
    try {
      urlPath = new URL(rawUrl).pathname;
    } catch {
      urlPath = rawUrl.replace(/^https?:\/\/[^/]+/i, '') || '/';
    }

    // Prefer HLS for MediaPackage/CloudFront live streams when path is .m3u8; keep .mpd if live DASH
    const kind: 'hls' | 'dash' | 'mp4' = /\.mpd$/i.test(urlPath)
      ? 'dash'
      : /\.(?:mp4|webm)$/i.test(urlPath)
        ? 'mp4'
        : 'hls';

    const rebuiltBase = `https://${targetHost}${urlPath}`;
    const rawManifestUrl = appendSignedQuery(rebuiltBase, cleanSigOnly, startTimeUnix);
    if (!isSafePublicHttpUrl(rawManifestUrl)) return null;
    const edgeManifestUrl = toStudyParchamEdgeUrl(rawManifestUrl);
    const isEdgeDirect = edgeManifestUrl.startsWith(EDGE_PROXY_ORIGIN);

    const rawSigExp = Number(
      inner.signatureExpireAt ??
        (inner.session as Record<string, unknown> | undefined)?.signatureExpireAt ??
        0,
    );
    const rawServerTime = Number(inner.serverTime ?? 0);
    let expiresAtMs: number | null = policyInfo.epochMs > Date.now() ? policyInfo.epochMs : null;
    if (!expiresAtMs && Number.isFinite(rawSigExp) && rawSigExp > 0) {
      const remaining =
        Number.isFinite(rawServerTime) && rawServerTime > 0 ? rawSigExp - rawServerTime : rawSigExp - Date.now();
      if (remaining > 10_000 && remaining < 6 * 3600 * 1000) {
        expiresAtMs = Date.now() + remaining;
      }
    }

    this.rememberLiveSession(
      rawManifestUrl,
      cleanSigOnly,
      batchId,
      subjectId || 'ABC',
      childId,
      expiresAtMs,
      true,
      startTimeUnix,
    );
    this.lastSuccessAt = Date.now();
    this.lastError = null;
    this.liveBlockedUntil = 0;

    return {
      ok: true,
      provider: 'studyparcham',
      kind,
      manifestUrl: edgeManifestUrl,
      rawManifestUrl,
      clearKeys: null,
      corsDirectAllowed: isEdgeDirect,
      refererHint: `${this.origin}/live.html`,
      extraQuery: cleanSigOnly || null,
      expiresAtMs,
      isLive: true,
    };
  }

  private async fetchVodCandidate(params: {
    batchId: string;
    subjectId: string;
    childId: string;
    fresh?: boolean;
    background?: boolean;
    deadlineMs?: number;
    userAgent?: string;
    onLog?: (msg: string) => void;
  }): Promise<{ result: StudyParchamResolvedStream | null; status: number; rateLimited: boolean }> {
    const { batchId, subjectId, childId, fresh, background = false, deadlineMs, userAgent, onLog } = params;
    if (Date.now() < this.blockedUntil && (background || !fresh)) {
      return { result: null, status: 429, rateLimited: true };
    }
    // Never let background chapter prewarm compete with or rate-limit an active user tap
    if (background && (this.activeVodRequests >= 1 || Date.now() < this.foregroundPriorityUntil)) {
      return { result: null, status: 0, rateLimited: false };
    }
    if (!background) {
      this.foregroundPriorityUntil = Math.max(this.foregroundPriorityUntil, Date.now() + 5_000);
    }

    const safeSubjectId = /^[a-f0-9]{24}$/i.test(subjectId) ? subjectId : 'ABC';
    let rateLimited = false;
    let lastStatus = 0;

    const activeCtrls = new Set<AbortController>();
    const abortAllOthers = (keep?: AbortController) => {
      for (const c of activeCtrls) {
        if (c !== keep) {
          try {
            c.abort();
          } catch {
            // ignore
          }
        }
      }
    };

    const fireSingleAttempt = async (attemptIdx: number): Promise<Response | null> => {
      if (rateLimited || (Date.now() < this.blockedUntil && background)) return null;
      const remainingBudget = deadlineMs ? deadlineMs - Date.now() : background ? 12_000 : 24_000;
      if (remainingBudget < 2_000) return null;
      const attemptTimeoutMs = Math.min(background ? 10_000 : 18_500, remainingBudget);

      const ctrl = new AbortController();
      activeCtrls.add(ctrl);
      const timer = setTimeout(() => ctrl.abort(), attemptTimeoutMs);
      this.activeVodRequests += 1;
      try {
        const ts = Math.floor(Date.now() / 1000).toString();
        const signature = hmacSha256Hex(ts + SP_VOD_SECRET, SP_VOD_SECRET);

        const qs = new URLSearchParams({
          batchId,
          childId,
          contentId: childId,
          subjectId: safeSubjectId,
          batch_id: batchId,
          video_id: childId,
          subject_id: safeSubjectId,
        });
        if (fresh || attemptIdx > 1) {
          qs.set('_t', String(Date.now() + attemptIdx * 17));
        }

        const endpoint = `${this.origin}/api/video/?${qs.toString()}`;
        if (attemptIdx === 1) onLog?.('Resolving HD cloud stream...');

        const r = await fetch(endpoint, {
          method: 'GET',
          signal: ctrl.signal,
          headers: {
            'x-sp-time': ts,
            'x-sp-signature': signature,
            Accept: 'application/json',
            Origin: this.origin,
            Referer: `${this.origin}/player.html`,
            'User-Agent': userAgent || DEFAULT_UA,
          },
        }).catch(() => null);

        if (!r) {
          if (!ctrl.signal.aborted) lastStatus = 0;
          return null;
        }
        lastStatus = r.status;
        if (r.status === 429) {
          rateLimited = true;
          this.lastError = 'Stream node rate-limited temporarily';
          this.blockedUntil = Date.now() + 4 * 1000;
          await r.body?.cancel().catch(() => {});
          // Never abort an earlier in-flight attempt that may still succeed with 200!
          if (attemptIdx === 1) abortAllOthers();
          return null;
        }
        if (!r.ok) {
          const errSnippet = await r.text().catch(() => '');
          if (/rate\s*exceeded|too\s*many\s*requests/i.test(errSnippet)) {
            rateLimited = true;
            this.lastError = 'Stream node rate-limited temporarily';
            this.blockedUntil = Date.now() + 4 * 1000;
            if (attemptIdx === 1) abortAllOthers();
          } else {
            this.lastError = `Stream status ${r.status}`;
          }
          return null;
        }
        abortAllOthers(ctrl);
        return r;
      } finally {
        clearTimeout(timer);
        activeCtrls.delete(ctrl);
        this.activeVodRequests = Math.max(0, this.activeVodRequests - 1);
      }
    };

    // Smart Tail-at-Scale Hedged Requests (foreground only):
    // - Normal healthy response (~1.5-4.2s): strictly 1 request is sent (zero 429 amplification!).
    // - Only if Attempt #1 stalls >4.5s OR hits a transient 5xx/network error, fire a single Hedge #2.
    //   First HTTP 200 wins immediately and aborts the slower attempt.
    let resp: Response | null = null;
    if (background) {
      resp = await fireSingleAttempt(1);
    } else {
      resp = await new Promise<Response | null>((resolve) => {
        let settled = false;
        let inFlight = 0;
        let spawned = 0;
        let hedge2Timer: ReturnType<typeof setTimeout> | null = null;

        const finish = (winner: Response | null) => {
          if (settled) return;
          settled = true;
          if (hedge2Timer) clearTimeout(hedge2Timer);
          if (!winner) abortAllOthers();
          resolve(winner);
        };

        const launch = (idx: number) => {
          if (settled || rateLimited || (idx > 1 && Date.now() < this.blockedUntil)) return;
          if (deadlineMs && deadlineMs - Date.now() < 2_500) return;
          spawned += 1;
          inFlight += 1;
          void fireSingleAttempt(idx).then((r) => {
            inFlight -= 1;
            if (settled) {
              if (r) void r.body?.cancel().catch(() => {});
              return;
            }
            if (r && r.ok) {
              finish(r);
              return;
            }
            // On transient network error or 5xx on Attempt #1, fire 1 clean retry after short 220ms pause
            if (
              !rateLimited &&
              Date.now() >= this.blockedUntil &&
              (lastStatus === 0 || lastStatus >= 500) &&
              spawned < 2 &&
              (!deadlineMs || deadlineMs - Date.now() >= 3_500)
            ) {
              if (hedge2Timer) {
                clearTimeout(hedge2Timer);
                hedge2Timer = null;
              }
              setTimeout(() => {
                if (!settled && spawned < 2) launch(spawned + 1);
                else if (!settled && inFlight <= 0) finish(null);
              }, 220);
              return;
            }
            if (inFlight <= 0 && !hedge2Timer) {
              finish(null);
            }
          });
        };

        launch(1);
        // Only launch Hedge #2 if Attempt #1 stalls > 9.5s (avoids queuing duplicate requests behind the same cold upstream!)
        hedge2Timer = setTimeout(() => {
          hedge2Timer = null;
          if (!settled && spawned < 2 && !rateLimited && Date.now() >= this.blockedUntil) {
            launch(2);
          } else if (!settled && inFlight <= 0) {
            finish(null);
          }
        }, 9_500);
      });
    }

    if (!resp || !resp.ok) {
      return { result: null, status: lastStatus, rateLimited };
    }

    const rawJson = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
    if (!rawJson || typeof rawJson !== 'object') {
      return { result: null, status: lastStatus, rateLimited };
    }

    const decoded =
      typeof rawJson.encryptedData === 'string' && rawJson.encryptedData
        ? decryptEncryptedPayload(rawJson.encryptedData, SP_VOD_SECRET) || rawJson
        : rawJson;

    const inner =
      decoded.data && typeof decoded.data === 'object'
        ? (decoded.data as Record<string, unknown>)
        : decoded;

    const rawUrl =
      (typeof inner.url === 'string' && inner.url.trim()) ||
      (typeof inner.video_url === 'string' && inner.video_url.trim()) ||
      (typeof decoded.url === 'string' && decoded.url.trim()) ||
      '';
    if (!rawUrl || !isSafePublicHttpUrl(rawUrl)) {
      return { result: null, status: lastStatus, rateLimited };
    }

    const rawSigned =
      (typeof inner.signedUrl === 'string' && inner.signedUrl.trim()) ||
      (typeof decoded.signedUrl === 'string' && decoded.signedUrl.trim()) ||
      '';
    const signedQuery =
      normalizeSignedQuery(rawSigned) ||
      (rawUrl.includes('?') ? normalizeSignedQuery(rawUrl.slice(rawUrl.indexOf('?'))) : '');

    // Convert PW CloudFront master.mpd -> master.m3u8 so AES-128 HLS plays & downloads natively across all devices,
    // while preserving the original manifest URL as fallback if a specific CloudFront distribution only serves MPD!
    const origBaseUrl = rawUrl.split('?')[0] || rawUrl;
    const origKind: 'hls' | 'dash' | 'mp4' = /\.mpd$/i.test(origBaseUrl)
      ? 'dash'
      : /\.(?:mp4|webm)$/i.test(origBaseUrl)
        ? 'mp4'
        : 'hls';
    const originalManifestUrl = signedQuery ? appendSignedQuery(origBaseUrl, signedQuery) : rawUrl;

    let targetBaseUrl = origBaseUrl;
    let kind: 'hls' | 'dash' | 'mp4' = origKind;
    if (/\.mpd$/i.test(targetBaseUrl) && targetBaseUrl.toLowerCase().includes('cloudfront.net')) {
      targetBaseUrl = targetBaseUrl.replace(/\.mpd$/i, '.m3u8');
      kind = 'hls';
    }

    const rawManifestUrl = signedQuery ? appendSignedQuery(targetBaseUrl, signedQuery) : rawUrl;
    if (!isSafePublicHttpUrl(rawManifestUrl)) {
      return { result: null, status: lastStatus, rateLimited };
    }
    const edgeManifestUrl = toStudyParchamEdgeUrl(rawManifestUrl);
    const isEdgeDirect = edgeManifestUrl.startsWith(EDGE_PROXY_ORIGIN);

    const policyExp = signedQuery ? parseCloudFrontPolicyExpiryMs(signedQuery) : 0;
    const rawSigExp = Number(
      inner.signatureExpireAt ??
        (inner.session as Record<string, unknown> | undefined)?.signatureExpireAt ??
        0,
    );
    const rawServerTime = Number(inner.serverTime ?? 0);
    let expiresAtMs: number | null = policyExp > Date.now() ? policyExp : null;
    if (!expiresAtMs && Number.isFinite(rawSigExp) && rawSigExp > 0) {
      const remaining =
        Number.isFinite(rawServerTime) && rawServerTime > 0 ? rawSigExp - rawServerTime : rawSigExp - Date.now();
      if (remaining > 10_000 && remaining < 6 * 3600 * 1000) {
        expiresAtMs = Date.now() + remaining;
      }
    }

    this.rememberLiveSession(rawManifestUrl, signedQuery, batchId, subjectId || 'ABC', childId, expiresAtMs, false, null);
    this.lastSuccessAt = Date.now();
    this.lastError = null;
    this.blockedUntil = 0;

    return {
      result: {
        ok: true,
        provider: 'studyparcham',
        kind,
        manifestUrl: edgeManifestUrl,
        rawManifestUrl,
        originalManifestUrl: originalManifestUrl !== rawManifestUrl ? toStudyParchamEdgeUrl(originalManifestUrl) : undefined,
        originalKind: originalManifestUrl !== rawManifestUrl ? origKind : undefined,
        clearKeys: null,
        corsDirectAllowed: isEdgeDirect,
        refererHint: `${this.origin}/player.html`,
        extraQuery: extractCleanAwsSignatureOnly(signedQuery) || null,
        expiresAtMs,
        isLive: false,
      },
      status: 200,
      rateLimited: false,
    };
  }

  public async resolveLiveStream(opts: StudyParchamResolveOptions): Promise<StudyParchamResolvedStream | null> {
    if (!this.isLiveReadyForFastPath() && !opts.fresh) return null;
    const batchId = (opts.batchId || '').trim();
    const childId = (opts.childId || '').trim();
    if (!batchId || !childId) return null;

    const primarySubject = (opts.subjectObjId || opts.subjectId || 'ABC').trim() || 'ABC';
    const subjectCandidates = Array.from(
      new Set([primarySubject, 'ABC'].filter(Boolean)),
    );
    const videoCandidates = Array.from(
      new Set(
        [childId, ...(opts.extraChildIds || []), opts.videoDetailsId].filter(
          (v): v is string => Boolean(v && v.trim()),
        ),
      ),
    );

    for (const vid of videoCandidates.slice(0, 3)) {
      for (const subj of subjectCandidates) {
        try {
          const res = await this.fetchLiveCandidate({
            batchId,
            subjectId: subj,
            childId: vid,
            startTimeHint: opts.startTimeHint,
            fresh: opts.fresh,
            userAgent: opts.userAgent,
            onLog: opts.onLog,
          });
          if (res && res.manifestUrl) return res;
        } catch (err) {
          this.lastError = err instanceof Error ? err.message : 'Live stream resolution failed';
        }
      }
    }
    return null;
  }

  public async resolveStream(opts: StudyParchamResolveOptions): Promise<StudyParchamResolvedStream | null> {
    if (opts.isLive) {
      const liveRes = await this.resolveLiveStream(opts);
      if (liveRes) return liveRes;
      // If a class just finished and switched to recorded VOD, fall through to VOD resolver!
    }

    if (!this.isReadyForFastPath() && !opts.fresh) return null;
    const batchId = (opts.batchId || '').trim();
    const childId = (opts.childId || '').trim();
    if (!batchId || !childId) return null;

    const primarySubject = (opts.subjectObjId || opts.subjectId || 'ABC').trim() || 'ABC';
    const safePrimarySubject = /^[a-f0-9]{24}$/i.test(primarySubject) ? primarySubject : 'ABC';
    // Always try 'ABC' first — pw.studyparcham.in resolves VOD reliably on attempt #1 with 'ABC'
    const subjectCandidates = Array.from(
      new Set(['ABC', safePrimarySubject].filter(Boolean)),
    );
    const cacheKey = `${batchId}::${childId}`;

    if (!opts.fresh) {
      const cached = this.streamCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        const res = { ...cached.result };
        if (res.manifestUrl && res.manifestUrl.includes('cloudfront.net')) {
          res.manifestUrl = this.applyFreshSignatureIfNeeded(res.manifestUrl, opts.userAgent);
        }
        if (res.rawManifestUrl && res.rawManifestUrl.includes('cloudfront.net')) {
          res.rawManifestUrl = this.applyFreshSignatureIfNeeded(res.rawManifestUrl, opts.userAgent);
        }
        return res;
      }
      const existing = this.inflight.get(cacheKey);
      if (existing) return existing;
    }

    const job = (async (): Promise<StudyParchamResolvedStream | null> => {
      const deadlineMs = Date.now() + (opts.background ? 14_000 : 27_000);
      const videoCandidates = Array.from(
        new Set(
          [childId, ...(opts.extraChildIds || []), opts.videoDetailsId].filter(
            (v): v is string => Boolean(v && v.trim()),
          ),
        ),
      );

      // If briefly rate-limited on a real foreground click, wait out up to 4.5s instead of failing immediately
      if (!opts.background && this.blockedUntil > Date.now() && this.blockedUntil - Date.now() <= 4_500) {
        await new Promise((r) => setTimeout(r, Math.min(4_500, this.blockedUntil - Date.now() + 80)));
      }

      for (const vid of videoCandidates.slice(0, opts.background ? 1 : 2)) {
        for (const subj of opts.background ? subjectCandidates.slice(0, 1) : subjectCandidates) {
          if ((Date.now() < this.blockedUntil && !opts.fresh) || Date.now() + 2_500 >= deadlineMs) return null;
          try {
            const { result, status, rateLimited } = await this.fetchVodCandidate({
              batchId,
              subjectId: subj,
              childId: vid,
              fresh: opts.fresh,
              background: opts.background,
              deadlineMs,
              userAgent: opts.userAgent,
              onLog: opts.onLog,
            });
            if (result && result.manifestUrl) {
              if (this.streamCache.size >= MAX_STREAM_CACHE) {
                const oldestKey = this.streamCache.keys().next().value;
                if (oldestKey) this.streamCache.delete(oldestKey);
              }
              // Tracked CloudFront sessions auto-refresh their signed query transparently in RAM,
              // so keep the resolved stream entry hot for 20 full minutes (0ms repeat/prewarm hits!).
              const ttlMs = 20 * 60 * 1000;
              const entry = {
                result,
                expiresAt: Date.now() + ttlMs,
              };
              this.streamCache.set(cacheKey, entry);
              if (vid !== childId) {
                this.streamCache.set(`${batchId}::${vid}`, entry);
              }
              return result;
            }
            // Stop immediately on rate-limit, timeout, or upstream 5xx — never stack sequential 30s timeouts!
            if (rateLimited || status === 0 || status === 429 || status >= 500) {
              return null;
            }
          } catch (err) {
            this.lastError = err instanceof Error ? err.message : 'Stream resolution error';
            return null;
          }
        }
      }
      return null;
    })();

    this.inflight.set(cacheKey, job);
    try {
      return await job;
    } finally {
      if (this.inflight.get(cacheKey) === job) {
        this.inflight.delete(cacheKey);
      }
    }
  }
}

export const studyParchamStreamService = new StudyParchamStreamService();
