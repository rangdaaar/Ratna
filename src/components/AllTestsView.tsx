import {
  ArrowLeft,
  Bookmark,
  BookOpenCheck,
  ChevronRight,
  Download,
  Eye,
  FileText,
  FolderOpen,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  Printer,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import { fetchApiJson } from '../utils/apiClient';
import { downloadPdfInPage, triggerFileDownload } from '../utils/streamDownloader';
import {
  SA_EASE,
  StudyAceFolderIcon,
  StudyAceFooterCard,
  StudyAcePdfIcon,
} from './StudyAceUi';

export interface VsTestFolderItem {
  id: string;
  name: string;
  description: string;
  subject: string;
  parentId: string | null;
  order: number;
  attachmentPdfId: string | null;
  attachmentPdfName: string | null;
  directTestCount: number;
  totalTestCount: number;
}

export interface VsTestCatalogItem {
  id: string;
  title: string;
  subTitle: string;
  subject: string;
  chapter: string;
  difficulty: string;
  folderId: string | null;
  folderName: string;
  totalQuestions: number;
  durationMinutes: number;
  maxMarks: number;
  correctMarks: number;
  negativeMarks: number;
  isPdfOnly: boolean;
  hasPlayablePaper: boolean;
  isPinned: boolean;
  pinnedAt: number;
  attachmentPdfId: string | null;
  attachmentPdfName: string | null;
  hasSyllabusPdf: boolean;
  driveFileSize: number;
  createdAt: number;
  updatedAt: number;
}

export interface VsTestPdfItem {
  pdfId: string;
  name: string;
  folderId: string | null;
  folderName: string;
  subject: string;
  testCount: number;
  source: 'folder' | 'test' | 'global';
  testId?: string;
}

interface VsTestsBootstrapData {
  version: number;
  syncedAt: number;
  totalTests: number;
  totalFolders: number;
  totalPdfs: number;
  folders: VsTestFolderItem[];
  tests: VsTestCatalogItem[];
  pdfs: VsTestPdfItem[];
}

interface AllTestsViewProps {
  siteName: string;
  logoUrl?: string;
  theme: 'dark' | 'light';
  onOpenPdfUrl: (title: string, url: string, subtitle?: string) => void;
  onNotify: (kind: 'loading' | 'success' | 'error', msg: string) => void;
}

type ViewTab = 'folders' | 'all' | 'pdfs' | 'saved';
type SortMode = 'featured' | 'az' | 'questions';

const CACHE_KEY = 'studyace_vstests_catalog_v1';
const SAVED_KEY = 'studyace_vstests_saved_v1';
const RECENT_KEY = 'studyace_vstests_recent_v1';
const PAGE_STEP = 40;

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota
  }
}

function formatSizeMb(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildPdfProxyUrl(pdfId: string, name?: string | null, download = false): string {
  const qs = new URLSearchParams();
  if (name) qs.set('name', name);
  if (download) qs.set('download', '1');
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return `/api/vstests/pdf/${encodeURIComponent(pdfId)}${suffix}`;
}

function buildSyllabusProxyUrl(testId: string, title: string, download = false): string {
  const qs = new URLSearchParams();
  qs.set('name', `${title} Syllabus.pdf`);
  if (download) qs.set('download', '1');
  return `/api/vstests/syllabus/${encodeURIComponent(testId)}?${qs.toString()}`;
}

function buildPaperUrl(
  testId: string,
  title: string,
  download = false,
  theme: 'dark' | 'light' = 'dark',
  invert = false,
): string {
  const qs = new URLSearchParams();
  qs.set('title', title);
  qs.set('theme', theme);
  if (invert) qs.set('invert', '1');
  if (download) qs.set('download', '1');
  return `/api/vstests/paper/${encodeURIComponent(testId)}?${qs.toString()}`;
}

export function AllTestsView({
  siteName,
  logoUrl,
  theme,
  onOpenPdfUrl,
  onNotify,
}: AllTestsViewProps) {
  const [catalog, setCatalog] = useState<VsTestsBootstrapData | null>(() =>
    readJsonStorage<VsTestsBootstrapData | null>(CACHE_KEY, null),
  );
  const [loading, setLoading] = useState(!catalog);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [viewTab, setViewTab] = useState<ViewTab>('folders');
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFolderFilter, setSelectedFolderFilter] = useState<string>('all');
  const [sortMode, setSortMode] = useState<SortMode>('featured');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);

  const [savedIds, setSavedIds] = useState<string[]>(() => readJsonStorage<string[]>(SAVED_KEY, []));
  const [recentIds, setRecentIds] = useState<string[]>(() =>
    readJsonStorage<string[]>(RECENT_KEY, []),
  );

  // Full-screen interactive CBT Paper modal state
  const [activePaperTest, setActivePaperTest] = useState<VsTestCatalogItem | null>(null);
  const [paperFrameLoaded, setPaperFrameLoaded] = useState(false);
  const [paperFullscreen, setPaperFullscreen] = useState(false);
  const [paperInvert, setPaperInvert] = useState(false);
  const [paperInitialTheme, setPaperInitialTheme] = useState<'dark' | 'light'>(theme);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const paperContainerRef = useRef<HTMLDivElement | null>(null);
  const paperIframeRef = useRef<HTMLIFrameElement | null>(null);
  const prefetchedPaperIdsRef = useRef<Set<string>>(new Set());

  const prefetchPaper = useCallback((testId: string) => {
    if (!testId || prefetchedPaperIdsRef.current.has(testId)) return;
    prefetchedPaperIdsRef.current.add(testId);
    void fetch(`/api/vstests/prefetch/${encodeURIComponent(testId)}`, {
      credentials: 'same-origin',
      priority: 'low',
    } as RequestInit).catch(() => {
      prefetchedPaperIdsRef.current.delete(testId);
    });
  }, []);

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) {
        setRefreshing(true);
      } else if (!catalog) {
        setLoading(true);
      }
      setError(null);
      try {
        const { ok, status, data: json } = await fetchApiJson<
          { success?: boolean; error?: string } & Partial<VsTestsBootstrapData>
        >(`/api/vstests/bootstrap${forceRefresh ? '?refresh=1' : ''}`);
        if (!ok || !json?.success || !Array.isArray(json.tests)) {
          throw new Error(json?.error || `Failed to load tests (${status})`);
        }
        const normalized: VsTestsBootstrapData = {
          version: json.version || Date.now(),
          syncedAt: json.syncedAt || Date.now(),
          totalTests: json.totalTests ?? json.tests.length,
          totalFolders: json.totalFolders ?? (json.folders?.length || 0),
          totalPdfs: json.totalPdfs ?? (json.pdfs?.length || 0),
          folders: json.folders || [],
          tests: json.tests,
          pdfs: json.pdfs || [],
        };
        setCatalog(normalized);
        writeJsonStorage(CACHE_KEY, normalized);
        if (forceRefresh) {
          hapticSuccess();
          onNotify('success', `Synced ${normalized.totalTests} tests & ${normalized.totalPdfs} PDFs`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load tests catalog';
        setError(msg);
        if (forceRefresh) onNotify('error', msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [catalog, onNotify],
  );

  useEffect(() => {
    void loadCatalog(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reset pagination whenever filters change
  useEffect(() => {
    setVisibleLimit(PAGE_STEP);
  }, [viewTab, activeFolderId, searchQuery, selectedFolderFilter, sortMode]);

  // Escape key closes paper modal cleanly
  useEffect(() => {
    if (!activePaperTest) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) {
        setActivePaperTest(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePaperTest]);

  // Track fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setPaperFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Sync live Study Ace theme & paper night-invert mode into open CBT iframe without reload
  useEffect(() => {
    const win = paperIframeRef.current?.contentWindow;
    if (!win || !activePaperTest) return;
    try {
      win.postMessage({ type: 'studyace-theme', theme }, window.location.origin);
      win.postMessage({ type: 'studyace-paper-invert', invert: paperInvert }, window.location.origin);
    } catch {
      // ignore cross-frame race while loading
    }
  }, [theme, paperInvert, activePaperTest, paperFrameLoaded]);

  const folders = catalog?.folders || [];
  const tests = catalog?.tests || [];
  const pdfs = catalog?.pdfs || [];

  const folderById = useMemo(() => {
    const map = new Map<string, VsTestFolderItem>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const savedSet = useMemo(() => new Set(savedIds), [savedIds]);

  const toggleSaveTest = useCallback((testId: string) => {
    hapticTap();
    setSavedIds((prev) => {
      const exists = prev.includes(testId);
      const next = exists ? prev.filter((id) => id !== testId) : [testId, ...prev];
      writeJsonStorage(SAVED_KEY, next);
      return next;
    });
  }, []);

  const openInteractiveTest = useCallback(
    (test: VsTestCatalogItem) => {
      hapticBounce();
      setPaperFrameLoaded(false);
      setPaperInitialTheme(theme);
      setActivePaperTest(test);
      setRecentIds((prev) => {
        const next = [test.id, ...prev.filter((id) => id !== test.id)].slice(0, 30);
        writeJsonStorage(RECENT_KEY, next);
        return next;
      });
    },
    [theme],
  );

  const handleViewPdf = useCallback(
    (pdfId: string, name: string, subtitle?: string) => {
      hapticTap();
      const url = buildPdfProxyUrl(pdfId, name, false);
      onOpenPdfUrl(name.replace(/\.pdf$/i, ''), url, subtitle || 'Test Series Syllabus & Schedule');
    },
    [onOpenPdfUrl],
  );

  const handleDownloadPdf = useCallback(
    async (pdfId: string, name: string) => {
      hapticTap();
      setDownloadingId(pdfId);
      onNotify('loading', `Downloading ${name}...`);
      try {
        const url = buildPdfProxyUrl(pdfId, name, false);
        await downloadPdfInPage(url, name.replace(/\.pdf$/i, ''));
        hapticSuccess();
        onNotify('success', `Saved ${name}`);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'PDF download failed');
      } finally {
        setDownloadingId(null);
      }
    },
    [onNotify],
  );

  const handleDownloadPaperHtml = useCallback(
    (test: VsTestCatalogItem) => {
      hapticTap();
      const url = buildPaperUrl(test.id, test.title, true);
      const safeName = `${test.title.replace(/[<>:"/\\|?*]/g, ' ').trim().slice(0, 90) || test.id}.html`;
      triggerFileDownload(url, safeName);
      hapticSuccess();
      onNotify('success', 'Downloading offline interactive CBT paper...');
    },
    [onNotify],
  );

  const handlePrintPaper = useCallback(() => {
    hapticTap();
    try {
      const win = paperIframeRef.current?.contentWindow;
      if (win) {
        win.focus();
        win.print();
        return;
      }
    } catch {
      // fallback
    }
    onNotify('error', 'Wait for the test paper to finish loading, then tap Print / Save PDF.');
  }, [onNotify]);

  const handleTogglePaperFullscreen = useCallback(async () => {
    hapticTap();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (paperContainerRef.current?.requestFullscreen) {
        await paperContainerRef.current.requestFullscreen();
      }
    } catch {
      // ignore unsupported mobile fullscreen API
    }
  }, []);

  // Build folder breadcrumb chain
  const breadcrumbFolders = useMemo(() => {
    const chain: VsTestFolderItem[] = [];
    let cursor = activeFolderId ? folderById.get(activeFolderId) : undefined;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      chain.unshift(cursor);
      cursor = cursor.parentId ? folderById.get(cursor.parentId) : undefined;
    }
    return chain;
  }, [activeFolderId, folderById]);

  const activeFolder = activeFolderId ? folderById.get(activeFolderId) || null : null;

  const childFolders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return folders.filter((f) => {
      if (q) {
        return (
          f.name.toLowerCase().includes(q) ||
          f.subject.toLowerCase().includes(q) ||
          (f.attachmentPdfName && f.attachmentPdfName.toLowerCase().includes(q))
        );
      }
      return (f.parentId || null) === (activeFolderId || null);
    });
  }, [folders, activeFolderId, searchQuery]);

  // Direct tests inside active folder (or matching search across all folders)
  const folderViewTests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return tests.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.folderName.toLowerCase().includes(q) ||
          t.subject.toLowerCase().includes(q) ||
          (t.attachmentPdfName && t.attachmentPdfName.toLowerCase().includes(q)),
      );
    }
    if (!activeFolderId) return [];
    return tests.filter((t) => t.folderId === activeFolderId);
  }, [tests, activeFolderId, searchQuery]);

  // Silently pre-warm top 2 papers in the active folder so clicking Start CBT opens almost instantaneously
  useEffect(() => {
    if (!activeFolderId || folderViewTests.length === 0) return;
    const timer = window.setTimeout(() => {
      for (const t of folderViewTests.slice(0, 2)) {
        if (!t.isPdfOnly) prefetchPaper(t.id);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [activeFolderId, folderViewTests, prefetchPaper]);

  // Flat "All Tests" filtered & sorted list
  const allFilteredTests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = tests.filter((t) => {
      if (selectedFolderFilter !== 'all' && t.folderId !== selectedFolderFilter) {
        // Also allow matching parent folder IDs
        let matchParent = false;
        let cur = t.folderId ? folderById.get(t.folderId) : undefined;
        let guard = 0;
        while (cur && guard < 6) {
          if (cur.id === selectedFolderFilter) {
            matchParent = true;
            break;
          }
          cur = cur.parentId ? folderById.get(cur.parentId) : undefined;
          guard += 1;
        }
        if (!matchParent) return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.folderName.toLowerCase().includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        (t.attachmentPdfName && t.attachmentPdfName.toLowerCase().includes(q))
      );
    });

    if (sortMode === 'az') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortMode === 'questions') {
      return [...list].sort((a, b) => b.totalQuestions - a.totalQuestions);
    }
    return list;
  }, [tests, searchQuery, selectedFolderFilter, sortMode, folderById]);

  const filteredPdfs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return pdfs;
    return pdfs.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.folderName.toLowerCase().includes(q) ||
        p.subject.toLowerCase().includes(q),
    );
  }, [pdfs, searchQuery]);

  const savedTestsList = useMemo(() => {
    const byId = new Map(tests.map((t) => [t.id, t]));
    return savedIds.map((id) => byId.get(id)).filter((t): t is VsTestCatalogItem => Boolean(t));
  }, [tests, savedIds]);

  const recentTestsList = useMemo(() => {
    const byId = new Map(tests.map((t) => [t.id, t]));
    return recentIds.map((id) => byId.get(id)).filter((t): t is VsTestCatalogItem => Boolean(t));
  }, [tests, recentIds]);

  const rootFolders = useMemo(() => folders.filter((f) => !f.parentId), [folders]);

  const renderTestCard = (test: VsTestCatalogItem, idx: number) => {
    const isSaved = savedSet.has(test.id);
    const metaParts: string[] = [];
    if (test.totalQuestions > 0) metaParts.push(`${test.totalQuestions} Qs`);
    if (test.durationMinutes > 0) metaParts.push(`${test.durationMinutes} min`);
    if (test.maxMarks > 0) metaParts.push(`${test.maxMarks} Marks`);
    if (test.folderName) metaParts.push(test.folderName);
    const sizeLabel = formatSizeMb(test.driveFileSize);
    if (sizeLabel) metaParts.push(sizeLabel);

    return (
      <div
        key={test.id}
        className="sa-bevel-card rounded-[12px] p-3.5 flex flex-col gap-2.5 transition-colors duration-200 hover:border-sky-400/50"
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <span className="w-9 h-9 rounded-[10px] sa-bevel-tile flex items-center justify-center shrink-0 text-[#0284c7] dark:text-[#38bdf8] font-display text-[12.5px] font-extrabold tabular-nums">
              {String(idx + 1).padStart(2, '0')}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-[14px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2">
                {test.title}
              </h3>
              <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums leading-relaxed">
                {metaParts.join(' · ')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => toggleSaveTest(test.id)}
            aria-label={isSaved ? 'Remove bookmark' : 'Bookmark test'}
            className={`w-9 h-9 -mr-1 -mt-0.5 rounded-[10px] flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
              isSaved
                ? 'text-[#0284c7] dark:text-[#38bdf8] bg-sky-500/12'
                : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${isSaved ? 'fill-current' : ''}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {test.isPdfOnly && test.attachmentPdfId ? (
            <button
              type="button"
              onClick={() =>
                handleViewPdf(
                  test.attachmentPdfId!,
                  test.attachmentPdfName || `${test.title}.pdf`,
                  test.folderName,
                )
              }
              className="flex-1 min-w-[130px] h-[38px] px-3.5 rounded-[10px] sa-btn-gold text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span>Open PDF</span>
            </button>
          ) : (
            <button
              type="button"
              onMouseEnter={() => prefetchPaper(test.id)}
              onTouchStart={() => prefetchPaper(test.id)}
              onFocus={() => prefetchPaper(test.id)}
              onClick={() => openInteractiveTest(test)}
              className="flex-1 min-w-[140px] h-[38px] px-3.5 rounded-[10px] sa-btn-gold text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current shrink-0" />
              <span>Start CBT Test</span>
            </button>
          )}

          {test.attachmentPdfId && !test.isPdfOnly && (
            <button
              type="button"
              onClick={() =>
                handleViewPdf(
                  test.attachmentPdfId!,
                  test.attachmentPdfName || `${test.folderName} Syllabus.pdf`,
                  test.folderName,
                )
              }
              title={test.attachmentPdfName || 'View Syllabus PDF'}
              className="h-[38px] px-3 rounded-[10px] sa-bevel-btn text-[12px] font-bold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
              <span>Syllabus PDF</span>
            </button>
          )}

          {test.hasSyllabusPdf && !test.attachmentPdfId && (
            <button
              type="button"
              onClick={() =>
                onOpenPdfUrl(
                  `${test.title} Syllabus`,
                  buildSyllabusProxyUrl(test.id, test.title, false),
                  test.folderName,
                )
              }
              className="h-[38px] px-3 rounded-[10px] sa-bevel-btn text-[12px] font-bold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
              <span>Syllabus</span>
            </button>
          )}

          {!test.isPdfOnly && (
            <button
              type="button"
              onClick={() => handleDownloadPaperHtml(test)}
              aria-label="Download offline interactive test paper"
              title="Download Offline CBT Paper (.html)"
              className="w-[38px] h-[38px] rounded-[10px] sa-bevel-btn text-slate-700 dark:text-slate-200 hover:text-[#0284c7] dark:hover:text-[#38bdf8] flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <motion.div
      key="alltests_view"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: SA_EASE }}
      className="flex flex-col gap-3.5"
    >
      {/* Header Summary Card */}
      <div className="sa-bevel-card rounded-[15px] p-3.5 sm:p-4 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-[19px] sm:text-[21px] font-extrabold text-slate-950 dark:text-white tracking-tight leading-tight">
              All Tests &amp; PDFs
            </h1>
            <p className="mt-0.5 text-[12px] text-slate-600 dark:text-slate-400 tabular-nums">
              {catalog
                ? `${catalog.totalTests} Bilingual CBT Tests · ${catalog.totalFolders} Folders · ${catalog.totalPdfs} Syllabus PDFs`
                : 'Syncing complete NEET & Paramedical CBT test series...'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              hapticTap();
              void loadCatalog(true);
            }}
            disabled={refreshing}
            aria-label="Refresh test catalog"
            title="Sync latest tests & PDFs"
            className="w-9 h-9 rounded-[10px] sa-bevel-btn text-slate-700 dark:text-[#38bdf8] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Single-line View Switcher */}
        <div className="rounded-[11px] p-1 bg-white/65 dark:bg-white/[0.06] backdrop-blur-xl border border-white/80 dark:border-sky-300/15 flex items-center gap-1 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'folders', label: 'Folders', count: folders.length, Icon: FolderOpen },
              { id: 'all', label: 'All Tests', count: tests.length, Icon: BookOpenCheck },
              { id: 'pdfs', label: 'All PDFs', count: pdfs.length, Icon: FileText },
              {
                id: 'saved',
                label: 'Saved',
                count: savedTestsList.length + recentTestsList.length,
                Icon: History,
              },
            ] as const
          ).map((tab) => {
            const active = viewTab === tab.id;
            const TabIcon = tab.Icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  hapticTap();
                  setViewTab(tab.id);
                  if (tab.id !== 'folders') setActiveFolderId(null);
                }}
                className={`h-[32px] px-3 rounded-[8px] text-[12.5px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#0284c7] text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <TabIcon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span className="text-[10.5px] font-mono opacity-80 tabular-nums">
                    ({tab.count})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Search Input */}
        <div className="relative w-full">
          <span className="w-6 h-6 rounded-[7px] sa-bevel-badge flex items-center justify-center absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#0284c7] dark:text-[#38bdf8]">
            <Search className="w-3.5 h-3.5" />
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              viewTab === 'pdfs'
                ? 'Search syllabus or schedule PDFs...'
                : 'Search any test, folder, subject, or PDF...'
            }
            className="w-full h-[40px] pl-10 pr-9 rounded-[11px] sr-surface focus:border-[#0284c7] text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="sa-bevel-icon-btn absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Loading State — Static Flat Skeletons */}
      {loading && !catalog && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="sa-bevel-card rounded-[14px] p-4 h-[112px] flex items-center gap-3.5"
            >
              <div className="w-12 h-12 rounded-[12px] sa-skeleton-block shrink-0" />
              <div className="flex-1 flex flex-col gap-2">
                <div className="h-4 w-3/4 rounded-[6px] sa-skeleton-block" />
                <div className="h-3 w-1/2 rounded-[6px] sa-skeleton-block" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Error State (only when no cached catalog exists) */}
      {error && !catalog && !loading && (
        <div className="sa-bevel-card rounded-[18px] p-8 text-center flex flex-col items-center gap-3">
          <p className="font-display text-[16px] font-bold text-slate-900 dark:text-white">
            Could not load test catalog
          </p>
          <p className="text-[13px] text-slate-500 dark:text-zinc-400 max-w-sm">{error}</p>
          <button
            type="button"
            onClick={() => void loadCatalog(true)}
            className="h-[44px] px-5 rounded-[12px] sa-btn-gold text-[13px] font-extrabold cursor-pointer"
          >
            Retry Sync
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: FOLDERS BROWSER (Nested Hierarchy + Folder PDFs + Tests)   */}
      {/* ================================================================= */}
      {catalog && viewTab === 'folders' && (
        <div className="flex flex-col gap-4">
          {/* Breadcrumbs when inside a folder */}
          {activeFolder && !searchQuery.trim() && (
            <div className="flex items-center flex-wrap gap-1.5 text-[13px]">
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setActiveFolderId(null);
                }}
                className="h-9 px-3 rounded-[10px] sa-bevel-btn text-slate-700 dark:text-zinc-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>All Folders</span>
              </button>
              {breadcrumbFolders.map((bf, i) => {
                const isLast = i === breadcrumbFolders.length - 1;
                return (
                  <span key={bf.id} className="inline-flex items-center gap-1.5">
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
                    <button
                      type="button"
                      disabled={isLast}
                      onClick={() => {
                        hapticTap();
                        setActiveFolderId(bf.id);
                      }}
                      className={`font-semibold ${
                        isLast
                          ? 'text-slate-950 dark:text-white cursor-default'
                          : 'text-slate-600 dark:text-slate-400 hover:text-[#0284c7] dark:hover:text-[#38bdf8] cursor-pointer'
                      }`}
                    >
                      {bf.name}
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          {/* Folder Syllabus/Schedule PDF Banner */}
          {activeFolder?.attachmentPdfId && !searchQuery.trim() && (
            <div className="sa-bevel-card rounded-[13px] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-sky-400/35">
              <div className="flex items-center gap-3 min-w-0">
                <StudyAcePdfIcon />
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#0284c7] dark:text-[#38bdf8]">
                    Folder Syllabus &amp; Schedule PDF
                  </p>
                  <p className="font-display text-[14px] font-bold text-slate-950 dark:text-white truncate">
                    {activeFolder.attachmentPdfName || `${activeFolder.name} Syllabus.pdf`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    handleViewPdf(
                      activeFolder.attachmentPdfId!,
                      activeFolder.attachmentPdfName || `${activeFolder.name} Syllabus.pdf`,
                      activeFolder.name,
                    )
                  }
                  className="h-[38px] px-3.5 rounded-[10px] sa-btn-gold text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>View PDF</span>
                </button>
                <button
                  type="button"
                  disabled={downloadingId === activeFolder.attachmentPdfId}
                  onClick={() =>
                    void handleDownloadPdf(
                      activeFolder.attachmentPdfId!,
                      activeFolder.attachmentPdfName || `${activeFolder.name} Syllabus.pdf`,
                    )
                  }
                  aria-label="Download folder PDF"
                  className="w-[38px] h-[38px] rounded-[10px] sa-bevel-btn text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer disabled:opacity-60"
                >
                  {downloadingId === activeFolder.attachmentPdfId ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#0284c7] dark:text-[#38bdf8]" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Subfolders / Root Folders Grid */}
          {childFolders.length > 0 && (
            <div className="flex flex-col gap-2">
              {searchQuery.trim() && (
                <h2 className="text-[11.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
                  Matching Folders ({childFolders.length})
                </h2>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {childFolders.map((folder) => {
                  const subCount = folders.filter((f) => f.parentId === folder.id).length;
                  const meta: string[] = [`${folder.totalTestCount} Tests`];
                  if (subCount > 0) meta.push(`${subCount} Subfolders`);
                  if (folder.attachmentPdfId) meta.push('Syllabus PDF');
                  return (
                    <div
                      key={folder.id}
                      className="sa-bevel-card rounded-[12px] p-3 flex items-center justify-between gap-2.5 transition-colors duration-200 hover:border-sky-400/50"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setSearchQuery('');
                          setActiveFolderId(folder.id);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <StudyAceFolderIcon />
                        <div className="min-w-0 flex-1">
                          <h3 className="font-display text-[14.5px] font-bold text-slate-950 dark:text-white truncate">
                            {folder.name}
                          </h3>
                          <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                            {meta.join(' · ')}
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        {folder.attachmentPdfId && (
                          <button
                            type="button"
                            onClick={() =>
                              handleViewPdf(
                                folder.attachmentPdfId!,
                                folder.attachmentPdfName || `${folder.name} Syllabus.pdf`,
                                folder.name,
                              )
                            }
                            aria-label={`View PDF for ${folder.name}`}
                            title={folder.attachmentPdfName || 'View Syllabus PDF'}
                            className="w-9 h-9 rounded-[10px] sa-bevel-btn text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center cursor-pointer"
                          >
                            <FileText className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setSearchQuery('');
                            setActiveFolderId(folder.id);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          aria-label={`Open folder ${folder.name}`}
                          className="w-9 h-9 rounded-[10px] text-slate-400 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Direct Tests inside Selected Folder OR Search Results */}
          {folderViewTests.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-[12px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 tabular-nums">
                  {searchQuery.trim()
                    ? `Matching Tests (${folderViewTests.length})`
                    : `Tests in ${activeFolder?.name || 'Folder'} (${folderViewTests.length})`}
                </h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {folderViewTests.slice(0, visibleLimit).map((test, idx) => renderTestCard(test, idx))}
              </div>
              {folderViewTests.length > visibleLimit && (
                <div className="flex items-center justify-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                    className="h-[44px] px-5 rounded-[12px] sa-bevel-btn text-[13px] font-bold text-slate-800 dark:text-white cursor-pointer"
                  >
                    Load More ({folderViewTests.length - visibleLimit} left)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(folderViewTests.length)}
                    className="h-[44px] px-4 rounded-[12px] sr-surface text-[13px] font-semibold text-slate-600 dark:text-zinc-300 cursor-pointer"
                  >
                    Show All
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Empty state if search matches nothing */}
          {searchQuery.trim() && childFolders.length === 0 && folderViewTests.length === 0 && (
            <div className="sa-bevel-card rounded-[16px] p-10 text-center flex flex-col items-center gap-2">
              <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                No matching tests or folders
              </p>
              <p className="text-[13px] text-slate-500 dark:text-zinc-400">
                Try a different keyword like FST, AITS, NRTS, Biology, or Sample Paper.
              </p>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: ALL TESTS FLAT CATALOG (Every single test searchable)      */}
      {/* ================================================================= */}
      {catalog && viewTab === 'all' && (
        <div className="flex flex-col gap-3.5">
          {/* Compact Filter & Sort Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <select
              value={selectedFolderFilter}
              onChange={(e) => setSelectedFolderFilter(e.target.value)}
              aria-label="Filter by test series folder"
              className="h-[42px] px-3.5 rounded-[12px] sr-surface text-[13px] font-semibold text-slate-900 dark:text-white outline-none max-w-full sm:max-w-[280px] cursor-pointer"
            >
              <option value="all">All Series ({tests.length} Tests)</option>
              {rootFolders.map((rf) => (
                <option key={rf.id} value={rf.id}>
                  {rf.name} ({rf.totalTestCount})
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'featured', label: 'Featured' },
                  { id: 'az', label: 'A–Z' },
                  { id: 'questions', label: 'Questions' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setSortMode(s.id);
                  }}
                  className={`h-[34px] px-3 rounded-[9px] text-[12px] font-bold cursor-pointer transition-colors ${
                    sortMode === s.id
                      ? 'bg-[#0284c7] text-white'
                      : 'sr-surface text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <p className="text-[12px] font-semibold text-slate-500 dark:text-zinc-400 px-1 tabular-nums">
            Showing {Math.min(visibleLimit, allFilteredTests.length)} of {allFilteredTests.length}{' '}
            tests
          </p>

          {allFilteredTests.length === 0 ? (
            <div className="sa-bevel-card rounded-[16px] p-10 text-center flex flex-col items-center gap-2">
              <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                No tests found
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedFolderFilter('all');
                }}
                className="mt-1 h-[40px] px-4 rounded-[12px] sa-btn-gold text-[12.5px] font-extrabold cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {allFilteredTests
                  .slice(0, visibleLimit)
                  .map((test, idx) => renderTestCard(test, idx))}
              </div>
              {allFilteredTests.length > visibleLimit && (
                <div className="flex items-center justify-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                    className="h-[44px] px-5 rounded-[12px] sa-bevel-btn text-[13px] font-bold text-slate-800 dark:text-white cursor-pointer"
                  >
                    Load More ({allFilteredTests.length - visibleLimit} remaining)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(allFilteredTests.length)}
                    className="h-[44px] px-4 rounded-[12px] sr-surface text-[13px] font-semibold text-slate-600 dark:text-zinc-300 cursor-pointer"
                  >
                    Show All ({allFilteredTests.length})
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: ALL PDFS & SYLLABI                                         */}
      {/* ================================================================= */}
      {catalog && viewTab === 'pdfs' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between px-1">
            <p className="text-[12px] font-semibold text-slate-500 dark:text-zinc-400 tabular-nums">
              {filteredPdfs.length} Official Test Series Syllabus &amp; Schedule PDFs · Print any of
              the {catalog.totalTests} test papers as PDF inside the CBT player
            </p>
          </div>

          {filteredPdfs.length === 0 ? (
            <div className="sa-bevel-card rounded-[16px] p-10 text-center">
              <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                No matching PDFs found
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredPdfs.map((doc) => (
                <div
                  key={doc.pdfId}
                  className="sa-bevel-card rounded-[12px] p-3.5 flex flex-col gap-2.5 transition-colors duration-200 hover:border-sky-400/50"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <StudyAcePdfIcon />
                    <div className="min-w-0 flex-1">
                      <h3 className="font-display text-[14px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2">
                        {doc.name}
                      </h3>
                      <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {doc.folderName} · {doc.testCount} {doc.testCount === 1 ? 'Test' : 'Tests'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleViewPdf(doc.pdfId, doc.name, doc.folderName)}
                      className="flex-1 h-[38px] px-3.5 rounded-[10px] sa-btn-gold text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span>View PDF</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingId === doc.pdfId}
                      onClick={() => void handleDownloadPdf(doc.pdfId, doc.name)}
                      className="h-[38px] px-3.5 rounded-[10px] sa-bevel-btn text-[12px] font-bold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {downloadingId === doc.pdfId ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0284c7] dark:text-[#38bdf8]" />
                      ) : (
                        <Download className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                      )}
                      <span>Download</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: SAVED BOOKMARKS & RECENTLY ATTEMPTED TESTS                 */}
      {/* ================================================================= */}
      {catalog && viewTab === 'saved' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <h2 className="text-[11.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1 tabular-nums">
              Bookmarked Tests ({savedTestsList.length})
            </h2>
            {savedTestsList.length === 0 ? (
              <div className="sa-bevel-card rounded-[13px] p-6 text-center flex flex-col items-center gap-2">
                <Bookmark className="w-5 h-5 text-[#0284c7] dark:text-[#38bdf8]" />
                <p className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white">
                  No bookmarked tests yet
                </p>
                <p className="text-[12.5px] text-slate-500 dark:text-slate-400 max-w-xs">
                  Tap the bookmark icon on any test card to keep it pinned here for quick revision.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {savedTestsList.map((test, idx) => renderTestCard(test, idx))}
              </div>
            )}
          </div>

          {recentTestsList.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <h2 className="text-[12px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 px-1 tabular-nums">
                Recently Opened ({recentTestsList.length})
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {recentTestsList.map((test, idx) => renderTestCard(test, idx))}
              </div>
            </div>
          )}
        </div>
      )}

      <StudyAceFooterCard siteName={siteName} logoUrl={logoUrl} />

      {/* ================================================================= */}
      {/* FULL-SCREEN INTERACTIVE BILINGUAL CBT TEST PAPER MODAL            */}
      {/* ================================================================= */}
      <AnimatePresence>
        {activePaperTest && (
          <motion.div
            ref={paperContainerRef}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className={`fixed inset-0 z-[70] flex flex-col ${
              theme === 'dark' ? 'bg-[#050a14] text-white' : 'bg-[#edf4fb] text-slate-950'
            }`}
          >
            {/* Slim Aurora Theme-Synced Exam Bar */}
            <div
              className={`h-[48px] px-3 sm:px-4 border-b flex items-center justify-between gap-2 shrink-0 backdrop-blur-xl ${
                theme === 'dark'
                  ? 'bg-[#071122]/85 border-sky-300/15'
                  : 'bg-white/80 border-sky-900/10'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    if (document.fullscreenElement) {
                      void document.exitFullscreen().catch(() => {});
                    }
                    setActivePaperTest(null);
                  }}
                  aria-label="Exit test paper"
                  className="sa-bevel-btn w-8 h-8 rounded-[9px] text-slate-800 dark:text-white flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4 stroke-[2.3]" />
                </button>
                <div className="min-w-0">
                  <p className="font-display text-[13px] sm:text-[14px] font-bold text-slate-950 dark:text-white truncate">
                    {activePaperTest.title}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                    {activePaperTest.totalQuestions > 0 ? `${activePaperTest.totalQuestions} Qs · ` : ''}
                    {activePaperTest.durationMinutes} min · {activePaperTest.maxMarks} Marks
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setPaperInvert((v) => !v);
                  }}
                  title={paperInvert ? 'Normal Question Paper' : 'Dark Paper Eye-Care Mode'}
                  className={`h-8 px-2.5 rounded-[8px] text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    paperInvert
                      ? 'sa-btn-gold'
                      : 'sa-bevel-btn text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {paperInvert ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline">{paperInvert ? 'Light Paper' : 'Dark Paper'}</span>
                </button>

                {activePaperTest.attachmentPdfId && (
                  <button
                    type="button"
                    onClick={() =>
                      handleViewPdf(
                        activePaperTest.attachmentPdfId!,
                        activePaperTest.attachmentPdfName ||
                          `${activePaperTest.folderName} Syllabus.pdf`,
                        activePaperTest.folderName,
                      )
                    }
                    title="Open Syllabus PDF"
                    className="h-8 px-2.5 sm:px-3 rounded-[8px] sa-bevel-btn text-[#0284c7] dark:text-[#38bdf8] text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Syllabus</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handlePrintPaper}
                  title="Print or Save Test Paper as PDF"
                  className="h-8 px-2.5 rounded-[8px] sa-bevel-btn text-slate-700 dark:text-slate-200 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">PDF</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadPaperHtml(activePaperTest)}
                  title="Download Offline CBT Paper (.html)"
                  className="h-8 px-2.5 rounded-[8px] sa-bevel-btn text-slate-700 dark:text-slate-200 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Offline</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleTogglePaperFullscreen()}
                  aria-label="Toggle fullscreen"
                  className="w-8 h-8 rounded-[8px] sa-bevel-btn text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
                >
                  {paperFullscreen ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Interactive CBT Iframe Container */}
            <div
              className={`relative flex-1 w-full overflow-hidden ${
                theme === 'dark' ? 'bg-[#050a14]' : 'bg-[#edf4fb]'
              }`}
            >
              {!paperFrameLoaded && (
                <div
                  className={`absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-6 text-center ${
                    theme === 'dark' ? 'bg-[#050a14]' : 'bg-[#edf4fb]'
                  }`}
                >
                  <div className="w-11 h-11 rounded-[12px] sa-bevel-tile flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <p className="font-display text-[15px] font-bold text-slate-950 dark:text-white">
                    Opening Bilingual CBT Paper...
                  </p>
                  <div className="w-44 h-1.5 rounded-full overflow-hidden bg-slate-200 dark:bg-sky-950/60">
                    <div className="h-full w-2/3 rounded-full bg-[#0284c7] dark:bg-[#38bdf8]" />
                  </div>
                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    Study Ace Theme · Hindi / English · OMR Palette
                  </p>
                </div>
              )}

              <iframe
                ref={paperIframeRef}
                key={activePaperTest.id}
                src={buildPaperUrl(
                  activePaperTest.id,
                  activePaperTest.title,
                  false,
                  paperInitialTheme,
                  false,
                )}
                title={activePaperTest.title}
                onLoad={() => setPaperFrameLoaded(true)}
                className={`w-full h-full border-0 transition-opacity duration-200 ${
                  paperFrameLoaded ? 'opacity-100' : 'opacity-0'
                } ${theme === 'dark' ? 'bg-[#000000]' : 'bg-[#F6F7F9]'}`}
                allow="fullscreen"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
