import {
  CheckCircle2,
  Download,
  HardDriveDownload,
  Loader2,
  Pause,
  Play,
  Square,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import cutePandaMascot from '../assets/images/cute_3d_panda_mascot_1797252108503.jpg';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import type { OfflineLectureEntry } from '../utils/offlineVault';
import {
  dismissBackgroundDownload,
  retryBackgroundDownload,
  startBackgroundVideoDownload,
  stopBackgroundDownload,
  togglePauseBackgroundDownload,
  useBackgroundDownloadByLecture,
} from '../utils/rolexBackgroundDownloadManager';
import {
  estimateSegmentsTotalBytes,
  formatMbValue,
  inspectQualityPlan,
  loadRolexQualities,
  resolveRolexDownloadSource,
  type RolexDownloadSource,
  type RolexQualityItem,
  type RolexSegmentPlan,
} from '../utils/rolexVideoDownloader';
import { TelegramBadgeIcon } from './TelegramLogo';
import { openTelegramBotLink, prewarmNoteTelegramToken } from '../utils/telegramNotes';
import type { ResolvedStreamPayload } from '../utils/streamPrewarm';

interface PreparedVideoTelegram {
  startParam: string;
  deepLink: string;
  botUsername: string;
}

interface TelegramLiveProgressState {
  startParam: string;
  deepLink: string;
  stage: 'queued' | 'preparing' | 'awaiting_start' | 'uploading' | 'sent' | 'error' | 'cancelled';
  percent: number;
  speedMbps: number;
  downloadedBytes: number;
  totalBytes: number;
  etaSec: number | null;
  phaseLabel: string;
  cachedHit: boolean;
  error: string | null;
}

const PROGRESS_BLOCK_INDICES = Array.from({ length: 16 }, (_, i) => i);

function formatDownloadedMb(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function AnimatedBlockProgress({
  percent,
  accent,
  active,
}: {
  percent: number;
  accent: 'telegram' | 'indigo' | 'emerald';
  active: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const totalBlocks = PROGRESS_BLOCK_INDICES.length;
  const filledCount = Math.min(
    totalBlocks,
    clamped >= 100 ? totalBlocks : Math.max(clamped > 0 ? 1 : 0, Math.floor((clamped / 100) * totalBlocks)),
  );
  const leadingIdx = active && filledCount < totalBlocks ? filledCount : -1;

  const filledClass =
    accent === 'emerald'
      ? 'bg-emerald-500'
      : accent === 'telegram'
        ? 'bg-[#0ea5e9]'
        : 'bg-[#0284c7]';

  const leadingClass =
    accent === 'emerald'
      ? 'bg-emerald-400/75'
      : accent === 'telegram'
        ? 'bg-[#7dd3fc]/85'
        : 'bg-[#38bdf8]/85';

  return (
    <div
      className="flex items-center gap-[3px] w-full h-2.5 p-[2px] rounded-md bg-slate-200/80 dark:bg-white/[0.08]"
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      {PROGRESS_BLOCK_INDICES.map((idx) => {
        const isFilled = idx < filledCount;
        const isLeading = idx === leadingIdx;
        return (
          <div
            key={idx}
            className={`flex-1 h-full rounded-[2px] transition-all duration-150 ${
              isFilled ? filledClass : isLeading ? leadingClass : 'bg-slate-300/60 dark:bg-white/[0.12]'
            }`}
          />
        );
      })}
    </div>
  );
}

const preparedVideoTelegramCache = new Map<string, { data: PreparedVideoTelegram; expiresAt: number }>();

interface RolexVideoDownloadModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  lectureKey?: string;
  poster?: string;
  durationSec?: number;
  targetPlayUrl: string;
  batchId?: string;
  subjectSlug?: string;
  activeLectureId?: string;
  resolvedStream: ResolvedStreamPayload | null;
  offlineEntry?: OfflineLectureEntry | null;
  onStatusNotify?: (kind: 'loading' | 'success' | 'error', msg: string) => void;
  onStateChange?: (state: { active: boolean; percent: number; completed: boolean }) => void;
  onDownloadSaved?: () => void;
}

export function RolexVideoDownloadModal({
  open,
  onClose,
  title,
  subtitle,
  lectureKey,
  poster,
  durationSec,
  targetPlayUrl,
  batchId,
  subjectSlug,
  activeLectureId,
  resolvedStream,
  offlineEntry,
  onStatusNotify,
  onStateChange,
  onDownloadSaved,
}: RolexVideoDownloadModalProps) {
  const [source, setSource] = useState<RolexDownloadSource | null>(null);
  const [qualities, setQualities] = useState<RolexQualityItem[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);
  const [loadingQualities, setLoadingQualities] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [segmentPlan, setSegmentPlan] = useState<RolexSegmentPlan | null>(null);
  const [estimatedBytes, setEstimatedBytes] = useState<number>(0);
  const [localError, setLocalError] = useState<string | null>(null);

  const [tgPrepared, setTgPrepared] = useState<PreparedVideoTelegram | null>(null);
  const [tgLoading, setTgLoading] = useState(false);
  const [tgLive, setTgLive] = useState<TelegramLiveProgressState | null>(null);

  const [directMp4, setDirectMp4] = useState<{
    stage: 'preparing' | 'ready' | 'error';
    percent: number;
    downloadedBytes: number;
    totalBytes: number;
    phaseLabel: string;
    downloadUrl: string | null;
    filename: string;
    jobId: string | null;
    error: string | null;
  } | null>(null);

  const inspectAbortRef = useRef<AbortController | null>(null);
  const directAbortRef = useRef<AbortController | null>(null);
  const tgEventSourceRef = useRef<EventSource | null>(null);
  const loadedForKeyRef = useRef<string>('');

  const jobKey = lectureKey || targetPlayUrl || resolvedStream?.manifestUrl || '';
  const streamKey = `${targetPlayUrl}::${resolvedStream?.manifestUrl || ''}::${offlineEntry?.id || ''}`;
  const selectedQuality = selectedIdx >= 0 ? qualities[selectedIdx] || null : null;

  const activeJob = useBackgroundDownloadByLecture(jobKey);
  const isDownloading =
    activeJob?.status === 'downloading' ||
    activeJob?.status === 'paused' ||
    activeJob?.status === 'saving';
  const isPaused = activeJob?.status === 'paused';

  // Report live background download status to player top bar button
  useEffect(() => {
    onStateChange?.({
      active: Boolean(isDownloading),
      percent: Math.round(activeJob?.percent || 0),
      completed: activeJob?.status === 'done',
    });
  }, [isDownloading, activeJob?.percent, activeJob?.status, onStateChange]);

  // Reset local quality list when switching to a different lecture (does NOT cancel background jobs)
  useEffect(() => {
    if (loadedForKeyRef.current && loadedForKeyRef.current !== streamKey) {
      inspectAbortRef.current?.abort();
      directAbortRef.current?.abort();
      tgEventSourceRef.current?.close();
      tgEventSourceRef.current = null;
      setSource(null);
      setQualities([]);
      setSelectedIdx(-1);
      setSegmentPlan(null);
      setEstimatedBytes(0);
      setLocalError(null);
      setLoadError(null);
      setTgLive(null);
      setDirectMp4(null);
      loadedForKeyRef.current = '';
    }
  }, [streamKey]);

  useEffect(() => {
    return () => {
      directAbortRef.current?.abort();
      tgEventSourceRef.current?.close();
      tgEventSourceRef.current = null;
    };
  }, []);

  const inspectSelectedQuality = useCallback(
    async (idx: number, qualList: RolexQualityItem[], activeSource: RolexDownloadSource) => {
      const qual = qualList[idx];
      if (!qual) return;

      inspectAbortRef.current?.abort();
      const ctrl = new AbortController();
      inspectAbortRef.current = ctrl;

      setSelectedIdx(idx);
      setSegmentPlan(null);
      setEstimatedBytes(qual.estimatedBytes || 0);
      setLocalError(null);

      if (qual.kind === 'dash') {
        setSegmentPlan({
          kind: 'dash',
          segments: [],
          mp4TotalBytes: qual.estimatedBytes || undefined,
        });
        setEstimatedBytes(qual.estimatedBytes || 0);
        return;
      }

      try {
        const plan = await inspectQualityPlan(qual, activeSource, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setSegmentPlan(plan);

        if (plan.kind === 'mp4') {
          setEstimatedBytes(plan.mp4TotalBytes || qual.estimatedBytes || 0);
          return;
        }

        if (plan.segments.length > 0) {
          const est = await estimateSegmentsTotalBytes(plan.segments, activeSource, ctrl.signal);
          if (!ctrl.signal.aborted && est > 0) {
            setEstimatedBytes(est);
          }
        }
      } catch {
        // Non-blocking: startBackgroundVideoDownload will fetch plan directly if needed
      }
    },
    [],
  );

  const loadSourcesAndQualities = useCallback(async () => {
    if (offlineEntry) return;
    if (resolvedStream?.kind === 'youtube') return;

    inspectAbortRef.current?.abort();
    const ctrl = new AbortController();
    inspectAbortRef.current = ctrl;

    setLoadingQualities(true);
    setLoadError(null);
    setLocalError(null);
    setQualities([]);
    setSelectedIdx(-1);
    setSegmentPlan(null);
    setEstimatedBytes(0);

    try {
      let resolvedSrc: RolexDownloadSource | null = null;
      let list: RolexQualityItem[] = [];

      // Always download from the EXACT stream currently playing (DASH, HLS, or MP4)!
      if (
        resolvedStream?.manifestUrl &&
        (resolvedStream.kind === 'dash' ||
          resolvedStream.kind === 'hls' ||
          resolvedStream.kind === 'mp4')
      ) {
        const directCandidate: RolexDownloadSource = {
          source: 'direct',
          kind: resolvedStream.kind,
          downloadUrl: resolvedStream.manifestUrl,
          clearKeys: resolvedStream.clearKeys || null,
          batchId: batchId || '',
          subjectId: subjectSlug || '',
          childId: activeLectureId || '',
          refererHint: resolvedStream.refererHint || undefined,
          extraQuery: resolvedStream.extraQuery || undefined,
          corsDirectAllowed: Boolean(resolvedStream.corsDirectAllowed),
        };
        try {
          list = await loadRolexQualities(directCandidate, ctrl.signal);
          resolvedSrc = directCandidate;
        } catch {
          if (ctrl.signal.aborted) return;
          resolvedSrc = null;
        }
      }

      if (!resolvedSrc) {
        resolvedSrc = await resolveRolexDownloadSource({
          batchId,
          childId: activeLectureId,
          subjectId: subjectSlug,
          targetPlayUrl,
          manifestUrl: resolvedStream?.manifestUrl,
          kind: resolvedStream?.kind,
          refererHint: resolvedStream?.refererHint,
          extraQuery: resolvedStream?.extraQuery,
          corsDirectAllowed: resolvedStream?.corsDirectAllowed,
        });
        if (ctrl.signal.aborted) return;
        resolvedSrc = {
          ...resolvedSrc,
          clearKeys: resolvedSrc.clearKeys ?? resolvedStream?.clearKeys ?? null,
          batchId: resolvedSrc.batchId || batchId || '',
          subjectId: resolvedSrc.subjectId || subjectSlug || '',
          childId: resolvedSrc.childId || activeLectureId || '',
        };
        list = await loadRolexQualities(resolvedSrc, ctrl.signal);
        if (ctrl.signal.aborted) return;
      }

      setSource(resolvedSrc);
      setQualities(list);
      loadedForKeyRef.current = streamKey;
      setLoadingQualities(false);

      if (list.length > 0) {
        const idx720 = list.findIndex((q) => q.height === 720);
        const idx480 = list.findIndex((q) => q.height === 480);
        const initialIdx = idx720 >= 0 ? idx720 : idx480 >= 0 ? idx480 : 0;
        void inspectSelectedQuality(initialIdx, list, resolvedSrc);
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setLoadingQualities(false);
      setLoadError(err instanceof Error ? err.message : 'Could not load quality options.');
    }
  }, [
    offlineEntry,
    resolvedStream,
    batchId,
    activeLectureId,
    subjectSlug,
    targetPlayUrl,
    streamKey,
    inspectSelectedQuality,
  ]);

  useEffect(() => {
    if (!open) return;
    if (offlineEntry || resolvedStream?.kind === 'youtube') return;
    if (loadedForKeyRef.current === streamKey && qualities.length > 0) return;
    if (loadingQualities || loadError) return;
    void loadSourcesAndQualities();
  }, [
    open,
    offlineEntry,
    resolvedStream?.kind,
    streamKey,
    qualities.length,
    loadingQualities,
    loadError,
    loadSourcesAndQualities,
  ]);

  const activeTelegramStreamUrl =
    selectedQuality?.url || source?.downloadUrl || resolvedStream?.manifestUrl || '';
  const activeTelegramQualityLabel = selectedQuality?.label || 'HD';
  const activeTelegramReferer = source?.refererHint || resolvedStream?.refererHint || '';
  const activeTelegramExtraQuery = source?.extraQuery || resolvedStream?.extraQuery || '';

  const requestVideoTelegramToken = useCallback(async (): Promise<PreparedVideoTelegram> => {
    const streamUrl = activeTelegramStreamUrl.trim();
    if (!streamUrl) {
      throw new Error('Video stream is still loading. Please try again in a moment.');
    }
    const cacheKey = `${streamUrl}::${activeTelegramQualityLabel}::${title.trim().toLowerCase()}`;
    const hit = preparedVideoTelegramCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.data;
    }

    const resp = await fetch('/api/telegram/prepare-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaType: 'video',
        lectureKey: lectureKey || targetPlayUrl || streamUrl,
        title: title || 'Lecture',
        subtitle: subtitle || '',
        streamUrl,
        qualityLabel: activeTelegramQualityLabel,
        referer: activeTelegramReferer,
        extraQuery: activeTelegramExtraQuery,
        poster: poster || '',
        durationSec: durationSec || 0,
        clearKeys: resolvedStream?.clearKeys || null,
        batchId: batchId || '',
        subjectId: subjectSlug || '',
        childId: activeLectureId || '',
      }),
    });
    const json = (await resp.json().catch(() => null)) as
      | (PreparedVideoTelegram & { ok?: boolean; error?: string })
      | null;
    if (
      !resp.ok ||
      !json?.ok ||
      !json.deepLink ||
      !/^https:\/\/t\.me\/[a-zA-Z0-9_]+\?start=(?:nt|dl|dv1|dn1)_[A-Za-z0-9_-]+$/i.test(json.deepLink)
    ) {
      throw new Error(json?.error || 'Telegram bot is currently unavailable');
    }
    const prepared: PreparedVideoTelegram = {
      startParam: json.startParam,
      deepLink: json.deepLink,
      botUsername: json.botUsername,
    };
    preparedVideoTelegramCache.set(cacheKey, {
      data: prepared,
      expiresAt: Date.now() + 20 * 60 * 1000,
    });
    return prepared;
  }, [
    activeTelegramStreamUrl,
    activeTelegramQualityLabel,
    activeTelegramReferer,
    activeTelegramExtraQuery,
    lectureKey,
    targetPlayUrl,
    title,
    subtitle,
    poster,
    durationSec,
    resolvedStream?.clearKeys,
    batchId,
    subjectSlug,
    activeLectureId,
  ]);

  // Silently pre-prepare Telegram 1-tap deep link when modal opens or quality changes
  useEffect(() => {
    if (!open || offlineEntry || resolvedStream?.kind === 'youtube') return;
    if (!activeTelegramStreamUrl) {
      setTgPrepared(null);
      return;
    }
    let cancelled = false;
    void requestVideoTelegramToken()
      .then((prepared) => {
        if (!cancelled) setTgPrepared(prepared);
      })
      .catch(() => {
        if (!cancelled) setTgPrepared(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, offlineEntry, resolvedStream?.kind, activeTelegramStreamUrl, requestVideoTelegramToken]);

  const startTelegramLiveStream = useCallback((prepared: PreparedVideoTelegram) => {
    tgEventSourceRef.current?.close();
    tgEventSourceRef.current = null;

    setTgLive({
      startParam: prepared.startParam,
      deepLink: prepared.deepLink,
      stage: 'preparing',
      percent: 4,
      speedMbps: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      etaSec: null,
      phaseLabel: 'Turbo download starting…',
      cachedHit: false,
      error: null,
    });

    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(
      `/api/telegram/live-progress/${encodeURIComponent(prepared.startParam)}`,
    );
    tgEventSourceRef.current = es;

    es.onmessage = (ev) => {
      try {
        const snap = JSON.parse(ev.data) as {
          found?: boolean;
          stage?: TelegramLiveProgressState['stage'];
          percent?: number;
          speedMbps?: number;
          downloadedBytes?: number;
          totalBytes?: number;
          etaSec?: number | null;
          phaseLabel?: string;
          cachedHit?: boolean;
          error?: string | null;
        };
        const stage = snap.stage || 'preparing';
        setTgLive((prev) => {
          const sameJob = prev && prev.startParam === prepared.startParam;
          const rawPct = typeof snap.percent === 'number' ? snap.percent : 0;
          const rawDl = typeof snap.downloadedBytes === 'number' ? snap.downloadedBytes : 0;
          const rawTotal = typeof snap.totalBytes === 'number' ? snap.totalBytes : 0;
          const safePct = stage === 'sent' ? 100 : Math.max(sameJob ? prev.percent : 0, rawPct);
          const safeDl = Math.max(sameJob ? prev.downloadedBytes : 0, rawDl);
          const safeTotal = rawTotal > 0 ? Math.max(rawTotal, safeDl) : sameJob ? Math.max(prev.totalBytes, safeDl) : safeDl;
          return {
            startParam: prepared.startParam,
            deepLink: prepared.deepLink,
            stage,
            percent: safePct,
            speedMbps: typeof snap.speedMbps === 'number' ? snap.speedMbps : 0,
            downloadedBytes: safeDl,
            totalBytes: safeTotal,
            etaSec: typeof snap.etaSec === 'number' ? snap.etaSec : null,
            phaseLabel: snap.phaseLabel || 'Processing…',
            cachedHit: Boolean(snap.cachedHit),
            error: snap.error || null,
          };
        });
        if (stage === 'sent') {
          hapticSuccess();
          es.close();
          if (tgEventSourceRef.current === es) tgEventSourceRef.current = null;
        } else if (stage === 'error' || stage === 'cancelled' || snap.found === false) {
          es.close();
          if (tgEventSourceRef.current === es) tgEventSourceRef.current = null;
        }
      } catch {
        // ignore malformed SSE packet
      }
    };

    es.onerror = () => {
      es.close();
      if (tgEventSourceRef.current === es) tgEventSourceRef.current = null;
    };
  }, []);

  const handleGetVideoOnTelegram = async () => {
    hapticBounce();
    if (tgPrepared) {
      prewarmNoteTelegramToken(tgPrepared.startParam);
      startTelegramLiveStream(tgPrepared);
      openTelegramBotLink(tgPrepared.deepLink);
      onStatusNotify?.('success', 'Opening Telegram Bot...');
      return;
    }
    if (tgLoading) return;
    setTgLoading(true);
    onStatusNotify?.('loading', 'Opening Telegram...');
    try {
      const prepared = await requestVideoTelegramToken();
      setTgPrepared(prepared);
      prewarmNoteTelegramToken(prepared.startParam);
      startTelegramLiveStream(prepared);
      openTelegramBotLink(prepared.deepLink);
      hapticSuccess();
      onStatusNotify?.('success', 'Opening Telegram Bot...');
    } catch (err) {
      onStatusNotify?.(
        'error',
        err instanceof Error ? err.message : 'Telegram bot is currently unavailable',
      );
    } finally {
      setTgLoading(false);
    }
  };

  const handleSelectQuality = (idx: number) => {
    if (isDownloading || !source) return;
    hapticTap();
    directAbortRef.current?.abort();
    setDirectMp4(null);
    void inspectSelectedQuality(idx, qualities, source);
  };

  const handleStartDownload = () => {
    if (isDownloading || !selectedQuality || !source) return;
    hapticBounce();
    setLocalError(null);
    if (activeJob && (activeJob.status === 'done' || activeJob.status === 'error')) {
      dismissBackgroundDownload(activeJob.id);
    }

    onStatusNotify?.('loading', `Downloading ${selectedQuality.label} in App…`);
    startBackgroundVideoDownload({
      lectureKey: jobKey,
      title,
      subtitle,
      poster,
      quality: selectedQuality,
      source,
      plan: segmentPlan,
      initialEstimatedBytes: estimatedBytes || selectedQuality.estimatedBytes || 0,
      onComplete: (res) => {
        hapticSuccess();
        onDownloadSaved?.();
        onStatusNotify?.(
          'success',
          `Saved in App Downloads (${(res.totalBytes / (1024 * 1024)).toFixed(1)} MB)`,
        );
      },
      onError: (msg) => {
        onStatusNotify?.('error', msg);
      },
    });
  };

  const triggerNativeFileDownload = (href: string, filename: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDirectDeviceDownload = async () => {
    if (!selectedQuality || !source) return;
    if (directMp4?.stage === 'preparing') return;
    hapticBounce();
    setLocalError(null);

    const safeBase = `${(title || 'StudyAce_Lecture')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100)} (${selectedQuality.label || 'HD'})`;
    const filename = `${safeBase}.mp4`;

    // Fast Path 1: Direct MP4/WebM from original destination -> trigger native browser download immediately!
    const directMp4SourceUrl =
      segmentPlan?.kind === 'mp4' && segmentPlan.mp4Url
        ? segmentPlan.mp4Url
        : selectedQuality.kind === 'mp4' && selectedQuality.url
          ? selectedQuality.url
          : source.kind === 'mp4'
            ? source.downloadUrl
            : '';

    if (directMp4SourceUrl && /^https?:\/\//i.test(directMp4SourceUrl)) {
      const params = new URLSearchParams({
        url: directMp4SourceUrl,
        name: filename,
      });
      if (source.refererHint) params.set('referer', source.refererHint);
      const href = `/api/download/direct-file?${params.toString()}`;
      setDirectMp4({
        stage: 'ready',
        percent: 100,
        downloadedBytes: estimatedBytes || selectedQuality.estimatedBytes || 0,
        totalBytes: estimatedBytes || selectedQuality.estimatedBytes || 0,
        phaseLabel: 'Direct download started!',
        downloadUrl: href,
        filename,
        jobId: null,
        error: null,
      });
      triggerNativeFileDownload(href, filename);
      hapticSuccess();
      onStatusNotify?.('success', `Direct download started (${selectedQuality.label})`);
      return;
    }

    // Fast Path 2: Encrypted HLS / DASH -> server fetches directly from original CDN & remuxes lossless MP4 -> native browser download!
    directAbortRef.current?.abort();
    const ctrl = new AbortController();
    directAbortRef.current = ctrl;

    const targetStreamUrl =
      selectedQuality.kind === 'hls' && selectedQuality.url
        ? selectedQuality.url
        : source.downloadUrl || resolvedStream?.manifestUrl || '';

    setDirectMp4({
      stage: 'preparing',
      percent: 2,
      downloadedBytes: 0,
      totalBytes: estimatedBytes || selectedQuality.estimatedBytes || 0,
      phaseLabel: `Preparing direct ${selectedQuality.label} MP4…`,
      downloadUrl: null,
      filename,
      jobId: null,
      error: null,
    });
    onStatusNotify?.('loading', `Preparing direct ${selectedQuality.label} MP4…`);

    try {
      const prepRes = await fetch('/api/download/dash-prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          streamUrl: targetStreamUrl,
          qualityLabel: selectedQuality.label || '480p',
          title: title || 'Lecture',
          referer: source.refererHint || resolvedStream?.refererHint || '',
          extraQuery: source.extraQuery || resolvedStream?.extraQuery || '',
          clearKeys: source.clearKeys || resolvedStream?.clearKeys || null,
          batchId: source.batchId || batchId || '',
          subjectId: source.subjectId || subjectSlug || '',
          childId: source.childId || activeLectureId || '',
        }),
      });
      const prep = (await prepRes.json().catch(() => null)) as {
        ok?: boolean;
        jobId?: string;
        error?: string;
      } | null;

      if (!prepRes.ok || !prep?.ok || !prep.jobId) {
        throw new Error(prep?.error || 'Could not prepare direct MP4.');
      }
      const jobId = prep.jobId;

      for (let poll = 0; poll < 300; poll += 1) {
        if (ctrl.signal.aborted) return;
        const stRes = await fetch(`/api/download/dash-status/${encodeURIComponent(jobId)}`, {
          cache: 'no-store',
          signal: ctrl.signal,
        });
        const st = (await stRes.json().catch(() => null)) as {
          ok?: boolean;
          stage?: 'preparing' | 'ready' | 'error' | 'cancelled';
          progress?: number;
          downloadedBytes?: number;
          totalBytes?: number;
          phaseLabel?: string;
          error?: string | null;
        } | null;

        if (!stRes.ok || !st?.ok) {
          throw new Error(st?.error || 'Direct MP4 preparation expired.');
        }

        if (st.stage === 'error' || st.stage === 'cancelled') {
          throw new Error(st.error || 'Direct MP4 download failed.');
        }

        if (st.stage === 'ready') {
          const href = `/api/download/dash-file/${encodeURIComponent(jobId)}?download=1&name=${encodeURIComponent(filename)}`;
          setDirectMp4({
            stage: 'ready',
            percent: 100,
            downloadedBytes: st.totalBytes || st.downloadedBytes || 0,
            totalBytes: st.totalBytes || st.downloadedBytes || 0,
            phaseLabel: 'Direct MP4 ready!',
            downloadUrl: href,
            filename,
            jobId,
            error: null,
          });
          triggerNativeFileDownload(href, filename);
          hapticSuccess();
          onStatusNotify?.(
            'success',
            `Direct MP4 download started (${formatMbValue(st.totalBytes || st.downloadedBytes)} MB)`,
          );
          return;
        }

        setDirectMp4((prev) => ({
          stage: 'preparing',
          percent: Math.max(prev?.percent || 2, Math.min(99, Math.round(st.progress || 2))),
          downloadedBytes: Math.max(prev?.downloadedBytes || 0, st.downloadedBytes || 0),
          totalBytes: st.totalBytes || prev?.totalBytes || estimatedBytes || 0,
          phaseLabel: st.phaseLabel || `Preparing ${selectedQuality.label} MP4…`,
          downloadUrl: null,
          filename,
          jobId,
          error: null,
        }));

        await new Promise((r) => setTimeout(r, 450));
      }
      throw new Error('Direct MP4 timed out. Please retry.');
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Direct MP4 download failed.';
      setDirectMp4({
        stage: 'error',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        phaseLabel: 'Failed',
        downloadUrl: null,
        filename,
        jobId: null,
        error: msg,
      });
      onStatusNotify?.('error', msg);
    }
  };

  const errorToShow = localError || (activeJob?.status === 'error' ? activeJob.error : null);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-[260] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/50 backdrop-blur-md"
        >
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[388px] max-h-[84vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl hex-glass-popover shadow-2xl text-slate-900 dark:text-white flex flex-col"
          >
            {/* Mobile grab handle */}
            <div className="sm:hidden flex justify-center pt-2">
              <span className="w-9 h-1 rounded-full bg-slate-300 dark:bg-white/20" />
            </div>

            {/* Clean Header */}
            <div className="flex items-center justify-between gap-2.5 px-4 pt-3.5 pb-3 border-b border-sky-200/50 dark:border-sky-300/15">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg sa-bevel-tile flex items-center justify-center shrink-0">
                  <Download className="w-3.5 h-3.5 stroke-[2.3]" />
                </div>
                <h3 className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white leading-tight truncate">
                  Download Video
                </h3>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close download sheet"
                className="w-7.5 h-7.5 rounded-lg sa-bevel-btn text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Body */}
            <div className="px-4 pt-3.5 pb-2 flex flex-col gap-3">
              {offlineEntry ? (
                <div className="flex flex-col gap-2 pb-2">
                  <div className="flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-400/25">
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-emerald-700 dark:text-emerald-200 truncate">
                        Saved in App Downloads ({offlineEntry.quality || 'HD'})
                      </p>
                      <p className="text-[11.5px] font-mono tabular-nums text-emerald-600 dark:text-emerald-300/80">
                        {formatMbValue(offlineEntry.sizeBytes)} MB · Available offline
                      </p>
                    </div>
                    <CheckCircle2 className="w-4.5 h-4.5 text-emerald-500 dark:text-emerald-400 shrink-0" />
                  </div>
                  {offlineEntry.videoBlob && (
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        const ext = offlineEntry.mode === 'hls-ts' ? 'ts' : 'mp4';
                        const safeName = `${(offlineEntry.title || title || 'Lecture')
                          .replace(/[\\/:*?"<>|]+/g, ' ')
                          .trim()
                          .slice(0, 120)} (${offlineEntry.quality || 'HD'}).${ext}`;
                        const url = URL.createObjectURL(offlineEntry.videoBlob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = safeName;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        setTimeout(() => URL.revokeObjectURL(url), 4000);
                      }}
                      className="w-full h-9 px-3.5 rounded-xl sa-bevel-btn text-slate-900 dark:text-white text-[12.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span>Save File to Device</span>
                    </button>
                  )}
                </div>
              ) : resolvedStream?.kind === 'youtube' ? (
                <div className="px-3.5 py-5 rounded-xl sr-surface text-center">
                  <p className="text-[13px] font-medium text-slate-600 dark:text-slate-300">
                    Direct MP4 download is not available for YouTube streams.
                  </p>
                </div>
              ) : (
                <>
                  {/* Compact Quality Picker */}
                  {loadingQualities ? (
                    <div className="flex items-center justify-center gap-2 py-5 rounded-xl sr-surface text-slate-600 dark:text-slate-300 text-[12.5px]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#0ea5e9]" />
                      <span>Loading qualities…</span>
                    </div>
                  ) : loadError ? (
                    <div className="px-3.5 py-3.5 rounded-xl bg-rose-500/10 border border-rose-400/25 flex flex-col gap-2 items-center text-center">
                      <p className="text-[12.5px] text-rose-700 dark:text-rose-200">{loadError}</p>
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          loadedForKeyRef.current = '';
                          setLoadError(null);
                          void loadSourcesAndQualities();
                        }}
                        className="h-8 px-3.5 rounded-lg sa-btn-cyan text-white text-[12px] font-bold cursor-pointer whitespace-nowrap"
                      >
                        Retry
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`grid grid-cols-2 gap-2 transition-opacity ${
                        isDownloading ? 'opacity-50 pointer-events-none' : ''
                      }`}
                    >
                      {qualities.map((q, idx) => {
                        const isSelected = idx === selectedIdx;
                        const sizeMb =
                          isSelected && estimatedBytes > 0
                            ? `${formatMbValue(estimatedBytes)} MB`
                            : q.estimatedBytes
                              ? `${formatMbValue(q.estimatedBytes)} MB`
                              : '';
                        return (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => handleSelectQuality(idx)}
                            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left cursor-pointer transition-colors ${
                              isSelected
                                ? 'sa-btn-cyan text-white border border-sky-300/60'
                                : 'sa-bevel-btn text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            <span className="font-mono text-[13px] font-bold tabular-nums">
                              {q.label}
                            </span>
                            {sizeMb ? (
                              <span className={`text-[10.5px] font-mono tabular-nums truncate ${isSelected ? 'text-white/90' : 'text-slate-500 dark:text-slate-400'}`}>
                                ~{sizeMb}
                              </span>
                            ) : (
                              <span
                                className={`w-3 h-3 rounded-full border-2 shrink-0 ${
                                  isSelected
                                    ? 'bg-white border-white'
                                    : 'border-slate-400/50 dark:border-white/25'
                                }`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Active Background Progress — Smooth Bevel Card + Cute 3D Mascot + Live % */}
                  {activeJob && isDownloading && (
                    <div className="flex flex-col gap-2 px-3 py-2.5 rounded-xl sa-bevel-pill">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-full sa-bevel-tile p-[2px] shrink-0 overflow-hidden bg-sky-500/10">
                          <img
                            src={cutePandaMascot}
                            alt="Downloading companion"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-contain rounded-full"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono tabular-nums">
                            <span className="text-slate-900 dark:text-slate-100 font-bold truncate">
                              {isPaused
                                ? `Paused · ${formatDownloadedMb(activeJob.downloadedBytes)}`
                                : activeJob.phase === 'saving'
                                  ? `Saving · ${formatDownloadedMb(activeJob.downloadedBytes)}`
                                  : `${formatDownloadedMb(activeJob.downloadedBytes)}${
                                      activeJob.speedBytesPerSec > 0
                                        ? ` · ${(activeJob.speedBytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
                                        : ''
                                    }`}
                            </span>
                            <span className="text-[#0284c7] dark:text-[#38bdf8] font-bold shrink-0">
                              {Math.round(activeJob.percent)}%
                            </span>
                          </div>
                          <p className="text-[10.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                            Est:{' '}
                            <span className="text-slate-900 dark:text-white font-semibold">
                              {activeJob.estimatedTotalBytes > 0
                                ? `~${formatMbValue(activeJob.estimatedTotalBytes)} MB`
                                : estimatedBytes > 0
                                  ? `~${formatMbValue(estimatedBytes)} MB`
                                  : 'Calculating…'}
                            </span>
                          </p>
                        </div>
                      </div>
                      <AnimatedBlockProgress
                        percent={activeJob.percent}
                        accent="indigo"
                        active={!isPaused}
                      />
                    </div>
                  )}

                  {/* Live Telegram Delivery Progress */}
                  {tgLive && (
                    <div
                      className={`flex flex-col gap-2 px-3 py-2.5 rounded-xl border backdrop-blur-md ${
                        tgLive.stage === 'sent'
                          ? 'bg-emerald-500/10 border-emerald-400/30'
                          : tgLive.stage === 'error'
                            ? 'bg-rose-500/10 border-rose-400/30'
                            : 'bg-sky-500/10 border-sky-400/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <TelegramBadgeIcon className="w-4 h-4 rounded-full shrink-0" />
                          <span
                            className={`font-semibold truncate ${
                              tgLive.stage === 'sent'
                                ? 'text-emerald-700 dark:text-emerald-200'
                                : tgLive.stage === 'error'
                                  ? 'text-rose-700 dark:text-rose-200'
                                  : 'text-sky-900 dark:text-sky-100'
                            }`}
                          >
                            {tgLive.stage === 'sent'
                              ? 'Delivered to Telegram!'
                              : tgLive.stage === 'error'
                                ? tgLive.error || 'Telegram delivery failed'
                                : tgLive.stage === 'awaiting_start'
                                  ? 'Tap Start in Telegram bot'
                                  : `Downloaded: ${formatDownloadedMb(tgLive.downloadedBytes)}`}
                          </span>
                        </div>
                        {tgLive.stage !== 'error' && tgLive.stage !== 'sent' && (
                          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums shrink-0">
                            Est:{' '}
                            <span className="text-slate-900 dark:text-white font-semibold">
                              {tgLive.totalBytes > 0
                                ? `~${formatMbValue(tgLive.totalBytes)} MB`
                                : estimatedBytes > 0
                                  ? `~${formatMbValue(estimatedBytes)} MB`
                                  : '…'}
                            </span>
                          </span>
                        )}
                      </div>

                      {tgLive.stage !== 'error' && (
                        <AnimatedBlockProgress
                          percent={tgLive.stage === 'sent' ? 100 : tgLive.percent}
                          accent={tgLive.stage === 'sent' ? 'emerald' : 'telegram'}
                          active={
                            tgLive.stage === 'queued' ||
                            tgLive.stage === 'preparing' ||
                            tgLive.stage === 'uploading'
                          }
                        />
                      )}

                      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span className="truncate">
                          {tgLive.stage === 'sent'
                            ? tgLive.totalBytes > 0
                              ? `${formatMbValue(tgLive.totalBytes)} MB sent`
                              : 'Ready in your Telegram chat'
                            : tgLive.stage === 'awaiting_start'
                              ? 'Open Telegram bot & tap Start'
                              : tgLive.stage === 'error'
                                ? 'Please try again'
                                : 'Sending to Telegram…'}
                        </span>
                        {tgLive.stage !== 'error' && (
                          <a
                            href={tgLive.deepLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#0284c7] dark:text-[#38bdf8] hover:underline font-sans font-semibold shrink-0 underline underline-offset-2"
                          >
                            Open Chat
                          </a>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Direct Device MP4 Progress / Ready Banner */}
                  {directMp4 && (
                    <div
                      className={`flex flex-col gap-2 px-3 py-2.5 rounded-xl border ${
                        directMp4.stage === 'ready'
                          ? 'bg-emerald-500/10 border-emerald-400/30'
                          : directMp4.stage === 'error'
                            ? 'bg-rose-500/10 border-rose-400/30'
                            : 'sr-surface'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span
                          className={`font-semibold truncate ${
                            directMp4.stage === 'ready'
                              ? 'text-emerald-600 dark:text-emerald-200'
                              : directMp4.stage === 'error'
                                ? 'text-rose-700 dark:text-rose-200'
                                : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {directMp4.stage === 'ready'
                            ? `MP4 Ready · ${formatMbValue(directMp4.totalBytes)} MB`
                            : directMp4.stage === 'error'
                              ? directMp4.error || 'Direct download failed'
                              : directMp4.phaseLabel}
                        </span>
                        {directMp4.stage === 'preparing' && (
                          <span className="font-mono font-bold text-[#0284c7] dark:text-[#38bdf8] shrink-0">
                            {directMp4.percent}%
                          </span>
                        )}
                      </div>

                      {directMp4.stage === 'preparing' && (
                        <AnimatedBlockProgress
                          percent={directMp4.percent}
                          accent="indigo"
                          active
                        />
                      )}

                      {directMp4.stage === 'ready' && directMp4.downloadUrl && (
                        <a
                          href={directMp4.downloadUrl}
                          download={directMp4.filename}
                          rel="noopener noreferrer"
                          onClick={() => hapticTap()}
                          className="w-full h-8.5 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[12px] font-extrabold flex items-center justify-center gap-1.5 transition-colors"
                        >
                          <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
                          <span>Save MP4 File Again</span>
                        </a>
                      )}
                    </div>
                  )}

                  {/* Completed Banner */}
                  {activeJob?.status === 'done' && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-400/25">
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
                      <span className="text-[12px] font-semibold text-emerald-700 dark:text-emerald-200 truncate">
                        Saved in App Downloads · {formatMbValue(activeJob.downloadedBytes)} MB
                      </span>
                    </div>
                  )}

                  {/* Error Banner with instant Retry */}
                  {errorToShow && (
                    <div className="px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-400/30 text-rose-700 dark:text-rose-200 text-[12px] flex items-center justify-between gap-2">
                      <span className="min-w-0 flex-1">{errorToShow}</span>
                      {activeJob?.status === 'error' && (
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            retryBackgroundDownload(activeJob.id);
                          }}
                          className="h-7 px-2.5 rounded-lg sa-btn-cyan text-[11px] font-extrabold shrink-0 cursor-pointer"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Minimal Smooth-Bevel Footer — Download in App + Get on Telegram */}
            {!offlineEntry && resolvedStream?.kind !== 'youtube' && (
              <div className="px-4 pt-2.5 pb-4 flex flex-col gap-2">
                {!isDownloading ? (
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      disabled={loadingQualities || !selectedQuality || directMp4?.stage === 'preparing'}
                      onClick={() => void handleDirectDeviceDownload()}
                      className="w-full h-10 px-3.5 rounded-xl sa-btn-cyan disabled:opacity-45 disabled:cursor-not-allowed text-[13px] font-extrabold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      {directMp4?.stage === 'preparing' ? (
                        <>
                          <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                          <span>Preparing MP4 · {directMp4.percent}%</span>
                        </>
                      ) : (
                        <>
                          <HardDriveDownload className="w-4 h-4 shrink-0 stroke-[2.4]" />
                          <span>
                            {selectedQuality
                              ? `Direct Download ${selectedQuality.label} MP4`
                              : 'Direct Download MP4'}
                          </span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={loadingQualities || !selectedQuality}
                      onClick={handleStartDownload}
                      className="w-full h-9 px-3.5 rounded-xl sa-bevel-btn disabled:opacity-45 disabled:cursor-not-allowed text-slate-800 dark:text-slate-100 text-[12.5px] font-bold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0 stroke-[2.2]" />
                      <span>
                        {selectedQuality
                          ? `Save ${selectedQuality.label} Offline in App`
                          : 'Save Offline in App'}
                      </span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        if (activeJob) togglePauseBackgroundDownload(activeJob.id);
                      }}
                      className="h-10 px-3.5 rounded-xl sa-btn-cyan text-[13px] font-extrabold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      {isPaused ? (
                        <>
                          <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                          <span>Resume</span>
                        </>
                      ) : (
                        <>
                          <Pause className="w-3.5 h-3.5 shrink-0" />
                          <span>Pause</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        if (activeJob) stopBackgroundDownload(activeJob.id);
                      }}
                      className="h-10 px-3.5 rounded-xl sa-bevel-btn text-rose-500 dark:text-rose-400 text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Square className="w-3.5 h-3.5 fill-current shrink-0" />
                      <span>Stop</span>
                    </button>
                  </div>
                )}

                {activeTelegramStreamUrl &&
                  (tgPrepared ? (
                    <a
                      href={tgPrepared.deepLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        hapticBounce();
                        prewarmNoteTelegramToken(tgPrepared.startParam);
                        startTelegramLiveStream(tgPrepared);
                        onStatusNotify?.('success', 'Opening Telegram Bot...');
                      }}
                      className="w-full h-10 px-3.5 rounded-xl sa-telegram-bevel text-[#0C5E8A] dark:text-[#E0F5FF] text-[13px] font-bold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <TelegramBadgeIcon className="w-4.5 h-4.5 rounded-full shrink-0" />
                      <span>
                        Get {selectedQuality ? `${selectedQuality.label} ` : ''}on Telegram
                      </span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={tgLoading}
                      onClick={() => void handleGetVideoOnTelegram()}
                      className="w-full h-10 px-3.5 rounded-xl sa-telegram-bevel disabled:opacity-60 text-[#0C5E8A] dark:text-[#E0F5FF] text-[13px] font-bold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      {tgLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin text-[#0ea5e9] shrink-0" />
                      ) : (
                        <TelegramBadgeIcon className="w-4.5 h-4.5 rounded-full shrink-0" />
                      )}
                      <span>
                        {tgLoading
                          ? 'Opening Telegram…'
                          : `Get ${selectedQuality ? `${selectedQuality.label} ` : ''}on Telegram`}
                      </span>
                    </button>
                  ))}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
