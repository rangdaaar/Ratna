const ROLEX_PW_ORIGIN = 'https://rolexcoderz.pw';
const ROLEX_PW_PLAYER_URL = 'https://rolexcoderz.pw/RC/player/';
const ROLEX_PW_REFERER = 'https://rolexcoderz.pw/RC/content/';
const ROLEX_PW_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SAFE_ID_REGEX = /^[a-zA-Z0-9._-]{4,100}$/;
const HEX_KEY_32_REGEX = /^[0-9a-fA-F]{32}$/;

export interface RolexDownloadSourceRequest {
  batchId?: string;
  childId?: string;
  subjectId?: string;
  targetPlayUrl?: string;
  manifestUrl?: string;
  kind?: 'hls' | 'dash' | 'mp4' | 'youtube' | string;
  refererHint?: string | null;
  extraQuery?: string | null;
  corsDirectAllowed?: boolean;
  preferRolex?: boolean;
}

export interface RolexDownloadSourceResult {
  ok: boolean;
  source?: 'rolexcoderz.pw' | 'hls-sibling' | 'direct' | 'stream-fallback';
  kind?: 'hls' | 'mp4' | 'dash';
  downloadUrl?: string;
  keyHex?: string;
  refererHint?: string;
  extraQuery?: string;
  corsDirectAllowed?: boolean;
  error?: string;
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

function sanitizeSafeId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return '';
  }
  return SAFE_ID_REGEX.test(trimmed) ? trimmed : '';
}

function extractIdsFromTargetUrl(rawUrl?: string): {
  batchId: string;
  childId: string;
  subjectId: string;
} {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { batchId: '', childId: '', subjectId: '' };
  }
  try {
    const parsed = new URL(rawUrl, 'https://rolexcoderz.pw/');
    const sp = parsed.searchParams;
    const batchId = sanitizeSafeId(sp.get('batch_id') || sp.get('batchId') || sp.get('bid') || '');
    const childId = sanitizeSafeId(
      sp.get('child_id') ||
        sp.get('childId') ||
        sp.get('findKey') ||
        sp.get('video_id') ||
        sp.get('schedule_id') ||
        sp.get('scheduleId') ||
        sp.get('lectureId') ||
        sp.get('id') ||
        '',
    );
    const subjectId = sanitizeSafeId(
      sp.get('subject_id') || sp.get('subjectId') || sp.get('sub_id') || '',
    );
    return { batchId, childId, subjectId };
  } catch {
    return { batchId: '', childId: '', subjectId: '' };
  }
}

function decodeRolexKey(rawKey: string, isKenc: boolean): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  if (!isKenc) {
    return HEX_KEY_32_REGEX.test(trimmed) ? trimmed : '';
  }
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) {
    return HEX_KEY_32_REGEX.test(trimmed) ? trimmed : '';
  }
  try {
    const salt = trimmed.slice(0, colonIdx);
    const b64 = trimmed.slice(colonIdx + 1);
    const decoded = Buffer.from(b64, 'base64').toString('latin1');
    let out = '';
    for (let i = 0; i < decoded.length; i += 1) {
      out += String.fromCharCode(decoded.charCodeAt(i) ^ salt.charCodeAt(i % salt.length));
    }
    const candidate = out.trim();
    return HEX_KEY_32_REGEX.test(candidate) ? candidate : '';
  } catch {
    return '';
  }
}

function extractVideoDataObject(html: string): Record<string, unknown> | null {
  const anchor = /const\s+videoData\s*=\s*\{/.exec(html);
  if (!anchor) return null;
  const start = anchor.index + anchor[0].length - 1;
  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = start; i < Math.min(html.length, start + 16000); i += 1) {
    const ch = html[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const jsonSlice = html.slice(start, i + 1);
        try {
          const parsed = JSON.parse(jsonSlice) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
        return null;
      }
    }
  }
  return null;
}

interface CachedRolexSource {
  result: RolexDownloadSourceResult;
  expiresAt: number;
}

const rolexDownloadCache = new Map<string, CachedRolexSource>();
const ROLEX_CACHE_TTL_MS = 5 * 60 * 1000;
const ROLEX_CACHE_MAX = 120;

function setRolexCache(key: string, result: RolexDownloadSourceResult): void {
  if (rolexDownloadCache.size >= ROLEX_CACHE_MAX) {
    const oldest = rolexDownloadCache.keys().next().value;
    if (oldest) rolexDownloadCache.delete(oldest);
  }
  rolexDownloadCache.set(key, {
    result,
    expiresAt: Date.now() + ROLEX_CACHE_TTL_MS,
  });
}

async function fetchFromRolexCoderzPw(params: {
  batchId: string;
  childId: string;
  subjectId: string;
}): Promise<RolexDownloadSourceResult | null> {
  const { batchId, childId, subjectId } = params;
  if (!batchId || !childId) return null;

  const cacheKey = `${batchId}:${childId}:${subjectId}`;
  const cached = rolexDownloadCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const query = new URLSearchParams({
    batch_id: batchId,
    child_id: childId,
  });
  if (subjectId) {
    query.set('subject_id', subjectId);
  }

  const playerUrl = `${ROLEX_PW_PLAYER_URL}?${query.toString()}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9500);

  try {
    const resp = await fetch(playerUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': ROLEX_PW_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: ROLEX_PW_REFERER,
        Origin: ROLEX_PW_ORIGIN,
      },
    });
    if (!resp.ok) return null;
    const html = await resp.text();
    if (!html || html.includes('Failed to Load Video')) return null;

    const videoData = extractVideoDataObject(html);
    if (!videoData) return null;

    const rawCandidate =
      (typeof videoData.download_url === 'string' && videoData.download_url.trim()) ||
      (typeof videoData.video_url === 'string' && videoData.video_url.trim()) ||
      (typeof videoData.fallback_url === 'string' && videoData.fallback_url.trim()) ||
      '';
    if (!rawCandidate) return null;

    let resolvedUrlStr = rawCandidate;
    if (rawCandidate.startsWith('/')) {
      resolvedUrlStr = new URL(rawCandidate, ROLEX_PW_ORIGIN).toString();
    } else if (!/^https?:\/\//i.test(rawCandidate)) {
      resolvedUrlStr = new URL(rawCandidate, ROLEX_PW_PLAYER_URL).toString();
    }

    // If rolexcoderz returned an .mpd URL without separate download_url, check its HLS sibling like rolexcoderz.pw does
    const validated = validateExternalHttpUrl(resolvedUrlStr);
    if (!validated) return null;

    const rawKey = typeof videoData.key_value === 'string' ? videoData.key_value : '';
    const isKenc = Boolean(videoData._kenc);
    const keyHex = decodeRolexKey(rawKey, isKenc);

    const finalStr = validated.toString();
    const isMp4 = /\.(?:mp4|webm)(\?|$)/i.test(finalStr);
    const isMpd = /\.mpd(\?|$)/i.test(finalStr);
    const kind: 'hls' | 'mp4' | 'dash' = isMp4 ? 'mp4' : isMpd ? 'dash' : 'hls';

    const result: RolexDownloadSourceResult = {
      ok: true,
      source: 'rolexcoderz.pw',
      kind,
      downloadUrl: finalStr,
      keyHex: keyHex || undefined,
      refererHint: ROLEX_PW_PLAYER_URL,
      corsDirectAllowed: false,
    };

    setRolexCache(cacheKey, result);
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeHlsSiblingForDash(
  dashManifestUrl: string,
  refererHint?: string | null,
  extraQuery?: string | null,
): Promise<RolexDownloadSourceResult | null> {
  if (!/\.mpd(\?|$)/i.test(dashManifestUrl)) return null;
  let candidate = dashManifestUrl.replace(/\.mpd(\?|$)/i, '.m3u8$1');
  if (extraQuery && extraQuery.trim() && !candidate.includes('?')) {
    const q = extraQuery.trim().startsWith('?') ? extraQuery.trim() : `?${extraQuery.trim()}`;
    candidate = `${candidate}${q}`;
  }
  const validated = validateExternalHttpUrl(candidate);
  if (!validated) return null;

  const refObj = refererHint ? validateExternalHttpUrl(refererHint) : null;
  const effectiveReferer = refObj ? refObj.toString() : `${validated.origin}/`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    let currentUrl = validated.toString();
    let resp: globalThis.Response | null = null;
    for (let hops = 0; hops < 3; hops += 1) {
      resp = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'User-Agent': ROLEX_PW_UA,
          Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*',
          Referer: effectiveReferer,
        },
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) return null;
        const nextUrl = validateExternalHttpUrl(new URL(loc, currentUrl).toString());
        if (!nextUrl) return null;
        currentUrl = nextUrl.toString();
        continue;
      }
      break;
    }
    if (!resp || !resp.ok) return null;
    const text = await resp.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return null;

    return {
      ok: true,
      source: 'hls-sibling',
      kind: 'hls',
      downloadUrl: currentUrl,
      refererHint: effectiveReferer,
      extraQuery: extraQuery?.trim() || undefined,
      corsDirectAllowed: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveRolexDownloadSource(
  input: RolexDownloadSourceRequest,
): Promise<RolexDownloadSourceResult> {
  const fromUrl = extractIdsFromTargetUrl(input.targetPlayUrl);
  const batchId = sanitizeSafeId(input.batchId) || fromUrl.batchId;
  const childId = sanitizeSafeId(input.childId) || fromUrl.childId;
  const subjectId = sanitizeSafeId(input.subjectId) || fromUrl.subjectId;

  const rawManifest = typeof input.manifestUrl === 'string' ? input.manifestUrl.trim() : '';
  const validManifest = rawManifest ? validateExternalHttpUrl(rawManifest) : null;
  const validReferer =
    typeof input.refererHint === 'string' && input.refererHint.trim()
      ? validateExternalHttpUrl(input.refererHint.trim())?.toString() || undefined
      : undefined;
  const extraQuery =
    typeof input.extraQuery === 'string' && input.extraQuery.trim()
      ? input.extraQuery.trim().slice(0, 1024)
      : undefined;

  const rawKind = (input.kind || '').toLowerCase();

  // Fast Path 1: Already playing an HLS (.m3u8) or direct MP4 stream (instant quality listing)
  if (validManifest && !input.preferRolex && (rawKind === 'hls' || rawKind === 'mp4')) {
    return {
      ok: true,
      source: 'direct',
      kind: rawKind,
      downloadUrl: validManifest.toString(),
      refererHint: validReferer,
      extraQuery,
      corsDirectAllowed: Boolean(input.corsDirectAllowed),
    };
  }

  // Fast Path 2: For DASH (.mpd) streams or explicit RolexCoderZ resolution,
  // race the .mpd -> .m3u8 HLS sibling probe against rolexcoderz.pw/RC/player/
  const siblingPromise =
    validManifest && rawKind === 'dash'
      ? probeHlsSiblingForDash(validManifest.toString(), validReferer, extraQuery)
      : Promise.resolve(null);

  const rolexPromise =
    batchId && childId
      ? fetchFromRolexCoderzPw({ batchId, childId, subjectId })
      : Promise.resolve(null);

  const [siblingRes, rolexRes] = await Promise.all([siblingPromise, rolexPromise]);

  // Prefer HLS from rolexcoderz.pw or HLS sibling so the user gets clean quality options + direct MP4 file download
  if (rolexRes && rolexRes.ok && rolexRes.kind === 'hls') {
    return rolexRes;
  }
  if (siblingRes && siblingRes.ok) {
    return siblingRes;
  }
  if (rolexRes && rolexRes.ok) {
    return rolexRes;
  }

  // Fallback: Use the active stream manifest directly
  if (validManifest && (rawKind === 'hls' || rawKind === 'mp4' || rawKind === 'dash')) {
    return {
      ok: true,
      source: 'stream-fallback',
      kind: rawKind,
      downloadUrl: validManifest.toString(),
      refererHint: validReferer,
      extraQuery,
      corsDirectAllowed: Boolean(input.corsDirectAllowed),
    };
  }

  return {
    ok: false,
    error: 'No downloadable video source found for this lecture.',
  };
}
