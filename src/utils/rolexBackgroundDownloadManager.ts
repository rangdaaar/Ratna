import { useSyncExternalStore } from 'react';
import {
  getOfflineVaultUsage,
  OFFLINE_VAULT_LIMIT_BYTES,
  OfflineQuotaExceededError,
  type OfflineLectureEntry,
} from './offlineVault';
import {
  inspectQualityPlan,
  runRolexMp4Download,
  type RolexDownloadProgress,
  type RolexDownloadSource,
  type RolexQualityItem,
  type RolexSegmentPlan,
} from './rolexVideoDownloader';

export type BackgroundDownloadStatus = 'downloading' | 'paused' | 'saving' | 'done' | 'error';

export interface BackgroundDownloadJob {
  id: string;
  lectureKey: string;
  title: string;
  qualityLabel: string;
  status: BackgroundDownloadStatus;
  phase: RolexDownloadProgress['phase'];
  percent: number;
  doneSegments: number;
  totalSegments: number;
  downloadedBytes: number;
  estimatedTotalBytes: number;
  speedBytesPerSec: number;
  statusText: string;
  savedEntryId?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
}

interface InternalJobRuntime {
  paused: boolean;
  stopped: boolean;
  abortController: AbortController;
}

type StartBackgroundDownloadParams = {
  lectureKey: string;
  title: string;
  subtitle?: string;
  poster?: string;
  quality: RolexQualityItem;
  source: RolexDownloadSource;
  plan?: RolexSegmentPlan | null;
  initialEstimatedBytes?: number;
  onComplete?: (result: { entry: OfflineLectureEntry; totalBytes: number }) => void;
  onError?: (message: string) => void;
};

const jobsMap = new Map<string, BackgroundDownloadJob>();
const runtimesMap = new Map<string, InternalJobRuntime>();
const retryParamsMap = new Map<string, StartBackgroundDownloadParams>();
const listeners = new Set<() => void>();
const completedListeners = new Set<(entry: OfflineLectureEntry) => void>();
let snapshotCache: BackgroundDownloadJob[] = [];
let beforeUnloadAttached = false;

const onBeforeUnloadGuard = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = 'Video download is in progress.';
};

function syncBeforeUnloadGuard(): void {
  if (typeof window === 'undefined') return;
  let hasActive = false;
  for (const job of jobsMap.values()) {
    if (job.status === 'downloading' || job.status === 'paused' || job.status === 'saving') {
      hasActive = true;
      break;
    }
  }
  if (hasActive && !beforeUnloadAttached) {
    window.addEventListener('beforeunload', onBeforeUnloadGuard);
    beforeUnloadAttached = true;
  } else if (!hasActive && beforeUnloadAttached) {
    window.removeEventListener('beforeunload', onBeforeUnloadGuard);
    beforeUnloadAttached = false;
  }
}

function emitChange(): void {
  snapshotCache = Array.from(jobsMap.values()).sort((a, b) => b.startedAt - a.startedAt);
  syncBeforeUnloadGuard();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore subscriber error
    }
  }
}

function updateJob(id: string, patch: Partial<BackgroundDownloadJob>): void {
  const existing = jobsMap.get(id);
  if (!existing) return;
  jobsMap.set(id, {
    ...existing,
    ...patch,
    updatedAt: Date.now(),
  });
  emitChange();
}

export function subscribeBackgroundDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeBackgroundDownloadComplete(
  listener: (entry: OfflineLectureEntry) => void,
): () => void {
  completedListeners.add(listener);
  return () => {
    completedListeners.delete(listener);
  };
}

export function getBackgroundDownloadsSnapshot(): BackgroundDownloadJob[] {
  return snapshotCache;
}

export function useBackgroundDownloads(): BackgroundDownloadJob[] {
  return useSyncExternalStore(
    subscribeBackgroundDownloads,
    getBackgroundDownloadsSnapshot,
    getBackgroundDownloadsSnapshot,
  );
}

export function useBackgroundDownloadByLecture(lectureKey: string): BackgroundDownloadJob | null {
  const jobs = useBackgroundDownloads();
  if (!lectureKey) return null;
  return jobs.find((j) => j.lectureKey === lectureKey) || null;
}

export function startBackgroundVideoDownload(params: StartBackgroundDownloadParams): string {
  const {
    lectureKey,
    title,
    subtitle,
    poster,
    quality,
    source,
    plan: existingPlan,
    initialEstimatedBytes = 0,
    onComplete,
    onError,
  } = params;

  const jobId = lectureKey || `${source.downloadUrl}::${quality.id}`;

  const current = jobsMap.get(jobId);
  if (
    current &&
    (current.status === 'downloading' || current.status === 'paused' || current.status === 'saving')
  ) {
    return jobId;
  }

  retryParamsMap.set(jobId, params);

  const abortController = new AbortController();
  const runtime: InternalJobRuntime = {
    paused: false,
    stopped: false,
    abortController,
  };
  runtimesMap.set(jobId, runtime);

  const now = Date.now();
  jobsMap.set(jobId, {
    id: jobId,
    lectureKey: jobId,
    title: title || 'Lecture',
    qualityLabel: quality.label || 'HD',
    status: 'downloading',
    phase: 'preparing',
    percent: 1,
    doneSegments: 0,
    totalSegments: existingPlan?.kind === 'hls' ? existingPlan.segments.length : 1,
    downloadedBytes: 0,
    estimatedTotalBytes: initialEstimatedBytes || quality.estimatedBytes || 0,
    speedBytesPerSec: 0,
    statusText: 'Starting download…',
    startedAt: now,
    updatedAt: now,
  });
  emitChange();

  const runJob = async () => {
    try {
      // Fast non-blocking storage check (2.5s timeout so slow mobile IndexedDB never freezes at 1%)
      const usage = await Promise.race([
        getOfflineVaultUsage().catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
      ]);
      const estBytes = initialEstimatedBytes || quality.estimatedBytes || 0;
      if (usage && usage.remainingBytes < Math.max(512 * 1024, estBytes)) {
        throw new OfflineQuotaExceededError(
          usage.usedBytes,
          Math.max(512 * 1024, estBytes),
          OFFLINE_VAULT_LIMIT_BYTES,
        );
      }

      let activePlan = existingPlan || null;
      if (!activePlan) {
        updateJob(jobId, { statusText: 'Loading video stream…' });
        let lastPlanErr: unknown = null;
        for (let planAttempt = 1; planAttempt <= 2 && !activePlan; planAttempt += 1) {
          if (runtime.stopped || abortController.signal.aborted) {
            throw new DOMException('Stopped', 'AbortError');
          }
          try {
            activePlan = await inspectQualityPlan(quality, source, abortController.signal);
          } catch (planErr) {
            lastPlanErr = planErr;
            if (planAttempt < 2) {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
        }
        if (!activePlan) {
          throw lastPlanErr instanceof Error ? lastPlanErr : new Error('Could not load video segments.');
        }
      }
      if (runtime.stopped || abortController.signal.aborted) {
        throw new DOMException('Stopped', 'AbortError');
      }

      const result = await runRolexMp4Download({
        lectureKey: jobId,
        title: title || 'Lecture',
        subtitle,
        poster,
        quality,
        source,
        plan: activePlan,
        initialEstimatedBytes: initialEstimatedBytes || quality.estimatedBytes || 0,
        controller: {
          isPaused: () => runtime.paused,
          isStopped: () => runtime.stopped,
          signal: abortController.signal,
        },
        onProgress: (p) => {
          if (runtime.stopped) return;
          const prev = jobsMap.get(jobId);
          const safePercent =
            p.phase === 'done'
              ? 100
              : Math.max(prev?.percent ?? 0, Number.isFinite(p.percent) ? p.percent : 0);
          const safeDownloaded =
            p.phase === 'done'
              ? p.downloadedBytes
              : Math.max(prev?.downloadedBytes ?? 0, p.downloadedBytes || 0);
          const safeEstimated =
            p.estimatedTotalBytes > 0
              ? Math.max(p.estimatedTotalBytes, safeDownloaded)
              : Math.max(prev?.estimatedTotalBytes ?? 0, safeDownloaded);
          updateJob(jobId, {
            status: runtime.paused ? 'paused' : p.phase === 'saving' ? 'saving' : 'downloading',
            phase: p.phase,
            percent: safePercent,
            doneSegments: p.doneSegments,
            totalSegments: p.totalSegments,
            downloadedBytes: safeDownloaded,
            estimatedTotalBytes: safeEstimated,
            speedBytesPerSec: p.speedBytesPerSec || 0,
            statusText: p.statusText,
          });
        },
      });

      runtimesMap.delete(jobId);
      retryParamsMap.delete(jobId);
      updateJob(jobId, {
        status: 'done',
        phase: 'done',
        percent: 100,
        downloadedBytes: result.totalBytes,
        estimatedTotalBytes: result.totalBytes,
        speedBytesPerSec: 0,
        savedEntryId: result.entry.id,
        statusText: `Saved in App · ${(result.totalBytes / (1024 * 1024)).toFixed(1)} MB`,
      });
      for (const cb of completedListeners) {
        try {
          cb(result.entry);
        } catch {
          // ignore
        }
      }
      onComplete?.(result);
    } catch (err) {
      runtimesMap.delete(jobId);
      const wasStopped = runtime.stopped || abortController.signal.aborted;
      if (wasStopped) {
        jobsMap.delete(jobId);
        retryParamsMap.delete(jobId);
        emitChange();
        return;
      }
      const msg = err instanceof Error ? err.message : 'Download failed. Please try again.';
      updateJob(jobId, {
        status: 'error',
        speedBytesPerSec: 0,
        error: msg,
        statusText: msg,
      });
      onError?.(msg);
    }
  };

  // Hold a non-blocking unique Web Lock so mobile browsers keep the download active in background
  // WITHOUT ever queuing behind an unwinding retry lock at 1%!
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    const lockName = `studyace_rolex_dl_${jobId}_${now}_${Math.random().toString(36).slice(2, 6)}`;
    void navigator.locks
      .request(lockName, { ifAvailable: true }, (lock) => {
        if (!lock) return runJob();
        return runJob();
      })
      .catch(() => {
        void runJob();
      });
  } else {
    void runJob();
  }

  return jobId;
}

export function retryBackgroundDownload(id: string): void {
  const saved = retryParamsMap.get(id);
  if (!saved) return;
  jobsMap.delete(id);
  emitChange();
  startBackgroundVideoDownload({
    ...saved,
    plan: null, // Re-inspect fresh playlist/signature cleanly on retry
  });
}

export function togglePauseBackgroundDownload(id: string): void {
  const runtime = runtimesMap.get(id);
  const job = jobsMap.get(id);
  if (!runtime || !job) return;
  if (job.status !== 'downloading' && job.status !== 'paused') return;
  runtime.paused = !runtime.paused;
  updateJob(id, {
    status: runtime.paused ? 'paused' : 'downloading',
  });
}

export function stopBackgroundDownload(id: string): void {
  const runtime = runtimesMap.get(id);
  if (runtime) {
    runtime.stopped = true;
    runtime.paused = false;
    runtime.abortController.abort();
    runtimesMap.delete(id);
  }
  retryParamsMap.delete(id);
  if (jobsMap.delete(id)) {
    emitChange();
  }
}

export function dismissBackgroundDownload(id: string): void {
  const job = jobsMap.get(id);
  if (!job) return;
  if (job.status === 'downloading' || job.status === 'paused' || job.status === 'saving') {
    return;
  }
  retryParamsMap.delete(id);
  jobsMap.delete(id);
  emitChange();
}
