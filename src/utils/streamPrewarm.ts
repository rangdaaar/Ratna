import { fetchApiJson } from './apiClient';

export interface ResolvedStreamPayload {
  kind: 'dash' | 'hls' | 'mp4' | 'youtube';
  manifestUrl: string;
  fallbackManifestUrl?: string | null;
  fallbackKind?: 'dash' | 'hls' | 'mp4' | null;
  clearKeys?: Record<string, string> | null;
  licenseUrl?: string | null;
  licenseToken?: string | null;
  refererHint?: string | null;
  corsDirectAllowed?: boolean;
  extraHeaders?: Record<string, string> | null;
  extraQuery?: string | null;
}

const STREAM_SESSION_STORAGE_KEY = 'sa_stream_cache_v1';
const MAX_STORED_STREAM_ENTRIES = 36;

export const clientStreamCache = new Map<
  string,
  { payload: ResolvedStreamPayload; expiresAt: number }
>();

const inflightPrewarmUrls = new Set<string>();
const inflightSingleResolves = new Map<string, Promise<ResolvedStreamPayload | null>>();
let prewarmBackoffUntil = 0;
let lastPrewarmBatchAt = 0;

function isShortSignedManifest(manifestUrl: string): boolean {
  return (
    manifestUrl.includes('streamvideo.co.in') ||
    manifestUrl.includes('studyhulkpwlive.ai.studio') ||
    /[?&](?:Signature|Policy)=/i.test(manifestUrl)
  );
}

// Hydrate non-expired resolved stream entries from sessionStorage for 0ms repeat playback
function hydrateStreamCacheFromSession(): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.sessionStorage.getItem(STREAM_SESSION_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Array<[string, { payload: ResolvedStreamPayload; expiresAt: number }]>;
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [key, val] = entry;
      if (
        typeof key === 'string' &&
        val?.payload?.manifestUrl &&
        val.expiresAt > now &&
        !val.payload.manifestUrl.includes('proxy.studyparcham.in') &&
        !isShortSignedManifest(val.payload.manifestUrl)
      ) {
        clientStreamCache.set(key, val);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function persistStreamCacheToSession(): void {
  if (typeof window === 'undefined') return;
  try {
    const now = Date.now();
    const entries: Array<[string, { payload: ResolvedStreamPayload; expiresAt: number }]> = [];
    for (const [key, val] of clientStreamCache.entries()) {
      if (val.expiresAt <= now) continue;
      if (isShortSignedManifest(val.payload.manifestUrl)) continue;
      entries.push([key, val]);
    }
    const trimmed = entries.slice(-MAX_STORED_STREAM_ENTRIES);
    window.sessionStorage.setItem(STREAM_SESSION_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

hydrateStreamCacheFromSession();

export function cacheResolvedStream(rawUrl: string, payload: ResolvedStreamPayload): void {
  if (!rawUrl || !payload.manifestUrl) return;
  // Keep signed CloudFront URLs safely inside their ~120s AWS Policy window in client memory;
  // after 85s the server's 10-min RAM cache returns a freshly re-signed URL in ~5ms!
  const isTrackedServerProxyCf =
    !payload.corsDirectAllowed && payload.manifestUrl.includes('cloudfront.net');
  const ttlMs = isTrackedServerProxyCf
    ? 85 * 1000
    : isShortSignedManifest(payload.manifestUrl)
      ? 55 * 1000
      : 14 * 60 * 1000;
  clientStreamCache.set(rawUrl, {
    payload,
    expiresAt: Date.now() + ttlMs,
  });
  if (clientStreamCache.size > 80) {
    const oldest = clientStreamCache.keys().next().value;
    if (oldest) clientStreamCache.delete(oldest);
  }
  persistStreamCacheToSession();
}

export function isPrewarmableStreamUrl(u: string): boolean {
  return Boolean(
    u &&
      (u.includes('vidcloud.eu.org') ||
        u.includes('aryavidya.cc') ||
        u.includes('studyratna.cc') ||
        u.includes('web.pwmarco.xyz') ||
        u.includes('rolexcoderz.') ||
        u.includes('nexttoppers.com') ||
        u.includes('nt_course=') ||
        u.includes('courseId=')),
  );
}

/**
 * Joins an active single-stream tap-intent prewarm if one is already in flight,
 * preventing duplicate /api/vidcloud/resolve-stream calls when the player mounts.
 */
export function joinInflightStreamPrewarm(rawUrl: string): Promise<ResolvedStreamPayload | null> | null {
  return inflightSingleResolves.get(rawUrl) || null;
}

/**
 * Urgent single-stream prewarm triggered on touch-down (onPointerDown) or at 75% playback
 * for the next lecture. Bypasses batch throttle and shares its promise with HexVideoPlayer.
 */
export function prewarmSingleStreamOnIntent(rawUrl: string): Promise<ResolvedStreamPayload | null> {
  if (typeof window === 'undefined' || !rawUrl || !isPrewarmableStreamUrl(rawUrl)) {
    return Promise.resolve(null);
  }
  const now = Date.now();
  const cached = clientStreamCache.get(rawUrl);
  if (cached && cached.expiresAt > now) {
    return Promise.resolve(cached.payload);
  }
  const existing = inflightSingleResolves.get(rawUrl);
  if (existing) return existing;
  if (now < prewarmBackoffUntil) return Promise.resolve(null);

  const task = (async (): Promise<ResolvedStreamPayload | null> => {
    try {
      const { ok, status, data } = await fetchApiJson<{
        ok?: boolean;
        kind?: 'dash' | 'hls' | 'mp4' | 'youtube';
        manifestUrl?: string;
        fallbackManifestUrl?: string | null;
        fallbackKind?: 'dash' | 'hls' | 'mp4' | null;
        clearKeys?: Record<string, string> | null;
        licenseUrl?: string | null;
        licenseToken?: string | null;
        refererHint?: string | null;
        corsDirectAllowed?: boolean;
        extraQuery?: string | null;
      }>(`/api/vidcloud/resolve-stream?url=${encodeURIComponent(rawUrl)}`);

      if (status === 429) {
        prewarmBackoffUntil = Date.now() + 60_000;
        return null;
      }
      if (!ok || !data?.ok || !data.manifestUrl) return null;

      const clean = data.manifestUrl;
      const kind = data.kind || (clean.includes('.m3u8') ? 'hls' : 'dash');
      const payload: ResolvedStreamPayload = {
        kind,
        manifestUrl: clean,
        fallbackManifestUrl: data.fallbackManifestUrl || null,
        fallbackKind: data.fallbackKind || null,
        clearKeys: data.clearKeys || null,
        licenseUrl: data.licenseUrl || null,
        licenseToken: data.licenseToken || null,
        refererHint: data.refererHint || null,
        corsDirectAllowed: Boolean(data.corsDirectAllowed),
        extraQuery: data.extraQuery || null,
      };
      cacheResolvedStream(rawUrl, payload);
      return payload;
    } catch {
      return null;
    } finally {
      inflightSingleResolves.delete(rawUrl);
    }
  })();

  inflightSingleResolves.set(rawUrl, task);
  return task;
}

/**
 * Lightweight standalone stream prewarmer — kept separate from HexVideoPlayer
 * so App.tsx does NOT pull shaka-player + hls.js (~1.8 MB) into the initial page bundle.
 */
export async function prewarmClientStreams(urls: string[]): Promise<void> {
  if (typeof window === 'undefined' || !Array.isArray(urls) || urls.length === 0) return;
  const now = Date.now();
  if (now < prewarmBackoffUntil) return;
  if (now - lastPrewarmBatchAt < 650) return;

  const pending = urls
    .filter((u) => {
      // Do NOT hammer PW stream resolvers on passive chapter scroll — prevents 429 rate-limit bursts
      // across thousands of users; real lecture taps still trigger instant prewarmSingleStreamOnIntent!
      const isLightweightNt = u.includes('nexttoppers.com') || u.includes('nt_course=') || u.includes('courseId=');
      if (!isLightweightNt) return false;
      if (inflightPrewarmUrls.has(u) || inflightSingleResolves.has(u)) return false;
      const existing = clientStreamCache.get(u);
      return !existing || existing.expiresAt <= now;
    })
    .slice(0, 2);

  if (pending.length === 0) return;
  lastPrewarmBatchAt = now;
  pending.forEach((u) => inflightPrewarmUrls.add(u));

  try {
    const { ok, status, data: json } = await fetchApiJson<{
      ok?: boolean;
      results?: Record<
        string,
        {
          ok?: boolean;
          kind?: 'dash' | 'hls' | 'mp4' | 'youtube';
          manifestUrl?: string;
          clearKeys?: Record<string, string> | null;
          licenseUrl?: string | null;
          licenseToken?: string | null;
          refererHint?: string | null;
          corsDirectAllowed?: boolean;
          extraQuery?: string | null;
        }
      >;
    }>('/api/vidcloud/prewarm-streams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: pending }),
    });
    if (status === 429) {
      prewarmBackoffUntil = Date.now() + 60_000;
      return;
    }
    if (!ok) return;
    const results = json.results || {};
    for (const [rawUrl, data] of Object.entries(results)) {
      if (!data?.ok || !data.manifestUrl) continue;
      const clean = data.manifestUrl;
      const kind = data.kind || (clean.includes('.m3u8') ? 'hls' : 'dash');
      cacheResolvedStream(rawUrl, {
        kind,
        manifestUrl: clean,
        clearKeys: data.clearKeys || null,
        licenseUrl: data.licenseUrl || null,
        licenseToken: data.licenseToken || null,
        refererHint: data.refererHint || null,
        corsDirectAllowed: Boolean(data.corsDirectAllowed),
        extraQuery: data.extraQuery || null,
      });
    }
  } catch {
    // silent non-fatal prewarm
  } finally {
    pending.forEach((u) => inflightPrewarmUrls.delete(u));
  }
}

let playerChunkPreloaded = false;

/**
 * Quietly downloads the VidCloudPlayerModal + Shaka/HLS chunk in the background
 * once a user enters a subject/chapter so tapping a lecture opens in 0ms.
 */
export function preloadVideoPlayerChunk(): void {
  if (playerChunkPreloaded || typeof window === 'undefined') return;
  playerChunkPreloaded = true;
  const run = () => {
    void import('../components/VidCloudPlayerModal').catch(() => {
      playerChunkPreloaded = false;
    });
  };
  if ('requestIdleCallback' in window) {
    (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback(
      run,
      { timeout: 1200 },
    );
  } else {
    setTimeout(run, 200);
  }
}
