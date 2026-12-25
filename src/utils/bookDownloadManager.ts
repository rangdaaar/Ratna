import { useSyncExternalStore } from 'react';
import {
  checkOfflineVaultCapacity,
  formatOfflineBytes,
  getOfflineVaultUsage,
  makeStablePdfId,
  OFFLINE_VAULT_LIMIT_BYTES,
  OfflineQuotaExceededError,
  saveOfflinePdf,
  type OfflinePdfEntry,
} from './offlineVault';

export interface BookDownloadChapterSpec {
  id: string;
  title: string;
  kind: 'pdf' | 'epub' | 'direct-pdf';
  totalPages?: number;
  encryptedQuery?: string | null;
  epubZipUrl?: string | null;
  directPdfUrl?: string | null;
}

export interface StartBookDownloadParams {
  bookId: string;
  bookTitle: string;
  coverUrl?: string;
  theme?: 'dark' | 'light';
  chapters: BookDownloadChapterSpec[];
  mode: 'chapter' | 'full-book';
  onQuotaExceeded?: (err: OfflineQuotaExceededError) => void;
}

export interface BookDownloadJob {
  id: string;
  bookId: string;
  bookTitle: string;
  title: string;
  coverUrl?: string;
  mode: 'chapter' | 'full-book';
  status: 'downloading' | 'saving' | 'done' | 'error' | 'quota-exceeded';
  percent: number;
  doneChapters: number;
  totalChapters: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  statusText: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
  savedEntryId?: string;
}

const jobsMap = new Map<string, BookDownloadJob>();
const controllersMap = new Map<string, AbortController>();
const retryMap = new Map<string, StartBookDownloadParams>();
const listeners = new Set<() => void>();
const completedListeners = new Set<(entry: OfflinePdfEntry) => void>();
const quotaListeners = new Set<(err: OfflineQuotaExceededError) => void>();
let snapshotCache: BookDownloadJob[] = [];

function emitChange(): void {
  snapshotCache = Array.from(jobsMap.values()).sort((a, b) => b.startedAt - a.startedAt);
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore subscriber error
    }
  }
}

function updateJob(id: string, patch: Partial<BookDownloadJob>): void {
  const existing = jobsMap.get(id);
  if (!existing) return;
  jobsMap.set(id, {
    ...existing,
    ...patch,
    updatedAt: Date.now(),
  });
  emitChange();
}

export function subscribeBookDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function subscribeBookDownloadComplete(
  listener: (entry: OfflinePdfEntry) => void,
): () => void {
  completedListeners.add(listener);
  return () => completedListeners.delete(listener);
}

export function subscribeBookDownloadQuotaExceeded(
  listener: (err: OfflineQuotaExceededError) => void,
): () => void {
  quotaListeners.add(listener);
  return () => quotaListeners.delete(listener);
}

export function getBookDownloadsSnapshot(): BookDownloadJob[] {
  return snapshotCache;
}

export function useBookDownloads(): BookDownloadJob[] {
  return useSyncExternalStore(
    subscribeBookDownloads,
    getBookDownloadsSnapshot,
    getBookDownloadsSnapshot,
  );
}

export function buildBookChapterCanonicalUrl(
  bookId: string,
  ch: BookDownloadChapterSpec,
  bookTitle: string,
  theme: 'dark' | 'light' = 'dark',
): { url: string; mimeType: 'application/pdf' | 'text/html' } {
  const fullTitle = `${bookTitle} - ${ch.title}`;
  if (ch.kind === 'direct-pdf' && ch.directPdfUrl) {
    return {
      url: `/api/books/direct-pdf?url=${encodeURIComponent(ch.directPdfUrl)}&title=${encodeURIComponent(fullTitle)}`,
      mimeType: 'application/pdf',
    };
  }
  if (ch.kind === 'epub' && ch.epubZipUrl) {
    return {
      url: `/api/books/epub-chapter?zipUrl=${encodeURIComponent(ch.epubZipUrl)}&title=${encodeURIComponent(fullTitle)}&theme=${theme}`,
      mimeType: 'text/html',
    };
  }
  if (ch.encryptedQuery) {
    return {
      url: `/api/books/chapter-pdf?assetRef=${encodeURIComponent(ch.encryptedQuery)}&title=${encodeURIComponent(fullTitle)}&download=0`,
      mimeType: 'application/pdf',
    };
  }
  return {
    url: `book://${bookId}/${ch.id}`,
    mimeType: 'application/pdf',
  };
}

export function makeBookChapterOfflineId(
  bookId: string,
  ch: BookDownloadChapterSpec,
  bookTitle: string,
): string {
  const { url } = buildBookChapterCanonicalUrl(bookId, ch, bookTitle);
  return makeStablePdfId(url, `${bookTitle} - ${ch.title}`);
}

async function fetchBlobWithProgress(
  url: string,
  signal: AbortSignal,
  onChunk: (receivedBytes: number, totalBytes: number, speedBps: number) => void,
): Promise<Blob> {
  const resp = await fetch(url, { credentials: 'same-origin', signal });
  if (!resp.ok) {
    let errMsg = `Download failed (HTTP ${resp.status})`;
    try {
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('json')) {
        const j = (await resp.json()) as { error?: string };
        if (j?.error) errMsg = j.error;
      }
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const contentType = resp.headers.get('content-type') || 'application/octet-stream';
  const totalBytes = Number(resp.headers.get('content-length') || '0') || 0;

  if (!resp.body || typeof resp.body.getReader !== 'function') {
    const blob = await resp.blob();
    onChunk(blob.size, blob.size, 0);
    return blob;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  const startedAt = performance.now();
  let lastEmit = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      received += value.byteLength;
      const now = performance.now();
      if (now - lastEmit >= 90) {
        lastEmit = now;
        const elapsedSec = Math.max(0.15, (now - startedAt) / 1000);
        onChunk(received, totalBytes, received / elapsedSec);
      }
    }
  }

  const elapsedSec = Math.max(0.15, (performance.now() - startedAt) / 1000);
  onChunk(received, totalBytes || received, received / elapsedSec);
  return new Blob(chunks as BlobPart[], { type: contentType });
}

export function startInAppBookDownload(params: StartBookDownloadParams): string {
  const { bookId, bookTitle, coverUrl, theme = 'dark', chapters, mode, onQuotaExceeded } = params;
  if (!chapters || chapters.length === 0) return '';

  const jobId =
    mode === 'full-book'
      ? `book_full_${bookId}`
      : `book_ch_${bookId}_${chapters[0].id}`;

  const existing = jobsMap.get(jobId);
  if (existing && (existing.status === 'downloading' || existing.status === 'saving')) {
    return jobId;
  }

  retryMap.set(jobId, params);
  const controller = new AbortController();
  controllersMap.set(jobId, controller);

  const displayTitle =
    mode === 'full-book'
      ? `${bookTitle} (All ${chapters.length} Chapters)`
      : `${chapters[0].title} — ${bookTitle}`;

  const now = Date.now();
  jobsMap.set(jobId, {
    id: jobId,
    bookId,
    bookTitle,
    title: displayTitle,
    coverUrl,
    mode,
    status: 'downloading',
    percent: 4,
    doneChapters: 0,
    totalChapters: chapters.length,
    downloadedBytes: 0,
    totalBytes: 0,
    speedBytesPerSec: 0,
    statusText:
      mode === 'full-book'
        ? `Starting full book (0 / ${chapters.length} chapters)...`
        : chapters[0].kind === 'pdf'
          ? 'Assembling chapter PDF...'
          : 'Downloading to App...',
    startedAt: now,
    updatedAt: now,
  });
  emitChange();

  const run = async () => {
    try {
      // 1. Pre-flight 3 GB quota check before fetching anything
      const usage = await getOfflineVaultUsage();
      if (usage.remainingBytes < 128 * 1024) {
        throw new OfflineQuotaExceededError(usage.usedBytes, 512 * 1024, OFFLINE_VAULT_LIMIT_BYTES);
      }

      let completedBytes = 0;
      let doneCount = 0;
      let lastSavedId: string | undefined;

      // For encrypted PDFs, server assembles pages in parallel (16x), so give smooth visual progress while waiting
      const downloadOneChapter = async (ch: BookDownloadChapterSpec): Promise<void> => {
        if (controller.signal.aborted) {
          throw new DOMException('Cancelled', 'AbortError');
        }
        const { url, mimeType } = buildBookChapterCanonicalUrl(bookId, ch, bookTitle, theme);
        const entryId = makeStablePdfId(url, `${bookTitle} - ${ch.title}`);

        let pulseTimer: ReturnType<typeof setInterval> | null = null;
        if (mode === 'chapter' && ch.kind === 'pdf') {
          let pseudoPct = 8;
          pulseTimer = setInterval(() => {
            pseudoPct = Math.min(84, pseudoPct + Math.max(1.5, (86 - pseudoPct) * 0.14));
            const cur = jobsMap.get(jobId);
            if (cur && cur.status === 'downloading' && cur.downloadedBytes === 0) {
              updateJob(jobId, {
                percent: Math.round(pseudoPct),
                statusText:
                  ch.totalPages && ch.totalPages > 0
                    ? `Merging ${ch.totalPages} pages fast...`
                    : 'Merging chapter PDF...',
              });
            }
          }, 260);
        }

        let blob: Blob;
        try {
          blob = await fetchBlobWithProgress(url, controller.signal, (rec, tot, speed) => {
            if (mode === 'chapter') {
              const pct =
                tot > 0
                  ? Math.min(96, Math.max(10, Math.round((rec / tot) * 95)))
                  : Math.min(92, Math.max(18, Math.round(18 + Math.log10(rec / 1024 + 1) * 24)));
              updateJob(jobId, {
                percent: pct,
                downloadedBytes: rec,
                totalBytes: tot,
                speedBytesPerSec: speed,
                statusText:
                  tot > 0
                    ? `${formatOfflineBytes(rec)} / ${formatOfflineBytes(tot)}`
                    : `Downloading · ${formatOfflineBytes(rec)}`,
              });
            } else {
              const approxPct = Math.min(
                96,
                Math.round(((doneCount + (tot > 0 ? Math.min(0.95, rec / tot) : 0.4)) / chapters.length) * 96),
              );
              updateJob(jobId, {
                percent: Math.max(jobsMap.get(jobId)?.percent || 4, approxPct),
                downloadedBytes: completedBytes + rec,
                speedBytesPerSec: speed,
                statusText: `Chapter ${Math.min(chapters.length, doneCount + 1)} / ${chapters.length} · ${ch.title}`,
              });
            }
          });
        } finally {
          if (pulseTimer) clearInterval(pulseTimer);
        }

        if (controller.signal.aborted) {
          throw new DOMException('Cancelled', 'AbortError');
        }
        if (blob.size < 180) {
          throw new Error(`Chapter "${ch.title}" returned an empty file.`);
        }

        // Validate PDF magic header for PDF chapters
        if (mimeType === 'application/pdf') {
          const head = await blob.slice(0, 1024).text();
          if (!head.includes('%PDF-')) {
            throw new Error(`Chapter "${ch.title}" did not return a valid PDF.`);
          }
        }

        // Enforce strict 3 GB storage limit before writing into IndexedDB
        await checkOfflineVaultCapacity(blob.size, entryId);

        if (mode === 'chapter') {
          updateJob(jobId, {
            status: 'saving',
            percent: 98,
            downloadedBytes: blob.size,
            totalBytes: blob.size,
            statusText: 'Saving to App Downloads...',
          });
        }

        const entry: OfflinePdfEntry = {
          id: entryId,
          url,
          title: ch.title,
          subtitle: bookTitle,
          sizeBytes: blob.size,
          savedAt: Date.now(),
          pdfBlob: blob,
          category: 'book',
          mimeType,
          coverUrl,
          bookTitle,
        };

        await saveOfflinePdf(entry);
        completedBytes += blob.size;
        doneCount += 1;
        lastSavedId = entry.id;

        for (const cb of completedListeners) {
          try {
            cb(entry);
          } catch {
            // ignore
          }
        }

        if (mode === 'full-book') {
          updateJob(jobId, {
            doneChapters: doneCount,
            downloadedBytes: completedBytes,
            percent: Math.min(99, Math.round((doneCount / chapters.length) * 100)),
            statusText: `Saved ${doneCount} / ${chapters.length} chapters · ${formatOfflineBytes(completedBytes)}`,
          });
        }
      };

      if (mode === 'chapter') {
        await downloadOneChapter(chapters[0]);
      } else {
        // Download full book chapters 2-at-a-time for super-fast throughput while respecting quota sequentially
        const CONCURRENCY = 2;
        let idx = 0;
        let fatalErr: unknown = null;
        const workers = Array.from({ length: Math.min(CONCURRENCY, chapters.length) }, async () => {
          while (idx < chapters.length && !fatalErr && !controller.signal.aborted) {
            const ch = chapters[idx];
            idx += 1;
            try {
              await downloadOneChapter(ch);
            } catch (err) {
              if (err instanceof OfflineQuotaExceededError || controller.signal.aborted) {
                fatalErr = err;
                controller.abort();
                break;
              }
              // Single retry on transient error for individual chapter
              try {
                await downloadOneChapter(ch);
              } catch (err2) {
                if (err2 instanceof OfflineQuotaExceededError) {
                  fatalErr = err2;
                  controller.abort();
                  break;
                }
                // Continue remaining chapters unless all fail
              }
            }
          }
        });
        await Promise.all(workers);
        if (fatalErr) throw fatalErr;
        if (doneCount === 0) {
          throw new Error('Could not download book chapters. Please try again.');
        }
      }

      controllersMap.delete(jobId);
      retryMap.delete(jobId);
      updateJob(jobId, {
        status: 'done',
        percent: 100,
        doneChapters: doneCount,
        downloadedBytes: completedBytes,
        totalBytes: completedBytes,
        speedBytesPerSec: 0,
        savedEntryId: lastSavedId,
        statusText:
          mode === 'full-book'
            ? `Saved ${doneCount} chapters · ${formatOfflineBytes(completedBytes)}`
            : `Saved in App · ${formatOfflineBytes(completedBytes)}`,
      });

      setTimeout(() => {
        const cur = jobsMap.get(jobId);
        if (cur && cur.status === 'done') {
          jobsMap.delete(jobId);
          emitChange();
        }
      }, 3500);
    } catch (err) {
      controllersMap.delete(jobId);
      if (err instanceof OfflineQuotaExceededError) {
        updateJob(jobId, {
          status: 'quota-exceeded',
          speedBytesPerSec: 0,
          error: err.message,
          statusText: '3 GB Storage Limit Reached — Delete files to continue',
        });
        onQuotaExceeded?.(err);
        for (const cb of quotaListeners) {
          try {
            cb(err);
          } catch {
            // ignore
          }
        }
        return;
      }

      if (controller.signal.aborted) {
        jobsMap.delete(jobId);
        retryMap.delete(jobId);
        emitChange();
        return;
      }

      const msg = err instanceof Error ? err.message : 'Book download failed';
      updateJob(jobId, {
        status: 'error',
        speedBytesPerSec: 0,
        error: msg,
        statusText: msg,
      });
    }
  };

  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    void navigator.locks.request(`studyace_book_dl_${jobId}`, () => run()).catch(() => {});
  } else {
    void run();
  }

  return jobId;
}

export function cancelBookDownload(id: string): void {
  const ctrl = controllersMap.get(id);
  if (ctrl) {
    ctrl.abort();
    controllersMap.delete(id);
  }
  jobsMap.delete(id);
  retryMap.delete(id);
  emitChange();
}

export function retryBookDownload(id: string): void {
  const saved = retryMap.get(id);
  if (!saved) return;
  jobsMap.delete(id);
  emitChange();
  startInAppBookDownload(saved);
}

export function dismissBookDownload(id: string): void {
  jobsMap.delete(id);
  retryMap.delete(id);
  emitChange();
}
