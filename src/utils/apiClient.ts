const LEGACY_API_CACHE_NAMES = ['hexstudy-api-cache', 'hexstudy-api-cache-v2'];
const FALLBACK_STORAGE_KEY = 'studyace_api_fallback_v2';
const FALLBACK_MAX_ENTRIES = 220;
const FALLBACK_TTL_MS = 48 * 60 * 60 * 1000;
const SW_RELOAD_GUARD_KEY = 'studyace_sw_heal_reload_at';
const MAX_PREFETCH_CONCURRENCY = 6;

interface FallbackCacheEntry {
  data: unknown;
  savedAt: number;
}

// Fast O(1) in-memory mirror hydrated lazily from localStorage for 0ms instant SWR reads
let memoryCacheHydrated = false;
const memoryCache = new Map<string, FallbackCacheEntry>();
const inflightGetMap = new Map<string, Promise<{ ok: boolean; status: number; data: unknown }>>();
const activePrefetches = new Set<string>();
const queuedPrefetches: string[] = [];
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function isCacheableReadUrl(url: string, init?: RequestInit): boolean {
  const method = (init?.method || 'GET').toUpperCase();
  if (method !== 'GET') return false;
  if (url.includes('refresh=1') || url.includes('_cb=')) return false;
  return (
    url.startsWith('/api/site-config') ||
    url.startsWith('/api/vidcloud/batches') ||
    url.startsWith('/api/vidcloud/batch/') ||
    url.startsWith('/api/vidcloud/topics') ||
    url.startsWith('/api/vidcloud/contents') ||
    url.startsWith('/api/vidcloud/schedule') ||
    url.startsWith('/api/books/catalog') ||
    url.startsWith('/api/books/detail/') ||
    url.startsWith('/api/vstests/bootstrap') ||
    url.startsWith('/api/vstests/series/') ||
    url.startsWith('/api/nt/batches') ||
    url.startsWith('/api/nt/overview') ||
    url.startsWith('/api/nt/content')
  );
}

function normalizeCacheUrl(url: string): string {
  try {
    const u = new URL(url, window.location.origin);
    u.searchParams.delete('_cb');
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function ensureMemoryHydrated(): void {
  if (memoryCacheHydrated || typeof window === 'undefined') return;
  memoryCacheHydrated = true;
  try {
    const raw = window.localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return;
    const map = JSON.parse(raw) as Record<string, FallbackCacheEntry>;
    if (!map || typeof map !== 'object') return;
    const now = Date.now();
    for (const [key, entry] of Object.entries(map)) {
      if (entry && typeof entry.savedAt === 'number' && now - entry.savedAt <= FALLBACK_TTL_MS * 7) {
        memoryCache.set(key, entry);
      }
    }
  } catch {
    // ignore storage quota / private mode restrictions
  }
}

function schedulePersistFallbackCache(): void {
  if (typeof window === 'undefined') return;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const entries = Array.from(memoryCache.entries());
      entries.sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
      const trimmed = entries.slice(0, FALLBACK_MAX_ENTRIES);
      if (trimmed.length < memoryCache.size) {
        memoryCache.clear();
        for (const [k, v] of trimmed) memoryCache.set(k, v);
      }
      const obj: Record<string, FallbackCacheEntry> = {};
      let approxBytes = 0;
      for (const [k, v] of trimmed) {
        const chunk = JSON.stringify(v);
        if (chunk.length > 360_000) continue;
        if (approxBytes + chunk.length > 3_400_000) break;
        obj[k] = v;
        approxBytes += chunk.length;
      }
      window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // ignore storage quota / private mode restrictions
    }
  }, 450);
}

function readFallbackCache(url: string, allowExpired = false): unknown | null {
  if (typeof window === 'undefined') return null;
  ensureMemoryHydrated();
  const key = normalizeCacheUrl(url);
  const entry = memoryCache.get(key);
  if (!entry || typeof entry.savedAt !== 'number') return null;
  if (!allowExpired && Date.now() - entry.savedAt > FALLBACK_TTL_MS) {
    return null;
  }
  return entry.data ?? null;
}

/**
 * Synchronous 0ms cache lookup for instant Stale-While-Revalidate UI rendering.
 */
export function readInstantCache<T>(url: string): T | null {
  const cached = readFallbackCache(url, false);
  if (cached && typeof cached === 'object') {
    return cached as T;
  }
  return null;
}

export function isCacheFresh(url: string, maxAgeMs = 10 * 60 * 1000): boolean {
  if (typeof window === 'undefined') return false;
  ensureMemoryHydrated();
  const entry = memoryCache.get(normalizeCacheUrl(url));
  if (!entry) return false;
  return Date.now() - entry.savedAt <= maxAgeMs;
}

function writeFallbackCache(url: string, data: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    if (
      data &&
      typeof data === 'object' &&
      (data as { meta?: { allPages?: boolean } }).meta?.allPages === false
    ) {
      return;
    }
    ensureMemoryHydrated();
    const key = normalizeCacheUrl(url);
    memoryCache.set(key, { data, savedAt: Date.now() });
    schedulePersistFallbackCache();
  } catch {
    // ignore storage quota / private mode restrictions
  }
}

function pumpPrefetchQueue(): void {
  if (typeof window === 'undefined') return;
  while (activePrefetches.size < MAX_PREFETCH_CONCURRENCY && queuedPrefetches.length > 0) {
    const url = queuedPrefetches.shift()!;
    const key = normalizeCacheUrl(url);
    if (isCacheFresh(url, 10 * 60 * 1000) || activePrefetches.has(key) || inflightGetMap.has(key)) {
      continue;
    }
    activePrefetches.add(key);
    window.setTimeout(() => {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 10_000);
      fetch(url, {
        credentials: 'same-origin',
        signal: ctrl.signal,
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      })
        .then(async (resp) => {
          if (!resp.ok) return;
          const text = await resp.text();
          if (!text || text.trimStart().startsWith('<')) return;
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === 'object') {
            writeFallbackCache(url, parsed);
          }
        })
        .catch(() => {
          // silent background prefetch
        })
        .finally(() => {
          window.clearTimeout(timer);
          activePrefetches.delete(key);
          pumpPrefetchQueue();
        });
    }, 50);
  }
}

/**
 * Concurrency-pooled background prefetch (up to 3 parallel prefetches, skipped on 2G/save-data)
 * so top subjects, chapters, and notes pre-warm cleanly instead of getting dropped.
 */
export function prefetchApiJson(url: string): void {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return;
  if (!isCacheableReadUrl(url)) return;
  const key = normalizeCacheUrl(url);
  if (isCacheFresh(url, 10 * 60 * 1000)) return;
  if (activePrefetches.has(key) || inflightGetMap.has(key) || queuedPrefetches.includes(url)) return;
  if (queuedPrefetches.length >= 12) return;

  queuedPrefetches.push(url);
  pumpPrefetchQueue();
}

export async function purgePoisonedApiCache(onlyLegacy = false): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const names = onlyLegacy
      ? LEGACY_API_CACHE_NAMES
      : [...LEGACY_API_CACHE_NAMES, ...(await window.caches.keys())].filter((n) =>
          n.includes('api-cache'),
        );
    await Promise.all(names.map((name) => window.caches.delete(name).catch(() => false)));
  } catch {
    // ignore cache storage restrictions
  }
}

async function healServiceWorkerIfNeeded(is200Html: boolean): Promise<boolean> {
  await purgePoisonedApiCache(false);
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  let hadController = Boolean(navigator.serviceWorker.controller);
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    if (is200Html) {
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    } else {
      await Promise.all(regs.map((r) => r.update().catch(() => {})));
    }
    hadController = hadController || regs.length > 0;
  } catch {
    // ignore
  }
  return hadController;
}

export interface ApiJsonResponse {
  success?: boolean;
  ok?: boolean;
  error?: string;
}

const RETRY_DELAYS_MS = [0, 200, 600, 1400];
const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const GET_ATTEMPT_TIMEOUT_MS = 18_000;

export async function fetchApiJson<T extends object>(
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T }> {
  const isGet = !init?.method || init.method.toUpperCase() === 'GET';
  const isStreamResolve = url.startsWith('/api/vidcloud/resolve-stream');
  const isPrewarm = url.startsWith('/api/vidcloud/prewarm-streams');
  const canFallback = isCacheableReadUrl(url, init) && !url.includes('todays-schedule');
  const maxAttempts = isStreamResolve || isPrewarm ? 1 : isGet ? RETRY_DELAYS_MS.length : 2;
  const attemptTimeoutMs = isStreamResolve ? 52_000 : GET_ATTEMPT_TIMEOUT_MS;
  const dedupeKey = isGet && !init?.signal ? normalizeCacheUrl(url) : null;

  if (dedupeKey) {
    const existing = inflightGetMap.get(dedupeKey);
    if (existing) {
      return existing as Promise<{ ok: boolean; status: number; data: T }>;
    }
  }

  const run = async (): Promise<{ ok: boolean; status: number; data: T }> => {
    if (isGet && typeof window !== 'undefined' && dedupeKey) {
      const bootMap = (
        window as Window & {
          __SA_BOOT_PREFETCH__?: Record<
            string,
            Promise<{ ok: boolean; status: number; data: unknown } | null> | undefined
          >;
        }
      ).__SA_BOOT_PREFETCH__;
      const bootPromise = bootMap?.[dedupeKey];
      if (bootPromise) {
        delete bootMap[dedupeKey];
        try {
          const bootRes = await bootPromise;
          if (bootRes && bootRes.ok && bootRes.data && typeof bootRes.data === 'object') {
            if (canFallback) {
              writeFallbackCache(url, bootRes.data);
            }
            return {
              ok: true,
              status: bootRes.status || 200,
              data: bootRes.data as T,
            };
          }
        } catch {
          // Fall through seamlessly to normal fetch with retries
        }
      }
    }

    const attemptFetch = async (bustCache: boolean) => {
      const reqUrl =
        bustCache && isGet
          ? `${url}${url.includes('?') ? '&' : '?'}_cb=${Date.now()}`
          : url;
      const timeoutCtrl = isGet && !init?.signal ? new AbortController() : null;
      const timeoutId = timeoutCtrl
        ? setTimeout(() => timeoutCtrl.abort(), attemptTimeoutMs)
        : null;
      try {
        const resp = await fetch(reqUrl, {
          credentials: 'same-origin',
          ...init,
          ...(timeoutCtrl ? { signal: timeoutCtrl.signal } : {}),
          ...(bustCache ? { cache: 'no-store' as RequestCache } : {}),
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(bustCache ? { 'Cache-Control': 'no-cache' } : {}),
            ...(init?.headers || {}),
          },
        });
        const text = await resp.text();
        const trimmed = text.trimStart();
        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        const looksHtml =
          contentType.includes('text/html') ||
          trimmed.startsWith('<!') ||
          trimmed.startsWith('<html') ||
          trimmed.startsWith('<HTML');
        return { resp, text, looksHtml };
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    };

    let lastResult: { resp: Response; text: string; looksHtml: boolean } | null = null;
    let lastError: unknown = null;
    let healedSw = false;
    let needCacheBust = false;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt] ?? 2000));
      }

      try {
        const result = await attemptFetch(needCacheBust);
        lastResult = result;

        if (result.looksHtml) {
          needCacheBust = true;
          if (!healedSw) {
            healedSw = true;
            await healServiceWorkerIfNeeded(result.resp.status === 200);
          }
          if (attempt < maxAttempts - 1) continue;
          break;
        }

        if (TRANSIENT_HTTP_STATUSES.has(result.resp.status) && attempt < maxAttempts - 1) {
          needCacheBust = true;
          continue;
        }

        let parsed: T;
        try {
          parsed = (result.text.trim() ? JSON.parse(result.text) : {}) as T;
        } catch {
          needCacheBust = true;
          if (attempt < maxAttempts - 1) continue;
          break;
        }

        if (result.resp.ok && canFallback) {
          writeFallbackCache(url, parsed);
        }

        return {
          ok: result.resp.ok,
          status: result.resp.status,
          data: parsed,
        };
      } catch (err) {
        lastError = err;
        if (init?.signal?.aborted) throw err;
        if (attempt < maxAttempts - 1) continue;
      }
    }

    // Last-resort stale fallback (even older cached snapshots) so users never hit an error wall
    if (canFallback) {
      const cached = readFallbackCache(url, true);
      if (cached && typeof cached === 'object') {
        return {
          ok: true,
          status: 200,
          data: cached as T,
        };
      }
    }

    if (
      lastResult?.looksHtml &&
      lastResult.resp.status === 200 &&
      typeof window !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.serviceWorker?.controller)
    ) {
      try {
        const lastReloadAt = Number(window.sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
        if (!lastReloadAt || Date.now() - lastReloadAt > 60_000) {
          window.sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(Date.now()));
          window.location.reload();
        }
      } catch {
        // ignore sessionStorage restrictions
      }
    }

    if (lastResult?.looksHtml) {
      if (lastResult.resp.status >= 500) {
        throw new Error(`Server is waking up (HTTP ${lastResult.resp.status}). Please tap Retry.`);
      }
      throw new Error('Server is temporarily busy. Please tap Retry.');
    }

    if (lastError instanceof Error && lastError.name === 'AbortError') {
      throw new Error('Request timed out on slow network. Please tap Retry.');
    }

    throw new Error('Server is temporarily busy. Please tap Retry.');
  };

  if (!dedupeKey) return run();

  const promise = run().finally(() => {
    inflightGetMap.delete(dedupeKey);
  });
  inflightGetMap.set(dedupeKey, promise);
  return promise;
}
