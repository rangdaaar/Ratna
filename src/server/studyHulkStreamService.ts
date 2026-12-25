// Server-side stream resolver for user-owned StudyHulk APIs:
// 1. https://studyhulkpwlive.ai.studio (session-backed ultra-fast DASH/HLS/Live playback API)
// 2. https://studyhulkxpw.ai.studio (signed CloudFront MPD + ClearKey video API)

export const STUDY_HULK_LIVE_HOST = 'studyhulkpwlive.ai.studio';
export const STUDY_HULK_LIVE_ORIGIN = `https://${STUDY_HULK_LIVE_HOST}`;
export const STUDY_HULK_XPW_HOST = 'studyhulkxpw.ai.studio';
export const STUDY_HULK_XPW_ORIGIN = `https://${STUDY_HULK_XPW_HOST}`;

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,140}$/;
const HEX_32_RE = /^[0-9a-fA-F]{32}$/;

const DEFAULT_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

interface StudyHulkSessionState {
  token: string;
  expiresAt: number;
}

let cachedLiveSession: StudyHulkSessionState | null = null;
let inflightLiveSession: Promise<string | null> | null = null;
let liveSessionBlockedUntil = 0;

function sanitizeParamId(raw?: string | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || !SAFE_ID_RE.test(trimmed)) return '';
  return trimmed;
}

function isSafeExternalHttpsUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^127\./.test(host)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeClearKeys(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const kid = typeof k === 'string' ? k.trim().toLowerCase() : '';
    const key = typeof v === 'string' ? v.trim().toLowerCase() : '';
    if (HEX_32_RE.test(kid) && HEX_32_RE.test(key)) {
      out[kid] = key;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Acquires and caches a short-lived bearer token from studyhulkpwlive.ai.studio.
 * Kept strictly in server memory; automatically refreshed before expiry or on 401.
 */
export async function getStudyHulkLiveToken(forceRefresh = false): Promise<string | null> {
  const now = Date.now();
  if (!forceRefresh && liveSessionBlockedUntil > now) {
    return null;
  }
  if (!forceRefresh && cachedLiveSession && cachedLiveSession.expiresAt - now > 120_000) {
    return cachedLiveSession.token;
  }
  if (!forceRefresh && inflightLiveSession) {
    return inflightLiveSession;
  }

  const work = (async (): Promise<string | null> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const resp = await fetch(`${STUDY_HULK_LIVE_ORIGIN}/api/auth/session`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': DEFAULT_UA,
          Origin: STUDY_HULK_LIVE_ORIGIN,
          Referer: `${STUDY_HULK_LIVE_ORIGIN}/`,
        },
      });
      if (!resp.ok) {
        if (resp.status === 404 || resp.status === 410 || resp.status === 403) {
          liveSessionBlockedUntil = Date.now() + 10 * 60 * 1000;
        }
        return null;
      }
      const json = (await resp.json().catch(() => null)) as {
        token?: unknown;
        expiresAt?: unknown;
      } | null;
      const token = typeof json?.token === 'string' ? json.token.trim() : '';
      if (!token) return null;
      liveSessionBlockedUntil = 0;
      const rawExp = typeof json?.expiresAt === 'number' ? json.expiresAt : 0;
      const expiresAt = rawExp > now + 60_000 ? rawExp : now + 45 * 60 * 1000;
      cachedLiveSession = { token, expiresAt };
      return token;
    } catch {
      liveSessionBlockedUntil = Date.now() + 2 * 60 * 1000;
      return null;
    } finally {
      clearTimeout(timer);
      inflightLiveSession = null;
    }
  })();

  inflightLiveSession = work;
  return work;
}

export function warmStudyHulkLiveSession(): void {
  void getStudyHulkLiveToken(false).catch(() => {});
}

export interface StudyHulkStreamResult {
  ok: boolean;
  source: 'studyhulkpwlive' | 'studyhulkxpw';
  manifestUrl: string;
  fallbackUrl?: string | null;
  kind: 'dash' | 'hls' | 'mp4';
  clearKeys: Record<string, string> | null;
  refererHint: string;
  isLive?: boolean;
}

export interface ResolveStudyHulkOpts {
  batchId?: string;
  subjectId?: string;
  subjectSlug?: string;
  scheduleId?: string;
  childId?: string;
  topicId?: string;
  isLive?: boolean;
  fresh?: boolean;
  userAgent?: string;
}

function detectStreamKind(url: string, hint?: string): 'dash' | 'hls' | 'mp4' {
  const lowerHint = (hint || '').toLowerCase();
  const lowerUrl = url.toLowerCase();
  if (lowerHint.includes('hls') || lowerUrl.includes('.m3u8')) return 'hls';
  if (lowerHint.includes('mp4') || lowerUrl.includes('.mp4')) return 'mp4';
  if (lowerHint.includes('dash') || lowerUrl.includes('.mpd')) return 'dash';
  return 'dash';
}

/**
 * Primary ultra-fast stream resolver using https://studyhulkpwlive.ai.studio.
 * Returns manifest URL on studyhulkpwlive.ai.studio (authenticated server-side via Bearer header in /api/proxy)
 * along with ClearKey DRM keys when encrypted.
 */
export async function resolveStudyHulkLiveStream(
  opts: ResolveStudyHulkOpts,
): Promise<StudyHulkStreamResult | null> {
  const batchId = sanitizeParamId(opts.batchId);
  const subjectId = sanitizeParamId(opts.subjectId) || sanitizeParamId(opts.subjectSlug);
  const contentId = sanitizeParamId(opts.scheduleId) || sanitizeParamId(opts.childId);
  const topicId = sanitizeParamId(opts.topicId);

  if (!batchId || !subjectId || !contentId) {
    return null;
  }

  const attemptFetch = async (forceRefreshToken: boolean): Promise<{
    status: number;
    result: StudyHulkStreamResult | null;
  }> => {
    const token = await getStudyHulkLiveToken(forceRefreshToken);
    if (!token) return { status: 0, result: null };

    const qs = new URLSearchParams({
      batchId,
      subjectId,
      childId: contentId,
      lectureId: contentId,
      contentId,
      scheduleId: contentId,
      urlType: 'dash',
    });
    if (topicId) qs.set('topicId', topicId);
    if (opts.isLive) qs.set('isLive', '1');
    if (opts.fresh) qs.set('refresh', '1');

    const endpoint = `${STUDY_HULK_LIVE_ORIGIN}/api/prepmaster/v1/live/playback?${qs.toString()}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const resp = await fetch(endpoint, {
        method: 'GET',
        signal: ctrl.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': opts.userAgent || DEFAULT_UA,
          Referer: `${STUDY_HULK_LIVE_ORIGIN}/`,
        },
      });
      if (!resp.ok) {
        return { status: resp.status, result: null };
      }

      const json = (await resp.json().catch(() => null)) as {
        success?: boolean;
        streamUrl?: string;
        streamType?: string;
        isLive?: boolean;
        clearKeys?: unknown;
        formats?: { dash?: string; hls?: string; direct?: string };
      } | null;

      if (!json || json.success === false) {
        return { status: resp.status, result: null };
      }

      const rawCandidate =
        (typeof json.formats?.hls === 'string' && json.formats.hls.trim()) ||
        (typeof json.streamUrl === 'string' && json.streamUrl.trim()) ||
        (typeof json.formats?.dash === 'string' && json.formats.dash.trim()) ||
        (typeof json.formats?.direct === 'string' && json.formats.direct.trim()) ||
        '';

      if (!rawCandidate) {
        return { status: resp.status, result: null };
      }

      const resolvedStr = rawCandidate.startsWith('/')
        ? `${STUDY_HULK_LIVE_ORIGIN}${rawCandidate}`
        : rawCandidate;

      const parsed = isSafeExternalHttpsUrl(resolvedStr);
      if (!parsed) {
        return { status: resp.status, result: null };
      }

      const clearKeys = sanitizeClearKeys(json.clearKeys);
      const kind = detectStreamKind(parsed.toString(), json.streamType);

      return {
        status: 200,
        result: {
          ok: true,
          source: 'studyhulkpwlive',
          manifestUrl: parsed.toString(),
          kind,
          clearKeys,
          refererHint: `${STUDY_HULK_LIVE_ORIGIN}/`,
          isLive: Boolean(json.isLive),
        },
      };
    } catch {
      return { status: 0, result: null };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await attemptFetch(false);
  if (first.result) return first.result;
  if (first.status === 401 || first.status === 403) {
    const second = await attemptFetch(true);
    if (second.result) return second.result;
  }
  return null;
}

/**
 * Unwraps asmultiverse CDN proxy URLs pointing to signed AWS CloudFront manifests
 * so video segments stream directly from CloudFront edge (~35ms) instead of double-proxying.
 */
function unwrapDirectCloudFrontUrl(rawUrl: string): string | null {
  const match = /^https?:\/\/(?:www\.)?asmultiverse\.site\/cdn\/([a-z0-9.-]+\.cloudfront\.net)\/(.+)$/i.exec(
    rawUrl.trim(),
  );
  if (!match?.[1] || !match?.[2]) return null;
  const candidate = `https://${match[1]}/${match[2]}`;
  return isSafeExternalHttpsUrl(candidate) ? candidate : null;
}

/**
 * Secondary direct-CDN stream resolver using https://studyhulkxpw.ai.studio/video.php.
 * Returns direct signed CloudFront MPD + ClearKeys (with original video_url as fallback).
 */
export async function resolveStudyHulkXpwStream(
  opts: ResolveStudyHulkOpts,
): Promise<StudyHulkStreamResult | null> {
  const batchId = sanitizeParamId(opts.batchId);
  const subjectId = sanitizeParamId(opts.subjectId) || sanitizeParamId(opts.subjectSlug);
  const scheduleId = sanitizeParamId(opts.scheduleId) || sanitizeParamId(opts.childId);

  if (!batchId || !subjectId || !scheduleId) {
    return null;
  }

  const qs = new URLSearchParams({
    batchId,
    subjectId,
    scheduleId,
  });

  const endpoint = `${STUDY_HULK_XPW_ORIGIN}/video.php?${qs.toString()}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch(endpoint, {
      method: 'GET',
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': opts.userAgent || DEFAULT_UA,
        Referer: `${STUDY_HULK_XPW_ORIGIN}/`,
      },
    });
    if (!resp.ok) return null;

    const json = (await resp.json().catch(() => null)) as {
      status?: number;
      success?: boolean;
      video_url?: string;
      key_id?: string;
      key?: string;
      clearKeys?: unknown;
      videoContainer?: string;
    } | null;

    if (!json || json.success === false || typeof json.video_url !== 'string') {
      return null;
    }

    const rawUrl = json.video_url.trim();
    const parsedOriginal = isSafeExternalHttpsUrl(rawUrl);
    if (!parsedOriginal) return null;

    const directCf = unwrapDirectCloudFrontUrl(parsedOriginal.toString());
    const manifestUrl = directCf || parsedOriginal.toString();
    const fallbackUrl = directCf ? parsedOriginal.toString() : null;

    let clearKeys = sanitizeClearKeys(json.clearKeys);
    if (!clearKeys && typeof json.key_id === 'string' && typeof json.key === 'string') {
      clearKeys = sanitizeClearKeys({ [json.key_id]: json.key });
    }

    const kind = detectStreamKind(manifestUrl, json.videoContainer);

    return {
      ok: true,
      source: 'studyhulkxpw',
      manifestUrl,
      fallbackUrl,
      kind,
      clearKeys,
      refererHint: directCf ? 'https://www.pw.live/' : `${STUDY_HULK_XPW_ORIGIN}/`,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
