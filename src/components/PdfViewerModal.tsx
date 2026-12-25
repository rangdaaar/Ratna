import {
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  HardDrive,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  RotateCw,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerRaw from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import {
  findOfflinePdfByUrl,
  makeStablePdfId,
  OfflineQuotaExceededError,
  saveOfflinePdf,
} from '../utils/offlineVault';
import { buildNotesDocUrl } from '../utils/streamDownloader';
import {
  normalizeTelegramNoteUrl,
  openTelegramBotLink,
  prepareNoteTelegramToken,
  prewarmNoteTelegramToken,
  type NoteTelegramPrepared,
} from '../utils/telegramNotes';
import { TelegramBadgeIcon } from './TelegramLogo';

// Configure PDF.js worker using an in-memory Blob URL so it works 100% OFFLINE with zero network fetches
let cachedWorkerBlobUrl: string | null = null;
function ensureOfflinePdfWorker(): void {
  if (cachedWorkerBlobUrl) return;
  try {
    const workerBlob = new Blob([pdfWorkerRaw], { type: 'text/javascript' });
    cachedWorkerBlobUrl = URL.createObjectURL(workerBlob);
    pdfjsLib.GlobalWorkerOptions.workerSrc = cachedWorkerBlobUrl;
  } catch {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
  }
}
ensureOfflinePdfWorker();

export interface PdfViewerSource {
  title: string;
  subtitle?: string;
  url?: string;
  offlineId?: string;
  offlineBlob?: Blob | null;
  initialMode?: 'offline' | 'online';
}

interface PdfViewerModalProps {
  source: PdfViewerSource | null;
  onClose: () => void;
  onSavedOffline?: () => void;
  onOpenDownloads?: () => void;
  onNotify?: (kind: 'loading' | 'success' | 'error', msg: string) => void;
}

interface PdfCanvasPageProps {
  doc: PDFDocumentProxy;
  docInstanceId: number;
  pageNumber: number;
  containerWidth: number;
  zoom: number;
  rotation: number;
  nightMode: boolean;
  onVisible: (pageNum: number) => void;
  onSuspectedBlankPage?: () => void;
}

// 2.4MP cap keeps pages razor-sharp while preventing Android Chrome GPU canvas eviction (white screens)
const MAX_CANVAS_PIXELS = 2_400_000;

function isCanvasUniformWhite(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  if (w < 8 || h < 8) return false;
  try {
    // Sample a 5x5 grid across the page (25 pixels, <0.05ms) to detect silent blank-white renders
    for (let gy = 1; gy <= 5; gy += 1) {
      const y = Math.min(h - 1, Math.floor((h * gy) / 6));
      for (let gx = 1; gx <= 5; gx += 1) {
        const x = Math.min(w - 1, Math.floor((w * gx) / 6));
        const px = ctx.getImageData(x, y, 1, 1).data;
        if (px[0] < 248 || px[1] < 248 || px[2] < 248) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

const PdfCanvasPage = memo(function PdfCanvasPage({
  doc,
  docInstanceId,
  pageNumber,
  containerWidth,
  zoom,
  rotation,
  nightMode,
  onVisible,
  onSuspectedBlankPage,
}: PdfCanvasPageProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inView, setInView] = useState(pageNumber <= 2);
  const [aspectRatio, setAspectRatio] = useState<number>(1.414);
  const [renderedKey, setRenderedKey] = useState('');
  const [renderFailed, setRenderFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  // True viewport virtualization: mount pages near the viewport and release far off-screen GPU canvases
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            if (entry.intersectionRatio >= 0.25) {
              onVisible(pageNumber);
            }
          } else {
            setInView(false);
            const c = canvasRef.current;
            if (c && (c.width > 0 || c.height > 0)) {
              c.width = 0;
              c.height = 0;
            }
            setRenderedKey('');
          }
        }
      },
      { rootMargin: '1100px 0px 1100px 0px', threshold: [0.01, 0.25, 0.6] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber, onVisible]);

  useEffect(() => {
    if (!inView || containerWidth < 120) return;
    const targetWidth = Math.max(240, Math.min(1600, Math.floor((containerWidth - 24) * zoom)));
    const key = `${docInstanceId}_${pageNumber}_${targetWidth}_${rotation}_${retryCount}`;
    if (renderedKey === key) return;

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    setRenderFailed(false);

    const renderWithDpr = async (dprOverride?: number) => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const baseViewport = page.getViewport({ scale: 1, rotation });
      const ratio = baseViewport.height / Math.max(1, baseViewport.width);
      setAspectRatio(ratio);

      const cssWidth = targetWidth;
      const cssHeight = Math.max(1, Math.floor(baseViewport.height * (targetWidth / Math.max(1, baseViewport.width))));
      const rawDpr = dprOverride ?? Math.min(window.devicePixelRatio || 1, 1.85);
      // Guard against mobile GPU blank-white canvas eviction when pixel area exceeds 2.4MP
      const areaAtRawDpr = cssWidth * cssHeight * rawDpr * rawDpr;
      const safeDpr =
        areaAtRawDpr > MAX_CANVAS_PIXELS
          ? Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * cssHeight)))
          : rawDpr;

      const cssScale = targetWidth / Math.max(1, baseViewport.width);
      const renderViewport = page.getViewport({ scale: cssScale * safeDpr, rotation });

      const canvas = canvasRef.current;
      if (!canvas || cancelled) return;
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: false });
      if (!ctx) return;

      const pixelW = Math.max(1, Math.floor(renderViewport.width));
      const pixelH = Math.max(1, Math.floor(renderViewport.height));
      canvas.width = pixelW;
      canvas.height = pixelH;
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;

      // Paint crisp white paper backing explicitly before PDF.js draws content
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pixelW, pixelH);
      ctx.restore();

      renderTask = page.render({
        canvasContext: ctx,
        viewport: renderViewport,
        canvas,
      }) as unknown as { cancel: () => void; promise: Promise<void> };

      await renderTask.promise;
      if (cancelled) return;

      // Silent blank-page guard: if page has drawing ops yet canvas stayed pure white, notify for JS fallback
      if (pageNumber <= 2 && onSuspectedBlankPage && isCanvasUniformWhite(ctx, pixelW, pixelH)) {
        try {
          const ops = await page.getOperatorList();
          if (!cancelled && ops?.fnArray && ops.fnArray.length > 10) {
            onSuspectedBlankPage();
          }
        } catch {
          // non-fatal
        }
      }

      if (!cancelled) {
        setRenderedKey(key);
        setRenderFailed(false);
      }
    };

    (async () => {
      try {
        await renderWithDpr();
      } catch (err) {
        if (cancelled || (err as { name?: string })?.name === 'RenderingCancelledException') return;
        // Automatic single fallback pass at 1x DPR for constrained mobile GPUs
        try {
          await renderWithDpr(1);
        } catch (retryErr) {
          if (cancelled || (retryErr as { name?: string })?.name === 'RenderingCancelledException') {
            return;
          }
          setRenderFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [doc, docInstanceId, pageNumber, inView, containerWidth, zoom, rotation, renderedKey, retryCount, onSuspectedBlankPage]);

  const targetWidth = Math.max(240, Math.min(1600, Math.floor((containerWidth - 24) * zoom)));
  const estHeight = Math.round(targetWidth * aspectRatio);
  const isPainted = Boolean(renderedKey);

  return (
    <div
      ref={wrapperRef}
      data-pdf-page={pageNumber}
      style={{ width: `${targetWidth}px`, minHeight: `${estHeight}px` }}
      className="relative mx-auto bg-[#071122] border border-sky-300/18 rounded-[6px] overflow-hidden shrink-0 flex items-center justify-center"
    >
      <canvas
        ref={canvasRef}
        className={`block bg-transparent transition-[opacity,filter] duration-150 ${
          isPainted ? 'opacity-100' : 'opacity-0'
        } ${nightMode ? 'invert-[0.92] hue-rotate-180 contrast-[0.95]' : ''}`}
      />
      {!isPainted && !renderFailed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#050a14] text-slate-400 text-xs font-mono">
          <Loader2 className="w-4 h-4 animate-spin text-[#38bdf8]" />
          <span>Page {pageNumber}</span>
        </div>
      )}
      {renderFailed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#050a14] text-slate-300 text-xs px-4 text-center">
          <span>Page {pageNumber} could not render</span>
          <button
            type="button"
            onClick={() => setRetryCount((c) => c + 1)}
            className="h-8 px-3 rounded-[7px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[12px] font-bold cursor-pointer"
          >
            Retry Page
          </button>
        </div>
      )}
      <span className="pointer-events-none absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-[10.5px] font-mono font-semibold text-zinc-300 tabular-nums">
        {pageNumber}
      </span>
    </div>
  );
});

export function PdfViewerModal({
  source,
  onClose,
  onSavedOffline,
  onOpenDownloads,
  onNotify,
}: PdfViewerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [docInstanceId, setDocInstanceId] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [disableWasmFallback, setDisableWasmFallback] = useState(false);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [nightMode, setNightMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [containerWidth, setContainerWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(300, Math.min(1120, window.innerWidth)) : 800,
  );

  const [viewMode, setViewMode] = useState<'offline' | 'online'>('online');
  const [cachedBlob, setCachedBlob] = useState<Blob | null>(null);
  const [savingOffline, setSavingOffline] = useState(false);
  const [isSavedOffline, setIsSavedOffline] = useState(false);
  const [pageJumpOpen, setPageJumpOpen] = useState(false);
  const [pageJumpVal, setPageJumpVal] = useState('');
  const [tgNotePrepared, setTgNotePrepared] = useState<NoteTelegramPrepared | null>(null);
  const [tgNoteLoading, setTgNoteLoading] = useState(false);

  // Measure scroll viewport width for crisp fit-width rendering
  useEffect(() => {
    if (!source) return;
    const measure = () => {
      const el = scrollAreaRef.current;
      if (el) {
        setContainerWidth(Math.max(300, Math.min(1120, el.clientWidth)));
      }
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && scrollAreaRef.current) ro.observe(scrollAreaRef.current);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [source]);

  const [requestedMode, setRequestedMode] = useState<'auto' | 'offline' | 'online'>('auto');

  // Reset UI controls when source changes
  useEffect(() => {
    if (!source) {
      setPdfDoc(null);
      setNumPages(0);
      setCurrentPage(1);
      setError(null);
      setCachedBlob(null);
      setIsSavedOffline(false);
      setRequestedMode('auto');
      setTgNotePrepared(null);
      setTgNoteLoading(false);
      return;
    }
    setZoom(1);
    setRotation(0);
    setCurrentPage(1);
    setError(null);
    setPageJumpOpen(false);
    setDisableWasmFallback(false);
    setRequestedMode(source.initialMode === 'online' ? 'online' : 'auto');
    setTgNotePrepared(null);

    let cancelled = false;
    const normalizedNoteUrl = normalizeTelegramNoteUrl(source.url);
    if (normalizedNoteUrl) {
      void prepareNoteTelegramToken({
        url: normalizedNoteUrl,
        title: source.title,
        subtitle: source.subtitle,
      })
        .then((prepared) => {
          if (!cancelled) setTgNotePrepared(prepared);
        })
        .catch(() => {
          if (!cancelled) setTgNotePrepared(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [source]);

  // Single unified zero-race loader: checks offlineBlob -> IndexedDB -> Online proxy
  useEffect(() => {
    if (!source) return;
    ensureOfflinePdfWorker();
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    setLoading(true);
    setError(null);

    (async () => {
      try {
        let localBlob: Blob | null = source.offlineBlob || null;
        let savedInVault = Boolean(source.offlineBlob);

        if (!localBlob && source.url) {
          const hit = await findOfflinePdfByUrl(source.url).catch(() => null);
          if (hit?.pdfBlob) {
            localBlob = hit.pdfBlob;
            savedInVault = true;
          }
        }

        if (cancelled) return;
        setIsSavedOffline(savedInVault);
        if (localBlob) setCachedBlob(localBlob);

        const wantsOnline = requestedMode === 'online' && Boolean(source.url);
        let activeBlob: Blob | null = null;
        let resolvedMode: 'offline' | 'online' = 'offline';

        if (!wantsOnline && localBlob) {
          activeBlob = localBlob;
          resolvedMode = 'offline';
        } else if (source.url) {
          const isSameOriginApi = source.url.startsWith('/api/');
          const docUrl = isSameOriginApi
            ? source.url
            : buildNotesDocUrl(source.url, source.title, false);
          let resp = await fetch(docUrl, { credentials: 'same-origin' });
          let fetchedBlob = resp.ok ? await resp.blob() : null;
          if ((!fetchedBlob || fetchedBlob.size < 100) && !isSameOriginApi) {
            const fallbackUrl = `/api/proxy?url=${encodeURIComponent(source.url)}`;
            resp = await fetch(fallbackUrl, { credentials: 'same-origin' });
            if (!resp.ok) throw new Error(`Could not load PDF (${resp.status})`);
            fetchedBlob = await resp.blob();
          }
          if (!resp.ok) throw new Error(`Could not load PDF (${resp.status})`);
          if (!fetchedBlob || fetchedBlob.size < 100) throw new Error('PDF file is empty');
          activeBlob = fetchedBlob;
          resolvedMode = 'online';
          if (!cancelled && !localBlob) {
            setCachedBlob(fetchedBlob);
          }
        } else if (localBlob) {
          activeBlob = localBlob;
          resolvedMode = 'offline';
        } else {
          throw new Error('No PDF source available');
        }

        if (cancelled) return;
        setViewMode(resolvedMode);

        const dataBytes = new Uint8Array(await activeBlob.arrayBuffer());
        if (cancelled) return;

        // Verify PDF signature so HTML error responses never produce blank white pages
        const headAscii = String.fromCharCode(...dataBytes.subarray(0, Math.min(1024, dataBytes.length)));
        if (!headAscii.includes('%PDF-')) {
          throw new Error('This note link did not return a valid PDF document.');
        }

        // Pass absolute local /pdfjs/* URLs for PDF.js v6 WASM (OpenJPEG/JBIG2/QCMS), CMaps, Standard Fonts & ICCs
        // Required because the worker runs from a blob: URL where relative asset resolution fails silently (blank white pages)!
        const assetOrigin = typeof window !== 'undefined' ? window.location.origin : '';
        const task = pdfjsLib.getDocument({
          data: dataBytes,
          cMapUrl: `${assetOrigin}/pdfjs/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${assetOrigin}/pdfjs/standard_fonts/`,
          wasmUrl: `${assetOrigin}/pdfjs/wasm/`,
          iccUrl: `${assetOrigin}/pdfjs/iccs/`,
          useWasm: !disableWasmFallback,
          useSystemFonts: true,
          disableFontFace: false,
        });
        loadingTask = task;
        const doc = await task.promise;
        if (cancelled) {
          void task.destroy();
          return;
        }
        setDocInstanceId((id) => id + 1);
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage(1);
      } catch (err) {
        if (!cancelled) {
          setPdfDoc(null);
          setError(err instanceof Error ? err.message : 'Unable to open PDF');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [source, requestedMode, reloadNonce, disableWasmFallback]);

  // Keyboard shortcuts (Esc, +/- zoom, arrows)
  useEffect(() => {
    if (!source) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        setZoom((z) => Math.min(2.5, Math.round((z + 0.2) * 10) / 10));
      } else if (e.key === '-') {
        setZoom((z) => Math.max(0.6, Math.round((z - 0.2) * 10) / 10));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [source, onClose]);

  const scrollToPage = useCallback(
    (pageNum: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
      setCurrentPage(clamped);
      const target = scrollAreaRef.current?.querySelector(`[data-pdf-page="${clamped}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [numPages],
  );

  const handlePageVisible = useCallback((pageNum: number) => {
    setCurrentPage(pageNum);
  }, []);

  const handleSaveOffline = async () => {
    if (!source || savingOffline) return;
    hapticBounce();
    setSavingOffline(true);
    try {
      let blobToSave = cachedBlob;
      if (!blobToSave && source.url) {
        const fetchTarget = source.url.startsWith('/api/')
          ? source.url
          : buildNotesDocUrl(source.url, source.title, false);
        const resp = await fetch(fetchTarget, { credentials: 'same-origin' });
        if (!resp.ok) throw new Error('Fetch failed');
        blobToSave = await resp.blob();
        setCachedBlob(blobToSave);
      }
      if (!blobToSave) throw new Error('PDF not loaded');
      const cleanTitle = source.title.replace(/\.pdf$/i, '');
      const stableId = source.offlineId || makeStablePdfId(source.url || '', cleanTitle);
      const isBookUrl = Boolean(source.url?.startsWith('/api/books/'));
      await saveOfflinePdf({
        id: stableId,
        url: source.url || '',
        title: cleanTitle,
        subtitle: source.subtitle,
        sizeBytes: blobToSave.size,
        savedAt: Date.now(),
        pdfBlob: blobToSave,
        category: isBookUrl ? 'book' : 'note',
        mimeType: 'application/pdf',
        bookTitle: isBookUrl ? source.subtitle : undefined,
      });
      setIsSavedOffline(true);
      onSavedOffline?.();
      hapticSuccess();
      onNotify?.('success', 'Saved in App Downloads');
      if (onOpenDownloads) {
        onClose();
        onOpenDownloads();
      }
    } catch (err) {
      if (err instanceof OfflineQuotaExceededError) {
        onNotify?.('error', err.message);
        if (onOpenDownloads) {
          onClose();
          onOpenDownloads();
        }
      } else {
        onNotify?.('error', err instanceof Error ? err.message : 'Could not save PDF');
      }
    } finally {
      setSavingOffline(false);
    }
  };

  const handleGetPdfOnTelegram = async () => {
    const normalizedUrl = normalizeTelegramNoteUrl(source?.url);
    if (!source || !normalizedUrl || tgNoteLoading) return;
    hapticTap();
    if (tgNotePrepared?.deepLink) {
      prewarmNoteTelegramToken(tgNotePrepared.startParam);
      openTelegramBotLink(tgNotePrepared.deepLink);
      hapticSuccess();
      onNotify?.('success', 'Opening Telegram Bot...');
      return;
    }
    setTgNoteLoading(true);
    try {
      const prepared = await prepareNoteTelegramToken({
        url: normalizedUrl,
        title: source.title,
        subtitle: source.subtitle,
      });
      setTgNotePrepared(prepared);
      prewarmNoteTelegramToken(prepared.startParam);
      openTelegramBotLink(prepared.deepLink);
      hapticSuccess();
      onNotify?.('success', 'Opening Telegram Bot...');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Telegram bot is currently unavailable',
      );
    } finally {
      setTgNoteLoading(false);
    }
  };

  const toggleFullscreen = async () => {
    hapticTap();
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      setIsFullscreen((v) => !v);
    }
  };

  const canSwitchOnlineOffline = Boolean(source?.url && (cachedBlob || isSavedOffline));

  return (
    <AnimatePresence>
      {source && (
        <motion.div
          ref={containerRef}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[150] bg-[#050a14] text-white flex flex-col overflow-hidden select-none"
        >
          {/* Top Bar — Frosted Midnight Marine */}
          <header className="shrink-0 bg-[#071122]/85 backdrop-blur-xl border-b border-sky-300/15 px-3 sm:px-4 h-12 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  onClose();
                }}
                aria-label="Close PDF viewer"
                className="w-8 h-8 rounded-[8px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/18 text-slate-200 hover:text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <h2 className="text-[13.5px] sm:text-[14px] font-bold text-white truncate leading-tight">
                  {source.title}
                </h2>
                <p className="text-[11px] font-medium text-slate-400 truncate leading-tight mt-0.5">
                  {viewMode === 'offline' && cachedBlob ? 'Offline Vault' : 'Online View'}
                  {numPages > 0 ? ` · ${numPages} Pages` : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Offline / Online Switcher when PDF is saved offline AND has online URL */}
              {canSwitchOnlineOffline && (
                <div className="hidden sm:flex items-center p-0.5 rounded-[8px] bg-white/[0.06] border border-sky-300/15">
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      setRequestedMode('offline');
                    }}
                    className={`h-7 px-2.5 rounded-[6px] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                      viewMode === 'offline'
                        ? 'bg-[#0284c7] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    <span>Offline</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      setRequestedMode('online');
                    }}
                    className={`h-7 px-2.5 rounded-[6px] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                      viewMode === 'online'
                        ? 'bg-[#0284c7] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>Online</span>
                  </button>
                </div>
              )}

              {/* 1-Tap Get on Telegram for Notes/PDF */}
              {Boolean(normalizeTelegramNoteUrl(source.url)) &&
                (tgNotePrepared?.deepLink ? (
                  <a
                    href={tgNotePrepared.deepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      hapticTap();
                      prewarmNoteTelegramToken(tgNotePrepared.startParam);
                      onNotify?.('success', 'Opening Telegram Bot...');
                    }}
                    title="Get on Telegram"
                    className="h-8 px-2.5 rounded-[8px] bg-[#0ea5e9] hover:bg-[#0284c7] text-white text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <TelegramBadgeIcon className="w-4 h-4 rounded-full shrink-0" />
                    <span className="hidden xs:inline sm:inline">Telegram</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={tgNoteLoading}
                    onClick={() => void handleGetPdfOnTelegram()}
                    title="Get on Telegram"
                    className="h-8 px-2.5 rounded-[8px] bg-[#0ea5e9] hover:bg-[#0284c7] disabled:opacity-60 text-white text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    {tgNoteLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <TelegramBadgeIcon className="w-4 h-4 rounded-full shrink-0" />
                    )}
                    <span className="hidden xs:inline sm:inline">Telegram</span>
                  </button>
                ))}

              {/* Download to App Vault Only (No device file download) */}
              <button
                type="button"
                onClick={() => void handleSaveOffline()}
                disabled={savingOffline || isSavedOffline}
                title={isSavedOffline ? 'Downloaded in App' : 'Download in App'}
                className={`h-8 px-3 rounded-[8px] border text-[11.5px] font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  isSavedOffline
                    ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                    : 'bg-[#0284c7] hover:bg-[#0369a1] border-sky-400/35 text-white'
                }`}
              >
                {savingOffline ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : isSavedOffline ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>{isSavedOffline ? 'Saved' : 'Download'}</span>
              </button>
            </div>
          </header>

          {/* Main Scrollable PDF Pages Viewport */}
          <div
            ref={scrollAreaRef}
            className="flex-1 overflow-auto bg-[#050a14] px-3 py-3.5 flex flex-col gap-3"
          >
            {loading ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-400">
                <Loader2 className="w-7 h-7 animate-spin text-[#38bdf8]" />
                <span className="text-[13px] font-semibold">Loading PDF...</span>
              </div>
            ) : error ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-4">
                <p className="text-[14px] font-bold text-white">Could not render PDF directly</p>
                <p className="text-[12.5px] text-slate-400 max-w-sm">{error}</p>
                <div className="flex items-center gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      setReloadNonce((n) => n + 1);
                    }}
                    className="h-9 px-4 rounded-[8px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[12.5px] font-bold cursor-pointer"
                  >
                    Retry
                  </button>
                  {source.url && !isSavedOffline && (
                    <button
                      type="button"
                      onClick={() => void handleSaveOffline()}
                      className="h-9 px-4 rounded-[8px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/20 text-slate-200 text-[12.5px] font-bold cursor-pointer"
                    >
                      Save Offline
                    </button>
                  )}
                </div>
              </div>
            ) : pdfDoc ? (
              Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
                <PdfCanvasPage
                  key={`${docInstanceId}_${pageNum}`}
                  doc={pdfDoc}
                  docInstanceId={docInstanceId}
                  pageNumber={pageNum}
                  containerWidth={containerWidth}
                  zoom={zoom}
                  rotation={rotation}
                  nightMode={nightMode}
                  onVisible={handlePageVisible}
                  onSuspectedBlankPage={
                    !disableWasmFallback ? () => setDisableWasmFallback(true) : undefined
                  }
                />
              ))
            ) : null}
          </div>

          {/* Bottom Utility Toolbar */}
          <footer className="shrink-0 bg-[#071122]/85 backdrop-blur-xl border-t border-sky-300/15 px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
            {/* Page Navigation */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => {
                  hapticTap();
                  scrollToPage(currentPage - 1);
                }}
                aria-label="Previous page"
                className="w-8 h-8 rounded-[7px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/15 text-slate-200 disabled:opacity-35 flex items-center justify-center cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              {pageJumpOpen ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const n = Number(pageJumpVal);
                    if (Number.isFinite(n) && n >= 1) scrollToPage(n);
                    setPageJumpOpen(false);
                  }}
                  className="flex items-center gap-1"
                >
                  <input
                    type="number"
                    min={1}
                    max={numPages || 1}
                    autoFocus
                    value={pageJumpVal}
                    onChange={(e) => setPageJumpVal(e.target.value)}
                    onBlur={() => setPageJumpOpen(false)}
                    className="w-14 h-8 px-2 rounded-[7px] bg-[#050a14] border border-[#38bdf8] text-white text-[12px] font-mono text-center focus:outline-none"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPageJumpVal(String(currentPage));
                    setPageJumpOpen(true);
                  }}
                  className="h-8 px-2.5 rounded-[7px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/15 text-[12px] font-mono font-bold text-white tabular-nums cursor-pointer"
                >
                  {currentPage} / {numPages || '–'}
                </button>
              )}

              <button
                type="button"
                disabled={currentPage >= numPages}
                onClick={() => {
                  hapticTap();
                  scrollToPage(currentPage + 1);
                }}
                aria-label="Next page"
                className="w-8 h-8 rounded-[7px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/15 text-slate-200 disabled:opacity-35 flex items-center justify-center cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Zoom Controls */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setZoom((z) => Math.max(0.6, Math.round((z - 0.2) * 10) / 10));
                }}
                aria-label="Zoom out"
                className="w-8 h-8 rounded-[7px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/15 text-slate-200 flex items-center justify-center cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setZoom(1);
                }}
                title="Reset zoom"
                className="h-8 px-2.5 rounded-[7px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/15 text-[12px] font-mono font-bold text-white tabular-nums cursor-pointer"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setZoom((z) => Math.min(2.5, Math.round((z + 0.2) * 10) / 10));
                }}
                aria-label="Zoom in"
                className="w-8 h-8 rounded-[7px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/15 text-slate-200 flex items-center justify-center cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>

            {/* Night Study Mode, Rotate, Mobile Offline/Online Toggle, Fullscreen */}
            <div className="flex items-center gap-1">
              {canSwitchOnlineOffline && (
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setRequestedMode(viewMode === 'offline' ? 'online' : 'offline');
                  }}
                  title={viewMode === 'offline' ? 'Switch to Online' : 'Switch to Offline'}
                  className="sm:hidden w-8 h-8 rounded-[7px] bg-white/[0.08] border border-sky-300/15 text-slate-200 flex items-center justify-center cursor-pointer"
                >
                  {viewMode === 'offline' ? <HardDrive className="w-4 h-4" /> : <Cloud className="w-4 h-4" />}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setNightMode((v) => !v);
                }}
                title={nightMode ? 'Standard PDF colors' : 'Dark reading mode'}
                className={`w-8 h-8 rounded-[7px] border flex items-center justify-center cursor-pointer transition-colors ${
                  nightMode
                    ? 'bg-[#0284c7] border-sky-400/50 text-white'
                    : 'bg-white/[0.06] hover:bg-white/[0.12] border-sky-300/15 text-slate-200'
                }`}
              >
                {nightMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setRotation((r) => (r + 90) % 360);
                }}
                title="Rotate 90°"
                className="w-8 h-8 rounded-[7px] bg-[#1A1A1F] hover:bg-[#24242B] border border-[#2A2A32] text-zinc-200 flex items-center justify-center cursor-pointer"
              >
                <RotateCw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                title="Fullscreen"
                className="w-8 h-8 rounded-[7px] bg-[#1A1A1F] hover:bg-[#24242B] border border-[#2A2A32] text-zinc-200 flex items-center justify-center cursor-pointer"
              >
                {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            </div>
          </footer>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
