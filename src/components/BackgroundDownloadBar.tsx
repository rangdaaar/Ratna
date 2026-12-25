import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import cutePandaMascot from '../assets/images/cute_3d_panda_mascot_1797252108503.jpg';
import { hapticTap } from '../utils/haptics';
import {
  dismissBackgroundDownload,
  retryBackgroundDownload,
  stopBackgroundDownload,
  togglePauseBackgroundDownload,
  useBackgroundDownloads,
} from '../utils/rolexBackgroundDownloadManager';
import { formatMbValue } from '../utils/rolexVideoDownloader';

interface BackgroundDownloadBarProps {
  onOpenDownloads?: () => void;
}

const HIDE_PREF_KEY = 'studyace_dl_float_hidden_v1';

function readInitialHiddenPref(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(HIDE_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

function formatSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  const mbps = bytesPerSec / (1024 * 1024);
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

function CutePandaProgressOrb({
  percent,
  isDone,
  isError,
  isPaused,
  isDownloading,
  size = 64,
}: {
  percent: number;
  isDone: boolean;
  isError: boolean;
  isPaused: boolean;
  isDownloading: boolean;
  size?: number;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const strokeWidth = size >= 60 ? 3.5 : 2.8;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  const ringColor = isDone
    ? '#10b981'
    : isError
      ? '#ef4444'
      : isPaused
        ? '#f59e0b'
        : '#0ea5e9';

  return (
    <div
      style={{ width: size, height: size }}
      className="relative rounded-full sa-bevel-tile p-[4px] flex items-center justify-center shrink-0 select-none"
    >
      {/* Live circular SVG progress ring */}
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="absolute inset-0 -rotate-90 pointer-events-none"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(148,163,184,0.25)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={ringColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{
            transition: 'stroke-dashoffset 220ms ease-out, stroke 200ms ease',
          }}
        />
      </svg>

      {/* Companion Portrait */}
      <div className="relative w-full h-full rounded-full overflow-hidden bg-[#071122]/85">
        <img
          src={cutePandaMascot}
          alt="Download companion"
          referrerPolicy="no-referrer"
          draggable={false}
          className="w-full h-full object-contain"
        />
      </div>
    </div>
  );
}

export function BackgroundDownloadBar({ onOpenDownloads }: BackgroundDownloadBarProps) {
  const jobs = useBackgroundDownloads();
  const [isHidden, setIsHidden] = useState<boolean>(readInitialHiddenPref);

  if (jobs.length === 0) return null;

  const toggleHidden = (next: boolean) => {
    hapticTap();
    setIsHidden(next);
    try {
      window.localStorage.setItem(HIDE_PREF_KEY, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };

  const primaryJob =
    jobs.find((j) => j.status === 'downloading' || j.status === 'saving' || j.status === 'paused') ||
    jobs[0];

  const primaryPct = Math.max(0, Math.min(100, Math.round(primaryJob.percent)));
  const primaryIsDone = primaryJob.status === 'done';
  const primaryIsError = primaryJob.status === 'error';
  const primaryIsPaused = primaryJob.status === 'paused';
  const primaryIsDownloading =
    primaryJob.status === 'downloading' || primaryJob.status === 'saving';

  return (
    <div
      className={`fixed bottom-[max(4.75rem,calc(env(safe-area-inset-bottom)+4.5rem))] sm:bottom-5 z-[210] pointer-events-none ${
        isHidden
          ? 'right-3 sm:right-4 flex flex-col items-end'
          : 'right-3 left-3 sm:left-auto sm:right-4 sm:w-[345px] flex flex-col gap-2'
      }`}
    >
      <AnimatePresence mode="wait">
        {isHidden ? (
          <motion.button
            key="mascot_minimized"
            type="button"
            initial={{ opacity: 0, scale: 0.9, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 10 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            onClick={() => toggleHidden(false)}
            aria-label={`Show download progress (${primaryPct}%)`}
            className="pointer-events-auto group relative flex flex-col items-center cursor-pointer focus:outline-none"
          >
            <div className="relative">
              <CutePandaProgressOrb
                percent={primaryPct}
                isDone={primaryIsDone}
                isError={primaryIsError}
                isPaused={primaryIsPaused}
                isDownloading={primaryIsDownloading}
                size={68}
              />

              {jobs.length > 1 && (
                <span className="absolute -top-1 -right-1 min-w-[19px] h-4.5 px-1 rounded-full bg-[#0284c7] text-white text-[10px] font-mono font-extrabold flex items-center justify-center shadow">
                  {jobs.length}
                </span>
              )}

              <span className="absolute -top-0.5 -left-0.5 w-5 h-5 rounded-full sa-bevel-badge flex items-center justify-center shadow-sm">
                <Eye className="w-2.5 h-2.5" />
              </span>
            </div>

            <div className="-mt-2.5 relative z-10 px-2.5 py-0.5 rounded-full bg-[#0284c7]/95 backdrop-blur-md border border-white/80 text-white flex items-center gap-1 shadow-md">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  primaryIsDone
                    ? 'bg-emerald-300'
                    : primaryIsError
                      ? 'bg-rose-300'
                      : primaryIsPaused
                        ? 'bg-amber-300'
                        : 'bg-white'
                }`}
              />
              <span className="font-mono text-[11.5px] font-bold tabular-nums tracking-tight">
                {primaryIsDone
                  ? '100%'
                  : primaryIsError
                    ? 'Retry'
                    : `${primaryPct}%`}
              </span>
            </div>
          </motion.button>
        ) : (
          <motion.div
            key="cards_expanded"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="flex flex-col gap-2 w-full"
          >
            {jobs.map((job, idx) => {
              const isActive =
                job.status === 'downloading' || job.status === 'paused' || job.status === 'saving';
              const isPaused = job.status === 'paused';
              const isDone = job.status === 'done';
              const isError = job.status === 'error';
              const pct = Math.max(0, Math.min(100, Math.round(job.percent)));
              const downloadedMbText =
                job.downloadedBytes > 0 ? `${formatMbValue(job.downloadedBytes)} MB` : '0.00 MB';
              const estimatedMbText =
                job.estimatedTotalBytes > 0 ? `~${formatMbValue(job.estimatedTotalBytes)} MB` : '';
              const speedText =
                isActive && !isPaused && job.phase !== 'saving'
                  ? formatSpeed(job.speedBytesPerSec)
                  : '';

              return (
                <div
                  key={job.id}
                  className="pointer-events-auto rounded-[12px] bg-white/78 dark:bg-[#0a1322]/78 backdrop-blur-xl border border-white/85 dark:border-sky-300/20 shadow-lg px-3 py-2.5 text-slate-900 dark:text-white flex flex-col gap-2"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <CutePandaProgressOrb
                      percent={pct}
                      isDone={isDone}
                      isError={isError}
                      isPaused={isPaused}
                      isDownloading={job.status === 'downloading' || job.status === 'saving'}
                      size={44}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p className="text-[12.5px] font-bold text-slate-900 dark:text-white truncate">
                          {job.title}
                        </p>
                        <span className="px-1.5 py-0.5 rounded-[6px] sa-bevel-badge text-[10px] font-mono font-bold shrink-0">
                          {job.qualityLabel}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span className="truncate">
                          {isDone ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              Saved · {downloadedMbText}
                            </span>
                          ) : isError ? (
                            <span className="inline-flex items-center gap-1 text-rose-500 dark:text-rose-400 font-semibold">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              {job.error || 'Download interrupted'}
                            </span>
                          ) : isPaused ? (
                            `Paused · ${downloadedMbText}`
                          ) : job.phase === 'saving' ? (
                            `Saving in App · ${downloadedMbText}`
                          ) : (
                            `${downloadedMbText}${estimatedMbText ? ` / ${estimatedMbText}` : ''}${speedText ? ` · ${speedText}` : ''}`
                          )}
                        </span>
                        <span
                          className={`font-bold shrink-0 ${
                            isDone
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : isError
                                ? 'text-rose-500 dark:text-rose-400'
                                : 'text-[#0284c7] dark:text-[#38bdf8]'
                          }`}
                        >
                          {pct}%
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isActive ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              togglePauseBackgroundDownload(job.id);
                            }}
                            aria-label={isPaused ? 'Resume download' : 'Pause download'}
                            title={isPaused ? 'Resume' : 'Pause'}
                            className="w-8 h-8 rounded-[9px] sa-bevel-btn flex items-center justify-center cursor-pointer"
                          >
                            {isPaused ? (
                              <Play className="w-3.5 h-3.5 fill-current" />
                            ) : (
                              <Pause className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              stopBackgroundDownload(job.id);
                            }}
                            aria-label="Stop download"
                            title="Stop"
                            className="w-8 h-8 rounded-[9px] sa-bevel-btn text-rose-500 dark:text-rose-400 flex items-center justify-center cursor-pointer"
                          >
                            <Square className="w-3 h-3 fill-current" />
                          </button>
                        </>
                      ) : (
                        <>
                          {isError && (
                            <button
                              type="button"
                              onClick={() => {
                                hapticTap();
                                retryBackgroundDownload(job.id);
                              }}
                              aria-label="Retry download"
                              title="Retry"
                              className="h-7.5 px-2.5 rounded-[8px] sa-btn-cyan text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Retry</span>
                            </button>
                          )}
                          {isDone && onOpenDownloads && (
                            <button
                              type="button"
                              onClick={() => {
                                hapticTap();
                                dismissBackgroundDownload(job.id);
                                onOpenDownloads();
                              }}
                              className="h-7.5 px-2.5 rounded-[8px] sa-btn-cyan text-[11px] font-bold cursor-pointer whitespace-nowrap"
                            >
                              Open
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              dismissBackgroundDownload(job.id);
                            }}
                            aria-label="Dismiss"
                            title="Dismiss"
                            className="w-8 h-8 rounded-[9px] sa-bevel-btn text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      {idx === 0 && (
                        <button
                          type="button"
                          onClick={() => toggleHidden(true)}
                          aria-label="Hide download bar"
                          title="Minimize"
                          className="w-8 h-8 rounded-[9px] sa-bevel-btn text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center cursor-pointer"
                        >
                          <EyeOff className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isActive && (
                    <div className="w-full h-1.5 rounded-full bg-slate-200/75 dark:bg-sky-950/60 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width] duration-150 ${
                          isPaused ? 'bg-amber-500' : 'bg-[#0ea5e9]'
                        }`}
                        style={{ width: `${Math.max(3, pct)}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
