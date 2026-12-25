import {
  ArrowRight,
  Bookmark,
  Calendar,
  Check,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  Heart,
  History,
  Home,
  Info,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Video,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VidCloudContentItem } from '../types/vidcloud';
import { fetchApiJson } from '../utils/apiClient';
import { hapticTap } from '../utils/haptics';
import {
  preloadVideoPlayerChunk,
  prewarmClientStreams,
  prewarmSingleStreamOnIntent,
} from '../utils/streamPrewarm';
import {
  BatchSkeletonGrid,
  ChapterSkeletonRows,
  LectureSkeletonGrid,
  ListSkeletonRows,
} from './InstagramSkeletons';
import { SmartImage } from './SmartImage';
import {
  SA_EASE,
  StudyAceFolderIcon,
  StudyAceFooterCard,
  StudyAceLivePortal,
  StudyAcePdfIcon,
  StudyAceSubjectIcon,
  type LivePortalItem,
} from './StudyAceUi';

export interface NtBatchItem {
  id: string;
  title: string;
  thumbnail: string;
  category: 'new' | 'old';
}

export interface NtFolderItem {
  id: string;
  type: 'folder' | 'video' | 'pdf' | 'test' | 'other';
  title: string;
  thumbnail: string;
  duration: number;
  createdAt: number;
  isLive: boolean;
  isDrm: boolean;
  hasPdf: boolean;
  counts?: {
    video: number;
    pdf: number;
    test: number;
    folders: number;
  };
}

interface FolderBreadcrumb {
  id: string;
  title: string;
}

export interface NextTopperPlayPayload {
  id: string;
  courseId: string;
  title: string;
  subtitle: string;
  poster: string;
  playUrl: string;
  playlist: VidCloudContentItem[];
}

export interface NextTopperSubPageInfo {
  title: string;
  subtitle: string;
  isEnrolled?: boolean;
  onToggleEnroll?: () => void;
  onBack: () => void;
}

interface NextTopperViewProps {
  completedLectureIds: string[];
  siteName?: string;
  logoUrl?: string;
  externalFilterNonce?: number;
  externalFilterTarget?: 'new' | 'fav' | 'old' | null;
  onSwitchToPw?: () => void;
  onPlayVideo: (payload: NextTopperPlayPayload) => void;
  onOpenPdfUrl: (title: string, url: string) => void;
  onNotify: (kind: 'loading' | 'success' | 'error', msg: string) => void;
  onSubPageChange?: (info: NextTopperSubPageInfo | null) => void;
}

const NT_FAV_STORAGE_KEY = 'hexstudy_nt_fav_batches_v1';

function readNtFavorites(): string[] {
  try {
    const raw = localStorage.getItem(NT_FAV_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveNtFavorites(ids: string[]): void {
  try {
    localStorage.setItem(NT_FAV_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

function formatDurationClock(sec: number): string {
  if (!sec || sec <= 0) return '';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatCreatedDate(epochSec: number): string {
  if (!epochSec || epochSec <= 0) return '';
  try {
    const d = new Date(epochSec * 1000);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function formatFullDateTime(epochSec: number): { dateLabel?: string; timeLabel?: string } {
  if (!epochSec || epochSec <= 0) return {};
  try {
    const d = new Date(epochSec * 1000);
    if (Number.isNaN(d.getTime())) return {};
    return {
      dateLabel: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
      timeLabel: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }),
    };
  } catch {
    return {};
  }
}

export function buildNextTopperPlayUrl(courseId: string, contentId: string): string {
  return `https://nexttoppers.app/play?courseId=${encodeURIComponent(courseId)}&contentId=${encodeURIComponent(contentId)}`;
}

export function NextTopperView({
  completedLectureIds,
  siteName = 'STUDYACE',
  logoUrl,
  externalFilterNonce,
  externalFilterTarget,
  onSwitchToPw,
  onPlayVideo,
  onOpenPdfUrl,
  onNotify,
  onSubPageChange,
}: NextTopperViewProps) {
  const [batchesNew, setBatchesNew] = useState<NtBatchItem[]>([]);
  const [batchesOld, setBatchesOld] = useState<NtBatchItem[]>([]);
  const [batchesLoading, setBatchesLoading] = useState(true);
  const [batchesError, setBatchesError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'new' | 'fav' | 'old'>('new');
  const [searchQuery, setSearchQuery] = useState('');
  const [favIds, setFavIds] = useState<string[]>(() => readNtFavorites());

  // Drill-down navigation state
  const [activeBatch, setActiveBatch] = useState<NtBatchItem | null>(null);
  const [folderStack, setFolderStack] = useState<FolderBreadcrumb[]>([]);
  const [items, setItems] = useState<NtFolderItem[]>([]);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [contentFilter, setContentFilter] = useState('');
  const [batchTab, setBatchTab] = useState<'overview' | 'content' | 'live'>('content');
  const [liveItems, setLiveItems] = useState<NtFolderItem[]>([]);
  const [upcomingItems, setUpcomingItems] = useState<NtFolderItem[]>([]);
  const [completedLiveItems, setCompletedLiveItems] = useState<NtFolderItem[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const [openingPdfId, setOpeningPdfId] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const folderCacheRef = useRef<Map<string, NtFolderItem[]>>(new Map());

  useEffect(() => {
    if (externalFilterTarget && externalFilterNonce) {
      setActiveBatch(null);
      setFolderStack([]);
      setCategoryFilter(externalFilterTarget);
    }
  }, [externalFilterNonce, externalFilterTarget]);

  const loadBatches = useCallback(async (forceRefresh = false) => {
    setBatchesLoading(true);
    setBatchesError(null);
    try {
      const { data } = await fetchApiJson<{
        ok?: boolean;
        new?: NtBatchItem[];
        old?: NtBatchItem[];
        error?: string;
      }>(`/api/nt/batches${forceRefresh ? '?refresh=1' : ''}`, forceRefresh ? { cache: 'no-store' } : undefined);
      if (!data.ok) {
        throw new Error(data.error || 'Could not load batches.');
      }
      setBatchesNew(Array.isArray(data.new) ? data.new : []);
      setBatchesOld(Array.isArray(data.old) ? data.old : []);
    } catch (err) {
      setBatchesError(
        err instanceof Error ? err.message : 'Unable to load batches. Tap Retry.',
      );
    } finally {
      setBatchesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBatches(false);
  }, [loadBatches]);

  const loadFolder = useCallback(
    async (courseId: string, folderId: string, forceRefresh = false) => {
      setContentLoading(true);
      setContentError(null);
      try {
        const { data } = await fetchApiJson<{
          ok?: boolean;
          items?: NtFolderItem[];
          error?: string;
        }>(
          `/api/nt/content?courseId=${encodeURIComponent(courseId)}&folderId=${encodeURIComponent(folderId)}${forceRefresh ? '&refresh=1' : ''}`,
          forceRefresh ? { cache: 'no-store' } : undefined,
        );
        if (!data.ok) {
          throw new Error(data.error || 'Could not load folder contents.');
        }
        const loadedItems = Array.isArray(data.items) ? data.items : [];
        folderCacheRef.current.set(`${courseId}::${folderId}`, loadedItems);
        setItems(loadedItems);
        const topVideoUrls = loadedItems
          .filter((it) => it.type === 'video' || it.isLive)
          .slice(0, 3)
          .map((it) => buildNextTopperPlayUrl(courseId, it.id));
        if (topVideoUrls.length > 0) {
          preloadVideoPlayerChunk();
          void prewarmClientStreams(topVideoUrls);
        }
      } catch (err) {
        setContentError(
          err instanceof Error ? err.message : 'Unable to load folder. Tap Retry.',
        );
      } finally {
        setContentLoading(false);
      }
    },
    [],
  );

  const loadLiveClasses = useCallback(async (courseId: string) => {
    setLiveLoading(true);
    try {
      const [liveRes, upcomingRes, completedRes] = await Promise.all([
        fetchApiJson<{ ok?: boolean; items?: NtFolderItem[] }>(
          `/api/nt/live?courseId=${encodeURIComponent(courseId)}&type=live`,
        ).catch(() => ({ data: { items: [] as NtFolderItem[] } })),
        fetchApiJson<{ ok?: boolean; items?: NtFolderItem[] }>(
          `/api/nt/live?courseId=${encodeURIComponent(courseId)}&type=upcoming`,
        ).catch(() => ({ data: { items: [] as NtFolderItem[] } })),
        fetchApiJson<{ ok?: boolean; items?: NtFolderItem[] }>(
          `/api/nt/live?courseId=${encodeURIComponent(courseId)}&type=completed`,
        ).catch(() => ({ data: { items: [] as NtFolderItem[] } })),
      ]);
      setLiveItems(Array.isArray(liveRes.data.items) ? liveRes.data.items : []);
      setUpcomingItems(Array.isArray(upcomingRes.data.items) ? upcomingRes.data.items : []);
      setCompletedLiveItems(Array.isArray(completedRes.data.items) ? completedRes.data.items : []);
    } finally {
      setLiveLoading(false);
    }
  }, []);

  const toggleFavorite = useCallback((id: string) => {
    hapticTap();
    setFavIds((curr) => {
      const next = curr.includes(id) ? curr.filter((x) => x !== id) : [id, ...curr];
      saveNtFavorites(next);
      return next;
    });
  }, []);

  const openBatch = useCallback(
    (batch: NtBatchItem) => {
      hapticTap();
      setActiveBatch(batch);
      setFolderStack([]);
      setContentFilter('');
      setBatchTab('content');
      setItems([]);
      void loadFolder(batch.id, '0');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [loadFolder],
  );

  const openFolder = useCallback(
    (folder: NtFolderItem) => {
      if (!activeBatch) return;
      hapticTap();
      setFolderStack((curr) => [...curr, { id: folder.id, title: folder.title }]);
      setContentFilter('');
      setItems([]);
      void loadFolder(activeBatch.id, folder.id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [activeBatch, loadFolder],
  );

  const navigateBack = useCallback(() => {
    hapticTap();
    if (!activeBatch) return;
    if (batchTab !== 'content') {
      setBatchTab('content');
      return;
    }
    if (folderStack.length === 0) {
      setActiveBatch(null);
      setItems([]);
      setContentError(null);
      return;
    }
    const nextStack = folderStack.slice(0, -1);
    setFolderStack(nextStack);
    setContentFilter('');
    const parentId = nextStack.length > 0 ? nextStack[nextStack.length - 1].id : '0';
    void loadFolder(activeBatch.id, parentId);
  }, [activeBatch, batchTab, folderStack, loadFolder]);

  useEffect(() => {
    if (!onSubPageChange) return;
    if (!activeBatch) {
      onSubPageChange(null);
      return;
    }
    const topFolder = folderStack[folderStack.length - 1];
    const enrolled = favIds.includes(activeBatch.id);
    onSubPageChange({
      title: topFolder ? topFolder.title : activeBatch.title,
      subtitle: topFolder ? activeBatch.title : 'Next Toppers',
      isEnrolled: enrolled,
      onToggleEnroll: () => toggleFavorite(activeBatch.id),
      onBack: navigateBack,
    });
  }, [activeBatch, favIds, folderStack, navigateBack, onSubPageChange, toggleFavorite]);

  useEffect(() => {
    return () => {
      onSubPageChange?.(null);
    };
  }, [onSubPageChange]);

  const jumpToBreadcrumb = useCallback(
    (index: number) => {
      if (!activeBatch) return;
      hapticTap();
      if (index < 0) {
        setFolderStack([]);
        setContentFilter('');
        void loadFolder(activeBatch.id, '0');
        return;
      }
      const nextStack = folderStack.slice(0, index + 1);
      setFolderStack(nextStack);
      setContentFilter('');
      void loadFolder(activeBatch.id, nextStack[nextStack.length - 1].id);
    },
    [activeBatch, folderStack, loadFolder],
  );

  const handleTriggerVideo = useCallback(
    (item: NtFolderItem, siblingList: NtFolderItem[]) => {
      if (!activeBatch) return;
      hapticTap();
      const subtitleParts = [
        activeBatch.title,
        ...folderStack.map((b) => b.title),
      ].filter(Boolean);
      const videoSiblings = siblingList.filter((x) => x.type === 'video' || x.isLive);
      const playlist: VidCloudContentItem[] = videoSiblings.map((v) => ({
        _id: `nt_${activeBatch.id}_${v.id}`,
        topic: v.title,
        url: buildNextTopperPlayUrl(activeBatch.id, v.id),
        date: formatCreatedDate(v.createdAt),
        videoDetails: {
          _id: `nt_${activeBatch.id}_${v.id}`,
          name: v.title,
          image: v.thumbnail || activeBatch.thumbnail,
          duration: formatDurationClock(v.duration),
        },
      }));

      onPlayVideo({
        id: `nt_${activeBatch.id}_${item.id}`,
        courseId: activeBatch.id,
        title: item.title,
        subtitle: subtitleParts.join(' · '),
        poster: item.thumbnail || activeBatch.thumbnail,
        playUrl: buildNextTopperPlayUrl(activeBatch.id, item.id),
        playlist,
      });
    },
    [activeBatch, folderStack, onPlayVideo],
  );

  const handleOpenPdf = useCallback(
    async (item: NtFolderItem) => {
      if (!activeBatch) return;
      hapticTap();
      setOpeningPdfId(item.id);
      try {
        const { data } = await fetchApiJson<{
          ok?: boolean;
          manifestUrl?: string;
          error?: string;
        }>(
          `/api/nt/resolve?courseId=${encodeURIComponent(activeBatch.id)}&contentId=${encodeURIComponent(item.id)}`,
        );
        if (data.ok && data.manifestUrl) {
          onOpenPdfUrl(item.title, data.manifestUrl);
        } else {
          onNotify('error', data.error || 'PDF is not available right now.');
        }
      } catch {
        onNotify('error', 'Unable to open PDF right now.');
      } finally {
        setOpeningPdfId(null);
      }
    },
    [activeBatch, onNotify, onOpenPdfUrl],
  );

  const allBatches = useMemo(() => [...batchesNew, ...batchesOld], [batchesNew, batchesOld]);

  const filteredBatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return allBatches.filter((b) => b.title.toLowerCase().includes(q));
    }
    if (categoryFilter === 'fav') return allBatches.filter((b) => favIds.includes(b.id));
    if (categoryFilter === 'old') return batchesOld;
    return batchesNew.length > 0 ? batchesNew : allBatches;
  }, [allBatches, batchesNew, batchesOld, categoryFilter, favIds, searchQuery]);

  const filteredItems = useMemo(() => {
    const q = contentFilter.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.title.toLowerCase().includes(q));
  }, [items, contentFilter]);

  const folderItems = useMemo(
    () => filteredItems.filter((x) => x.type === 'folder'),
    [filteredItems],
  );
  const pdfItems = useMemo(
    () => filteredItems.filter((x) => x.type === 'pdf'),
    [filteredItems],
  );
  const videoItems = useMemo(
    () => filteredItems.filter((x) => x.type === 'video'),
    [filteredItems],
  );

  const livePortalItems = useMemo<LivePortalItem[]>(() => {
    if (!activeBatch) return [];
    const mapItem = (it: NtFolderItem, status: 'live' | 'upcoming' | 'completed', pool: NtFolderItem[]): LivePortalItem => {
      const dt = formatFullDateTime(it.createdAt);
      return {
        id: `${status}_${it.id}`,
        title: it.title,
        batchLabel: activeBatch.title,
        thumbnail: it.thumbnail || activeBatch.thumbnail,
        status,
        startTimeMs: it.createdAt ? it.createdAt * 1000 : undefined,
        dateLabel: dt.dateLabel,
        timeLabel: dt.timeLabel,
        onAction: () => handleTriggerVideo(it, pool),
      };
    };
    return [
      ...liveItems.map((it) => mapItem(it, 'live', liveItems)),
      ...upcomingItems.map((it) => mapItem(it, 'upcoming', upcomingItems)),
      ...completedLiveItems.map((it) => mapItem(it, 'completed', completedLiveItems)),
    ];
  }, [activeBatch, completedLiveItems, handleTriggerVideo, liveItems, upcomingItems]);

  // =========================================================================
  // VIEW A: INSIDE A NEXT TOPPERS BATCH (Exact Reference Video 0:04 - 0:19)
  // =========================================================================
  if (activeBatch) {
    const currentFolderId =
      folderStack.length > 0 ? folderStack[folderStack.length - 1].id : '0';
    const isRootSubjects = folderStack.length === 0;
    const isEnrolled = favIds.includes(activeBatch.id);

    // Aggregate real batch counts from root cache for hero metadata chips
    const rootItems = folderCacheRef.current.get(`${activeBatch.id}::0`) || (isRootSubjects ? items : []);
    const heroStats = rootItems.reduce(
      (acc, it) => {
        if (it.type === 'folder' && it.counts) {
          acc.videos += it.counts.video || 0;
          acc.pdfs += it.counts.pdf || 0;
          acc.tests += it.counts.test || 0;
        } else if (it.type === 'video') {
          acc.videos += 1;
        } else if (it.type === 'pdf') {
          acc.pdfs += 1;
        }
        return acc;
      },
      { videos: 0, pdfs: 0, tests: 0 },
    );

    return (
      <motion.div
        key={`nt_batch_${activeBatch.id}`}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: SA_EASE }}
        className="flex flex-col gap-4"
      >
        {/* Hero Batch Card */}
        <div className="sr-card rounded-[16px] p-3.5 flex flex-col gap-3">
          <div className="relative w-full aspect-[16/9] rounded-[12px] overflow-hidden bg-slate-100/80 dark:bg-[#071122]/85">
            <SmartImage
              src={activeBatch.thumbnail}
              alt={activeBatch.title}
              eager
              className="w-full h-full object-contain object-center"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="sa-pill-gold inline-flex w-fit px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-[0.09em] uppercase">
              PREMIUM BATCH &middot; #{activeBatch.id}
            </span>
            <h1 className="font-display text-[18px] sm:text-[21px] font-extrabold text-slate-950 dark:text-white tracking-tight leading-snug">
              {activeBatch.title}
            </h1>
          </div>

          {/* Metadata Stat Chips */}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {heroStats.videos > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/60 dark:bg-white/[0.06] border border-slate-200/80 dark:border-sky-300/15 text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 tabular-nums">
                <Video className="w-3 h-3 text-[#0284c7] dark:text-[#38bdf8]" />
                <span>{heroStats.videos} LECTURES</span>
              </span>
            )}
            {heroStats.pdfs > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/60 dark:bg-white/[0.06] border border-slate-200/80 dark:border-sky-300/15 text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 tabular-nums">
                <FileText className="w-3 h-3 text-[#0284c7] dark:text-[#38bdf8]" />
                <span>{heroStats.pdfs} NOTES / PDFS</span>
              </span>
            )}
            {heroStats.tests > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/60 dark:bg-white/[0.06] border border-slate-200/80 dark:border-sky-300/15 text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 tabular-nums">
                <ListChecks className="w-3 h-3 text-[#0284c7] dark:text-[#38bdf8]" />
                <span>{heroStats.tests} TESTS</span>
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/60 dark:bg-white/[0.06] border border-slate-200/80 dark:border-sky-300/15 text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
              <CheckCircle2 className="w-3 h-3 text-emerald-500" />
              <span>AVAILABLE OFFLINE</span>
            </span>
          </div>
        </div>

        {/* 3 Underline Tabs: Overview | Content | Live Classes */}
        <div className="border-b border-slate-200/80 dark:border-sky-300/15 flex items-center gap-5 sm:gap-6 overflow-x-auto no-scrollbar px-1">
          {(
            [
              { id: 'overview', label: 'Overview', Icon: Info },
              { id: 'content', label: 'Content', Icon: Folder },
              { id: 'live', label: 'Live Classes', Icon: Play },
            ] as const
          ).map((tab) => {
            const active = batchTab === tab.id;
            const TabIcon = tab.Icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  hapticTap();
                  setBatchTab(tab.id);
                  if (tab.id === 'live') {
                    void loadLiveClasses(activeBatch.id);
                  }
                }}
                className={`relative pb-2.5 pt-1 px-1 flex items-center justify-center gap-1.5 text-[13.5px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-200 ${
                  active
                    ? 'text-[#0284c7] dark:text-[#38bdf8]'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <TabIcon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute bottom-0 inset-x-0 h-[2.5px] rounded-full bg-[#0284c7] dark:bg-[#38bdf8]" />
                )}
              </button>
            );
          })}
        </div>

        {/* TAB 1: OVERVIEW (Exact Screenshot 15-19-04 & Video 0:06-0:07) */}
        {batchTab === 'overview' ? (
          <motion.div
            key="nt_overview_tab"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: SA_EASE }}
            className="sr-card rounded-[20px] p-5 flex flex-col gap-4"
          >
            <div className="flex flex-col gap-2">
              <h2 className="font-display text-[17px] font-extrabold text-slate-950 dark:text-white leading-snug">
                {activeBatch.title}
              </h2>
              <p className="text-[14px] text-slate-600 dark:text-zinc-300 leading-relaxed">
                A complete 1-year structured batch to help you prepare with strong concepts, chapter-wise HD lectures, handwritten notes, practice sheets, and regular revision.
              </p>
            </div>

            <div className="flex flex-col gap-2 text-[13.5px] text-slate-600 dark:text-zinc-300 leading-relaxed">
              <p className="font-semibold text-slate-900 dark:text-white">What You Will Get:</p>
              <p>* Complete syllabus coverage organized subject-wise and chapter-wise inside Content.</p>
              <p>* Adaptive HD video streaming with instant offline download support for uninterrupted revision.</p>
              <p>* Handwritten class PDFs, chapter modules, and live class recordings available anytime.</p>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => toggleFavorite(activeBatch.id)}
                className={`h-[42px] px-5 rounded-[12px] text-[12px] font-extrabold tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer ${
                  isEnrolled ? 'sa-pill-enrolled' : 'sa-btn-enroll'
                }`}
              >
                {isEnrolled ? <Check className="w-3.5 h-3.5 stroke-[2.6]" /> : <Plus className="w-3.5 h-3.5 stroke-[2.6]" />}
                <span>{isEnrolled ? 'ENROLLED' : 'ENROLL'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setBatchTab('content');
                }}
                className="flex-1 h-[42px] px-5 rounded-[12px] sa-btn-gold text-[12.5px] font-extrabold tracking-wider uppercase flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>OPEN CONTENT</span>
                <ArrowRight className="w-4 h-4 stroke-[2.4]" />
              </button>
            </div>
          </motion.div>
        ) : /* TAB 2: LIVE CLASSES PORTAL (Video 0:09-0:10) */
        batchTab === 'live' ? (
          <StudyAceLivePortal
            items={livePortalItems}
            loading={liveLoading}
            siteName={siteName}
            logoUrl={logoUrl}
            fallbackThumb={activeBatch.thumbnail}
          />
        ) : (
          /* TAB 3: COURSE CONTENT (Screenshots 15-18-41, 15-18-48, 15-18-56, 15-19-00, 15-19-17) */
          <motion.div
            key={`nt_folder_${currentFolderId}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: SA_EASE }}
            className="flex flex-col gap-4"
          >
            {/* Rounded Breadcrumb + SYNC Bar */}
            <div className="sr-card rounded-[14px] px-3 py-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-[12.5px] font-semibold min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => jumpToBreadcrumb(-1)}
                  className={`inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                    folderStack.length === 0
                      ? 'text-slate-950 dark:text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-[#0284c7] dark:hover:text-[#38bdf8]'
                  }`}
                >
                  <Home className="w-3.5 h-3.5 shrink-0" />
                  <span>Course Content</span>
                </button>

                {folderStack.map((crumb, idx) => (
                  <div key={crumb.id} className="inline-flex items-center gap-1.5 shrink-0">
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <button
                      type="button"
                      onClick={() => jumpToBreadcrumb(idx)}
                      className={`truncate max-w-[155px] cursor-pointer transition-colors ${
                        idx === folderStack.length - 1
                          ? 'text-slate-950 dark:text-white font-bold'
                          : 'text-slate-500 dark:text-slate-400 hover:text-[#0284c7] dark:hover:text-[#38bdf8]'
                      }`}
                    >
                      {crumb.title}
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  void loadFolder(activeBatch.id, currentFolderId, true);
                }}
                disabled={contentLoading}
                className="sa-bevel-btn h-8 px-3 rounded-[9px] text-[#0284c7] dark:text-[#38bdf8] text-[10.5px] font-extrabold tracking-wider uppercase inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${contentLoading ? 'animate-spin' : ''}`} />
                <span>SYNC</span>
              </button>
            </div>

            {/* Optional Filter Input when folder has many items */}
            {items.length > 6 && (
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={contentFilter}
                  onChange={(e) => setContentFilter(e.target.value)}
                  placeholder="Search folders, videos or PDFs..."
                  className="w-full h-[38px] pl-9 pr-8 rounded-[10px] sr-surface text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-[#0284c7] transition-colors"
                />
                {contentFilter && (
                  <button
                    type="button"
                    onClick={() => setContentFilter('')}
                    aria-label="Clear filter"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {/* Content Cards Grid */}
            {contentLoading ? (
              isRootSubjects ? (
                <ListSkeletonRows count={6} />
              ) : (
                <ChapterSkeletonRows count={6} />
              )
            ) : contentError ? (
              <div className="sa-bevel-card rounded-[16px] p-6 text-center flex flex-col items-center gap-3">
                <p className="text-[13.5px] font-semibold text-rose-400">{contentError}</p>
                <button
                  type="button"
                  onClick={() => void loadFolder(activeBatch.id, currentFolderId, true)}
                  className="h-9 px-4 rounded-[10px] sa-btn-gold text-[12px] font-extrabold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="sa-bevel-card rounded-[14px] p-8 text-center flex flex-col items-center gap-2.5">
                <span className="w-12 h-12 rounded-[14px] sa-bevel-tile flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]">
                  <FolderOpen className="w-6 h-6" />
                </span>
                <p className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white">
                  Nothing found in this folder
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                {/* 1A. Root Subjects */}
                {isRootSubjects && folderItems.length > 0 && (
                  <div className="flex flex-col gap-2.5">
                    {folderItems.map((folder) => {
                      const fCount = folder.counts?.folders ?? 0;
                      const vCount = folder.counts?.video ?? 0;
                      const pCount = folder.counts?.pdf ?? 0;
                      const tCount = folder.counts?.test ?? 0;

                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => openFolder(folder)}
                          className="w-full sa-bevel-card sa-card-interactive rounded-[12px] p-3 sm:p-3.5 flex items-center gap-3 text-left cursor-pointer group sa-cv-auto"
                        >
                          <StudyAceSubjectIcon name={folder.title} />
                          <div className="min-w-0 flex-1">
                            <h3 className="font-display text-[14.5px] sm:text-[15px] font-bold text-slate-950 dark:text-white leading-snug break-words group-hover:text-[#0284c7] dark:group-hover:text-[#38bdf8] transition-colors">
                              {folder.title}
                            </h3>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                              {fCount > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <Bookmark className="w-3 h-3 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                                  <span>{fCount} chapters</span>
                                </span>
                              )}
                              {fCount > 0 && vCount > 0 && (
                                <span className="text-slate-400 dark:text-slate-600">·</span>
                              )}
                              {vCount > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <Video className="w-3 h-3 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                                  <span>{vCount} lectures</span>
                                </span>
                              )}
                              {pCount > 0 && (
                                <>
                                  {(fCount > 0 || vCount > 0) && (
                                    <span className="text-slate-400 dark:text-slate-600">·</span>
                                  )}
                                  <span className="inline-flex items-center gap-1">
                                    <FileText className="w-3 h-3 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                                    <span>{pCount} PDFs</span>
                                  </span>
                                </>
                              )}
                              {tCount > 0 && (
                                <>
                                  <span className="text-slate-400 dark:text-slate-600">·</span>
                                  <span>{tCount} tests</span>
                                </>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 1B. Subfolders */}
                {!isRootSubjects && folderItems.length > 0 && (
                  <div className="flex flex-col gap-2.5">
                    {folderItems.map((folder) => {
                      const fCount = folder.counts?.folders ?? 0;
                      const vCount = folder.counts?.video ?? 0;
                      const pCount = folder.counts?.pdf ?? 0;
                      const tCount = folder.counts?.test ?? 0;

                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => openFolder(folder)}
                          className="w-full sa-bevel-card sa-card-interactive rounded-[12px] p-3.5 flex items-stretch gap-3 text-left cursor-pointer group sa-cv-auto"
                        >
                          <span className="w-[3px] rounded-full bg-[#0284c7] dark:bg-[#38bdf8] shrink-0 my-0.5" />
                          <div className="min-w-0 flex-1 flex flex-col gap-1">
                            <h3 className="font-display text-[14.5px] sm:text-[15px] font-bold text-slate-950 dark:text-white leading-snug group-hover:text-[#0284c7] dark:group-hover:text-[#38bdf8] transition-colors">
                              {folder.title}
                            </h3>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                              {fCount > 0 && <span>{fCount} Folders</span>}
                              {fCount > 0 && (vCount > 0 || pCount > 0) && (
                                <span className="text-slate-300 dark:text-slate-700 font-normal">·</span>
                              )}
                              <span>{vCount} Videos</span>
                              <span className="text-slate-300 dark:text-slate-700 font-normal">·</span>
                              <span>{pCount} Notes</span>
                              {tCount > 0 && (
                                <>
                                  <span className="text-slate-300 dark:text-slate-700 font-normal">·</span>
                                  <span>{tCount} Exercises</span>
                                </>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 1C. PDF Notes Grid */}
                {pdfItems.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {pdfItems.map((pdf) => {
                      const isOpening = openingPdfId === pdf.id;
                      const dateStr = formatCreatedDate(pdf.createdAt);
                      return (
                        <button
                          key={`pdf_${pdf.id}`}
                          type="button"
                          disabled={isOpening}
                          onClick={() => void handleOpenPdf(pdf)}
                          className="sa-bevel-card sa-card-interactive rounded-[12px] overflow-hidden text-left flex flex-col cursor-pointer group disabled:opacity-65 sa-cv-auto"
                        >
                          <div className="h-[112px] w-full sa-card-top relative flex items-center justify-center">
                            <span className="absolute top-2 left-2 px-2 py-0.5 rounded-[6px] bg-rose-500/12 dark:bg-rose-500/15 text-rose-500 dark:text-rose-300 text-[9.5px] font-extrabold uppercase tracking-wider">
                              PDF
                            </span>
                            <StudyAcePdfIcon className="w-9 h-9" />
                          </div>
                          <div className="p-3 flex-1 flex flex-col justify-between min-h-[76px]">
                            <h3 className="font-display text-[13.5px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2 group-hover:text-[#0284c7] dark:group-hover:text-[#38bdf8] transition-colors">
                              {pdf.title}
                            </h3>
                            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1.5">
                              {isOpening ? 'Opening...' : dateStr || 'Class Notes'}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 2. Video Lectures */}
                {videoItems.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {videoItems.map((vid, idx) => (
                      <button
                        key={`vid_${vid.id}`}
                        type="button"
                        onPointerDown={() => {
                          preloadVideoPlayerChunk();
                          void prewarmSingleStreamOnIntent(buildNextTopperPlayUrl(activeBatch.id, vid.id));
                        }}
                        onMouseEnter={() => {
                          preloadVideoPlayerChunk();
                          void prewarmSingleStreamOnIntent(buildNextTopperPlayUrl(activeBatch.id, vid.id));
                        }}
                        onClick={() => handleTriggerVideo(vid, videoItems)}
                        className="sa-bevel-card sa-card-interactive rounded-[12px] overflow-hidden text-left flex flex-col cursor-pointer group sa-cv-auto"
                      >
                        <div className="relative aspect-video w-full bg-slate-100/80 dark:bg-[#071122]/85 overflow-hidden">
                          <SmartImage
                            src={vid.thumbnail || activeBatch.thumbnail}
                            alt={vid.title}
                            eager={idx < 4}
                            variant="lecture"
                            className="w-full h-full object-contain object-center"
                          />
                        </div>
                        <div className="px-3.5 py-2.5">
                          <h3 className="font-display text-[14px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2 group-hover:text-[#0284c7] dark:group-hover:text-[#38bdf8] transition-colors">
                            {vid.title}
                          </h3>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        )}

        <StudyAceFooterCard siteName={siteName} logoUrl={logoUrl} />
      </motion.div>
    );
  }

  // =========================================================================
  // VIEW B: NEXT TOPPERS BATCH CATALOG
  // =========================================================================
  return (
    <motion.div
      key="nt_catalog"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: SA_EASE }}
      className="flex flex-col gap-3"
    >
      {/* 1. Segmented Bar */}
      <div className="rounded-[12px] p-1 bg-white/70 dark:bg-white/[0.06] backdrop-blur-xl border border-white/80 dark:border-sky-300/15 flex items-center gap-1 overflow-x-auto no-scrollbar">
        {(
          [
            { id: 'new', label: 'Latest', Icon: Sparkles },
            { id: 'fav', label: 'Enrolled', Icon: Bookmark },
            { id: 'old', label: 'Old', Icon: Folder },
          ] as const
        ).map((tab) => {
          const active = categoryFilter === tab.id;
          const TabIcon = tab.Icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                hapticTap();
                setCategoryFilter(tab.id);
              }}
              className={`px-3.5 h-[32px] rounded-[9px] text-[12.5px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                active
                  ? 'bg-[#0284c7] text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <TabIcon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}

        {onSwitchToPw && (
          <>
            <span className="w-px h-4 bg-slate-300/70 dark:bg-white/[0.14] mx-1 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                hapticTap();
                onSwitchToPw();
              }}
              className="px-3 h-[32px] rounded-[9px] text-[12.5px] font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <History className="w-3.5 h-3.5 shrink-0" />
              <span>PW Batches</span>
              <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
            </button>
          </>
        )}
      </div>

      {/* 2. Search Batches Input */}
      <div className="relative">
        <span className="sa-bevel-badge w-6 h-6 rounded-[7px] flex items-center justify-center absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#0284c7] dark:text-[#38bdf8]">
          <Search className="w-3.5 h-3.5" />
        </span>
        <input
          ref={searchRef}
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search batches..."
          className="w-full h-[40px] pl-10 pr-9 rounded-[11px] sr-surface text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-[#0284c7] transition-colors"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            aria-label="Clear search"
            className="sa-bevel-icon-btn w-6 h-6 rounded-full flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* 3. Batch Cards Feed */}
      {batchesLoading ? (
        <BatchSkeletonGrid count={6} />
      ) : batchesError ? (
        <div className="sr-card rounded-[14px] p-5 text-center flex flex-col items-center gap-2.5">
          <p className="text-[13px] font-semibold text-rose-400">{batchesError}</p>
          <button
            type="button"
            onClick={() => void loadBatches(true)}
            className="h-8 px-4 rounded-[9px] sa-btn-gold text-[11.5px] font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      ) : filteredBatches.length === 0 ? (
        <div className="sa-bevel-card rounded-[14px] p-8 text-center flex flex-col items-center gap-2.5">
          <span className="sa-bevel-tile w-12 h-12 rounded-[14px] flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]">
            <Bookmark className="w-6 h-6" />
          </span>
          <p className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white">
            {categoryFilter === 'fav' ? 'No enrolled batches yet' : 'No matching batches found'}
          </p>
          {categoryFilter === 'fav' && (
            <button
              type="button"
              onClick={() => setCategoryFilter('new')}
              className="mt-1 h-8 px-4 rounded-[9px] sa-btn-gold text-[11.5px] font-bold uppercase tracking-wider cursor-pointer"
            >
              Explore Latest
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {filteredBatches.map((batch, idx) => {
            const isEnrolled = favIds.includes(batch.id);
            const sessionTag = batch.category === 'new' ? '2026–27' : 'Archive Batch';
            return (
              <article
                key={batch.id}
                className="sa-bevel-card sa-card-interactive rounded-[13px] overflow-hidden flex flex-col group sa-cv-auto"
              >
                <div className="relative aspect-[16/9] w-full bg-slate-100/80 dark:bg-[#071122]/85 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => openBatch(batch)}
                    className="w-full h-full block cursor-pointer"
                  >
                    <SmartImage
                      src={batch.thumbnail}
                      alt={batch.title}
                      eager={idx < 4}
                      className="w-full h-full object-contain object-center"
                    />
                  </button>

                  <span className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded-[6px] sa-badge-free text-[10px] font-extrabold tracking-wider uppercase">
                    FREE
                  </span>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(batch.id);
                    }}
                    aria-label={isEnrolled ? 'Remove from enrolled' : 'Enroll in batch'}
                    title={isEnrolled ? 'Enrolled' : 'Enroll'}
                    className="absolute top-2 right-2 w-8 h-8 rounded-full sa-heart-glass flex items-center justify-center cursor-pointer"
                  >
                    <Heart
                      className={`w-4 h-4 stroke-[2] transition-colors ${
                        isEnrolled ? 'text-rose-400 fill-rose-500' : 'text-white/95'
                      }`}
                    />
                  </button>
                </div>

                <div className="p-3 flex-1 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => openBatch(batch)}
                    className="text-left cursor-pointer"
                  >
                    <h2 className="font-display text-[14.5px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2 group-hover:text-[#0284c7] dark:group-hover:text-[#38bdf8] transition-colors">
                      {batch.title}
                    </h2>
                  </button>

                  <div className="mt-auto pt-1">
                    <div className="rounded-[10px] bg-slate-100/75 dark:bg-white/[0.05] backdrop-blur-md border border-slate-200/70 dark:border-sky-300/12 p-1.5 pl-2.5 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 min-w-0 text-[12px] font-semibold text-slate-700 dark:text-slate-200 truncate">
                        <span className="sa-bevel-badge w-6 h-6 rounded-[7px] flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8] shrink-0">
                          <Calendar className="w-3 h-3" />
                        </span>
                        <span className="truncate">{sessionTag}</span>
                      </span>

                      <button
                        type="button"
                        onClick={() => openBatch(batch)}
                        className="h-8 px-3.5 rounded-[8px] sa-btn-gold text-[12px] font-bold tracking-normal normal-case inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        <span>Let&apos;s Study</span>
                        <ArrowRight className="w-3 h-3 stroke-[2.3]" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <StudyAceFooterCard siteName={siteName} logoUrl={logoUrl} />
    </motion.div>
  );
}
