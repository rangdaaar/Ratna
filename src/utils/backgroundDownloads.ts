import { clearPartialSegments, type OfflineLectureEntry } from './offlineVault';
import {
  downloadStreamToVault,
  type DownloadProgress,
  type StreamQualityOption,
} from './streamDownloader';

export interface StartDownloadParams {
  lectureKey: string;
  title: string;
  subtitle?: string;
  poster?: string;
  kind: 'dash' | 'hls' | 'mp4';
  manifestUrl: string;
  clearKeys?: Record<string, string> | null;
  corsDirectAllowed?: boolean;
  extraQuery?: string | null;
  refererHint?: string | null;
  qualityOption?: StreamQualityOption | null;
}

export interface ActiveBackgroundDownload {
  id: string;
  lectureKey: string;
  title: string;
  subtitle?: string;
  poster?: string;
  quality: string;
  status: 'downloading' | 'completed' | 'error' | 'cancelled';
  progress: DownloadProgress;
  error?: string;
  startedAt: number;
  completedEntry?: OfflineLectureEntry;
  params?: StartDownloadParams;
}

type Listener = (items: ActiveBackgroundDownload[]) => void;

const PERSIST_KEY = 'hexstudy_active_downloads_v1';

interface PersistedJobRecord {
  id: string;
  startedAt: number;
  params: StartDownloadParams;
}

class BackgroundDownloadManager {
  private items = new Map<string, ActiveBackgroundDownload>();
  private controllers = new Map<string, AbortController>();
  private listeners = new Set<Listener>();
  private completionListeners = new Set<(entry: OfflineLectureEntry) => void>();
  private hydrated = false;

  private persistQueue(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const records: PersistedJobRecord[] = [];
      for (const item of this.items.values()) {
        if (item.status === 'downloading' && item.params) {
          records.push({
            id: item.id,
            startedAt: item.startedAt,
            params: item.params,
          });
        }
      }
      if (records.length === 0) {
        window.localStorage.removeItem(PERSIST_KEY);
      } else {
        window.localStorage.setItem(PERSIST_KEY, JSON.stringify(records));
      }
    } catch {
      // ignore storage quota errors
    }
  }

  hydrateAndResume(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(PERSIST_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PersistedJobRecord[];
      if (!Array.isArray(parsed) || parsed.length === 0) return;
      const now = Date.now();
      for (const rec of parsed) {
        if (!rec?.params?.lectureKey || !rec.params.manifestUrl) continue;
        // Auto-resume jobs started within the last 12 hours
        if (now - (rec.startedAt || 0) > 12 * 60 * 60 * 1000) continue;
        if (!this.getByLectureKey(rec.params.lectureKey)) {
          this.startDownload(rec.params);
        }
      }
    } catch {
      // ignore corrupt persisted queue
    }
  }

  subscribe(listener: Listener): () => void {
    this.hydrateAndResume();
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  onCompleted(listener: (entry: OfflineLectureEntry) => void): () => void {
    this.completionListeners.add(listener);
    return () => {
      this.completionListeners.delete(listener);
    };
  }

  getSnapshot(): ActiveBackgroundDownload[] {
    return Array.from(this.items.values()).sort((a, b) => b.startedAt - a.startedAt);
  }

  getByLectureKey(lectureKey: string): ActiveBackgroundDownload | undefined {
    for (const item of this.items.values()) {
      if (item.lectureKey === lectureKey && item.status === 'downloading') {
        return item;
      }
    }
    return undefined;
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // ignore listener errors
      }
    }
  }

  startDownload(params: StartDownloadParams): string {
    const existing = this.getByLectureKey(params.lectureKey);
    if (existing) {
      return existing.id;
    }

    // Remove any old errored job for the same lecture before restarting
    for (const [k, v] of this.items.entries()) {
      if (v.lectureKey === params.lectureKey && v.status === 'error') {
        this.items.delete(k);
      }
    }

    const id = `bgdl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const controller = new AbortController();
    this.controllers.set(id, controller);

    const job: ActiveBackgroundDownload = {
      id,
      lectureKey: params.lectureKey,
      title: params.title,
      subtitle: params.subtitle,
      poster: params.poster,
      quality: params.qualityOption?.label || 'HD',
      status: 'downloading',
      progress: {
        phase: 'manifest',
        done: 0,
        total: 1,
        percent: 2,
        bytes: 0,
        totalBytes: params.qualityOption?.estimatedBytes,
        speedMbps: 0,
      },
      startedAt: Date.now(),
      params,
    };

    this.items.set(id, job);
    this.persistQueue();
    this.emit();

    let lastEmitTs = 0;

    const runDownloadTask = async () => {
      try {
        const entry = await downloadStreamToVault({
          lectureKey: params.lectureKey,
          title: params.title,
          subtitle: params.subtitle,
          poster: params.poster,
          kind: params.kind,
          manifestUrl: params.manifestUrl,
          clearKeys: params.clearKeys,
          corsDirectAllowed: params.corsDirectAllowed,
          extraQuery: params.extraQuery,
          refererHint: params.refererHint,
          qualityOption: params.qualityOption,
          signal: controller.signal,
          onProgress: (p) => {
            const current = this.items.get(id);
            if (!current || current.status !== 'downloading') return;
            current.progress = p;
            const now = performance.now();
            if (now - lastEmitTs >= 120 || p.percent >= 99) {
              lastEmitTs = now;
              this.emit();
            }
          },
        });

        const current = this.items.get(id);
        if (current) {
          current.status = 'completed';
          current.completedEntry = entry;
          current.progress = {
            ...current.progress,
            phase: 'packaging',
            percent: 100,
            bytes: entry.sizeBytes,
            totalBytes: entry.sizeBytes,
            speedMbps: 0,
          };
          this.persistQueue();
          this.emit();
        }

        for (const cb of this.completionListeners) {
          try {
            cb(entry);
          } catch {
            // ignore
          }
        }

        setTimeout(() => {
          const item = this.items.get(id);
          if (item && item.status === 'completed') {
            this.items.delete(id);
            this.emit();
          }
        }, 4000);
      } catch (err) {
        // ONLY treat as user cancellation if THIS job's controller was explicitly aborted!
        // Never silently delete a job on internal fetch timeout AbortErrors.
        const isUserCancel = controller.signal.aborted;
        const current = this.items.get(id);
        if (current) {
          if (isUserCancel) {
            this.items.delete(id);
          } else {
            current.status = 'error';
            current.error = err instanceof Error ? err.message : 'Download interrupted';
          }
          this.persistQueue();
          this.emit();
        }
      } finally {
        this.controllers.delete(id);
      }
    };

    // Hold a Web Lock while downloading so mobile browsers keep the background task alive
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      void navigator.locks.request(`studyace_dl_${id}`, () => runDownloadTask()).catch(() => {
        // Fallback already handled inside runDownloadTask
      });
    } else {
      void runDownloadTask();
    }

    return id;
  }

  retryDownload(id: string): void {
    const item = this.items.get(id);
    if (!item?.params) return;
    const savedParams = item.params;
    this.items.delete(id);
    this.startDownload(savedParams);
  }

  cancelDownload(id: string): void {
    const item = this.items.get(id);
    const ctrl = this.controllers.get(id);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(id);
    }
    if (item?.lectureKey) {
      void clearPartialSegments(item.lectureKey);
    }
    this.items.delete(id);
    this.persistQueue();
    this.emit();
  }

  dismissJob(id: string): void {
    this.items.delete(id);
    this.persistQueue();
    this.emit();
  }
}

export const backgroundDownloadManager = new BackgroundDownloadManager();
