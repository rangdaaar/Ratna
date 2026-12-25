import { preferCloudfrontPdfUrl } from './attachments';

export interface NoteTelegramPrepared {
  startParam: string;
  deepLink: string;
  botUsername: string;
  cachedHit: boolean;
}

const preparedNoteCache = new Map<string, { data: NoteTelegramPrepared; expiresAt: number }>();

export function normalizeTelegramNoteUrl(raw?: string | null): string {
  const cleaned = preferCloudfrontPdfUrl(raw || '').trim();
  if (!cleaned || !/^https?:\/\//i.test(cleaned)) return '';
  return cleaned;
}

export function buildNoteTelegramCacheKey(url: string, title: string): string {
  return `${normalizeTelegramNoteUrl(url)}::${title.trim().toLowerCase()}`;
}

export async function prepareNoteTelegramToken(params: {
  url: string;
  title: string;
  subtitle?: string;
}): Promise<NoteTelegramPrepared> {
  const resolvedUrl = normalizeTelegramNoteUrl(params.url);
  const title = (params.title || 'Class Notes').trim();
  const subtitle = (params.subtitle || '').trim();
  if (!resolvedUrl) {
    throw new Error('PDF link unavailable');
  }

  const key = buildNoteTelegramCacheKey(resolvedUrl, title);
  const cached = preparedNoteCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 450));
    }
    try {
      const resp = await fetch('/api/telegram/prepare-token', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mediaType: 'note',
          lectureKey: resolvedUrl,
          title,
          subtitle,
          streamUrl: resolvedUrl,
          qualityLabel: 'PDF',
          referer: 'https://www.pw.live/',
        }),
      });

      const json = (await resp.json().catch(() => null)) as
        | (NoteTelegramPrepared & { ok?: boolean; error?: string })
        | null;

      if (
        !resp.ok ||
        !json?.ok ||
        !json.deepLink ||
        !/^https:\/\/t\.me\/[a-zA-Z0-9_]+\?start=(?:nt|dl|dv1|dn1)_[A-Za-z0-9_-]+$/i.test(json.deepLink)
      ) {
        lastErr = new Error(json?.error || 'Telegram bot is currently unavailable');
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429) {
          break;
        }
        continue;
      }

      const data: NoteTelegramPrepared = {
        startParam: json.startParam,
        deepLink: json.deepLink,
        botUsername: json.botUsername,
        cachedHit: Boolean(json.cachedHit),
      };

      preparedNoteCache.set(key, {
        data,
        expiresAt: Date.now() + 20 * 60 * 1000,
      });

      return data;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('Telegram bot is currently unavailable');
    }
  }

  throw lastErr || new Error('Telegram bot is currently unavailable');
}

export function prewarmNoteTelegramToken(startParam: string): void {
  if (!/^(?:nt|dl|dv1|dn1)_[A-Za-z0-9_-]{8,58}$/i.test(startParam)) return;
  const endpoint = `/api/telegram/prewarm/${encodeURIComponent(startParam)}`;
  // Fire a guaranteed beacon (survives instant mobile app switch) + a long-lived chunked fetch
  // so Cloud Run stays awake at 100% CPU while the user switches to Telegram and taps Start!
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(endpoint);
    }
  } catch {
    // ignore beacon errors
  }
  void fetch(endpoint, { method: 'POST', credentials: 'same-origin' }).catch(() => {});
}

export function openTelegramBotLink(deepLink: string): void {
  if (!/^https:\/\/t\.me\/[a-zA-Z0-9_]+\?start=(?:nt|dl|dv1|dn1)_[A-Za-z0-9_-]+$/i.test(deepLink)) return;

  // Open via target="_blank" anchor so the Study Ace tab stays open in the background,
  // keeping our live SSE progress stream & Cloud Run CPU pinned at 100% during Telegram delivery!
  const anchor = document.createElement('a');
  anchor.href = deepLink;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    try {
      anchor.remove();
    } catch {
      // ignore
    }
  }, 150);
}
