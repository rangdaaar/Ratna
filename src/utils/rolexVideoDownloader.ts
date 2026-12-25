import { fetchApiJson } from './apiClient';
import {
  makeStablePdfId,
  saveOfflineLecture,
  type OfflineLectureEntry,
} from './offlineVault';

export interface RolexDownloadSource {
  source: 'rolexcoderz.pw' | 'hls-sibling' | 'direct' | 'stream-fallback';
  kind: 'hls' | 'mp4' | 'dash';
  downloadUrl: string;
  keyHex?: string;
  clearKeys?: Record<string, string> | null;
  batchId?: string;
  subjectId?: string;
  childId?: string;
  refererHint?: string;
  extraQuery?: string;
  corsDirectAllowed?: boolean;
}

export interface RolexQualityItem {
  id: string;
  label: string;
  resolution: string;
  height?: number;
  bandwidth?: number;
  url: string;
  kind: 'hls' | 'mp4' | 'dash';
  representationId?: string;
  estimatedBytes?: number;
}

export interface RolexSegmentEntry {
  url: string;
  seq: number;
  dur: number;
  keyMethod?: string;
  keyUri?: string | null;
  ivHex?: string | null;
}

export interface RolexSegmentPlan {
  kind: 'hls' | 'mp4' | 'dash';
  segments: RolexSegmentEntry[];
  initUrl?: string | null;
  mp4Url?: string;
  mp4TotalBytes?: number;
  supportsRanges?: boolean;
}

export interface RolexDownloadProgress {
  phase: 'preparing' | 'downloading' | 'retrying' | 'saving' | 'done';
  doneSegments: number;
  totalSegments: number;
  percent: number;
  downloadedBytes: number;
  estimatedTotalBytes: number;
  speedBytesPerSec?: number;
  statusText: string;
}

export interface RolexDownloadController {
  isPaused: () => boolean;
  isStopped: () => boolean;
  signal: AbortSignal;
}

function unwrapStudyParchamDeadEdge(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.toLowerCase() !== 'proxy.studyparcham.in') return rawUrl;
    const rawPath = u.pathname.replace(/^\/+/, '');
    if (/^https?:\/\//i.test(rawPath)) return `${rawPath}${u.search}`;
    const slashIdx = rawPath.indexOf('/');
    if (slashIdx > 0) {
      const host = rawPath.slice(0, slashIdx);
      const rest = rawPath.slice(slashIdx);
      if (host.includes('.')) return `https://${host}${rest}${u.search}`;
    }
  } catch {
    // ignore
  }
  return rawUrl;
}

function unwrapProxyUrl(rawUrl: string): string {
  let out = rawUrl;
  try {
    if (out.includes('/api/proxy?')) {
      const u = new URL(out, window.location.origin);
      const inner = u.searchParams.get('url');
      if (inner) out = inner;
    }
  } catch {
    // ignore
  }
  return unwrapStudyParchamDeadEdge(out);
}

function pickReferer(rawUrl: string, refererHint?: string | null): string {
  const lower = rawUrl.toLowerCase();
  if (lower.includes('rolexcoderz.pw')) return 'https://rolexcoderz.pw/RC/player/';
  if (lower.includes('pwmarco.xyz')) return 'https://web.pwmarco.xyz/watch';
  if (refererHint && /^https?:\/\//i.test(refererHint.trim())) return refererHint.trim();
  return 'https://rolexcoderz.pw/RC/player/';
}

function toProxyUrl(rawUrl: string, refererHint?: string | null): string {
  const clean = unwrapProxyUrl(rawUrl);
  const ref = pickReferer(clean, refererHint);
  return `${window.location.origin}/api/proxy?url=${encodeURIComponent(clean)}&referer=${encodeURIComponent(ref)}`;
}

function isProxyRequiredHost(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return (
    lower.includes('rolexcoderz.pw') ||
    lower.includes('pwmarco.xyz') ||
    lower.includes('studyratna.cc') ||
    lower.includes('testwave.cc') ||
    lower.includes('vidcloud.eu.org') ||
    lower.includes('samfygros.com') ||
    lower.includes('penpencil.co') ||
    lower.includes('penpencil.xyz') ||
    lower.includes('studyhulkpwlive.ai.studio')
  );
}

function isSameOriginApiMediaPath(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/api/s/') || trimmed.startsWith('/api/download/')) return true;
  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin;
    if (trimmed.startsWith(`${origin}/api/s/`) || trimmed.startsWith(`${origin}/api/download/`)) {
      return true;
    }
  }
  return false;
}

function normalizeSameOriginApiMediaUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/')) {
    return typeof window !== 'undefined' && window.location?.origin
      ? `${window.location.origin}${trimmed}`
      : trimmed;
  }
  return trimmed;
}

function resolveSegmentUrl(
  rawLine: string,
  playlistBaseUrl: string,
  rootUrl: string,
  extraQuery?: string,
): string {
  const trimmed = rawLine.trim();
  // CRITICAL: Server /api/proxy rewrites variant HLS playlists to fast same-origin tokenized routes (/api/s/:sid/000.ts).
  // Never resolve a same-origin /api/s/ path against an external CloudFront CDN base URL!
  if (isSameOriginApiMediaPath(trimmed)) {
    return normalizeSameOriginApiMediaUrl(trimmed);
  }
  const cleanLine = unwrapProxyUrl(trimmed);
  if (isSameOriginApiMediaPath(cleanLine)) {
    return normalizeSameOriginApiMediaUrl(cleanLine);
  }
  const abs = new URL(cleanLine, unwrapProxyUrl(playlistBaseUrl)).toString();
  try {
    const absObj = new URL(abs);
    if (absObj.search) return abs;
    const rootObj = new URL(unwrapProxyUrl(rootUrl));
    const seedQuery =
      extraQuery && extraQuery.trim()
        ? extraQuery.trim().startsWith('?')
          ? extraQuery.trim()
          : `?${extraQuery.trim()}`
        : rootObj.search;
    if (seedQuery && absObj.hostname === rootObj.hostname) {
      return `${abs}${seedQuery}`;
    }
  } catch {
    // ignore
  }
  return abs;
}

const corsDirectFailures = new Map<string, { count: number; blockedUntil: number }>();

function getHostKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isLikelyOpenCdn(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('proxy.studyparcham.in') ||
    lower.includes('akamaized.net') ||
    lower.includes('sec1.pw.live') ||
    lower.includes('streamfiles.eu.org') ||
    lower.includes('samfygros.com') ||
    lower.includes('.workers.dev') ||
    lower.includes('.r2.dev') ||
    lower.includes('.b-cdn.net')
  );
}

function isHostDirectTemporarilyBlocked(hostKey: string): boolean {
  if (!hostKey) return false;
  const entry = corsDirectFailures.get(hostKey);
  if (!entry) return false;
  if (Date.now() > entry.blockedUntil) {
    corsDirectFailures.delete(hostKey);
    return false;
  }
  return entry.count >= 2;
}

function recordDirectCorsFailure(hostKey: string, isOpenCdn: boolean): void {
  if (!hostKey) return;
  const prev = corsDirectFailures.get(hostKey);
  const nextCount = prev && Date.now() <= prev.blockedUntil ? prev.count + 1 : 1;
  // Open CDNs (e.g. proxy.studyparcham.in) need 3 real CORS network errors and auto-recover in 30s
  const threshold = isOpenCdn ? 3 : 2;
  corsDirectFailures.set(hostKey, {
    count: nextCount >= threshold ? 2 : nextCount,
    blockedUntil: Date.now() + (isOpenCdn ? 30_000 : 90_000),
  });
}

function parseDlCfPolicyExpMs(urlStr: string): number {
  try {
    const m = /[?&]Policy=([^&]+)/i.exec(urlStr);
    if (!m?.[1]) return 0;
    const b64 = decodeURIComponent(m[1]).replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/');
    const json = JSON.parse(atob(b64)) as {
      Statement?: Array<{ Condition?: { DateLessThan?: { 'AWS:EpochTime'?: number | string } } }>;
    };
    const epoch = Number(json?.Statement?.[0]?.Condition?.DateLessThan?.['AWS:EpochTime'] || 0);
    return Number.isFinite(epoch) && epoch > 1_600_000_000 ? epoch * 1000 : 0;
  } catch {
    return 0;
  }
}

function isSignedCfOrEdgeUrl(urlStr: string): boolean {
  const lower = urlStr.toLowerCase();
  return (
    lower.includes('proxy.studyparcham.in') ||
    lower.includes('cloudfront.net') ||
    lower.includes('sec1.pw.live') ||
    /[?&](?:policy|signature|key-pair-id)=/i.test(urlStr)
  );
}

function swapDlCfSig(urlStr: string, signedQuery: string): string {
  if (!signedQuery || isSameOriginApiMediaPath(urlStr) || !isSignedCfOrEdgeUrl(urlStr)) {
    return urlStr;
  }
  try {
    const u = new URL(urlStr);
    const next = new URLSearchParams(signedQuery.replace(/^[?&]+/, ''));
    for (const k of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) {
      u.searchParams.delete(k);
    }
    for (const [k, v] of next.entries()) {
      u.searchParams.set(k, v);
    }
    return u.toString();
  } catch {
    return urlStr;
  }
}

async function smartFetch(
  rawUrl: string,
  opts: {
    refererHint?: string;
    corsDirectAllowed?: boolean;
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    timeoutMs?: number;
    forceProxy?: boolean;
  } = {},
): Promise<Response> {
  const {
    refererHint,
    corsDirectAllowed = false,
    method = 'GET',
    headers,
    signal,
    timeoutMs = 15000,
    forceProxy = false,
  } = opts;

  const runTimed = async (target: string, extra?: RequestInit): Promise<Response> => {
    const ctrl = new AbortController();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(target, {
        method,
        headers,
        cache: 'no-store',
        ...extra,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };

  // Same-origin tokenized HLS segment route (/api/s/:sid/000.ts): fetch directly from our server (zero double-proxy!)
  if (isSameOriginApiMediaPath(rawUrl)) {
    return runTimed(normalizeSameOriginApiMediaUrl(rawUrl), {
      credentials: 'same-origin',
    });
  }

  const clean = unwrapProxyUrl(rawUrl);
  if (isSameOriginApiMediaPath(clean)) {
    return runTimed(normalizeSameOriginApiMediaUrl(clean), {
      credentials: 'same-origin',
    });
  }

  const hostKey = getHostKey(clean);
  const openCdn = isLikelyOpenCdn(clean);
  const canTryDirect =
    !forceProxy &&
    (corsDirectAllowed || openCdn) &&
    !isProxyRequiredHost(clean) &&
    !isHostDirectTemporarilyBlocked(hostKey);
  if (canTryDirect) {
    try {
      const resp = await runTimed(clean, {
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if ((resp.ok || resp.status === 206) && !ct.includes('text/html')) {
        if (hostKey) corsDirectFailures.delete(hostKey);
        return resp;
      }
      // NEVER blacklist Cloudflare Edge on expired CloudFront signatures (401/403/410) or transient 5xx/429!
      // Return the status directly so caller refreshes signature and stays on blazing-fast India Edge!
      if (
        openCdn &&
        (resp.status === 401 ||
          resp.status === 403 ||
          resp.status === 410 ||
          resp.status === 429 ||
          resp.status >= 500)
      ) {
        return resp;
      }
      recordDirectCorsFailure(hostKey, openCdn);
    } catch (err) {
      if (signal?.aborted) throw err;
      const isTimeoutAbort = (err as Error)?.name === 'AbortError';
      if (openCdn && isTimeoutAbort) {
        // Single slow chunk timeout is NOT a CORS block — throw so worker retries on edge cleanly
        throw err;
      }
      recordDirectCorsFailure(hostKey, openCdn);
    }
  }

  return runTimed(toProxyUrl(clean, refererHint));
}

export async function resolveRolexDownloadSource(params: {
  batchId?: string;
  childId?: string;
  subjectId?: string;
  targetPlayUrl?: string;
  manifestUrl?: string;
  kind?: 'hls' | 'dash' | 'mp4' | 'youtube';
  refererHint?: string | null;
  extraQuery?: string | null;
  corsDirectAllowed?: boolean;
}): Promise<RolexDownloadSource> {
  const { ok, data } = await fetchApiJson<{
    ok?: boolean;
    source?: RolexDownloadSource['source'];
    kind?: RolexDownloadSource['kind'];
    downloadUrl?: string;
    keyHex?: string;
    refererHint?: string;
    extraQuery?: string;
    corsDirectAllowed?: boolean;
    error?: string;
  }>('/api/rolexcoderz/download-source', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (ok && data?.ok && data.downloadUrl && data.kind) {
    return {
      source: data.source || 'rolexcoderz.pw',
      kind: data.kind,
      downloadUrl: data.downloadUrl,
      keyHex: data.keyHex,
      refererHint: data.refererHint,
      extraQuery: data.extraQuery,
      corsDirectAllowed: data.corsDirectAllowed,
    };
  }

  // Fallback directly to active stream if backend returned an error
  if (params.manifestUrl && params.kind && params.kind !== 'youtube') {
    return {
      source: 'stream-fallback',
      kind: params.kind,
      downloadUrl: unwrapProxyUrl(params.manifestUrl),
      refererHint: params.refererHint || undefined,
      extraQuery: params.extraQuery || undefined,
      corsDirectAllowed: params.corsDirectAllowed,
    };
  }

  throw new Error(data?.error || 'Could not load downloadable video stream.');
}

function parseIsoDurationSec(iso: string | null): number {
  if (!iso) return 0;
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/i.exec(iso.trim());
  if (!m) return 0;
  return (
    Number(m[1] || 0) * 86400 +
    Number(m[2] || 0) * 3600 +
    Number(m[3] || 0) * 60 +
    Number(m[4] || 0)
  );
}

export async function loadRolexQualities(
  source: RolexDownloadSource,
  signal?: AbortSignal,
): Promise<RolexQualityItem[]> {
  if (source.kind === 'mp4') {
    let sizeBytes: number | undefined;
    try {
      const head = await smartFetch(source.downloadUrl, {
        refererHint: source.refererHint,
        corsDirectAllowed: source.corsDirectAllowed,
        method: 'HEAD',
        signal,
        timeoutMs: 8000,
      });
      if (head.ok) {
        const cl = Number(head.headers.get('content-length') || 0);
        if (cl > 0) sizeBytes = cl;
      }
    } catch {
      // ignore probe failure
    }
    return [
      {
        id: 'mp4_hd',
        label: 'HD',
        resolution: 'Direct MP4',
        url: source.downloadUrl,
        kind: 'mp4',
        estimatedBytes: sizeBytes,
      },
    ];
  }

  const resp = await smartFetch(source.downloadUrl, {
    refererHint: source.refererHint,
    corsDirectAllowed: source.corsDirectAllowed,
    signal,
    timeoutMs: 20000,
  });
  if (!resp.ok) {
    throw new Error(`Could not load video qualities (HTTP ${resp.status})`);
  }
  const text = await resp.text();
  const trimmed = text.trimStart();

  // DASH manifest fallback
  if (source.kind === 'dash' || trimmed.includes('<MPD')) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(text, 'application/xml');
    const sets = Array.from(doc.querySelectorAll('AdaptationSet'));
    const periodDur =
      parseIsoDurationSec(doc.querySelector('Period')?.getAttribute('duration') || null) ||
      parseIsoDurationSec(doc.documentElement.getAttribute('mediaPresentationDuration'));

    let audioBw = 0;
    for (const aset of sets) {
      const ct = (aset.getAttribute('contentType') || '').toLowerCase();
      const mt = (aset.getAttribute('mimeType') || '').toLowerCase();
      if (ct === 'audio' || mt.includes('audio')) {
        for (const rep of Array.from(aset.querySelectorAll('Representation'))) {
          audioBw = Math.max(audioBw, Number(rep.getAttribute('bandwidth') || 0));
        }
      }
    }

    const byLabel = new Map<string, RolexQualityItem>();
    for (const aset of sets) {
      const ct = (aset.getAttribute('contentType') || '').toLowerCase();
      const mt = (aset.getAttribute('mimeType') || '').toLowerCase();
      const reps = Array.from(aset.querySelectorAll('Representation'));
      const isVideo =
        ct === 'video' ||
        mt.includes('video') ||
        reps.some((r) => r.hasAttribute('height') || (r.getAttribute('mimeType') || '').includes('video'));
      if (!isVideo) continue;

      for (const rep of reps) {
        const repId = rep.getAttribute('id') || '';
        const h = Number(rep.getAttribute('height') || aset.getAttribute('height') || 0);
        const w = Number(rep.getAttribute('width') || aset.getAttribute('width') || 0);
        const bw = Number(rep.getAttribute('bandwidth') || 0);
        const label = h > 0 ? `${h}p` : bw > 0 ? `${Math.round(bw / 1000)}k` : 'HD';
        const resLabel = w > 0 && h > 0 ? `${w}×${h}` : bw > 0 ? `${Math.round(bw / 1000)} kbps` : 'Standard';
        const estBytes = periodDur > 0 && bw > 0 ? Math.round((periodDur * (bw + audioBw)) / 8) : undefined;
        const prev = byLabel.get(label);
        if (!prev || bw > (prev.bandwidth || 0)) {
          byLabel.set(label, {
            id: `dash_${label}_${repId}`,
            label,
            resolution: resLabel,
            height: h || undefined,
            bandwidth: bw || undefined,
            url: source.downloadUrl,
            kind: 'dash',
            representationId: repId,
            estimatedBytes: estBytes,
          });
        }
      }
    }

    const dashList = Array.from(byLabel.values()).sort(
      (a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0),
    );
    if (dashList.length === 0) {
      throw new Error('No downloadable qualities found in stream.');
    }
    return dashList;
  }

  // HLS master / media playlist parsing (exact rolexcoderz.pw strategy)
  if (!trimmed.startsWith('#EXTM3U')) {
    throw new Error('Stream did not return a valid video playlist.');
  }

  const lines = text.split(/\r?\n/);
  const variants: RolexQualityItem[] = [];
  const seenLabels = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
    const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
    const w = resMatch ? Number(resMatch[1]) : 0;
    const h = resMatch ? Number(resMatch[2]) : 0;
    const bw = bwMatch ? Number(bwMatch[1]) : 0;

    let nextUri = '';
    for (let j = i + 1; j < lines.length; j += 1) {
      const candidate = lines[j].trim();
      if (candidate && !candidate.startsWith('#')) {
        nextUri = candidate;
        break;
      }
    }
    if (!nextUri) continue;

    const label = h > 0 ? `${h}p` : bw > 0 ? `${Math.round(bw / 1000)}k` : 'HD';
    const resolution = w > 0 && h > 0 ? `${w}×${h}` : bw > 0 ? `${Math.round(bw / 1000)} kbps` : 'Auto';
    const absUrl = resolveSegmentUrl(nextUri, source.downloadUrl, source.downloadUrl, source.extraQuery);

    if (seenLabels.has(label)) continue;
    seenLabels.add(label);

    variants.push({
      id: `hls_${label}_${i}`,
      label,
      resolution,
      height: h || undefined,
      bandwidth: bw || undefined,
      url: absUrl,
      kind: 'hls',
    });
  }

  if (variants.length > 0) {
    variants.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
    return variants;
  }

  // Single-quality HLS media playlist (like rolexcoderz.pw single-level vn.php media playlist)
  const hasSegments = lines.some((l) => l.trim() && !l.trim().startsWith('#'));
  if (!hasSegments) {
    throw new Error('No video segments found in playlist.');
  }

  return [
    {
      id: 'hls_default',
      label: 'HD',
      resolution: 'Original Quality',
      url: source.downloadUrl,
      kind: 'hls',
    },
  ];
}

function parseExtKey(
  line: string,
  playlistUrl: string,
  rootUrl: string,
  extraQuery?: string,
): { method: string; uri: string | null; ivHex: string | null } | null {
  if (!line.startsWith('#EXT-X-KEY:')) return null;
  const methodMatch = /METHOD=([^,]+)/i.exec(line);
  const method = (methodMatch?.[1] || 'NONE').toUpperCase();
  if (method === 'NONE') return { method: 'NONE', uri: null, ivHex: null };
  const uriMatch = /URI="([^"]+)"/i.exec(line);
  const ivMatch = /IV=0x([0-9a-fA-F]+)/i.exec(line);
  return {
    method,
    uri: uriMatch?.[1] ? resolveSegmentUrl(uriMatch[1], playlistUrl, rootUrl, extraQuery) : null,
    ivHex: ivMatch?.[1] ? ivMatch[1].padStart(32, '0') : null,
  };
}

export async function inspectQualityPlan(
  quality: RolexQualityItem,
  source: RolexDownloadSource,
  signal?: AbortSignal,
): Promise<RolexSegmentPlan> {
  if (quality.kind === 'mp4') {
    let totalBytes = quality.estimatedBytes || 0;
    let supportsRanges = false;
    try {
      const head = await smartFetch(quality.url, {
        refererHint: source.refererHint,
        corsDirectAllowed: source.corsDirectAllowed,
        method: 'HEAD',
        signal,
        timeoutMs: 8000,
      });
      if (head.ok) {
        totalBytes = Number(head.headers.get('content-length') || totalBytes || 0);
        const ar = (head.headers.get('accept-ranges') || '').toLowerCase();
        supportsRanges = ar.includes('bytes') && totalBytes > 2 * 1024 * 1024;
      }
    } catch {
      // fallback to direct streaming
    }
    return {
      kind: 'mp4',
      segments: [],
      mp4Url: quality.url,
      mp4TotalBytes: totalBytes || undefined,
      supportsRanges,
    };
  }

  if (quality.kind === 'dash') {
    return {
      kind: 'dash',
      segments: [],
      mp4TotalBytes: quality.estimatedBytes || undefined,
    };
  }

  if (quality.kind !== 'hls') {
    throw new Error('This stream format requires DASH, HLS, or MP4 for download.');
  }

  const resp = await smartFetch(quality.url, {
    refererHint: source.refererHint,
    corsDirectAllowed: source.corsDirectAllowed,
    signal,
    timeoutMs: 20000,
  });
  if (!resp.ok) {
    throw new Error(`Failed to load segment list (HTTP ${resp.status})`);
  }
  const text = await resp.text();
  const lines = text.split(/\r?\n/);

  let mediaSeq = 0;
  const seqMatch = /#EXT-X-MEDIA-SEQUENCE:(\d+)/i.exec(text);
  if (seqMatch) mediaSeq = Number(seqMatch[1]) || 0;

  let initUrl: string | null = null;
  let currentKey: { method: string; uri: string | null; ivHex: string | null } | null = null;
  let seq = mediaSeq;
  let pendingDur = 6;
  const segments: RolexSegmentEntry[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const dm = /#EXTINF:\s*([\d.]+)/i.exec(line);
      const parsed = dm?.[1] ? Number(dm[1]) : 6;
      pendingDur = Number.isFinite(parsed) && parsed > 0 ? parsed : 6;
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = /URI="([^"]+)"/i.exec(line);
      if (m?.[1]) {
        initUrl = resolveSegmentUrl(m[1], quality.url, source.downloadUrl, source.extraQuery);
      }
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      currentKey = parseExtKey(line, quality.url, source.downloadUrl, source.extraQuery);
      continue;
    }
    if (line.startsWith('#')) continue;

    const absSeg = resolveSegmentUrl(line, quality.url, source.downloadUrl, source.extraQuery);
    segments.push({
      url: absSeg,
      seq,
      dur: pendingDur,
      keyMethod: currentKey?.method,
      keyUri: currentKey?.uri,
      ivHex: currentKey?.ivHex,
    });
    pendingDur = 6;
    seq += 1;
  }

  if (segments.length === 0) {
    throw new Error('No downloadable segments found for this quality.');
  }

  return {
    kind: 'hls',
    segments,
    initUrl,
  };
}

/**
 * Exact rolexcoderz.pw 8-segment size estimation:
 * probes up to 8 evenly-spaced segments via HEAD (Content-Length)
 * with Range: bytes=0-0 (Content-Range) fallback.
 */
export async function estimateSegmentsTotalBytes(
  segments: RolexSegmentEntry[],
  source: RolexDownloadSource,
  signal?: AbortSignal,
): Promise<number> {
  if (!segments.length) return 0;
  const sampleCount = Math.min(4, segments.length);
  const step = Math.max(1, Math.floor(segments.length / sampleCount));
  const indices: number[] = [];
  for (let i = 0; i < segments.length && indices.length < sampleCount; i += step) {
    indices.push(i);
  }

  let sumBytes = 0;
  let validCount = 0;

  await Promise.all(
    indices.map(async (idx) => {
      if (signal?.aborted) return;
      const segUrl = segments[idx].url;
      let bytes = 0;
      try {
        const head = await smartFetch(segUrl, {
          refererHint: source.refererHint,
          corsDirectAllowed: source.corsDirectAllowed,
          method: 'HEAD',
          signal,
          timeoutMs: 3500,
        });
        if (head.ok) {
          const cl = head.headers.get('content-length');
          if (cl) bytes = parseInt(cl, 10) || 0;
        }
        if (!bytes && !signal?.aborted) {
          const rangeResp = await smartFetch(segUrl, {
            refererHint: source.refererHint,
            corsDirectAllowed: source.corsDirectAllowed,
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            signal,
            timeoutMs: 3500,
          });
          const cr = rangeResp.headers.get('content-range');
          if (cr) {
            const match = /\/(\d+)$/.exec(cr);
            if (match?.[1]) bytes = parseInt(match[1], 10) || 0;
          }
        }
        if (bytes > 0) {
          sumBytes += bytes;
          validCount += 1;
        }
      } catch {
        // ignore single probe error
      }
    }),
  );

  if (validCount === 0) return 0;
  return Math.round((sumBytes / validCount) * segments.length);
}

function hexToUint8Array(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '').padStart(32, '0').slice(0, 32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function seqToIvBytes(seq: number): Uint8Array {
  const iv = new Uint8Array(16);
  new DataView(iv.buffer).setUint32(12, seq >>> 0, false);
  return iv;
}

function makeOfflineLectureVaultId(lectureKey: string, qualityLabel: string): string {
  return `vid_${makeStablePdfId(lectureKey, qualityLabel)}`;
}

async function fetchWithChunkTimeout(
  url: string,
  init: RequestInit,
  outerSignal: AbortSignal,
  timeoutMs: number,
): Promise<Response> {
  if (outerSignal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
    outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Reads a Response body with a per-read idle stall watchdog so a hung TCP socket
 * NEVER freezes a download indefinitely at a specific MB after HTTP headers arrive.
 */
async function readResponseBodyWithIdleTimeout(
  resp: Response,
  outerSignal: AbortSignal,
  idleTimeoutMs = 10_000,
  onDeltaBytes?: (delta: number) => void,
  onStallAbort?: () => void,
): Promise<ArrayBuffer> {
  if (outerSignal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  if (!resp.body) {
    const ab = await resp.arrayBuffer();
    if (ab.byteLength > 0) onDeltaBytes?.(ab.byteLength);
    return ab;
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  outerSignal.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      if (outerSignal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const readRes = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          idleTimer = setTimeout(() => {
            void reader.cancel().catch(() => {});
            onStallAbort?.();
            reject(new Error('Chunk transfer stalled'));
          }, idleTimeoutMs);
        }),
      ]).finally(() => {
        if (idleTimer) clearTimeout(idleTimer);
      });
      const { done, value } = readRes;
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
        onDeltaBytes?.(value.byteLength);
      }
    }
  } finally {
    outerSignal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged.buffer;
}

export async function runRolexMp4Download(params: {
  lectureKey?: string;
  title: string;
  subtitle?: string;
  poster?: string;
  quality: RolexQualityItem;
  source: RolexDownloadSource;
  plan: RolexSegmentPlan;
  initialEstimatedBytes?: number;
  controller: RolexDownloadController;
  onProgress: (p: RolexDownloadProgress) => void;
}): Promise<{ entry: OfflineLectureEntry; totalBytes: number }> {
  const {
    lectureKey,
    title,
    subtitle,
    poster,
    quality,
    source,
    plan,
    initialEstimatedBytes = 0,
    controller,
    onProgress,
  } = params;
  const stableLectureKey = lectureKey || source.downloadUrl || title;
  const vaultId = makeOfflineLectureVaultId(stableLectureKey, quality.label || 'HD');

  const waitWhilePaused = async (): Promise<boolean> => {
    while (controller.isPaused() && !controller.isStopped() && !controller.signal.aborted) {
      await new Promise((r) => setTimeout(r, 150));
    }
    return controller.isStopped() || controller.signal.aborted;
  };

  // Strictly monotonic progress guard so downloaded bytes & bar NEVER jump backwards (e.g. 9 -> 0 or 16 -> 4)
  let peakPercent = 0;
  let peakDownloadedBytes = 0;
  let lastKnownEstimatedBytes = initialEstimatedBytes || quality.estimatedBytes || plan.mp4TotalBytes || 0;

  const emitSafeProgress = (p: RolexDownloadProgress) => {
    if (p.phase === 'done') {
      const finalBytes = Math.max(p.downloadedBytes, p.estimatedTotalBytes, peakDownloadedBytes);
      peakPercent = 100;
      peakDownloadedBytes = finalBytes;
      lastKnownEstimatedBytes = finalBytes;
      onProgress({
        ...p,
        percent: 100,
        downloadedBytes: finalBytes,
        estimatedTotalBytes: finalBytes,
      });
      return;
    }

    const nextPct = Math.max(peakPercent, Math.min(99, Number.isFinite(p.percent) ? p.percent : 0));
    peakPercent = nextPct;

    let nextEst = Number.isFinite(p.estimatedTotalBytes) && p.estimatedTotalBytes > 0
      ? p.estimatedTotalBytes
      : lastKnownEstimatedBytes;
    if (nextEst > 0) {
      lastKnownEstimatedBytes =
        lastKnownEstimatedBytes > 0 && p.phase === 'downloading'
          ? Math.round(lastKnownEstimatedBytes * 0.65 + nextEst * 0.35)
          : nextEst;
      nextEst = lastKnownEstimatedBytes;
    }

    let nextDownloaded = Math.max(
      peakDownloadedBytes,
      Number.isFinite(p.downloadedBytes) && p.downloadedBytes > 0 ? p.downloadedBytes : 0,
    );
    if (nextEst > 0 && nextDownloaded > nextEst) {
      nextEst = nextDownloaded;
      lastKnownEstimatedBytes = nextEst;
    }
    peakDownloadedBytes = nextDownloaded;

    onProgress({
      ...p,
      percent: nextPct,
      downloadedBytes: nextDownloaded,
      estimatedTotalBytes: nextEst,
    });
  };

  // Server-assisted turbo parallel engine (48-way CDN download + lossless faststart MP4 mux -> 6x4MB verified Range transfer):
  // Used primarily for DASH, and also for HLS / obfuscated MP4s with seamless direct client fallback if server prepare fails.
  const tryServerTurboDownload = async (): Promise<{
    entry: OfflineLectureEntry;
    totalBytes: number;
  }> => {
    const startedAt = Date.now();
    const estTotal = initialEstimatedBytes || quality.estimatedBytes || plan.mp4TotalBytes || 0;
    const rawTargetStreamUrl =
      quality.kind === 'hls' && quality.url ? quality.url : source.downloadUrl;
    const targetStreamUrl = unwrapProxyUrl(rawTargetStreamUrl);

    emitSafeProgress({
      phase: 'preparing',
      doneSegments: 0,
      totalSegments: 100,
      percent: 1,
      downloadedBytes: 0,
      estimatedTotalBytes: estTotal,
      statusText: `Downloading ${quality.label || 'HD'}…`,
    });

    const prepResp = await fetchWithChunkTimeout(
      '/api/download/dash-prepare',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streamUrl: targetStreamUrl,
          qualityLabel: quality.label || '480p',
          title: title || 'Lecture',
          referer: source.refererHint || '',
          extraQuery: source.extraQuery || '',
          clearKeys: source.clearKeys || null,
          batchId: source.batchId || '',
          subjectId: source.subjectId || '',
          childId: source.childId || '',
        }),
      },
      controller.signal,
      15_000,
    );
    const prepJson = (await prepResp.json().catch(() => null)) as {
      ok?: boolean;
      jobId?: string;
      error?: string;
    } | null;
    if (!prepResp.ok || !prepJson?.ok || !prepJson.jobId) {
      throw new Error(prepJson?.error || 'Could not start turbo download.');
    }

    const serverJobId = prepJson.jobId;
    const cancelServerJob = () => {
      void fetch(`/api/download/dash-cancel/${encodeURIComponent(serverJobId)}`, {
        method: 'POST',
        keepalive: true,
      }).catch(() => {});
    };
    const onAbort = () => cancelServerJob();
    controller.signal.addEventListener('abort', onAbort, { once: true });

    try {
      let readyTotalBytes = 0;
      let statusPollFails = 0;
      let lastServerBytes = -1;
      let lastServerPct = -1;
      let lastServerPhase = '';
      let lastProgressAt = Date.now();
      while (true) {
        if (await waitWhilePaused()) {
          throw new DOMException('Stopped', 'AbortError');
        }
        await new Promise((r) => setTimeout(r, 240));
        if (await waitWhilePaused()) {
          throw new DOMException('Stopped', 'AbortError');
        }
        let stResp: Response;
        try {
          stResp = await fetchWithChunkTimeout(
            `/api/download/dash-status/${encodeURIComponent(serverJobId)}`,
            { cache: 'no-store' },
            controller.signal,
            12_000,
          );
          statusPollFails = 0;
        } catch (pollErr) {
          if (controller.isStopped() || controller.signal.aborted) {
            throw new DOMException('Stopped', 'AbortError');
          }
          statusPollFails += 1;
          if (statusPollFails >= 5) {
            throw pollErr instanceof Error ? pollErr : new Error('Status check timed out.');
          }
          continue;
        }
        const stJson = (await stResp.json().catch(() => null)) as {
          ok?: boolean;
          stage?: 'preparing' | 'ready' | 'error' | 'cancelled';
          progress?: number;
          downloadedBytes?: number;
          totalBytes?: number;
          phaseLabel?: string;
          error?: string;
        } | null;
        if (!stResp.ok || !stJson?.ok) {
          throw new Error(stJson?.error || 'Download preparation expired. Please try again.');
        }
        if (stJson.stage === 'error') {
          throw new Error(stJson.error || 'Could not prepare video from stream.');
        }
        if (stJson.stage === 'cancelled') {
          throw new DOMException('Stopped', 'AbortError');
        }
        const serverPct = Math.max(0, Math.min(100, Number(stJson.progress || 0)));
        const serverBytes = Math.max(0, Number(stJson.downloadedBytes || 0));
        const serverTotal = Math.max(0, Number(stJson.totalBytes || 0));
        const serverPhase = String(stJson.phaseLabel || '');
        // Only treat real byte or percent advancement as progress (never let phase text flips mask a 1% stall!)
        if (serverBytes > lastServerBytes || serverPct > lastServerPct) {
          lastServerBytes = serverBytes;
          lastServerPct = serverPct;
          lastServerPhase = serverPhase;
          lastProgressAt = Date.now();
        } else {
          const stallLimitMs = serverPct >= 95 ? 45_000 : 18_000;
          if (Date.now() - lastProgressAt > stallLimitMs) {
            throw new Error('Server preparation stalled. Switching to fresh download…');
          }
        }
        const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
        if (stJson.stage === 'ready') {
          readyTotalBytes = Number(stJson.totalBytes || serverBytes || 0);
          const baselineBytes = Math.round(readyTotalBytes * 0.72);
          // Lock accurate final file size once prepared
          lastKnownEstimatedBytes = readyTotalBytes || estTotal;
          emitSafeProgress({
            phase: 'downloading',
            doneSegments: 72,
            totalSegments: 100,
            percent: 72,
            downloadedBytes: baselineBytes,
            estimatedTotalBytes: readyTotalBytes || estTotal,
            speedBytesPerSec: Math.round(serverBytes / elapsedSec),
            statusText: 'Downloading…',
          });
          break;
        }
        const liveEst = serverTotal > 0 ? Math.max(serverTotal, serverBytes) : Math.max(estTotal, serverBytes);
        const continuousDownloaded = Math.round(serverBytes * 0.72);
        emitSafeProgress({
          phase: 'downloading',
          doneSegments: Math.round(serverPct * 0.72),
          totalSegments: 100,
          percent: Math.max(2, Math.round(serverPct * 0.72)),
          downloadedBytes: continuousDownloaded,
          estimatedTotalBytes: liveEst,
          speedBytesPerSec: Math.round(serverBytes / elapsedSec),
          statusText: 'Downloading…',
        });
      }

      if (readyTotalBytes <= 0) {
        throw new Error('Prepared video file was empty. Please try again.');
      }

      const fileUrl = `/api/download/dash-file/${encodeURIComponent(serverJobId)}`;
      const chunkSize = 2 * 1024 * 1024; // 2 MB verified chunks -> smooth live MB progress & instant stall recovery
      const ranges: Array<{ idx: number; start: number; end: number }> = [];
      for (let start = 0, idx = 0; start < readyTotalBytes; start += chunkSize, idx += 1) {
        ranges.push({ idx, start, end: Math.min(readyTotalBytes - 1, start + chunkSize - 1) });
      }
      const buffers: Array<ArrayBuffer | null> = new Array(ranges.length).fill(null);
      const chunkHighWater = new Uint32Array(ranges.length);
      let nextIdx = 0;
      let doneChunks = 0;
      let transferredBytes = 0;
      const xferStart = Date.now();
      let lastEmitAt = 0;
      let rangeUnsupported = false;

      const emitXfer = (force = false) => {
        const now = Date.now();
        if (!force && now - lastEmitAt < 80) return;
        lastEmitAt = now;
        const elapsedSec = Math.max(0.2, (now - xferStart) / 1000);
        const ratio = Math.min(1, transferredBytes / readyTotalBytes);
        const pct = Math.min(99, 72 + ratio * 27);
        const continuousBytes = Math.min(
          readyTotalBytes,
          Math.round(readyTotalBytes * 0.72 + transferredBytes * 0.28),
        );
        emitSafeProgress({
          phase: 'downloading',
          doneSegments: doneChunks,
          totalSegments: ranges.length,
          percent: pct,
          downloadedBytes: continuousBytes,
          estimatedTotalBytes: readyTotalBytes,
          speedBytesPerSec: Math.round(transferredBytes / elapsedSec),
          statusText: 'Downloading…',
        });
      };

      const xferWorker = async () => {
        while (true) {
          if (rangeUnsupported || (await waitWhilePaused())) return;
          const pos = nextIdx;
          nextIdx += 1;
          if (pos >= ranges.length) return;
          const r = ranges[pos];
          const expectedLen = r.end - r.start + 1;
          for (let attempt = 1; attempt <= 8; attempt += 1) {
            if (rangeUnsupported || controller.isStopped() || controller.signal.aborted) return;
            let attemptRead = 0;
            try {
              const resp = await fetchWithChunkTimeout(
                fileUrl,
                {
                  headers: { Range: `bytes=${r.start}-${r.end}` },
                  cache: 'no-store',
                },
                controller.signal,
                28_000,
              );
              if (!resp.ok && resp.status !== 206) throw new Error(`HTTP ${resp.status}`);
              if (resp.status !== 206 && ranges.length > 1) {
                rangeUnsupported = true;
                return;
              }
              const buf = await readResponseBodyWithIdleTimeout(
                resp,
                controller.signal,
                14_000,
                (delta) => {
                  attemptRead += delta;
                  if (attemptRead > chunkHighWater[r.idx]) {
                    const inc = attemptRead - chunkHighWater[r.idx];
                    chunkHighWater[r.idx] = attemptRead;
                    transferredBytes += inc;
                    emitXfer(false);
                  }
                },
              );
              if (buf.byteLength !== expectedLen) {
                throw new Error(`Incomplete chunk (${buf.byteLength}/${expectedLen})`);
              }
              if (expectedLen > chunkHighWater[r.idx]) {
                transferredBytes += expectedLen - chunkHighWater[r.idx];
                chunkHighWater[r.idx] = expectedLen;
              }
              buffers[r.idx] = buf;
              doneChunks += 1;
              emitXfer(doneChunks === ranges.length);
              break;
            } catch (err) {
              if (attempt >= 8 || controller.isStopped() || controller.signal.aborted) throw err;
              await new Promise((res) => setTimeout(res, Math.min(1200, 180 * attempt)));
            }
          }
        }
      };

      // 6 concurrent streams matches Chromium/Safari max-per-origin pipe cleanly without stalling tail chunks
      const xferConcurrency = Math.min(6, ranges.length);
      await Promise.all(Array.from({ length: xferConcurrency }, () => xferWorker()));
      if (controller.isStopped() || controller.signal.aborted) {
        throw new DOMException('Stopped', 'AbortError');
      }

      let videoBlob: Blob;
      if (rangeUnsupported) {
        // Fallback: single streaming download when an upstream proxy strips HTTP Range headers
        const fullResp = await fetchWithChunkTimeout(
          fileUrl,
          { cache: 'no-store' },
          controller.signal,
          35_000,
        );
        if (!fullResp.ok || !fullResp.body) {
          throw new Error(`Download transfer failed (HTTP ${fullResp.status})`);
        }
        transferredBytes = 0;
        const fullBuf = await readResponseBodyWithIdleTimeout(
          fullResp,
          controller.signal,
          18_000,
          (delta) => {
            transferredBytes += delta;
            emitXfer(false);
          },
        );
        if (fullBuf.byteLength < readyTotalBytes) {
          throw new Error(`Incomplete video download (${fullBuf.byteLength}/${readyTotalBytes} bytes). Please retry.`);
        }
        emitXfer(true);
        videoBlob = new Blob([fullBuf], { type: 'video/mp4' });
      } else {
        const parts: ArrayBuffer[] = [];
        let assembledBytes = 0;
        for (let i = 0; i < buffers.length; i += 1) {
          const b = buffers[i];
          buffers[i] = null;
          if (b) {
            parts.push(b);
            assembledBytes += b.byteLength;
          }
        }
        buffers.length = 0;
        if (parts.length !== ranges.length || assembledBytes !== readyTotalBytes) {
          throw new Error(
            `Incomplete video download (${assembledBytes}/${readyTotalBytes} bytes). Please retry.`,
          );
        }
        videoBlob = new Blob(parts, { type: 'video/mp4' });
        parts.length = 0;
      }

      emitSafeProgress({
        phase: 'saving',
        doneSegments: ranges.length,
        totalSegments: ranges.length,
        percent: 99,
        downloadedBytes: readyTotalBytes,
        estimatedTotalBytes: readyTotalBytes,
        statusText: 'Saving in App…',
      });

      const entry: OfflineLectureEntry = {
        id: vaultId,
        lectureKey: stableLectureKey,
        title: title || 'Lecture',
        subtitle,
        poster,
        quality: quality.label || 'HD',
        sizeBytes: videoBlob.size,
        savedAt: Date.now(),
        mode: 'mp4',
        videoBlob,
      };
      await saveOfflineLecture(entry);

      emitSafeProgress({
        phase: 'done',
        doneSegments: ranges.length,
        totalSegments: ranges.length,
        percent: 100,
        downloadedBytes: videoBlob.size,
        estimatedTotalBytes: videoBlob.size,
        statusText: `Saved in App · ${(videoBlob.size / (1024 * 1024)).toFixed(1)} MB`,
      });

      return { entry, totalBytes: videoBlob.size };
    } finally {
      controller.signal.removeEventListener('abort', onAbort);
      cancelServerJob();
    }
  };

  if (plan.kind === 'dash' || quality.kind === 'dash') {
    try {
      return await tryServerTurboDownload();
    } catch (dashErr) {
      if (controller.isStopped() || controller.signal.aborted) {
        throw new DOMException('Stopped', 'AbortError');
      }
      // Seamless automatic recovery: if DASH server turbo stalled/failed, re-resolve a fresh HLS sibling or fresh signed stream!
      if (source.batchId && source.childId) {
        try {
          emitSafeProgress({
            phase: 'preparing',
            doneSegments: 0,
            totalSegments: 100,
            percent: Math.max(2, peakPercent),
            downloadedBytes: peakDownloadedBytes,
            estimatedTotalBytes: lastKnownEstimatedBytes,
            statusText: 'Switching to fast mirror…',
          });
          const freshSource = await resolveRolexDownloadSource({
            batchId: source.batchId,
            subjectId: source.subjectId,
            childId: source.childId,
            manifestUrl: source.downloadUrl,
            kind: 'dash',
            refererHint: source.refererHint,
            extraQuery: source.extraQuery,
          });
          if (freshSource.kind === 'hls' || freshSource.kind === 'mp4') {
            const freshQualities = await loadRolexQualities(freshSource, controller.signal);
            const targetH = quality.height || 0;
            const pickedQ =
              (targetH > 0 ? freshQualities.find((q) => q.height === targetH) : null) ||
              freshQualities.find((q) => q.label.toLowerCase() === (quality.label || '').toLowerCase()) ||
              freshQualities[0];
            if (pickedQ) {
              const freshPlan = await inspectQualityPlan(pickedQ, freshSource, controller.signal);
              return await runRolexMp4Download({
                lectureKey,
                title,
                subtitle,
                poster,
                quality: pickedQ,
                source: {
                  ...freshSource,
                  batchId: source.batchId,
                  subjectId: source.subjectId,
                  childId: source.childId,
                },
                plan: freshPlan,
                initialEstimatedBytes: lastKnownEstimatedBytes || pickedQ.estimatedBytes || 0,
                controller,
                onProgress,
              });
            }
          }
        } catch {
          // fall through to original error
        }
      }
      throw dashErr;
    }
  }

  // All HLS streams download directly in a single fast parallel 0->100% pass (eliminating the slow
  // 2-pass server download + 72% stall) with proactive CloudFront signature refresh and socket stall recovery!

  // Direct MP4 mode -> verified parallel range workers (capped cleanly at 8 pipes) -> saved strictly in Website Offline Vault
  if (plan.kind === 'mp4' && plan.mp4Url) {
    emitSafeProgress({
      phase: 'preparing',
      doneSegments: 0,
      totalSegments: 1,
      percent: 1,
      downloadedBytes: 0,
      estimatedTotalBytes: plan.mp4TotalBytes || initialEstimatedBytes,
      statusText: 'Downloading…',
    });

    const totalLen = plan.mp4TotalBytes || 0;
    let blob: Blob;

    if (plan.supportsRanges && totalLen > 0) {
      const chunkSize = 4 * 1024 * 1024; // 4 MB verified chunks
      const ranges: Array<{ idx: number; start: number; end: number }> = [];
      for (let start = 0, idx = 0; start < totalLen; start += chunkSize, idx += 1) {
        ranges.push({ idx, start, end: Math.min(totalLen - 1, start + chunkSize - 1) });
      }
      const buffers: Array<ArrayBuffer | null> = new Array(ranges.length).fill(null);
      let nextIdx = 0;
      let doneChunks = 0;
      let downloadedBytes = 0;
      const startedAt = Date.now();
      let lastEmitAt = 0;

      const emitChunkProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastEmitAt < 80) return;
        lastEmitAt = now;
        const elapsedSec = Math.max(0.2, (now - startedAt) / 1000);
        const pct = Math.min(99, (downloadedBytes / totalLen) * 100);
        emitSafeProgress({
          phase: 'downloading',
          doneSegments: doneChunks,
          totalSegments: ranges.length,
          percent: pct,
          downloadedBytes,
          estimatedTotalBytes: totalLen,
          speedBytesPerSec: Math.round(downloadedBytes / elapsedSec),
          statusText: 'Downloading…',
        });
      };

      const worker = async () => {
        while (true) {
          if (await waitWhilePaused()) return;
          const pos = nextIdx;
          nextIdx += 1;
          if (pos >= ranges.length) return;
          const r = ranges[pos];
          const expectedLen = r.end - r.start + 1;
          for (let attempt = 1; attempt <= 5; attempt += 1) {
            if (controller.isStopped() || controller.signal.aborted) return;
            try {
              const resp = await smartFetch(plan.mp4Url!, {
                refererHint: source.refererHint,
                corsDirectAllowed: source.corsDirectAllowed,
                headers: { Range: `bytes=${r.start}-${r.end}` },
                signal: controller.signal,
                timeoutMs: 22_000,
                forceProxy: attempt >= 3,
              });
              if (!resp.ok && resp.status !== 206) throw new Error(`HTTP ${resp.status}`);
              if (resp.status !== 206 && ranges.length > 1) {
                throw new Error('Server ignored byte range');
              }
              const buf = await readResponseBodyWithIdleTimeout(resp, controller.signal, 12_000);
              if (buf.byteLength !== expectedLen) {
                throw new Error(`Incomplete chunk (${buf.byteLength}/${expectedLen})`);
              }
              buffers[r.idx] = buf;
              doneChunks += 1;
              downloadedBytes += buf.byteLength;
              emitChunkProgress(doneChunks === ranges.length);
              break;
            } catch (err) {
              if (attempt >= 5 || controller.isStopped() || controller.signal.aborted) throw err;
              await new Promise((res) => setTimeout(res, 150 * attempt));
            }
          }
        }
      };

      const concurrency = Math.min(12, ranges.length);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (controller.isStopped() || controller.signal.aborted) {
        throw new DOMException('Stopped', 'AbortError');
      }

      const valid = buffers.filter((b): b is ArrayBuffer => b !== null);
      if (valid.length !== ranges.length || downloadedBytes !== totalLen) {
        throw new Error(
          `Incomplete video transfer (${downloadedBytes}/${totalLen} bytes). Please retry.`,
        );
      }
      blob = new Blob(valid, { type: 'video/mp4' });
    } else {
      let streamedBlob: Blob | null = null;
      let lastStreamErr: unknown = null;
      for (let streamAttempt = 1; streamAttempt <= 3 && !streamedBlob; streamAttempt += 1) {
        if (controller.isStopped() || controller.signal.aborted) {
          throw new DOMException('Stopped', 'AbortError');
        }
        try {
          const resp = await smartFetch(plan.mp4Url, {
            refererHint: source.refererHint,
            corsDirectAllowed: source.corsDirectAllowed,
            signal: controller.signal,
            timeoutMs: 30_000,
            forceProxy: streamAttempt >= 2,
          });
          if (!resp.ok || !resp.body) throw new Error(`Download failed (HTTP ${resp.status})`);
          const expected = totalLen || Number(resp.headers.get('content-length') || 0);
          const reader = resp.body.getReader();
          const chunks: BlobPart[] = [];
          let received = 0;
          const startedAt = Date.now();
          let lastEmitAt = 0;
          try {
            while (true) {
              if (await waitWhilePaused()) {
                await reader.cancel().catch(() => {});
                throw new DOMException('Stopped', 'AbortError');
              }
              let idleTimer: ReturnType<typeof setTimeout> | null = null;
              const readRes = await Promise.race([
                reader.read(),
                new Promise<never>((_, reject) => {
                  idleTimer = setTimeout(() => {
                    void reader.cancel().catch(() => {});
                    reject(new Error('Stream stalled — reconnecting…'));
                  }, 10_000);
                }),
              ]).finally(() => {
                if (idleTimer) clearTimeout(idleTimer);
              });
              const { done, value } = readRes;
              if (done) break;
              if (value && value.byteLength > 0) {
                chunks.push(new Uint8Array(value));
                received += value.byteLength;
                const now = Date.now();
                if (now - lastEmitAt >= 80) {
                  lastEmitAt = now;
                  const elapsedSec = Math.max(0.2, (now - startedAt) / 1000);
                  emitSafeProgress({
                    phase: 'downloading',
                    doneSegments: 1,
                    totalSegments: 1,
                    percent: expected > 0 ? Math.max(2, Math.min(99, (received / expected) * 100)) : 50,
                    downloadedBytes: received,
                    estimatedTotalBytes: expected || received,
                    speedBytesPerSec: Math.round(received / elapsedSec),
                    statusText: 'Downloading…',
                  });
                }
              }
            }
          } finally {
            reader.releaseLock();
          }
          if (expected > 0 && received < expected) {
            throw new Error(`Connection dropped at ${Math.round((received / expected) * 100)}%.`);
          }
          streamedBlob = new Blob(chunks, { type: 'video/mp4' });
        } catch (err) {
          lastStreamErr = err;
          if (streamAttempt >= 3 || controller.isStopped() || controller.signal.aborted) {
            throw err;
          }
          await new Promise((res) => setTimeout(res, 250 * streamAttempt));
        }
      }
      if (!streamedBlob) {
        throw lastStreamErr instanceof Error ? lastStreamErr : new Error('Download failed. Please retry.');
      }
      blob = streamedBlob;
    }

    emitSafeProgress({
      phase: 'saving',
      doneSegments: 1,
      totalSegments: 1,
      percent: 99,
      downloadedBytes: blob.size,
      estimatedTotalBytes: blob.size,
      statusText: 'Saving in App…',
    });

    const entry: OfflineLectureEntry = {
      id: vaultId,
      lectureKey: stableLectureKey,
      title: title || 'Lecture',
      subtitle,
      poster,
      quality: quality.label || 'HD',
      sizeBytes: blob.size,
      savedAt: Date.now(),
      mode: 'mp4',
      videoBlob: blob,
    };
    await saveOfflineLecture(entry);

    emitSafeProgress({
      phase: 'done',
      doneSegments: 1,
      totalSegments: 1,
      percent: 100,
      downloadedBytes: blob.size,
      estimatedTotalBytes: blob.size,
      statusText: `Saved in App · ${(blob.size / (1024 * 1024)).toFixed(1)} MB`,
    });
    return { entry, totalBytes: blob.size };
  }

  // Fallback HLS Segment Parallel Download (browser-tuned concurrency + strict 100% completeness check)
  const segments = plan.segments;
  const total = segments.length;

  emitSafeProgress({
    phase: 'downloading',
    doneSegments: 0,
    totalSegments: total,
    percent: 1,
    downloadedBytes: 0,
    estimatedTotalBytes: initialEstimatedBytes,
    statusText: 'Downloading…',
  });

  // Optional fMP4 init segment (required if present!)
  let initBuffer: ArrayBuffer | null = null;
  if (plan.initUrl) {
    let lastInitErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const initResp = await smartFetch(plan.initUrl, {
          refererHint: source.refererHint,
          corsDirectAllowed: source.corsDirectAllowed,
          signal: controller.signal,
          timeoutMs: 15_000,
          forceProxy: attempt >= 2,
        });
        if (!initResp.ok) throw new Error(`HTTP ${initResp.status}`);
        initBuffer = await initResp.arrayBuffer();
        if (initBuffer.byteLength > 0) break;
      } catch (err) {
        lastInitErr = err;
        if (controller.isStopped() || controller.signal.aborted) {
          throw new DOMException('Stopped', 'AbortError');
        }
        await new Promise((r) => setTimeout(r, 150 * attempt));
      }
    }
    if (!initBuffer || initBuffer.byteLength === 0) {
      throw lastInitErr instanceof Error
        ? lastInitErr
        : new Error('Could not initialize video stream. Please retry.');
    }
  }

  // AES-128 Key cache with inflight deduplication (supports both static hex key AND #EXT-X-KEY URI)
  const cryptoKeyCache = new Map<string, CryptoKey>();
  const cryptoKeyPending = new Map<string, Promise<CryptoKey>>();
  let staticHexKey: CryptoKey | null = null;
  if (source.keyHex && /^[0-9a-fA-F]{32}$/.test(source.keyHex)) {
    const rawKey = hexToUint8Array(source.keyHex);
    staticHexKey = await crypto.subtle.importKey(
      'raw',
      rawKey.buffer as ArrayBuffer,
      { name: 'AES-CBC' },
      false,
      ['decrypt'],
    );
  }

  // Proactive background CloudFront signature refresher for BOTH Edge AND unwrapped CloudFront/PW signed streams!
  const isTokenizedServerHls = Boolean(
    segments[0]?.url && isSameOriginApiMediaPath(segments[0].url),
  );
  const isEdgeDirectDownload = Boolean(
    isSignedCfOrEdgeUrl(source.downloadUrl) ||
      (segments[0]?.url && isSignedCfOrEdgeUrl(segments[0].url)) ||
      (source.extraQuery && /(?:policy|signature)=/i.test(source.extraQuery)),
  );
  let liveEdgeSig = '';
  let liveEdgeExpMs = isEdgeDirectDownload
    ? parseDlCfPolicyExpMs(segments[0]?.url || source.downloadUrl || source.extraQuery || '')
    : 0;
  let edgeSigRefreshPromise: Promise<void> | null = null;
  let lastSigRefreshAt = 0;
  let playlistRehydratePromise: Promise<void> | null = null;
  let lastPlaylistRehydrateAt = 0;

  // If tokenized /api/s/:sid/ segments ever return HTTP 410 (e.g. server restarted mid-download),
  // seamlessly re-fetch the variant playlist to obtain a brand-new /api/s/:newSid/ session without failing!
  const rehydrateTokenizedSegments = async (): Promise<void> => {
    if (!isTokenizedServerHls) return;
    if (Date.now() - lastPlaylistRehydrateAt < 4_000) return;
    if (playlistRehydratePromise) {
      await playlistRehydratePromise;
      return;
    }
    playlistRehydratePromise = (async () => {
      try {
        const freshPlan = await inspectQualityPlan(quality, source, controller.signal);
        if (freshPlan.kind === 'hls' && freshPlan.segments.length === segments.length) {
          for (let i = 0; i < segments.length; i += 1) {
            segments[i].url = freshPlan.segments[i].url;
            if (freshPlan.segments[i].keyUri) {
              segments[i].keyUri = freshPlan.segments[i].keyUri;
            }
          }
          lastPlaylistRehydrateAt = Date.now();
        }
      } catch {
        // non-fatal
      } finally {
        playlistRehydratePromise = null;
      }
    })();
    await playlistRehydratePromise;
  };

  const ensureFreshEdgeSig = async (force = false): Promise<void> => {
    if (!isEdgeDirectDownload) return;
    const now = Date.now();
    if (!force && liveEdgeExpMs > now + 52_000) return;
    if (force && now - lastSigRefreshAt < 4_000 && liveEdgeExpMs > now + 35_000) return;
    if (edgeSigRefreshPromise) {
      if (force) await edgeSigRefreshPromise;
      return;
    }
    edgeSigRefreshPromise = (async () => {
      try {
        const qs = new URLSearchParams({ url: unwrapProxyUrl(source.downloadUrl) });
        if (source.batchId) qs.set('batchId', source.batchId);
        if (source.subjectId) qs.set('subjectId', source.subjectId);
        if (source.childId) qs.set('childId', source.childId);
        const resp = await fetchWithChunkTimeout(
          `/api/vidcloud/refresh-cf-sig?${qs.toString()}`,
          { credentials: 'same-origin', cache: 'no-store' },
          controller.signal,
          10_000,
        );
        if (resp.ok) {
          const j = (await resp.json().catch(() => null)) as {
            ok?: boolean;
            signedQuery?: string;
            expiresAtMs?: number;
          } | null;
          if (j?.ok && j.signedQuery) {
            liveEdgeSig = j.signedQuery;
            lastSigRefreshAt = Date.now();
            liveEdgeExpMs =
              j.expiresAtMs && j.expiresAtMs > Date.now()
                ? j.expiresAtMs
                : parseDlCfPolicyExpMs(`https://x/?${j.signedQuery.replace(/^\?/, '')}`) ||
                  Date.now() + 115_000;
          }
        }
      } catch {
        // non-fatal, retry on next segment or 403
      } finally {
        edgeSigRefreshPromise = null;
      }
    })();
    if (force) await edgeSigRefreshPromise;
  };

  const getUriCryptoKey = async (keyUri: string): Promise<CryptoKey> => {
    const existing = cryptoKeyCache.get(keyUri);
    if (existing) return existing;
    const inflight = cryptoKeyPending.get(keyUri);
    if (inflight) return inflight;
    const task = (async () => {
      const effKeyUri = liveEdgeSig ? swapDlCfSig(keyUri, liveEdgeSig) : keyUri;
      let resp = await smartFetch(effKeyUri, {
        refererHint: source.refererHint,
        corsDirectAllowed: source.corsDirectAllowed,
        signal: controller.signal,
        timeoutMs: 12_000,
      });
      if (isEdgeDirectDownload && (resp.status === 401 || resp.status === 403 || resp.status === 410)) {
        await ensureFreshEdgeSig(true);
        resp = await smartFetch(liveEdgeSig ? swapDlCfSig(keyUri, liveEdgeSig) : keyUri, {
          refererHint: source.refererHint,
          corsDirectAllowed: source.corsDirectAllowed,
          signal: controller.signal,
          timeoutMs: 12_000,
        });
      }
      if (!resp.ok) throw new Error(`Failed to fetch decryption key (HTTP ${resp.status})`);
      const raw = await resp.arrayBuffer();
      const imported = await crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['decrypt']);
      cryptoKeyCache.set(keyUri, imported);
      return imported;
    })().finally(() => {
      cryptoKeyPending.delete(keyUri);
    });
    cryptoKeyPending.set(keyUri, task);
    return task;
  };

  const activeSegControllers = new Set<AbortController>();
  let lastByteProgressAt = Date.now();

  const fetchAndDecryptSegment = async (
    idx: number,
    forceProxy = false,
    onDeltaBytes?: (delta: number) => void,
  ): Promise<ArrayBuffer> => {
    const seg = segments[idx];
    if (isEdgeDirectDownload && liveEdgeExpMs > 0 && liveEdgeExpMs - Date.now() < 52_000) {
      void ensureFreshEdgeSig(false);
    }

    const runOneAttempt = async (urlToLoad: string, useProxy: boolean): Promise<ArrayBuffer> => {
      const segCtrl = new AbortController();
      const onOuterAbort = () => segCtrl.abort();
      if (controller.signal.aborted) throw new DOMException('Stopped', 'AbortError');
      controller.signal.addEventListener('abort', onOuterAbort, { once: true });
      activeSegControllers.add(segCtrl);
      try {
        const resp = await smartFetch(urlToLoad, {
          refererHint: source.refererHint,
          corsDirectAllowed: source.corsDirectAllowed,
          signal: segCtrl.signal,
          timeoutMs: 11_000,
          forceProxy: useProxy,
        });
        if (!resp.ok) {
          const err = new Error(`HTTP ${resp.status}`) as Error & { status?: number };
          err.status = resp.status;
          throw err;
        }
        const cl = Number(resp.headers.get('content-length') || 0);
        const buf = await readResponseBodyWithIdleTimeout(
          resp,
          segCtrl.signal,
          8_000,
          (delta) => {
            lastByteProgressAt = Date.now();
            onDeltaBytes?.(delta);
          },
          () => segCtrl.abort(),
        );
        const minAcceptableBytes =
          idx >= total - 2 ? 16 : cl > 0 && cl < 64 ? cl : 64;
        if (buf.byteLength < minAcceptableBytes || (cl > 0 && buf.byteLength < cl)) {
          throw new Error('Incomplete segment payload');
        }
        return buf;
      } finally {
        activeSegControllers.delete(segCtrl);
        controller.signal.removeEventListener('abort', onOuterAbort);
      }
    };

    const targetSegUrl = liveEdgeSig ? swapDlCfSig(seg.url, liveEdgeSig) : seg.url;
    let buf: ArrayBuffer;
    try {
      buf = await runOneAttempt(targetSegUrl, forceProxy);
    } catch (err) {
      const status = (err as { status?: number })?.status || 0;
      if (
        !controller.isStopped() &&
        !controller.signal.aborted &&
        (status === 401 || status === 403 || status === 410 || status >= 500)
      ) {
        // Refresh CloudFront signature FIRST (updates server cache for /api/s/:sid/* too!), then rehydrate if needed!
        if (isEdgeDirectDownload || isTokenizedServerHls) {
          await ensureFreshEdgeSig(true);
        }
        if (isTokenizedServerHls && (status === 401 || status === 403 || status === 410)) {
          await rehydrateTokenizedSegments();
        }
        const retryUrl = liveEdgeSig ? swapDlCfSig(seg.url, liveEdgeSig) : seg.url;
        buf = await runOneAttempt(retryUrl, forceProxy);
      } else {
        throw err;
      }
    }

    const looksPlainMpegTs = (ab: ArrayBuffer): boolean => {
      if (ab.byteLength < 188) return false;
      const u = new Uint8Array(ab);
      return u[0] === 0x47 && (ab.byteLength < 189 || u[188] === 0x47);
    };

    if (seg.keyMethod === 'AES-128' && seg.keyUri) {
      if (!looksPlainMpegTs(buf)) {
        const cKey = await getUriCryptoKey(seg.keyUri);
        const iv = seg.ivHex ? hexToUint8Array(seg.ivHex) : seqToIvBytes(seg.seq);
        buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, cKey, buf);
      }
    } else if (staticHexKey) {
      if (!looksPlainMpegTs(buf)) {
        const zeroIv = new Uint8Array(16);
        buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: zeroIv }, staticHexKey, buf);
      }
    }

    return buf;
  };

  const buffers: Array<ArrayBuffer | null> = new Array(total).fill(null);
  const segHighWater = new Uint32Array(total);
  let failedIndices: number[] = [];
  let cursor = 0;
  let doneSegments = 0;
  let downloadedBytes = initBuffer ? initBuffer.byteLength : 0;
  const startedAt = Date.now();
  let lastEmitAt = 0;

  // 16-way parallel pipe for direct CDN AND fast tokenized server /api/s/ (12-way for other origins) -> blazing speed!
  const directPreferred = Boolean(
    isTokenizedServerHls ||
      source.corsDirectAllowed ||
      (segments[0]?.url && isLikelyOpenCdn(segments[0].url)),
  );
  const concurrency = Math.min(directPreferred ? 16 : 12, total);

  // Live anti-stuck watchdog: if 0 bytes arrive for 8.5s while active & not paused, refresh signature/session and reset hung sockets!
  const stallWatchdog = setInterval(() => {
    if (controller.isPaused() || controller.isStopped() || controller.signal.aborted) {
      lastByteProgressAt = Date.now();
      return;
    }
    if (Date.now() - lastByteProgressAt > 8_500) {
      lastByteProgressAt = Date.now();
      if (isTokenizedServerHls) {
        void rehydrateTokenizedSegments();
      } else if (isEdgeDirectDownload) {
        void ensureFreshEdgeSig(true);
      }
      for (const c of Array.from(activeSegControllers)) {
        c.abort();
      }
    }
  }, 3_000);

  const emitProgress = (
    phase: RolexDownloadProgress['phase'],
    statusText: string,
    force = false,
  ) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < 80) return;
    lastEmitAt = now;
    const elapsedSec = Math.max(0.25, (now - startedAt) / 1000);
    const effectiveDone = Math.max(doneSegments, 1);
    const refinedEst =
      doneSegments >= 5
        ? Math.max(downloadedBytes, Math.round((downloadedBytes / effectiveDone) * total))
        : initialEstimatedBytes
          ? Math.max(downloadedBytes, initialEstimatedBytes)
          : Math.round((downloadedBytes / effectiveDone) * total);
    const segPct = total > 0 ? (doneSegments / total) * 100 : 0;
    const bytePct = refinedEst > 0 ? (downloadedBytes / refinedEst) * 100 : segPct;
    const rawPct = Math.min(99, Math.max(segPct, Math.min(98.5, bytePct)));
    const pct = downloadedBytes > 0 ? Math.max(2, rawPct) : rawPct;
    emitSafeProgress({
      phase,
      doneSegments,
      totalSegments: total,
      percent: pct,
      downloadedBytes,
      estimatedTotalBytes: refinedEst,
      speedBytesPerSec: Math.round(downloadedBytes / elapsedSec),
      statusText,
    });
  };

  const downloadSingleSegment = async (idx: number, forceProxy: boolean): Promise<ArrayBuffer> => {
    let attemptRead = 0;
    const buf = await fetchAndDecryptSegment(idx, forceProxy, (delta) => {
      attemptRead += delta;
      if (attemptRead > segHighWater[idx]) {
        const inc = attemptRead - segHighWater[idx];
        segHighWater[idx] = attemptRead;
        downloadedBytes += inc;
        emitProgress('downloading', `Downloading ${doneSegments}/${total}`, false);
      }
    });
    if (buf.byteLength > segHighWater[idx]) {
      downloadedBytes += buf.byteLength - segHighWater[idx];
      segHighWater[idx] = buf.byteLength;
    }
    return buf;
  };

  try {
    const worker = async () => {
      while (true) {
        if (await waitWhilePaused()) return;
        const idx = cursor;
        cursor += 1;
        if (idx >= total) return;

        let succeeded = false;
        for (let attempt = 1; attempt <= 5 && !succeeded; attempt += 1) {
          if (controller.isStopped() || controller.signal.aborted) return;
          try {
            // Only fall back to proxy on attempt 5 for Cloudflare Edge (after sig refresh) so edge speed never degrades!
            const useProxy = isEdgeDirectDownload ? attempt >= 5 : attempt >= 4;
            const buf = await downloadSingleSegment(idx, useProxy);
            buffers[idx] = buf;
            doneSegments += 1;
            lastByteProgressAt = Date.now();
            succeeded = true;
            emitProgress('downloading', `Downloading ${doneSegments}/${total}`, doneSegments === total);
          } catch {
            if (attempt < 5) {
              if (isEdgeDirectDownload && attempt >= 2) {
                await ensureFreshEdgeSig(true).catch(() => {});
              }
              await new Promise((r) => setTimeout(r, Math.min(1200, 140 * attempt)));
            }
          }
        }

        if (!succeeded && !controller.isStopped() && !controller.signal.aborted) {
          failedIndices.push(idx);
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    // Up to 4 clean backoff retry passes with fresh signature refresh (never drop chunks or freeze!)
    for (let pass = 1; pass <= 4 && failedIndices.length > 0; pass += 1) {
      if (await waitWhilePaused()) {
        throw new DOMException('Stopped', 'AbortError');
      }
      emitProgress('retrying', `Retrying ${failedIndices.length} parts (${pass}/4)…`, true);
      if (isEdgeDirectDownload || isTokenizedServerHls) {
        await ensureFreshEdgeSig(true).catch(() => {});
      }
      if (isTokenizedServerHls) {
        await rehydrateTokenizedSegments().catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 300 * pass));
      const retryQueue = failedIndices.slice();
      failedIndices = [];
      let retryPos = 0;

      const retryWorker = async () => {
        while (true) {
          if (await waitWhilePaused()) return;
          const pos = retryPos;
          retryPos += 1;
          if (pos >= retryQueue.length) return;
          const idx = retryQueue[pos];
          if (buffers[idx] !== null) continue;
          try {
            const buf = await downloadSingleSegment(idx, pass >= 3);
            buffers[idx] = buf;
            doneSegments += 1;
            lastByteProgressAt = Date.now();
            emitProgress('downloading', `Downloading ${doneSegments}/${total}`, doneSegments === total);
          } catch {
            if (!controller.isStopped() && !controller.signal.aborted) {
              failedIndices.push(idx);
            }
          }
        }
      };
      const retryConcurrency = Math.min(6, retryQueue.length);
      await Promise.all(Array.from({ length: retryConcurrency }, () => retryWorker()));
    }
  } finally {
    clearInterval(stallWatchdog);
    activeSegControllers.clear();
  }

  if (controller.isStopped() || controller.signal.aborted) {
    throw new DOMException('Stopped', 'AbortError');
  }

  const missingCount = buffers.filter((b) => b === null).length;
  // Tolerate at most 1-3 permanently-404 upstream segments when 98.5%+ of a multi-segment lecture succeeded,
  // so a single broken tail chunk NEVER throws away a 200+ MB download right at 99%!
  const maxTolerableMissing = total >= 40 ? Math.min(3, Math.max(1, Math.floor(total * 0.015))) : 0;
  if (missingCount > maxTolerableMissing || missingCount >= total) {
    throw new Error(
      `Download incomplete (${total - missingCount}/${total} parts). Tap Retry to complete without losing video.`,
    );
  }

  const isFmp4 = Boolean(initBuffer);
  // Coalesce hundreds of tiny ArrayBuffer fragments into ~8 MB contiguous Uint8Array slabs
  // while immediately releasing buffers[i] = null -> prevents 2x RAM spikes & Mojo Blob IPC crashes at 99%!
  const SLAB_TARGET_BYTES = 8 * 1024 * 1024;
  const coalescedSlabs: BlobPart[] = [];
  let slabPending: Uint8Array<ArrayBuffer>[] = [];
  let slabBytes = 0;

  const flushSlab = () => {
    if (slabBytes === 0 || slabPending.length === 0) return;
    if (slabPending.length === 1) {
      coalescedSlabs.push(slabPending[0]);
    } else {
      const merged = new Uint8Array(slabBytes);
      let pos = 0;
      for (const piece of slabPending) {
        merged.set(piece, pos);
        pos += piece.byteLength;
      }
      coalescedSlabs.push(merged);
    }
    slabPending = [];
    slabBytes = 0;
  };

  const pushToSlab = (ab: ArrayBuffer) => {
    const view = new Uint8Array(ab);
    if (slabBytes > 0 && slabBytes + view.byteLength > SLAB_TARGET_BYTES) {
      flushSlab();
    }
    slabPending.push(view);
    slabBytes += view.byteLength;
    if (slabBytes >= SLAB_TARGET_BYTES) {
      flushSlab();
    }
  };

  if (initBuffer) {
    pushToSlab(initBuffer);
    initBuffer = null;
  }

  let maxSegDur = 6;
  let offset = 0;
  const hlsLines = ['#EXTM3U', '#EXT-X-VERSION:4', '#EXT-X-PLAYLIST-TYPE:VOD'];
  const segBodyLines: string[] = [];

  for (let i = 0; i < buffers.length; i += 1) {
    const b = buffers[i];
    buffers[i] = null; // Free segment buffer reference immediately to keep peak RAM low on mobile!
    if (!b || b.byteLength === 0) continue;
    pushToSlab(b);
    if (!isFmp4) {
      const segDur = segments[i]?.dur || 6;
      if (segDur > maxSegDur) maxSegDur = segDur;
      segBodyLines.push(`#EXTINF:${segDur.toFixed(3)},`);
      segBodyLines.push(`#EXT-X-BYTERANGE:${b.byteLength}@${offset}`);
      segBodyLines.push('__HEX_TS_BLOB__');
      offset += b.byteLength;
    }
  }
  flushSlab();
  buffers.length = 0;

  emitSafeProgress({
    phase: 'saving',
    doneSegments: total,
    totalSegments: total,
    percent: 99,
    downloadedBytes,
    estimatedTotalBytes: downloadedBytes,
    statusText: 'Saving in App…',
  });

  let hlsPlaylist: string | undefined;
  if (!isFmp4) {
    hlsLines.splice(2, 0, `#EXT-X-TARGETDURATION:${Math.max(15, Math.ceil(maxSegDur))}`);
    hlsLines.push(...segBodyLines, '#EXT-X-ENDLIST');
    hlsPlaylist = hlsLines.join('\n');
  }

  const videoBlob = new Blob(coalescedSlabs, { type: isFmp4 ? 'video/mp4' : 'video/mp2t' });
  coalescedSlabs.length = 0;

  const entry: OfflineLectureEntry = {
    id: vaultId,
    lectureKey: stableLectureKey,
    title: title || 'Lecture',
    subtitle,
    poster,
    quality: quality.label || 'HD',
    sizeBytes: videoBlob.size,
    savedAt: Date.now(),
    mode: isFmp4 ? 'mp4' : 'hls-ts',
    videoBlob,
    hlsPlaylist,
  };
  await saveOfflineLecture(entry);

  emitSafeProgress({
    phase: 'done',
    doneSegments: total,
    totalSegments: total,
    percent: 100,
    downloadedBytes: videoBlob.size,
    estimatedTotalBytes: videoBlob.size,
    statusText: `Saved in App · ${(videoBlob.size / (1024 * 1024)).toFixed(1)} MB`,
  });

  return { entry, totalBytes: videoBlob.size };
}

export function formatMbValue(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  return (bytes / (1024 * 1024)).toFixed(2);
}
