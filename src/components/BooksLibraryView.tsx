import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Download,
  Eye,
  FileText,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Printer,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  makeBookChapterOfflineId,
  startInAppBookDownload,
  useBookDownloads,
} from '../utils/bookDownloadManager';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import { fetchApiJson, prefetchApiJson } from '../utils/apiClient';
import { getOfflinePdf } from '../utils/offlineVault';
import { SA_EASE, StudyAceFooterCard } from './StudyAceUi';

// Lazy-load PDF.js only when a chapter PDF reader actually opens (saves ~3MB on /books browse!)
type PdfJsModule = typeof import('pdfjs-dist');
let pdfJsPromise: Promise<PdfJsModule> | null = null;
function loadBooksPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import('pdfjs-dist').then((mod) => {
      if (typeof window !== 'undefined') {
        mod.GlobalWorkerOptions.workerSrc = `${window.location.origin}/pdfjs/pdf.worker.min.mjs`;
      }
      return mod;
    });
  }
  return pdfJsPromise;
}

export interface BookCatalogItem {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  subjects: string[];
  classes: string[];
  exams: string[];
  language: string;
  isPaid: boolean;
  edition: string;
}

export interface BookChapterItem {
  id: string;
  title: string;
  order: number;
  chapterNumber: number;
  subjectName: string;
  kind: 'pdf' | 'epub' | 'direct-pdf';
  totalPages: number;
  encryptedQuery: string | null;
  epubZipUrl: string | null;
  directPdfUrl: string | null;
  entryFilePath: string | null;
}

export interface BookDetailPayload {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  edition: string;
  size: string;
  displayClass: string;
  bookType: string;
  language: string;
  boards: string[];
  exams: string[];
  classes: string[];
  subjects: string[];
  descriptionHtml: string;
  chapters: BookChapterItem[];
}

interface BooksCatalogPayload {
  syncedAt: number;
  totalBooks: number;
  exams: string[];
  classes: string[];
  subjects: string[];
  books: BookCatalogItem[];
}

interface BooksLibraryViewProps {
  siteName: string;
  logoUrl?: string;
  theme: 'dark' | 'light';
  onOpenPdfUrl?: (title: string, url: string, subtitle?: string, offlineBlob?: Blob | null, offlineId?: string) => void;
  onOpenOfflineHtml?: (title: string, subtitle: string, htmlBlob: Blob) => void;
  onOpenDownloads?: () => void;
  onNotify: (kind: 'loading' | 'success' | 'error', msg: string) => void;
}

const BOOKS_CACHE_KEY = 'studyace_books_catalog_v1';
const BOOKSHELF_KEY = 'studyace_bookshelf_ids_v1';
const PAGE_STEP = 36;

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota error
  }
}

function formatClassBadge(classes: string[]): string {
  if (!classes || classes.length === 0) return '';
  if (classes.length === 1) return `Class ${classes[0]}`;
  return `Class ${classes.slice(0, 2).join(', ')}${classes.length > 2 ? '+' : ''}`;
}

// =========================================================================
// STREAMING SINGLE-PAGE PDF CANVAS (Loads each chapter page lazily on scroll)
// =========================================================================
const MAX_BOOK_CANVAS_PIXELS = 2_400_000;
const prefetchedPageKeys = new Set<string>();

interface StreamingPdfPageProps {
  assetRef: string;
  pageNumber: number;
  totalPages: number;
  containerWidth: number;
  zoom: number;
  nightMode: boolean;
  onVisible: (p: number) => void;
}

const StreamingPdfPage = memo(function StreamingPdfPage({
  assetRef,
  pageNumber,
  totalPages,
  containerWidth,
  zoom,
  nightMode,
  onVisible,
}: StreamingPdfPageProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inView, setInView] = useState(pageNumber <= 3);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [aspectRatio, setAspectRatio] = useState(1.38);
  const [retryNonce, setRetryNonce] = useState(0);
  const renderedZoomRef = useRef<string>('');

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            setInView(true);
            if (e.intersectionRatio >= 0.25) onVisible(pageNumber);
          }
        }
      },
      { rootMargin: '900px 0px', threshold: [0.01, 0.25] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [pageNumber, onVisible]);

  // Warm next 2 pages into HTTP + server RAM cache as soon as this page enters view
  useEffect(() => {
    if (!inView) return;
    for (const nextP of [pageNumber + 1, pageNumber + 2]) {
      if (nextP > totalPages) continue;
      const pfKey = `${assetRef}:${nextP}`;
      if (prefetchedPageKeys.has(pfKey)) continue;
      prefetchedPageKeys.add(pfKey);
      void fetch(`/api/books/page?assetRef=${encodeURIComponent(assetRef)}&page=${nextP}`, {
        credentials: 'same-origin',
      }).catch(() => {
        prefetchedPageKeys.delete(pfKey);
      });
    }
  }, [inView, assetRef, pageNumber, totalPages]);

  useEffect(() => {
    if (!inView) return;
    const renderKey = `${assetRef}:${pageNumber}:${Math.round(containerWidth)}:${zoom.toFixed(2)}:${retryNonce}`;
    if (renderedZoomRef.current === renderKey) return;

    let cancelled = false;
    let loadingTask: { promise: Promise<any>; destroy: () => Promise<void> } | null = null;

    setStatus('loading');

    const renderPageBytes = async (bytes: Uint8Array, useWasm: boolean, dprCap: number) => {
      const pdfjsLib = await loadBooksPdfJs();
      if (cancelled) return;
      const assetOrigin = typeof window !== 'undefined' ? window.location.origin : '';
      loadingTask = pdfjsLib.getDocument({
        data: bytes.slice(),
        cMapUrl: `${assetOrigin}/pdfjs/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${assetOrigin}/pdfjs/standard_fonts/`,
        wasmUrl: `${assetOrigin}/pdfjs/wasm/`,
        iccUrl: `${assetOrigin}/pdfjs/iccs/`,
        useWasm,
        useSystemFonts: true,
        disableFontFace: false,
      });
      const doc = await loadingTask.promise;
      if (cancelled) {
        void loadingTask.destroy();
        return;
      }
      const page = await doc.getPage(1);
      if (cancelled) {
        void loadingTask.destroy();
        return;
      }

      const baseVp = page.getViewport({ scale: 1 });
      const targetCssW = Math.max(260, Math.min(1200, Math.floor((containerWidth - 24) * zoom)));
      const scale = targetCssW / Math.max(1, baseVp.width);
      const cssVp = page.getViewport({ scale });
      if (!cancelled && baseVp.width > 0) {
        setAspectRatio(baseVp.height / baseVp.width);
      }

      const rawDpr = Math.min(window.devicePixelRatio || 1, dprCap);
      const areaAtRawDpr = cssVp.width * cssVp.height * rawDpr * rawDpr;
      const safeDpr =
        areaAtRawDpr > MAX_BOOK_CANVAS_PIXELS
          ? Math.max(1, Math.sqrt(MAX_BOOK_CANVAS_PIXELS / Math.max(1, cssVp.width * cssVp.height)))
          : rawDpr;

      const canvas = canvasRef.current;
      if (!canvas || cancelled) {
        void loadingTask.destroy();
        return;
      }
      canvas.width = Math.max(1, Math.floor(cssVp.width * safeDpr));
      canvas.height = Math.max(1, Math.floor(cssVp.height * safeDpr));
      canvas.style.width = `${Math.floor(cssVp.width)}px`;
      canvas.style.height = `${Math.floor(cssVp.height)}px`;

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        void loadingTask.destroy();
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        canvas,
        viewport: page.getViewport({ scale: scale * safeDpr }),
      }).promise;

      void loadingTask.destroy();
    };

    (async () => {
      try {
        const resp = await fetch(
          `/api/books/page?assetRef=${encodeURIComponent(assetRef)}&page=${pageNumber}`,
          { credentials: 'same-origin' },
        );
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bytes = new Uint8Array(await resp.arrayBuffer());
        if (cancelled) return;

        try {
          await renderPageBytes(bytes, true, 1.85);
        } catch {
          if (cancelled) return;
          // Instant automatic JS-only 1x DPR fallback for constrained mobile GPUs or WASM blockers
          await renderPageBytes(bytes, false, 1);
        }

        if (!cancelled) {
          renderedZoomRef.current = renderKey;
          setStatus('ready');
        }
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      try {
        void loadingTask?.destroy();
      } catch {
        // ignore
      }
    };
  }, [assetRef, pageNumber, inView, containerWidth, zoom, retryNonce]);

  const targetW = Math.max(260, Math.min(1200, Math.floor((containerWidth - 24) * zoom)));
  const estH = Math.round(targetW * aspectRatio);

  return (
    <div
      ref={wrapRef}
      data-book-page={pageNumber}
      style={{ width: `${targetW}px`, minHeight: `${estH}px` }}
      className="relative mx-auto rounded-[10px] overflow-hidden border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0D0E12] shadow-md shrink-0 flex items-center justify-center"
    >
      <canvas
        ref={canvasRef}
        className={`block transition-[opacity,filter] duration-200 ${
          status === 'ready' ? 'opacity-100' : 'opacity-0'
        } ${nightMode ? 'invert-[0.92] hue-rotate-180 contrast-[0.95]' : ''}`}
      />
      {status !== 'ready' && status !== 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-50 dark:bg-[#050a14] text-slate-500 dark:text-slate-400 text-xs font-mono">
          <Loader2 className="w-4 h-4 animate-spin text-[#0284c7] dark:text-[#38bdf8]" />
          <span className="tabular-nums">Page {pageNumber}</span>
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-50 dark:bg-[#09090D] text-slate-700 dark:text-zinc-300 text-xs px-4 text-center">
          <span>Page {pageNumber} failed to load</span>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="h-8 px-3 rounded-[8px] sa-btn-gold text-[12px] font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}
      <span className="pointer-events-none absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-[10.5px] font-mono font-semibold text-zinc-200 tabular-nums">
        {pageNumber}
      </span>
    </div>
  );
});

// =========================================================================
// MAIN BOOKS LIBRARY VIEW (/books)
// =========================================================================
export function BooksLibraryView({
  siteName,
  logoUrl,
  theme,
  onOpenPdfUrl,
  onOpenOfflineHtml,
  onOpenDownloads,
  onNotify,
}: BooksLibraryViewProps) {
  const activeBookDownloadJobs = useBookDownloads();
  const [catalog, setCatalog] = useState<BooksCatalogPayload | null>(() =>
    readStorage<BooksCatalogPayload | null>(BOOKS_CACHE_KEY, null),
  );
  const [loading, setLoading] = useState(!catalog);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeExamTab, setActiveExamTab] = useState<string>('all');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);

  const [bookshelfIds, setBookshelfIds] = useState<string[]>(() =>
    readStorage<string[]>(BOOKSHELF_KEY, []),
  );

  // Selected Book Detail state
  const [selectedBook, setSelectedBook] = useState<BookCatalogItem | null>(null);
  const [bookDetail, setBookDetail] = useState<BookDetailPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Chapter PDF Download Progress state
  const [downloadingChapterId, setDownloadingChapterId] = useState<string | null>(null);

  // Active Streaming PDF Reader Modal state
  const [activePdfChapter, setActivePdfChapter] = useState<{
    bookTitle: string;
    chapter: BookChapterItem;
    totalPages: number;
  } | null>(null);
  const [pdfZoom, setPdfZoom] = useState(1);
  const [pdfNightMode, setPdfNightMode] = useState(false);
  const [pdfCurrentPage, setPdfCurrentPage] = useState(1);
  const [pdfFullscreen, setPdfFullscreen] = useState(false);
  const [pdfContainerWidth, setPdfContainerWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(300, Math.min(1040, window.innerWidth)) : 800,
  );
  const pdfScrollRef = useRef<HTMLDivElement | null>(null);
  const pdfModalRef = useRef<HTMLDivElement | null>(null);

  // Active NCERT EPUB Reader Modal state
  const [activeEpubChapter, setActiveEpubChapter] = useState<{
    bookTitle: string;
    chapter: BookChapterItem;
    initialTheme: 'dark' | 'light';
  } | null>(null);
  const [epubLoaded, setEpubLoaded] = useState(false);
  const epubIframeRef = useRef<HTMLIFrameElement | null>(null);

  const loadCatalog = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      else if (!catalog) setLoading(true);
      setError(null);
      try {
        const { ok, status, data: json } = await fetchApiJson<
          { success?: boolean; error?: string } & Partial<BooksCatalogPayload>
        >(`/api/books/catalog${force ? '?refresh=1' : ''}`);
        if (!ok || !json?.success || !Array.isArray(json.books)) {
          throw new Error(json?.error || `Failed to load books (${status})`);
        }
        const payload: BooksCatalogPayload = {
          syncedAt: json.syncedAt || Date.now(),
          totalBooks: json.totalBooks ?? json.books.length,
          exams: json.exams || [],
          classes: json.classes || [],
          subjects: json.subjects || [],
          books: json.books,
        };
        setCatalog(payload);
        writeStorage(BOOKS_CACHE_KEY, payload);
        if (force) {
          hapticSuccess();
          onNotify('success', `Synced ${payload.totalBooks} digital books`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load books library';
        setError(msg);
        if (force) onNotify('error', msg);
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

  useEffect(() => {
    setVisibleCount(PAGE_STEP);
  }, [activeExamTab, classFilter, subjectFilter, searchQuery]);

  // Measure PDF reader viewport width
  useEffect(() => {
    if (!activePdfChapter) return;
    const measure = () => {
      const el = pdfScrollRef.current;
      if (el) setPdfContainerWidth(Math.max(300, Math.min(1040, el.clientWidth)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activePdfChapter]);

  // Sync live theme to EPUB iframe without reload
  useEffect(() => {
    if (!activeEpubChapter || !epubLoaded) return;
    try {
      epubIframeRef.current?.contentWindow?.postMessage(
        { type: 'studyace-theme', theme },
        window.location.origin,
      );
    } catch {
      // ignore
    }
  }, [theme, activeEpubChapter, epubLoaded]);

  // Escape key closes open reader modals
  useEffect(() => {
    if (!activePdfChapter && !activeEpubChapter) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) {
        setActivePdfChapter(null);
        setActiveEpubChapter(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activePdfChapter, activeEpubChapter]);

  const bookshelfSet = useMemo(() => new Set(bookshelfIds), [bookshelfIds]);

  const toggleBookshelf = useCallback((bookId: string) => {
    hapticTap();
    setBookshelfIds((prev) => {
      const exists = prev.includes(bookId);
      const next = exists ? prev.filter((id) => id !== bookId) : [bookId, ...prev];
      writeStorage(BOOKSHELF_KEY, next);
      return next;
    });
  }, []);

  const openBook = useCallback(async (book: BookCatalogItem) => {
    hapticBounce();
    setSelectedBook(book);
    setBookDetail(null);
    setDetailError(null);
    setLoadingDetail(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    let lastErr: unknown = null;
    try {
      const detailUrl = `/api/books/detail/${encodeURIComponent(book.id)}`;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const { ok, data: json } = await fetchApiJson<{
            success?: boolean;
            data?: BookDetailPayload;
            error?: string;
          }>(attempt > 0 ? `${detailUrl}?_cb=${Date.now()}` : detailUrl);
          if (!ok || !json?.success || !json.data) {
            throw new Error(json?.error || 'Could not load chapters for this book');
          }
          setBookDetail(json.data);
          return;
        } catch (err) {
          lastErr = err;
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        }
      }
      setDetailError(lastErr instanceof Error ? lastErr.message : 'Unable to load book chapters');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const openChapterReader = useCallback(
    async (bookTitle: string, chapter: BookChapterItem) => {
      hapticBounce();
      const activeBookId = bookDetail?.id || selectedBook?.id || 'book';

      // 1. Instant 0ms open if this chapter is ALREADY saved in App Offline Downloads!
      try {
        const offlineId = makeBookChapterOfflineId(activeBookId, chapter, bookTitle);
        const saved = await getOfflinePdf(offlineId);
        if (saved?.pdfBlob) {
          if (saved.mimeType === 'text/html' && onOpenOfflineHtml) {
            onOpenOfflineHtml(saved.title, saved.subtitle || bookTitle, saved.pdfBlob);
            return;
          }
          if (saved.mimeType !== 'text/html' && onOpenPdfUrl) {
            onOpenPdfUrl(saved.title, saved.url, saved.subtitle || bookTitle, saved.pdfBlob, saved.id);
            return;
          }
        }
      } catch {
        // fall through to online stream
      }

      if (chapter.kind === 'direct-pdf' && chapter.directPdfUrl) {
        const proxyUrl = `/api/books/direct-pdf?url=${encodeURIComponent(chapter.directPdfUrl)}&title=${encodeURIComponent(`${bookTitle} - ${chapter.title}`)}`;
        if (onOpenPdfUrl) {
          onOpenPdfUrl(chapter.title, proxyUrl, bookTitle);
        } else {
          window.open(proxyUrl, '_blank', 'noopener,noreferrer');
        }
        return;
      }
      if (chapter.kind === 'epub' && chapter.epubZipUrl) {
        setEpubLoaded(false);
        setActiveEpubChapter({
          bookTitle,
          chapter,
          initialTheme: theme,
        });
        return;
      }
      if (chapter.kind === 'pdf' && chapter.encryptedQuery) {
        let total = chapter.totalPages;
        if (!total || total <= 0) {
          onNotify('loading', `Opening ${chapter.title}...`);
          try {
            const r = await fetch(
              `/api/books/page-count?assetRef=${encodeURIComponent(chapter.encryptedQuery)}`,
              { credentials: 'same-origin' },
            );
            const j = (await r.json()) as { success?: boolean; pages?: number };
            total = j.pages || 1;
          } catch {
            total = 1;
          }
        }
        setPdfZoom(1);
        setPdfCurrentPage(1);
        setPdfNightMode(theme === 'dark');
        setActivePdfChapter({
          bookTitle,
          chapter,
          totalPages: Math.max(1, total),
        });
      } else {
        onNotify('error', 'Chapter file is not available yet.');
      }
    },
    [bookDetail?.id, onNotify, onOpenOfflineHtml, onOpenPdfUrl, selectedBook?.id, theme],
  );

  const downloadChapter = useCallback(
    async (bookTitle: string, chapter: BookChapterItem) => {
      hapticBounce();
      const activeBookId = bookDetail?.id || selectedBook?.id || 'book';
      const cover = bookDetail?.coverUrl || selectedBook?.coverUrl || '';
      setDownloadingChapterId(chapter.id);
      startInAppBookDownload({
        bookId: activeBookId,
        bookTitle,
        coverUrl: cover,
        theme,
        mode: 'chapter',
        chapters: [chapter],
        onQuotaExceeded: (err) => {
          onNotify('error', err.message);
        },
      });
      setActivePdfChapter(null);
      setActiveEpubChapter(null);
      hapticSuccess();
      onNotify('loading', `Downloading ${chapter.title} to App...`);
      setDownloadingChapterId(null);
      onOpenDownloads?.();
    },
    [bookDetail?.coverUrl, bookDetail?.id, onNotify, onOpenDownloads, selectedBook?.coverUrl, selectedBook?.id, theme],
  );

  const downloadFullBook = useCallback(() => {
    if (!bookDetail || bookDetail.chapters.length === 0) return;
    hapticBounce();
    startInAppBookDownload({
      bookId: bookDetail.id,
      bookTitle: bookDetail.title,
      coverUrl: bookDetail.coverUrl || selectedBook?.coverUrl || '',
      theme,
      mode: 'full-book',
      chapters: bookDetail.chapters,
      onQuotaExceeded: (err) => {
        onNotify('error', err.message);
      },
    });
    hapticSuccess();
    onNotify('loading', `Downloading ${bookDetail.title} (${bookDetail.chapters.length} chapters)...`);
    onOpenDownloads?.();
  }, [bookDetail, onNotify, onOpenDownloads, selectedBook?.coverUrl, theme]);

  const books = catalog?.books || [];
  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return books.filter((b) => {
      if (activeExamTab === 'bookshelf') {
        if (!bookshelfSet.has(b.id)) return false;
      } else if (activeExamTab !== 'all') {
        if (!b.exams.includes(activeExamTab)) return false;
      }
      if (classFilter !== 'all' && !b.classes.includes(classFilter)) return false;
      if (subjectFilter !== 'all' && !b.subjects.includes(subjectFilter)) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.subjects.some((s) => s.toLowerCase().includes(q)) ||
        b.exams.some((e) => e.toLowerCase().includes(q)) ||
        b.classes.some((c) => `class ${c}`.includes(q) || c.toLowerCase().includes(q))
      );
    });
  }, [books, activeExamTab, classFilter, subjectFilter, searchQuery, bookshelfSet]);

  const examTabs = useMemo(() => {
    const ordered = ['NEET', 'IIT-JEE', 'Boards / School', 'UPSC'];
    const present = new Set(catalog?.exams || []);
    const list: Array<{ id: string; label: string }> = [{ id: 'all', label: 'All Books' }];
    for (const ex of ordered) {
      if (present.has(ex)) list.push({ id: ex, label: ex === 'Boards / School' ? 'Boards' : ex });
    }
    list.push({ id: 'bookshelf', label: `Bookshelf (${bookshelfIds.length})` });
    return list;
  }, [catalog?.exams, bookshelfIds.length]);

  const handleTogglePdfFullscreen = useCallback(async () => {
    hapticTap();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        setPdfFullscreen(false);
      } else if (pdfModalRef.current?.requestFullscreen) {
        await pdfModalRef.current.requestFullscreen();
        setPdfFullscreen(true);
      }
    } catch {
      // ignore unsupported fullscreen
    }
  }, []);

  return (
    <motion.div
      key="books_library_view"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: SA_EASE }}
      className="flex flex-col gap-4"
    >
      <AnimatePresence mode="wait">
        {selectedBook ? (
          /* ================================================================= */
          /* BOOK DETAIL & CHAPTERS VIEW                                       */
          /* ================================================================= */
          <motion.div
            key={`book_detail_${selectedBook.id}`}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.24, ease: SA_EASE }}
            className="flex flex-col gap-4"
          >
            {/* Back to Books Library */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setSelectedBook(null);
                  setBookDetail(null);
                }}
                className="h-[38px] px-3.5 rounded-[10px] sa-bevel-btn text-[12.5px] font-bold text-slate-800 dark:text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 text-[#0284c7] dark:text-[#38bdf8]" />
                <span>All Books</span>
              </button>

              <button
                type="button"
                onClick={() => toggleBookshelf(selectedBook.id)}
                className={`h-[38px] px-3.5 rounded-[10px] text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  bookshelfSet.has(selectedBook.id)
                    ? 'sa-btn-gold'
                    : 'sa-bevel-btn text-slate-800 dark:text-white'
                }`}
              >
                <Bookmark
                  className={`w-3.5 h-3.5 ${bookshelfSet.has(selectedBook.id) ? 'fill-current' : ''}`}
                />
                <span>{bookshelfSet.has(selectedBook.id) ? 'In Bookshelf' : 'Save Book'}</span>
              </button>
            </div>

            {/* Hero Book Banner & Metadata Card */}
            <div className="sa-bevel-card rounded-[15px] p-4 sm:p-5 flex flex-col sm:flex-row gap-4 items-center sm:items-start">
              <div className="w-[140px] sm:w-[160px] aspect-[3/4] rounded-[11px] overflow-hidden shrink-0 bg-slate-100/80 dark:bg-[#071122]/85 border border-slate-200/80 dark:border-sky-300/15 relative">
                {selectedBook.coverUrl ? (
                  <img
                    src={selectedBook.coverUrl}
                    alt={selectedBook.title}
                    className="w-full h-full object-contain object-center"
                    loading="eager"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-slate-100/80 dark:bg-[#071122]/80">
                    <BookOpen className="w-9 h-9 text-[#0284c7] dark:text-[#38bdf8] mb-2" />
                    <span className="text-[12px] font-bold text-slate-900 dark:text-white line-clamp-3">
                      {selectedBook.title}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-0 text-center sm:text-left flex flex-col gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#0284c7] dark:text-[#38bdf8]">
                  {bookDetail?.bookType || 'Digital Book'}
                  {bookDetail?.edition ? ` · ${bookDetail.edition}` : ''}
                </p>
                <h1 className="font-display text-[19px] sm:text-[22px] font-extrabold text-slate-950 dark:text-white tracking-tight leading-tight">
                  {bookDetail?.title || selectedBook.title}
                </h1>
                <p className="text-[13px] font-semibold text-slate-600 dark:text-slate-300">
                  By {bookDetail?.author || selectedBook.author}
                </p>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {[
                    formatClassBadge(selectedBook.classes),
                    selectedBook.subjects.join(', '),
                    selectedBook.exams.slice(0, 3).join(', '),
                    bookDetail?.chapters ? `${bookDetail.chapters.length} Chapters` : '',
                    selectedBook.language,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>

                {bookDetail?.descriptionHtml && (
                  <p className="text-[12.5px] text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-3 mt-0.5">
                    {bookDetail.descriptionHtml}
                  </p>
                )}

                {bookDetail && bookDetail.chapters.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void openChapterReader(bookDetail.title, bookDetail.chapters[0])
                      }
                      className="h-[38px] px-4 rounded-[10px] sa-btn-gold text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Start Reading Chapter 1</span>
                    </button>
                    <button
                      type="button"
                      onClick={downloadFullBook}
                      className="h-[38px] px-4 rounded-[10px] sa-bevel-btn text-slate-900 dark:text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {activeBookDownloadJobs.some(
                        (j) =>
                          j.bookId === bookDetail.id &&
                          j.mode === 'full-book' &&
                          (j.status === 'downloading' || j.status === 'saving'),
                      ) ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0284c7] dark:text-[#38bdf8]" />
                          <span>Downloading in App...</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                          <span>Download Full Book ({bookDetail.chapters.length} Ch)</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Chapters Section */}
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="font-display text-[16px] font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#0284c7] dark:text-[#38bdf8]" />
                  <span>
                    Chapters {bookDetail ? `(${bookDetail.chapters.length})` : ''}
                  </span>
                </h2>
                <span className="text-[12px] text-slate-500 dark:text-slate-400">
                  Read Online · Full Downloadable
                </span>
              </div>

              {loadingDetail && (
                <div className="flex flex-col gap-2.5">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div
                      key={i}
                      className="sa-bevel-card rounded-[14px] p-4 h-[76px] flex items-center gap-3.5"
                    >
                      <div className="w-10 h-10 rounded-[10px] sa-skeleton-block shrink-0" />
                      <div className="flex-1 flex flex-col gap-2">
                        <div className="h-3.5 w-2/3 rounded-[6px] sa-skeleton-block" />
                        <div className="h-3 w-1/3 rounded-[6px] sa-skeleton-block" />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {detailError && !loadingDetail && (
                <div className="sa-bevel-card rounded-[16px] p-8 text-center flex flex-col items-center gap-2.5">
                  <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                    Could not load chapters
                  </p>
                  <p className="text-[13px] text-slate-500 dark:text-zinc-400">{detailError}</p>
                  <button
                    type="button"
                    onClick={() => void openBook(selectedBook)}
                    className="h-[42px] px-5 rounded-[12px] sa-btn-gold text-[13px] font-extrabold cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              {bookDetail && !loadingDetail && bookDetail.chapters.length === 0 && (
                <div className="sa-bevel-card rounded-[16px] p-8 text-center">
                  <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                    No chapters available yet for this book
                  </p>
                </div>
              )}

              {bookDetail && bookDetail.chapters.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {bookDetail.chapters.map((ch, idx) => {
                    const isDownloading = downloadingChapterId === ch.id;
                    const meta: string[] = [];
                    if (ch.totalPages > 0) meta.push(`${ch.totalPages} Pages`);
                    meta.push(ch.kind === 'epub' ? 'Interactive Chapter' : 'HD PDF');
                    if (ch.subjectName) meta.push(ch.subjectName);

                    return (
                      <div
                        key={ch.id}
                        className="sa-bevel-card rounded-[12px] p-3.5 flex flex-col gap-2.5 hover:border-sky-400/50 transition-colors"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span className="w-9 h-9 rounded-[10px] sa-bevel-tile flex items-center justify-center shrink-0 font-display text-[12.5px] font-extrabold text-[#0284c7] dark:text-[#38bdf8] tabular-nums">
                            {String(ch.chapterNumber || idx + 1).padStart(2, '0')}
                          </span>
                          <div className="min-w-0 flex-1">
                            <h3 className="font-display text-[14px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2">
                              {ch.title}
                            </h3>
                            <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {meta.join(' · ')}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openChapterReader(bookDetail.title, ch)}
                            className="flex-1 h-[38px] px-3.5 rounded-[10px] sa-btn-gold text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5 shrink-0" />
                            <span>Read Chapter</span>
                          </button>

                          <button
                            type="button"
                            disabled={isDownloading}
                            onClick={() => void downloadChapter(bookDetail.title, ch)}
                            className="h-[38px] px-3.5 rounded-[10px] sa-bevel-btn text-[12px] font-bold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                          >
                            {isDownloading ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0284c7] dark:text-[#38bdf8]" />
                                <span>Building PDF...</span>
                              </>
                            ) : (
                              <>
                                <Download className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                                <span>{ch.kind === 'epub' ? 'Download' : 'Download PDF'}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        ) : (
          /* ================================================================= */
          /* BOOKS CATALOG EXPLORE GRID                                        */
          /* ================================================================= */
          <motion.div
            key="books_catalog_grid"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.22, ease: SA_EASE }}
            className="flex flex-col gap-3.5"
          >
            {/* Header & Filter Card */}
            <div className="sa-bevel-card rounded-[15px] p-3.5 sm:p-4 flex flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h1 className="font-display text-[19px] sm:text-[21px] font-extrabold text-slate-950 dark:text-white tracking-tight leading-tight">
                    Digital Books Library
                  </h1>
                  <p className="mt-0.5 text-[12px] text-slate-600 dark:text-slate-400 tabular-nums">
                    {catalog
                      ? `${catalog.totalBooks} Full Downloadable Books · NCERT, MR Sir Med Easy, JEE & NEET Modules`
                      : 'Loading digital books library...'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    void loadCatalog(true);
                  }}
                  disabled={refreshing}
                  aria-label="Sync books"
                  className="w-9 h-9 rounded-[10px] sa-bevel-btn text-slate-700 dark:text-[#38bdf8] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {/* Single-Line Interactive Exam Switcher */}
              <div className="rounded-[11px] p-1 bg-white/65 dark:bg-white/[0.06] backdrop-blur-xl border border-white/80 dark:border-sky-300/15 flex items-center gap-1 overflow-x-auto no-scrollbar">
                {examTabs.map((tab) => {
                  const active = activeExamTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setActiveExamTab(tab.id);
                      }}
                      className={`h-[32px] px-3 rounded-[8px] text-[12.5px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#0284c7] text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {/* Search + Compact Class & Subject Selectors */}
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <span className="w-6 h-6 rounded-[7px] sa-bevel-badge flex items-center justify-center absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#0284c7] dark:text-[#38bdf8]">
                    <Search className="w-3.5 h-3.5" />
                  </span>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search Physics, Med Easy, NCERT, MR Sir, JEE..."
                    className="w-full h-[40px] pl-10 pr-9 rounded-[11px] sr-surface focus:border-[#0284c7] text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear book search"
                      className="sa-bevel-icon-btn absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={classFilter}
                    onChange={(e) => setClassFilter(e.target.value)}
                    aria-label="Filter by class"
                    className="flex-1 sm:w-[130px] h-[40px] px-2.5 rounded-[11px] sr-surface text-[12.5px] font-semibold text-slate-900 dark:text-white outline-none cursor-pointer"
                  >
                    <option value="all">All Classes</option>
                    {(catalog?.classes || []).map((cls) => (
                      <option key={cls} value={cls}>
                        Class {cls}
                      </option>
                    ))}
                  </select>

                  <select
                    value={subjectFilter}
                    onChange={(e) => setSubjectFilter(e.target.value)}
                    aria-label="Filter by subject"
                    className="flex-1 sm:w-[145px] h-[40px] px-2.5 rounded-[11px] sr-surface text-[12.5px] font-semibold text-slate-900 dark:text-white outline-none cursor-pointer"
                  >
                    <option value="all">All Subjects</option>
                    {(catalog?.subjects || []).map((sub) => (
                      <option key={sub} value={sub}>
                        {sub}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Loading Skeleton Grid — Static Flat Rectangles */}
            {loading && !catalog && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div
                    key={i}
                    className="sa-bevel-card rounded-[14px] overflow-hidden"
                  >
                    <div className="aspect-[3/4] sa-skeleton-block" />
                    <div className="p-3 flex flex-col gap-2">
                      <div className="h-3.5 w-4/5 rounded-[6px] sa-skeleton-block" />
                      <div className="h-3 w-1/2 rounded-[6px] sa-skeleton-block" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Error State */}
            {error && !catalog && !loading && (
              <div className="sa-bevel-card rounded-[18px] p-8 text-center flex flex-col items-center gap-3">
                <p className="font-display text-[16px] font-bold text-slate-900 dark:text-white">
                  Could not load books library
                </p>
                <p className="text-[13px] text-slate-500 dark:text-zinc-400">{error}</p>
                <button
                  type="button"
                  onClick={() => void loadCatalog(true)}
                  className="h-[44px] px-5 rounded-[12px] sa-btn-gold text-[13px] font-extrabold cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Books Grid with Official Cover Banners */}
            {catalog && (
              <>
                <div className="flex items-center justify-between px-1">
                  <p className="text-[12px] font-semibold text-slate-500 dark:text-zinc-400 tabular-nums">
                    Showing {Math.min(visibleCount, filteredBooks.length)} of {filteredBooks.length}{' '}
                    books
                  </p>
                  {(activeExamTab !== 'all' ||
                    classFilter !== 'all' ||
                    subjectFilter !== 'all' ||
                    searchQuery.trim()) && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveExamTab('all');
                        setClassFilter('all');
                        setSubjectFilter('all');
                        setSearchQuery('');
                      }}
                      className="text-[12px] font-bold text-[#0284c7] dark:text-[#38bdf8] cursor-pointer"
                    >
                      Reset Filters
                    </button>
                  )}
                </div>

                {filteredBooks.length === 0 ? (
                  <div className="sa-bevel-card rounded-[14px] p-8 text-center flex flex-col items-center gap-2">
                    <BookOpen className="w-7 h-7 text-[#0284c7] dark:text-[#38bdf8]" />
                    <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                      {activeExamTab === 'bookshelf'
                        ? 'Your bookshelf is empty'
                        : 'No matching books found'}
                    </p>
                    <p className="text-[12.5px] text-slate-500 dark:text-slate-400 max-w-xs">
                      {activeExamTab === 'bookshelf'
                        ? 'Tap the bookmark icon on any book cover to save it here.'
                        : 'Try clearing a filter or searching by subject or author.'}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {filteredBooks.slice(0, visibleCount).map((book) => {
                      const saved = bookshelfSet.has(book.id);
                      const metaLine = [
                        book.author,
                        formatClassBadge(book.classes),
                        book.subjects[0],
                      ]
                        .filter(Boolean)
                        .join(' · ');

                      return (
                        <div
                          key={book.id}
                          className="group sa-bevel-card rounded-[12px] overflow-hidden flex flex-col transition-colors duration-200 hover:border-sky-400/50"
                        >
                          {/* Book Cover Banner */}
                          <div className="relative aspect-[3/4] w-full overflow-hidden bg-slate-100/80 dark:bg-[#071122]/85">
                            <button
                              type="button"
                              onMouseEnter={() =>
                                prefetchApiJson(`/api/books/detail/${encodeURIComponent(book.id)}`)
                              }
                              onTouchStart={() =>
                                prefetchApiJson(`/api/books/detail/${encodeURIComponent(book.id)}`)
                              }
                              onClick={() => void openBook(book)}
                              className="block w-full h-full cursor-pointer text-left"
                            >
                              {book.coverUrl ? (
                                <img
                                  src={book.coverUrl}
                                  alt={book.title}
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full h-full object-contain object-center"
                                />
                              ) : (
                                <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-slate-100/80 dark:bg-[#071122]/80">
                                  <BookOpen className="w-8 h-8 text-[#0284c7] dark:text-[#38bdf8] mb-2" />
                                  <span className="text-[12px] font-bold text-slate-900 dark:text-white line-clamp-3">
                                    {book.title}
                                  </span>
                                </div>
                              )}
                              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/55 via-black/15 to-transparent" />
                            </button>

                            <button
                              type="button"
                              onClick={() => toggleBookshelf(book.id)}
                              aria-label={saved ? 'Remove from bookshelf' : 'Save to bookshelf'}
                              className={`absolute top-2 right-2 w-8 h-8 rounded-full sa-heart-glass flex items-center justify-center cursor-pointer ${
                                saved ? 'text-[#38bdf8]' : 'text-white/90 hover:text-[#38bdf8]'
                              }`}
                            >
                              <Bookmark className={`w-3.5 h-3.5 ${saved ? 'fill-current' : ''}`} />
                            </button>
                          </div>

                          {/* Book Info */}
                          <button
                            type="button"
                            onClick={() => void openBook(book)}
                            className="p-2.5 sm:p-3 flex-1 flex flex-col text-left gap-1 cursor-pointer"
                          >
                            <h3 className="font-display text-[13px] sm:text-[13.5px] font-bold text-slate-950 dark:text-white leading-snug line-clamp-2 group-hover:text-[#0284c7] dark:group-hover:text-[#38bdf8] transition-colors">
                              {book.title}
                            </h3>
                            <p className="mt-auto text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {metaLine}
                            </p>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {filteredBooks.length > visibleCount && (
                  <div className="flex items-center justify-center gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleCount((v) => v + PAGE_STEP)}
                      className="h-[44px] px-5 rounded-[12px] sa-bevel-btn text-[13px] font-bold text-slate-800 dark:text-white cursor-pointer"
                    >
                      Load More Books ({filteredBooks.length - visibleCount} left)
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleCount(filteredBooks.length)}
                      className="h-[44px] px-4 rounded-[12px] sr-surface text-[13px] font-semibold text-slate-600 dark:text-zinc-300 cursor-pointer"
                    >
                      Show All
                    </button>
                  </div>
                )}
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <StudyAceFooterCard siteName={siteName} logoUrl={logoUrl} />

      {/* ================================================================= */}
      {/* STREAMING STUDY ACE CHAPTER PDF READER MODAL                      */}
      {/* ================================================================= */}
      <AnimatePresence>
        {activePdfChapter && activePdfChapter.chapter.encryptedQuery && (
          <motion.div
            ref={pdfModalRef}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className={`fixed inset-0 z-[140] flex flex-col ${
              theme === 'dark' ? 'bg-[#050a14] text-white' : 'bg-[#edf4fb] text-slate-950'
            }`}
          >
            {/* Reader Top Bar */}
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
                    setActivePdfChapter(null);
                  }}
                  aria-label="Close reader"
                  className="sa-bevel-btn w-9 h-9 rounded-[10px] text-slate-800 dark:text-white flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4 stroke-[2.3]" />
                </button>
                <div className="min-w-0">
                  <p className="font-display text-[13.5px] sm:text-[14.5px] font-bold text-slate-950 dark:text-white truncate">
                    {activePdfChapter.chapter.title}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums truncate">
                    Page {pdfCurrentPage} / {activePdfChapter.totalPages} ·{' '}
                    {activePdfChapter.bookTitle}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setPdfZoom((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
                  aria-label="Zoom out"
                  className="hidden sm:flex w-9 h-9 rounded-[9px] sa-bevel-btn text-slate-700 dark:text-zinc-200 items-center justify-center cursor-pointer"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setPdfZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))}
                  aria-label="Zoom in"
                  className="hidden sm:flex w-9 h-9 rounded-[9px] sa-bevel-btn text-slate-700 dark:text-zinc-200 items-center justify-center cursor-pointer"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setPdfNightMode((v) => !v);
                  }}
                  title={pdfNightMode ? 'Light Paper' : 'Dark Paper Eye-Care'}
                  className={`w-9 h-9 rounded-[9px] flex items-center justify-center cursor-pointer ${
                    pdfNightMode
                      ? 'sa-btn-gold'
                      : 'sa-bevel-btn text-slate-700 dark:text-zinc-200'
                  }`}
                >
                  {pdfNightMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  disabled={downloadingChapterId === activePdfChapter.chapter.id}
                  onClick={() =>
                    void downloadChapter(activePdfChapter.bookTitle, activePdfChapter.chapter)
                  }
                  className="h-9 px-3 rounded-[9px] sa-btn-gold text-[12px] font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {downloadingChapterId === activePdfChapter.chapter.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">Download PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleTogglePdfFullscreen()}
                  aria-label="Toggle fullscreen"
                  className="w-9 h-9 rounded-[9px] sa-bevel-btn text-slate-700 dark:text-zinc-200 flex items-center justify-center cursor-pointer"
                >
                  {pdfFullscreen ? (
                    <Minimize2 className="w-4 h-4" />
                  ) : (
                    <Maximize2 className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {/* Scrollable Lazy-Streamed Pages */}
            <div
              ref={pdfScrollRef}
              className="flex-1 overflow-y-auto px-3 py-4 flex flex-col gap-3.5 items-center"
            >
              {Array.from({ length: activePdfChapter.totalPages }, (_, i) => i + 1).map((p) => (
                <StreamingPdfPage
                  key={`${activePdfChapter.chapter.id}_p${p}`}
                  assetRef={activePdfChapter.chapter.encryptedQuery!}
                  pageNumber={p}
                  totalPages={activePdfChapter.totalPages}
                  containerWidth={pdfContainerWidth}
                  zoom={pdfZoom}
                  nightMode={pdfNightMode}
                  onVisible={setPdfCurrentPage}
                />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ================================================================= */}
      {/* STUDY ACE THEMED NCERT EPUB CHAPTER READER MODAL                  */}
      {/* ================================================================= */}
      <AnimatePresence>
        {activeEpubChapter && activeEpubChapter.chapter.epubZipUrl && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className={`fixed inset-0 z-[140] flex flex-col ${
              theme === 'dark' ? 'bg-[#050a14] text-white' : 'bg-[#edf4fb] text-slate-950'
            }`}
          >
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
                    setActiveEpubChapter(null);
                  }}
                  aria-label="Close chapter reader"
                  className="sa-bevel-btn w-8 h-8 rounded-[9px] text-slate-800 dark:text-white flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4 stroke-[2.3]" />
                </button>
                <div className="min-w-0">
                  <p className="font-display text-[13px] sm:text-[14px] font-bold text-slate-950 dark:text-white truncate">
                    {activeEpubChapter.chapter.title}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {activeEpubChapter.bookTitle}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    try {
                      epubIframeRef.current?.contentWindow?.focus();
                      epubIframeRef.current?.contentWindow?.print();
                    } catch {
                      onNotify('error', 'Wait for chapter to load, then tap Print / Save PDF.');
                    }
                  }}
                  className="h-8 px-2.5 rounded-[8px] sa-bevel-btn text-slate-700 dark:text-slate-200 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Save PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void downloadChapter(activeEpubChapter.bookTitle, activeEpubChapter.chapter)
                  }
                  className="h-8 px-3 rounded-[8px] sa-btn-gold text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Download</span>
                </button>
              </div>
            </div>

            <div className="relative flex-1 w-full overflow-hidden">
              {!epubLoaded && (
                <div
                  className={`absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 ${
                    theme === 'dark' ? 'bg-[#050a14]' : 'bg-[#edf4fb]'
                  }`}
                >
                  <div className="w-11 h-11 rounded-[12px] sa-bevel-tile flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <p className="font-display text-[14.5px] font-bold text-slate-950 dark:text-white">
                    Preparing Interactive Chapter...
                  </p>
                </div>
              )}
              <iframe
                ref={epubIframeRef}
                key={activeEpubChapter.chapter.id}
                src={`/api/books/epub-chapter?zipUrl=${encodeURIComponent(
                  activeEpubChapter.chapter.epubZipUrl,
                )}&title=${encodeURIComponent(
                  `${activeEpubChapter.bookTitle} - ${activeEpubChapter.chapter.title}`,
                )}&theme=${activeEpubChapter.initialTheme}`}
                title={activeEpubChapter.chapter.title}
                onLoad={() => setEpubLoaded(true)}
                className={`w-full h-full border-0 transition-opacity duration-200 ${
                  epubLoaded ? 'opacity-100' : 'opacity-0'
                }`}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
