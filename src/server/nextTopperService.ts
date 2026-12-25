/**
 * Next Topper Backend Service
 * Proxies and caches Next Topper batches, folder trees, live classes, and video stream URLs
 * with strict input validation, in-flight deduplication, and stale-while-revalidate caching.
 */

const DEFAULT_NT_ORIGIN = 'https://preview-chat-280cc264-6b22-48d2-a60e-2e3fbf972486.space-z.ai';
const NT_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

export const NT_PLAY_HOST = 'nexttoppers.app';

export interface NtBatch {
  id: string;
  title: string;
  thumbnail: string;
  category: 'new' | 'old';
}

export interface NtContentCounts {
  video: number;
  pdf: number;
  test: number;
  folders: number;
}

export interface NtContentItem {
  id: string;
  type: 'folder' | 'video' | 'pdf' | 'test' | 'other';
  title: string;
  thumbnail: string;
  duration: number;
  createdAt: number;
  isLive: boolean;
  isDrm: boolean;
  hasPdf: boolean;
  counts?: NtContentCounts;
}

export interface NtResolvedMedia {
  ok: boolean;
  kind?: 'hls' | 'mp4' | 'youtube' | 'pdf';
  manifestUrl?: string;
  title?: string;
  thumbnail?: string;
  duration?: number;
  isPdf?: boolean;
  isDrm?: boolean;
  isLive?: boolean;
  corsDirectAllowed?: boolean;
  refererHint?: string | null;
  relatedPdfs?: { contentId: string; title: string }[];
  error?: string;
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
  expiresAt: number;
}

const batchesCache: { entry: CacheEntry<{ new: NtBatch[]; old: NtBatch[] }> | null; inflight: Promise<{ new: NtBatch[]; old: NtBatch[] }> | null } = {
  entry: null,
  inflight: null,
};
const contentCache = new Map<string, CacheEntry<NtContentItem[]>>();
const contentInflight = new Map<string, Promise<NtContentItem[]>>();
const resolveCache = new Map<string, CacheEntry<NtResolvedMedia>>();
const resolveInflight = new Map<string, Promise<NtResolvedMedia>>();
const overviewCache = new Map<string, CacheEntry<{ title: string; thumbnail: string; description: string }>>();

const DIGITS_RE = /^\d{1,12}$/;

export function isValidNtId(raw: unknown): raw is string {
  return typeof raw === 'string' && DIGITS_RE.test(raw.trim());
}

export function normalizeNtId(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    const s = String(Math.floor(raw));
    return DIGITS_RE.test(s) ? s : null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    return DIGITS_RE.test(s) ? s : null;
  }
  return null;
}

function getNtOrigin(): string {
  const envVal = (process.env.NT_UPSTREAM_ORIGIN || '').trim().replace(/\/+$/, '');
  if (envVal) {
    try {
      const u = new URL(envVal);
      if (u.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) {
        return u.origin;
      }
    } catch {
      // fall back to default
    }
  }
  return DEFAULT_NT_ORIGIN;
}

function isSafeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '::1' ||
      h.startsWith('127.') ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      h.startsWith('169.254.')
    ) {
      return '';
    }
    return u.toString();
  } catch {
    return '';
  }
}

function stripHtmlTags(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&ndash;|&#8211;/gi, '–')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchJsonWithTimeout<T>(path: string, timeoutMs = 15000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${getNtOrigin()}${path}`, {
      headers: {
        'User-Agent': NT_UA,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export function parseNtPlayUrl(rawUrl: string): { courseId: string; contentId: string } | null {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.toLowerCase() !== NT_PLAY_HOST) return null;
    const courseId = normalizeNtId(u.searchParams.get('courseId'));
    const contentId = normalizeNtId(u.searchParams.get('contentId'));
    if (!courseId || !contentId) return null;
    return { courseId, contentId };
  } catch {
    return null;
  }
}

export async function fetchNtBatches(forceRefresh = false): Promise<{ new: NtBatch[]; old: NtBatch[] }> {
  const now = Date.now();
  if (!forceRefresh && batchesCache.entry && batchesCache.entry.expiresAt > now) {
    return batchesCache.entry.value;
  }
  if (batchesCache.inflight) {
    return batchesCache.inflight;
  }

  const work = (async () => {
    try {
      const raw = await fetchJsonWithTimeout<{
        new?: Array<{ id?: number | string; title?: string; thumbnail?: string; category?: string }>;
        old?: Array<{ id?: number | string; title?: string; thumbnail?: string; category?: string }>;
      }>('/api/batches', 15000);

      const mapList = (
        arr: Array<{ id?: number | string; title?: string; thumbnail?: string }> | undefined,
        category: 'new' | 'old',
      ): NtBatch[] =>
        (Array.isArray(arr) ? arr : [])
          .map((b) => {
            const id = normalizeNtId(b.id);
            if (!id) return null;
            return {
              id,
              title: String(b.title || `Batch ${id}`).trim(),
              thumbnail: isSafeHttpUrl(b.thumbnail),
              category,
            };
          })
          .filter((b): b is NtBatch => b !== null);

      const result = {
        new: mapList(raw.new, 'new'),
        old: mapList(raw.old, 'old'),
      };
      batchesCache.entry = {
        value: result,
        fetchedAt: Date.now(),
        expiresAt: Date.now() + 10 * 60 * 1000,
      };
      return result;
    } catch (err) {
      if (batchesCache.entry) {
        return batchesCache.entry.value;
      }
      throw err;
    } finally {
      batchesCache.inflight = null;
    }
  })();

  batchesCache.inflight = work;
  return work;
}

export async function fetchNtContent(
  courseId: string,
  folderId = '0',
  forceRefresh = false,
): Promise<NtContentItem[]> {
  const key = `${courseId}:${folderId}`;
  const now = Date.now();
  const cached = contentCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.value;
  }
  const existing = contentInflight.get(key);
  if (existing) return existing;

  const work = (async () => {
    try {
      const raw = await fetchJsonWithTimeout<{
        success?: boolean;
        data?: Array<{
          type?: string;
          entity_id?: string | number;
          title?: string;
          data?: {
            id?: string | number;
            title?: string;
            thumbnail?: string;
            file_type?: number | string;
            video_type?: number | string;
            is_live?: number | boolean;
            is_drm?: number | boolean;
            duration?: number | string;
            created_at?: number | string;
            has_pdf?: string | number | boolean;
            content_counts?: {
              video?: { free?: number; paid?: number };
              pdf?: { free?: number; paid?: number };
              test?: { free?: number; paid?: number };
              folders?: { total?: number; direct?: number };
            };
          };
        }>;
      }>(`/api/content?courseId=${courseId}&folderId=${folderId}`, 15000);

      const items: NtContentItem[] = (Array.isArray(raw.data) ? raw.data : [])
        .map((entry): NtContentItem | null => {
          const d = entry.data || {};
          const id = normalizeNtId(entry.entity_id ?? d.id);
          if (!id) return null;

          const rawType = String(entry.type || '').toLowerCase();
          const fileTypeNum = Number(d.file_type);
          let kind: NtContentItem['type'] = 'other';
          if (rawType === 'folder') {
            kind = 'folder';
          } else if (rawType === 'video' || fileTypeNum === 2) {
            kind = 'video';
          } else if (rawType === 'pdf' || fileTypeNum === 1) {
            kind = 'pdf';
          } else if (rawType === 'test' || fileTypeNum === 3) {
            kind = 'test';
          }

          const cc = d.content_counts;
          const counts: NtContentCounts | undefined = cc
            ? {
                video: Number(cc.video?.free || 0) + Number(cc.video?.paid || 0),
                pdf: Number(cc.pdf?.free || 0) + Number(cc.pdf?.paid || 0),
                test: Number(cc.test?.free || 0) + Number(cc.test?.paid || 0),
                folders: Number(cc.folders?.total || cc.folders?.direct || 0),
              }
            : undefined;

          return {
            id,
            type: kind,
            title: String(entry.title || d.title || `Item ${id}`).trim(),
            thumbnail: isSafeHttpUrl(d.thumbnail),
            duration: Number(d.duration) || 0,
            createdAt: Number(d.created_at) || 0,
            isLive: Boolean(Number(d.is_live) === 1 || d.is_live === true),
            isDrm: Boolean(Number(d.is_drm) === 1 || d.is_drm === true),
            hasPdf: Boolean(String(d.has_pdf || '') === '1' || d.has_pdf === true),
            counts,
          };
        })
        .filter((x): x is NtContentItem => x !== null);

      contentCache.set(key, {
        value: items,
        fetchedAt: Date.now(),
        expiresAt: Date.now() + 3 * 60 * 1000,
      });
      if (contentCache.size > 400) {
        const oldestKey = contentCache.keys().next().value;
        if (oldestKey) contentCache.delete(oldestKey);
      }
      return items;
    } catch (err) {
      if (cached) return cached.value;
      throw err;
    } finally {
      contentInflight.delete(key);
    }
  })();

  contentInflight.set(key, work);
  return work;
}

export async function fetchNtOverview(
  courseId: string,
): Promise<{ title: string; thumbnail: string; description: string }> {
  const now = Date.now();
  const cached = overviewCache.get(courseId);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const raw = await fetchJsonWithTimeout<{
    data?: { title?: string; thumbnail?: string; description?: string };
  }>(`/api/overview?courseId=${courseId}`, 12000);

  const value = {
    title: String(raw.data?.title || '').trim(),
    thumbnail: isSafeHttpUrl(raw.data?.thumbnail),
    description: stripHtmlTags(raw.data?.description),
  };
  overviewCache.set(courseId, {
    value,
    fetchedAt: now,
    expiresAt: now + 10 * 60 * 1000,
  });
  return value;
}

export async function fetchNtLive(
  courseId: string,
  type: 'live' | 'upcoming' | 'completed' = 'live',
): Promise<NtContentItem[]> {
  const raw = await fetchJsonWithTimeout<{
    data?: Array<{
      id?: string | number;
      entity_id?: string | number;
      title?: string;
      thumbnail?: string;
      duration?: number | string;
      created_at?: number | string;
      is_live?: number | boolean;
    }>;
  }>(`/api/live?courseId=${courseId}&type=${type}`, 12000);

  return (Array.isArray(raw.data) ? raw.data : [])
    .map((item): NtContentItem | null => {
      const id = normalizeNtId(item.entity_id ?? item.id);
      if (!id) return null;
      return {
        id,
        type: 'video',
        title: String(item.title || `Class ${id}`).trim(),
        thumbnail: isSafeHttpUrl(item.thumbnail),
        duration: Number(item.duration) || 0,
        createdAt: Number(item.created_at) || 0,
        isLive: type === 'live' || Boolean(item.is_live),
        isDrm: false,
        hasPdf: false,
      };
    })
    .filter((x): x is NtContentItem => x !== null);
}

export async function resolveNtMedia(
  courseId: string,
  contentId: string,
  forceRefresh = false,
): Promise<NtResolvedMedia> {
  const key = `${courseId}:${contentId}`;
  const now = Date.now();
  const cached = resolveCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.value;
  }
  const existing = resolveInflight.get(key);
  if (existing) return existing;

  const work = (async (): Promise<NtResolvedMedia> => {
    try {
      const raw = await fetchJsonWithTimeout<{
        ok?: boolean;
        reason?: string;
        media?: {
          title?: string;
          fileUrl?: string;
          thumbnail?: string;
          duration?: number;
          isDrm?: boolean;
          isPdf?: boolean;
          isYouTube?: boolean;
          videoType?: number;
          isLive?: boolean;
        };
        relatedPdfs?: Array<{ contentId?: string | number; title?: string }>;
      }>(`/api/resolve?courseId=${courseId}&contentId=${contentId}&extras=1`, 18000);

      const fileUrl = isSafeHttpUrl(raw.media?.fileUrl);
      if (!raw.ok || !fileUrl) {
        return {
          ok: false,
          error: raw.reason
            ? 'This item is temporarily unavailable right now. Please try again.'
            : 'Stream could not be loaded. Tap Retry.',
        };
      }

      const lower = fileUrl.toLowerCase();
      let kind: NtResolvedMedia['kind'] = 'hls';
      if (raw.media?.isPdf || /\.pdf(?:\?|$)/i.test(lower)) {
        kind = 'pdf';
      } else if (raw.media?.isYouTube || /youtube\.com|youtu\.be/i.test(lower)) {
        kind = 'youtube';
      } else if (/\.mp4(?:\?|$)/i.test(lower)) {
        kind = 'mp4';
      } else {
        kind = 'hls';
      }

      const relatedPdfs = (Array.isArray(raw.relatedPdfs) ? raw.relatedPdfs : [])
        .map((p) => {
          const pid = normalizeNtId(p.contentId);
          if (!pid) return null;
          return {
            contentId: pid,
            title: String(p.title || 'Class Notes').trim(),
          };
        })
        .filter((p): p is { contentId: string; title: string } => p !== null);

      // Detect if the original destination allows direct browser playback (zero server proxy!)
      let corsDirectAllowed = kind === 'youtube' || kind === 'mp4';
      if (!corsDirectAllowed && kind === 'hls') {
        const isKnownOpen =
          lower.includes('akamaized.net') ||
          lower.includes('fastly.net') ||
          lower.includes('streamfiles.eu.org') ||
          lower.includes('.b-cdn.net') ||
          lower.includes('.r2.dev') ||
          lower.includes('.workers.dev');
        if (isKnownOpen) {
          corsDirectAllowed = true;
        } else {
          try {
            const probeCtrl = new AbortController();
            const probeTimer = setTimeout(() => probeCtrl.abort(), 900);
            const probeResp = await fetch(fileUrl, {
              method: 'GET',
              headers: {
                Origin: 'https://studyace.app',
                Range: 'bytes=0-63',
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              },
              signal: probeCtrl.signal,
            });
            clearTimeout(probeTimer);
            const acao = (probeResp.headers.get('access-control-allow-origin') || '').trim();
            await probeResp.body?.cancel().catch(() => {});
            if (acao === '*' || acao === 'https://studyace.app') {
              corsDirectAllowed = true;
            }
          } catch {
            // Keep proxy fallback if CORS probe times out
          }
        }
      }

      const resolved: NtResolvedMedia = {
        ok: true,
        kind,
        manifestUrl: fileUrl,
        title: String(raw.media?.title || '').trim(),
        thumbnail: isSafeHttpUrl(raw.media?.thumbnail),
        duration: Number(raw.media?.duration) || 0,
        isPdf: kind === 'pdf',
        isDrm: Boolean(raw.media?.isDrm),
        isLive: Boolean(raw.media?.isLive),
        corsDirectAllowed,
        refererHint: null,
        relatedPdfs,
      };

      resolveCache.set(key, {
        value: resolved,
        fetchedAt: Date.now(),
        expiresAt: Date.now() + 8 * 60 * 1000,
      });
      if (resolveCache.size > 300) {
        const oldestKey = resolveCache.keys().next().value;
        if (oldestKey) resolveCache.delete(oldestKey);
      }
      return resolved;
    } catch {
      return {
        ok: false,
        error: 'Unable to load this lecture right now. Tap Retry.',
      };
    } finally {
      resolveInflight.delete(key);
    }
  })();

  resolveInflight.set(key, work);
  return work;
}
