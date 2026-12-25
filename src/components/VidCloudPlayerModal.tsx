import { ArrowLeft, KeyRound, Play, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { VidCloudContentItem } from '../types/vidcloud';
import type { ParsedNoteAttachment } from '../utils/attachments';
import type { OfflineLectureEntry } from '../utils/offlineVault';
import { HexLogo } from './HexLogo';
import { HexVideoPlayer } from './HexVideoPlayer';

interface VidCloudPlayerModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  poster?: string;
  targetUrl: string;
  offlineEntry?: OfflineLectureEntry | null;
  playlist?: VidCloudContentItem[];
  externalNotes?: ParsedNoteAttachment[];
  activeLectureId?: string;
  batchId?: string;
  subjectSlug?: string;
  topicSlug?: string;
  isCompleted?: boolean;
  completedIds?: string[];
  siteName?: string;
  allowDownloads?: boolean;
  enableTimelineSlides?: boolean;
  enableNotes?: boolean;
  channelLink?: string;
  onToggleCompleted?: (lectureId: string, nextDone: boolean) => void;
  onProgressSave?: (lectureId: string, currentSec: number, durationSec: number) => void;
  onSelectLecture?: (item: VidCloudContentItem) => void;
  onOpenPdf?: (note: ParsedNoteAttachment) => void;
  onResolveAttachment?: (note: ParsedNoteAttachment) => Promise<ParsedNoteAttachment | null>;
  onOpenDownloads?: () => void;
  onDownloadSaved?: () => void;
  onStatusNotify?: (kind: 'loading' | 'success' | 'error', msg: string) => void;
  accessKeyUrl?: string;
  isBackupStudyRatna?: boolean;
  backupMode?: 'key' | 'lecture';
  onSwitchBackupMode?: (mode: 'key' | 'lecture') => void;
  initialOpenDownload?: boolean;
  onClose: () => void;
}

export function VidCloudPlayerModal({
  open,
  title,
  subtitle,
  poster,
  targetUrl,
  offlineEntry = null,
  playlist = [],
  externalNotes = [],
  activeLectureId,
  batchId,
  subjectSlug,
  topicSlug,
  isCompleted = false,
  completedIds = [],
  siteName = 'Study Ace',
  allowDownloads = true,
  enableTimelineSlides = true,
  enableNotes = true,
  channelLink,
  onToggleCompleted,
  onProgressSave,
  onSelectLecture,
  onOpenPdf,
  onResolveAttachment,
  onOpenDownloads,
  onDownloadSaved,
  onStatusNotify,
  accessKeyUrl,
  isBackupStudyRatna,
  backupMode,
  onSwitchBackupMode,
  initialOpenDownload = false,
  onClose,
}: VidCloudPlayerModalProps) {
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    setReloadNonce(0);
  }, [targetUrl, isBackupStudyRatna, open]);

  if (!open) return null;

  if (offlineEntry || !isBackupStudyRatna) {
    return (
      <HexVideoPlayer
        title={title}
        subtitle={subtitle}
        poster={poster}
        targetPlayUrl={targetUrl}
        offlineEntry={offlineEntry}
        playlist={playlist}
        externalNotes={externalNotes}
        activeLectureId={activeLectureId}
        batchId={batchId}
        subjectSlug={subjectSlug}
        topicSlug={topicSlug}
        isCompleted={isCompleted}
        completedIds={completedIds}
        siteName={siteName}
        allowDownloads={allowDownloads}
        enableTimelineSlides={enableTimelineSlides}
        enableNotes={enableNotes}
        channelLink={channelLink}
        onToggleCompleted={onToggleCompleted}
        onProgressSave={onProgressSave}
        onSelectLecture={onSelectLecture}
        onOpenPdf={onOpenPdf}
        onResolveAttachment={onResolveAttachment}
        onOpenDownloads={onOpenDownloads}
        onDownloadSaved={onDownloadSaved}
        onStatusNotify={onStatusNotify}
        initialOpenDownload={initialOpenDownload}
        onBack={onClose}
      />
    );
  }

  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (isBackupStudyRatna && accessKeyUrl) {
    if (/^https?:\/\//i.test(accessKeyUrl.trim())) {
      params.set('access_key_url', accessKeyUrl.trim());
    } else {
      params.set('access_token', accessKeyUrl.trim());
    }
  }
  if (reloadNonce > 0) {
    params.set('_r', String(reloadNonce));
  }

  const frameSrc = `/api/origin-frame?${params.toString()}`;

  return (
    <div className="fixed inset-0 z-[100] w-full h-full m-0 p-0 border-0 bg-[#edf4fb] dark:bg-[#050a14] flex flex-col overflow-hidden">
      <div className="shrink-0 h-11 px-3 sm:px-4 flex items-center justify-between gap-2.5 z-[90] hex-glass-bar border-b border-sky-200/60 dark:border-sky-300/15">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-bold text-white sa-btn-cyan whitespace-nowrap cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </button>

          <HexLogo size="sm" />

          <div className="min-w-0">
            <p className="font-display text-[12.5px] sm:text-[13px] font-bold text-slate-900 dark:text-slate-100 truncate">
              {title}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isBackupStudyRatna && onSwitchBackupMode && (
            <>
              <button
                type="button"
                onClick={() => onSwitchBackupMode('key')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  backupMode === 'key'
                    ? 'bg-[#0ea5e9]/18 text-[#0284c7] dark:text-[#38bdf8]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/10'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Key Page</span>
              </button>
              <button
                type="button"
                onClick={() => onSwitchBackupMode('lecture')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  backupMode === 'lecture'
                    ? 'bg-[#0ea5e9]/18 text-[#0284c7] dark:text-[#38bdf8]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/10'
                }`}
              >
                <Play className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Lecture</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            aria-label="Reload player"
            title="Reload player"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold bg-white/75 dark:bg-white/[0.08] border border-sky-200/60 dark:border-sky-300/15 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reload</span>
          </button>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 w-full bg-black">
        <iframe
          src={frameSrc}
          title={title}
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          referrerPolicy="no-referrer"
          className="w-full h-full border-0 m-0 p-0 block bg-black"
        />
      </div>
    </div>
  );
}
