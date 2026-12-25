import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Flag,
  Grid,
  HelpCircle,
  Lock,
  RotateCcw,
  Sparkles,
  Trophy,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import type { QuizQuestionItem, QuizSectionItem } from '../types/vidcloud';
import { fetchApiJson } from '../utils/apiClient';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import { renderPdfPageToDataUrl, renderPdfQuestionCropToDataUrl } from '../utils/pdfCanvasHelper';
import { downloadPdfInPage } from '../utils/streamDownloader';

export interface ActiveQuizLaunch {
  testId: string;
  title: string;
  batchId: string;
  subjectSlug?: string;
  topicSlug?: string;
  batchScheduleId?: string;
  testSource: 'BATCH_QUIZ' | 'BATCH_TEST_SERIES';
  totalQuestions?: number;
  totalMarks?: number;
  maxDuration?: number;
}

interface QuizStartApiPayload {
  ok?: boolean;
  mode?: 'native' | 'omr-pdf';
  pdfUrl?: string | null;
  pdfTitle?: string | null;
  availablePdfs?: Array<{ title: string; url: string }>;
  notPurchased?: boolean;
  message?: string;
  test?: {
    id: string;
    name: string;
    totalQuestions: number;
    totalMarks: number;
    maxDuration: number;
    generalInstructions?: string;
    testInstructions?: string;
  };
  sections?: QuizSectionItem[];
  instructions?: {
    name?: string;
    totalQuestions?: number;
    totalMarks?: number;
    maxDuration?: number;
    generalInstructions?: string;
    testInstructions?: string;
  } | null;
}

interface QuizAttemptModalProps {
  quiz: ActiveQuizLaunch | null;
  onClose: () => void;
  onOpenPdf?: (url: string, title: string) => void;
  onAskAi?: (prompt: string, questionContext?: string) => void;
  onQuizSubmitted?: (summary: { title: string; attempted: number; total: number; xpEarned: number }) => void;
}

function InlineDppPagePreview({
  pdfUrl,
  pageNumber,
  questionNumber,
  totalQuestions,
  title,
  forceFullPage = false,
  onPageChange,
  onCropStatusChange,
}: {
  pdfUrl: string;
  pageNumber: number;
  questionNumber: number;
  totalQuestions?: number;
  title: string;
  forceFullPage?: boolean;
  onPageChange: (nextPage: number) => void;
  onCropStatusChange?: (cropped: boolean) => void;
}) {
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [resolvedPage, setResolvedPage] = useState<number>(pageNumber);
  const [isCropped, setIsCropped] = useState<boolean>(!forceFullPage);
  const [fullPageForQuestion, setFullPageForQuestion] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [err, setErr] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const viewFullPage = forceFullPage || fullPageForQuestion === questionNumber;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);

    const run = async () => {
      if (viewFullPage) {
        const targetWidth = zoomed ? 1320 : 960;
        const res = await renderPdfPageToDataUrl(pdfUrl, pageNumber, targetWidth);
        if (cancelled) return;
        setImgUrl(res.dataUrl);
        setTotalPages(res.totalPages);
        setResolvedPage(pageNumber);
        setIsCropped(false);
        onCropStatusChange?.(false);
        setLoading(false);
        return;
      }

      const targetWidth = zoomed ? 1240 : 920;
      const res = await renderPdfQuestionCropToDataUrl(
        pdfUrl,
        questionNumber,
        pageNumber,
        targetWidth,
      );
      if (cancelled) return;
      setImgUrl(res.dataUrl);
      setTotalPages(res.totalPages);
      setResolvedPage(res.pageNumber);
      setIsCropped(res.cropped);
      onCropStatusChange?.(res.cropped);
      if (res.pageNumber !== pageNumber) {
        onPageChange(res.pageNumber);
      }
      setLoading(false);

      // Silently pre-warm next question crop so Next button feels instant
      if (
        res.cropped &&
        !zoomed &&
        totalQuestions &&
        questionNumber < totalQuestions
      ) {
        void renderPdfQuestionCropToDataUrl(
          pdfUrl,
          questionNumber + 1,
          res.pageNumber,
          920,
        ).catch(() => undefined);
      }
    };

    run().catch((e) => {
      if (cancelled) return;
      setIsCropped(false);
      onCropStatusChange?.(false);
      setErr(e instanceof Error ? e.message : 'Preview unavailable');
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [pdfUrl, pageNumber, questionNumber, totalQuestions, viewFullPage, zoomed, reloadNonce]);

  const showPageControls = totalPages > 1 && (viewFullPage || !isCropped);

  return (
    <div className="rounded-xl bg-[#071122]/80 backdrop-blur-xl border border-sky-300/18 overflow-hidden">
      <div className="px-3 py-1.5 bg-white/[0.04] border-b border-sky-300/15 flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11.5px] font-semibold text-slate-200 inline-flex items-center gap-1.5 min-w-0 truncate">
          <FileText className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
          <span className="truncate">
            {viewFullPage || !isCropped
              ? `Page ${resolvedPage}${totalPages ? `/${totalPages}` : ''} · ${title}`
              : `Q${questionNumber} · ${title}`}
          </span>
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {!forceFullPage && (
            <button
              type="button"
              onClick={() => {
                hapticTap();
                setFullPageForQuestion((prev) =>
                  prev === questionNumber ? null : questionNumber,
                );
              }}
              className="px-2 py-0.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-sky-300/15 text-[11px] font-semibold text-slate-200 cursor-pointer transition-colors"
            >
              {viewFullPage ? `Only Q${questionNumber}` : 'Full Page'}
            </button>
          )}
          {showPageControls && (
            <div className="inline-flex items-center gap-1 bg-white/[0.07] border border-sky-300/15 rounded-lg px-1 py-0.5">
              <button
                type="button"
                disabled={pageNumber <= 1}
                onClick={() => {
                  hapticTap();
                  onPageChange(Math.max(1, pageNumber - 1));
                }}
                aria-label="Previous PDF page"
                className="w-6 h-6 rounded hover:bg-white/10 disabled:opacity-35 text-slate-200 flex items-center justify-center cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono font-bold text-slate-200 px-1 tabular-nums">
                {pageNumber}/{totalPages}
              </span>
              <button
                type="button"
                disabled={pageNumber >= totalPages}
                onClick={() => {
                  hapticTap();
                  onPageChange(Math.min(totalPages, pageNumber + 1));
                }}
                aria-label="Next PDF page"
                className="w-6 h-6 rounded hover:bg-white/10 disabled:opacity-35 text-slate-200 flex items-center justify-center cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              hapticTap();
              setZoomed((z) => !z);
            }}
            aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
            title={zoomed ? 'Zoom out' : 'Zoom in'}
            className="w-7 h-7 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-sky-300/15 text-slate-200 flex items-center justify-center cursor-pointer"
          >
            {zoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      <div
        className={`relative bg-white overflow-auto ${
          zoomed ? 'max-h-[72vh]' : isCropped && !viewFullPage ? 'max-h-[58vh] p-2 sm:p-2.5' : 'max-h-[48vh]'
        }`}
      >
        {loading && !imgUrl && (
          <div className="h-40 w-full bg-[#071122] flex flex-col items-center justify-center gap-2">
            <div className="w-7 h-7 rounded-full border-[3px] border-[#0ea5e9]/25 border-t-[#38bdf8] animate-spin" />
            <span className="text-[11.5px] text-slate-400 font-medium">
              Loading Q{questionNumber} Preview...
            </span>
          </div>
        )}
        {err ? (
          <div className="p-4 bg-[#071122] text-center flex flex-col items-center gap-2">
            <p className="text-[12px] text-slate-400">
              Preview load nahi ho paya ({err}).
            </p>
            <button
              type="button"
              onClick={() => {
                hapticTap();
                setReloadNonce((n) => n + 1);
              }}
              className="px-3 py-1.5 rounded-lg sa-btn-cyan text-white text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Retry Preview</span>
            </button>
          </div>
        ) : (
          imgUrl && (
            <img
              src={imgUrl}
              alt={isCropped && !viewFullPage ? `Question ${questionNumber} — ${title}` : `${title} — Page ${resolvedPage}`}
              className={`block mx-auto select-none transition-opacity duration-200 ${
                zoomed ? 'w-[140%] max-w-none' : 'w-full h-auto'
              } ${loading ? 'opacity-65' : 'opacity-100'}`}
            />
          )
        )}
      </div>
    </div>
  );
}

function QuizImage({ src, alt }: { src: string; alt: string }) {
  const [useProxy, setUseProxy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setUseProxy(false);
    setFailed(false);
    setLoaded(false);
  }, [src]);

  if (failed || !src) return null;

  const finalSrc = useProxy ? `/api/proxy?url=${encodeURIComponent(src)}` : src;

  return (
    <div className="relative rounded-xl bg-white p-3 overflow-hidden border border-slate-200 dark:border-[#252532]">
      {!loaded && <div className="h-32 w-full rounded-lg sa-skeleton-block" />}
      <img
        src={finalSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (!useProxy) setUseProxy(true);
          else setFailed(true);
        }}
        className={`max-w-full h-auto mx-auto object-contain transition-[filter,opacity] duration-300 ${
          loaded ? 'opacity-100 blur-0' : 'opacity-0 blur-sm absolute inset-0'
        }`}
      />
    </div>
  );
}

function stripHtmlTags(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function QuizAttemptModal({ quiz, onClose, onOpenPdf, onAskAi, onQuizSubmitted }: QuizAttemptModalProps) {
  const [loading, setLoading] = useState(false);
  const [payload, setPayload] = useState<QuizStartApiPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [sectionIdx, setSectionIdx] = useState(0);
  const [questionIdx, setQuestionIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [markedIds, setMarkedIds] = useState<Record<string, boolean>>({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [selectedPdfUrl, setSelectedPdfUrl] = useState<string | null>(null);
  const [omrViewTab, setOmrViewTab] = useState<'split' | 'paper' | 'omr'>('split');
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [showInlinePdfPreview, setShowInlinePdfPreview] = useState<boolean>(false);
  const [inlineCropActive, setInlineCropActive] = useState<boolean>(false);
  const [practiceMode, setPracticeMode] = useState<boolean>(true);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!quiz) return;
    let cancelled = false;
    setLoading(true);
    setPayload(null);
    setErrorMsg(null);
    setSectionIdx(0);
    setQuestionIdx(0);
    setAnswers({});
    setMarkedIds({});
    setRevealedIds({});
    setPaletteOpen(false);
    setSubmitted(false);
    setElapsedSec(0);
    setSelectedPdfUrl(null);
    setOmrViewTab('split');
    setPracticeMode(quiz.testSource === 'BATCH_QUIZ');

    const qs = new URLSearchParams({
      batchId: quiz.batchId,
      testSource: quiz.testSource,
      quizTitle: quiz.title,
    });
    if (quiz.batchScheduleId) qs.set('batchScheduleId', quiz.batchScheduleId);
    if (quiz.subjectSlug) qs.set('subjectSlug', quiz.subjectSlug);
    if (quiz.topicSlug) qs.set('topicSlug', quiz.topicSlug);
    if (quiz.totalQuestions) qs.set('totalQuestions', String(quiz.totalQuestions));
    if (quiz.totalMarks) qs.set('totalMarks', String(quiz.totalMarks));
    if (quiz.maxDuration) qs.set('maxDuration', String(quiz.maxDuration));

    fetchApiJson<QuizStartApiPayload>(
      `/api/vidcloud/test/${encodeURIComponent(quiz.testId)}/start?${qs.toString()}`,
    )
      .then(({ data }) => {
        if (cancelled) return;
        setPayload(data);
        setSelectedPdfUrl(data.pdfUrl || data.availablePdfs?.[0]?.url || null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load quiz right now.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [quiz, retryNonce]);

  const sections = useMemo(() => payload?.sections || [], [payload]);
  const activeSection = sections[sectionIdx] || null;
  const activeQuestion: QuizQuestionItem | null = activeSection?.questions?.[questionIdx] || null;
  const allQuestions = useMemo(
    () => sections.flatMap((s) => s.questions),
    [sections],
  );

  // Auto-sync inline DPP PDF page whenever user moves to a different question
  useEffect(() => {
    if (!activeQuestion) return;
    if (typeof activeQuestion.pageNumber === 'number' && activeQuestion.pageNumber >= 1) {
      setPreviewPage(activeQuestion.pageNumber);
    }
    setInlineCropActive(false);
    setShowInlinePdfPreview(Boolean(activeQuestion.hasVisualPdf || payload?.mode === 'omr-pdf'));
  }, [activeQuestion, payload?.mode]);

  const durationMin = payload?.test?.maxDuration || quiz?.maxDuration || 0;
  const durationSec = durationMin > 0 ? durationMin * 60 : 0;

  useEffect(() => {
    if (!quiz || loading || submitted || !payload?.ok || allQuestions.length === 0) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [quiz, loading, submitted, payload?.ok, allQuestions.length]);

  const remainingSec = durationSec > 0 ? Math.max(0, durationSec - elapsedSec) : elapsedSec;

  const toggleOption = (q: QuizQuestionItem, optId: string) => {
    if (submitted) return;
    const isMulti = q.type.toLowerCase().includes('multi');
    // In Practice Mode for single-choice questions with an answer key, lock once checked so user gets instant green/red + solution feedback
    if (practiceMode && !isMulti && revealedIds[q.id] && (q.correctOptionIds?.length || 0) > 0) {
      return;
    }
    hapticTap();
    setAnswers((prev) => {
      const current = prev[q.id] || [];
      if (isMulti) {
        const next = current.includes(optId)
          ? current.filter((x) => x !== optId)
          : [...current, optId];
        return { ...prev, [q.id]: next };
      }
      return { ...prev, [q.id]: [optId] };
    });
    if (practiceMode && !isMulti && (q.correctOptionIds?.length || 0) > 0) {
      setRevealedIds((prev) => ({ ...prev, [q.id]: true }));
    }
  };

  const handleSubmit = () => {
    if (!quiz) return;
    hapticSuccess();
    setSubmitted(true);
    setPaletteOpen(false);
    const attempted = allQuestions.filter((q) => (answers[q.id]?.length || 0) > 0).length;
    const xpEarned = Math.max(10, attempted * 5);
    onQuizSubmitted?.({
      title: payload?.test?.name || quiz.title,
      attempted,
      total: allQuestions.length,
      xpEarned,
    });
  };

  const resultsStats = useMemo(() => {
    let attempted = 0;
    let correct = 0;
    let wrong = 0;
    let score = 0;
    let hasAnswerKeys = false;
    for (const q of allQuestions) {
      const chosen = answers[q.id] || [];
      if (chosen.length > 0) attempted += 1;
      if (q.correctOptionIds && q.correctOptionIds.length > 0) {
        hasAnswerKeys = true;
        if (chosen.length > 0) {
          const isRight =
            chosen.length === q.correctOptionIds.length &&
            chosen.every((id) => q.correctOptionIds.includes(id));
          if (isRight) {
            correct += 1;
            score += q.positiveMarks || 4;
          } else {
            wrong += 1;
            score -= q.negativeMarks || 0;
          }
        }
      }
    }
    return { attempted, correct, wrong, score, hasAnswerKeys };
  }, [allQuestions, answers]);

  const moveQuestion = (delta: number) => {
    if (!activeSection) return;
    hapticTap();
    const nextIdx = questionIdx + delta;
    if (nextIdx >= 0 && nextIdx < activeSection.questions.length) {
      setQuestionIdx(nextIdx);
      return;
    }
    if (delta > 0 && sectionIdx < sections.length - 1) {
      setSectionIdx(sectionIdx + 1);
      setQuestionIdx(0);
    } else if (delta < 0 && sectionIdx > 0) {
      const prevSec = sections[sectionIdx - 1];
      setSectionIdx(sectionIdx - 1);
      setQuestionIdx(Math.max(0, prevSec.questions.length - 1));
    }
  };

  if (!quiz) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        className="fixed inset-0 z-[130] bg-[#050a14] text-white flex flex-col overflow-hidden"
      >
        {/* Top Bar — Mobile-Fitted Aurora Frosted Header */}
        <header className="shrink-0 bg-[#071122]/85 backdrop-blur-xl border-b border-sky-300/15 px-2.5 sm:px-5 h-12 flex items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => {
                hapticTap();
                onClose();
              }}
              aria-label="Close quiz"
              className="w-8 h-8 rounded-full bg-white/[0.08] border border-sky-300/18 hover:bg-white/[0.14] text-white flex items-center justify-center cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h2 className="text-[13px] sm:text-[14px] font-bold text-white truncate">
                {payload?.test?.name || quiz.title}
              </h2>
              <p className="text-[10.5px] text-slate-400 truncate">
                {allQuestions.length > 0
                  ? `${allQuestions.length} Qs · ${payload?.test?.totalMarks || quiz.totalMarks || allQuestions.length * 4} Marks`
                  : quiz.testSource === 'BATCH_QUIZ'
                    ? 'DPP Quiz'
                    : 'Batch Test'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {payload?.ok && selectedPdfUrl && onOpenPdf && (
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  onOpenPdf(selectedPdfUrl, payload.pdfTitle || quiz.title);
                }}
                title="View Original DPP PDF"
                className="h-8 px-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] border border-sky-300/16 text-slate-200 hover:text-white text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[#38bdf8]" />
                <span className="hidden sm:inline">Paper</span>
              </button>
            )}
            {payload?.ok && allQuestions.length > 0 && !submitted && (
              <>
                <div className="px-2 h-8 rounded-lg bg-white/[0.07] border border-sky-300/16 text-[#38bdf8] text-[11.5px] font-mono font-bold inline-flex items-center gap-1 tabular-nums">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>{formatTimer(remainingSec)}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setPaletteOpen((v) => !v);
                  }}
                  aria-label="Question Palette"
                  className="w-8 h-8 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] border border-sky-300/16 text-slate-200 hover:text-white flex items-center justify-center cursor-pointer"
                >
                  <Grid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleSubmit}
                  className="px-2.5 sm:px-3 h-8 rounded-lg sa-btn-cyan text-white text-[11.5px] font-bold cursor-pointer transition-colors"
                >
                  Submit
                </button>
              </>
            )}
          </div>
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-3.5 max-w-4xl w-full mx-auto">
          {loading ? (
            <div className="py-14 flex flex-col items-center justify-center gap-3.5">
              <div className="w-9 h-9 rounded-full border-[3px] border-[#0ea5e9]/25 border-t-[#38bdf8] animate-spin" />
              <p className="text-[13.5px] font-semibold text-slate-300">Loading real quiz questions...</p>
            </div>
          ) : errorMsg ? (
            <div className="sr-card rounded-2xl p-5 text-center flex flex-col items-center gap-3 my-6">
              <AlertCircle className="w-8 h-8 text-rose-400" />
              <p className="text-[14.5px] font-bold text-white">Could not load quiz</p>
              <p className="text-[12.5px] text-slate-400 max-w-md">{errorMsg}</p>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="sa-btn-cyan px-4 py-2 rounded-xl text-white text-[12.5px] font-bold inline-flex items-center gap-2 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          ) : payload && !payload.ok ? (
            <div className="sr-card sr-left-accent rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5 my-3">
              <div className="flex items-start gap-3">
                <div className="sr-icon-box w-10 h-10 rounded-xl flex items-center justify-center shrink-0">
                  <Lock className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-bold text-white">
                    {payload.notPurchased
                      ? 'Test Not Unlocked on Active Upstream Token'
                      : 'Quiz Currently Unavailable'}
                  </h3>
                  <p className="text-[12.5px] text-slate-400 mt-1">
                    {payload.message || 'Upstream test service restricted direct question access for this batch.'}
                  </p>
                </div>
              </div>

              {payload.instructions && (
                <div className="rounded-xl bg-white/[0.04] border border-sky-300/14 p-3.5 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold">
                    {payload.instructions.totalQuestions ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-[#0ea5e9]/18 text-[#38bdf8]">
                        {payload.instructions.totalQuestions} Questions
                      </span>
                    ) : null}
                    {payload.instructions.totalMarks ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/18 text-emerald-300">
                        {payload.instructions.totalMarks} Marks
                      </span>
                    ) : null}
                    {payload.instructions.maxDuration ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-white/[0.07] text-slate-300">
                        {payload.instructions.maxDuration} min
                      </span>
                    ) : null}
                  </div>
                  {(payload.instructions.testInstructions || payload.instructions.generalInstructions) && (
                    <div className="text-[12px] text-slate-300 whitespace-pre-line leading-relaxed max-h-56 overflow-y-auto pt-1">
                      {stripHtmlTags(
                        payload.instructions.testInstructions ||
                          payload.instructions.generalInstructions,
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="sa-btn-cyan px-3.5 py-2 rounded-xl text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Try Again</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-xl bg-white/[0.07] border border-sky-300/15 text-slate-200 text-[12.5px] font-semibold cursor-pointer"
                >
                  Go Back
                </button>
              </div>
            </div>
          ) : submitted ? (
            <div className="flex flex-col gap-3.5 py-2">
              <div className="sr-card sr-left-accent rounded-2xl p-4 flex flex-col gap-3.5">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-xl bg-[#0ea5e9]/20 border border-[#38bdf8]/40 text-[#38bdf8] flex items-center justify-center">
                      <Trophy className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-[16px] font-bold text-white">Quiz Submitted!</h3>
                      <p className="text-[12px] text-slate-400">
                        Time spent: {formatTimer(elapsedSec)}
                      </p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-500/18 text-emerald-300 text-[12px] font-bold inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5" />
                    +{Math.max(10, resultsStats.attempted * 5)} XP
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="rounded-xl bg-white/[0.05] border border-sky-300/14 p-2.5 text-center">
                    <p className="text-[10.5px] text-slate-400">Attempted</p>
                    <p className="text-[16px] font-extrabold text-white tabular-nums mt-0.5">
                      {resultsStats.attempted}/{allQuestions.length}
                    </p>
                  </div>
                  <div className="rounded-xl bg-white/[0.05] border border-sky-300/14 p-2.5 text-center">
                    <p className="text-[10.5px] text-slate-400">Unanswered</p>
                    <p className="text-[16px] font-extrabold text-slate-300 tabular-nums mt-0.5">
                      {allQuestions.length - resultsStats.attempted}
                    </p>
                  </div>
                  {resultsStats.hasAnswerKeys && (
                    <>
                      <div className="rounded-xl bg-emerald-500/15 border border-emerald-400/30 p-2.5 text-center">
                        <p className="text-[10.5px] text-emerald-300">Correct</p>
                        <p className="text-[16px] font-extrabold text-emerald-400 tabular-nums mt-0.5">
                          {resultsStats.correct}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#0ea5e9]/15 border border-[#38bdf8]/35 p-2.5 text-center">
                        <p className="text-[10.5px] text-[#38bdf8]">Score</p>
                        <p className="text-[16px] font-extrabold text-white tabular-nums mt-0.5">
                          {resultsStats.score}
                        </p>
                      </div>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      hapticBounce();
                      setSubmitted(false);
                      setAnswers({});
                      setMarkedIds({});
                      setRevealedIds({});
                      setSectionIdx(0);
                      setQuestionIdx(0);
                      setElapsedSec(0);
                    }}
                    className="sa-btn-cyan px-3.5 py-2 rounded-xl text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Re-attempt Quiz</span>
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-2 rounded-xl bg-white/[0.07] border border-sky-300/15 text-slate-200 text-[12.5px] font-semibold cursor-pointer"
                  >
                    Back to Chapter
                  </button>
                </div>
              </div>

              {/* Question-by-Question Review */}
              <div className="flex flex-col gap-2.5">
                {allQuestions.map((q, idx) => {
                  const chosen = answers[q.id] || [];
                  return (
                    <div key={q.id} className="sr-card rounded-2xl p-3.5 flex flex-col gap-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-bold text-[#38bdf8]">
                          Q{idx + 1} {q.topicName ? `· ${q.topicName}` : ''}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-400">
                          {chosen.length > 0 ? 'Answered' : 'Skipped'}
                        </span>
                      </div>
                      {q.imageUrl && <QuizImage src={q.imageUrl} alt={`Question ${idx + 1}`} />}
                      {q.text && (
                        <p className="text-[13.5px] text-slate-100 whitespace-pre-line leading-relaxed">
                          {stripHtmlTags(q.text)}
                        </p>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {q.options.map((opt) => {
                          const picked = chosen.includes(opt.id);
                          const isCorrect = q.correctOptionIds.includes(opt.id);
                          return (
                            <div
                              key={opt.id}
                              className={`px-3 py-2 rounded-xl border text-[12.5px] flex items-start gap-2 ${
                                isCorrect
                                  ? 'bg-emerald-500/18 border-emerald-400 text-emerald-100'
                                  : picked
                                    ? 'bg-[#0ea5e9]/18 border-[#38bdf8] text-white'
                                    : 'bg-white/[0.04] border-sky-300/14 text-slate-300'
                              }`}
                            >
                              <span className="w-5.5 h-5.5 rounded-md bg-white/10 font-bold text-[11.5px] flex items-center justify-center shrink-0 mt-0.5">
                                {opt.label}
                              </span>
                              <span className="whitespace-pre-line break-words leading-snug text-left min-w-0 flex-1">
                                {stripHtmlTags(opt.text) || `Option ${opt.label}`}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {q.solutionText && (
                        <div className="rounded-xl bg-white/[0.04] border border-sky-300/16 p-2.5 text-[12px] text-slate-300">
                          <span className="font-bold text-[#38bdf8] block mb-0.5">Solution:</span>
                          {stripHtmlTags(q.solutionText)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : activeQuestion ? (
            <div className="flex flex-col gap-3.5 pb-18">
              {/* Live DPP Paper Selector & PDF Controls */}
              {selectedPdfUrl && (payload?.mode === 'omr-pdf' || showInlinePdfPreview || (payload?.availablePdfs?.length || 0) > 1) && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {payload?.mode === 'omr-pdf' ? (
                    <div className="inline-flex items-center rounded-lg bg-white/[0.06] border border-sky-300/15 p-0.5 gap-0.5">
                      {(['split', 'paper', 'omr'] as const).map((tab) => (
                        <button
                          key={tab}
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setOmrViewTab(tab);
                          }}
                          className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold cursor-pointer transition-colors ${
                            omrViewTab === tab
                              ? 'sa-btn-cyan text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tab === 'split'
                            ? 'Question + OMR'
                            : tab === 'paper'
                              ? 'Full Page'
                              : 'OMR Only'}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[11.5px] font-semibold text-slate-400">
                      Original DPP Question Preview
                    </span>
                  )}

                  <div className="flex items-center gap-1.5">
                    {(payload?.availablePdfs?.length || 0) > 1 && (
                      <select
                        aria-label="Select DPP Paper"
                        value={selectedPdfUrl}
                        onChange={(e) => {
                          setSelectedPdfUrl(e.target.value);
                          setPreviewPage(1);
                        }}
                        className="h-8 max-w-[180px] px-2 rounded-lg bg-white/[0.07] border border-sky-300/18 text-[11.5px] text-slate-200 outline-none"
                      >
                        {payload?.availablePdfs?.map((p, i) => (
                          <option key={`${p.url}_${i}`} value={p.url}>
                            {p.title}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        void downloadPdfInPage(
                          selectedPdfUrl,
                          `${payload?.pdfTitle || quiz.title}.pdf`,
                        );
                      }}
                      className="h-8 px-2.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] border border-sky-300/18 text-[11.5px] font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[#38bdf8]" />
                      <span>PDF</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Full Page Tab Mode when user selects 'Full Page' */}
              {payload?.mode === 'omr-pdf' && selectedPdfUrl && omrViewTab === 'paper' && (
                <InlineDppPagePreview
                  pdfUrl={selectedPdfUrl}
                  pageNumber={previewPage}
                  questionNumber={activeQuestion.questionNumber || questionIdx + 1}
                  totalQuestions={allQuestions.length}
                  title={
                    payload.availablePdfs?.find((p) => p.url === selectedPdfUrl)?.title ||
                    payload.pdfTitle ||
                    quiz.title
                  }
                  forceFullPage
                  onPageChange={setPreviewPage}
                />
              )}

              {/* Section Switcher */}
              {sections.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                  {sections.map((sec, idx) => (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setSectionIdx(idx);
                        setQuestionIdx(0);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-[12px] font-semibold whitespace-nowrap cursor-pointer border transition-colors ${
                        idx === sectionIdx
                          ? 'bg-[#0ea5e9]/20 border-[#38bdf8] text-[#38bdf8]'
                          : 'bg-white/[0.05] border-sky-300/14 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sec.name} ({sec.questions.length})
                    </button>
                  ))}
                </div>
              )}

              {/* Active Question Card */}
              {(payload?.mode !== 'omr-pdf' || omrViewTab !== 'paper') && (
                <div className="sr-card sr-left-accent rounded-2xl p-3.5 sm:p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-lg bg-[#0ea5e9]/18 text-[#38bdf8] text-[11.5px] font-bold">
                        Question {questionIdx + 1} / {activeSection?.questions.length || 1}
                      </span>
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-500/18 text-emerald-300 text-[11px] font-bold">
                        +{activeQuestion.positiveMarks}
                      </span>
                      {activeQuestion.negativeMarks > 0 && (
                        <span className="px-2 py-0.5 rounded-lg bg-rose-500/15 text-rose-400 text-[11px] font-bold">
                          -{activeQuestion.negativeMarks}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {resultsStats.hasAnswerKeys && (
                        <div className="inline-flex items-center rounded-lg bg-white/[0.06] border border-sky-300/15 p-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setPracticeMode(true);
                            }}
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer transition-colors ${
                              practiceMode
                                ? 'sa-btn-cyan text-white'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Practice
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setPracticeMode(false);
                            }}
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer transition-colors ${
                              !practiceMode
                                ? 'sa-btn-cyan text-white'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Exam
                          </button>
                        </div>
                      )}
                      {selectedPdfUrl && payload?.mode !== 'omr-pdf' && (
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setShowInlinePdfPreview((v) => !v);
                          }}
                          className={`px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 border cursor-pointer ${
                            showInlinePdfPreview
                              ? 'bg-[#0ea5e9]/20 border-[#38bdf8]/50 text-[#38bdf8]'
                              : 'bg-white/[0.06] border-sky-300/15 text-slate-300 hover:text-white'
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>{showInlinePdfPreview ? 'Hide Paper' : 'View Paper'}</span>
                        </button>
                      )}
                      {onAskAi && (
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            const qBody = stripHtmlTags(activeQuestion.text);
                            const optSummary = activeQuestion.options
                              .map((o) => `(${o.label}) ${stripHtmlTags(o.text)}`)
                              .join('  ');
                            onAskAi(
                              qBody
                                ? `Is DPP Question ${activeQuestion.questionNumber} ko easy Hinglish me step-by-step solve karke samjhao:\n\n${qBody}\n${optSummary}`
                                : `Mujhe "${payload?.test?.name || quiz.title}" ke Question ${activeQuestion.questionNumber} ko solve karne ka concept aur formula samjhao.`,
                              qBody || payload?.test?.name || quiz.title,
                            );
                          }}
                          className="px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 bg-emerald-500/18 hover:bg-emerald-500/28 border border-emerald-400/40 text-emerald-300 cursor-pointer transition-colors"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Ask AI</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setMarkedIds((prev) => ({
                            ...prev,
                            [activeQuestion.id]: !prev[activeQuestion.id],
                          }));
                        }}
                        className={`px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 border cursor-pointer ${
                          markedIds[activeQuestion.id]
                            ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                            : 'bg-white/[0.06] border-sky-300/15 text-slate-400 hover:text-white'
                        }`}
                      >
                        <Flag className="w-3.5 h-3.5" />
                        <span>{markedIds[activeQuestion.id] ? 'Marked' : 'Review'}</span>
                      </button>
                    </div>
                  </div>

                  {activeQuestion.topicName && (
                    <p className="text-[11.5px] font-medium text-slate-400 flex items-center gap-1.5">
                      <HelpCircle className="w-3.5 h-3.5 text-[#38bdf8]" />
                      <span>{activeQuestion.topicName}</span>
                    </p>
                  )}

                  {activeQuestion.imageUrl && (
                    <QuizImage
                      src={activeQuestion.imageUrl}
                      alt={`Question ${activeQuestion.questionNumber}`}
                    />
                  )}

                  {/* Direct Inline DPP Single-Question Cropped Preview */}
                  {selectedPdfUrl &&
                    ((payload?.mode === 'omr-pdf' && omrViewTab !== 'omr') ||
                      (payload?.mode !== 'omr-pdf' && showInlinePdfPreview)) && (
                      <InlineDppPagePreview
                        pdfUrl={selectedPdfUrl}
                        pageNumber={previewPage}
                        questionNumber={activeQuestion.questionNumber || questionIdx + 1}
                        totalQuestions={allQuestions.length}
                        title={
                          payload?.availablePdfs?.find((p) => p.url === selectedPdfUrl)?.title ||
                          payload?.pdfTitle ||
                          quiz.title
                        }
                        onPageChange={setPreviewPage}
                        onCropStatusChange={setInlineCropActive}
                      />
                    )}

                  {activeQuestion.text && !(selectedPdfUrl && showInlinePdfPreview && inlineCropActive && activeQuestion.hasVisualPdf) && (
                    <div className="text-[14.5px] font-medium text-zinc-100 whitespace-pre-line leading-relaxed">
                      {stripHtmlTags(activeQuestion.text)}
                    </div>
                  )}

                  {!activeQuestion.text && !activeQuestion.imageUrl && !selectedPdfUrl && (
                    <div className="rounded-xl bg-white/[0.04] border border-sky-300/14 p-3.5 text-[12.5px] text-slate-300">
                      Question {activeQuestion.questionNumber || questionIdx + 1} · Select your answer below or tap Ask AI for help.
                    </div>
                  )}

                  {/* Options */}
                  <div
                    className={
                      payload?.mode === 'omr-pdf'
                        ? 'grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1'
                        : 'flex flex-col gap-2 pt-1'
                    }
                  >
                    {activeQuestion.options.map((opt) => {
                      const chosenList = answers[activeQuestion.id] || [];
                      const selected = chosenList.includes(opt.id);
                      const hasKey = (activeQuestion.correctOptionIds?.length || 0) > 0;
                      const isRevealed = Boolean(practiceMode && hasKey && revealedIds[activeQuestion.id]);
                      const isCorrectOpt = isRevealed && activeQuestion.correctOptionIds.includes(opt.id);
                      const isWrongChosen = isRevealed && selected && !isCorrectOpt;

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => toggleOption(activeQuestion, opt.id)}
                          className={`hex-bouncy w-full p-2.5 sm:p-3 rounded-xl border text-left flex items-start gap-2.5 cursor-pointer transition-colors ${
                            isCorrectOpt
                              ? 'bg-emerald-500/18 border-emerald-400 text-emerald-100'
                              : isWrongChosen
                                ? 'bg-rose-950/50 border-rose-500 text-rose-100'
                                : selected
                                  ? 'bg-[#0ea5e9]/18 border-[#38bdf8] text-white'
                                  : 'bg-white/[0.04] border-sky-300/14 text-slate-200 hover:border-sky-300/35'
                          }`}
                        >
                          <span
                            className={`w-6.5 h-6.5 sm:w-7 sm:h-7 rounded-lg font-bold text-[12px] flex items-center justify-center shrink-0 mt-0.5 ${
                              isCorrectOpt
                                ? 'bg-emerald-500 text-white'
                                : isWrongChosen
                                  ? 'bg-rose-500 text-white'
                                  : selected
                                    ? 'sa-btn-cyan text-white'
                                    : 'bg-white/[0.08] text-slate-300 border border-sky-300/15'
                            }`}
                          >
                            {opt.label}
                          </span>
                          <div className="flex-1 min-w-0 flex flex-col gap-1 pt-0.5">
                            {opt.text && (
                              <span className="text-[13px] sm:text-[13.5px] font-medium leading-relaxed whitespace-pre-line break-words text-left">
                                {stripHtmlTags(opt.text)}
                              </span>
                            )}
                            {opt.imageUrl && (
                              <QuizImage src={opt.imageUrl} alt={`Option ${opt.label}`} />
                            )}
                          </div>
                          {isCorrectOpt ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-1" />
                          ) : isWrongChosen ? (
                            <X className="w-4 h-4 text-rose-400 shrink-0 mt-1" />
                          ) : selected ? (
                            <CheckCircle2 className="w-4 h-4 text-[#38bdf8] shrink-0 mt-1" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  {/* Instant Practice Mode Feedback + Hints & Solution */}
                  {practiceMode &&
                    revealedIds[activeQuestion.id] &&
                    (activeQuestion.correctOptionIds?.length || 0) > 0 && (() => {
                      const chosen = answers[activeQuestion.id] || [];
                      const isRight =
                        chosen.length > 0 &&
                        chosen.every((id) => activeQuestion.correctOptionIds.includes(id));
                      const rightLabels = activeQuestion.options
                        .filter((o) => activeQuestion.correctOptionIds.includes(o.id))
                        .map((o) => o.label)
                        .join(', ');
                      return (
                        <div
                          className={`rounded-xl border p-3 flex flex-col gap-2 ${
                            isRight
                              ? 'bg-emerald-500/15 border-emerald-400/45'
                              : 'bg-rose-500/10 border-rose-400/30'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span
                              className={`text-[12.5px] font-bold ${
                                isRight ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {isRight
                                ? `Correct Answer! (+${activeQuestion.positiveMarks})`
                                : `Incorrect · Correct Option: (${rightLabels})`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                hapticTap();
                                setRevealedIds((prev) => ({ ...prev, [activeQuestion.id]: false }));
                                setAnswers((prev) => ({ ...prev, [activeQuestion.id]: [] }));
                              }}
                              className="text-[11px] font-semibold text-slate-400 hover:text-white cursor-pointer"
                            >
                              Try Again
                            </button>
                          </div>
                          {activeQuestion.solutionImageUrl && (
                            <QuizImage
                              src={activeQuestion.solutionImageUrl}
                              alt={`Solution for Question ${activeQuestion.questionNumber}`}
                            />
                          )}
                          {activeQuestion.solutionText && (
                            <div className="text-[12px] text-slate-200 leading-relaxed whitespace-pre-line border-t border-white/[0.08] pt-2">
                              <span className="font-bold text-[#38bdf8] block mb-0.5">Solution:</span>
                              {stripHtmlTags(activeQuestion.solutionText)}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                  {/* Quick OMR Question Strip */}
                  {payload?.mode === 'omr-pdf' && activeSection && activeSection.questions.length > 1 && (
                    <div className="pt-2 border-t border-sky-300/15 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {activeSection.questions.map((q, idx) => {
                        const answered = (answers[q.id]?.length || 0) > 0;
                        const marked = Boolean(markedIds[q.id]);
                        const current = idx === questionIdx;
                        return (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setQuestionIdx(idx);
                            }}
                            className={`w-7.5 h-7.5 rounded-lg text-[11.5px] font-bold shrink-0 border cursor-pointer transition-colors ${
                              current
                                ? 'sa-btn-cyan border-[#38bdf8] text-white'
                                : marked
                                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                                  : answered
                                    ? 'bg-emerald-500/18 border-emerald-400/55 text-emerald-300'
                                    : 'bg-white/[0.06] border-sky-300/15 text-slate-400'
                            }`}
                          >
                            {idx + 1}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="sr-card rounded-2xl p-6 text-center my-6 text-slate-400 text-[13px]">
              No questions returned for this quiz.
            </div>
          )}
        </div>

        {/* Bottom Navigation Bar */}
        {payload?.ok && activeQuestion && !submitted && (
          <footer className="shrink-0 bg-[#071122]/85 backdrop-blur-xl border-t border-sky-300/15 px-3.5 sm:px-6 py-2.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                hapticTap();
                setAnswers((prev) => ({ ...prev, [activeQuestion.id]: [] }));
              }}
              className="px-3 h-9 rounded-xl bg-white/[0.07] border border-sky-300/16 text-slate-300 hover:text-white text-[12px] font-semibold cursor-pointer"
            >
              Clear
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={sectionIdx === 0 && questionIdx === 0}
                onClick={() => moveQuestion(-1)}
                className="px-3 h-9 rounded-xl bg-white/[0.07] border border-sky-300/16 disabled:opacity-40 text-white text-[12.5px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Prev</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const isLast =
                    sectionIdx === sections.length - 1 &&
                    questionIdx === (activeSection?.questions.length || 1) - 1;
                  if (isLast) handleSubmit();
                  else moveQuestion(1);
                }}
                className="px-4 h-9 rounded-xl sa-btn-cyan text-white text-[12.5px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <span>
                  {sectionIdx === sections.length - 1 &&
                  questionIdx === (activeSection?.questions.length || 1) - 1
                    ? 'Finish'
                    : 'Next'}
                </span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </footer>
        )}

        {/* Question Palette Drawer */}
        <AnimatePresence>
          {paletteOpen && activeSection && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setPaletteOpen(false)}
              className="fixed inset-0 z-[140] bg-slate-950/55 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
            >
              <motion.div
                initial={{ y: 20, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: 16, opacity: 0 }}
                onClick={(e) => e.stopPropagation()}
                className="bg-[#0a1322]/85 backdrop-blur-2xl border border-sky-300/20 shadow-2xl w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 flex flex-col gap-3.5 max-h-[75vh] overflow-y-auto"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[14.5px] font-bold text-white">
                    {activeSection.name} Palette
                  </h3>
                  <button
                    type="button"
                    onClick={() => setPaletteOpen(false)}
                    className="w-7.5 h-7.5 rounded-full bg-white/[0.08] text-slate-300 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {activeSection.questions.map((q, idx) => {
                    const answered = (answers[q.id]?.length || 0) > 0;
                    const marked = Boolean(markedIds[q.id]);
                    const current = idx === questionIdx;
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setQuestionIdx(idx);
                          setPaletteOpen(false);
                        }}
                        className={`h-9 rounded-xl text-[12.5px] font-bold border cursor-pointer transition-colors ${
                          current
                            ? 'sa-btn-cyan border-[#38bdf8] text-white'
                            : marked
                              ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                              : answered
                                ? 'bg-emerald-500/18 border-emerald-400/55 text-emerald-300'
                                : 'bg-white/[0.06] border-sky-300/15 text-slate-400'
                        }`}
                      >
                        {idx + 1}
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </AnimatePresence>
  );
}
