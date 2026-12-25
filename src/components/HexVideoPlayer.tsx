import Hls from 'hls.js';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Files,
  Headphones,
  Maximize,
  Minimize,
  MoreVertical,
  Paperclip,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings,
  Sparkles,
  Video,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import shaka from 'shaka-player';
import type { VidCloudContentItem } from '../types/vidcloud';
import { fetchApiJson } from '../utils/apiClient';
import { extractAttachmentsFromContents, type ParsedNoteAttachment } from '../utils/attachments';
import { loadPdfDocument, renderPdfPageToDataUrl } from '../utils/pdfCanvasHelper';
import { RolexVideoDownloadModal } from './RolexVideoDownloadModal';
import { SatisfyingVideoLoader } from './SatisfyingVideoLoader';
import { StudyAiChatView } from './StudyAiChatView';
import { TelegramBadgeIcon } from './TelegramLogo';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import type { OfflineLectureEntry } from '../utils/offlineVault';
import { downloadPdfInPage } from '../utils/streamDownloader';
import { consumePendingPinSeek } from '../utils/studyToolkit';
import {
  normalizeTelegramNoteUrl,
  openTelegramBotLink,
  prepareNoteTelegramToken,
  prewarmNoteTelegramToken,
} from '../utils/telegramNotes';

import {
  cacheResolvedStream,
  clientStreamCache,
  joinInflightStreamPrewarm,
  prewarmClientStreams,
  prewarmSingleStreamOnIntent,
  type ResolvedStreamPayload,
} from '../utils/streamPrewarm';

export { prewarmClientStreams, type ResolvedStreamPayload };

interface QualityOption {
  id: number;
  label: string;
  bitrate?: number;
  url?: string;
}

interface HexVideoPlayerProps {
  title: string;
  subtitle?: string;
  poster?: string;
  targetPlayUrl: string;
  offlineEntry?: OfflineLectureEntry | null;
  playlist: VidCloudContentItem[];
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
  onFallbackToClassicFrame?: () => void;
  initialOpenDownload?: boolean;
  onBack: () => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const RESUME_POS_KEY = 'hexstudy_resume_pos_v1';

interface LectureSlideItem {
  id: string;
  serialNumber: number;
  title: string;
  imageUrl: string;
  timeSec: number;
  hasTimestamp: boolean;
}

const lectureSlidesCache = new Map<string, LectureSlideItem[]>();

function SlidesCarouselIcon({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="4" y="4.5" width="16" height="11.5" rx="2.4" />
      <path d="M10.4 8.3l4.1 2.2-4.1 2.2V8.3z" fill="currentColor" stroke="none" />
      <path d="M7.5 19.5h9" />
      <circle cx="9.2" cy="19.5" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="14.8" cy="19.5" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

function SlideThumbImage({ src, alt }: { src: string; alt: string }) {
  const safeDirect = /^https?:\/\//i.test(src) ? src : '';
  const [useProxy, setUseProxy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setUseProxy(false);
    setFailed(false);
  }, [safeDirect]);

  if (!safeDirect || failed) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#141418] text-zinc-500 text-xs font-medium">
        Slide Preview
      </div>
    );
  }

  const effectiveSrc = useProxy ? `/api/proxy?url=${encodeURIComponent(safeDirect)}` : safeDirect;

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        if (!useProxy) setUseProxy(true);
        else setFailed(true);
      }}
      className="w-full h-full object-cover bg-black"
    />
  );
}

function PdfSlideThumbCard({
  pdfUrl,
  pageNumber,
  alt,
  renderWidth = 520,
}: {
  pdfUrl: string;
  pageNumber: number;
  alt: string;
  renderWidth?: number;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(pageNumber <= 4);
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (inView) return;
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: '220px' },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView || !pdfUrl) return;
    let cancelled = false;
    renderPdfPageToDataUrl(pdfUrl, pageNumber, renderWidth)
      .then((res) => {
        if (!cancelled) setImgSrc(res.dataUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [inView, pdfUrl, pageNumber, renderWidth]);

  return (
    <div ref={hostRef} className="w-full h-full bg-[#121218] relative">
      {imgSrc ? (
        <img
          src={imgSrc}
          alt={alt}
          className="w-full h-full object-contain bg-white"
        />
      ) : failed ? (
        <div className="w-full h-full flex items-center justify-center text-zinc-500 text-xs font-medium">
          Page {pageNumber}
        </div>
      ) : (
        <div className="w-full h-full sa-skeleton-block" />
      )}
    </div>
  );
}

function sanitizeClientLog(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(
      /\b(?:studyratna|studypanda|studybeepro|studyparcham|thunderstudy|primestudy|litestudys|akkistudyx|pwmarco|pw-marco|rolexcoderz|vidcloud|studyspark|samfygros|penpencil|studyaura|cloudfront|testwave)\b/gi,
      'media server',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const BW_STORAGE_KEY = 'studyace_bw_est_v3';

function getNetworkConnectionBandwidthCapBps(): number | null {
  try {
    const nav = navigator as Navigator & {
      connection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
      mozConnection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
      webkitConnection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
    };
    const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
    if (!conn) return null;
    if (conn.saveData) return 320_000;
    const eff = (conn.effectiveType || '').toLowerCase();
    if (eff === 'slow-2g') return 220_000;
    if (eff === '2g') return 360_000;
    if (eff === '3g') return 720_000;
    if (typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0) {
      // Use conservative 55% of reported downlink Mbps so ABR starts smooth and scales up cleanly
      return Math.max(260_000, Math.min(4_500_000, Math.round(conn.downlink * 1_000_000 * 0.55)));
    }
  } catch {
    // ignore unsupported environments
  }
  return null;
}

function readSavedBandwidthEstimate(fallbackBps = 820_000): number {
  const netCap = getNetworkConnectionBandwidthCapBps();
  let saved: number | null = null;
  try {
    const raw = window.localStorage.getItem(BW_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 200_000 && parsed <= 25_000_000) {
        saved = Math.round(parsed);
      }
    }
  } catch {
    // ignore storage restrictions
  }
  if (saved !== null && netCap !== null) {
    // Never start way above the current network's real capacity (e.g. switching WiFi -> 4G)
    return Math.min(saved, netCap);
  }
  if (netCap !== null) return netCap;
  if (saved !== null) return saved;
  return fallbackBps;
}

function saveBandwidthEstimate(bps: number): void {
  if (!Number.isFinite(bps) || bps < 200_000 || bps > 25_000_000) return;
  try {
    window.localStorage.setItem(BW_STORAGE_KEY, String(Math.round(bps)));
  } catch {
    // ignore storage restrictions
  }
}

function parseCfPolicyExpiryMsClient(urlStr: string): number {
  try {
    const m = /[?&]Policy=([^&]+)/i.exec(urlStr);
    if (!m?.[1]) return 0;
    const b64 = decodeURIComponent(m[1]).replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/');
    const json = JSON.parse(atob(b64)) as {
      Statement?: Array<{ Condition?: { DateLessThan?: { 'AWS:EpochTime'?: number | string } } }>;
    };
    const epoch = Number(json?.Statement?.[0]?.Condition?.DateLessThan?.['AWS:EpochTime'] || 0);
    return Number.isFinite(epoch) && epoch > 1_600_000_000 ? epoch * 1000 : 0;
  } catch {
    return 0;
  }
}

function replaceCfSigClient(urlStr: string, signedQuery: string): string {
  if (!signedQuery) return urlStr;
  try {
    const u = new URL(urlStr, window.location.origin);
    if (u.hostname.toLowerCase() !== 'proxy.studyparcham.in') return urlStr;
    const next = new URLSearchParams(signedQuery.replace(/^[?&]+/, ''));
    for (const k of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) {
      u.searchParams.delete(k);
    }
    for (const [k, v] of next.entries()) {
      u.searchParams.set(k, v);
    }
    return u.toString();
  } catch {
    return urlStr;
  }
}

function parseDurationStringToSec(raw?: string | number | null): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (!raw || typeof raw !== 'string') return 0;
  const cleaned = raw.trim();
  if (!cleaned) return 0;
  const parts = cleaned.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

// prewarmClientStreams is re-exported from ../utils/streamPrewarm to keep the entry bundle lean.

function loadSavedPosition(lectureKey: string): number {
  if (!lectureKey || typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(RESUME_POS_KEY);
    if (!raw) return 0;
    const map = JSON.parse(raw) as Record<string, { t: number; d: number }>;
    const entry = map[lectureKey];
    if (!entry || !Number.isFinite(entry.t) || entry.t < 10) return 0;
    if (entry.d > 30 && entry.t > entry.d - 12) return 0;
    return entry.t;
  } catch {
    return 0;
  }
}

function saveResumePosition(lectureKey: string, timeSec: number, durationSec: number) {
  if (!lectureKey || typeof window === 'undefined' || !Number.isFinite(timeSec)) return;
  try {
    const raw = window.localStorage.getItem(RESUME_POS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, { t: number; d: number; u: number }>) : {};
    map[lectureKey] = { t: Math.floor(timeSec), d: Math.floor(durationSec || 0), u: Date.now() };
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.u || 0) - (a[1]?.u || 0))
      .slice(0, 80);
    window.localStorage.setItem(RESUME_POS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore
  }
}

let activeOfflineVaultEntry: OfflineLectureEntry | null = null;
let offlineSchemeRegistered = false;

function ensureOfflineShakaScheme() {
  if (offlineSchemeRegistered) return;
  offlineSchemeRegistered = true;
  try {
    shaka.net.NetworkingEngine.registerScheme(
      'hexoffline',
      (uri, request, _requestType, progressUpdated) => {
        const exec = async () => {
          const entry = activeOfflineVaultEntry;
          if (!entry || !entry.byteRanges) {
            throw new shaka.util.Error(
              shaka.util.Error.Severity.CRITICAL,
              shaka.util.Error.Category.NETWORK,
              shaka.util.Error.Code.HTTP_ERROR,
              uri,
            );
          }
          const range = entry.byteRanges[uri];
          if (!range) {
            throw new shaka.util.Error(
              shaka.util.Error.Severity.CRITICAL,
              shaka.util.Error.Category.NETWORK,
              shaka.util.Error.Code.HTTP_ERROR,
              uri,
            );
          }

          const isAudio = uri.includes('/audio/');
          const blob = isAudio && entry.audioBlob ? entry.audioBlob : entry.videoBlob;
          let sliceStart = range.start;
          let sliceEnd = range.end;

          const rangeHeader = request.headers?.Range || request.headers?.range;
          if (rangeHeader) {
            const m = /bytes=(\d+)-(\d*)/i.exec(rangeHeader);
            if (m) {
              const reqStart = Number(m[1]);
              const reqEnd = m[2] ? Number(m[2]) + 1 : sliceEnd - sliceStart;
              sliceStart = range.start + reqStart;
              sliceEnd = Math.min(range.end, range.start + reqEnd);
            }
          }

          const ab = await blob.slice(sliceStart, sliceEnd).arrayBuffer();
          progressUpdated?.(10, ab.byteLength, 0);
          return {
            uri,
            originalUri: uri,
            originalRequest: request,
            data: new Uint8Array(ab),
            headers: { 'content-type': 'video/mp4' },
            fromCache: true,
          };
        };

        return shaka.util.AbortableOperation.notAbortable(exec());
      },
    );
  } catch {
    // ignore if already registered
  }
}

function formatClock(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const secs = Math.floor(totalSeconds);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function toYoutubeEmbedUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace(/^\//, '').split('/')[0];
      if (id) return `https://www.youtube.com/embed/${id}?autoplay=1&rel=0`;
    }
    const v = u.searchParams.get('v');
    if (v) return `https://www.youtube.com/embed/${v}?autoplay=1&rel=0`;
    if (u.pathname.includes('/embed/')) return rawUrl;
  } catch {
    // ignore
  }
  return rawUrl;
}

function unwrapProxyUrl(rawUri: string): string {
  let out = rawUri;
  try {
    if (out.includes('/api/proxy?')) {
      const u = new URL(out, window.location.origin);
      const inner = u.searchParams.get('url');
      if (inner) out = inner;
    }
    const parsed = new URL(out);
    if (parsed.hostname.toLowerCase() === 'proxy.studyparcham.in') {
      const rawPath = parsed.pathname.replace(/^\/+/, '');
      if (/^https?:\/\//i.test(rawPath)) {
        return `${rawPath}${parsed.search}`;
      }
      const slashIdx = rawPath.indexOf('/');
      if (slashIdx > 0) {
        const host = rawPath.slice(0, slashIdx);
        const rest = rawPath.slice(slashIdx);
        if (host.includes('.')) {
          return `https://${host}${rest}${parsed.search}`;
        }
      }
    }
  } catch {
    // ignore
  }
  return out;
}

function isHexObjectId(raw: string): boolean {
  return /^[a-f0-9]{24}$/i.test(raw.trim());
}

function buildSamfygrosIframeUrl(
  playUrl: string,
  opts?: {
    title?: string;
    poster?: string;
    subjectSlug?: string;
    topicSlug?: string;
  },
): string | null {
  try {
    const u = new URL(playUrl);
    const hostLower = u.hostname.toLowerCase();
    if (hostLower.includes('nexttoppers')) return null;

    const bId = (u.searchParams.get('batch_id') || u.searchParams.get('batchId') || '').trim();
    const vId = (
      u.searchParams.get('video_id') ||
      u.searchParams.get('videoDetailsId') ||
      u.searchParams.get('child_id') ||
      ''
    ).trim();
    if (!bId || !vId || bId.startsWith('nt_')) return null;

    const rawVideoType = (u.searchParams.get('video_type') || '').toLowerCase();
    const rawVideoUrl = (u.searchParams.get('video_url') || '').trim();
    if (
      rawVideoType === 'youtube' ||
      /youtu\.?be|youtube\.com|youtube-nocookie\.com/i.test(rawVideoUrl)
    ) {
      return null;
    }

    const rawTitle = (opts?.title || u.searchParams.get('video_name') || u.searchParams.get('title') || '').trim();
    const rawPoster = (opts?.poster || u.searchParams.get('video_img') || u.searchParams.get('poster') || '').trim();
    const vKey = (
      u.searchParams.get('findKey') ||
      u.searchParams.get('video_key') ||
      vId
    ).trim();

    const rawSubjObj = (
      u.searchParams.get('subject_obj_id') ||
      u.searchParams.get('subject_id_original') ||
      ''
    ).trim();
    const rawSubj = (u.searchParams.get('subject_id') || '').trim();
    const sOrigId = isHexObjectId(rawSubjObj)
      ? rawSubjObj
      : isHexObjectId(rawSubj)
        ? rawSubj
        : '';
    const sSlug = (
      opts?.subjectSlug ||
      u.searchParams.get('subject_slug') ||
      (!isHexObjectId(rawSubj) && rawSubj !== '[object Object]' ? rawSubj : '')
    ).trim();

    const rawTopicObj = (u.searchParams.get('topic_obj_id') || '').trim();
    const rawTopic = (u.searchParams.get('topic_id') || '').trim();
    const tOrigId = isHexObjectId(rawTopicObj)
      ? rawTopicObj
      : isHexObjectId(rawTopic)
        ? rawTopic
        : '';
    const tSlug = (
      opts?.topicSlug ||
      u.searchParams.get('topic_slug') ||
      (!isHexObjectId(rawTopic) ? rawTopic : '')
    ).trim();

    const sf = new URL('/play.php', 'https://s4-cdn.samfygros.com');
    sf.searchParams.set('video_url', rawVideoUrl);
    if (rawTitle) sf.searchParams.set('title', rawTitle.slice(0, 180));
    if (rawPoster && /^https?:\/\//i.test(rawPoster)) sf.searchParams.set('poster', rawPoster);
    sf.searchParams.set('video_id', vId);
    sf.searchParams.set('video_key', vKey);
    sf.searchParams.set('batch_id', bId);
    sf.searchParams.set('subject_id', sOrigId || sSlug || 'ABC');
    sf.searchParams.set('video_type', 'pw');
    if (sOrigId || sSlug) sf.searchParams.set('subject_id_original', sOrigId || sSlug);
    if (tOrigId || tSlug) sf.searchParams.set('topic_id', tOrigId || tSlug);
    if (sSlug) sf.searchParams.set('subject_slug', sSlug);
    if (tSlug) sf.searchParams.set('topic_slug', tSlug);
    return sf.toString();
  } catch {
    return null;
  }
}

function buildStudyRatnaPlayerUrl(
  playUrl: string,
  opts?: {
    title?: string;
    poster?: string;
    subjectSlug?: string;
    topicSlug?: string;
  },
): string | null {
  try {
    const sfUrl = buildSamfygrosIframeUrl(playUrl, opts);
    if (!sfUrl) {
      const u = new URL(playUrl);
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === 's2-cdn.studyratna.cc') {
        return u.toString();
      }
      return null;
    }
    const parsed = new URL(sfUrl);
    const sr = new URL('/play.php', 'https://s2-cdn.studyratna.cc');
    parsed.searchParams.forEach((value, key) => {
      sr.searchParams.set(key, value);
    });
    return sr.toString();
  } catch {
    return null;
  }
}

function isAllowedEmbedIframeUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 's2-cdn.studyratna.cc' ||
      h === 'stream.aryavidya.cc' ||
      (h === 'web.pwmarco.xyz' && u.pathname.startsWith('/watch'))
    );
  } catch {
    return false;
  }
}

function buildAryaVidyaPlayerUrl(
  playUrl: string,
  opts?: {
    title?: string;
    poster?: string;
    subjectSlug?: string;
    topicSlug?: string;
  },
): string | null {
  try {
    const sfUrl = buildSamfygrosIframeUrl(playUrl, opts);
    if (!sfUrl) {
      const u = new URL(playUrl);
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'stream.aryavidya.cc') {
        return u.toString();
      }
      return null;
    }
    const parsed = new URL(sfUrl);
    const av = new URL('/play.php', 'https://stream.aryavidya.cc');
    parsed.searchParams.forEach((value, key) => {
      if (key === 'video_key') return;
      av.searchParams.set(key, value);
    });
    av.searchParams.set('urlType', 'penpencilvdo');
    return av.toString();
  } catch {
    return null;
  }
}

function buildPwMarcoPlayerUrl(
  playUrl: string,
  opts?: {
    title?: string;
    poster?: string;
    subjectSlug?: string;
    topicSlug?: string;
  },
): string | null {
  try {
    const u = new URL(playUrl);
    if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'web.pwmarco.xyz' && u.pathname.startsWith('/watch')) {
      return u.toString();
    }
    const bId = (u.searchParams.get('batch_id') || u.searchParams.get('batchId') || '').trim();
    const vId = (
      u.searchParams.get('video_id') ||
      u.searchParams.get('videoId') ||
      u.searchParams.get('child_id') ||
      u.searchParams.get('ChildId') ||
      u.searchParams.get('scheduleId') ||
      ''
    ).trim();
    if (!bId || !vId || bId.startsWith('nt_')) return null;
    const sId = (
      opts?.subjectSlug ||
      u.searchParams.get('subject_slug') ||
      u.searchParams.get('SubjectId') ||
      u.searchParams.get('subject_id_original') ||
      u.searchParams.get('subject_id') ||
      ''
    ).trim();
    const tId = (
      u.searchParams.get('topic_id') ||
      u.searchParams.get('topicId') ||
      u.searchParams.get('topic_obj_id') ||
      ''
    ).trim();
    const rawTitle = (opts?.title || u.searchParams.get('title') || u.searchParams.get('video_name') || '').trim();
    const rawPoster = (opts?.poster || u.searchParams.get('poster') || u.searchParams.get('thumb') || u.searchParams.get('video_img') || '').trim();
    const pm = new URL('/watch', 'https://web.pwmarco.xyz');
    pm.searchParams.set('batchId', bId);
    if (sId) pm.searchParams.set('SubjectId', sId);
    pm.searchParams.set('ChildId', vId);
    pm.searchParams.set('videoId', vId);
    pm.searchParams.set('topicId', tId);
    pm.searchParams.set('scheduleId', vId);
    pm.searchParams.set('Type', 'penpencilvdo');
    pm.searchParams.set('VideoUrl', 'undefined');
    pm.searchParams.set('isLocked', 'true');
    if (rawTitle) pm.searchParams.set('title', rawTitle.slice(0, 180));
    if (rawPoster && /^https?:\/\//i.test(rawPoster)) pm.searchParams.set('thumb', rawPoster);
    return pm.toString();
  } catch {
    return null;
  }
}

function buildFallbackWebPlayerUrl(
  _playUrl: string,
  _title?: string,
): string | null {
  return null;
}

async function lockLandscapeOrientation(): Promise<void> {
  try {
    const ori = window.screen?.orientation as
      | (ScreenOrientation & { lock?: (mode: string) => Promise<void> })
      | undefined;
    if (ori && typeof ori.lock === 'function') {
      await ori.lock('landscape').catch(async () => {
        await ori.lock?.('landscape-primary').catch(() => {});
      });
    }
  } catch {
    // ignore
  }
}

function unlockOrientation(): void {
  try {
    if (window.screen?.orientation && typeof window.screen.orientation.unlock === 'function') {
      window.screen.orientation.unlock();
    }
  } catch {
    // ignore
  }
}

export function HexVideoPlayer({
  title,
  subtitle,
  poster,
  targetPlayUrl,
  offlineEntry = null,
  playlist,
  externalNotes = [],
  activeLectureId,
  batchId,
  subjectSlug,
  topicSlug,
  isCompleted = false,
  siteName = 'Study Ace',
  allowDownloads = true,
  enableTimelineSlides = true,
  enableNotes = true,
  onToggleCompleted,
  onProgressSave,
  onSelectLecture,
  onOpenPdf,
  onResolveAttachment,
  onDownloadSaved,
  onStatusNotify,
  onFallbackToClassicFrame,
  initialOpenDownload = false,
  onBack,
}: HexVideoPlayerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const activeObjectUrlsRef = useRef<string[]>([]);

  const isOfflineMode = Boolean(offlineEntry);
  const lectureKey = activeLectureId || offlineEntry?.lectureKey || targetPlayUrl;

  const hintDurationSec = useMemo<number>(() => {
    const activeItem = playlist.find(
      (it) => (it._id || it.videoDetails?._id) === activeLectureId,
    );
    return parseDurationStringToSec(activeItem?.videoDetails?.duration);
  }, [playlist, activeLectureId]);

  const samfygrosPrimaryUrl = useMemo<string | null>(
    () =>
      isOfflineMode
        ? null
        : buildSamfygrosIframeUrl(targetPlayUrl, {
            title,
            poster,
            subjectSlug,
            topicSlug,
          }),
    [isOfflineMode, targetPlayUrl, title, poster, subjectSlug, topicSlug],
  );
  const [samfygrosExternalUrl, setSamfygrosExternalUrl] = useState<string | null>(
    () => samfygrosPrimaryUrl,
  );
  const studyRatnaPrimaryUrl = useMemo<string | null>(
    () =>
      isOfflineMode
        ? null
        : buildStudyRatnaPlayerUrl(targetPlayUrl, {
            title,
            poster,
            subjectSlug,
            topicSlug,
          }),
    [isOfflineMode, targetPlayUrl, title, poster, subjectSlug, topicSlug],
  );
  const [studyRatnaExternalUrl, setStudyRatnaExternalUrl] = useState<string | null>(
    () => studyRatnaPrimaryUrl,
  );
  const aryaVidyaPrimaryUrl = useMemo<string | null>(
    () =>
      isOfflineMode
        ? null
        : buildAryaVidyaPlayerUrl(targetPlayUrl, {
            title,
            poster,
            subjectSlug,
            topicSlug,
          }),
    [isOfflineMode, targetPlayUrl, title, poster, subjectSlug, topicSlug],
  );
  const [aryaVidyaExternalUrl, setAryaVidyaExternalUrl] = useState<string | null>(
    () => aryaVidyaPrimaryUrl,
  );
  const pwMarcoPrimaryUrl = useMemo<string | null>(
    () =>
      isOfflineMode
        ? null
        : buildPwMarcoPlayerUrl(targetPlayUrl, {
            title,
            poster,
            subjectSlug,
            topicSlug,
          }),
    [isOfflineMode, targetPlayUrl, title, poster, subjectSlug, topicSlug],
  );
  const [pwMarcoExternalUrl, setPwMarcoExternalUrl] = useState<string | null>(
    () => pwMarcoPrimaryUrl,
  );

  const [extractNonce, setExtractNonce] = useState(0);
  const [extracting, setExtracting] = useState(!isOfflineMode);
  const [useIframeFallback, setUseIframeFallback] = useState(false);
  const [useBackupEmbedPlayer, setUseBackupEmbedPlayer] = useState(false);
  const [embedMenuOpen, setEmbedMenuOpen] = useState(false);
  const [backupPlayerUrl, setBackupPlayerUrl] = useState<string | null>(() =>
    buildFallbackWebPlayerUrl(targetPlayUrl, title),
  );
  const [resolvedStream, setResolvedStream] = useState<ResolvedStreamPayload | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);

  const [transportMode, setTransportMode] = useState<'direct' | 'proxy'>('proxy');
  const autoSwitchedRef = useRef(false);

  const [playerLoading, setPlayerLoading] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isHolding2x, setIsHolding2x] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(hintDurationSec);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);

  const lastValidDurationRef = useRef<number>(hintDurationSec);
  const pendingSeekRef = useRef<{ target: number; ts: number } | null>(null);
  const lastFragProgressAtRef = useRef<number>(0);

  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const [activeAutoQualityLabel, setActiveAutoQualityLabel] = useState<string>('');
  const [compressedQuality, setCompressedQuality] = useState<'360' | '240' | 'audio' | null>(null);
  const [audioRevisionMode, setAudioRevisionMode] = useState(false);
  const [compressedSeekNonce, setCompressedSeekNonce] = useState(0);
  const compressedOffsetRef = useRef(0);
  const [videoAspectRatio, setVideoAspectRatio] = useState<number>(16 / 9);
  const nativeMasterUrlRef = useRef<string>('');

  const [hudVisible, setHudVisible] = useState(true);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [hasStartedPlayback, setHasStartedPlayback] = useState(false);

  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 1280, h: 720 },
  );
  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;
  const isPortraitViewport = viewportSize.h > viewportSize.w;
  const shouldRotateLandscape = isFullscreen && isPortraitViewport;
  const isLandscapeStage = shouldRotateLandscape || !isPortraitViewport;

  useEffect(() => {
    setHasStartedPlayback(false);
  }, [lectureKey]);

  const [openMenu, setOpenMenu] = useState<'settings' | 'top' | null>(null);
  const [settingsSubView, setSettingsSubView] = useState<'main' | 'speed' | 'quality'>('main');
  const settingsListRef = useRef<HTMLDivElement>(null);

  // Split Drawer (Slides / Timeline | Attachments | Ask AI)
  const [sideDrawerTab, setSideDrawerTab] = useState<'slides' | 'attachments' | 'ai' | null>(null);
  const [lectureSlides, setLectureSlides] = useState<LectureSlideItem[]>([]);
  const [slidesLoading, setSlidesLoading] = useState(false);
  const [slidesLoadedKey, setSlidesLoadedKey] = useState('');
  const [pdfSlidesSourceUrl, setPdfSlidesSourceUrl] = useState<string | null>(null);
  const [pdfSlidesPageCount, setPdfSlidesPageCount] = useState<number>(0);
  // Split-Screen Inline Class Notes PDF Reader State
  const [splitPdfNote, setSplitPdfNote] = useState<ParsedNoteAttachment | null>(null);
  const [splitPdfUrl, setSplitPdfUrl] = useState<string | null>(null);
  const [splitPdfPages, setSplitPdfPages] = useState<number>(0);
  const [splitPdfLoading, setSplitPdfLoading] = useState(false);
  const [splitPdfZoom, setSplitPdfZoom] = useState(false);
  const [notesAccordionOpen, setNotesAccordionOpen] = useState(true);
  const [dppAccordionOpen, setDppAccordionOpen] = useState(true);
  const [showNextBanner, setShowNextBanner] = useState(false);

  const slidesLookupKey =
    batchId && subjectSlug && activeLectureId
      ? `${batchId}::${subjectSlug}::${activeLectureId}`
      : '';

  useEffect(() => {
    setPdfSlidesSourceUrl(null);
    setPdfSlidesPageCount(0);
    if (!slidesLookupKey) {
      setLectureSlides([]);
      setSlidesLoadedKey('');
      return;
    }
    const cached = lectureSlidesCache.get(slidesLookupKey);
    if (cached && cached.length > 0) {
      setLectureSlides(cached);
      setSlidesLoadedKey(slidesLookupKey);
      return;
    }
    setLectureSlides([]);
    setSlidesLoadedKey('');
  }, [slidesLookupKey]);

  const activeSlideIndex = useMemo(() => {
    if (lectureSlides.length === 0) return -1;
    let matched = -1;
    for (let i = 0; i < lectureSlides.length; i += 1) {
      const s = lectureSlides[i];
      if (s.hasTimestamp && s.timeSec <= currentTime + 1) {
        matched = i;
      }
    }
    return matched;
  }, [lectureSlides, currentTime]);

  // Direct Video Download & Get on Telegram Modal State
  const [downloadModalOpen, setDownloadModalOpen] = useState(Boolean(initialOpenDownload));
  const [moreLecturesExpanded, setMoreLecturesExpanded] = useState(true);
  useEffect(() => {
    if (initialOpenDownload && allowDownloads) {
      setDownloadModalOpen(true);
    }
  }, [initialOpenDownload, targetPlayUrl, allowDownloads]);
  const [videoDownloadState, setVideoDownloadState] = useState<{
    active: boolean;
    percent: number;
    completed: boolean;
  }>({ active: false, percent: 0, completed: false });

  const downloadingVideo = videoDownloadState.active;
  const downloadCompleted = videoDownloadState.completed;

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [seekRipple, setSeekRipple] = useState<{ dir: 'back' | 'fwd'; secs: number; key: number } | null>(null);

  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekRippleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSeekZoneRef = useRef<{ zone: 'left' | 'right'; expiresAt: number } | null>(null);
  const holding2xActiveRef = useRef(false);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const preHoldRateRef = useRef(1);
  const resumedLectureRef = useRef<string>('');
  const autoCompletedRef = useRef<string>('');
  const lastSavedSecRef = useRef(0);
  const lastUiSecondRef = useRef(-1);
  const lastBufferedUiRef = useRef(0);
  const silentStreamRefreshRef = useRef(0);
  const preferBackupOnRetryRef = useRef(false);
  const preferDirectHdRef = useRef(false);
  const recoveryResumeTimeRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; zone: 'left' | 'right' | 'center' }>({
    time: 0,
    zone: 'center',
  });

  useEffect(() => {
    setShowNextBanner(false);
    lastSavedSecRef.current = 0;
    lastUiSecondRef.current = -1;
    lastBufferedUiRef.current = 0;
    silentStreamRefreshRef.current = 0;
    preferBackupOnRetryRef.current = false;
    preferDirectHdRef.current = false;
    recoveryResumeTimeRef.current = null;
    holding2xActiveRef.current = false;
    activeSeekZoneRef.current = null;
    setIsHolding2x(false);
    setSeekRipple(null);
    if (seekRippleTimerRef.current) {
      clearTimeout(seekRippleTimerRef.current);
      seekRippleTimerRef.current = null;
    }
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
  }, [lectureKey]);

  // Lock background page scroll completely while player is open (fixes bottom bleed bug)
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const revokeObjectUrls = useCallback(() => {
    for (const u of activeObjectUrlsRef.current) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // ignore
      }
    }
    activeObjectUrlsRef.current = [];
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2000);
  }, []);

  const hudVisibleRef = useRef(hudVisible);
  hudVisibleRef.current = hudVisible;
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;
  const scrubTimeRef = useRef(scrubTime);
  scrubTimeRef.current = scrubTime;
  const downloadModalOpenRef = useRef(downloadModalOpen);
  downloadModalOpenRef.current = downloadModalOpen;
  const sideDrawerTabRef = useRef(sideDrawerTab);
  sideDrawerTabRef.current = sideDrawerTab;
  const pointerMovedRef = useRef(false);

  const hideHud = useCallback(() => {
    if (hudTimerRef.current) {
      clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
    setHudVisible(false);
    setOpenMenu(null);
  }, []);

  const revealHud = useCallback(() => {
    if (holding2xActiveRef.current) return;
    setHudVisible(true);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(() => {
      if (
        openMenuRef.current !== null ||
        scrubTimeRef.current !== null ||
        downloadModalOpenRef.current ||
        sideDrawerTabRef.current !== null
      ) {
        return;
      }
      if (videoRef.current && !videoRef.current.paused) {
        setHudVisible(false);
      }
    }, 5000);
  }, []);

  // Resolve online stream via fast parallel backend route
  useEffect(() => {
    if (offlineEntry) {
      setExtracting(false);
      setExtractError(null);
      setResolvedStream(null);
      return;
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    setResolvedStream(null);
    setExtractError(null);
    setPlaybackError(null);
    setUseIframeFallback(false);
    setSamfygrosExternalUrl(samfygrosPrimaryUrl);
    setStudyRatnaExternalUrl(studyRatnaPrimaryUrl);
    setAryaVidyaExternalUrl(aryaVidyaPrimaryUrl);
    setPwMarcoExternalUrl(pwMarcoPrimaryUrl);

    setUseBackupEmbedPlayer(false);
    setEmbedMenuOpen(false);
    const nextFallbackUrl = buildFallbackWebPlayerUrl(targetPlayUrl, title);
    setBackupPlayerUrl(nextFallbackUrl);

    setExtracting(true);
    if (recoveryResumeTimeRef.current === null) {
      setCurrentTime(0);
    }
    setDuration(hintDurationSec);
    lastValidDurationRef.current = hintDurationSec;
    pendingSeekRef.current = null;
    setBufferedTime(0);
    setQualities([]);
    setSelectedQuality(-1);
    setActiveAutoQualityLabel('');
    nativeMasterUrlRef.current = '';
    setVideoDownloadState({ active: false, percent: 0, completed: false });
    autoSwitchedRef.current = false;
    if (extractNonce === 0) {
      preferBackupOnRetryRef.current = false;
    }

    try {
      const u = new URL(targetPlayUrl);
      const vidType = (u.searchParams.get('video_type') || '').toLowerCase();
      const rawVidUrl = (u.searchParams.get('video_url') || '').trim();
      const isYoutubeUrl =
        vidType === 'youtube' ||
        /youtu\.?be|youtube\.com|youtube-nocookie\.com/i.test(rawVidUrl);
      if (isYoutubeUrl && rawVidUrl) {
        setResolvedStream({
          kind: 'youtube',
          manifestUrl: toYoutubeEmbedUrl(rawVidUrl),
          corsDirectAllowed: true,
        });
        setExtracting(false);
        return;
      }
    } catch {
      // ignore
    }

    const shouldPreferDirectStream = (p: ResolvedStreamPayload): boolean => {
      if (p.corsDirectAllowed || p.kind === 'youtube') return true;
      try {
        const h = new URL(p.manifestUrl).hostname.toLowerCase();
        const isStrictRefererHost =
          h === 'web.pwmarco.xyz' ||
          h.includes('testwave.cc') ||
          h.includes('studyratna.cc') ||
          h.endsWith('.de5.net');
        // Native <video src> MP4s do not require CORS headers — stream directly from original destination!
        if (p.kind === 'mp4' && !isStrictRefererHost) return true;
        const isKnownCorsBlocked =
          isStrictRefererHost ||
          h.includes('cloudfront.net') ||
          h === 'studyhulkpwlive.ai.studio' ||
          h === 'studyhulkxpw.ai.studio' ||
          h === 'asmultiverse.site' ||
          h.endsWith('.asmultiverse.site') ||
          h.includes('rolexcoderz.') ||
          h.includes('vidcloud.eu.org') ||
          (h.includes('studyparcham.in') && h !== 'proxy.studyparcham.in');
        return !isKnownCorsBlocked;
      } catch {
        return false;
      }
    };

    if (extractNonce === 0) {
      const cached = clientStreamCache.get(targetPlayUrl);
      if (cached && cached.expiresAt > Date.now()) {
        setResolvedStream(cached.payload);
        setTransportMode(shouldPreferDirectStream(cached.payload) ? 'direct' : 'proxy');
        setExtracting(false);
        return;
      }
    }

    interface StreamApiResponse {
      ok?: boolean;
      kind?: 'dash' | 'hls' | 'mp4' | 'youtube';
      manifestUrl?: string;
      fallbackManifestUrl?: string | null;
      fallbackKind?: 'dash' | 'hls' | 'mp4' | null;
      samfygrosPlayerUrl?: string | null;
      aryaVidyaPlayerUrl?: string | null;
      pwMarcoPlayerUrl?: string | null;
      clearKeys?: Record<string, string> | null;
      licenseUrl?: string | null;
      licenseToken?: string | null;
      refererHint?: string | null;
      corsDirectAllowed?: boolean;
      preparing?: boolean;
      progress?: number | null;
      fallbackToFrame?: boolean;
      error?: string;
    }

    const resolveStream = async (prepAttempt = 0) => {
      if (cancelled) return;
      try {
        // Join an in-flight tap-intent prewarm started onPointerDown (eliminates duplicate round-trip!)
        if (extractNonce === 0 && prepAttempt === 0) {
          const inflight = joinInflightStreamPrewarm(targetPlayUrl);
          if (inflight) {
            const joined = await inflight;
            if (cancelled) return;
            if (joined && joined.manifestUrl) {
              const cleanManifest = unwrapProxyUrl(joined.manifestUrl);
              const kind = joined.kind || (cleanManifest.includes('.m3u8') ? 'hls' : 'dash');
              const wasDeadEdge = joined.manifestUrl.includes('proxy.studyparcham.in');
              const payload: ResolvedStreamPayload = {
                ...joined,
                kind,
                manifestUrl: kind === 'youtube' ? toYoutubeEmbedUrl(cleanManifest) : cleanManifest,
                corsDirectAllowed: wasDeadEdge ? false : Boolean(joined.corsDirectAllowed),
              };
              setTransportMode(shouldPreferDirectStream(payload) ? 'direct' : 'proxy');
              setResolvedStream(payload);
              setExtractError(null);
              setExtracting(false);
              return;
            }
          }
        }

        const resolveStartAt = Date.now();
        const freshParam = extractNonce > 0 || prepAttempt > 0 ? '&fresh=1' : '';
        const skipPrimaryParam = preferBackupOnRetryRef.current ? '&skipPrimary=1' : '';
        const { data } = await fetchApiJson<StreamApiResponse>(
          `/api/vidcloud/resolve-stream?url=${encodeURIComponent(targetPlayUrl)}${freshParam}${skipPrimaryParam}`,
        );
        if (cancelled) return;

        if (data.samfygrosPlayerUrl || samfygrosPrimaryUrl) {
          setSamfygrosExternalUrl(data.samfygrosPlayerUrl || samfygrosPrimaryUrl || null);
        }
        if (data.aryaVidyaPlayerUrl || aryaVidyaPrimaryUrl) {
          setAryaVidyaExternalUrl(data.aryaVidyaPlayerUrl || aryaVidyaPrimaryUrl || null);
        }
        if (data.pwMarcoPlayerUrl || pwMarcoPrimaryUrl) {
          setPwMarcoExternalUrl(data.pwMarcoPlayerUrl || pwMarcoPrimaryUrl || null);
        }

        if (data.ok && data.manifestUrl) {
          const cleanManifest = unwrapProxyUrl(data.manifestUrl);
          const kind = data.kind || (cleanManifest.includes('.m3u8') ? 'hls' : 'dash');
          const wasDeadEdge = data.manifestUrl.includes('proxy.studyparcham.in');
          const payload: ResolvedStreamPayload = {
            kind,
            manifestUrl: kind === 'youtube' ? toYoutubeEmbedUrl(cleanManifest) : cleanManifest,
            fallbackManifestUrl: data.fallbackManifestUrl ? unwrapProxyUrl(data.fallbackManifestUrl) : null,
            fallbackKind: data.fallbackKind || null,
            clearKeys: data.clearKeys || null,
            licenseUrl: data.licenseUrl || null,
            licenseToken: data.licenseToken || null,
            refererHint: data.refererHint || null,
            corsDirectAllowed: wasDeadEdge ? false : Boolean(data.corsDirectAllowed),
          };
          cacheResolvedStream(targetPlayUrl, payload);
          setTransportMode(shouldPreferDirectStream(payload) ? 'direct' : 'proxy');
          setResolvedStream(payload);
          setExtractError(null);
          setExtracting(false);
          return;
        }

        if (data.preparing && prepAttempt < 4) {
          pollTimer = setTimeout(() => {
            if (!cancelled) void resolveStream(prepAttempt + 1);
          }, 1200);
          return;
        }

        if (data.fallbackToFrame && prepAttempt === 0) {
          setUseIframeFallback(true);
          return;
        }

        // Auto-retry up to 2 times cleanly with fresh=1 on transient upstream failover glitch before showing Playback Interrupted
        if (prepAttempt < 2) {
          if (preferBackupOnRetryRef.current) {
            preferBackupOnRetryRef.current = false;
          }
          clientStreamCache.delete(targetPlayUrl);
          const delayMs = prepAttempt === 0 ? (Date.now() - resolveStartAt < 3000 ? 250 : 400) : 650;
          pollTimer = setTimeout(() => {
            if (!cancelled) void resolveStream(prepAttempt + 1);
          }, delayMs);
          return;
        }

        setExtractError(
          sanitizeClientLog(
            data.error || 'Lecture stream is temporarily busy. Please tap Retry in a few seconds.',
          ),
        );
        setExtracting(false);
      } catch {
        if (cancelled) return;
        if (prepAttempt < 1) {
          pollTimer = setTimeout(() => {
            if (!cancelled) void resolveStream(prepAttempt + 1);
          }, 400);
          return;
        }
        setExtractError('Network error while unlocking lecture stream. Tap Retry.');
        setExtracting(false);
      }
    };

    void resolveStream(0);

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [
    targetPlayUrl,
    extractNonce,
    offlineEntry,
    onFallbackToClassicFrame,
    samfygrosPrimaryUrl,
    studyRatnaPrimaryUrl,
    aryaVidyaPrimaryUrl,
    pwMarcoPrimaryUrl,
    title,
  ]);

  // Listen for resolved stream emitted by hidden extractor frame if needed
  useEffect(() => {
    const handleMessage = (ev: MessageEvent) => {
      const data = ev.data as
        | {
            source?: string;
            type?: string;
            kind?: 'dash' | 'hls' | 'mp4' | 'youtube';
            manifestUrl?: string;
            clearKeys?: Record<string, string> | null;
            extraHeaders?: Record<string, string> | null;
            extraQuery?: string | null;
            message?: string;
          }
        | undefined;
      if (!data || data.source !== 'hexcloud-extractor') return;

      if (data.type === 'hexcloud:stream-resolved' && data.manifestUrl) {
        const cleanManifest = unwrapProxyUrl(data.manifestUrl);
        const payload: ResolvedStreamPayload = {
          kind: data.kind || (cleanManifest.includes('.m3u8') ? 'hls' : 'dash'),
          manifestUrl: data.kind === 'youtube' ? toYoutubeEmbedUrl(cleanManifest) : cleanManifest,
          clearKeys: data.clearKeys || null,
          extraHeaders: data.extraHeaders || null,
          extraQuery: data.extraQuery || null,
        };
        setResolvedStream(payload);
        setExtractError(null);
        setExtracting(false);
      } else if (data.type === 'hexcloud:stream-error') {
        const msg = data.message || 'Could not resolve lecture stream.';
        if (/token|not available|not found/i.test(msg) && extractNonce < 1) {
          setExtractNonce((n) => n + 1);
          return;
        }
        setExtractError(msg);
        setExtracting(false);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [extractNonce, onFallbackToClassicFrame]);

  useEffect(() => {
    if (!useIframeFallback || !extracting || resolvedStream || offlineEntry) return;
    const t = setTimeout(() => {
      setExtractError('Stream handshake took too long. Tap Retry.');
      setExtracting(false);
    }, 11500);
    return () => clearTimeout(t);
  }, [useIframeFallback, extracting, resolvedStream, offlineEntry, onFallbackToClassicFrame]);

  const cleanupEngines = useCallback(async () => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // ignore
      }
      hlsRef.current = null;
    }
    if (shakaRef.current) {
      const playerToDestroy = shakaRef.current;
      shakaRef.current = null;
      try {
        await playerToDestroy.destroy();
      } catch {
        // ignore
      }
    }
    activeOfflineVaultEntry = null;
    revokeObjectUrls();
  }, [revokeObjectUrls]);

  // Attach Offline or Online Engine (Shaka / HLS.js / Native)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (!offlineEntry && (!resolvedStream || resolvedStream.kind === 'youtube')) {
      void cleanupEngines();
      return;
    }

    let cancelled = false;
    setPlaybackError(null);
    setPlayerLoading(true);
    if (!compressedQuality) {
      setQualities([]);
      setSelectedQuality(-1);
      setActiveAutoQualityLabel('');
    }
    nativeMasterUrlRef.current = '';

    const startPlayback = async () => {
      await cleanupEngines();
      if (cancelled || !videoRef.current) return;

      // 0. Live Compressed Data Saver Mode (360p / 240p / Audio-Only via FFmpeg server pipeline)
      if (!offlineEntry && resolvedStream && resolvedStream.kind !== 'youtube' && compressedQuality) {
        const ref = resolvedStream.refererHint || 'https://s2-cdn.studyratna.cc/';
        const startAt = Math.max(0, Math.floor(compressedOffsetRef.current || 0));
        const compressUrl = `/api/stream/compress?url=${encodeURIComponent(resolvedStream.manifestUrl)}&referer=${encodeURIComponent(ref)}&q=${compressedQuality}&start=${startAt}`;
        const v = videoRef.current;
        const onCompressErr = () => {
          v.removeEventListener('error', onCompressErr);
          if (cancelled) return;
          const fallbackAt = compressedOffsetRef.current + (v.currentTime || 0);
          compressedOffsetRef.current = 0;
          setCompressedQuality(null);
          setSelectedQuality(-1);
          if (fallbackAt > 2) {
            saveResumePosition(lectureKey, fallbackAt, getEffectiveDuration());
            resumedLectureRef.current = '';
          }
          showToast(
            compressedQuality === 'audio'
              ? 'Audio stream busy — continuing in local Audio Mode'
              : 'Data Saver busy — switched to Original quality',
          );
        };
        v.addEventListener('error', onCompressErr, { once: true });
        v.src = compressUrl;
        v.load();
        v.playbackRate = playbackRate;
        setSelectedQuality(
          compressedQuality === 'audio' ? -100 : compressedQuality === '240' ? -240 : -360,
        );
        setPlayerLoading(false);
        v.play().catch(() => {
          if (!cancelled) {
            setPlayerLoading(false);
            setHudVisible(true);
          }
        });
        return;
      }

      // 1. Offline IndexedDB Playback
      if (offlineEntry) {
        try {
          if (offlineEntry.mode === 'mp4') {
            const url = URL.createObjectURL(offlineEntry.videoBlob);
            activeObjectUrlsRef.current.push(url);
            videoRef.current.src = url;
            videoRef.current.playbackRate = playbackRate;
            setPlayerLoading(false);
            void videoRef.current.play().catch(() => {});
            return;
          }

          if (offlineEntry.mode === 'hls-ts' && offlineEntry.hlsPlaylist && Hls.isSupported()) {
            const tsUrl = URL.createObjectURL(offlineEntry.videoBlob);
            const m3u8Content = offlineEntry.hlsPlaylist.replace(/__HEX_TS_BLOB__/g, tsUrl);
            const m3u8Blob = new Blob([m3u8Content], { type: 'application/vnd.apple.mpegurl' });
            const m3u8Url = URL.createObjectURL(m3u8Blob);
            activeObjectUrlsRef.current.push(tsUrl, m3u8Url);

            const hls = new Hls({ enableWorker: false });
            hlsRef.current = hls;
            hls.loadSource(m3u8Url);
            hls.attachMedia(videoRef.current);
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (cancelled) return;
              setPlayerLoading(false);
              if (videoRef.current) {
                videoRef.current.playbackRate = playbackRate;
                void videoRef.current.play().catch(() => {});
              }
            });
            return;
          }

          if (offlineEntry.mode === 'dash' && offlineEntry.mpdXml) {
            shaka.polyfill.installAll();
            ensureOfflineShakaScheme();
            activeOfflineVaultEntry = offlineEntry;

            const player = new shaka.Player();
            await player.attach(videoRef.current);
            if (cancelled) {
              await player.destroy();
              return;
            }
            shakaRef.current = player;

            if (offlineEntry.clearKeys && Object.keys(offlineEntry.clearKeys).length > 0) {
              player.configure({ drm: { clearKeys: offlineEntry.clearKeys } });
            }

            const mpdBlob = new Blob([offlineEntry.mpdXml], { type: 'application/dash+xml' });
            const mpdUrl = URL.createObjectURL(mpdBlob);
            activeObjectUrlsRef.current.push(mpdUrl);
            await player.load(mpdUrl);
            if (cancelled) return;
            setPlayerLoading(false);
            if (videoRef.current) {
              videoRef.current.playbackRate = playbackRate;
              void videoRef.current.play().catch(() => {});
            }
            return;
          }
        } catch (err) {
          if (cancelled) return;
          setPlayerLoading(false);
          setPlaybackError(err instanceof Error ? err.message : 'Unable to play offline video.');
        }
        return;
      }

      if (!resolvedStream) return;
      const { kind, manifestUrl, clearKeys, extraHeaders, extraQuery } = resolvedStream;

      const buildEffectiveUrl = (rawTarget: string): string => {
        if (rawTarget.startsWith('/api/s/')) return rawTarget;
        const unwrapped = unwrapProxyUrl(rawTarget);
        let finalTarget = unwrapped;
        try {
          const targetObj = new URL(unwrapped);
          const manifestObj = new URL(manifestUrl);
          const isStudyHulkLiveHost =
            targetObj.hostname.toLowerCase() === 'studyhulkpwlive.ai.studio';
          const querySeed = extraQuery || (isStudyHulkLiveHost ? '' : manifestObj.search);
          if (querySeed && targetObj.hostname === manifestObj.hostname && !targetObj.search) {
            finalTarget = `${unwrapped}${querySeed}`;
          }
        } catch {
          // ignore
        }

        const mustProxyTarget = (() => {
          try {
            const h = new URL(finalTarget).hostname.toLowerCase();
            return (
              h === 'studyhulkpwlive.ai.studio' ||
              h === 'studyhulkxpw.ai.studio' ||
              h === 'asmultiverse.site' ||
              h.endsWith('.asmultiverse.site') ||
              h === 'web.pwmarco.xyz' ||
              h.includes('studyratna.cc') ||
              (!resolvedStream.corsDirectAllowed && h.includes('samfygros.com')) ||
              (!resolvedStream.corsDirectAllowed && h.endsWith('.de5.net')) ||
              h.includes('testwave.cc') ||
              h.includes('rolexcoderz.') ||
              h.includes('vidcloud.eu.org') ||
              (h.includes('studyparcham.in') && h !== 'proxy.studyparcham.in')
            );
          } catch {
            return false;
          }
        })();

        const isPwMarcoTarget = (() => {
          try {
            return new URL(finalTarget).hostname.toLowerCase() === 'web.pwmarco.xyz';
          } catch {
            return false;
          }
        })();

        if (transportMode === 'proxy' || mustProxyTarget) {
          const ref = isPwMarcoTarget
            ? 'https://web.pwmarco.xyz/watch'
            : resolvedStream.refererHint || 'https://s2-cdn.studyratna.cc/';
          return `/api/proxy?url=${encodeURIComponent(finalTarget)}&referer=${encodeURIComponent(ref)}`;
        }
        return finalTarget;
      };

      const isPwMarcoManifest = (() => {
        try {
          return new URL(manifestUrl).hostname.toLowerCase() === 'web.pwmarco.xyz';
        } catch {
          return false;
        }
      })();

      const isProxyOnlyManifest = (() => {
        try {
          const h = new URL(manifestUrl).hostname.toLowerCase();
          return (
            isPwMarcoManifest ||
            (!resolvedStream.corsDirectAllowed && h.includes('cloudfront.net')) ||
            h === 'studyhulkpwlive.ai.studio' ||
            h === 'studyhulkxpw.ai.studio' ||
            h === 'asmultiverse.site' ||
            h.endsWith('.asmultiverse.site') ||
            h.includes('studyratna.cc') ||
            (!resolvedStream.corsDirectAllowed && h.endsWith('.de5.net')) ||
            (!resolvedStream.corsDirectAllowed && h.includes('samfygros.com')) ||
            h.includes('testwave.cc') ||
            h.includes('rolexcoderz.') ||
            h.includes('vidcloud.eu.org') ||
            (h.includes('studyparcham.in') && h !== 'proxy.studyparcham.in')
          );
        } catch {
          return false;
        }
      })();

      if (kind === 'dash') {
        try {
          shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) {
            throw new Error('This browser does not support DASH playback.');
          }

          const player = new shaka.Player();
          await player.attach(videoRef.current);
          if (cancelled) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;

          const savedShakaBw = readSavedBandwidthEstimate(680_000);
          const smoothStartShakaBw = Math.min(savedShakaBw, 480_000);
          const playerConfig: Record<string, unknown> = {
            streaming: {
              bufferingGoal: 50,
              rebufferingGoal: 0.4,
              bufferBehind: 30,
              segmentPrefetchLimit: 12,
              lowLatencyMode: false,
              startAtSegmentBoundary: false,
              stallEnabled: true,
              stallThreshold: 0.2,
              stallSkip: 0.1,
              ignoreTextStreamFailures: true,
              retryParameters: {
                maxAttempts: 6,
                baseDelay: 50,
                backoffFactor: 1.25,
                fuzzFactor: 0.1,
                timeout: 18000,
              },
            },
            manifest: {
              dash: {
                ignoreMinBufferTime: true,
                autoCorrectDrift: true,
              },
            },
            abr: {
              enabled: true,
              defaultBandwidthEstimate: smoothStartShakaBw,
              switchInterval: 5.0,
              bandwidthUpgradeTarget: 0.65,
              bandwidthDowngradeTarget: 0.88,
            },
          };

          const drmConfig: Record<string, unknown> = {};
          if (clearKeys && Object.keys(clearKeys).length > 0) {
            drmConfig.clearKeys = clearKeys;
          }
          if (resolvedStream.licenseUrl) {
            drmConfig.servers = {
              'com.widevine.alpha': resolvedStream.licenseUrl,
            };
          }
          if (Object.keys(drmConfig).length > 0) {
            playerConfig.drm = drmConfig;
          }
          player.configure(playerConfig);

          const ne = player.getNetworkingEngine();
          if (ne) {
            ne.registerRequestFilter((type, request) => {
              if (type === shaka.net.NetworkingEngine.RequestType.LICENSE) {
                if (resolvedStream.licenseToken) {
                  request.headers['pallycon-customdata-v2'] = resolvedStream.licenseToken;
                }
                return;
              }
              if (request.uris && request.uris.length > 0) {
                request.uris = request.uris.map((u) => buildEffectiveUrl(u));
                if (request.uris.some((u) => u.startsWith(window.location.origin) || u.startsWith('/'))) {
                  request.allowCrossSiteCredentials = true;
                }
              }
              if (extraHeaders) {
                for (const [hk, hv] of Object.entries(extraHeaders)) {
                  const lower = hk.toLowerCase();
                  if (lower !== 'referer' && lower !== 'origin' && lower !== 'user-agent') {
                    request.headers[hk] = hv;
                  }
                }
              }
            });

            ne.registerResponseFilter((_type, response) => {
              try {
                if (response.uri && response.uri.includes('/api/proxy?')) {
                  const u = new URL(response.uri, window.location.origin);
                  const real = u.searchParams.get('url');
                  if (real) response.uri = real;
                }
                if (response.originalUri && response.originalUri.includes('/api/proxy?')) {
                  const uo = new URL(response.originalUri, window.location.origin);
                  const realOrig = uo.searchParams.get('url');
                  if (realOrig) response.originalUri = realOrig;
                }
              } catch {
                // ignore
              }
            });
          }

          player.addEventListener('error', (event) => {
            if (cancelled) return;
            const errDetail = (
              event as unknown as {
                detail?: { code?: number; message?: string; severity?: number };
              }
            ).detail;
            // Ignore non-fatal Shaka RECOVERABLE warnings (severity === 1) — Shaka auto-recovers internally!
            if (errDetail?.severity === 1) {
              return;
            }
            const code = errDetail?.code;
            const currentPos = videoRef.current?.currentTime || 0;
            if (currentPos > 1.5) {
              recoveryResumeTimeRef.current = currentPos;
            }
            if (currentPos > 5) {
              saveResumePosition(lectureKey, currentPos, getEffectiveDuration());
            }
            const isDirectStreamVideo = manifestUrl.includes('streamvideo.co.in');
            const isCfEdgeDirect =
              isDirectStreamVideo || (Boolean(resolvedStream.corsDirectAllowed) && manifestUrl.includes('.de5.net'));
            if (!isCfEdgeDirect && !isProxyOnlyManifest && !autoSwitchedRef.current && code && code >= 1000 && code < 4000) {
              autoSwitchedRef.current = true;
              setTransportMode((prev) => (prev === 'proxy' ? 'direct' : 'proxy'));
              return;
            }
            if (resolvedStream.fallbackManifestUrl) {
              const fbUrl = resolvedStream.fallbackManifestUrl;
              const fbIsDe5OrStreamVideo = fbUrl.includes('.de5.net') || fbUrl.includes('streamvideo.co.in');
              setTransportMode(fbIsDe5OrStreamVideo ? 'direct' : 'proxy');
              setResolvedStream({
                ...resolvedStream,
                kind: resolvedStream.fallbackKind || 'dash',
                manifestUrl: fbUrl,
                fallbackManifestUrl: null,
                fallbackKind: null,
                corsDirectAllowed: fbIsDe5OrStreamVideo,
              });
              return;
            }
            // If playback already progressed (>20s) or direct CDN failed, trigger silent refresh with backup failover
            if (targetPlayUrl && (silentStreamRefreshRef.current < 1 || currentPos > 20)) {
              if (currentPos > 20) {
                silentStreamRefreshRef.current = 1;
              } else {
                silentStreamRefreshRef.current += 1;
                if (isDirectStreamVideo) preferBackupOnRetryRef.current = true;
              }
              resumedLectureRef.current = '';
              clientStreamCache.delete(targetPlayUrl);
              setExtractNonce((n) => n + 1);
              return;
            }
            setPlayerLoading(false);
            setPlaybackError(`Stream error${code ? ` (${code})` : ''}. Tap Retry.`);
          });

          const syncShakaQualities = () => {
            if (cancelled || !shakaRef.current) return;
            const tracks = shakaRef.current.getVariantTracks();
            if (!tracks || tracks.length === 0) return;
            const activeTrack = tracks.find((t) => t.active);
            if (activeTrack?.height) {
              setActiveAutoQualityLabel(`${activeTrack.height}p`);
            }
            const byKey = new Map<string, { id: number; label: string; bitrate: number; height: number }>();
            for (const tr of tracks) {
              const h = tr.height || 0;
              const bw = tr.bandwidth || 0;
              const label = h > 0 ? `${h}p` : bw > 0 ? `${Math.round(bw / 1000)}k` : 'HD';
              const key = h > 0 ? `h:${h}` : `b:${Math.round(bw / 10000)}`;
              const existing = byKey.get(key);
              if (!existing || bw > existing.bitrate) {
                byKey.set(key, { id: tr.id, label, bitrate: bw, height: h });
              }
            }
            const sorted = Array.from(byKey.values())
              .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate))
              .map(({ id, label, bitrate }) => ({ id, label, bitrate }));
            if (sorted.length > 0) {
              setQualities(sorted);
            }
            const estBw = shakaRef.current.getStats?.()?.estimatedBandwidth;
            if (typeof estBw === 'number' && estBw > 0) {
              saveBandwidthEstimate(estBw);
            }
          };

          player.addEventListener('trackschanged', syncShakaQualities);
          player.addEventListener('adaptation', syncShakaQualities);

          const shakaStartSec =
            recoveryResumeTimeRef.current !== null && recoveryResumeTimeRef.current > 1
              ? recoveryResumeTimeRef.current
              : undefined;
          await player.load(manifestUrl, shakaStartSec);
          if (cancelled) return;
          if (shakaStartSec !== undefined) {
            recoveryResumeTimeRef.current = null;
            resumedLectureRef.current = lectureKey;
            setCurrentTime(shakaStartSec);
          }
          syncShakaQualities();
          setPlayerLoading(false);
          if (videoRef.current) {
            videoRef.current.playbackRate = playbackRate;
            videoRef.current.play().catch(() => {
              // Autoplay blocked by browser — show video frame + Play button immediately
              if (!cancelled) {
                setPlayerLoading(false);
                setHasStartedPlayback(true);
                setHudVisible(true);
              }
            });
          }
        } catch (err) {
          if (cancelled) return;
          const isDirectStreamVideo = manifestUrl.includes('streamvideo.co.in');
          const isCfEdgeDirect =
            isDirectStreamVideo || (Boolean(resolvedStream.corsDirectAllowed) && manifestUrl.includes('.de5.net'));
          if (!isCfEdgeDirect && !isProxyOnlyManifest && !autoSwitchedRef.current) {
            autoSwitchedRef.current = true;
            setTransportMode((prev) => (prev === 'proxy' ? 'direct' : 'proxy'));
            return;
          }
          if (resolvedStream.fallbackManifestUrl) {
            const fbUrl = resolvedStream.fallbackManifestUrl;
            const fbKind = resolvedStream.fallbackKind || 'hls';
            const fbIsDe5OrStreamVideo = fbUrl.includes('.de5.net') || fbUrl.includes('streamvideo.co.in');
            setTransportMode(fbIsDe5OrStreamVideo ? 'direct' : 'proxy');
            setResolvedStream({
              ...resolvedStream,
              kind: fbKind,
              manifestUrl: fbUrl,
              clearKeys: fbKind === 'hls' ? null : resolvedStream.clearKeys,
              fallbackManifestUrl: null,
              fallbackKind: null,
              corsDirectAllowed: fbIsDe5OrStreamVideo,
            });
            return;
          }
          if (targetPlayUrl && silentStreamRefreshRef.current < 1) {
            silentStreamRefreshRef.current += 1;
            if (isDirectStreamVideo) preferBackupOnRetryRef.current = true;
            resumedLectureRef.current = '';
            clientStreamCache.delete(targetPlayUrl);
            setExtractNonce((n) => n + 1);
            return;
          }
          setPlayerLoading(false);
          setPlaybackError(err instanceof Error ? err.message : 'Unable to initialize playback.');
        }
        return;
      }

      if (kind === 'hls' && Hls.isSupported()) {
        const savedHlsBw = readSavedBandwidthEstimate(820_000);
        const isEdgeDirectHls =
          transportMode === 'direct' && manifestUrl.toLowerCase().includes('proxy.studyparcham.in');

        let liveEdgeSigQuery = '';
        let liveEdgeExpMs = isEdgeDirectHls ? parseCfPolicyExpiryMsClient(manifestUrl) : 0;
        let edgeSigInflight: Promise<void> | null = null;
        let edgeSigTimer: ReturnType<typeof setTimeout> | null = null;

        const scheduleEdgeSigRefresh = () => {
          if (!isEdgeDirectHls || cancelled) return;
          if (edgeSigTimer) {
            clearTimeout(edgeSigTimer);
            edgeSigTimer = null;
          }
          const delay = liveEdgeExpMs > Date.now()
            ? Math.max(8_000, liveEdgeExpMs - Date.now() - 40_000)
            : 70_000;
          edgeSigTimer = setTimeout(() => {
            if (!cancelled) void refreshEdgeSigNow();
          }, delay);
        };

        const refreshEdgeSigNow = async () => {
          if (!isEdgeDirectHls || cancelled) return;
          if (edgeSigInflight) return edgeSigInflight;
          edgeSigInflight = (async () => {
            try {
              const resp = await fetch(
                `/api/vidcloud/refresh-cf-sig?url=${encodeURIComponent(manifestUrl)}`,
                { credentials: 'same-origin' },
              );
              if (resp.ok) {
                const j = (await resp.json().catch(() => null)) as {
                  ok?: boolean;
                  signedQuery?: string;
                  expiresAtMs?: number;
                } | null;
                if (j?.ok && j.signedQuery) {
                  liveEdgeSigQuery = j.signedQuery;
                  liveEdgeExpMs =
                    j.expiresAtMs && j.expiresAtMs > Date.now()
                      ? j.expiresAtMs
                      : parseCfPolicyExpiryMsClient(`https://x/?${j.signedQuery.replace(/^\?/, '')}`) ||
                        Date.now() + 115_000;
                }
              }
            } catch {
              // keep previous sig and retry on next cycle
            } finally {
              edgeSigInflight = null;
              scheduleEdgeSigRefresh();
            }
          })();
          return edgeSigInflight;
        };

        if (isEdgeDirectHls) {
          scheduleEdgeSigRefresh();
        }

        const BaseHlsLoader = Hls.DefaultConfig.loader;
        class EdgeSigHlsLoader extends BaseHlsLoader {
          override load(
            context: Parameters<InstanceType<typeof BaseHlsLoader>['load']>[0],
            config: Parameters<InstanceType<typeof BaseHlsLoader>['load']>[1],
            callbacks: Parameters<InstanceType<typeof BaseHlsLoader>['load']>[2],
          ) {
            const origOnProgress = callbacks.onProgress;
            const origOnError = callbacks.onError;
            const isSpEdgeReq =
              isEdgeDirectHls && Boolean(context?.url && context.url.includes('proxy.studyparcham.in'));

            if (isSpEdgeReq) {
              if (liveEdgeExpMs > 0 && liveEdgeExpMs - Date.now() < 42_000) {
                void refreshEdgeSigNow();
              }
              if (liveEdgeSigQuery) {
                context.url = replaceCfSigClient(context.url, liveEdgeSigQuery);
              }
            }

            if (
              context?.url &&
              !context.url.startsWith('/') &&
              !context.url.startsWith('blob:') &&
              !context.url.startsWith('data:') &&
              !context.url.startsWith(window.location.origin)
            ) {
              context.url = buildEffectiveUrl(context.url);
            }

            const wrappedCallbacks = {
              ...callbacks,
              onProgress: (
                stats: Parameters<NonNullable<typeof origOnProgress>>[0],
                ctx: Parameters<NonNullable<typeof origOnProgress>>[1],
                data: Parameters<NonNullable<typeof origOnProgress>>[2],
                networkDetails: Parameters<NonNullable<typeof origOnProgress>>[3],
              ) => {
                lastFragProgressAtRef.current = Date.now();
                origOnProgress?.(stats, ctx, data, networkDetails);
              },
              onError: (
                response: { code: number; text: string },
                ctx: typeof context,
                networkDetails: Parameters<NonNullable<typeof origOnError>>[2],
                stats: Parameters<NonNullable<typeof origOnError>>[3],
              ) => {
                if (isSpEdgeReq && response && (response.code === 403 || response.code === 401)) {
                  void refreshEdgeSigNow();
                }
                origOnError(response, ctx, networkDetails, stats);
              },
            };
            super.load(context, config, wrappedCallbacks);
          }
        }

        // Turbo fast-start & zero-stutter HLS config:
        // Start on lightweight 360p (~520 kbps, ~220KB/chunk) for instant Frame-1 decode on mobile 4G,
        // smooth EWMA so fast RAM-cached bursts don't prematurely spike into heavy 720p oscillation loops,
        // and maintain a deep 45s-120s safety buffer so mobile network dips never cause rebuffering!
        const smoothHlsStartBw = Math.min(savedHlsBw, 480_000);
        const hlsRecoveryStartSec =
          recoveryResumeTimeRef.current !== null && recoveryResumeTimeRef.current > 1
            ? recoveryResumeTimeRef.current
            : -1;
        const hls = new Hls({
          enableWorker: true,
          progressive: true,
          lowLatencyMode: false,
          startPosition: hlsRecoveryStartSec,
          startLevel: -1,
          testBandwidth: false,
          capLevelToPlayerSize: false,
          capLevelOnFPSDrop: true,
          maxBufferLength: 60,
          maxMaxBufferLength: 150,
          backBufferLength: 30,
          maxBufferSize: 120 * 1000 * 1000,
          maxBufferHole: 0.5,
          highBufferWatchdogPeriod: 2,
          maxStarvationDelay: 1.5,
          maxLoadingDelay: 1.5,
          nudgeOffset: 0.1,
          nudgeMaxRetry: 14,
          startFragPrefetch: true,
          abrBandWidthFactor: 0.72,
          abrBandWidthUpFactor: 0.58,
          abrEwmaFastVoD: 3.5,
          abrEwmaSlowVoD: 8.5,
          abrEwmaDefaultEstimate: smoothHlsStartBw,
          liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 10,
          manifestLoadingTimeOut: 4500,
          manifestLoadingMaxRetry: 1,
          manifestLoadingRetryDelay: 120,
          levelLoadingTimeOut: 5000,
          levelLoadingMaxRetry: 2,
          levelLoadingRetryDelay: 120,
          fragLoadingTimeOut: 20000,
          fragLoadingMaxRetry: 4,
          fragLoadingRetryDelay: 120,
          loader: EdgeSigHlsLoader,
          xhrSetup: (xhr, reqUrl) => {
            if (reqUrl.startsWith('/') || reqUrl.startsWith(window.location.origin)) {
              xhr.withCredentials = true;
            }
            xhr.addEventListener('progress', () => {
              lastFragProgressAtRef.current = Date.now();
            });
          },
          fetchSetup: (context, initParams) => {
            const reqUrl = context.url || '';
            const isSameOrigin =
              reqUrl.startsWith('/') || reqUrl.startsWith(window.location.origin);
            return new Request(reqUrl, {
              ...initParams,
              credentials: isSameOrigin ? 'same-origin' : 'omit',
              referrerPolicy: isSameOrigin ? 'strict-origin-when-cross-origin' : 'no-referrer',
            });
          },
        });
        hls.on(Hls.Events.DESTROYING, () => {
          if (edgeSigTimer) {
            clearTimeout(edgeSigTimer);
            edgeSigTimer = null;
          }
        });
        hlsRef.current = hls;
        lastFragProgressAtRef.current = Date.now();
        let hlsMediaRecoverCount = 0;
        let hlsNetRecoverCount = 0;
        let startupChecks = 0;
        let startupWatchdog: ReturnType<typeof setTimeout> | null = null;
        const scheduleStartupWatchdog = (delayMs: number) => {
          if (startupWatchdog) clearTimeout(startupWatchdog);
          startupWatchdog = setTimeout(() => {
            if (cancelled || hlsRef.current !== hls) return;
            const v = videoRef.current;
            if (v && v.readyState >= 2) {
              setPlayerLoading(false);
              setHasStartedPlayback(true);
              setHudVisible(true);
              return;
            }
            // Allow one extra grace check if bytes arrived recently
            if (Date.now() - lastFragProgressAtRef.current < 4500 && startupChecks < 2) {
              startupChecks += 1;
              scheduleStartupWatchdog(4500);
              return;
            }
            if (v && v.readyState < 2 && v.currentTime < 0.2) {
              if (resolvedStream.fallbackManifestUrl) {
                const fbUrl = resolvedStream.fallbackManifestUrl;
                const fbIsDe5 = fbUrl.includes('.de5.net');
                const fbIsStreamVideo = fbUrl.includes('streamvideo.co.in');
                const fbIsCfEdge = fbIsDe5 || fbIsStreamVideo;
                autoSwitchedRef.current = false;
                setTransportMode(fbIsCfEdge ? 'direct' : 'proxy');
                setResolvedStream({
                  ...resolvedStream,
                  kind: resolvedStream.fallbackKind || (fbIsStreamVideo ? 'mp4' : 'hls'),
                  manifestUrl: fbUrl,
                  fallbackManifestUrl: null,
                  fallbackKind: null,
                  corsDirectAllowed: fbIsCfEdge,
                  refererHint: fbIsDe5
                    ? 'https://stream.aryavidya.cc/'
                    : fbIsStreamVideo
                      ? 'https://pwratna.akkistudyx.in/'
                      : resolvedStream.refererHint,
                });
                return;
              }
              const isDirectCfOnly =
                manifestUrl.includes('streamvideo.co.in') ||
                (Boolean(resolvedStream.corsDirectAllowed) && manifestUrl.includes('.de5.net'));
              if (targetPlayUrl && silentStreamRefreshRef.current < 1 && !isDirectCfOnly) {
                silentStreamRefreshRef.current += 1;
                clientStreamCache.delete(targetPlayUrl);
                setExtractNonce((n) => n + 1);
              } else {
                setPlayerLoading(false);
                setPlaybackError('Stream is taking too long to start. Tap Retry or open AryaVidya Player.');
              }
            }
          }, delayMs);
        };
        scheduleStartupWatchdog(7500);
        const clearStartupWatchdog = () => {
          if (startupWatchdog) {
            clearTimeout(startupWatchdog);
            startupWatchdog = null;
          }
        };
        const bumpFragProgress = () => {
          lastFragProgressAtRef.current = Date.now();
        };
        const markMediaProgress = () => {
          lastFragProgressAtRef.current = Date.now();
          clearStartupWatchdog();
          const v = videoRef.current;
          if (!cancelled && v && v.readyState >= 2) {
            setPlayerLoading(false);
            setHasStartedPlayback(true);
          }
        };
        hls.on(Hls.Events.MANIFEST_LOADED, bumpFragProgress);
        hls.on(Hls.Events.LEVEL_LOADED, bumpFragProgress);
        hls.on(Hls.Events.KEY_LOADED, bumpFragProgress);
        hls.on(Hls.Events.FRAG_LOADING, bumpFragProgress);
        hls.on(Hls.Events.BUFFER_APPENDING, bumpFragProgress);
        hls.on(Hls.Events.FRAG_LOADED, bumpFragProgress);
        hls.on(Hls.Events.FRAG_PARSED, markMediaProgress);
        hls.on(Hls.Events.BUFFER_APPENDED, markMediaProgress);
        hls.on(Hls.Events.FRAG_BUFFERED, markMediaProgress);
        hls.on(Hls.Events.DESTROYING, clearStartupWatchdog);
        hls.loadSource(buildEffectiveUrl(manifestUrl));
        hls.attachMedia(videoRef.current);

        const inferLevelHeight = (lvl: {
          height?: number;
          name?: string;
          attrs?: Record<string, string>;
          url?: string | string[];
        }): number => {
          if (lvl.height && lvl.height > 0) return lvl.height;
          const attrRes = lvl.attrs?.RESOLUTION || '';
          const resMatch = /\d+x(\d{3,4})/i.exec(attrRes);
          if (resMatch?.[1]) return Number(resMatch[1]) || 0;
          const attrName = lvl.attrs?.NAME || lvl.name || '';
          const nameMatch = /(1080|720|540|480|360|240|144)/.exec(attrName);
          if (nameMatch?.[1]) return Number(nameMatch[1]) || 0;
          const rawUrlStr = Array.isArray(lvl.url) ? lvl.url[0] || '' : lvl.url || '';
          let urlStr = rawUrlStr;
          try {
            urlStr = decodeURIComponent(rawUrlStr);
          } catch {
            // keep raw
          }
          const urlMatch = /(?:^|\/|_|-)(1080|720|540|480|360|240|144)p?(?:\/|_|-|\.)/i.exec(urlStr);
          if (urlMatch?.[1]) return Number(urlMatch[1]) || 0;
          return 0;
        };

        const syncHlsQualities = () => {
          if (cancelled || !hlsRef.current) return;
          const rawLevels = hlsRef.current.levels || [];
          if (rawLevels.length === 0) return;

          const curIdx = hlsRef.current.currentLevel;
          if (curIdx >= 0 && rawLevels[curIdx]) {
            const curH = inferLevelHeight(rawLevels[curIdx]) || videoRef.current?.videoHeight || 0;
            if (curH > 0) setActiveAutoQualityLabel(`${curH}p`);
          }

          const byKey = new Map<string, { id: number; label: string; bitrate: number; height: number }>();
          rawLevels.forEach((lvl, idx) => {
            const h = inferLevelHeight(lvl);
            const bw = lvl.bitrate || 0;
            const fallbackH = rawLevels.length === 1 ? videoRef.current?.videoHeight || 0 : 0;
            const effectiveH = h || fallbackH;
            const label =
              effectiveH > 0
                ? `${effectiveH}p`
                : bw > 0
                  ? `${Math.round(bw / 1000)}k`
                  : rawLevels.length === 1
                    ? 'HD'
                    : `Q${idx + 1}`;
            const key = effectiveH > 0 ? `h:${effectiveH}` : `idx:${idx}`;
            const existing = byKey.get(key);
            if (!existing || bw > existing.bitrate) {
              byKey.set(key, { id: idx, label, bitrate: bw, height: effectiveH });
            }
          });
          const sorted = Array.from(byKey.values())
            .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate))
            .map(({ id, label, bitrate }) => ({ id, label, bitrate }));
          if (sorted.length > 0) {
            setQualities(sorted);
          }
          return sorted;
        };

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled) return;
          syncHlsQualities();
          setPlayerLoading(false);
          if (videoRef.current) {
            videoRef.current.playbackRate = playbackRate;
            videoRef.current.play().catch(() => {
              if (!cancelled) {
                setPlayerLoading(false);
                setHasStartedPlayback(true);
                setHudVisible(true);
              }
            });
          }
        });

        hls.on(Hls.Events.MANIFEST_LOADED, syncHlsQualities);
        hls.on(Hls.Events.LEVEL_UPDATED, syncHlsQualities);
        hls.on(Hls.Events.LEVEL_SWITCHED, syncHlsQualities);

        hls.on(Hls.Events.LEVEL_LOADED, (_ev, data) => {
          if (cancelled) return;
          syncHlsQualities();
          const totalDur = data?.details?.totalduration;
          if (typeof totalDur === 'number' && Number.isFinite(totalDur) && totalDur > 1) {
            lastValidDurationRef.current = Math.max(lastValidDurationRef.current, totalDur);
            setDuration((prev: number) => (prev > 1 && Math.abs(prev - totalDur) < 2 ? prev : totalDur));
          }
        });

        hls.on(Hls.Events.FRAG_LOADED, () => {
          if (cancelled || !hlsRef.current) return;
          const bw = hlsRef.current.bandwidthEstimate;
          if (typeof bw === 'number' && bw > 0) {
            saveBandwidthEstimate(bw);
          }
        });

        hls.on(Hls.Events.ERROR, (_ev, data) => {
          if (cancelled) return;
          const httpCode = Number(data?.response?.code || 0);
          const isAuthExpiredCode = httpCode === 401 || httpCode === 403 || httpCode === 410;
          const isCriticalManifestOrKeyErr =
            data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
            data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
            data.details === Hls.ErrorDetails.KEY_LOAD_ERROR;

          // Immediate <100ms recovery ONLY on expired manifest/key/fatal 401/403/410 — never on transient non-fatal chunk blips!
          if (isAuthExpiredCode && (data.fatal || isCriticalManifestOrKeyErr)) {
            const currentPos = videoRef.current?.currentTime || 0;
            const maxRefreshes = currentPos > 20 ? 3 : 1;
            if (resolvedStream.fallbackManifestUrl && currentPos <= 2) {
              clearStartupWatchdog();
              const fbUrl = resolvedStream.fallbackManifestUrl;
              const fbIsDe5 = fbUrl.includes('.de5.net');
              const fbIsStreamVideo = fbUrl.includes('streamvideo.co.in');
              const fbIsCfEdge = fbIsDe5 || fbIsStreamVideo;
              autoSwitchedRef.current = false;
              setTransportMode(fbIsCfEdge ? 'direct' : 'proxy');
              setResolvedStream({
                ...resolvedStream,
                kind: resolvedStream.fallbackKind || (fbIsStreamVideo ? 'mp4' : 'hls'),
                manifestUrl: fbUrl,
                fallbackManifestUrl: null,
                fallbackKind: null,
                corsDirectAllowed: fbIsCfEdge,
                refererHint: fbIsDe5
                  ? 'https://stream.aryavidya.cc/'
                  : fbIsStreamVideo
                    ? 'https://pwratna.akkistudyx.in/'
                    : resolvedStream.refererHint,
              });
              return;
            }
            const isDirectCfOnly =
              manifestUrl.includes('streamvideo.co.in') ||
              (Boolean(resolvedStream.corsDirectAllowed) && manifestUrl.includes('.de5.net'));
            if (targetPlayUrl && silentStreamRefreshRef.current < maxRefreshes && (!isDirectCfOnly || currentPos > 20)) {
              clearStartupWatchdog();
              if (currentPos > 1.5) {
                recoveryResumeTimeRef.current = currentPos;
              }
              if (currentPos > 5) {
                saveResumePosition(lectureKey, currentPos, getEffectiveDuration());
              }
              silentStreamRefreshRef.current += 1;
              resumedLectureRef.current = '';
              clientStreamCache.delete(targetPlayUrl);
              setExtractNonce((n) => n + 1);
              return;
            }
          }
          if (!data.fatal) return;
          clearStartupWatchdog();
          const currentPos = videoRef.current?.currentTime || 0;
          if (currentPos > 1.5) {
            recoveryResumeTimeRef.current = currentPos;
          }
          if (currentPos > 5) {
            saveResumePosition(lectureKey, currentPos, getEffectiveDuration());
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && hlsMediaRecoverCount < 3) {
            hlsMediaRecoverCount += 1;
            hls.recoverMediaError();
            return;
          }
          const isDirectCfBlocked =
            manifestUrl.includes('streamvideo.co.in') ||
            (Boolean(resolvedStream.corsDirectAllowed) && manifestUrl.includes('.de5.net'));
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (isDirectCfBlocked) {
              if (resolvedStream.fallbackManifestUrl) {
                const fbUrl = resolvedStream.fallbackManifestUrl;
                const fbIsDe5 = fbUrl.includes('.de5.net');
                const fbIsStreamVideo = fbUrl.includes('streamvideo.co.in');
                const fbIsCfEdge = fbIsDe5 || fbIsStreamVideo;
                autoSwitchedRef.current = false;
                setTransportMode(fbIsCfEdge ? 'direct' : 'proxy');
                setResolvedStream({
                  ...resolvedStream,
                  kind: resolvedStream.fallbackKind || (fbIsStreamVideo ? 'mp4' : 'hls'),
                  manifestUrl: fbUrl,
                  fallbackManifestUrl: null,
                  fallbackKind: null,
                  corsDirectAllowed: fbIsCfEdge,
                  refererHint: fbIsDe5
                    ? 'https://stream.aryavidya.cc/'
                    : fbIsStreamVideo
                      ? 'https://pwratna.akkistudyx.in/'
                      : resolvedStream.refererHint,
                });
                return;
              }
              setPlayerLoading(false);
              setPlaybackError('Stream could not load directly. Tap Retry or open AryaVidya Player.');
              return;
            }
            if (!isProxyOnlyManifest && !autoSwitchedRef.current && transportMode === 'direct') {
              autoSwitchedRef.current = true;
              setTransportMode('proxy');
              return;
            }
            if (hlsNetRecoverCount < 2) {
              hlsNetRecoverCount += 1;
              hls.startLoad(currentPos > 1 ? currentPos : -1);
              return;
            }
            if (!isProxyOnlyManifest && !autoSwitchedRef.current) {
              autoSwitchedRef.current = true;
              setTransportMode((prev) => (prev === 'proxy' ? 'direct' : 'proxy'));
              return;
            }
          }
          if (resolvedStream.fallbackManifestUrl) {
            const fbUrl = resolvedStream.fallbackManifestUrl;
            const fbIsDe5 = fbUrl.includes('.de5.net');
            const fbIsStreamVideo = fbUrl.includes('streamvideo.co.in');
            const fbIsCfEdge = fbIsDe5 || fbIsStreamVideo;
            autoSwitchedRef.current = false;
            setTransportMode(fbIsCfEdge ? 'direct' : 'proxy');
            setResolvedStream({
              ...resolvedStream,
              kind: resolvedStream.fallbackKind || (fbIsStreamVideo ? 'mp4' : 'dash'),
              manifestUrl: fbUrl,
              fallbackManifestUrl: null,
              fallbackKind: null,
              corsDirectAllowed: fbIsCfEdge,
              refererHint: fbIsDe5
                ? 'https://stream.aryavidya.cc/'
                : fbIsStreamVideo
                  ? 'https://pwratna.akkistudyx.in/'
                  : resolvedStream.refererHint,
            });
            return;
          }
          if (targetPlayUrl && silentStreamRefreshRef.current < 1 && !isDirectCfBlocked) {
            silentStreamRefreshRef.current += 1;
            resumedLectureRef.current = '';
            clientStreamCache.delete(targetPlayUrl);
            setExtractNonce((n) => n + 1);
            return;
          }
          setPlayerLoading(false);
          setPlaybackError('Stream failed to load. Tap Retry or open AryaVidya Player.');
        });
        return;
      }

      // Native HLS (iOS/Safari) or direct MP4 playback — try direct original destination first, auto-fallback cleanly on error
      const effectiveNativeUrl = buildEffectiveUrl(manifestUrl);
      nativeMasterUrlRef.current = effectiveNativeUrl;
      const vidEl = videoRef.current;
      vidEl.setAttribute('referrerpolicy', 'no-referrer');
      vidEl.src = effectiveNativeUrl;
      vidEl.load();
      vidEl.playbackRate = playbackRate;
      const nativeWatchdog = setTimeout(() => {
        if (cancelled || videoRef.current !== vidEl) return;
        if (vidEl.readyState >= 2 || vidEl.currentTime > 0.1) return;
        if (resolvedStream.fallbackManifestUrl) {
          const fbUrl = resolvedStream.fallbackManifestUrl;
          const fbIsDe5 = fbUrl.includes('.de5.net');
          const fbIsStreamVideo = fbUrl.includes('streamvideo.co.in');
          const fbIsCfEdge = fbIsDe5 || fbIsStreamVideo;
          autoSwitchedRef.current = false;
          setTransportMode(fbIsCfEdge ? 'direct' : 'proxy');
          setResolvedStream({
            ...resolvedStream,
            kind: resolvedStream.fallbackKind || (fbIsStreamVideo ? 'mp4' : 'hls'),
            manifestUrl: fbUrl,
            fallbackManifestUrl: null,
            fallbackKind: null,
            corsDirectAllowed: fbIsCfEdge,
            refererHint: fbIsDe5
              ? 'https://stream.aryavidya.cc/'
              : fbIsStreamVideo
                ? 'https://pwratna.akkistudyx.in/'
                : resolvedStream.refererHint,
          });
          return;
        }
        setPlayerLoading(false);
        setPlaybackError('Stream is taking too long to start. Tap Retry or open AryaVidya Player.');
      }, 8000);
      const clearNativeWatchdog = () => {
        clearTimeout(nativeWatchdog);
        vidEl.removeEventListener('loadeddata', clearNativeWatchdog);
        vidEl.removeEventListener('canplay', clearNativeWatchdog);
        vidEl.removeEventListener('playing', clearNativeWatchdog);
        vidEl.removeEventListener('error', clearNativeWatchdog);
        vidEl.removeEventListener('abort', clearNativeWatchdog);
      };
      vidEl.addEventListener('loadeddata', clearNativeWatchdog);
      vidEl.addEventListener('canplay', clearNativeWatchdog);
      vidEl.addEventListener('playing', clearNativeWatchdog);
      vidEl.addEventListener('error', clearNativeWatchdog);
      vidEl.addEventListener('abort', clearNativeWatchdog);
      vidEl.play().catch(() => {
        if (!cancelled) {
          setPlayerLoading(false);
          setHudVisible(true);
        }
      });

      // Populate multi-quality variants on iOS/Safari native HLS by parsing #EXT-X-STREAM-INF
      if (kind === 'hls') {
        void (async () => {
          try {
            const resp = await fetch(effectiveNativeUrl, { cache: 'no-store' });
            if (!resp.ok || cancelled) return;
            const text = await resp.text();
            if (cancelled || !text.trimStart().startsWith('#EXTM3U')) return;
            const lines = text.split(/\r?\n/);
            const byKey = new Map<string, { id: number; label: string; bitrate: number; height: number; url: string }>();
            for (let i = 0; i < lines.length; i += 1) {
              const line = lines[i].trim();
              if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
              const resMatch = /RESOLUTION=\d+x(\d+)/i.exec(line);
              const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
              const nameMatch = /NAME="([^"]+)"/i.exec(line);
              let nextUri = '';
              for (let j = i + 1; j < lines.length; j += 1) {
                const cand = lines[j].trim();
                if (cand && !cand.startsWith('#')) {
                  nextUri = cand;
                  break;
                }
              }
              if (!nextUri) continue;
              const h =
                (resMatch?.[1] ? Number(resMatch[1]) : 0) ||
                (nameMatch?.[1] ? Number(/(1080|720|540|480|360|240|144)/.exec(nameMatch[1])?.[1] || 0) : 0);
              const bw = bwMatch?.[1] ? Number(bwMatch[1]) : 0;
              const label = h > 0 ? `${h}p` : bw > 0 ? `${Math.round(bw / 1000)}k` : `Q${byKey.size + 1}`;
              const key = h > 0 ? `h:${h}` : `idx:${i}`;
              const variantUrl = nextUri.startsWith('/api/proxy?')
                ? `${window.location.origin}${nextUri}`
                : buildEffectiveUrl(new URL(nextUri, manifestUrl).toString());
              const existing = byKey.get(key);
              if (!existing || bw > existing.bitrate) {
                byKey.set(key, { id: i + 1, label, bitrate: bw, height: h, url: variantUrl });
              }
            }
            const parsedList = Array.from(byKey.values())
              .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate))
              .map(({ id, label, bitrate, url }) => ({ id, label, bitrate, url }));
            if (!cancelled && parsedList.length > 0) {
              setQualities(parsedList);
            }
          } catch {
            // fallback to videoHeight metadata
          }
        })();
      }
    };

    void startPlayback();

    return () => {
      cancelled = true;
      void cleanupEngines();
    };
  }, [offlineEntry, resolvedStream, transportMode, compressedQuality, compressedSeekNonce, cleanupEngines]);

  // Automatic mid-video stall recovery watchdog: ONLY runs after playback has started (never interrupts initial startup!)
  useEffect(() => {
    if (offlineEntry || !resolvedStream || resolvedStream.kind === 'youtube') return;
    if (!hasStartedPlayback || !playerLoading || extracting || extractError || playbackError) return;
    const startTime = videoRef.current?.currentTime ?? 0;
    let active = true;
    let watchdog: ReturnType<typeof setTimeout> | null = null;

    const checkStall = () => {
      if (!active) return;
      const v = videoRef.current;
      if (!v || v.paused || v.ended) return;
      // If playback already progressed or enough buffer is ready, clear loading state cleanly
      if (Math.abs(v.currentTime - startTime) > 0.25 || v.readyState >= 3) {
        setPlayerLoading(false);
        return;
      }
      // If HLS segment bytes arrived within the last 12 seconds, keep waiting peacefully
      if (hlsRef.current && Date.now() - lastFragProgressAtRef.current < 12000) {
        watchdog = setTimeout(checkStall, 6000);
        return;
      }
      if (hlsRef.current) {
        try {
          lastFragProgressAtRef.current = Date.now();
          hlsRef.current.startLoad(v.currentTime > 1 ? v.currentTime : -1);
        } catch {
          // ignore
        }
      }
    };

    watchdog = setTimeout(checkStall, 16000);
    return () => {
      active = false;
      if (watchdog) clearTimeout(watchdog);
    };
  }, [
    offlineEntry,
    resolvedStream,
    hasStartedPlayback,
    playerLoading,
    extracting,
    extractError,
    playbackError,
  ]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = isHolding2x ? 2 : playbackRate;
    }
  }, [playbackRate, isHolding2x]);

  useEffect(() => {
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const syncViewport = () => {
      const vv = window.visualViewport;
      const w = Math.round(vv?.width || window.innerWidth);
      const h = Math.round(vv?.height || window.innerHeight);
      setViewportSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    const syncViewportSettled = () => {
      syncViewport();
      requestAnimationFrame(syncViewport);
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(syncViewport, 180);
    };
    window.addEventListener('resize', syncViewportSettled);
    window.addEventListener('orientationchange', syncViewportSettled);
    window.visualViewport?.addEventListener('resize', syncViewport);
    const onFsChange = () => {
      const fsActive = Boolean(
        document.fullscreenElement ||
          (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement,
      );
      setIsNativeFullscreen(fsActive);
      if (fsActive) {
        void lockLandscapeOrientation();
      } else {
        setIsPseudoFullscreen(false);
        unlockOrientation();
      }
      syncViewportSettled();
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      window.removeEventListener('resize', syncViewportSettled);
      window.removeEventListener('orientationchange', syncViewportSettled);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      unlockOrientation();
    };
  }, []);

  useEffect(() => {
    return () => {
      // NOTE: Do NOT cancel background downloads on unmount so lectures continue downloading in background!
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (seekRippleTimerRef.current) clearTimeout(seekRippleTimerRef.current);
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      if (videoRef.current && videoRef.current.currentTime > 10) {
        saveResumePosition(lectureKey, videoRef.current.currentTime, videoRef.current.duration);
        onProgressSave?.(lectureKey, videoRef.current.currentTime, videoRef.current.duration);
      }
    };
  }, [lectureKey, onProgressSave]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    hapticTap();
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
    revealHud();
  }, [revealHud]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    hapticTap();
    v.muted = !v.muted;
    setIsMuted(v.muted);
    showToast(v.muted ? 'Muted' : 'Sound On');
    revealHud();
  }, [revealHud, showToast]);

  const getEffectiveDuration = useCallback((): number => {
    const v = videoRef.current;
    const vDur = v && Number.isFinite(v.duration) && v.duration > 1 ? v.duration : 0;
    let shakaEnd = 0;
    try {
      const rng = shakaRef.current?.seekRange();
      if (rng && Number.isFinite(rng.end) && rng.end > 1) shakaEnd = rng.end;
    } catch {
      // ignore
    }
    return Math.max(vDur, shakaEnd, duration, lastValidDurationRef.current, hintDurationSec, 0);
  }, [duration, hintDurationSec]);

  const commitSeekTo = useCallback(
    (rawTarget: number) => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(rawTarget)) return;
      const effDur = getEffectiveDuration();
      const maxD = effDur > 1 ? Math.max(0, effDur - 0.5) : Infinity;
      const next = Math.max(0, Math.min(maxD, rawTarget));
      pendingSeekRef.current = { target: next, ts: Date.now() };
      setCurrentTime(next);
      if (compressedQuality) {
        compressedOffsetRef.current = next;
        setCompressedSeekNonce((n) => n + 1);
        return;
      }
      try {
        v.currentTime = next;
      } catch {
        // ignore if media not yet ready
      }
    },
    [compressedQuality, getEffectiveDuration],
  );

  const seekBy = useCallback(
    (delta: number, shouldRevealHud = true) => {
      const v = videoRef.current;
      if (!v) return;
      hapticTap();
      const pending = pendingSeekRef.current;
      const livePos = compressedQuality
        ? compressedOffsetRef.current + (v.currentTime || 0)
        : v.currentTime > 0 || currentTime === 0
          ? v.currentTime
          : currentTime;
      const baseTime =
        pending && Date.now() - pending.ts < 1800
          ? pending.target
          : livePos;
      const effDur = getEffectiveDuration();
      const maxD = effDur > 1 ? Math.max(0, effDur - 0.5) : Infinity;
      const next = Math.max(0, Math.min(maxD, baseTime + delta));
      pendingSeekRef.current = { target: next, ts: Date.now() };
      setCurrentTime(next);
      if (compressedQuality) {
        compressedOffsetRef.current = next;
        setCompressedSeekNonce((n) => n + 1);
      } else {
        try {
          v.currentTime = next;
        } catch {
          // ignore
        }
      }
      const dir: 'back' | 'fwd' = delta < 0 ? 'back' : 'fwd';
      const absSec = Math.max(1, Math.abs(Math.round(delta)));
      setSeekRipple((prev) => ({
        dir,
        secs: prev && prev.dir === dir ? Math.min(120, prev.secs + absSec) : absSec,
        key: Date.now(),
      }));
      if (seekRippleTimerRef.current) clearTimeout(seekRippleTimerRef.current);
      seekRippleTimerRef.current = setTimeout(() => {
        setSeekRipple(null);
        seekRippleTimerRef.current = null;
      }, 860);
      if (shouldRevealHud) {
        revealHud();
      }
    },
    [compressedQuality, currentTime, getEffectiveDuration, revealHud],
  );

  const handleQualitySelect = (qId: number) => {
    hapticTap();
    // Live FFmpeg Data Saver modes (-360 = 360p, -240 = 240p, -100 = Audio-only)
    if (qId === -360 || qId === -240 || qId === -100) {
      const v = videoRef.current;
      const liveSec = compressedQuality
        ? compressedOffsetRef.current + (v?.currentTime || 0)
        : v?.currentTime || currentTime || 0;
      compressedOffsetRef.current = Math.max(0, liveSec);
      const targetQ = qId === -100 ? 'audio' : qId === -240 ? '240' : '360';
      setAudioRevisionMode(targetQ === 'audio');
      setSelectedQuality(qId);
      setCompressedQuality(targetQ);
      setCompressedSeekNonce((n) => n + 1);
      showToast(
        targetQ === 'audio'
          ? 'Audio Revision Mode · ~90% Data Saved'
          : targetQ === '240'
            ? 'Quality: 240p Ultra Saver'
            : 'Quality: 360p Data Saver',
      );
      return;
    }

    // Returning from compressed mode back to Original / Auto
    if (compressedQuality) {
      const v = videoRef.current;
      const resumeAt = compressedOffsetRef.current + (v?.currentTime || 0);
      compressedOffsetRef.current = 0;
      if (resumeAt > 2) {
        saveResumePosition(lectureKey, resumeAt, getEffectiveDuration());
        resumedLectureRef.current = '';
      }
      setAudioRevisionMode(false);
      setCompressedQuality(null);
      setSelectedQuality(qId);
      showToast(qId === -1 ? 'Quality: Original (Auto)' : 'Switching quality...');
      return;
    }

    setSelectedQuality(qId);
    const chosen = qualities.find((q) => q.id === qId);
    if (shakaRef.current) {
      if (qId === -1) {
        shakaRef.current.configure({ abr: { enabled: true } });
        showToast('Quality: Auto');
      } else {
        const track = shakaRef.current.getVariantTracks().find((t) => t.id === qId);
        if (track) {
          shakaRef.current.configure({ abr: { enabled: false } });
          shakaRef.current.selectVariantTrack(track, true, 0.2);
          showToast(`Quality: ${track.height ? `${track.height}p` : chosen?.label || 'HD'}`);
        }
      }
    } else if (hlsRef.current) {
      hlsRef.current.autoLevelCapping = -1;
      hlsRef.current.nextLevel = qId;
      hlsRef.current.currentLevel = qId;
      if (qId >= 0) {
        hlsRef.current.loadLevel = qId;
      }
      showToast(qId === -1 ? 'Quality: Auto' : `Quality: ${chosen?.label || 'HD'}`);
    } else if (videoRef.current) {
      const targetSrc = qId === -1 ? nativeMasterUrlRef.current : chosen?.url;
      if (targetSrc && videoRef.current.src !== targetSrc) {
        const v = videoRef.current;
        const resumeAt = v.currentTime || 0;
        const wasPlaying = !v.paused;
        v.src = targetSrc;
        v.load();
        const onMeta = () => {
          v.removeEventListener('loadedmetadata', onMeta);
          if (resumeAt > 0.5) {
            try {
              v.currentTime = resumeAt;
            } catch {
              // ignore
            }
          }
          v.playbackRate = playbackRate;
          if (wasPlaying) void v.play().catch(() => {});
        };
        v.addEventListener('loadedmetadata', onMeta);
      }
      showToast(qId === -1 ? 'Quality: Auto' : `Quality: ${chosen?.label || 'HD'}`);
    }
  };

  const toggleFullscreen = useCallback(async () => {
    hapticBounce();
    const el = stageRef.current as
      | (HTMLDivElement & {
          requestFullscreen?: (options?: FullscreenOptions) => Promise<void>;
          webkitRequestFullscreen?: () => Promise<void>;
        })
      | null;
    if (!el) return;

    const currentlyFs = Boolean(
      document.fullscreenElement ||
        (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ||
        isPseudoFullscreen,
    );

    if (!currentlyFs) {
      setViewportSize({ w: window.innerWidth, h: window.innerHeight });
      let enteredNative = false;
      try {
        if (typeof el.requestFullscreen === 'function') {
          await el.requestFullscreen({ navigationUI: 'hide' }).catch(() => el.requestFullscreen!());
          enteredNative = Boolean(document.fullscreenElement);
        } else if (typeof el.webkitRequestFullscreen === 'function') {
          await el.webkitRequestFullscreen();
          enteredNative = Boolean(
            (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement,
          );
        }
      } catch {
        enteredNative = false;
      }
      if (!enteredNative) {
        setIsPseudoFullscreen(true);
      }
      await lockLandscapeOrientation();
      setViewportSize({ w: window.innerWidth, h: window.innerHeight });
      revealHud();
    } else {
      unlockOrientation();
      setIsPseudoFullscreen(false);
      if (document.fullscreenElement) {
        await document.exitFullscreen?.().catch(() => {});
      }
    }
  }, [isPseudoFullscreen, revealHud]);

  const openDownloadCenter = () => {
    hapticTap();
    setOpenMenu(null);
    setDownloadModalOpen(true);
  };

  const openSideDrawer = useCallback((tab: 'slides' | 'attachments' | 'ai') => {
    hapticTap();
    setOpenMenu(null);
    setSideDrawerTab((prev) => (prev === tab ? null : tab));
  }, []);

  const captureCurrentVideoFrame = useCallback(async (): Promise<{
    base64: string;
    mimeType: string;
    preview: string;
  } | null> => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) {
      showToast('Video play hone ke baad capture karein');
      return null;
    }
    try {
      const maxW = 960;
      const scale = Math.min(1, maxW / v.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const preview = canvas.toDataURL('image/jpeg', 0.82);
      return {
        base64: preview.replace(/^data:image\/jpeg;base64,/, ''),
        mimeType: 'image/jpeg',
        preview,
      };
    } catch {
      showToast('Direct CDN frame locked — Image icon se screenshot upload karein');
      return null;
    }
  }, [showToast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'Escape' && isPseudoFullscreen && !document.fullscreenElement) {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        seekBy(10);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, seekBy, toggleFullscreen, isPseudoFullscreen]);

  const endHold2x = useCallback(() => {
    pointerDownPosRef.current = null;
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (holding2xActiveRef.current) {
      holding2xActiveRef.current = false;
      setIsHolding2x(false);
      if (videoRef.current) {
        videoRef.current.playbackRate = preHoldRateRef.current;
      }
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    const cancelHold = () => {
      void endHold2x();
    };
    window.addEventListener('blur', cancelHold);
    window.addEventListener('pointerup', cancelHold);
    window.addEventListener('pointercancel', cancelHold);
    return () => {
      window.removeEventListener('blur', cancelHold);
      window.removeEventListener('pointerup', cancelHold);
      window.removeEventListener('pointercancel', cancelHold);
    };
  }, [endHold2x]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (resolvedStream?.kind === 'youtube' || e.button > 0) return;
    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    holding2xActiveRef.current = false;
    pointerMovedRef.current = false;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    holdTimerRef.current = setTimeout(() => {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      holding2xActiveRef.current = true;
      preHoldRateRef.current = playbackRate;
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      setHudVisible(false);
      setOpenMenu(null);
      setIsHolding2x(true);
      hapticTap();
      if (videoRef.current) {
        videoRef.current.playbackRate = 2;
      }
    }, 320);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (holding2xActiveRef.current || !pointerDownPosRef.current) return;
    const dx = Math.abs(e.clientX - pointerDownPosRef.current.x);
    const dy = Math.abs(e.clientY - pointerDownPosRef.current.y);
    if (dx > 18 || dy > 18) {
      pointerMovedRef.current = true;
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (resolvedStream?.kind === 'youtube') return;
    const wasMoved = pointerMovedRef.current;
    pointerMovedRef.current = false;
    if (endHold2x()) return;
    if (wasMoved) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const xRatio = shouldRotateLandscape
      ? (e.clientY - rect.top) / Math.max(1, rect.height)
      : (e.clientX - rect.left) / Math.max(1, rect.width);
    const yRatio = shouldRotateLandscape
      ? 1 - (e.clientX - rect.left) / Math.max(1, rect.width)
      : (e.clientY - rect.top) / Math.max(1, rect.height);

    const isEdgeControlZone = yRatio < 0.2 || yRatio > 0.74;
    const zone: 'left' | 'right' | 'center' =
      !isEdgeControlZone && xRatio < 0.3
        ? 'left'
        : !isEdgeControlZone && xRatio > 0.7
          ? 'right'
          : 'center';

    const now = Date.now();

    // Seamless chained ±10s taps (+20s, +30s, ...) without flashing the HUD
    if (
      zone !== 'center' &&
      activeSeekZoneRef.current &&
      activeSeekZoneRef.current.zone === zone &&
      now < activeSeekZoneRef.current.expiresAt
    ) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      seekBy(zone === 'left' ? -10 : 10, false);
      activeSeekZoneRef.current = { zone, expiresAt: now + 850 };
      lastTapRef.current = { time: 0, zone: 'center' };
      return;
    }

    // Standard double-tap left/right to seek ±10s
    if (now - lastTapRef.current.time < 270 && lastTapRef.current.zone === zone && zone !== 'center') {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      seekBy(zone === 'left' ? -10 : 10, false);
      activeSeekZoneRef.current = { zone, expiresAt: now + 850 };
      lastTapRef.current = { time: 0, zone: 'center' };
      return;
    }

    activeSeekZoneRef.current = null;
    lastTapRef.current = { time: now, zone };

    if (openMenuRef.current) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      setOpenMenu(null);
      revealHud();
      return;
    }

    if (e.pointerType === 'mouse' && zone === 'center' && !isEdgeControlZone) {
      togglePlay();
      return;
    }

    const currentlyVisible = hudVisibleRef.current;

    // If user taps near top/bottom control bars: ALWAYS show/keep controls open (never dismiss while reaching for buttons)
    if (isEdgeControlZone) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      revealHud();
      return;
    }

    // Center video tap toggles HUD immediately with zero delay
    if (zone === 'center') {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      if (currentlyVisible) {
        hideHud();
      } else {
        revealHud();
      }
      return;
    }

    // Left/right middle seek zone: wait briefly for possible 2nd tap, then apply explicit show/hide (never race with mousemove)
    if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
    singleTapTimerRef.current = setTimeout(() => {
      singleTapTimerRef.current = null;
      if (currentlyVisible) {
        hideHud();
      } else {
        revealHud();
      }
    }, 210);
  };

  const chapterNotes = useMemo(() => {
    const currentItem = activeLectureId
      ? playlist.find((it) => (it._id || it.videoDetails?._id) === activeLectureId)
      : undefined;
    const inlineNotes = currentItem
      ? extractAttachmentsFromContents([currentItem], activeLectureId)
      : [];
    const keyOf = (n: ParsedNoteAttachment) =>
      n.url || `locked::${n.title.toLowerCase()}::${n.noteLabel.toLowerCase()}`;
    const seen = new Set(inlineNotes.map(keyOf));
    const combined = [...inlineNotes];
    for (const ext of externalNotes) {
      const k = keyOf(ext);
      if (!seen.has(k)) {
        seen.add(k);
        combined.push(ext);
      }
    }
    combined.sort((a, b) => Number(Boolean(a.unavailable)) - Number(Boolean(b.unavailable)));
    return combined;
  }, [playlist, externalNotes, activeLectureId]);

  useEffect(() => {
    if (sideDrawerTab !== 'slides') return;
    const targetKey = `${slidesLookupKey || 'local'}::${topicSlug || ''}::${chapterNotes.length}`;
    if (slidesLoadedKey === targetKey) return;
    if (lectureSlides.length > 0 || pdfSlidesPageCount > 0) return;
    let cancelled = false;
    setSlidesLoading(true);

    const scoreNoteForLecture = (att: ParsedNoteAttachment): number => {
      const lbl = `${att.noteLabel || ''} ${att.title || ''}`.toLowerCase();
      let score = 0;
      if (att.scheduleId && activeLectureId && att.scheduleId === activeLectureId) score += 200;
      const isDpp = /\b(?:dpp|dha|quiz|solution)\b/i.test(lbl);
      if (!isDpp && (lbl.includes('class notes') || lbl.includes('board'))) score += 30;
      else if (!isDpp) score += 15;
      const lecNumA = /(?:lec(?:ture)?|part|-)\s*0*(\d{1,3})\b/i.exec(title) || /\b0*(\d{1,2})\s*(?::|\|\|)/i.exec(title);
      const lecNumB = /(?:lec(?:ture)?|part|-)\s*0*(\d{1,3})\b/i.exec(lbl) || /\b0*(\d{1,2})\s*(?::|\|\||class\s*notes)/i.exec(lbl);
      if (lecNumA?.[1] && lecNumB?.[1] && lecNumA[1] === lecNumB[1]) score += 90;
      if (att.url && /^https?:\/\//i.test(att.url)) score += 20;
      return score;
    };

    const resolveFallbackNotesPdf = async (serverPdfUrl?: string | null): Promise<string | null> => {
      if (serverPdfUrl && /^https?:\/\//i.test(serverPdfUrl)) return serverPdfUrl;
      if (chapterNotes.length === 0) return null;
      const ranked = [...chapterNotes].sort((a, b) => scoreNoteForLecture(b) - scoreNoteForLecture(a));
      for (const candidate of ranked.slice(0, 3)) {
        if (candidate.url && /^https?:\/\//i.test(candidate.url)) return candidate.url;
        if (onResolveAttachment) {
          try {
            const resolved = await onResolveAttachment(candidate);
            if (resolved?.url && /^https?:\/\//i.test(resolved.url)) return resolved.url;
          } catch {
            // try next candidate
          }
        }
      }
      return null;
    };

    const run = async () => {
      try {
        let primary: LectureSlideItem[] = [];
        let fallbackTimeline: LectureSlideItem[] = [];
        let serverPdfUrl: string | null = null;

        if (slidesLookupKey) {
          const qs = new URLSearchParams();
          if (topicSlug) qs.set('topicSlug', topicSlug);
          if (title) qs.set('title', title);
          const qStr = qs.toString();
          const res = await fetchApiJson<{
            success?: boolean;
            slides?: LectureSlideItem[];
            timeline?: LectureSlideItem[];
            classNotesPdfUrl?: string | null;
          }>(
            `/api/vidcloud/batch/${encodeURIComponent(batchId || '')}/subject/${encodeURIComponent(
              subjectSlug || '',
            )}/schedule/${encodeURIComponent(activeLectureId || '')}/slides${qStr ? `?${qStr}` : ''}`,
          ).catch(() => null);

          if (res?.data) {
            primary = Array.isArray(res.data.slides) ? res.data.slides : [];
            fallbackTimeline = Array.isArray(res.data.timeline) ? res.data.timeline : [];
            serverPdfUrl = res.data.classNotesPdfUrl || null;
          }
        }

        if (cancelled) return;
        const list = primary.length > 0 ? primary : fallbackTimeline;
        if (list.length > 0) {
          if (slidesLookupKey) lectureSlidesCache.set(slidesLookupKey, list);
          setLectureSlides(list);
          setSlidesLoadedKey(targetKey);
          return;
        }

        // Upstream /slides empty -> seamlessly render the lecture's Class Notes PDF pages as real Timeline Board Slides!
        const fallbackPdfUrl = await resolveFallbackNotesPdf(serverPdfUrl);
        if (cancelled) return;
        if (fallbackPdfUrl) {
          try {
            const pdfDoc = await loadPdfDocument(fallbackPdfUrl);
            if (cancelled) return;
            const totalPages = Math.min(pdfDoc.numPages, 60);
            if (totalPages > 0) {
              setPdfSlidesSourceUrl(fallbackPdfUrl);
              setPdfSlidesPageCount(totalPages);
            }
          } catch {
            // Non-fatal if PDF fails to parse
          }
        }
        setSlidesLoadedKey(targetKey);
      } finally {
        if (!cancelled) setSlidesLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [
    sideDrawerTab,
    slidesLookupKey,
    slidesLoadedKey,
    lectureSlides.length,
    pdfSlidesPageCount,
    batchId,
    subjectSlug,
    topicSlug,
    title,
    activeLectureId,
    chapterNotes,
    onResolveAttachment,
  ]);

  const hiddenResolverSrc = useMemo(() => {
    const p = new URLSearchParams();
    p.set('url', targetPlayUrl);
    p.set('extract', '1');
    if (extractNonce > 0) p.set('_r', String(extractNonce));
    return `/api/origin-frame?${p.toString()}`;
  }, [targetPlayUrl, extractNonce]);

  const nextLectureItem = useMemo(() => {
    if (!playlist || playlist.length === 0) return null;
    const idx = playlist.findIndex((it) => (it._id || it.videoDetails?._id) === activeLectureId);
    if (idx >= 0 && idx + 1 < playlist.length) return playlist[idx + 1];
    return null;
  }, [playlist, activeLectureId]);

  const nextPrewarmedKeyRef = useRef<string>('');

  const nextLecturePlayUrl = useMemo(() => {
    if (!nextLectureItem) return '';
    if (
      nextLectureItem.url &&
      (nextLectureItem.url.includes('vidcloud.eu.org/play.php') ||
        nextLectureItem.url.includes('nt_course=') ||
        nextLectureItem.url.includes('courseId='))
    ) {
      return nextLectureItem.url;
    }
    if ((nextLectureItem.urlType || '').toLowerCase() === 'youtube') return '';
    const nextVidId = nextLectureItem._id || nextLectureItem.videoDetails?._id || '';
    if (!nextVidId || !batchId) return '';
    try {
      const base = new URL(targetPlayUrl);
      if (base.hostname.includes('vidcloud.eu.org')) {
        const params = new URLSearchParams(base.searchParams);
        params.set('video_id', nextVidId);
        const nextVdId = nextLectureItem.videoDetails?._id || nextLectureItem.videoDetails?.id || '';
        if (nextVdId) params.set('videoDetailsId', nextVdId);
        else params.delete('videoDetailsId');
        const nextFindKey =
          (nextLectureItem.videoDetails as { findKey?: string } | undefined)?.findKey || '';
        if (nextFindKey) params.set('findKey', nextFindKey);
        else params.delete('findKey');
        params.set(
          'video_name',
          nextLectureItem.videoDetails?.name || nextLectureItem.topic || 'Lecture Video',
        );
        if (nextLectureItem.videoDetails?.image) {
          params.set('video_img', nextLectureItem.videoDetails.image);
        }
        params.delete('video_url');
        return `https://vidcloud.eu.org/play.php?${params.toString()}`;
      }
    } catch {
      // ignore non-URL target
    }
    return '';
  }, [nextLectureItem, batchId, targetPlayUrl]);

  useEffect(() => {
    setShowNextBanner(false);
    setCompressedQuality(null);
    setAudioRevisionMode(false);
    setSplitPdfNote(null);
    setSplitPdfUrl(null);
    setSplitPdfPages(0);
    setSplitPdfZoom(false);
    compressedOffsetRef.current = 0;
  }, [activeLectureId, targetPlayUrl]);

  const hasDrmEncryption = Boolean(
    (resolvedStream?.clearKeys && Object.keys(resolvedStream.clearKeys).length > 0) ||
      resolvedStream?.licenseUrl,
  );
  const canUseDataSaverCompression = Boolean(
    !offlineEntry &&
      resolvedStream &&
      resolvedStream.kind !== 'youtube' &&
      resolvedStream.manifestUrl &&
      !hasDrmEncryption,
  );
  const hasNative360 = qualities.some((q) => /\b360p\b/i.test(q.label));
  const hasNative240 = qualities.some((q) => /\b240p\b/i.test(q.label));

  const toggleAudioRevisionMode = useCallback(() => {
    hapticTap();
    setOpenMenu(null);
    if (audioRevisionMode) {
      setAudioRevisionMode(false);
      if (compressedQuality === 'audio') {
        const v = videoRef.current;
        const resumeAt = compressedOffsetRef.current + (v?.currentTime || 0);
        compressedOffsetRef.current = 0;
        if (resumeAt > 2) {
          saveResumePosition(lectureKey, resumeAt, getEffectiveDuration());
          resumedLectureRef.current = '';
        }
        setCompressedQuality(null);
        setSelectedQuality(-1);
      }
      showToast('Switched back to Video');
      return;
    }
    setAudioRevisionMode(true);
    if (canUseDataSaverCompression) {
      const v = videoRef.current;
      const liveSec = compressedQuality
        ? compressedOffsetRef.current + (v?.currentTime || 0)
        : v?.currentTime || currentTime || 0;
      compressedOffsetRef.current = Math.max(0, liveSec);
      setSelectedQuality(-100);
      setCompressedQuality('audio');
      setCompressedSeekNonce((n) => n + 1);
      showToast('Audio Revision Mode · ~90% Data Saved');
    } else {
      showToast('Audio Revision Mode On');
    }
  }, [
    audioRevisionMode,
    canUseDataSaverCompression,
    compressedQuality,
    currentTime,
    getEffectiveDuration,
    lectureKey,
    showToast,
  ]);

  const activeQualityLabel = offlineEntry
    ? offlineEntry.quality
    : audioRevisionMode || compressedQuality === 'audio'
      ? 'Audio Saver'
      : compressedQuality === '360'
        ? '360p Saver'
        : compressedQuality === '240'
          ? '240p Saver'
          : selectedQuality === -1
            ? activeAutoQualityLabel
              ? `Auto · ${activeAutoQualityLabel}`
              : 'Auto'
            : qualities.find((q) => q.id === selectedQuality)?.label || 'HD';

  const effectiveDuration = Math.max(duration, lastValidDurationRef.current, hintDurationSec, 0);
  const displayedTime = scrubTime !== null ? scrubTime : currentTime;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (displayedTime / effectiveDuration) * 100)) : 0;
  const bufferedPct =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (bufferedTime / effectiveDuration) * 100)) : 0;
  const scrubPct =
    effectiveDuration > 0 ? Math.min(96, Math.max(4, (displayedTime / effectiveDuration) * 100)) : 0;

  // Split attachments cleanly into Notes vs DPP sections (exact match to screenshot)
  const { notesList, dppList } = useMemo(() => {
    const notes: ParsedNoteAttachment[] = [];
    const dpps: ParsedNoteAttachment[] = [];
    for (const att of chapterNotes) {
      const text = `${att.noteLabel} ${att.title}`.toLowerCase();
      if (text.includes('dpp') || text.includes('dha') || text.includes('practice') || text.includes('quiz')) {
        dpps.push(att);
      } else {
        notes.push(att);
      }
    }
    return { notesList: notes, dppList: dpps };
  }, [chapterNotes]);

  const openNoteInSplitView = useCallback(
    async (att: ParsedNoteAttachment) => {
      hapticTap();
      setSplitPdfNote(att);
      setSplitPdfLoading(true);
      setSplitPdfUrl(null);
      setSplitPdfPages(0);
      try {
        let resolved = att;
        if (!resolved.url && resolved.scheduleId && onResolveAttachment) {
          const fresh = await onResolveAttachment(resolved);
          if (fresh?.url) resolved = fresh;
        }
        if (!resolved.url) {
          onStatusNotify?.('error', 'PDF unavailable right now');
          setSplitPdfNote(null);
          return;
        }
        const pdfDoc = await loadPdfDocument(resolved.url);
        const total = Math.min(pdfDoc.numPages, 80);
        setSplitPdfNote(resolved);
        setSplitPdfUrl(resolved.url);
        setSplitPdfPages(total);
      } catch {
        // Fallback to full PDF modal if inline canvas fails
        if (att.url && onOpenPdf) {
          onOpenPdf(att);
        } else {
          onStatusNotify?.('error', 'Could not preview PDF inline');
        }
        setSplitPdfNote(null);
      } finally {
        setSplitPdfLoading(false);
      }
    },
    [onOpenPdf, onResolveAttachment, onStatusNotify],
  );

  // Auto-open the matching Class Notes PDF inline when Split-Screen Notes drawer opens
  useEffect(() => {
    if (sideDrawerTab !== 'attachments') return;
    if (splitPdfUrl || splitPdfLoading) return;
    const primaryCandidate = notesList[0] || chapterNotes[0];
    if (primaryCandidate && !primaryCandidate.unavailable) {
      void openNoteInSplitView(primaryCandidate);
    }
  }, [sideDrawerTab, splitPdfUrl, splitPdfLoading, notesList, chapterNotes, openNoteInSplitView]);

  const handleOpenAttachment = async (att: ParsedNoteAttachment, forceDownload = false) => {
    hapticTap();
    let resolved = att;
    if (!resolved.url && resolved.scheduleId && onResolveAttachment) {
      const fresh = await onResolveAttachment(resolved);
      if (fresh?.url) resolved = fresh;
    }
    if (!resolved.url) {
      onStatusNotify?.('error', 'PDF unavailable right now');
      return;
    }
    if (!forceDownload && onOpenPdf) {
      onOpenPdf(resolved);
      return;
    }
    hapticSuccess();
    onStatusNotify?.('loading', 'Downloading PDF...');
    const savedAs = await downloadPdfInPage(resolved.url, resolved.title);
    onStatusNotify?.('success', `Saved ${savedAs.slice(0, 18)}`);
  };

  const handleSendAttachmentToTelegram = async (att: ParsedNoteAttachment) => {
    hapticTap();
    let resolved = att;
    let cleanUrl = normalizeTelegramNoteUrl(resolved.url);
    if (!cleanUrl && resolved.scheduleId && onResolveAttachment) {
      onStatusNotify?.('loading', 'Preparing PDF...');
      const fresh = await onResolveAttachment(resolved);
      if (fresh?.url) {
        resolved = fresh;
        cleanUrl = normalizeTelegramNoteUrl(fresh.url);
      }
    }
    if (!cleanUrl) {
      onStatusNotify?.('error', 'PDF unavailable right now');
      return;
    }
    onStatusNotify?.('loading', 'Opening Telegram...');
    try {
      const prepared = await prepareNoteTelegramToken({
        url: cleanUrl,
        title: resolved.title,
        subtitle: resolved.noteLabel || subtitle || '',
      });
      prewarmNoteTelegramToken(prepared.startParam);
      openTelegramBotLink(prepared.deepLink);
      hapticSuccess();
      onStatusNotify?.('success', 'Opening Telegram Bot...');
    } catch (err) {
      onStatusNotify?.(
        'error',
        err instanceof Error ? err.message : 'Telegram bot is currently unavailable',
      );
    }
  };

  const controlsVisible =
    !isHolding2x &&
    (hudVisible ||
      !isPlaying ||
      openMenu !== null ||
      scrubTime !== null ||
      Boolean(extractError || playbackError));

  const isDrawerOpen = sideDrawerTab !== null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14 }}
      className="fixed inset-0 z-[100] w-full h-full bg-black text-white flex flex-col overflow-hidden select-none"
    >
      {/* Hidden Stream Resolver Frame (only on JS extractor fallback) */}
      {!offlineEntry && useIframeFallback && !resolvedStream && (
        <iframe
          key={hiddenResolverSrc}
          src={hiddenResolverSrc}
          title="Stream Extractor"
          aria-hidden="true"
          tabIndex={-1}
          className="w-0 h-0 opacity-0 pointer-events-none absolute -left-[9999px] -top-[9999px] border-0"
        />
      )}

      {/* Full-Viewport Pure Black Player Stage (Matches Reference Screenshots 15-12-47..15-13-05) */}
      <div className="fixed inset-0 z-[120] w-full h-full bg-black flex flex-col overflow-hidden">
        <div
          ref={stageRef}
          onPointerMove={(e) => {
            if (e.pointerType === 'mouse') revealHud();
          }}
          onContextMenu={(e) => e.preventDefault()}
          className="relative flex-1 w-full h-full bg-black overflow-hidden"
        >
          <div
            style={
              shouldRotateLandscape
                ? {
                    position: 'fixed',
                    top: '50%',
                    left: '50%',
                    width: `${viewportSize.h}px`,
                    height: `${viewportSize.w}px`,
                    transform: 'translate(-50%, -50%) rotate(90deg)',
                    transformOrigin: 'center center',
                  }
                : undefined
            }
            className={`w-full h-full relative overflow-hidden bg-black flex ${
              isLandscapeStage ? 'flex-row' : 'flex-col'
            }`}
          >
            {/* VIDEO ZONE */}
            <div
              className={`relative bg-black overflow-hidden flex items-center justify-center ${
                !isLandscapeStage
                  ? 'w-full aspect-video shrink-0'
                  : 'flex-1 min-w-0 h-full'
              }`}
            >
            {resolvedStream?.kind === 'youtube' && !offlineEntry ? (
              <iframe
                src={resolvedStream.manifestUrl}
                title={title}
                allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                allowFullScreen
                className="w-full h-full border-0 block bg-black"
              />
            ) : (
              <>
                <video
                  ref={videoRef}
                  poster={poster || undefined}
                  playsInline
                  preload="auto"
                  onPlay={() => {
                    setIsPlaying(true);
                    setPlayerLoading(false);
                    setShowNextBanner(false);
                    revealHud();
                  }}
                  onPause={(e) => {
                    setIsPlaying(false);
                    setPlayerLoading(false);
                    setHudVisible(true);
                    const v = e.currentTarget;
                    const effDur = getEffectiveDuration();
                    if (v.currentTime > 10) {
                      saveResumePosition(lectureKey, v.currentTime, effDur);
                      onProgressSave?.(lectureKey, v.currentTime, effDur);
                    }
                  }}
                  onWaiting={() => {
                    if (videoRef.current && !videoRef.current.paused) {
                      setPlayerLoading(true);
                    }
                  }}
                  onPlaying={() => {
                    setPlayerLoading(false);
                    setHasStartedPlayback(true);
                  }}
                  onLoadedData={() => {
                    setPlayerLoading(false);
                    setHasStartedPlayback(true);
                  }}
                  onCanPlay={() => {
                    setPlayerLoading(false);
                    setHasStartedPlayback(true);
                    const v = videoRef.current;
                    if (v && Number.isFinite(v.duration) && v.duration > 1) {
                      lastValidDurationRef.current = Math.max(lastValidDurationRef.current, v.duration);
                      setDuration(v.duration);
                    }
                  }}
                  onCanPlayThrough={() => {
                    setPlayerLoading(false);
                  }}
                  onError={(e) => {
                    const mediaErrCode = e.currentTarget.error?.code;
                    if (!offlineEntry && resolvedStream && resolvedStream.kind !== 'dash' && !hlsRef.current) {
                      const currentPos = videoRef.current?.currentTime || 0;
                      if (currentPos > 1.5) {
                        recoveryResumeTimeRef.current = currentPos;
                      }
                      if (currentPos > 5) {
                        saveResumePosition(lectureKey, currentPos, getEffectiveDuration());
                      }
                      if (resolvedStream.fallbackManifestUrl) {
                        const fbUrl = resolvedStream.fallbackManifestUrl;
                        const fbIsDe5 = fbUrl.includes('.de5.net');
                        const fbIsStreamVideo = fbUrl.includes('streamvideo.co.in');
                        const fbIsCfEdge = fbIsDe5 || fbIsStreamVideo;
                        autoSwitchedRef.current = false;
                        setTransportMode(fbIsCfEdge ? 'direct' : 'proxy');
                        setResolvedStream({
                          ...resolvedStream,
                          kind: resolvedStream.fallbackKind || (fbIsStreamVideo ? 'mp4' : 'hls'),
                          manifestUrl: fbUrl,
                          fallbackManifestUrl: null,
                          fallbackKind: null,
                          corsDirectAllowed: fbIsCfEdge,
                          refererHint: fbIsDe5
                            ? 'https://stream.aryavidya.cc/'
                            : fbIsStreamVideo
                              ? 'https://pwratna.akkistudyx.in/'
                              : resolvedStream.refererHint,
                        });
                        return;
                      }
                      const isDirectCfBlocked =
                        resolvedStream.manifestUrl.includes('streamvideo.co.in') ||
                        (Boolean(resolvedStream.corsDirectAllowed) && resolvedStream.manifestUrl.includes('.de5.net'));
                      if (!isDirectCfBlocked && !autoSwitchedRef.current) {
                        autoSwitchedRef.current = true;
                        setTransportMode((prev) => (prev === 'proxy' ? 'direct' : 'proxy'));
                        return;
                      }
                      if (targetPlayUrl && !isDirectCfBlocked && (silentStreamRefreshRef.current < 1 || currentPos > 20)) {
                        silentStreamRefreshRef.current = currentPos > 20 ? 1 : silentStreamRefreshRef.current + 1;
                        autoSwitchedRef.current = false;
                        resumedLectureRef.current = '';
                        clientStreamCache.delete(targetPlayUrl);
                        setExtractNonce((n) => n + 1);
                        return;
                      }
                      setPlayerLoading(false);
                      setPlaybackError(
                        `Unable to play this video stream${mediaErrCode ? ` (code ${mediaErrCode})` : ''}. Tap Retry or open AryaVidya Player.`,
                      );
                    }
                  }}
                  onDurationChange={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 1) {
                      lastValidDurationRef.current = Math.max(lastValidDurationRef.current, d);
                      setDuration(d);
                    }
                  }}
                  onSeeked={(e) => {
                    const v = e.currentTarget;
                    if (Number.isFinite(v.duration) && v.duration > 1) {
                      lastValidDurationRef.current = Math.max(lastValidDurationRef.current, v.duration);
                      setDuration(v.duration);
                    }
                    if (pendingSeekRef.current) {
                      const diff = Math.abs(v.currentTime - pendingSeekRef.current.target);
                      if (diff < 6 || Date.now() - pendingSeekRef.current.ts > 2000) {
                        pendingSeekRef.current = null;
                        setCurrentTime(v.currentTime);
                      }
                    } else {
                      setCurrentTime(v.currentTime);
                    }
                  }}
                  onEnded={() => {
                    if (activeLectureId && onToggleCompleted && !isCompleted) {
                      onToggleCompleted(activeLectureId, true);
                      showToast('Congratulations! Lecture completed');
                    }
                    if (nextLectureItem) {
                      setShowNextBanner(true);
                    }
                  }}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (Number.isFinite(v.duration) && v.duration > 1) {
                      lastValidDurationRef.current = Math.max(lastValidDurationRef.current, v.duration);
                      setDuration(v.duration);
                    }
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      const ratio = v.videoWidth / v.videoHeight;
                      if (Number.isFinite(ratio) && ratio > 0.4 && ratio < 3.5) {
                        setVideoAspectRatio(ratio);
                      }
                    }
                    if (v.videoHeight > 0) {
                      setActiveAutoQualityLabel((prev) => prev || `${v.videoHeight}p`);
                      setQualities((prev) =>
                        prev.length > 0 ? prev : [{ id: 0, label: `${v.videoHeight}p` }],
                      );
                    }
                    if (recoveryResumeTimeRef.current !== null && recoveryResumeTimeRef.current > 1) {
                      const recoverPos = recoveryResumeTimeRef.current;
                      recoveryResumeTimeRef.current = null;
                      resumedLectureRef.current = lectureKey;
                      const effDur = Math.max(
                        Number.isFinite(v.duration) && v.duration > 1 ? v.duration : 0,
                        lastValidDurationRef.current,
                      );
                      if (!effDur || recoverPos < effDur - 2) {
                        pendingSeekRef.current = { target: recoverPos, ts: Date.now() };
                        v.currentTime = recoverPos;
                        setCurrentTime(recoverPos);
                      }
                    } else if (resumedLectureRef.current !== lectureKey) {
                      resumedLectureRef.current = lectureKey;
                      const savedPos = loadSavedPosition(lectureKey);
                      const effDur = Math.max(
                        Number.isFinite(v.duration) && v.duration > 1 ? v.duration : 0,
                        lastValidDurationRef.current,
                      );
                      const pinnedSeek = consumePendingPinSeek(lectureKey);
                      if (pinnedSeek !== null && (!effDur || pinnedSeek < effDur - 2)) {
                        pendingSeekRef.current = { target: pinnedSeek, ts: Date.now() };
                        v.currentTime = pinnedSeek;
                        setCurrentTime(pinnedSeek);
                        showToast(`Jumped to Pin · ${formatClock(pinnedSeek)}`);
                      } else if (savedPos > 10 && (!effDur || savedPos < effDur - 12)) {
                        pendingSeekRef.current = { target: savedPos, ts: Date.now() };
                        v.currentTime = savedPos;
                        setCurrentTime(savedPos);
                        showToast(`Resumed at ${formatClock(savedPos)}`);
                      }
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const v = e.currentTarget;
                    const offsetSec = compressedQuality ? compressedOffsetRef.current : 0;
                    const effectiveTime = offsetSec + (v.currentTime || 0);

                    if (!compressedQuality && Number.isFinite(v.duration) && v.duration > 1) {
                      if (Math.abs(v.duration - lastValidDurationRef.current) > 1) {
                        lastValidDurationRef.current = Math.max(lastValidDurationRef.current, v.duration);
                        setDuration(v.duration);
                      }
                    }

                    const pending = pendingSeekRef.current;
                    if (pending) {
                      const elapsed = Date.now() - pending.ts;
                      if (v.seeking || (effectiveTime < 1 && pending.target > 3 && elapsed < 2500)) {
                        return;
                      }
                      if (Math.abs(effectiveTime - pending.target) < 5 || elapsed > 2500) {
                        pendingSeekRef.current = null;
                      }
                    }

                    if (scrubTime === null && !v.seeking) {
                      const secNow = Math.floor(effectiveTime);
                      if (secNow !== lastUiSecondRef.current) {
                        lastUiSecondRef.current = secNow;
                        setCurrentTime(effectiveTime);
                      }
                    }
                    if (v.buffered.length > 0) {
                      const nextBuf = offsetSec + v.buffered.end(v.buffered.length - 1);
                      if (Math.abs(nextBuf - lastBufferedUiRef.current) >= 2) {
                        lastBufferedUiRef.current = nextBuf;
                        setBufferedTime(nextBuf);
                      }
                    }

                    const effDur = getEffectiveDuration();
                    if (Math.abs(effectiveTime - lastSavedSecRef.current) >= 4) {
                      lastSavedSecRef.current = effectiveTime;
                      saveResumePosition(lectureKey, effectiveTime, effDur);
                      onProgressSave?.(lectureKey, effectiveTime, effDur);
                    }
                    if (
                      activeLectureId &&
                      effDur > 30 &&
                      effectiveTime / effDur >= 0.9 &&
                      autoCompletedRef.current !== lectureKey
                    ) {
                      autoCompletedRef.current = lectureKey;
                      if (!isCompleted) {
                        onToggleCompleted?.(activeLectureId, true);
                        showToast('Congratulations! Lecture completed 🎉');
                      }
                    }
                    // Silently pre-resolve the Next Lecture once current playback passes 75% (or last 2 mins)
                    if (
                      nextLecturePlayUrl &&
                      effDur > 30 &&
                      (effectiveTime / effDur >= 0.75 || effDur - effectiveTime <= 120) &&
                      nextPrewarmedKeyRef.current !== nextLecturePlayUrl
                    ) {
                      nextPrewarmedKeyRef.current = nextLecturePlayUrl;
                      void prewarmSingleStreamOnIntent(nextLecturePlayUrl);
                    }
                  }}
                  className={`relative z-[1] w-full h-full object-contain bg-black transition-opacity duration-150 ${
                    audioRevisionMode ? 'opacity-0' : 'opacity-100'
                  }`}
                />

                {/* Data-Saver Audio Revision Mode Cover */}
                {audioRevisionMode && !extractError && !playbackError && (
                  <div className="pointer-events-none absolute inset-0 z-[15] bg-black flex flex-col items-center justify-center px-6 text-center">
                    <div className="relative w-22 h-22 sm:w-24 sm:h-24 rounded-[11px] overflow-hidden border border-sky-300/25 bg-[#071122]/80 backdrop-blur-md flex items-center justify-center">
                      {poster ? (
                        <img
                          src={poster}
                          alt={title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-contain opacity-65"
                        />
                      ) : null}
                      <span className="absolute inset-0 flex items-center justify-center bg-slate-950/35">
                        <Headphones className="w-8 h-8 text-[#38bdf8]" />
                      </span>
                    </div>
                    <p className="mt-4 text-[14px] sm:text-[15px] font-bold text-white line-clamp-1 max-w-md">
                      {title}
                    </p>
                    <p className="mt-1 text-[12px] text-zinc-400">
                      Audio Revision Mode · {playbackRate}x
                    </p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleAudioRevisionMode();
                      }}
                      className="pointer-events-auto mt-4 h-9 px-4 rounded-[9px] sa-btn-cyan text-[12.5px] font-bold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Video className="w-4 h-4" />
                      <span>Switch to Video</span>
                    </button>
                  </div>
                )}

                {/* Gesture Capture Layer (Double-tap ±10s, Tap HUD, Hold Anywhere = 2× Speed) */}
                {!extractError && !playbackError && (
                  <div
                    onPointerDown={handleStagePointerDown}
                    onPointerMove={handleStagePointerMove}
                    onPointerUp={handleStagePointerUp}
                    onPointerCancel={() => {
                      void endHold2x();
                    }}
                    onPointerLeave={(e) => {
                      if (e.pointerType === 'mouse') void endHold2x();
                    }}
                    onContextMenu={(e) => e.preventDefault()}
                    className="absolute inset-0 z-10 cursor-pointer touch-none select-none"
                  />
                )}

                {/* Center Stream Loader */}
                <AnimatePresence>
                  {(extracting || playerLoading) && !extractError && !playbackError && (
                    <motion.div
                      key="player_buffer_ring"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.14 }}
                      className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/35"
                    >
                      <SatisfyingVideoLoader extracting={extracting} compact />
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Top Overlay Bar — Pure Back Arrow, Truncated Title, 3-Dots (Matches Screenshot 15-12-47) */}
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    revealHud();
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className={`absolute inset-x-0 top-0 z-30 px-3.5 sm:px-5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-7 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 via-black/40 to-transparent transition-opacity duration-150 ${
                    controlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        hapticTap();
                        if (isFullscreen) {
                          void toggleFullscreen();
                        } else {
                          onBack();
                        }
                      }}
                      aria-label={isFullscreen ? 'Exit Fullscreen' : 'Back'}
                      className="w-9 h-9 text-white flex items-center justify-center cursor-pointer shrink-0 active:scale-90 transition-transform"
                    >
                      <ArrowLeft className="w-[22px] h-[22px] stroke-[2.2]" />
                    </button>
                    <p className="text-[15px] sm:text-[16px] font-medium text-white truncate tracking-tight">
                      {title}
                    </p>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {allowDownloads && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDownloadCenter();
                        }}
                        aria-label="Download or Get on Telegram"
                        title="Download / Get on Telegram"
                        className="w-9 h-9 text-white flex items-center justify-center cursor-pointer shrink-0 active:scale-90 transition-transform"
                      >
                        <Download className="w-[19px] h-[19px]" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        hapticTap();
                        revealHud();
                        setOpenMenu((m) => (m === 'top' ? null : 'top'));
                      }}
                      aria-label="Player Menu"
                      className="w-9 h-9 text-white flex items-center justify-center cursor-pointer shrink-0 active:scale-90 transition-transform"
                    >
                      <MoreVertical className="w-[21px] h-[21px]" />
                    </button>
                  </div>
                </div>

                {/* Hold-Anywhere 2x Indicator */}
                {isHolding2x && (
                  <div className="pointer-events-none absolute inset-x-0 top-[max(0.85rem,env(safe-area-inset-top))] z-30 flex justify-center px-4">
                    <div className="px-4 py-1.5 rounded-full sa-player-2x-glass text-white text-[15px] font-bold flex items-center gap-1.5 whitespace-nowrap">
                      <span className="tabular-nums leading-none">2x</span>
                      <svg viewBox="0 0 22 14" className="w-[18px] h-[12px]" aria-hidden="true">
                        <polygon points="1,1 11,7 1,13" fill="rgba(255,255,255,0.72)" />
                        <polygon points="10,1 20,7 10,13" fill="#38bdf8" />
                      </svg>
                    </div>
                  </div>
                )}

                {/* Seek -10s / +10s — Strictly clipped to the Video Frame area in Portrait & Landscape with lighter borderless blur */}
                {seekRipple && (
                  <div
                    style={
                      !isLandscapeStage && !isDrawerOpen
                        ? { aspectRatio: `${videoAspectRatio}` }
                        : undefined
                    }
                    className={
                      !isLandscapeStage && !isDrawerOpen
                        ? 'pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 w-full max-h-full overflow-hidden z-[25]'
                        : 'pointer-events-none absolute inset-0 overflow-hidden z-[25]'
                    }
                  >
                    {seekRipple.dir === 'back' && (
                      <div className="pointer-events-none absolute inset-y-[-14%] left-[-6%] w-[48%] rounded-r-[9999px] hex-seek-glass-arc flex items-center justify-center pl-[7%]">
                        <div className="flex flex-col items-center justify-center gap-1.5 text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.65)]">
                          <svg viewBox="0 0 38 22" className="w-8 h-4.5 sm:w-10 sm:h-5.5" aria-hidden="true">
                            <polygon points="19,2 2,11 19,20" fill="#FFFFFF" />
                            <polygon points="36,2 19,11 36,20" fill="#FFFFFF" />
                          </svg>
                          <span className="text-[13.5px] sm:text-[15px] font-semibold tracking-tight tabular-nums leading-none">
                            -{seekRipple.secs}s
                          </span>
                        </div>
                      </div>
                    )}

                    {seekRipple.dir === 'fwd' && (
                      <div className="pointer-events-none absolute inset-y-[-14%] right-[-6%] w-[48%] rounded-l-[9999px] hex-seek-glass-arc flex items-center justify-center pr-[7%]">
                        <div className="flex flex-col items-center justify-center gap-1.5 text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.65)]">
                          <svg viewBox="0 0 38 22" className="w-8 h-4.5 sm:w-10 sm:h-5.5" aria-hidden="true">
                            <polygon points="2,2 19,11 2,20" fill="#FFFFFF" />
                            <polygon points="19,2 36,11 19,20" fill="#FFFFFF" />
                          </svg>
                          <span className="text-[13.5px] sm:text-[15px] font-semibold tracking-tight tabular-nums leading-none">
                            +{seekRipple.secs}s
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Tiny HUD Toast — Borderless Frosted Glass Pill */}
                {toastMsg && !isHolding2x && (
                  <div className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-4">
                    <div className="px-4 py-1.5 rounded-full sa-player-2x-glass text-xs sm:text-[13px] font-semibold text-white whitespace-nowrap">
                      <span>{toastMsg}</span>
                    </div>
                  </div>
                )}

                {/* Next Lecture Button */}
                {showNextBanner && nextLectureItem && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute bottom-24 sm:bottom-28 right-3 sm:right-5 z-30"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        hapticBounce();
                        setShowNextBanner(false);
                        onSelectLecture?.(nextLectureItem);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl sa-btn-cyan text-xs sm:text-[13px] font-bold cursor-pointer"
                    >
                      <span>Next Lecture</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Full-Screen Embedded Iframe Player (sleek single-row header above iframe) */}
                {useBackupEmbedPlayer && backupPlayerUrl && isAllowedEmbedIframeUrl(backupPlayerUrl) && (
                  <div
                    className={
                      sideDrawerTab
                        ? 'absolute inset-0 z-40 bg-black flex flex-col'
                        : 'fixed inset-0 z-[150] w-screen h-[100dvh] bg-black flex flex-col'
                    }
                  >
                    <header className="relative z-50 shrink-0 flex items-center justify-between gap-2 px-2.5 h-11 pt-[env(safe-area-inset-top)] bg-[#090d16] border-b border-white/10">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setEmbedMenuOpen(false);
                            if (isFullscreen) {
                              void toggleFullscreen();
                            } else {
                              onBack();
                            }
                          }}
                          aria-label="Back"
                          className="w-8 h-8 rounded-lg hover:bg-white/10 text-white flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <ArrowLeft className="w-4 h-4" />
                        </button>
                        <p className="text-xs sm:text-[13px] font-medium text-white truncate">
                          {title}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setEmbedMenuOpen(false);
                            preferDirectHdRef.current = true;
                            setUseBackupEmbedPlayer(false);
                            setPlaybackError(null);
                            setExtractError(null);
                            clientStreamCache.delete(targetPlayUrl);
                            setExtractNonce((n) => n + 1);
                          }}
                          className="h-8 px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[#38bdf8]" />
                          <span>HD</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            void toggleFullscreen();
                          }}
                          aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                          className="w-8 h-8 rounded-lg hover:bg-white/10 text-white flex items-center justify-center cursor-pointer"
                        >
                          {isFullscreen ? (
                            <Minimize className="w-4 h-4 text-[#38bdf8]" />
                          ) : (
                            <Maximize className="w-4 h-4 text-[#38bdf8]" />
                          )}
                        </button>
                        <a
                          href={backupPlayerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => hapticTap()}
                          aria-label="Open in New Tab"
                          className="w-8 h-8 rounded-lg hover:bg-white/10 text-white flex items-center justify-center cursor-pointer"
                        >
                          <ExternalLink className="w-4 h-4 text-[#38bdf8]" />
                        </a>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setEmbedMenuOpen((prev) => !prev);
                            }}
                            aria-label="More options"
                            className="w-8 h-8 rounded-lg hover:bg-white/10 text-white flex items-center justify-center cursor-pointer"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
                          {embedMenuOpen && (
                            <>
                              <div
                                className="fixed inset-0 z-40"
                                onClick={() => setEmbedMenuOpen(false)}
                              />
                              <div className="absolute right-0 top-10 w-44 rounded-xl bg-[#0e1525] border border-white/15 shadow-xl py-1 z-50">
                              {enableNotes && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    hapticTap();
                                    setEmbedMenuOpen(false);
                                    setSideDrawerTab((prev) => (prev === 'attachments' ? null : 'attachments'));
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-medium text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
                                >
                                  <Paperclip className="w-3.5 h-3.5 text-[#38bdf8]" />
                                  <span>Notes</span>
                                </button>
                              )}
                              {enableTimelineSlides && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    hapticTap();
                                    setEmbedMenuOpen(false);
                                    setSideDrawerTab((prev) => (prev === 'slides' ? null : 'slides'));
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-medium text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
                                >
                                  <Files className="w-3.5 h-3.5 text-[#38bdf8]" />
                                  <span>Slides</span>
                                </button>
                              )}
                              {!backupPlayerUrl.includes('s2-cdn.studyratna.cc') &&
                                studyRatnaExternalUrl &&
                                isAllowedEmbedIframeUrl(studyRatnaExternalUrl) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      hapticTap();
                                      setEmbedMenuOpen(false);
                                      setBackupPlayerUrl(studyRatnaExternalUrl);
                                    }}
                                    className="w-full px-3 py-2 text-left text-xs font-medium text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Video className="w-3.5 h-3.5 text-[#38bdf8]" />
                                    <span>StudyRatna</span>
                                  </button>
                                )}
                              {!backupPlayerUrl.includes('stream.aryavidya.cc') &&
                                aryaVidyaExternalUrl &&
                                isAllowedEmbedIframeUrl(aryaVidyaExternalUrl) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      hapticTap();
                                      setEmbedMenuOpen(false);
                                      setBackupPlayerUrl(aryaVidyaExternalUrl);
                                    }}
                                    className="w-full px-3 py-2 text-left text-xs font-medium text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Video className="w-3.5 h-3.5 text-[#38bdf8]" />
                                    <span>AryaVidya</span>
                                  </button>
                                )}
                              {!backupPlayerUrl.includes('web.pwmarco.xyz') &&
                                pwMarcoExternalUrl &&
                                isAllowedEmbedIframeUrl(pwMarcoExternalUrl) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      hapticTap();
                                      setEmbedMenuOpen(false);
                                      setBackupPlayerUrl(pwMarcoExternalUrl);
                                    }}
                                    className="w-full px-3 py-2 text-left text-xs font-medium text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Video className="w-3.5 h-3.5 text-[#38bdf8]" />
                                    <span>PW-MARCO</span>
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    </header>
                    <iframe
                      key={backupPlayerUrl}
                      src={backupPlayerUrl}
                      title={title}
                      allow="autoplay; fullscreen; encrypted-media; picture-in-picture; web-share"
                      allowFullScreen
                      referrerPolicy="strict-origin-when-cross-origin"
                      className="flex-1 w-full h-full border-0 bg-black"
                    />
                  </div>
                )}

                {/* Clean Error Overlay with Retry + Backup Player Fallback */}
                {(extractError || playbackError) && !useBackupEmbedPlayer && (
                  <div className="absolute inset-0 z-30 flex flex-col items-center justify-center p-5 text-center bg-slate-950/85 backdrop-blur-md">
                    <div className="w-11 h-11 rounded-2xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-rose-300 mb-3">
                      <AlertTriangle className="w-5.5 h-5.5" />
                    </div>
                    <h3 className="text-base sm:text-lg font-semibold text-white">
                      Playback Interrupted
                    </h3>
                    <p className="text-xs sm:text-sm text-zinc-400 max-w-md mt-1">
                      {extractError || playbackError}
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          hapticBounce();
                          clientStreamCache.delete(targetPlayUrl);
                          setPlaybackError(null);
                          setExtractError(null);
                          autoSwitchedRef.current = false;
                          preferBackupOnRetryRef.current = false;
                          silentStreamRefreshRef.current = 0;
                          setExtractNonce((n) => n + 1);
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold sa-btn-cyan cursor-pointer"
                      >
                        <RefreshCw className="w-4 h-4" />
                        <span>Retry</span>
                      </button>
                      {studyRatnaExternalUrl && isAllowedEmbedIframeUrl(studyRatnaExternalUrl) && (
                        <button
                          type="button"
                          onClick={() => {
                            hapticBounce();
                            preferDirectHdRef.current = false;
                            setBackupPlayerUrl(studyRatnaExternalUrl);
                            setUseBackupEmbedPlayer(true);
                          }}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white sa-bevel-btn cursor-pointer whitespace-nowrap"
                        >
                          <Maximize className="w-4 h-4 text-[#38bdf8]" />
                          <span>StudyRatna Fullscreen</span>
                        </button>
                      )}
                      {(aryaVidyaExternalUrl ||
                        (targetPlayUrl && /^https:\/\/stream\.aryavidya\.cc\//i.test(targetPlayUrl))) && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const frameUrl =
                                aryaVidyaExternalUrl ||
                                (targetPlayUrl && /^https:\/\/stream\.aryavidya\.cc\//i.test(targetPlayUrl)
                                  ? targetPlayUrl
                                  : null);
                              if (!frameUrl || !/^https:\/\/stream\.aryavidya\.cc\//i.test(frameUrl)) return;
                              hapticBounce();
                              setBackupPlayerUrl(frameUrl);
                              setUseBackupEmbedPlayer(true);
                            }}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white sa-bevel-btn cursor-pointer whitespace-nowrap"
                          >
                            <Video className="w-4 h-4 text-[#38bdf8]" />
                            <span>Play in Iframe</span>
                          </button>
                          <a
                            href={aryaVidyaExternalUrl || targetPlayUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => hapticTap()}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white sa-bevel-btn cursor-pointer whitespace-nowrap"
                          >
                            <ExternalLink className="w-4 h-4 text-[#38bdf8]" />
                            <span>Open AryaVidya Player</span>
                          </a>
                        </>
                      )}
                      {pwMarcoExternalUrl && /^https:\/\/web\.pwmarco\.xyz\/watch/i.test(pwMarcoExternalUrl) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!pwMarcoExternalUrl || !/^https:\/\/web\.pwmarco\.xyz\/watch/i.test(pwMarcoExternalUrl)) return;
                            hapticBounce();
                            setBackupPlayerUrl(pwMarcoExternalUrl);
                            setUseBackupEmbedPlayer(true);
                          }}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white sa-bevel-btn cursor-pointer whitespace-nowrap"
                        >
                          <Video className="w-4 h-4 text-[#38bdf8]" />
                          <span>PW-MARCO Iframe</span>
                        </button>
                      )}
                      {samfygrosExternalUrl && (
                        <a
                          href={samfygrosExternalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => hapticTap()}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white sa-bevel-btn cursor-pointer"
                        >
                          <ExternalLink className="w-4 h-4 text-[#38bdf8]" />
                          <span>Samfygros Tab</span>
                        </a>
                      )}
                    </div>
                  </div>
                )}

                {/* Bottom Overlay HUD — Matches Reference Screenshot 15-12-47 */}
                {!extractError && !playbackError && (
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      revealHud();
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute inset-x-0 bottom-0 z-[25] bg-gradient-to-t from-black/92 via-black/55 to-transparent px-3.5 sm:px-5 ${
                      !isLandscapeStage
                        ? 'pt-5 pb-2 gap-1'
                        : 'pt-8 pb-[max(0.85rem,env(safe-area-inset-bottom))] gap-1.5'
                    } flex flex-col transition-opacity duration-150 ${
                      controlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
                    }`}
                  >
                    {/* Row 1: Current Time + Crisp White Speed Pill [1x] | Duration */}
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <div className="flex items-center gap-2 text-[12.5px] sm:text-[13px] font-medium tabular-nums text-white min-w-0">
                        <span className="shrink-0">{formatClock(displayedTime)}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            hapticTap();
                            setSettingsSubView('speed');
                            setOpenMenu('settings');
                          }}
                          aria-label={`Playback speed ${playbackRate}x`}
                          className="px-1.5 py-[2px] rounded-[4px] bg-white text-black text-[11px] font-bold leading-none tabular-nums cursor-pointer shrink-0"
                        >
                          {playbackRate}x
                        </button>
                      </div>

                      <span className="text-[12.5px] sm:text-[13px] font-medium tabular-nums text-white shrink-0">
                        {effectiveDuration > 0 ? formatClock(effectiveDuration) : '0:00'}
                      </span>
                    </div>

                    {/* Row 2: Flat Thin Purple Seekbar with Crisp Purple Dot */}
                    <div className="relative flex items-center h-6 touch-none">
                      {scrubTime !== null && (
                        <div
                          style={{ left: `${scrubPct}%` }}
                          className="pointer-events-none -translate-x-1/2 -top-8 absolute px-2.5 py-1 rounded-[6px] bg-[#1a1c22] border border-white/10 text-xs font-mono font-semibold text-white whitespace-nowrap"
                        >
                          {formatClock(scrubTime)}
                        </div>
                      )}

                      <div className="pointer-events-none relative w-full h-[3px] rounded-full bg-white/25 overflow-hidden">
                        <div
                          style={{ width: `${bufferedPct}%` }}
                          className="absolute inset-y-0 left-0 rounded-full bg-white/30"
                        />
                        <div
                          style={{ width: `${progressPct}%` }}
                          className="hex-seekbar-played absolute inset-y-0 left-0 rounded-full"
                        />
                      </div>

                      <span
                        style={{ left: `${progressPct}%` }}
                        aria-hidden="true"
                        className="hex-seekbar-thumb pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-[11px] h-[11px] rounded-full bg-[#38bdf8]"
                      />

                      <input
                        type="range"
                        aria-label="Timeline slider"
                        min={0}
                        max={effectiveDuration > 0 ? effectiveDuration : 100}
                        step={0.5}
                        value={effectiveDuration > 0 ? Math.min(displayedTime, effectiveDuration) : 0}
                        onPointerDown={() => {
                          setScrubTime(currentTime);
                          revealHud();
                        }}
                        onChange={(e) => {
                          if (effectiveDuration <= 0) return;
                          const next = Number(e.target.value);
                          if (!Number.isFinite(next)) return;
                          setScrubTime(next);
                          commitSeekTo(next);
                          revealHud();
                        }}
                        onPointerUp={() => {
                          setScrubTime(null);
                          revealHud();
                        }}
                        onTouchEnd={() => {
                          setScrubTime(null);
                          revealHud();
                        }}
                        onBlur={() => setScrubTime(null)}
                        className="player-range absolute inset-0 w-full h-full"
                      />
                    </div>

                    {/* Row 3: Borderless Clean White Playback Controls (Left: Play/10s-/10s+/Vol | Right: Settings/Fullscreen) */}
                    <div className="w-full flex items-center justify-between gap-2 text-white pt-0.5 min-w-0">
                      <div className="flex items-center gap-3.5 sm:gap-5 min-w-0">
                        <button
                          type="button"
                          onClick={togglePlay}
                          aria-label={isPlaying ? 'Pause' : 'Play'}
                          className="w-9 h-9 shrink-0 flex items-center justify-center text-white cursor-pointer active:scale-90 transition-transform"
                        >
                          {isPlaying ? (
                            <Pause className="w-[23px] h-[23px] fill-white text-white" />
                          ) : (
                            <Play className="w-[23px] h-[23px] fill-white text-white ml-0.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => seekBy(-10)}
                          aria-label="Rewind 10 seconds"
                          className="relative w-9 h-9 shrink-0 flex items-center justify-center text-white cursor-pointer active:scale-90 transition-transform"
                        >
                          <RotateCcw className="w-[24px] h-[24px] stroke-[2]" />
                          <span className="absolute text-[9px] font-extrabold leading-none mt-[2px]">
                            10
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => seekBy(10)}
                          aria-label="Forward 10 seconds"
                          className="relative w-9 h-9 shrink-0 flex items-center justify-center text-white cursor-pointer active:scale-90 transition-transform"
                        >
                          <RotateCw className="w-[24px] h-[24px] stroke-[2]" />
                          <span className="absolute text-[9px] font-extrabold leading-none mt-[2px]">
                            10
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={toggleMute}
                          aria-label={isMuted ? 'Unmute' : 'Mute'}
                          className="w-9 h-9 shrink-0 flex items-center justify-center text-white cursor-pointer active:scale-90 transition-transform"
                        >
                          {isMuted ? (
                            <VolumeX className="w-[23px] h-[23px] text-rose-400" />
                          ) : (
                            <Volume2 className="w-[23px] h-[23px]" />
                          )}
                        </button>
                      </div>

                      <div className="flex items-center gap-3.5 sm:gap-5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setSettingsSubView('main');
                            setOpenMenu((m) => (m === 'settings' ? null : 'settings'));
                          }}
                          aria-label="Player Settings"
                          className="w-9 h-9 shrink-0 flex items-center justify-center text-white cursor-pointer active:scale-90 transition-transform"
                        >
                          <Settings className="w-[23px] h-[23px] stroke-[2]" />
                        </button>

                        <button
                          type="button"
                          onClick={() => void toggleFullscreen()}
                          aria-label="Toggle fullscreen"
                          className="w-9 h-9 shrink-0 flex items-center justify-center text-white cursor-pointer active:scale-90 transition-transform"
                        >
                          {isFullscreen ? (
                            <Minimize className="w-[22px] h-[22px] stroke-[2.2]" />
                          ) : (
                            <Maximize className="w-[22px] h-[22px] stroke-[2.2]" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Settings Popover (Matches Reference Screenshots 15-12-59 & 15-13-05) */}
                <AnimatePresence>
                  {openMenu === 'settings' && !extractError && !playbackError && (
                    <motion.div
                      initial={{ opacity: 0, scale: 0.96, y: 6 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.96, y: 4 }}
                      transition={{ duration: 0.14 }}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-3 sm:right-5 bottom-[64px] sm:bottom-[72px] z-40 w-[min(265px,calc(100%-24px))] max-h-[min(340px,calc(100%-96px))] rounded-[14px] hex-player-popover-glass flex flex-col overflow-hidden"
                    >
                      {settingsSubView === 'main' ? (
                        <div className="p-3.5 flex flex-col gap-2.5">
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setSettingsSubView('speed');
                            }}
                            className="w-full flex items-center justify-between gap-2.5 cursor-pointer"
                          >
                            <span className="text-[14px] font-medium text-white">Speed</span>
                            <span className="min-w-[112px] px-3 py-2 rounded-[8px] bg-white/10 hover:bg-white/16 border border-white/15 backdrop-blur-md flex items-center justify-between text-[13px] font-medium text-white transition-colors">
                              <span>{playbackRate}</span>
                              <span className="text-[10px] text-sky-300 leading-none">▶</span>
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setSettingsSubView('quality');
                            }}
                            className="w-full flex items-center justify-between gap-2.5 cursor-pointer"
                          >
                            <span className="text-[14px] font-medium text-white">Quality</span>
                            <span className="min-w-[112px] px-3 py-2 rounded-[8px] bg-white/10 hover:bg-white/16 border border-white/15 backdrop-blur-md flex items-center justify-between text-[13px] font-medium text-white transition-colors">
                              <span className="truncate max-w-[82px]">
                                {selectedQuality === -1 ? 'Auto' : activeQualityLabel}
                              </span>
                              <span className="text-[10px] text-sky-300 leading-none">▶</span>
                            </span>
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setSettingsSubView('main');
                            }}
                            className="w-full px-3.5 py-3 border-b border-white/12 flex items-center gap-3 text-[14.5px] font-semibold text-white hover:bg-white/[0.06] cursor-pointer shrink-0"
                          >
                            <ChevronLeft className="w-[17px] h-[17px] text-white" />
                            <span>{settingsSubView === 'quality' ? 'Quality' : 'Speed'}</span>
                          </button>

                          <div
                            ref={settingsListRef}
                            className="flex-1 overflow-y-auto no-scrollbar p-1.5 flex flex-col gap-0.5"
                          >
                            {settingsSubView === 'quality' ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleQualitySelect(-1);
                                    setOpenMenu(null);
                                  }}
                                  className={`w-full px-3 py-2 rounded-[8px] flex items-center justify-between text-[13.5px] font-medium cursor-pointer transition-colors ${
                                    selectedQuality === -1
                                      ? 'bg-sky-500/22 text-white border border-sky-300/30'
                                      : 'text-zinc-200 hover:bg-white/[0.06]'
                                  }`}
                                >
                                  <span>
                                    {activeAutoQualityLabel ? `Auto (${activeAutoQualityLabel})` : 'Auto'}
                                  </span>
                                  {selectedQuality === -1 ? (
                                    <span className="w-[17px] h-[17px] rounded-full border-[1.75px] border-[#38bdf8] flex items-center justify-center shrink-0">
                                      <span className="w-2.5 h-2.5 rounded-full bg-[#38bdf8]" />
                                    </span>
                                  ) : (
                                    <span className="w-[17px] h-[17px] rounded-full border-[1.5px] border-zinc-500 shrink-0" />
                                  )}
                                </button>
                                {qualities.map((q) => {
                                  const active = selectedQuality === q.id;
                                  return (
                                    <button
                                      key={q.id}
                                      type="button"
                                      onClick={() => {
                                        handleQualitySelect(q.id);
                                        setOpenMenu(null);
                                      }}
                                      className={`w-full px-3 py-2 rounded-[8px] flex items-center justify-between text-[13.5px] font-medium cursor-pointer transition-colors ${
                                        active
                                          ? 'bg-sky-500/22 text-white border border-sky-300/30'
                                          : 'text-zinc-200 hover:bg-white/[0.06]'
                                      }`}
                                    >
                                      <span>{q.label}</span>
                                      {active ? (
                                        <span className="w-[17px] h-[17px] rounded-full border-[1.75px] border-[#38bdf8] flex items-center justify-center shrink-0">
                                          <span className="w-2.5 h-2.5 rounded-full bg-[#38bdf8]" />
                                        </span>
                                      ) : (
                                        <span className="w-[17px] h-[17px] rounded-full border-[1.5px] border-zinc-500 shrink-0" />
                                      )}
                                    </button>
                                  );
                                })}
                                {canUseDataSaverCompression && !hasNative360 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleQualitySelect(-360);
                                      setOpenMenu(null);
                                    }}
                                    className={`w-full px-3 py-2 rounded-[8px] flex items-center justify-between text-[13.5px] font-medium cursor-pointer transition-colors ${
                                      selectedQuality === -360
                                        ? 'bg-sky-500/22 text-white border border-sky-300/30'
                                        : 'text-zinc-200 hover:bg-white/[0.06]'
                                    }`}
                                  >
                                    <span>360p (Data Saver)</span>
                                    {selectedQuality === -360 ? (
                                      <span className="w-[17px] h-[17px] rounded-full border-[1.75px] border-[#38bdf8] flex items-center justify-center shrink-0">
                                        <span className="w-2.5 h-2.5 rounded-full bg-[#38bdf8]" />
                                      </span>
                                    ) : (
                                      <span className="w-[17px] h-[17px] rounded-full border-[1.5px] border-zinc-500 shrink-0" />
                                    )}
                                  </button>
                                )}
                                {canUseDataSaverCompression && !hasNative240 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleQualitySelect(-240);
                                      setOpenMenu(null);
                                    }}
                                    className={`w-full px-3 py-2 rounded-[8px] flex items-center justify-between text-[13.5px] font-medium cursor-pointer transition-colors ${
                                      selectedQuality === -240
                                        ? 'bg-sky-500/22 text-white border border-sky-300/30'
                                        : 'text-zinc-200 hover:bg-white/[0.06]'
                                    }`}
                                  >
                                    <span>240p (Ultra Saver)</span>
                                    {selectedQuality === -240 ? (
                                      <span className="w-[17px] h-[17px] rounded-full border-[1.75px] border-[#38bdf8] flex items-center justify-center shrink-0">
                                        <span className="w-2.5 h-2.5 rounded-full bg-[#38bdf8]" />
                                      </span>
                                    ) : (
                                      <span className="w-[17px] h-[17px] rounded-full border-[1.5px] border-zinc-500 shrink-0" />
                                    )}
                                  </button>
                                )}
                              </>
                            ) : (
                              SPEED_OPTIONS.map((spd) => {
                                const active = playbackRate === spd;
                                return (
                                  <button
                                    key={spd}
                                    type="button"
                                    onClick={() => {
                                      hapticTap();
                                      setPlaybackRate(spd);
                                      showToast(`${spd}x Speed`);
                                      setOpenMenu(null);
                                    }}
                                    className={`w-full px-3 py-2 rounded-[8px] flex items-center justify-between text-[13.5px] font-medium cursor-pointer transition-colors ${
                                      active
                                        ? 'bg-sky-500/22 text-white border border-sky-300/30'
                                        : 'text-zinc-200 hover:bg-white/[0.06]'
                                    }`}
                                  >
                                    <span>{spd}</span>
                                    {active ? (
                                      <span className="w-[17px] h-[17px] rounded-full border-[1.75px] border-[#38bdf8] flex items-center justify-center shrink-0">
                                        <span className="w-2.5 h-2.5 rounded-full bg-[#38bdf8]" />
                                      </span>
                                    ) : (
                                      <span className="w-[17px] h-[17px] rounded-full border-[1.5px] border-zinc-500 shrink-0" />
                                    )}
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </>
            )}
          </div>

          {/* RIGHT-SIDE (LANDSCAPE) / BOTTOM (PORTRAIT) SPLIT DRAWER — Aurora Frosted Glass */}
          <AnimatePresence>
            {sideDrawerTab !== null && (
              <motion.aside
                initial={isLandscapeStage ? { x: 40, opacity: 0 } : { y: 36, opacity: 0 }}
                animate={{ x: 0, y: 0, opacity: 1 }}
                exit={isLandscapeStage ? { x: 40, opacity: 0 } : { y: 36, opacity: 0 }}
                transition={{ duration: 0.14 }}
                onClick={(e) => e.stopPropagation()}
                className={`bg-[#071122]/82 backdrop-blur-2xl text-white flex flex-col overflow-hidden z-40 shadow-none ${
                  isLandscapeStage
                    ? 'w-[40%] min-w-[275px] max-w-[400px] h-full border-l border-sky-300/18 shrink-0'
                    : 'flex-1 w-full border-t border-sky-300/18'
                }`}
              >
                {/* Drawer Header */}
                <div className="px-3.5 py-2.5 bg-[#0a162b]/75 backdrop-blur-xl border-b border-sky-300/15 flex items-center justify-between gap-2 shrink-0">
                  <h3 className="text-[13.5px] font-bold text-white tracking-wide flex items-center gap-2">
                    {sideDrawerTab === 'ai' && (
                      <Sparkles className="w-4 h-4 text-[#38bdf8] shrink-0" />
                    )}
                    <span>
                      {sideDrawerTab === 'slides'
                        ? 'Timeline'
                        : sideDrawerTab === 'ai'
                          ? 'Study AI'
                          : 'Attachments'}
                    </span>
                  </h3>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {allowDownloads && (
                      <>
                        <button
                          type="button"
                          onClick={() => openDownloadCenter()}
                          className="h-7.5 px-2.5 rounded-[8px] bg-[#0ea5e9] hover:bg-[#0284c7] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          title="Get on Telegram"
                        >
                          <TelegramBadgeIcon className="w-3.5 h-3.5 rounded-full shrink-0" />
                          <span className="hidden sm:inline">Get on Telegram</span>
                          <span className="sm:hidden">TG</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openDownloadCenter()}
                          className="h-7.5 px-2.5 rounded-[8px] sa-btn-cyan text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>
                            {downloadingVideo
                              ? `${videoDownloadState.percent}%`
                              : offlineEntry || downloadCompleted
                                ? 'Saved'
                                : 'Download'}
                          </span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setSideDrawerTab(null);
                      }}
                      aria-label="Close panel"
                      className="w-7.5 h-7.5 rounded-[8px] bg-white/10 hover:bg-white/16 border border-white/15 text-zinc-200 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Segmented Strip: Timeline | Notes | Ask AI */}
                <div className="px-3 py-2 bg-[#071122]/60 border-b border-sky-300/15 shrink-0">
                  <div
                    className={`grid ${enableTimelineSlides ? 'grid-cols-3' : 'grid-cols-2'} gap-1 p-1 rounded-[9px] bg-white/8 border border-white/12`}
                  >
                    {enableTimelineSlides && (
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setSideDrawerTab('slides');
                        }}
                        className={`h-8 px-2 rounded-[7px] flex items-center justify-center gap-1.5 text-[11.5px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                          sideDrawerTab === 'slides'
                            ? 'sa-btn-cyan'
                            : 'text-zinc-300 hover:text-white'
                        }`}
                      >
                        <SlidesCarouselIcon className="w-3.5 h-3.5 shrink-0" />
                        <span>Timeline</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setSideDrawerTab('attachments');
                      }}
                      className={`h-8 px-2 rounded-[7px] flex items-center justify-center gap-1.5 text-[11.5px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                        sideDrawerTab === 'attachments'
                          ? 'sa-btn-cyan'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                    >
                      <Paperclip className="w-3.5 h-3.5 shrink-0" />
                      <span>Notes</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setSideDrawerTab('ai');
                      }}
                      className={`h-8 px-2 rounded-[7px] flex items-center justify-center gap-1.5 text-[11.5px] font-bold whitespace-nowrap cursor-pointer transition-colors ${
                        sideDrawerTab === 'ai'
                          ? 'sa-btn-cyan'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span>Ask AI</span>
                    </button>
                  </div>
                </div>

                {/* Drawer Body */}
                {sideDrawerTab === 'ai' ? (
                  <div className="flex-1 min-h-0 flex flex-col bg-transparent">
                    <StudyAiChatView
                      variant="panel"
                      context={{
                        source: 'player',
                        lectureTitle: title,
                        subtitle,
                        subject: subjectSlug,
                        timestampLabel: formatClock(displayedTime),
                        slideTitle:
                          activeSlideIndex >= 0
                            ? lectureSlides[activeSlideIndex]?.title
                            : undefined,
                      }}
                      onCaptureVideoFrame={
                        resolvedStream?.kind !== 'youtube'
                          ? captureCurrentVideoFrame
                          : undefined
                      }
                    />
                  </div>
                ) : (
                <div className="flex-1 overflow-y-auto px-3 py-2.5 bg-transparent">
                  {/* TAB 0: TIMELINE SLIDES */}
                  {sideDrawerTab === 'slides' && (
                    <div className="flex flex-col gap-2.5">
                      {slidesLoading ? (
                        <div className="flex flex-col gap-2.5">
                          {[0, 1, 2].map((idx) => (
                            <div
                              key={idx}
                              className="w-full aspect-video rounded-[10px] bg-white/8 border border-sky-300/15 sa-skeleton-block"
                            />
                          ))}
                        </div>
                      ) : lectureSlides.length > 0 ? (
                        lectureSlides.map((slide, idx) => {
                          const isCurrent = idx === activeSlideIndex;
                          return (
                            <button
                              key={slide.id || idx}
                              type="button"
                              onClick={() => {
                                hapticTap();
                                if (slide.hasTimestamp) {
                                  commitSeekTo(slide.timeSec);
                                  showToast(`Slide ${slide.serialNumber} · ${formatClock(slide.timeSec)}`);
                                }
                              }}
                              className={`relative w-full aspect-video rounded-[10px] overflow-hidden border bg-[#0b1629]/80 cursor-pointer text-left transition-colors ${
                                isCurrent
                                  ? 'border-[#38bdf8] ring-1 ring-[#38bdf8]'
                                  : 'border-sky-300/20 hover:border-[#38bdf8]/60'
                              }`}
                            >
                              {slide.imageUrl ? (
                                <SlideThumbImage
                                  src={slide.imageUrl}
                                  alt={slide.title || `Slide ${slide.serialNumber}`}
                                />
                              ) : (
                                <div className="w-full h-full px-4 py-3 flex flex-col justify-center bg-[#0a162b]/80">
                                  <p className="text-[13px] font-bold text-white line-clamp-2">
                                    {slide.title}
                                  </p>
                                </div>
                              )}

                              <span className="absolute top-2 left-2 min-w-[24px] h-[24px] px-1.5 rounded-[7px] bg-slate-950/75 backdrop-blur-sm border border-white/15 text-white text-[11px] font-extrabold tabular-nums flex items-center justify-center">
                                {slide.serialNumber}
                              </span>

                              {slide.hasTimestamp && (
                                <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-[7px] bg-slate-950/75 backdrop-blur-sm border border-sky-300/25 text-[#38bdf8] text-[11px] font-mono font-bold tabular-nums leading-none">
                                  {formatClock(slide.timeSec)}
                                </span>
                              )}
                            </button>
                          );
                        })
                      ) : pdfSlidesSourceUrl && pdfSlidesPageCount > 0 ? (
                        <>
                          <p className="text-[11.5px] text-zinc-400 px-0.5">
                            Board Slides ({pdfSlidesPageCount} slides) · Tap any slide to jump in lecture
                          </p>
                          {Array.from({ length: pdfSlidesPageCount }, (_, idx) => {
                            const pageNum = idx + 1;
                            const effDur = getEffectiveDuration();
                            const approxTimeSec =
                              effDur > 30 && pdfSlidesPageCount > 1
                                ? Math.floor((idx / pdfSlidesPageCount) * effDur)
                                : 0;
                            const nextApproxTimeSec =
                              effDur > 30 && pdfSlidesPageCount > 1
                                ? Math.floor(((idx + 1) / pdfSlidesPageCount) * effDur)
                                : Number.POSITIVE_INFINITY;
                            const isCurrent =
                              effDur > 30 &&
                              currentTime >= approxTimeSec &&
                              currentTime < nextApproxTimeSec;

                            return (
                              <button
                                key={`pdf_slide_${pageNum}`}
                                type="button"
                                onClick={() => {
                                  hapticTap();
                                  if (effDur > 30) {
                                    commitSeekTo(approxTimeSec);
                                    showToast(`Slide ${pageNum} · ${formatClock(approxTimeSec)}`);
                                  }
                                }}
                                className={`relative w-full aspect-video rounded-[10px] overflow-hidden border bg-[#0b1629]/80 cursor-pointer text-left transition-colors ${
                                  isCurrent
                                    ? 'border-[#38bdf8] ring-1 ring-[#38bdf8]'
                                    : 'border-sky-300/20 hover:border-[#38bdf8]/60'
                                }`}
                              >
                                <PdfSlideThumbCard
                                  pdfUrl={pdfSlidesSourceUrl}
                                  pageNumber={pageNum}
                                  alt={`Board Slide ${pageNum}`}
                                />
                                <span className="absolute top-2 left-2 min-w-[24px] h-[24px] px-1.5 rounded-[7px] bg-slate-950/75 backdrop-blur-sm border border-white/15 text-white text-[11px] font-extrabold tabular-nums flex items-center justify-center">
                                  {pageNum}
                                </span>
                                {effDur > 30 && (
                                  <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-[7px] bg-slate-950/75 backdrop-blur-sm border border-sky-300/25 text-[#38bdf8] text-[11px] font-mono font-bold tabular-nums leading-none">
                                    {formatClock(approxTimeSec)}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </>
                      ) : (() => {
                        const effDur = getEffectiveDuration();
                        const segCount = effDur >= 600 ? Math.min(12, Math.max(4, Math.round(effDur / 600))) : 0;
                        return (
                          <div className="py-3 flex flex-col gap-2">
                            {segCount > 0 ? (
                              <>
                                <p className="text-[11px] text-zinc-400 px-0.5">
                                  Lecture Timeline · Tap any timestamp to jump directly
                                </p>
                                {Array.from({ length: segCount }, (_, idx) => {
                                  const tSec = Math.floor((idx / segCount) * effDur);
                                  const nextSec = Math.floor(((idx + 1) / segCount) * effDur);
                                  const isNow = currentTime >= tSec && currentTime < nextSec;
                                  return (
                                    <button
                                      key={`auto_tl_${idx}`}
                                      type="button"
                                      onClick={() => {
                                        hapticTap();
                                        commitSeekTo(tSec);
                                        showToast(`Jumped to ${formatClock(tSec)}`);
                                      }}
                                      className={`w-full px-3 py-2.5 rounded-[9px] border text-left flex items-center justify-between gap-2.5 cursor-pointer transition-colors ${
                                        isNow
                                          ? 'bg-sky-500/20 border-[#38bdf8] text-white'
                                          : 'bg-white/8 border-sky-300/15 text-zinc-200 hover:border-[#38bdf8]/60'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="w-6.5 h-6.5 rounded-[7px] bg-white/[0.08] text-white text-[11.5px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                                          {idx + 1}
                                        </span>
                                        <span className="text-[12.5px] font-semibold truncate">
                                          {idx === 0 ? 'Lecture Intro' : `Part ${idx + 1}`}
                                        </span>
                                      </div>
                                      <span className="px-2 py-0.5 rounded-[6px] bg-slate-950/60 border border-sky-300/20 text-[11px] font-mono font-bold text-[#38bdf8] tabular-nums shrink-0">
                                        {formatClock(tSec)}
                                      </span>
                                    </button>
                                  );
                                })}
                              </>
                            ) : (
                              <p className="text-[12.5px] font-semibold text-zinc-400 text-center py-6">
                                Board slides are not attached for this lecture.
                              </p>
                            )}
                            {chapterNotes.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  hapticTap();
                                  setSideDrawerTab('attachments');
                                }}
                                className="w-full py-2 rounded-[9px] sa-btn-cyan text-xs font-bold cursor-pointer"
                              >
                                Open Class Notes PDF ({chapterNotes.length})
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* TAB 1: SPLIT-SCREEN CLASS NOTES & DPP */}
                  {sideDrawerTab === 'attachments' && (
                    <div className="flex flex-col gap-2.5">
                      {chapterNotes.length === 0 ? (
                        <p className="text-[12.5px] text-zinc-400 py-8 text-center">
                          No PDF notes or DPP attached yet.
                        </p>
                      ) : (
                        <>
                          {(splitPdfLoading || (splitPdfUrl && splitPdfPages > 0)) && (
                            <div className="flex flex-col gap-2">
                              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] bg-white/8 border border-sky-300/18 backdrop-blur-md">
                                <div className="min-w-0 flex-1">
                                  <p className="text-[12px] font-bold text-white truncate">
                                    {splitPdfNote?.title || 'Class Notes'}
                                  </p>
                                  <p className="text-[10.5px] text-zinc-400 tabular-nums">
                                    {splitPdfLoading ? 'Loading PDF pages...' : `${splitPdfPages} pages · Split-Screen Mode`}
                                  </p>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      hapticTap();
                                      setSplitPdfZoom((z) => !z);
                                    }}
                                    aria-label={splitPdfZoom ? 'Fit width' : 'Zoom in'}
                                    title={splitPdfZoom ? 'Fit width' : 'Zoom in'}
                                    className="w-7.5 h-7.5 rounded-[7px] bg-white/10 hover:bg-white/16 border border-white/15 text-zinc-200 flex items-center justify-center cursor-pointer"
                                  >
                                    {splitPdfZoom ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
                                  </button>
                                  {splitPdfNote && (
                                    <button
                                      type="button"
                                      onClick={() => void handleOpenAttachment(splitPdfNote, false)}
                                      aria-label="Open full PDF viewer"
                                      title="Open Fullscreen PDF"
                                      className="w-7.5 h-7.5 rounded-[7px] bg-white/10 hover:bg-white/16 border border-white/15 text-zinc-200 flex items-center justify-center cursor-pointer"
                                    >
                                      <ExternalLink className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {splitPdfNote && !splitPdfNote.unavailable && (
                                    <button
                                      type="button"
                                      onClick={() => void handleSendAttachmentToTelegram(splitPdfNote)}
                                      aria-label="Get on Telegram"
                                      title="Get on Telegram"
                                      className="w-7.5 h-7.5 rounded-[7px] bg-[#0ea5e9] hover:bg-[#0284c7] text-white flex items-center justify-center cursor-pointer"
                                    >
                                      <TelegramBadgeIcon className="w-4 h-4 rounded-full" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      hapticTap();
                                      setSplitPdfNote(null);
                                      setSplitPdfUrl(null);
                                      setSplitPdfPages(0);
                                    }}
                                    aria-label="Back to files list"
                                    title="All Notes & DPP Files"
                                    className="h-7.5 px-2 rounded-[7px] bg-white/10 hover:bg-white/16 border border-white/15 text-[10.5px] font-semibold text-zinc-200 cursor-pointer whitespace-nowrap"
                                  >
                                    Files ({chapterNotes.length})
                                  </button>
                                </div>
                              </div>

                              {splitPdfLoading ? (
                                <div className="flex flex-col gap-2">
                                  {[0, 1].map((idx) => (
                                    <div
                                      key={idx}
                                      className="w-full aspect-[4/3] rounded-[8px] bg-white/8 border border-sky-300/15 sa-skeleton-block"
                                    />
                                  ))}
                                </div>
                              ) : splitPdfUrl ? (
                                <div className={`flex flex-col gap-2 ${splitPdfZoom ? 'overflow-x-auto' : ''}`}>
                                  {Array.from({ length: splitPdfPages }, (_, idx) => {
                                    const pageNum = idx + 1;
                                    return (
                                      <div
                                        key={`split_pdf_${pageNum}`}
                                        className={`relative rounded-[8px] overflow-hidden border border-sky-300/20 bg-white ${
                                          splitPdfZoom ? 'w-[145%] min-w-[440px]' : 'w-full'
                                        }`}
                                      >
                                        <div className="w-full aspect-[16/11]">
                                          <PdfSlideThumbCard
                                            pdfUrl={splitPdfUrl}
                                            pageNumber={pageNum}
                                            alt={`Notes Page ${pageNum}`}
                                            renderWidth={splitPdfZoom ? 960 : 680}
                                          />
                                        </div>
                                        <span className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded-[5px] bg-slate-950/75 text-white text-[10px] font-mono font-bold tabular-nums">
                                          {pageNum} / {splitPdfPages}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </div>
                          )}

                          {/* Notes & DPP File Selector */}
                          {!splitPdfLoading && !splitPdfUrl && (
                            <>
                              {notesList.length > 0 && (
                                <div className="flex flex-col gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setNotesAccordionOpen((v) => !v)}
                                    className="w-full py-1 px-1 flex items-center justify-between text-[12.5px] font-bold text-zinc-200 cursor-pointer"
                                  >
                                    <span>Class Notes ({notesList.length})</span>
                                    {notesAccordionOpen ? (
                                      <ChevronUp className="w-4 h-4 text-zinc-400" />
                                    ) : (
                                      <ChevronDown className="w-4 h-4 text-zinc-400" />
                                    )}
                                  </button>
                                  {notesAccordionOpen && (
                                    <div className="flex flex-col gap-1.5">
                                      {notesList.map((att, idx) => (
                                        <div
                                          key={`note_${att.url || att.title}_${idx}`}
                                          className="px-2.5 py-2 rounded-[9px] bg-white/8 border border-sky-300/15 backdrop-blur-md flex items-center justify-between gap-2"
                                        >
                                          <button
                                            type="button"
                                            onClick={() => void openNoteInSplitView(att)}
                                            className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                                          >
                                            <span className="w-7.5 h-7.5 rounded-[7px] bg-white/10 border border-white/15 text-sky-300 flex items-center justify-center shrink-0">
                                              <Files className="w-3.5 h-3.5" />
                                            </span>
                                            <span className="text-[12px] font-semibold text-white group-hover:text-[#38bdf8] line-clamp-2 leading-snug">
                                              {att.title}
                                            </span>
                                          </button>
                                          {!att.unavailable && (
                                            <div className="flex items-center gap-1.5 shrink-0">
                                              <button
                                                type="button"
                                                onClick={() => void handleSendAttachmentToTelegram(att)}
                                                aria-label={`Get ${att.title} on Telegram`}
                                                title="Get on Telegram"
                                                className="w-7.5 h-7.5 rounded-[7px] bg-[#0ea5e9] hover:bg-[#0284c7] text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                                              >
                                                <TelegramBadgeIcon className="w-3.5 h-3.5 rounded-full" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => void handleOpenAttachment(att, true)}
                                                aria-label={`Download ${att.title}`}
                                                className="w-7.5 h-7.5 rounded-[7px] bg-white/10 hover:bg-white/16 border border-white/15 text-zinc-200 hover:text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                                              >
                                                <Download className="w-3.5 h-3.5" />
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}

                              {dppList.length > 0 && (
                                <div className="flex flex-col gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setDppAccordionOpen((v) => !v)}
                                    className="w-full py-1 px-1 flex items-center justify-between text-[12.5px] font-bold text-zinc-200 cursor-pointer"
                                  >
                                    <span>DPP ({dppList.length})</span>
                                    {dppAccordionOpen ? (
                                      <ChevronUp className="w-4 h-4 text-zinc-400" />
                                    ) : (
                                      <ChevronDown className="w-4 h-4 text-zinc-400" />
                                    )}
                                  </button>
                                  {dppAccordionOpen && (
                                    <div className="flex flex-col gap-1.5">
                                      {dppList.map((att, idx) => (
                                        <div
                                          key={`dpp_${att.url || att.title}_${idx}`}
                                          className="px-2.5 py-2 rounded-[9px] bg-white/8 border border-sky-300/15 backdrop-blur-md flex items-center justify-between gap-2"
                                        >
                                          <button
                                            type="button"
                                            onClick={() => void openNoteInSplitView(att)}
                                            className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                                          >
                                            <span className="w-7.5 h-7.5 rounded-[7px] bg-white/10 border border-white/15 text-sky-300 flex items-center justify-center shrink-0">
                                              <Files className="w-3.5 h-3.5" />
                                            </span>
                                            <span className="text-[12px] font-semibold text-white group-hover:text-[#38bdf8] line-clamp-2 leading-snug">
                                              {att.title}
                                            </span>
                                          </button>
                                          {!att.unavailable && (
                                            <div className="flex items-center gap-1.5 shrink-0">
                                              <button
                                                type="button"
                                                onClick={() => void handleSendAttachmentToTelegram(att)}
                                                aria-label={`Get ${att.title} on Telegram`}
                                                title="Get on Telegram"
                                                className="w-7.5 h-7.5 rounded-[7px] bg-[#0ea5e9] hover:bg-[#0284c7] text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                                              >
                                                <TelegramBadgeIcon className="w-3.5 h-3.5 rounded-full" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => void handleOpenAttachment(att, true)}
                                                aria-label={`Download ${att.title}`}
                                                className="w-7.5 h-7.5 rounded-[7px] bg-white/10 hover:bg-white/16 border border-white/15 text-zinc-200 hover:text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                                              >
                                                <Download className="w-3.5 h-3.5" />
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          )}
                        </>
                      )}
                    </div>
                  )}

                </div>
                )}
              </motion.aside>
            )}
          </AnimatePresence>

          {/* PORTRAIT BELOW-PLAYER DETAILS, DOWNLOAD + GET ON TELEGRAM, MORE LECTURES & BOTTOM BAR */}
          {!isLandscapeStage && sideDrawerTab === null && (
            <div className="flex-1 min-h-0 flex flex-col bg-[#0b0d17] text-white">
              <div className="flex-1 overflow-y-auto px-4 pt-4 pb-6 flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <h2 className="font-display text-[17.5px] font-extrabold text-white leading-snug">
                    {title}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] font-medium text-slate-400 tabular-nums">
                    {effectiveDuration > 0 && (
                      <span>{formatClock(effectiveDuration)}</span>
                    )}
                    <span>HD Quality</span>
                    <span>by {siteName || 'Study Ace'}</span>
                  </div>
                </div>

                {/* Prominent Download + Get on Telegram Row */}
                {allowDownloads && (
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => openDownloadCenter()}
                      className="sa-bouncy-press h-[44px] px-3 rounded-[13px] bg-gradient-to-r from-[#635bff] to-[#7c5cff] text-white text-[13px] font-extrabold inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_rgba(99,91,255,0.34)] cursor-pointer"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      <span>
                        {downloadingVideo
                          ? `${videoDownloadState.percent}%`
                          : offlineEntry || downloadCompleted
                            ? 'Downloaded'
                            : 'Download'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openDownloadCenter()}
                      className="sa-bouncy-press h-[44px] px-3 rounded-[13px] bg-[#0ea5e9] hover:bg-[#0284c7] text-white text-[13px] font-extrabold inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_rgba(14,165,233,0.3)] cursor-pointer"
                    >
                      <TelegramBadgeIcon className="w-4.5 h-4.5 rounded-full shrink-0" />
                      <span>Get on Telegram</span>
                    </button>
                  </div>
                )}

                {/* Collapsible More Lectures (Matches Screenshot 14:51) */}
                {playlist && playlist.length > 0 && (
                  <div className="flex flex-col gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setMoreLecturesExpanded((v) => !v);
                      }}
                      className="w-full py-2 flex items-center justify-between gap-2 text-left cursor-pointer border-t border-white/[0.08]"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-full bg-[#635bff] flex items-center justify-center shrink-0">
                          <Play className="w-3.5 h-3.5 fill-white text-white ml-0.5" />
                        </span>
                        <span className="font-display text-[15.5px] font-extrabold text-white">
                          More Lectures
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="min-w-[26px] h-[24px] px-2 rounded-full bg-white/[0.08] text-indigo-300 text-[12px] font-bold flex items-center justify-center tabular-nums">
                          {playlist.length}
                        </span>
                        {moreLecturesExpanded ? (
                          <ChevronUp className="w-4 h-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                    </button>

                    {moreLecturesExpanded && (
                      <div className="flex flex-col gap-2.5">
                        {playlist.map((lec, idx) => {
                          const lecId = lec._id || lec.videoDetails?._id || `pl_${idx}`;
                          const lecTitle = lec.videoDetails?.name || lec.topic || `Lecture ${idx + 1}`;
                          const lecThumb = lec.videoDetails?.image || lec.teacherImage || poster || '';
                          const lecDur = lec.videoDetails?.duration || '';
                          const isActiveLec = Boolean(
                            (activeLectureId && (lec._id === activeLectureId || lec.videoDetails?._id === activeLectureId)) ||
                            lecTitle === title,
                          );
                          return (
                            <button
                              key={`${lecId}_${idx}`}
                              type="button"
                              onClick={() => {
                                hapticTap();
                                onSelectLecture?.(lec);
                              }}
                              className={`sa-bouncy-press w-full rounded-[15px] p-2.5 flex items-center gap-3 text-left border cursor-pointer transition-colors ${
                                isActiveLec
                                  ? 'bg-[#171936] border-[#635bff] shadow-[0_0_0_1px_rgba(99,91,255,0.3)]'
                                  : 'bg-[#121526] border-white/[0.07] hover:border-white/20'
                              }`}
                            >
                              <div className="relative w-[108px] aspect-video rounded-[10px] overflow-hidden bg-[#1a1f36] shrink-0">
                                {lecThumb ? (
                                  <img
                                    src={lecThumb}
                                    alt={lecTitle}
                                    loading="lazy"
                                    className="w-full h-full object-cover object-center"
                                  />
                                ) : null}
                                <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                                  <span className="w-7 h-7 rounded-full bg-white/90 text-slate-950 flex items-center justify-center shadow">
                                    <Play className="w-3 h-3 fill-current ml-0.5" />
                                  </span>
                                </span>
                                {lecDur && (
                                  <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-bold tabular-nums leading-none">
                                    {lecDur}
                                  </span>
                                )}
                              </div>
                              <div className="min-w-0 flex-1 flex flex-col gap-1">
                                <p
                                  className={`font-display text-[13.5px] font-bold line-clamp-2 leading-snug ${
                                    isActiveLec ? 'text-[#a5a0ff]' : 'text-white'
                                  }`}
                                >
                                  {lecTitle}
                                </p>
                                <p className="text-[11.5px] text-slate-400 truncate">
                                  by {siteName || 'Study Ace'}
                                </p>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Sticky Bottom 3-Tab Action Bar (Attachments | Ask AI | Timeline) */}
              <div className="shrink-0 h-[58px] px-2 bg-[#0d101c] border-t border-white/[0.08] grid grid-cols-3 pb-[env(safe-area-inset-bottom)]">
                <button
                  type="button"
                  onClick={() => openSideDrawer('attachments')}
                  className="sa-bouncy-press flex flex-col items-center justify-center gap-1 text-slate-300 hover:text-white cursor-pointer"
                >
                  <Paperclip className="w-4.5 h-4.5" />
                  <span className="text-[11px] font-semibold leading-none">Attachments</span>
                </button>
                <button
                  type="button"
                  onClick={() => openSideDrawer('ai')}
                  className="sa-bouncy-press flex flex-col items-center justify-center gap-1 text-slate-300 hover:text-white cursor-pointer"
                >
                  <Sparkles className="w-4.5 h-4.5" />
                  <span className="text-[11px] font-semibold leading-none">Ask AI</span>
                </button>
                {enableTimelineSlides ? (
                  <button
                    type="button"
                    onClick={() => openSideDrawer('slides')}
                    className="sa-bouncy-press flex flex-col items-center justify-center gap-1 text-slate-300 hover:text-white cursor-pointer"
                  >
                    <SlidesCarouselIcon className="w-4.5 h-4.5" />
                    <span className="text-[11px] font-semibold leading-none">Timeline</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openDownloadCenter()}
                    className="sa-bouncy-press flex flex-col items-center justify-center gap-1 text-slate-300 hover:text-white cursor-pointer"
                  >
                    <Download className="w-4.5 h-4.5" />
                    <span className="text-[11px] font-semibold leading-none">Download</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      </div>

      {/* 3-Dots (⋮) Minimal Utility Menu — Strictly Attachment + Reload */}
      <AnimatePresence>
        {openMenu === 'top' && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            onClick={() => setOpenMenu(null)}
            className="fixed inset-0 z-[240] bg-transparent flex items-start justify-end p-3 pt-11"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: -4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: -4 }}
              transition={{ duration: 0.12 }}
              onClick={(e) => e.stopPropagation()}
              className="w-[180px] rounded-[12px] hex-player-popover-glass py-1 overflow-hidden"
            >
              <button
                type="button"
                onClick={() => openSideDrawer('attachments')}
                className="w-full px-3.5 py-2.5 hover:bg-white/[0.08] flex items-center gap-3 text-[13.5px] font-medium text-white cursor-pointer transition-colors"
              >
                <Paperclip className="w-[16px] h-[16px] text-sky-300 shrink-0" />
                <span>Attachment</span>
              </button>

              {allowDownloads && (
                <>
                  <button
                    type="button"
                    onClick={() => openDownloadCenter()}
                    className="w-full px-3.5 py-2.5 hover:bg-white/[0.08] flex items-center gap-3 text-[13.5px] font-medium text-white cursor-pointer transition-colors"
                  >
                    <Download className="w-[16px] h-[16px] text-sky-300 shrink-0" />
                    <span>Download Video</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openDownloadCenter()}
                    className="w-full px-3.5 py-2.5 hover:bg-white/[0.08] flex items-center gap-3 text-[13.5px] font-medium text-white cursor-pointer transition-colors"
                  >
                    <TelegramBadgeIcon className="w-[16px] h-[16px] rounded-full shrink-0" />
                    <span>Get on Telegram</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setOpenMenu(null);
                  setPlaybackError(null);
                  setExtractError(null);
                  autoSwitchedRef.current = false;
                  preferBackupOnRetryRef.current = false;
                  silentStreamRefreshRef.current = 0;
                  if (targetPlayUrl) clientStreamCache.delete(targetPlayUrl);
                  setExtractNonce((n) => n + 1);
                  showToast('Reloading stream...');
                }}
                className="w-full px-3.5 py-2.5 hover:bg-white/[0.08] flex items-center gap-3 text-[13.5px] font-medium text-white cursor-pointer transition-colors"
              >
                <RotateCw className="w-[16px] h-[16px] text-sky-300 shrink-0" />
                <span>Reload</span>
              </button>

              {samfygrosExternalUrl && (
                <a
                  href={samfygrosExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    hapticTap();
                    setOpenMenu(null);
                  }}
                  className="w-full px-3.5 py-2.5 hover:bg-white/[0.08] flex items-center gap-3 text-[13.5px] font-medium text-white cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-[16px] h-[16px] text-sky-300 shrink-0" />
                  <span>Samfygros Tab</span>
                </a>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Video Download Sheet (Direct MP4 Quality Download + Instant Get on Telegram) */}
      <RolexVideoDownloadModal
        open={downloadModalOpen}
        onClose={() => setDownloadModalOpen(false)}
        title={title}
        subtitle={subtitle}
        lectureKey={lectureKey}
        poster={poster}
        durationSec={effectiveDuration}
        targetPlayUrl={targetPlayUrl}
        batchId={batchId}
        subjectSlug={subjectSlug}
        activeLectureId={activeLectureId}
        resolvedStream={resolvedStream}
        offlineEntry={offlineEntry}
        onStatusNotify={onStatusNotify}
        onStateChange={setVideoDownloadState}
        onDownloadSaved={onDownloadSaved}
      />
    </motion.div>
  );
}
