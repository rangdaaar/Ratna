import {
  ArrowLeft,
  ArrowRight,
  Atom,
  Award,
  BadgeCheck,
  Bell,
  Bookmark,
  BookmarkPlus,
  BookOpen,
  BookOpenCheck,
  BrainCircuit,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ClipboardCheck,
  Cog,
  Cpu,
  Crown,
  Download,
  Dna,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Flame,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  Globe2,
  GraduationCap,
  HardDrive,
  Headphones,
  Heart,
  HeartHandshake,
  History,
  Home,
  Inbox,
  Info,
  KeyRound,
  Landmark,
  Languages,
  Layers,
  ListChecks,
  Loader2,
  Megaphone,
  Menu,
  MessageCircle,
  Monitor,
  Moon,
  Newspaper,
  Palette,
  Paperclip,
  Pencil,
  Play,
  Plus,
  PlusCircle,
  Printer,
  RefreshCw,
  Scale,
  Search,
  Send,
  Share2,
  Shield,
  Sigma,
  Sparkles,
  Sprout,
  Star,
  Stethoscope,
  Sun,
  Timer,
  Trash2,
  Trees,
  TrendingUp,
  Trophy,
  Tv,
  UserCheck,
  UserRound,
  Users,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackgroundDownloadBar } from './components/BackgroundDownloadBar';
import { DynamicStatusPill, type StatusPillState } from './components/DynamicStatusPill';
import { HexLogo } from './components/HexLogo';
import {
  BatchSkeletonGrid,
  ChapterSkeletonRows,
  LectureSkeletonGrid,
  ListSkeletonRows,
  NotesSkeletonGrid,
  StudyHubSkeleton,
} from './components/InstagramSkeletons';
import {
  OfflineModeBanner,
  useOnlineStatus,
  usePWAInstall,
} from './components/PWAControls';
import type { PdfViewerSource } from './components/PdfViewerModal';
import type { ActiveQuizLaunch } from './components/QuizAttemptModal';
import {
  BouncyContentLoader,
  SA_EASE,
  StudyAceFooterCard,
  StudyAceLivePortal,
  StudyAceLogoBox,
  StudyAcePdfMiniIcon,
  StudyAceSubjectIcon,
  StudyAceThemeDropdownButton,
  type LivePortalItem,
  type ThemePreference,
} from './components/StudyAceUi';
import type { NextTopperSubPageInfo } from './components/NextTopperView';
import {
  FOCUS_PRESETS,
  StudyFocusToolkitModal,
  type FocusPreset,
} from './components/StudyFocusToolkitModal';
import {
  computeChapterCompletionPct,
  deleteVideoPin,
  playSoftFocusChime,
  readChapterRegistry,
  readDailyFocusStats,
  readVideoPins,
  registerChapterLectures,
  saveDailyFocusStats,
  setPendingPinSeek,
  type ChapterLectureRegistryEntry,
  type DailyFocusStats,
  type VideoRevisionPin,
} from './utils/studyToolkit';
import { SmartImage } from './components/SmartImage';
import { TelegramBadgeIcon, TelegramPlaneIcon } from './components/TelegramLogo';
import {
  preloadVideoPlayerChunk,
  prewarmClientStreams,
  prewarmSingleStreamOnIntent,
} from './utils/streamPrewarm';
import { subscribeBackgroundDownloadComplete } from './utils/rolexBackgroundDownloadManager';
import { TelegramWelcomeModal } from './components/TelegramWelcomeModal';
import {
  StudyAceBottomNav,
  StudyAceDownloadsView,
  StudyAceHomeDashboard,
  StudyAceLeaderboardView,
  StudyAceProfileView,
  type BottomNavTab,
} from './components/StudyAceTabViews';

const AccessKeyGateModal = lazy(() =>
  import('./components/AccessKeyGateModal').then((m) => ({ default: m.AccessKeyGateModal })),
);
const AdminPanelModal = lazy(() =>
  import('./components/AdminPanelModal').then((m) => ({ default: m.AdminPanelModal })),
);
const PdfViewerModal = lazy(() =>
  import('./components/PdfViewerModal').then((m) => ({ default: m.PdfViewerModal })),
);
const ProfileModal = lazy(() =>
  import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal })),
);
const QuizAttemptModal = lazy(() =>
  import('./components/QuizAttemptModal').then((m) => ({ default: m.QuizAttemptModal })),
);
const StudyAiModal = lazy(() =>
  import('./components/StudyAiModal').then((m) => ({ default: m.StudyAiModal })),
);
const VidCloudPlayerModal = lazy(() =>
  import('./components/VidCloudPlayerModal').then((m) => ({ default: m.VidCloudPlayerModal })),
);
const NextTopperView = lazy(() =>
  import('./components/NextTopperView').then((m) => ({ default: m.NextTopperView })),
);
const AllTestsView = lazy(() =>
  import('./components/AllTestsView').then((m) => ({ default: m.AllTestsView })),
);
const BooksLibraryView = lazy(() =>
  import('./components/BooksLibraryView').then((m) => ({ default: m.BooksLibraryView })),
);
const HiddenKciPortal = lazy(() =>
  import('./components/HiddenKciPortal').then((m) => ({ default: m.HiddenKciPortal })),
);
import type { NextTopperPlayPayload } from './components/NextTopperView';
import type {
  VidCloudAttachment,
  VidCloudBatch,
  VidCloudBatchDetails,
  VidCloudBatchTest,
  VidCloudContentItem,
  VidCloudScheduleItem,
  VidCloudSubject,
  VidCloudTopic,
} from './types/vidcloud';
import {
  fetchApiJson,
  prefetchApiJson,
  purgePoisonedApiCache,
  readInstantCache,
} from './utils/apiClient';
import {
  extractAttachmentsFromContents,
  preferCloudfrontPdfUrl,
  resolveAttachmentUrl,
  type ParsedNoteAttachment,
} from './utils/attachments';
import {
  backgroundDownloadManager,
  type ActiveBackgroundDownload,
} from './utils/backgroundDownloads';
import {
  cancelBookDownload,
  dismissBookDownload,
  retryBookDownload,
  subscribeBookDownloadComplete,
  subscribeBookDownloadQuotaExceeded,
  useBookDownloads,
} from './utils/bookDownloadManager';
import { hapticBounce, hapticSuccess, hapticTap } from './utils/haptics';
import {
  normalizeTelegramNoteUrl,
  openTelegramBotLink,
  prepareNoteTelegramToken,
  prewarmNoteTelegramToken,
} from './utils/telegramNotes';
import {
  deleteOfflineLecture,
  deleteOfflinePdf,
  formatOfflineBytes,
  getOfflineLecture,
  getOfflinePdf,
  listOfflineLectures,
  listOfflinePdfs,
  OFFLINE_VAULT_LIMIT_BYTES,
  OfflineQuotaExceededError,
  type OfflineLectureEntry,
  type OfflineLectureSummary,
  type OfflinePdfSummary,
} from './utils/offlineVault';
import {
  loadCachedSiteConfig,
  normalizeSiteConfig,
  saveCachedSiteConfig,
  type AccentPreset,
  type SiteConfig,
} from './utils/siteConfig';
import {
  downloadPdfInPage,
  formatDownloadBytes,
} from './utils/streamDownloader';
import {
  applyRealStudyActivity,
  computeRealStreak,
  getUserInitials,
  loadOrCreateUserProfile,
  syncUserProfileToServer,
  updateProfileAvatar,
  updateProfileDisplayName,
  type StudyAceUserProfile,
} from './utils/userProfile';

type LauncherTarget =
  | 'pw'
  | 'nexttopper'
  | 'books'
  | 'alltests'
  | 'downloads'
  | 'favourite';

const THEME_STORAGE_KEY = 'hexcloud_theme_v1';
const ENROLLED_BATCHES_KEY = 'hexcloud_favorites_v1';
const ENROLLED_BATCHES_CACHE_KEY = 'hexstudy_enrolled_batches_cache_v1';
const ACTIVE_STUDY_BATCH_KEY = 'hexstudy_active_batch_v1';
const WATCH_HISTORY_KEY = 'hexstudy_watch_history_v1';
const COMPLETED_LECTURES_KEY = 'hexstudy_completed_lectures_v1';
const RESUME_POS_KEY = 'hexstudy_resume_pos_v1';
const TG_DISMISS_UNTIL_KEY = 'hexstudy_tg_dismiss_until_v1';

interface WatchHistoryItem {
  id: string;
  title: string;
  subtitle: string;
  poster?: string;
  targetUrl?: string;
  offlineId?: string;
  batchId?: string;
  subjectSlug?: string;
  watchedAt: number;
}

const LAST_PLATFORM_KEY = 'studyace_last_platform_v1';

type MainSection = 'home' | 'batches' | 'my-batches' | 'downloads' | 'leaderboard' | 'profile' | 'alltests' | 'books';
type ContentTab = 'videos' | 'notes' | 'DppNotes' | 'exercises' | 'DppVideos';

interface ParsedAppRoute {
  section: MainSection;
  studySubView: 'hub' | 'enrolled' | 'history';
  batchId?: string;
  subjectSlug?: string;
  subjectViewTab?: 'chapters' | 'material';
  topicSlug?: string;
  contentTab?: ContentTab;
  openModal?: 'profile' | 'leaderboard' | 'announcements' | 'about';
}

function contentTabToPathSegment(tab: ContentTab): string {
  switch (tab) {
    case 'notes':
      return 'notes';
    case 'DppNotes':
      return 'dpp-notes';
    case 'DppVideos':
      return 'dpp-videos';
    case 'exercises':
      return 'exercises';
    default:
      return 'videos';
  }
}

function pathSegmentToContentTab(seg?: string): ContentTab | undefined {
  if (!seg) return undefined;
  const lower = seg.toLowerCase();
  if (lower === 'videos' || lower === 'lectures') return 'videos';
  if (lower === 'notes' || lower === 'pdfs') return 'notes';
  if (lower === 'dpp-notes' || lower === 'dppnotes') return 'DppNotes';
  if (lower === 'dpp-videos' || lower === 'dppvideos') return 'DppVideos';
  if (lower === 'exercises' || lower === 'tests' || lower === 'quiz') return 'exercises';
  return undefined;
}

function parseAppPathname(pathname: string): ParsedAppRoute {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  const lower = clean.toLowerCase();
  if (
    lower === '/' ||
    lower === '' ||
    lower === '/home' ||
    lower === '/study' ||
    lower === '/favourite' ||
    lower === '/favourites' ||
    lower === '/favorites'
  ) {
    return { section: 'my-batches', studySubView: 'hub' };
  }
  if (lower === '/batches') {
    return { section: 'batches', studySubView: 'hub' };
  }
  if (
    lower === '/books' ||
    lower.startsWith('/books/') ||
    lower === '/book'
  ) {
    return { section: 'books', studySubView: 'hub' };
  }
  if (
    lower === '/alltests' ||
    lower.startsWith('/alltests/') ||
    lower === '/all-tests' ||
    lower === '/tests'
  ) {
    return { section: 'alltests', studySubView: 'hub' };
  }
  if (lower === '/download' || lower === '/downloads') {
    return { section: 'downloads', studySubView: 'hub' };
  }
  if (
    lower === '/my-batches' ||
    lower === '/mybatches' ||
    lower === '/favourite/enrolled' ||
    lower === '/favourites/enrolled' ||
    lower === '/enrolled'
  ) {
    return { section: 'my-batches', studySubView: 'enrolled' };
  }
  if (
    lower === '/favourite/history' ||
    lower === '/favourites/history' ||
    lower === '/history'
  ) {
    return { section: 'my-batches', studySubView: 'history' };
  }
  if (lower === '/profile') {
    return { section: 'profile', studySubView: 'hub' };
  }
  if (lower === '/leaderboard') {
    return { section: 'leaderboard', studySubView: 'hub' };
  }
  if (lower === '/announcements' || lower === '/notices') {
    return { section: 'my-batches', studySubView: 'hub', openModal: 'announcements' };
  }
  if (lower === '/about') {
    return { section: 'my-batches', studySubView: 'hub', openModal: 'about' };
  }

  const batchMatch = /^\/batch\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/i.exec(clean);
  if (batchMatch) {
    const safeDecode = (s?: string) => {
      if (!s) return undefined;
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    const batchId = safeDecode(batchMatch[1]);
    const seg2 = safeDecode(batchMatch[2]);
    const seg3 = safeDecode(batchMatch[3]);
    const seg4 = safeDecode(batchMatch[4]);
    if (seg3 && seg3.toLowerCase() === 'material' && !seg4) {
      return {
        section: 'batches',
        studySubView: 'hub',
        batchId,
        subjectSlug: seg2,
        subjectViewTab: 'material',
      };
    }
    return {
      section: 'batches',
      studySubView: 'hub',
      batchId,
      subjectSlug: seg2,
      topicSlug: seg3,
      contentTab: pathSegmentToContentTab(seg4),
    };
  }
  return { section: 'my-batches', studySubView: 'hub' };
}

function buildAppPathname(state: {
  section: MainSection;
  studySubView: 'hub' | 'enrolled' | 'history';
  activeBatch: VidCloudBatch | null;
  activeSubject: VidCloudSubject | null;
  subjectViewTab: 'chapters' | 'material';
  activeTopic: VidCloudTopic | null;
  contentTab: ContentTab;
  playerOpen: boolean;
  playerBatchId: string;
  activeLectureId: string;
  pdfOpen: boolean;
  quizOpen: boolean;
  adminOpen: boolean;
  profileOpen: boolean;
  profileTab: 'profile' | 'leaderboard';
  announcementsOpen: boolean;
  noticesOpen: boolean;
  aboutOpen: boolean;
  hubDrawerSheet: string | null;
}): string {
  if (state.adminOpen) return '/admin';
  if (state.quizOpen) return '/quiz';
  if (state.pdfOpen) return '/pdf';
  if (state.playerOpen) {
    const b = state.playerBatchId || state.activeBatch?.batch_id || '';
    const v = state.activeLectureId || 'lecture';
    return b ? `/watch/${encodeURIComponent(b)}/${encodeURIComponent(v)}` : `/watch/${encodeURIComponent(v)}`;
  }
  if (state.profileOpen) return state.profileTab === 'leaderboard' ? '/leaderboard' : '/profile';
  if (state.announcementsOpen) return '/announcements';
  if (state.noticesOpen) return '/notices';
  if (state.aboutOpen) return '/about';
  if (state.hubDrawerSheet) return `/tools/${encodeURIComponent(state.hubDrawerSheet)}`;

  if (state.activeBatch?.batch_id) {
    const base = `/batch/${encodeURIComponent(state.activeBatch.batch_id)}`;
    if (state.activeSubject?.slug) {
      const sub = `${base}/${encodeURIComponent(state.activeSubject.slug)}`;
      if (state.activeTopic?.slug) {
        const topicPath = `${sub}/${encodeURIComponent(state.activeTopic.slug)}`;
        return `${topicPath}/${contentTabToPathSegment(state.contentTab)}`;
      }
      if (state.subjectViewTab === 'material') {
        return `${sub}/material`;
      }
      return sub;
    }
    return base;
  }
  if (state.section === 'books') return '/books';
  if (state.section === 'alltests') return '/alltests';
  if (state.section === 'downloads') return '/download';
  if (state.section === 'leaderboard') return '/leaderboard';
  if (state.section === 'profile') return '/profile';
  if (state.section === 'batches') return '/batches';
  if (state.section === 'my-batches') {
    if (state.studySubView === 'enrolled') return '/my-batches';
    if (state.studySubView === 'history') return '/history';
    return '/study';
  }
  return '/study';
}

const batchDetailCache = new Map<string, VidCloudBatchDetails>();
const batchTestsCache = new Map<string, VidCloudBatchTest[]>();
const topicsCache = new Map<string, VidCloudTopic[]>();
const contentsCache = new Map<string, VidCloudContentItem[]>();
const scheduleAttachmentCache = new Map<string, VidCloudAttachment[]>();
const todaysScheduleCache = new Map<string, { items: VidCloudScheduleItem[]; fetchedAt: number }>();
const LIVE_SCHEDULE_CACHE_MS = 60 * 1000;

function formatEventTime(iso?: string): string {
  if (!iso) return 'Today';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Today';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
}

const IS_MOBILE_UA =
  typeof navigator !== 'undefined' &&
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

const ACCENT_THEME_MAP: Record<
  AccentPreset,
  {
    progressBg: string;
    progressGradient: string;
    glowDark: string;
    glowLight: string;
    drawerActive: string;
    drawerIcon: string;
    drawerBadge: string;
    tabActive: string;
    heroBanner: string;
    pillStrip: string;
  }
> = {
  indigo: {
    progressBg: 'bg-sky-500/20',
    progressGradient: 'linear-gradient(90deg, #0284c7 0%, #14b8a6 100%)',
    glowDark: 'none',
    glowLight: 'none',
    drawerActive: 'sa-btn-cyan',
    drawerIcon: 'text-inherit',
    drawerBadge: 'bg-white/20 text-white',
    tabActive: 'sa-btn-cyan',
    heroBanner: 'from-[#0284c7] via-[#0ea5e9] to-[#14b8a6]',
    pillStrip: 'from-[#0284c7] to-[#14b8a6]',
  },
  cyan: {
    progressBg: 'bg-sky-500/20',
    progressGradient: 'linear-gradient(90deg, #0284c7 0%, #14b8a6 100%)',
    glowDark: 'none',
    glowLight: 'none',
    drawerActive: 'sa-btn-cyan',
    drawerIcon: 'text-inherit',
    drawerBadge: 'bg-white/20 text-white',
    tabActive: 'sa-btn-cyan',
    heroBanner: 'from-[#0284c7] via-[#0ea5e9] to-[#14b8a6]',
    pillStrip: 'from-[#0284c7] to-[#14b8a6]',
  },
  purple: {
    progressBg: 'bg-sky-500/20',
    progressGradient: 'linear-gradient(90deg, #0284c7 0%, #14b8a6 100%)',
    glowDark: 'none',
    glowLight: 'none',
    drawerActive: 'sa-btn-cyan',
    drawerIcon: 'text-inherit',
    drawerBadge: 'bg-white/20 text-white',
    tabActive: 'sa-btn-cyan',
    heroBanner: 'from-[#0284c7] via-[#0ea5e9] to-[#14b8a6]',
    pillStrip: 'from-[#0284c7] to-[#14b8a6]',
  },
  emerald: {
    progressBg: 'bg-emerald-500/20',
    progressGradient: 'linear-gradient(90deg, #059669 0%, #14b8a6 100%)',
    glowDark: 'none',
    glowLight: 'none',
    drawerActive: 'sa-btn-green',
    drawerIcon: 'text-inherit',
    drawerBadge: 'bg-white/20 text-white',
    tabActive: 'sa-btn-green',
    heroBanner: 'from-[#059669] via-[#10b981] to-[#14b8a6]',
    pillStrip: 'from-[#059669] to-[#14b8a6]',
  },
};

const SUBJECT_PALETTES = [
  {
    edgeBg: 'bg-[#0ea5e9]',
    badgeGrad: 'from-[#0284c7] to-[#14b8a6]',
    cardGlow: 'border border-slate-200/70 dark:border-sky-300/15',
    iconTint: 'text-[#0284c7] dark:text-[#38bdf8]',
    arrowHover: 'group-hover:text-[#0ea5e9]',
  },
];

function SubjectIcon({ name, className = 'w-6 h-6' }: { name: string; className?: string }) {
  const lower = name.toLowerCase();
  if (lower.includes('notice') || lower.includes('announce') || lower.includes('update')) {
    return <Megaphone className={className} />;
  }
  if (lower.includes('starter') || lower.includes('orient') || lower.includes('foundation') || lower.includes('intro')) {
    return <Sparkles className={className} />;
  }
  if (lower.includes('phys')) return <Atom className={className} />;
  if (lower.includes('chem')) return <FlaskConical className={className} />;
  if (
    lower.includes('math') ||
    lower.includes('quant') ||
    lower.includes('calc') ||
    lower.includes('algebra') ||
    lower.includes('geom') ||
    lower.includes('trig') ||
    lower.includes('stat')
  ) {
    return <Sigma className={className} />;
  }
  if (lower.includes('csat') || lower.includes('reason') || lower.includes('aptitude') || lower.includes('logic') || lower.includes('mental')) {
    return <BrainCircuit className={className} />;
  }
  if (lower.includes('botany') || lower.includes('plant') || lower.includes('agri')) {
    return <Sprout className={className} />;
  }
  if (lower.includes('anatomy') || lower.includes('med') || lower.includes('health')) {
    return <Stethoscope className={className} />;
  }
  if (lower.includes('zoology') || lower.includes('bio')) {
    return <Dna className={className} />;
  }
  if (
    lower.includes('history') ||
    lower.includes('art') ||
    lower.includes('culture') ||
    lower.includes('heritage') ||
    lower.includes('ancient') ||
    lower.includes('medieval') ||
    lower.includes('modern')
  ) {
    return <Landmark className={className} />;
  }
  if (lower.includes('security') || lower.includes('defense') || lower.includes('defence')) {
    return <Shield className={className} />;
  }
  if (
    lower.includes('polity') ||
    lower.includes('govern') ||
    lower.includes('public admin') ||
    lower.includes('civics') ||
    lower.includes('law') ||
    lower.includes('legal') ||
    lower.includes('brbl') ||
    lower.includes('ethics') ||
    lower.includes('integrity') ||
    lower.includes('constit')
  ) {
    return <Scale className={className} />;
  }
  if (
    lower.includes('env') ||
    lower.includes('ecology') ||
    lower.includes('disaster') ||
    lower.includes('climate')
  ) {
    return <Trees className={className} />;
  }
  if (
    lower.includes('geo') ||
    lower.includes('earth') ||
    lower.includes('sst') ||
    lower.includes('world')
  ) {
    return <Globe2 className={className} />;
  }
  if (
    lower.includes('econ') ||
    lower.includes('abm') ||
    lower.includes('bfm') ||
    lower.includes('ab & fm') ||
    lower.includes('bank') ||
    lower.includes('finan') ||
    lower.includes('account') ||
    lower.includes('comm') ||
    lower.includes('business')
  ) {
    return <TrendingUp className={className} />;
  }
  if (lower.includes('current affair') || lower.includes('gk') || lower.includes('news') || lower.includes('compilation') || lower.includes('static')) {
    return <Newspaper className={className} />;
  }
  if (
    lower.includes('science') ||
    lower.includes('tech') ||
    lower.includes('comp') ||
    lower.includes('coding') ||
    lower.includes('program') ||
    lower.includes('cyber') ||
    lower.includes('software') ||
    lower.includes('ece') ||
    lower.includes('elec') ||
    /\bit\b/.test(lower)
  ) {
    return <Cpu className={className} />;
  }
  if (lower.includes('mech') || lower.includes('civil') || lower.includes('eng')) {
    return <Cog className={className} />;
  }
  if (
    lower.includes('english') ||
    lower.includes('hindi') ||
    lower.includes('odia') ||
    lower.includes('marathi') ||
    lower.includes('sanskrit') ||
    lower.includes('essay') ||
    lower.includes('grammar') ||
    lower.includes('lang') ||
    lower.includes('verbal') ||
    lower.includes('tamil') ||
    lower.includes('telugu') ||
    lower.includes('bengali') ||
    lower.includes('urdu')
  ) {
    return <Languages className={className} />;
  }
  if (lower.includes('sociology') || lower.includes('society') || lower.includes('social') || lower.includes('psych')) {
    return <Users className={className} />;
  }
  if (lower.includes('test') || lower.includes('mock') || lower.includes('quiz') || lower.includes('practice') || lower.includes('dpp')) {
    return <ClipboardCheck className={className} />;
  }
  if (lower.includes('design') || lower.includes('draw') || lower.includes('paint') || lower.includes('music')) {
    return <Palette className={className} />;
  }
  return <BookOpen className={className} />;
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatDayMonthUpper(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }).toUpperCase();
}

function parseHiddenKciRoute(pathname: string): 'login' | 'inv' | null {
  const clean = (pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
  if (clean === '/login' || clean.startsWith('/login/')) return 'login';
  if (clean === '/inv' || clean.startsWith('/inv/')) return 'inv';
  return null;
}

export default function App() {
  const [hiddenKciMode, setHiddenKciMode] = useState<'login' | 'inv' | null>(() =>
    typeof window !== 'undefined' ? parseHiddenKciRoute(window.location.pathname) : null,
  );

  useEffect(() => {
    const syncFromLocation = () => {
      setHiddenKciMode(parseHiddenKciRoute(window.location.pathname));
    };
    window.addEventListener('popstate', syncFromLocation);
    return () => window.removeEventListener('popstate', syncFromLocation);
  }, []);

  if (hiddenKciMode !== null) {
    return (
      <Suspense fallback={null}>
        <HiddenKciPortal
          initialMode={hiddenKciMode}
          onSwitchMode={(nextMode) => {
            try {
              window.history.replaceState({}, '', nextMode === 'inv' ? '/inv' : '/login');
            } catch {
              // ignore history restrictions
            }
            setHiddenKciMode(nextMode);
          }}
          onExit={() => {
            try {
              window.history.pushState({}, '', '/study');
            } catch {
              // ignore history restrictions
            }
            setHiddenKciMode(null);
          }}
        />
      </Suspense>
    );
  }

  return <StudyAceApp />;
}

function StudyAceApp() {
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    if (typeof window === 'undefined') return 'dark';
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
      return 'dark';
    } catch {
      return 'dark';
    }
  });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    setSystemPrefersDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const theme: 'dark' | 'light' =
    themePreference === 'system'
      ? systemPrefersDark
        ? 'dark'
        : 'light'
      : themePreference;

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themePreference);
    } catch {
      // ignore
    }
  }, [theme, themePreference]);

  const [statusPill, setStatusPill] = useState<StatusPillState | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [congratsBanner, setCongratsBanner] = useState<{
    id: number;
    title?: string;
    xp: number;
  } | null>(null);
  const congratsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showCongratsMessage = useCallback((lectureTitle?: string) => {
    if (congratsTimerRef.current) clearTimeout(congratsTimerRef.current);
    const id = Date.now();
    setCongratsBanner({ id, title: lectureTitle, xp: 25 });
    congratsTimerRef.current = setTimeout(() => {
      setCongratsBanner((curr) => (curr?.id === id ? null : curr));
    }, 3400);
  }, []);

  const notifyStatus = useCallback(
    (kind: 'loading' | 'success' | 'error', message: string) => {
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
      const id = Date.now();
      setStatusPill({ id, kind, message });
      statusTimerRef.current = setTimeout(
        () => {
          setStatusPill((curr) => (curr?.id === id ? null : curr));
        },
        kind === 'loading' ? 7500 : 2300,
      );
    },
    [],
  );

  const handleSelectThemePreference = (pref: ThemePreference) => {
    hapticTap();
    setThemePreference(pref);
    notifyStatus(
      'success',
      pref === 'system' ? 'System Theme' : pref === 'light' ? 'Light Mode' : 'Dark Mode',
    );
  };

  // Offline / Online awareness & site configuration (direct app open — no landing page)
  const isOnline = useOnlineStatus();
  const [siteConfig, setSiteConfig] = useState<SiteConfig>(() => loadCachedSiteConfig());
  const [adminLoginOpen, setAdminLoginOpen] = useState(false);
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  const logoTapRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });

  const handleSecretLogoTap = useCallback(() => {
    hapticTap();
    const now = Date.now();
    const withinWindow = now - logoTapRef.current.lastAt < 2500;
    const nextCount = withinWindow ? logoTapRef.current.count + 1 : 1;
    if (nextCount >= 4) {
      logoTapRef.current = { count: 0, lastAt: 0 };
      hapticSuccess();
      setDrawerOpen(false);
      setAdminLoginOpen(true);
      return true;
    }
    logoTapRef.current = { count: nextCount, lastAt: now };
    return false;
  }, []);

  useEffect(() => {
    document.title = siteConfig.siteName || 'Study Ace';
  }, [siteConfig.siteName]);

  useEffect(() => {
    document.documentElement.dataset.accent = siteConfig.accentPreset || 'cyan';
  }, [siteConfig.accentPreset]);

  useEffect(() => {
    void purgePoisonedApiCache(true);
    let active = true;
    fetchApiJson<{ ok?: boolean; config?: Partial<SiteConfig> }>('/api/site-config', {
      cache: 'no-store',
    })
      .then(({ ok, data: json }) => {
        if (!active || !ok || !json?.ok || !json.config) return;
        const normalized = normalizeSiteConfig(json.config);
        setSiteConfig(normalized);
        saveCachedSiteConfig(normalized);
      })
      .catch(() => {
        // fallback to cached config
      });
    return () => {
      active = false;
    };
  }, []);

  // Scroll-reactive frosted glass blur + Telegram Channel Welcome Popup + StudySpark Access Key
  const [isScrolled, setIsScrolled] = useState(false);
  const [telegramPopupOpen, setTelegramPopupOpen] = useState(false);

  const ACCESS_PASS_STORAGE_KEY = 'hexstudy_access_pass_v1';
  const [accessPassToken, setAccessPassToken] = useState<string>(() => {
    try {
      const raw = window.localStorage.getItem(ACCESS_PASS_STORAGE_KEY);
      if (!raw) return '';
      const parsed = JSON.parse(raw) as { token?: string; exp?: number };
      if (parsed.token && parsed.exp && parsed.exp > Date.now()) return parsed.token;
    } catch {
      // ignore
    }
    return '';
  });
  const [accessPassExp, setAccessPassExp] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem(ACCESS_PASS_STORAGE_KEY);
      if (!raw) return 0;
      const parsed = JSON.parse(raw) as { token?: string; exp?: number };
      if (parsed.token && parsed.exp && parsed.exp > Date.now()) return parsed.exp;
    } catch {
      // ignore
    }
    return 0;
  });
  const [keyGateOpen, setKeyGateOpen] = useState(false);
  const [keyVerifyingReturn, setKeyVerifyingReturn] = useState(false);
  const [keyVerifyError, setKeyVerifyError] = useState<string | null>(null);
  const [keyClockTick, setKeyClockTick] = useState(0);

  const hasActiveKeySession = useMemo(() => {
    void keyClockTick;
    return Boolean(accessPassToken && accessPassExp > Date.now());
  }, [accessPassToken, accessPassExp, keyClockTick]);

  const keyRemainingLabel = useMemo(() => {
    void keyClockTick;
    if (!accessPassExp || accessPassExp <= Date.now()) return '';
    const diffMin = Math.max(1, Math.floor((accessPassExp - Date.now()) / 60000));
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  }, [accessPassExp, keyClockTick]);

  const keyLiveCountdown = useMemo(() => {
    void keyClockTick;
    if (!accessPassToken || !accessPassExp || accessPassExp <= Date.now()) return '';
    const totalSec = Math.max(0, Math.floor((accessPassExp - Date.now()) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }, [accessPassToken, accessPassExp, keyClockTick]);

  useEffect(() => {
    if (!accessPassToken || !accessPassExp || accessPassExp <= Date.now()) return;
    const id = window.setInterval(() => setKeyClockTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [accessPassToken, accessPassExp]);

  const handleRevokeAccessSession = useCallback(() => {
    hapticTap();
    setAccessPassToken('');
    setAccessPassExp(0);
    setKeyVerifyError(null);
    setKeyClockTick((n) => n + 1);
    try {
      window.localStorage.removeItem(ACCESS_PASS_STORAGE_KEY);
      const url = new URL(window.location.href);
      if (url.searchParams.has('verify_key') || url.searchParams.has('vip')) {
        url.searchParams.delete('verify_key');
        url.searchParams.delete('vip');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // ignore
    }
    notifyStatus('success', 'Session revoked');
  }, [notifyStatus]);

  // Persistent Announcements / User-to-Admin message state
  const [announcementMessages, setAnnouncementMessages] = useState<
    Array<{
      id: string;
      author: string;
      authorId?: string;
      text: string;
      isOfficial?: boolean;
      createdAt: number;
    }>
  >([]);
  const [announcementInput, setAnnouncementInput] = useState('');
  const [loadingAnnouncements, setLoadingAnnouncements] = useState(false);
  const [sendingAnnouncement, setSendingAnnouncement] = useState(false);

  const fetchAnnouncements = useCallback(async () => {
    setLoadingAnnouncements(true);
    try {
      const resp = await fetch('/api/announcements');
      const json = (await resp.json()) as {
        ok?: boolean;
        messages?: Array<{
          id: string;
          author: string;
          authorId?: string;
          text: string;
          isOfficial?: boolean;
          createdAt: number;
        }>;
      };
      if (resp.ok && json.ok && Array.isArray(json.messages)) {
        setAnnouncementMessages(json.messages);
      }
    } catch {
      // ignore offline error
    } finally {
      setLoadingAnnouncements(false);
    }
  }, []);

  // Unique STUDYACEUSER profile sync (real XP, real daily streak, editable name)
  const [userProfile, setUserProfile] = useState<StudyAceUserProfile>(() =>
    loadOrCreateUserProfile(),
  );
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const watchTrackerRef = useRef<{
    lectureId: string;
    lastPos: number;
    uncreditedSec: number;
  }>({ lectureId: '', lastPos: 0, uncreditedSec: 0 });
  const userProfileRef = useRef(userProfile);
  useEffect(() => {
    userProfileRef.current = userProfile;
  }, [userProfile]);

  const realStreakSnap = useMemo(
    () => computeRealStreak(userProfile.activeDays),
    [userProfile.activeDays],
  );

  const [activeBgDownloads, setActiveBgDownloads] = useState<ActiveBackgroundDownload[]>(() =>
    backgroundDownloadManager.getSnapshot(),
  );
  const activeDownloadingCount = useMemo(
    () => activeBgDownloads.filter((item) => item.status === 'downloading').length,
    [activeBgDownloads],
  );

  const awardXp = useCallback(
    (
      delta: number,
      event: 'heartbeat' | 'lecture' | 'note' | 'key' = 'heartbeat',
      counters?: {
        lectures?: number;
        notes?: number;
        keys?: number;
        downloads?: number;
        watchSeconds?: number;
        label?: string;
        countsForStreak?: boolean;
      },
      passOverride?: { hasValidKey: boolean; keyExp: number | null },
    ) => {
      setUserProfile((prev) => {
        const next = applyRealStudyActivity(prev, {
          xpDelta: delta,
          label: counters?.label,
          lectures: counters?.lectures,
          notes: counters?.notes,
          keys: counters?.keys,
          downloads: counters?.downloads,
          watchSeconds: counters?.watchSeconds,
          countsForStreak: counters?.countsForStreak,
        });
        userProfileRef.current = next;
        void syncUserProfileToServer(next, {
          hasValidKey: passOverride
            ? passOverride.hasValidKey
            : Boolean(accessPassToken && accessPassExp > Date.now()),
          keyExp: passOverride ? passOverride.keyExp : accessPassExp || null,
          event,
        });
        return next;
      });
    },
    [accessPassExp, accessPassToken],
  );

  const handleSaveProfileName = useCallback(
    (nextName: string) => {
      setUserProfile((prev) => {
        const next = updateProfileDisplayName(prev, nextName);
        userProfileRef.current = next;
        void syncUserProfileToServer(next, {
          hasValidKey: Boolean(accessPassToken && accessPassExp > Date.now()),
          keyExp: accessPassExp || null,
          event: 'heartbeat',
        });
        return next;
      });
      notifyStatus('success', 'Profile updated');
    },
    [accessPassExp, accessPassToken, notifyStatus],
  );

  const handleSaveProfileAvatar = useCallback(
    (avatarDataUrl?: string) => {
      setUserProfile((prev) => {
        const next = updateProfileAvatar(prev, avatarDataUrl);
        userProfileRef.current = next;
        return next;
      });
      notifyStatus('success', avatarDataUrl ? 'Profile photo updated' : 'Profile photo removed');
    },
    [notifyStatus],
  );

  // Sync user presence & XP to backend on mount and every 60s
  useEffect(() => {
    const syncNow = () => {
      void syncUserProfileToServer(userProfileRef.current, {
        hasValidKey: Boolean(accessPassToken && accessPassExp > Date.now()),
        keyExp: accessPassExp || null,
        event: 'heartbeat',
      });
    };
    syncNow();
    const timer = window.setInterval(syncNow, 60_000);
    return () => window.clearInterval(timer);
  }, [accessPassExp, accessPassToken]);

  // Handle Access Key verification callback (?verify_key=... / ?g=... / ?vip=...) & validate saved pass
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const verifyCode = (params.get('verify_key') || params.get('g') || '').trim();
    const vipToken = (params.get('vip') || '').trim();

    const clearKeyQueryParams = () => {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('verify_key');
        url.searchParams.delete('g');
        url.searchParams.delete('vip');
        window.history.replaceState({}, '', url.pathname + (url.search ? url.search : '') + url.hash);
      } catch {
        // ignore
      }
    };

    if (verifyCode) {
      setKeyGateOpen(true);
      setKeyVerifyingReturn(true);
      setKeyVerifyError(null);
      clearKeyQueryParams();
      fetch('/api/access-key/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: verifyCode,
          g: verifyCode,
          username: userProfileRef.current.username,
        }),
      })
        .then((r) => r.json())
        .then((json: { ok?: boolean; passToken?: string; exp?: number; durationHours?: number; error?: string }) => {
          if (!active) return;
          if (json.ok && json.passToken && json.exp) {
            setAccessPassToken(json.passToken);
            setAccessPassExp(json.exp);
            try {
              window.localStorage.setItem(
                ACCESS_PASS_STORAGE_KEY,
                JSON.stringify({ token: json.passToken, exp: json.exp }),
              );
            } catch {
              // ignore
            }
            awardXp(30, 'key', { keys: 1 }, { hasValidKey: true, keyExp: json.exp });
            hapticSuccess();
            notifyStatus('success', `Access Key Verified (${json.durationHours || 24}h)!`);
            setTimeout(() => {
              if (active) setKeyGateOpen(false);
            }, 900);
          } else {
            setKeyVerifyError(json.error || 'Verification failed. Please generate a new key.');
            notifyStatus('error', json.error || 'Key verification failed');
          }
        })
        .catch(() => {
          if (!active) return;
          setKeyVerifyError('Could not verify key right now. Please try again.');
        })
        .finally(() => {
          if (active) setKeyVerifyingReturn(false);
        });
      return () => {
        active = false;
      };
    }

    if (vipToken) {
      clearKeyQueryParams();
      fetch(`/api/access-key/status?token=${encodeURIComponent(vipToken)}`)
        .then((r) => r.json())
        .then((json: { ok?: boolean; valid?: boolean; exp?: number | null }) => {
          if (!active) return;
          if (json.ok && json.valid && json.exp) {
            setAccessPassToken(vipToken);
            setAccessPassExp(json.exp);
            try {
              window.localStorage.setItem(
                ACCESS_PASS_STORAGE_KEY,
                JSON.stringify({ token: vipToken, exp: json.exp }),
              );
            } catch {
              // ignore
            }
            hapticSuccess();
            notifyStatus('success', 'VIP Access Unlocked!');
          }
        })
        .catch(() => {
          // ignore
        });
      return () => {
        active = false;
      };
    }

    if (accessPassToken) {
      fetch(`/api/access-key/status?token=${encodeURIComponent(accessPassToken)}`)
        .then((r) => r.json())
        .then((json: { ok?: boolean; required?: boolean; valid?: boolean; exp?: number | null }) => {
          if (!active) return;
          if (json.ok && json.required && !json.valid) {
            setAccessPassToken('');
            setAccessPassExp(0);
            try {
              window.localStorage.removeItem(ACCESS_PASS_STORAGE_KEY);
            } catch {
              // ignore
            }
          } else if (json.ok && json.valid && json.exp) {
            setAccessPassExp(json.exp);
          }
        })
        .catch(() => {
          // ignore network offline
        });
    }

    return () => {
      active = false;
    };
  }, [notifyStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const requireValidAccessKey = useCallback((): boolean => {
    if (!siteConfig.keySystemEnabled) return true;
    if (accessPassToken && accessPassExp > Date.now()) return true;
    setKeyVerifyError(null);
    setKeyGateOpen(true);
    return false;
  }, [siteConfig.keySystemEnabled, accessPassToken, accessPassExp]);

  useEffect(() => {
    const onScroll = () => {
      const next = window.scrollY > 8;
      setIsScrolled((prev) => (prev === next ? prev : next));
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (siteConfig.underMaintenance) return;
    const effectiveLink = siteConfig.channelLink || 'https://t.me/+s_328SutElUwOWI1';
    if (!effectiveLink) return;
    try {
      const dismissUntil = Number(window.localStorage.getItem(TG_DISMISS_UNTIL_KEY) || '0');
      if (dismissUntil > Date.now()) return;
      const timer = setTimeout(() => {
        setTelegramPopupOpen(true);
      }, 650);
      return () => clearTimeout(timer);
    } catch {
      // ignore
    }
  }, [siteConfig.underMaintenance, siteConfig.channelLink]);

  // Drawer & main section — defaults directly to Study
  const initialRouteRef = useRef<ParsedAppRoute>(
    typeof window !== 'undefined'
      ? parseAppPathname(window.location.pathname)
      : { section: 'my-batches', studySubView: 'hub' },
  );
  const hasUserNavigatedRef = useRef(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [platformMenuOpen, setPlatformMenuOpen] = useState(false);
  const platformMenuRef = useRef<HTMLDivElement | null>(null);
  const [studyBatchDropdownOpen, setStudyBatchDropdownOpen] = useState(false);
  const studyBatchDropdownRef = useRef<HTMLDivElement | null>(null);
  const [showAllTodayClasses, setShowAllTodayClasses] = useState(false);
  const [donateBatchModalOpen, setDonateBatchModalOpen] = useState(false);
  const [donateBatchName, setDonateBatchName] = useState('');
  const [donateBatchNotes, setDonateBatchNotes] = useState('');
  const [donateBatchSubmitting, setDonateBatchSubmitting] = useState(false);
  const [section, setSection] = useState<MainSection>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine
      ? 'downloads'
      : initialRouteRef.current.section,
  );
  const [activePlatform, setActivePlatform] = useState<'pw' | 'nexttopper'>('pw');
  const [, setLastLauncherPlatform] = useState<LauncherTarget>(() => {
    try {
      const saved = window.localStorage.getItem(LAST_PLATFORM_KEY) as LauncherTarget | null;
      if (
        saved === 'pw' ||
        saved === 'nexttopper' ||
        saved === 'books' ||
        saved === 'alltests' ||
        saved === 'downloads' ||
        saved === 'favourite'
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'pw';
  });
  const pwaInstall = usePWAInstall();
  const [ntSubPage, setNtSubPage] = useState<NextTopperSubPageInfo | null>(null);
  const [ntFilterNonce, setNtFilterNonce] = useState(0);
  const [ntFilterTarget, setNtFilterTarget] = useState<'new' | 'fav' | 'old' | null>(null);
  const [profileModalTab, setProfileModalTab] = useState<'profile' | 'leaderboard'>('profile');
  const [announcementsOpen, setAnnouncementsOpen] = useState(false);
  const [aboutModalOpen, setAboutModalOpen] = useState(false);
  const [adminMsgSentNotice, setAdminMsgSentNotice] = useState(false);

  useEffect(() => {
    if (!platformMenuOpen && !studyBatchDropdownOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (platformMenuOpen && platformMenuRef.current && !platformMenuRef.current.contains(target)) {
        setPlatformMenuOpen(false);
      }
      if (
        studyBatchDropdownOpen &&
        studyBatchDropdownRef.current &&
        !studyBatchDropdownRef.current.contains(target)
      ) {
        setStudyBatchDropdownOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlatformMenuOpen(false);
        setStudyBatchDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, { passive: true });
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [platformMenuOpen, studyBatchDropdownOpen]);

  useEffect(() => {
    if (announcementsOpen) {
      setAdminMsgSentNotice(false);
      void fetchAnnouncements();
    }
  }, [announcementsOpen, fetchAnnouncements]);

  const handleSubmitDonateBatch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const bName = donateBatchName.trim();
      const notes = donateBatchNotes.trim();
      if (!bName || donateBatchSubmitting) return;
      hapticTap();
      setDonateBatchSubmitting(true);
      try {
        const resp = await fetch('/api/admin-messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: `[DONATE BATCH] ${bName}${notes ? ` — ${notes}` : ''}`,
            author: userProfile.displayName || userProfile.username || 'Student',
            authorId: userProfile.username,
          }),
        });
        const json = (await resp.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (resp.ok && json?.ok) {
          setDonateBatchName('');
          setDonateBatchNotes('');
          setDonateBatchModalOpen(false);
          hapticSuccess();
          notifyStatus('success', 'Batch donation submitted! Thank you');
        } else {
          notifyStatus('error', json?.error || 'Could not submit right now');
        }
      } catch {
        notifyStatus('error', 'Network error');
      } finally {
        setDonateBatchSubmitting(false);
      }
    },
    [donateBatchName, donateBatchNotes, donateBatchSubmitting, notifyStatus, userProfile.displayName, userProfile.username],
  );

  const handleSendMessageToAdmin = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = announcementInput.trim();
      if (!trimmed || sendingAnnouncement) return;
      hapticTap();
      setSendingAnnouncement(true);
      try {
        const resp = await fetch('/api/admin-messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: trimmed,
            author: userProfile.displayName || userProfile.username || 'Student',
            authorId: userProfile.username,
          }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (resp.ok && json?.ok) {
          setAnnouncementInput('');
          setAdminMsgSentNotice(true);
          hapticSuccess();
          notifyStatus('success', 'Message sent to Admin');
        } else {
          notifyStatus('error', json?.error || 'Could not send message');
        }
      } catch {
        notifyStatus('error', 'Network error');
      } finally {
        setSendingAnnouncement(false);
      }
    },
    [announcementInput, notifyStatus, sendingAnnouncement, userProfile.displayName, userProfile.username],
  );
  const [activeQuiz, setActiveQuiz] = useState<ActiveQuizLaunch | null>(null);
  const [batchTests, setBatchTests] = useState<VidCloudBatchTest[]>([]);
  const [loadingBatchTests, setLoadingBatchTests] = useState(false);
  const [upcomingToast, setUpcomingToast] = useState<{
    title: string;
    message: string;
    variant?: 'info' | 'added' | 'removed';
  } | null>(null);
  const upcomingToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deferredBannerIds, setDeferredBannerIds] = useState<Record<string, boolean>>({});

  const showUpcomingToast = useCallback(
    (title: string, message: string, variant: 'info' | 'added' | 'removed' = 'info') => {
      if (upcomingToastTimerRef.current) clearTimeout(upcomingToastTimerRef.current);
      setUpcomingToast({ title, message, variant });
      upcomingToastTimerRef.current = setTimeout(() => {
        setUpcomingToast(null);
      }, 3600);
    },
    [],
  );

  // Batch catalog state
  const [batches, setBatches] = useState<VidCloudBatch[]>([]);
  const [totalBatchesCount, setTotalBatchesCount] = useState<number>(0);
  const [filteredTotal, setFilteredTotal] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');
  const [batchCategoryChip, setBatchCategoryChip] = useState<string>('All');
  const [page, setPage] = useState<number>(1);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loadingBatches, setLoadingBatches] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Enrolled Batches ("My Batches")
  const [enrolledIds, setEnrolledIds] = useState<string[]>(() => {
    try {
      const saved = window.localStorage.getItem(ENROLLED_BATCHES_KEY);
      return saved ? (JSON.parse(saved) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [enrolledBatches, setEnrolledBatches] = useState<VidCloudBatch[]>(() => {
    try {
      const cached = window.localStorage.getItem(ENROLLED_BATCHES_CACHE_KEY);
      const parsed = cached ? (JSON.parse(cached) as VidCloudBatch[]) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [loadingEnrolled, setLoadingEnrolled] = useState<boolean>(() => {
    try {
      const hasIds = window.localStorage.getItem(ENROLLED_BATCHES_KEY);
      const hasCache = window.localStorage.getItem(ENROLLED_BATCHES_CACHE_KEY);
      if (hasCache) {
        const parsed = JSON.parse(hasCache) as VidCloudBatch[];
        if (Array.isArray(parsed) && parsed.length > 0) return false;
      }
      return hasIds === null;
    } catch {
      return false;
    }
  });
  const [selectedStudyBatchId, setSelectedStudyBatchId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(ACTIVE_STUDY_BATCH_KEY) || '';
    } catch {
      return '';
    }
  });
  const seededDefaultBatchRef = useRef(false);

  // Live / Today's Schedule for Active Study Batch
  const [todaySchedule, setTodaySchedule] = useState<VidCloudScheduleItem[]>([]);
  const [loadingSchedule, setLoadingSchedule] = useState<boolean>(false);

  // Modals & sheets for Study Hub
  const [batchSwitcherOpen, setBatchSwitcherOpen] = useState(false);
  const [noticesModalOpen, setNoticesModalOpen] = useState(false);
  const [communityModalOpen, setCommunityModalOpen] = useState(false);
  const [hubDrawerSheet, setHubDrawerSheet] = useState<'tests' | null>(null);
  const [studySubView, setStudySubView] = useState<'hub' | 'enrolled' | 'history'>(
    () => initialRouteRef.current.studySubView,
  );
  const [watchHistory, setWatchHistory] = useState<WatchHistoryItem[]>(() => {
    try {
      const raw = window.localStorage.getItem(WATCH_HISTORY_KEY);
      const parsed = raw ? (JSON.parse(raw) as WatchHistoryItem[]) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [completedLectureIds, setCompletedLectureIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(COMPLETED_LECTURES_KEY);
      const parsed = raw ? (JSON.parse(raw) as string[]) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [resumePositions, setResumePositions] = useState<
    Record<string, { t: number; d: number }>
  >(() => {
    try {
      const raw = window.localStorage.getItem(RESUME_POS_KEY);
      const parsed = raw ? (JSON.parse(raw) as Record<string, { t: number; d: number }>) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  const [resumeBarDismissed, setResumeBarDismissed] = useState<boolean>(false);
  const [pendingSwitchBatchId, setPendingSwitchBatchId] = useState<string>('');

  // Details preview modal
  const [detailsModalBatch, setDetailsModalBatch] = useState<VidCloudBatch | null>(null);
  const [enrollSuccessBatch, setEnrollSuccessBatch] = useState<VidCloudBatch | null>(null);
  const [detailsModalData, setDetailsModalData] = useState<VidCloudBatchDetails | null>(null);
  const [loadingDetailsModal, setLoadingDetailsModal] = useState<boolean>(false);

  // Active Batch -> Subject -> Topic -> Content drilldown
  const [activeBatch, setActiveBatch] = useState<VidCloudBatch | null>(null);
  const [activeBatchDetails, setActiveBatchDetails] = useState<VidCloudBatchDetails | null>(null);
  const [loadingBatchDetail, setLoadingBatchDetail] = useState<boolean>(false);
  const [batchDetailError, setBatchDetailError] = useState<string | null>(null);
  const [classesTab, setClassesTab] = useState<'description' | 'subjects' | 'live' | 'test'>('subjects');

  const [activeSubject, setActiveSubject] = useState<VidCloudSubject | null>(null);
  const [topics, setTopics] = useState<VidCloudTopic[]>([]);
  const [topicFilter, setTopicFilter] = useState<string>('');
  const [topicCategoryFilter, setTopicCategoryFilter] = useState<'all' | 'chapter' | 'material'>('all');
  const [visibleTopicsCount, setVisibleTopicsCount] = useState<number>(12);
  const [loadingTopics, setLoadingTopics] = useState<boolean>(false);
  const [loadingMoreTopics, setLoadingMoreTopics] = useState<boolean>(false);
  const [moreTopicsNextPage, setMoreTopicsNextPage] = useState<number | null>(null);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const topicsReqSeqRef = useRef<number>(0);

  // Real Chapter Completion Registry + Video Revision Pins + Study Focus Timer
  const [chapterRegistry, setChapterRegistry] = useState<Record<string, ChapterLectureRegistryEntry>>(() =>
    readChapterRegistry(),
  );
  const [videoPins, setVideoPins] = useState<VideoRevisionPin[]>(() => readVideoPins());
  const [focusToolkitOpen, setFocusToolkitOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiInitialPrompt, setAiInitialPrompt] = useState<string | null>(null);
  const [aiQuestionCtx, setAiQuestionCtx] = useState<string | undefined>(undefined);
  const [focusToolkitTab, setFocusToolkitTab] = useState<'timer' | 'pins'>('timer');
  const [focusPresetId, setFocusPresetId] = useState<FocusPreset['id']>('pomodoro');
  const [focusTotalSec, setFocusTotalSec] = useState<number>(25 * 60);
  const [focusRemainingSec, setFocusRemainingSec] = useState<number>(25 * 60);
  const [focusRunning, setFocusRunning] = useState<boolean>(false);
  const [focusStats, setFocusStats] = useState<DailyFocusStats>(() => readDailyFocusStats());

  useEffect(() => {
    const syncPins = () => setVideoPins(readVideoPins());
    window.addEventListener('studyace:pins-changed', syncPins);
    return () => window.removeEventListener('studyace:pins-changed', syncPins);
  }, []);

  useEffect(() => {
    if (!focusRunning) return;
    const id = window.setInterval(() => {
      setFocusRemainingSec((prev) => {
        if (prev <= 1) {
          setFocusRunning(false);
          playSoftFocusChime();
          const completedMins = Math.max(1, Math.round(focusTotalSec / 60));
          if (focusPresetId !== 'break') {
            setFocusStats((curr) => {
              const base = readDailyFocusStats();
              const next: DailyFocusStats = {
                ...base,
                focusMinutesToday: (base.dateKey === curr.dateKey ? curr.focusMinutesToday : 0) + completedMins,
                sessionsToday: (base.dateKey === curr.dateKey ? curr.sessionsToday : 0) + 1,
                dailyGoalMinutes: curr.dailyGoalMinutes,
              };
              saveDailyFocusStats(next);
              return next;
            });
            notifyStatus('success', `Focus session complete (+${completedMins}m logged!)`);
          } else {
            notifyStatus('success', 'Break over — ready for your next focus sprint!');
          }
          return focusTotalSec;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [focusRunning, focusTotalSec, focusPresetId, notifyStatus]);

  const [activeTopic, setActiveTopic] = useState<VidCloudTopic | null>(null);
  const [contentTab, setContentTab] = useState<ContentTab>('videos');
  const [contentFilter, setContentFilter] = useState<string>('');
  const [contents, setContents] = useState<VidCloudContentItem[]>([]);
  const [prefetchedTopicNotes, setPrefetchedTopicNotes] = useState<ParsedNoteAttachment[]>([]);
  const [loadingContents, setLoadingContents] = useState<boolean>(false);
  const [contentsError, setContentsError] = useState<string | null>(null);
  const [subjectViewTab, setSubjectViewTab] = useState<'chapters' | 'material'>('chapters');

  // Lecture Quick Notes and In-App PDF Reader
  const [lectureNotesModal, setLectureNotesModal] = useState<{
    title: string;
    attachments: ParsedNoteAttachment[];
  } | null>(null);
  const [pdfViewerSource, setPdfViewerSource] = useState<PdfViewerSource | null>(null);
  const [resolvingNoteKey, setResolvingNoteKey] = useState<string | null>(null);

  // Fullscreen Player & Offline Vault State
  const [playerOpen, setPlayerOpen] = useState(false);
  const [playerTitle, setPlayerTitle] = useState('');
  const [playerSubtitle, setPlayerSubtitle] = useState('');
  const [playerPoster, setPlayerPoster] = useState('');
  const [playerUrl, setPlayerUrl] = useState('');
  const [activeLectureId, setActiveLectureId] = useState('');
  const [playerBatchId, setPlayerBatchId] = useState('');
  const [playerSubjectSlug, setPlayerSubjectSlug] = useState('');
  const [playerAutoOpenDownload, setPlayerAutoOpenDownload] = useState(false);
  const [playerPlaylist, setPlayerPlaylist] = useState<VidCloudContentItem[]>([]);
  const [playerOfflineEntry, setPlayerOfflineEntry] = useState<OfflineLectureEntry | null>(null);
  const [offlineDownloads, setOfflineDownloads] = useState<OfflineLectureSummary[]>([]);
  const [offlinePdfs, setOfflinePdfs] = useState<OfflinePdfSummary[]>([]);
  const [loadingDownloads, setLoadingDownloads] = useState(false);
  const [quotaAlertMessage, setQuotaAlertMessage] = useState<string | null>(null);
  const [offlineHtmlViewer, setOfflineHtmlViewer] = useState<{
    title: string;
    subtitle?: string;
    blobUrl: string;
  } | null>(null);
  const offlineHtmlIframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeBookDownloads = useBookDownloads();

  const openOfflineHtmlBlob = useCallback((title: string, subtitle: string, htmlBlob: Blob) => {
    const blobUrl = URL.createObjectURL(htmlBlob);
    setOfflineHtmlViewer((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return { title, subtitle, blobUrl };
    });
  }, []);

  const closeOfflineHtmlViewer = useCallback(() => {
    setOfflineHtmlViewer((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
  }, []);

  const offlineBooks = useMemo(
    () => offlinePdfs.filter((p) => p.category === 'book'),
    [offlinePdfs],
  );
  const offlineNotesOnly = useMemo(
    () => offlinePdfs.filter((p) => p.category !== 'book'),
    [offlinePdfs],
  );
  const offlineStorageStats = useMemo(() => {
    let videoBytes = 0;
    let bookBytes = 0;
    let noteBytes = 0;
    for (const l of offlineDownloads) videoBytes += Math.max(0, Number(l.sizeBytes) || 0);
    for (const p of offlinePdfs) {
      const sz = Math.max(0, Number(p.sizeBytes) || 0);
      if (p.category === 'book') bookBytes += sz;
      else noteBytes += sz;
    }
    const usedBytes = videoBytes + bookBytes + noteBytes;
    const remainingBytes = Math.max(0, OFFLINE_VAULT_LIMIT_BYTES - usedBytes);
    const percent = Math.min(100, (usedBytes / OFFLINE_VAULT_LIMIT_BYTES) * 100);
    return {
      usedBytes,
      limitBytes: OFFLINE_VAULT_LIMIT_BYTES,
      remainingBytes,
      percent,
      videoBytes,
      bookBytes,
      noteBytes,
    };
  }, [offlineDownloads, offlinePdfs]);

  const refreshOfflineDownloads = useCallback(async () => {
    setLoadingDownloads(true);
    try {
      const [lecturesRes, pdfsRes] = await Promise.allSettled([
        listOfflineLectures(),
        listOfflinePdfs(),
      ]);
      if (lecturesRes.status === 'fulfilled') {
        setOfflineDownloads(lecturesRes.value);
      }
      if (pdfsRes.status === 'fulfilled') {
        setOfflinePdfs(pdfsRes.value);
      }
    } finally {
      setLoadingDownloads(false);
    }
  }, []);

  useEffect(() => {
    void refreshOfflineDownloads();
  }, [refreshOfflineDownloads]);

  // Auto-open Downloads directly whenever the app is opened or transitions offline
  useEffect(() => {
    if (!isOnline) {
      setActiveBatch(null);
      setActiveSubject(null);
      setActiveTopic(null);
      setSection('downloads');
      void refreshOfflineDownloads();
    }
  }, [isOnline, refreshOfflineDownloads]);

  useEffect(() => {
    const unsubList = backgroundDownloadManager.subscribe((items) => {
      setActiveBgDownloads(items);
    });
    const unsubDone = backgroundDownloadManager.onCompleted((entry) => {
      void refreshOfflineDownloads();
      awardXp(10, 'lecture', {
        downloads: 1,
        label: `Downloaded ${entry.title.slice(0, 32)}`,
      });
      notifyStatus('success', `Saved in App Downloads: ${entry.title.slice(0, 22)}`);
    });
    const unsubRolexDone = subscribeBackgroundDownloadComplete((entry) => {
      void refreshOfflineDownloads();
      awardXp(10, 'lecture', {
        downloads: 1,
        label: `Downloaded ${entry.title.slice(0, 32)}`,
      });
      notifyStatus('success', `Saved in App Downloads: ${entry.title.slice(0, 22)}`);
    });
    const unsubBookDone = subscribeBookDownloadComplete((entry) => {
      void refreshOfflineDownloads();
      setQuotaAlertMessage(null);
      notifyStatus('success', `Saved in App: ${entry.title.slice(0, 28)}`);
    });
    const unsubBookQuota = subscribeBookDownloadQuotaExceeded((err) => {
      setQuotaAlertMessage(err.message);
      notifyStatus('error', err.message);
      setActiveBatch(null);
      setActiveSubject(null);
      setActiveTopic(null);
      setSection('downloads');
    });
    return () => {
      unsubList();
      unsubDone();
      unsubRolexDone();
      unsubBookDone();
      unsubBookQuota();
    };
  }, [awardXp, notifyStatus, refreshOfflineDownloads]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchQuery);
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const fetchBatches = useCallback(
    async (targetPage: number, append: boolean) => {
      const params = new URLSearchParams({
        page: String(targetPage),
        limit: '24',
      });
      if (debouncedQuery.trim()) params.set('q', debouncedQuery.trim());
      const reqUrl = `/api/vidcloud/batches?${params.toString()}`;

      // 0ms Instant SWR render from local cache before network finishes
      const instant = !append
        ? readInstantCache<{
            success?: boolean;
            data?: VidCloudBatch[];
            total?: number;
            filteredTotal?: number;
            hasMore?: boolean;
          }>(reqUrl)
        : null;
      if (instant?.success && Array.isArray(instant.data) && instant.data.length > 0) {
        setBatches(instant.data);
        if (typeof instant.total === 'number') setTotalBatchesCount(instant.total);
        if (typeof instant.filteredTotal === 'number') setFilteredTotal(instant.filteredTotal);
        setHasMore(Boolean(instant.hasMore));
        setLoadingBatches(false);
      } else if (append) {
        setLoadingMore(true);
      } else {
        setLoadingBatches(true);
      }
      setBatchError(null);

      try {
        const { ok, data: json } = await fetchApiJson<{
          success?: boolean;
          data?: VidCloudBatch[];
          total?: number;
          filteredTotal?: number;
          hasMore?: boolean;
          error?: string;
        }>(reqUrl);

        if (!ok || !json.success) {
          throw new Error(json.error || 'Failed to fetch batches');
        }

        const incoming = json.data || [];
        setBatches((prev) => {
          const combined = append ? [...prev, ...incoming] : incoming;
          const seen = new Set<string>();
          return combined.filter((b) => {
            if (!b?.batch_id || seen.has(b.batch_id)) return false;
            seen.add(b.batch_id);
            return true;
          });
        });
        if (typeof json.total === 'number') setTotalBatchesCount(json.total);
        if (typeof json.filteredTotal === 'number') setFilteredTotal(json.filteredTotal);
        setHasMore(Boolean(json.hasMore));

        // First-boot auto-seed: open straight into a ready Study batch without celebration popup
        if (!append && !debouncedQuery.trim() && !seededDefaultBatchRef.current && incoming.length > 0) {
          let hasSavedEnrollments = false;
          try {
            hasSavedEnrollments = window.localStorage.getItem(ENROLLED_BATCHES_KEY) !== null;
          } catch {
            // ignore
          }
          if (!hasSavedEnrollments) {
            seededDefaultBatchRef.current = true;
            const starter =
              incoming.find((b) => Boolean(b.photo && b.photo.trim().length > 0)) || incoming[0];
            setEnrolledIds([starter.batch_id]);
            setEnrolledBatches([starter]);
            setSelectedStudyBatchId(starter.batch_id);
            setLoadingEnrolled(false);
            try {
              window.localStorage.setItem(ENROLLED_BATCHES_KEY, JSON.stringify([starter.batch_id]));
              window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, starter.batch_id);
            } catch {
              // ignore
            }
          } else {
            setLoadingEnrolled(false);
          }
        }
      } catch (err) {
        const isOfflineErr = typeof navigator !== 'undefined' && !navigator.onLine;
        const msg = isOfflineErr
          ? 'You are offline. Open saved Downloads to watch without internet.'
          : err instanceof Error
            ? err.message
            : 'Unable to load batches';
        setBatchError(msg);
        setLoadingEnrolled(false);
        if (!isOfflineErr) {
          notifyStatus('error', 'Failed to load batches');
        }
      } finally {
        setLoadingBatches(false);
        setLoadingMore(false);
      }
    },
    [debouncedQuery, notifyStatus],
  );

  // Route-aware lazy catalog fetch: /download and /favourite skip heavy catalog API calls until /batches is opened
  const hasFetchedBatchesOnceRef = useRef(false);
  useEffect(() => {
    const needsCatalogNow =
      section === 'batches' ||
      Boolean(debouncedQuery.trim()) ||
      (section === 'my-batches' && enrolledIds.length === 0 && !hasFetchedBatchesOnceRef.current);
    if (!needsCatalogNow) {
      if (loadingBatches && batches.length === 0) setLoadingBatches(false);
      return;
    }
    hasFetchedBatchesOnceRef.current = true;
    void fetchBatches(1, false);
  }, [section, debouncedQuery, fetchBatches, enrolledIds.length]);

  useEffect(() => {
    if (isOnline && section === 'batches' && batches.length === 0 && !loadingBatches) {
      hasFetchedBatchesOnceRef.current = true;
      void fetchBatches(1, false);
    }
  }, [isOnline, section, batches.length, loadingBatches, fetchBatches]);

  // Fetch full batch objects for "My Batches"
  useEffect(() => {
    if (enrolledIds.length === 0) {
      setEnrolledBatches([]);
      try {
        window.localStorage.removeItem(ENROLLED_BATCHES_CACHE_KEY);
      } catch {
        // ignore
      }
      return;
    }
    let cancelled = false;
    if (enrolledBatches.length === 0) setLoadingEnrolled(true);
    fetchApiJson<{ data?: VidCloudBatch[] }>(
      `/api/vidcloud/batches?ids=${encodeURIComponent(enrolledIds.join(','))}&limit=50`,
    )
      .then(({ data: json }) => {
        if (cancelled) return;
        const rawList = Array.isArray(json.data) ? json.data : [];
        const seenFav = new Set<string>();
        const list = rawList.filter((b) => {
          if (!b?.batch_id || seenFav.has(b.batch_id)) return false;
          seenFav.add(b.batch_id);
          return true;
        });
        setEnrolledBatches(list);
        try {
          window.localStorage.setItem(ENROLLED_BATCHES_CACHE_KEY, JSON.stringify(list));
        } catch {
          // ignore
        }
        if (list.length > 0 && (!selectedStudyBatchId || !list.some((b) => b.batch_id === selectedStudyBatchId))) {
          setSelectedStudyBatchId(list[0].batch_id);
          try {
            window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, list[0].batch_id);
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingEnrolled(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enrolledIds, selectedStudyBatchId]);

  const activeStudyBatch = useMemo(() => {
    if (enrolledBatches.length === 0) return null;
    return (
      enrolledBatches.find((b) => b.batch_id === selectedStudyBatchId) || enrolledBatches[0]
    );
  }, [enrolledBatches, selectedStudyBatchId]);

  const fetchBatchSchedule = useCallback(async (batchId: string, force = false) => {
    if (!batchId) {
      setTodaySchedule([]);
      return;
    }
    const cached = !force ? todaysScheduleCache.get(batchId) : undefined;
    if (cached && Date.now() - cached.fetchedAt < LIVE_SCHEDULE_CACHE_MS) {
      setTodaySchedule(cached.items);
      setLoadingSchedule(false);
      return;
    }
    if (!cached) {
      setLoadingSchedule(true);
    } else {
      setTodaySchedule(cached.items);
    }
    try {
      const { ok, data: json } = await fetchApiJson<{
        success?: boolean;
        data?: VidCloudScheduleItem[];
      }>(`/api/vidcloud/batch/${encodeURIComponent(batchId)}/todays-schedule`);
      const items = ok && Array.isArray(json.data) ? json.data : [];
      todaysScheduleCache.set(batchId, { items, fetchedAt: Date.now() });
      setTodaySchedule(items);
    } catch {
      if (!cached) setTodaySchedule([]);
    } finally {
      setLoadingSchedule(false);
    }
  }, []);

  useEffect(() => {
    const batchId = activeStudyBatch?.batch_id;
    if (!batchId) {
      setTodaySchedule([]);
      return;
    }
    void fetchBatchSchedule(batchId);
    const intervalId = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void fetchBatchSchedule(batchId, true);
      }
    }, LIVE_SCHEDULE_CACHE_MS);
    return () => window.clearInterval(intervalId);
  }, [activeStudyBatch?.batch_id, fetchBatchSchedule]);

  // Ensure opening any section, batch, subject, chapter, or tab always starts cleanly at the top
  useEffect(() => {
    const scrollTopNow = () => {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    };
    scrollTopNow();
    const rafId = window.requestAnimationFrame(scrollTopNow);
    return () => window.cancelAnimationFrame(rafId);
  }, [section, activeBatch?.batch_id, activeStudyBatch?.batch_id, activeSubject?.slug, activeTopic?.slug, contentTab]);

  const getScheduleLiveState = useCallback((ev: VidCloudScheduleItem) => {
    const statusUpper = (ev.status || '').toUpperCase();
    const now = Date.now();
    const startMs = ev.startTime ? Date.parse(ev.startTime) : NaN;
    const endMs = ev.endTime ? Date.parse(ev.endTime) : NaN;
    const hasStartedByClock = Number.isFinite(startMs) && now >= startMs - 5 * 60 * 1000;
    const hasEndedByClock = Number.isFinite(endMs) && now > endMs + 20 * 60 * 1000;
    const isEnded = statusUpper === 'COMPLETED' || statusUpper === 'ENDED' || (hasEndedByClock && statusUpper !== 'LIVE' && statusUpper !== 'STARTED');
    const isLive =
      statusUpper === 'LIVE' ||
      statusUpper === 'STARTED' ||
      (hasStartedByClock && !isEnded);
    const isFutureScheduled =
      !isLive && !isEnded && Number.isFinite(startMs) && startMs - now > 5 * 60 * 1000;
    return { isLive, isEnded, isFutureScheduled, hasStartedByClock };
  }, []);

  const handlePlayScheduleEvent = useCallback(
    (ev: VidCloudScheduleItem) => {
      const targetBatch = activeBatch || activeStudyBatch;
      if (!targetBatch) return;
      if (!requireValidAccessKey()) return;
      hapticBounce();
      const rawName = ev.videoDetails?.name || ev.topic || 'Live Class';
      const subjectName = ev.subjectId?.name || 'Class';
      const subjectSlug =
        ev.subjectId?.slug || ev.subjectId?._id || ev.batchSubjectId || '';
      const topicSlug = ev.tags?.[0]?.slug || ev.tags?.[0]?.name || 'live';
      const rawImg =
        ev.teacherImage || ev.videoDetails?.image || targetBatch.photo || '';
      const { isLive, isEnded, isFutureScheduled } = getScheduleLiveState(ev);
      const rawEmbed = (ev.videoDetails as { embedCode?: string } | undefined)?.embedCode || '';
      const hasDirectMedia = Boolean(
        ev.videoDetails?.videoUrl ||
          ev.videoDetails?._id ||
          ev.videoDetails?.id ||
          rawEmbed ||
          ev.url,
      );

      // Only block when the class is genuinely in the future (>5 min away) and has no media yet
      if (isFutureScheduled && !hasDirectMedia) {
        const timeStr = formatEventTime(ev.startTime);
        showUpcomingToast(
          'Upcoming Class',
          `This class is scheduled for ${timeStr} and has not started yet.`,
        );
        return;
      }

      const candidateVideoUrl =
        ev.url ||
        ev.videoDetails?.videoUrl ||
        (ev.videoDetails as { hls_url?: string } | undefined)?.hls_url ||
        rawEmbed ||
        '';
      const isYoutube =
        (ev.urlType || '').toLowerCase() === 'youtube' ||
        /youtu\.?be|youtube\.com|youtube-nocookie\.com/i.test(candidateVideoUrl);
      const videoType = isYoutube ? 'youtube' : 'new';
      const playType = isLive ? 'live' : ev.isDPPVideos ? 'solutions' : isEnded ? 'Lecture' : 'live';
      const videoId = ev._id || ev.videoDetails?._id || '';
      const videoDetailsId = ev.videoDetails?._id || ev.videoDetails?.id || '';

      const params = new URLSearchParams({
        batch_id: targetBatch.batch_id,
        subject_id: subjectSlug,
        topic_id: topicSlug,
        video_id: videoId,
        video_name: rawName,
        video_img: rawImg,
        video_type: videoType,
        play_type: playType,
      });
      const findKey =
        (ev.videoDetails as { findKey?: string } | undefined)?.findKey || '';
      const schedSubjectObjId = ev.subjectId?._id || ev.batchSubjectId || '';
      if (schedSubjectObjId) params.set('subject_obj_id', schedSubjectObjId);
      if ((isLive || playType === 'live') && ev.startTime) {
        params.set('start_time', ev.startTime);
      }
      const schedTopicObjId =
        typeof (ev as { topicId?: { _id?: string } | string }).topicId === 'object'
          ? (ev as { topicId?: { _id?: string } }).topicId?._id || ''
          : typeof (ev as { topicId?: string }).topicId === 'string'
            ? (ev as { topicId?: string }).topicId || ''
            : '';
      if (schedTopicObjId) params.set('topic_obj_id', schedTopicObjId);
      if (ev.videoDetails?.duration) params.set('duration', ev.videoDetails.duration);
      if (videoDetailsId) params.set('videoDetailsId', videoDetailsId);
      if (findKey) params.set('findKey', findKey);
      if (candidateVideoUrl && candidateVideoUrl.startsWith('http')) {
        params.set('video_url', candidateVideoUrl);
      }

      const fullPlayUrl = `https://vidcloud.eu.org/play.php?${params.toString()}`;
      const subtitleLabel = `${targetBatch.name} · ${subjectName}`;

      setWatchHistory((prev) => {
        const stamped: WatchHistoryItem = {
          id: videoId || fullPlayUrl,
          title: rawName,
          subtitle: subtitleLabel,
          poster: rawImg,
          targetUrl: fullPlayUrl,
          batchId: targetBatch.batch_id,
          subjectSlug,
          watchedAt: Date.now(),
        };
        const next = [stamped, ...prev.filter((item) => item.id !== stamped.id)].slice(0, 40);
        try {
          window.localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });

      setPlayerOfflineEntry(null);
      setPlayerTitle(rawName);
      setPlayerSubtitle(subtitleLabel);
      setPlayerPoster(rawImg);
      setActiveLectureId(videoId);
      setPlayerBatchId(targetBatch.batch_id);
      setPlayerSubjectSlug(subjectSlug);
      setPlayerPlaylist([]);
      setPlayerUrl(fullPlayUrl);
      setPlayerOpen(true);
      awardXp(5, 'lecture', {
        lectures: 1,
        label: `Watched ${rawName.slice(0, 34)}`,
      });
    },
    [activeBatch, activeStudyBatch, awardXp, getScheduleLiveState, requireValidAccessKey, showUpcomingToast],
  );

  const enrollInBatch = (batch: VidCloudBatch) => {
    hapticTap();
    const already = enrolledIds.includes(batch.batch_id);
    if (!already) {
      const next = [batch.batch_id, ...enrolledIds];
      setEnrolledIds(next);
      setEnrolledBatches((prev) => [batch, ...prev.filter((b) => b.batch_id !== batch.batch_id)]);
      setSelectedStudyBatchId(batch.batch_id);
      try {
        window.localStorage.setItem(ENROLLED_BATCHES_KEY, JSON.stringify(next));
        window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, batch.batch_id);
      } catch {
        // ignore
      }
      setEnrollSuccessBatch(batch);
      notifyStatus('success', 'Batch enrolled');
    } else {
      void openBatch(batch);
    }
  };

  const unenrollBatch = useCallback(
    (batch: VidCloudBatch) => {
      hapticTap();
      const nextIds = enrolledIds.filter((id) => id !== batch.batch_id);
      const nextBatches = enrolledBatches.filter((b) => b.batch_id !== batch.batch_id);
      setEnrolledIds(nextIds);
      setEnrolledBatches(nextBatches);
      try {
        window.localStorage.setItem(ENROLLED_BATCHES_KEY, JSON.stringify(nextIds));
        window.localStorage.setItem(ENROLLED_BATCHES_CACHE_KEY, JSON.stringify(nextBatches));
      } catch {
        // ignore
      }
      if (selectedStudyBatchId === batch.batch_id) {
        const fallbackId = nextIds[0] || '';
        setSelectedStudyBatchId(fallbackId);
        try {
          if (fallbackId) window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, fallbackId);
          else window.localStorage.removeItem(ACTIVE_STUDY_BATCH_KEY);
        } catch {
          // ignore
        }
      }
    },
    [enrolledBatches, enrolledIds, selectedStudyBatchId],
  );

  const toggleFavoriteBatch = useCallback(
    (batch: VidCloudBatch) => {
      const already = enrolledIds.includes(batch.batch_id);
      if (already) {
        unenrollBatch(batch);
        showUpcomingToast('Removed from Favorites', 'Batch removed from your favorites.', 'removed');
        return;
      }
      hapticTap();
      const next = [batch.batch_id, ...enrolledIds];
      setEnrolledIds(next);
      setEnrolledBatches((prev) => [batch, ...prev.filter((b) => b.batch_id !== batch.batch_id)]);
      setSelectedStudyBatchId(batch.batch_id);
      try {
        window.localStorage.setItem(ENROLLED_BATCHES_KEY, JSON.stringify(next));
        window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, batch.batch_id);
      } catch {
        // ignore
      }
      showUpcomingToast('Added to Favorites', 'Batch added to your favorites.', 'added');
    },
    [enrolledIds, showUpcomingToast, unenrollBatch],
  );

  const openDetailsPreview = async (batch: VidCloudBatch) => {
    hapticTap();
    setDetailsModalBatch(batch);
    const cached = batchDetailCache.get(batch.batch_id);
    if (cached) {
      setDetailsModalData(cached);
      setLoadingDetailsModal(false);
      return;
    }
    setDetailsModalData(null);
    setLoadingDetailsModal(true);
    try {
      const { ok, data: json } = await fetchApiJson<{
        success?: boolean;
        data?: VidCloudBatchDetails;
      }>(`/api/vidcloud/batch/${encodeURIComponent(batch.batch_id)}`);
      if (ok && json.data) {
        batchDetailCache.set(batch.batch_id, json.data);
        setDetailsModalData(json.data);
      }
    } catch {
      // show basic info
    } finally {
      setLoadingDetailsModal(false);
    }
  };

  const loadBatchTests = useCallback(async (batchId: string, bypassCache = false) => {
    if (!batchId) {
      setBatchTests([]);
      return;
    }
    const cached = !bypassCache ? batchTestsCache.get(batchId) : undefined;
    if (cached) {
      setBatchTests(cached);
      setLoadingBatchTests(false);
      return;
    }
    setLoadingBatchTests(true);
    try {
      const { ok, data: json } = await fetchApiJson<{
        success?: boolean;
        data?: VidCloudBatchTest[];
      }>(`/api/vidcloud/batch/${encodeURIComponent(batchId)}/tests`);
      const list = ok && Array.isArray(json.data) ? json.data : [];
      batchTestsCache.set(batchId, list);
      setBatchTests(list);
    } catch {
      setBatchTests([]);
    } finally {
      setLoadingBatchTests(false);
    }
  }, []);

  const openBatch = async (batch: VidCloudBatch, bypassCache = false) => {
    hapticBounce();
    setActiveBatch(batch);
    setClassesTab('subjects');
    setActiveSubject(null);
    setActiveTopic(null);
    setTopicFilter('');
    setTopics([]);
    setContents([]);
    setPrefetchedTopicNotes([]);
    setBatchDetailError(null);

    const deferSecondaryFetches = () => {
      window.setTimeout(() => {
        void fetchBatchSchedule(batch.batch_id, bypassCache);
      }, 450);
    };

    const prefetchTopSubjects = (details: VidCloudBatchDetails) => {
      deferSecondaryFetches();
      const subs = Array.isArray(details.subjects) ? details.subjects.slice(0, 3) : [];
      subs.forEach((sub) => {
        const slug = (sub.slug || sub._id || '').trim();
        if (!slug) return;
        const qs = new URLSearchParams({
          batchId: batch.batch_id,
          subjectSlug: slug,
          all: '1',
          v: '2',
        });
        prefetchApiJson(`/api/vidcloud/topics?${qs.toString()}`);
      });
    };

    const detailUrl = `/api/vidcloud/batch/${encodeURIComponent(batch.batch_id)}`;
    const memCached = !bypassCache ? batchDetailCache.get(batch.batch_id) : undefined;
    if (memCached) {
      setActiveBatchDetails(memCached);
      setLoadingBatchDetail(false);
      prefetchTopSubjects(memCached);
      return;
    }

    // 0ms Instant SWR from persisted localStorage cache while refreshing quietly
    const instant = !bypassCache
      ? readInstantCache<{ success?: boolean; data?: VidCloudBatchDetails }>(detailUrl)
      : null;
    if (instant?.data) {
      batchDetailCache.set(batch.batch_id, instant.data);
      setActiveBatchDetails(instant.data);
      setLoadingBatchDetail(false);
      prefetchTopSubjects(instant.data);
      prefetchApiJson(detailUrl);
      return;
    }

    setActiveBatchDetails(null);
    setLoadingBatchDetail(true);

    try {
      const { ok, data: json } = await fetchApiJson<{
        success?: boolean;
        data?: VidCloudBatchDetails;
        error?: string;
      }>(detailUrl);
      if (!ok || !json.data) {
        throw new Error(json.error || 'Could not load batch subjects');
      }
      batchDetailCache.set(batch.batch_id, json.data);
      setActiveBatchDetails(json.data);
      prefetchTopSubjects(json.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load batch';
      setBatchDetailError(msg);
      notifyStatus('error', 'Failed to load subjects');
    } finally {
      setLoadingBatchDetail(false);
    }
  };

  const openSubject = async (
    subject: VidCloudSubject,
    bypassCache = false,
    overrideBatch?: VidCloudBatch,
  ) => {
    const targetBatch = overrideBatch || activeBatch;
    if (!targetBatch) return;
    hapticBounce();
    preloadVideoPlayerChunk();
    setActiveSubject(subject);
    setActiveTopic(null);
    setTopicFilter('');
    setContentFilter('');
    setContents([]);
    setPrefetchedTopicNotes([]);
    const reqSeq = (topicsReqSeqRef.current += 1);
    setTopicsError(null);
    setLoadingMoreTopics(false);
    setMoreTopicsNextPage(null);
    setTopicCategoryFilter('all');
    setVisibleTopicsCount(12);

    const effectiveSlug = (subject.slug || subject._id || '').trim();
    const key = `${targetBatch.batch_id}::${effectiveSlug}`;
    const topicQs = new URLSearchParams({
      batchId: targetBatch.batch_id,
      subjectSlug: effectiveSlug,
      all: '1',
      v: '2',
    });
    const topicUrl = `/api/vidcloud/topics?${topicQs.toString()}`;

    const prefetchTopTopics = (list: VidCloudTopic[]) => {
      list.slice(0, 3).forEach((t) => {
        if (!t.slug) return;
        const cQs = new URLSearchParams({
          batchId: targetBatch.batch_id,
          subjectSlug: effectiveSlug,
          all: '1',
          contentType: 'videos',
          tag: t.slug,
        });
        prefetchApiJson(`/api/vidcloud/contents?${cQs.toString()}`);
      });
    };

    const cached = !bypassCache ? topicsCache.get(key) : undefined;
    if (cached && cached.length > 0 && (!subject.tagCount || cached.length >= Math.min(subject.tagCount, 48))) {
      setTopics(cached);
      setLoadingTopics(false);
      prefetchTopTopics(cached);
      return;
    }

    // 0ms Instant SWR from local cache (only trust complete v2 responses)
    const instant = !bypassCache
      ? readInstantCache<{
          success?: boolean;
          data?: VidCloudTopic[];
          meta?: { allPages?: boolean };
        }>(topicUrl)
      : null;
    if (
      instant?.data &&
      Array.isArray(instant.data) &&
      instant.data.length > 0 &&
      instant.meta?.allPages !== false &&
      (!subject.tagCount || instant.data.length >= Math.min(subject.tagCount, 48))
    ) {
      topicsCache.set(key, instant.data);
      setTopics(instant.data);
      setLoadingTopics(false);
      prefetchTopTopics(instant.data);
      prefetchApiJson(topicUrl);
      return;
    }

    setTopics([]);
    setLoadingTopics(true);

    const dedupeTopics = (rawList: VidCloudTopic[]) => {
      const seen = new Set<string>();
      return rawList.filter((t, i) => {
        const k = t._id || t.slug || String(i);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    };

    const resumeRemainingPages = async (
      startPage: number,
      currentList: VidCloudTopic[],
      attempt = 0,
    ) => {
      if (topicsReqSeqRef.current !== reqSeq) return;
      setLoadingMoreTopics(true);
      try {
        const resumeQs = new URLSearchParams({
          batchId: targetBatch.batch_id,
          subjectSlug: effectiveSlug,
          all: '1',
          startPage: String(startPage),
        });
        const { ok: rOk, data: rJson } = await fetchApiJson<{
          success?: boolean;
          data?: VidCloudTopic[];
          meta?: { allPages?: boolean; nextPage?: number };
        }>(`/api/vidcloud/topics?${resumeQs.toString()}`);
        if (topicsReqSeqRef.current !== reqSeq) return;

        if (rOk && Array.isArray(rJson.data)) {
          const merged = dedupeTopics([...currentList, ...rJson.data]);
          setTopics(merged);
          if (rJson.meta?.allPages !== false) {
            topicsCache.set(key, merged);
            setMoreTopicsNextPage(null);
            setLoadingMoreTopics(false);
            return;
          }
          const nextResume = rJson.meta?.nextPage || startPage + 1;
          setMoreTopicsNextPage(nextResume);
          if (attempt < 2) {
            window.setTimeout(() => {
              void resumeRemainingPages(nextResume, merged, attempt + 1);
            }, attempt === 0 ? 2500 : 5000);
            return;
          }
          setLoadingMoreTopics(false);
          return;
        }
      } catch {
        // handled below
      }
      if (topicsReqSeqRef.current !== reqSeq) return;
      if (attempt < 2) {
        window.setTimeout(() => {
          void resumeRemainingPages(startPage, currentList, attempt + 1);
        }, attempt === 0 ? 2500 : 5000);
      } else {
        setMoreTopicsNextPage(startPage);
        setLoadingMoreTopics(false);
      }
    };

    try {
      const { ok, data: json } = await fetchApiJson<{
        success?: boolean;
        data?: VidCloudTopic[];
        meta?: { total?: number; pagesFetched?: number; allPages?: boolean; nextPage?: number };
        error?: string;
      }>(topicUrl);
      if (topicsReqSeqRef.current !== reqSeq) return;
      if (!ok || !Array.isArray(json.data)) {
        throw new Error(json.error || 'Could not load chapters');
      }
      const uniqueTopics = dedupeTopics(json.data);
      const isComplete = json.meta?.allPages !== false;
      if (isComplete) {
        topicsCache.set(key, uniqueTopics);
      }
      setTopics(uniqueTopics);
      prefetchTopTopics(uniqueTopics);

      if (!isComplete) {
        const nextPage = json.meta?.nextPage || 2;
        setMoreTopicsNextPage(nextPage);
        setLoadingMoreTopics(true);
        window.setTimeout(() => {
          void resumeRemainingPages(nextPage, uniqueTopics, 0);
        }, 1200);
      }
    } catch (err) {
      if (topicsReqSeqRef.current !== reqSeq) return;
      const msg = err instanceof Error ? err.message : 'Failed to load chapters';
      setTopicsError(msg);
      notifyStatus('error', 'Failed to load chapters');
    } finally {
      if (topicsReqSeqRef.current === reqSeq) {
        setLoadingTopics(false);
      }
    }
  };

  const fetchContentPage = useCallback(
    async (
      batchId: string,
      subjectSlug: string,
      topicSlug: string,
      tab: string,
      bypassCache = false,
    ): Promise<VidCloudContentItem[]> => {
      const cKey = `${batchId}::${subjectSlug}::${topicSlug}::${tab}`;
      if (!bypassCache && contentsCache.has(cKey)) {
        return contentsCache.get(cKey)!;
      }
      const qs = new URLSearchParams({
        batchId,
        subjectSlug,
        all: '1',
        contentType: tab,
        tag: topicSlug,
      });
      const contentUrl = `/api/vidcloud/contents?${qs.toString()}`;
      if (!bypassCache) {
        const instant = readInstantCache<{ success?: boolean; data?: VidCloudContentItem[] }>(contentUrl);
        if (instant && Array.isArray(instant.data) && instant.data.length > 0) {
          contentsCache.set(cKey, instant.data);
          prefetchApiJson(contentUrl);
          return instant.data;
        }
      }
      const { ok, data: json } = await fetchApiJson<{
        success?: boolean;
        data?: VidCloudContentItem[];
        error?: string;
      }>(contentUrl);
      if (!ok) {
        throw new Error(json.error || 'Could not load contents');
      }
      const rawList = Array.isArray(json.data) ? json.data : [];
      const seenItems = new Set<string>();
      const list = rawList.filter((it, i) => {
        const k = it._id || it.videoDetails?._id || `${it.topic || 'item'}_${i}`;
        if (seenItems.has(k)) return false;
        seenItems.add(k);
        return true;
      });
      contentsCache.set(cKey, list);
      return list;
    },
    [],
  );

  const prefetchChapterNotes = useCallback(
    async (batchId: string, subjectSlug: string, topicSlug: string) => {
      try {
        const [nList, dList] = await Promise.all([
          fetchContentPage(batchId, subjectSlug, topicSlug, 'notes').catch(() => []),
          fetchContentPage(batchId, subjectSlug, topicSlug, 'DppNotes').catch(() => []),
        ]);
        const merged = extractAttachmentsFromContents([...nList, ...dList]);
        setPrefetchedTopicNotes(merged);
        // Hydrate any open lecture notes modal entries that lacked direct PDF keys
        const unlockedPool = merged.filter((m) => Boolean(m.url && !m.unavailable));
        if (unlockedPool.length > 0) {
          const normTitle = (s: string) =>
            s
              .toLowerCase()
              .replace(/\.pdf$/i, '')
              .replace(/[^a-z0-9]+/g, ' ')
              .trim();
          setLectureNotesModal((prev) => {
            if (!prev) return null;
            let changed = false;
            const nextAtts = prev.attachments.map((att) => {
              if (att.url && !att.unavailable) return att;
              const targetNorm = normTitle(att.rawName || att.title);
              const hit = unlockedPool.find(
                (cand) =>
                  (att.scheduleId && cand.scheduleId === att.scheduleId) ||
                  (targetNorm &&
                    (normTitle(cand.rawName || cand.title).includes(targetNorm) ||
                      targetNorm.includes(normTitle(cand.rawName || cand.title)))),
              );
              if (hit?.url) {
                changed = true;
                return { ...att, url: hit.url, unavailable: false };
              }
              return att;
            });
            return changed ? { ...prev, attachments: nextAtts } : prev;
          });
        }
      } catch {
        // non-fatal
      }
    },
    [fetchContentPage],
  );

  const loadTopicContents = useCallback(
    async (topic: VidCloudTopic, tab: ContentTab, bypassCache = false) => {
      if (!activeBatch || !activeSubject) return;
      const cKey = `${activeBatch.batch_id}::${activeSubject.slug}::${topic.slug}::${tab}`;
      setContentsError(null);

      const prewarmVideos = (list: VidCloudContentItem[]) => {
        if (tab !== 'videos' && tab !== 'DppVideos') return;
        preloadVideoPlayerChunk();
        const playType = tab === 'DppVideos' ? 'solutions' : 'Lecture';
        const urls = list
          .slice(0, 3)
          .map((item) => {
            const isYt = (item.urlType || '').toLowerCase() === 'youtube';
            if (isYt) return '';
            const rawName = item.videoDetails?.name || item.topic || 'Lecture Video';
            const rawImg = item.videoDetails?.image || item.teacherImage || activeBatch.photo || '';
            const videoId = item._id || item.videoDetails?._id || '';
            const videoDetailsId = item.videoDetails?._id || item.videoDetails?.id || '';
            if (!videoId) return '';
            const params = new URLSearchParams({
              batch_id: activeBatch.batch_id,
              subject_id: activeSubject.slug,
              topic_id: topic.slug,
              video_id: videoId,
              video_name: rawName,
              video_img: rawImg,
              video_type: 'new',
              play_type: playType,
            });
            if (activeSubject._id) params.set('subject_obj_id', activeSubject._id);
            if (topic._id) params.set('topic_obj_id', topic._id);
            if (item.videoDetails?.duration) params.set('duration', item.videoDetails.duration);
            const findKey =
              (item.videoDetails as { findKey?: string } | undefined)?.findKey || '';
            if (videoDetailsId) params.set('videoDetailsId', videoDetailsId);
            if (findKey) params.set('findKey', findKey);
            const embedCode =
              (item.videoDetails as { embedCode?: string } | undefined)?.embedCode || '';
            const rawVideoUrl =
              item.url ||
              item.videoDetails?.videoUrl ||
              (item.videoDetails as { hls_url?: string } | undefined)?.hls_url ||
              embedCode ||
              '';
            if (/youtu\.?be|youtube\.com|youtube-nocookie\.com/i.test(rawVideoUrl)) return '';
            if (rawVideoUrl && rawVideoUrl.startsWith('http')) {
              params.set('video_url', rawVideoUrl);
            }
            return `https://vidcloud.eu.org/play.php?${params.toString()}`;
          })
          .filter(Boolean);
        if (urls.length > 0) void prewarmClientStreams(urls);
      };

      const recordTopicLecturesForProgress = (list: VidCloudContentItem[]) => {
        if (tab !== 'videos' || list.length === 0) return;
        const lectureIds = list
          .map((it) => it._id || it.videoDetails?._id || '')
          .filter(Boolean);
        if (lectureIds.length === 0) return;
        const hintTotal = topic.lectureVideos ?? topic.videos ?? list.length;
        const updated = registerChapterLectures(
          activeBatch.batch_id,
          activeSubject.slug,
          topic.slug || topic._id,
          lectureIds,
          hintTotal,
        );
        setChapterRegistry({ ...updated });
      };

      if (!bypassCache && contentsCache.has(cKey)) {
        const cached = contentsCache.get(cKey)!;
        setContents(cached);
        setLoadingContents(false);
        prewarmVideos(cached);
        recordTopicLecturesForProgress(cached);
        return;
      }

      setLoadingContents(true);
      try {
        let list = await fetchContentPage(
          activeBatch.batch_id,
          activeSubject.slug,
          topic.slug,
          tab,
          bypassCache,
        );
        recordTopicLecturesForProgress(list);
        // Fallback when DPP Notes sits under "exercises" or embedded video homeworkIds
        if (tab === 'DppNotes' && list.length === 0) {
          const exList = await fetchContentPage(
            activeBatch.batch_id,
            activeSubject.slug,
            topic.slug,
            'exercises',
            bypassCache,
          ).catch(() => []);
          if (exList.length > 0) {
            list = exList;
          } else if ((topic.DppVideos ?? 0) > 0) {
            const dppVidList = await fetchContentPage(
              activeBatch.batch_id,
              activeSubject.slug,
              topic.slug,
              'DppVideos',
              bypassCache,
            ).catch(() => []);
            const withHw = dppVidList.filter((it) => (it.homeworkIds || []).length > 0);
            if (withHw.length > 0) list = withHw;
          }
          contentsCache.set(cKey, list);
        }
        setContents(list);
        prewarmVideos(list);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load contents';
        setContentsError(msg);
        notifyStatus('error', 'Could not load chapter content');
      } finally {
        setLoadingContents(false);
      }
    },
    [activeBatch, activeSubject, fetchContentPage, notifyStatus],
  );

  const resolveAttachmentUrlOnDemand = useCallback(
    async (att: ParsedNoteAttachment): Promise<ParsedNoteAttachment | null> => {
      const existingCleanUrl = normalizeTelegramNoteUrl(att.url);
      if (existingCleanUrl && !att.unavailable) {
        return { ...att, url: existingCleanUrl, unavailable: false };
      }

      const norm = (s: string) =>
        s
          .trim()
          .toLowerCase()
          .replace(/\.pdf$/i, '')
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const extractLecNum = (s: string): string | null => {
        const m = /\b(?:lec(?:ture)?|part|dpp|dha|sheet)\s*[-:#.]?\s*0*(\d{1,3})\b/i.exec(s);
        return m?.[1] || null;
      };
      const targetNames = [norm(att.rawName || ''), norm(att.title)].filter(Boolean);
      const targetLecNum = extractLecNum(att.rawName || att.title);

      const matchFromParsedPool = (pool: ParsedNoteAttachment[]): ParsedNoteAttachment | null => {
        const unlocked = pool.filter((p) => Boolean(normalizeTelegramNoteUrl(p.url) && !p.unavailable));
        if (unlocked.length === 0) return null;
        // 1. Exact scheduleId match
        if (att.scheduleId) {
          const exactSched = unlocked.find((p) => p.scheduleId === att.scheduleId);
          if (exactSched) return exactSched;
        }
        // 2. Title / filename match
        const titleHit = unlocked.find((p) => {
          const pNorm = norm(p.rawName || p.title);
          return pNorm && targetNames.some((tn) => pNorm === tn || pNorm.includes(tn) || tn.includes(pNorm));
        });
        if (titleHit) return titleHit;
        // 3. Lecture number match within same chapter
        if (targetLecNum) {
          const lecHit = unlocked.find((p) => extractLecNum(p.rawName || p.title) === targetLecNum);
          if (lecHit) return lecHit;
        }
        return null;
      };

      const persistResolved = (resolvedUrl: string): ParsedNoteAttachment => {
        const updatedAtt: ParsedNoteAttachment = {
          ...att,
          url: resolvedUrl,
          unavailable: false,
        };
        setPrefetchedTopicNotes((prev) =>
          prev.map((p) =>
            p.scheduleId === att.scheduleId && p.title === att.title ? updatedAtt : p,
          ),
        );
        setLectureNotesModal((prev) =>
          prev
            ? {
                ...prev,
                attachments: prev.attachments.map((p) =>
                  p.scheduleId === att.scheduleId && p.title === att.title ? updatedAtt : p,
                ),
              }
            : null,
        );
        return updatedAtt;
      };

      // Step 1 (0ms): Check already-prefetched chapter notes in memory
      const instantHit = matchFromParsedPool(prefetchedTopicNotes);
      if (instantHit?.url) {
        return persistResolved(normalizeTelegramNoteUrl(instantHit.url));
      }

      const targetBatchId = activeBatch?.batch_id || activeStudyBatch?.batch_id || '';
      const targetSubjectSlug = activeSubject?.slug || playerSubjectSlug || '';
      const targetTopicSlug = activeTopic?.slug || '';
      if (!targetBatchId || !targetSubjectSlug) return null;

      // Step 2 (<200ms): Fetch chapter notes & DppNotes + schedule/details in parallel
      const cacheKey = `${targetBatchId}::${targetSubjectSlug}::${att.scheduleId || att.title}`;
      let resolvedList = scheduleAttachmentCache.get(cacheKey);

      const detailsPromise = (async (): Promise<VidCloudAttachment[]> => {
        if (resolvedList && resolvedList.length > 0) return resolvedList;
        if (!att.scheduleId) return [];
        try {
          const qs = new URLSearchParams();
          if (targetTopicSlug) qs.set('topicSlug', targetTopicSlug);
          if (att.rawName || att.title) qs.set('title', att.rawName || att.title);
          const qStr = qs.toString() ? `?${qs.toString()}` : '';
          const { ok, data: json } = await fetchApiJson<{
            success?: boolean;
            data?: {
              attachmentIds?: VidCloudAttachment[];
              attachments?: VidCloudAttachment[];
              homeworkIds?: Array<{
                attachmentIds?: VidCloudAttachment[];
                attachments?: VidCloudAttachment[];
              }>;
            };
          }>(
            `/api/vidcloud/batch/${encodeURIComponent(targetBatchId)}/subject/${encodeURIComponent(targetSubjectSlug)}/schedule/${encodeURIComponent(att.scheduleId)}/details${qStr}`,
          );
          if (!ok) return [];
          const collected: VidCloudAttachment[] = [];
          if (Array.isArray(json.data?.attachmentIds)) collected.push(...json.data.attachmentIds);
          if (Array.isArray(json.data?.attachments)) collected.push(...json.data.attachments);
          if (Array.isArray(json.data?.homeworkIds)) {
            for (const hw of json.data.homeworkIds) {
              if (Array.isArray(hw.attachmentIds)) collected.push(...hw.attachmentIds);
              if (Array.isArray(hw.attachments)) collected.push(...hw.attachments);
            }
          }
          if (collected.length > 0) {
            scheduleAttachmentCache.set(cacheKey, collected);
          }
          return collected;
        } catch {
          return [];
        }
      })();

      const chapterNotesPromise = (async (): Promise<ParsedNoteAttachment[]> => {
        if (!targetTopicSlug) return [];
        try {
          const [nList, dList] = await Promise.all([
            fetchContentPage(targetBatchId, targetSubjectSlug, targetTopicSlug, 'notes').catch(() => []),
            fetchContentPage(targetBatchId, targetSubjectSlug, targetTopicSlug, 'DppNotes').catch(() => []),
          ]);
          const merged = extractAttachmentsFromContents([...nList, ...dList]);
          if (merged.length > 0) setPrefetchedTopicNotes(merged);
          return merged;
        } catch {
          return [];
        }
      })();

      const [detailsAtts, chapterParsed] = await Promise.all([detailsPromise, chapterNotesPromise]);
      resolvedList = detailsAtts;

      let chosen = resolvedList.find(
        (candidate) =>
          candidate.name &&
          targetNames.some(
            (tn) =>
              norm(candidate.name || '') === tn ||
              norm(candidate.name || '').includes(tn) ||
              tn.includes(norm(candidate.name || '')),
          ) &&
          Boolean(resolveAttachmentUrl(candidate)),
      );
      if (!chosen) {
        chosen = resolvedList.find((candidate) => Boolean(resolveAttachmentUrl(candidate)));
      }
      const resolvedFromDetails = chosen ? resolveAttachmentUrl(chosen) : '';
      if (resolvedFromDetails) {
        return persistResolved(resolvedFromDetails);
      }

      const chapterMatch = matchFromParsedPool(chapterParsed);
      if (chapterMatch?.url) {
        return persistResolved(normalizeTelegramNoteUrl(chapterMatch.url));
      }

      return null;
    },
    [
      activeBatch,
      activeStudyBatch,
      activeSubject,
      activeTopic?.slug,
      fetchContentPage,
      playerSubjectSlug,
      prefetchedTopicNotes,
    ],
  );

  const openPdfReaderWithNote = useCallback((note: ParsedNoteAttachment) => {
    setPdfViewerSource({
      title: note.title,
      subtitle: note.noteLabel,
      url: preferCloudfrontPdfUrl(note.url),
      initialMode: 'offline',
    });
  }, []);

  const handleOpenAttachment = useCallback(
    async (att: ParsedNoteAttachment, closeLectureSheet = false) => {
      hapticBounce();
      if (!requireValidAccessKey()) return;
      if (att.url && !att.unavailable) {
        if (closeLectureSheet) setLectureNotesModal(null);
        openPdfReaderWithNote(att);
        awardXp(5, 'note', {
          notes: 1,
          label: `Opened note: ${att.title.slice(0, 30)}`,
        });
        return;
      }
      if (!att.scheduleId) {
        notifyStatus('error', 'PDF unavailable right now');
        return;
      }
      const key = `${att.scheduleId}::${att.title}`;
      setResolvingNoteKey(key);
      notifyStatus('loading', 'Unlocking PDF...');
      try {
        const resolved = await resolveAttachmentUrlOnDemand(att);
        if (!resolved?.url) {
          notifyStatus('error', 'Notes PDF not uploaded for this lecture yet');
          return;
        }
        if (closeLectureSheet) setLectureNotesModal(null);
        openPdfReaderWithNote(resolved);
        awardXp(5, 'note', {
          notes: 1,
          label: `Opened note: ${att.title.slice(0, 30)}`,
        });
      } finally {
        setResolvingNoteKey(null);
      }
    },
    [awardXp, notifyStatus, openPdfReaderWithNote, requireValidAccessKey, resolveAttachmentUrlOnDemand],
  );

  const handleDownloadAttachment = useCallback(
    async (att: ParsedNoteAttachment) => {
      hapticTap();
      if (!requireValidAccessKey()) return;
      let target = att;
      if (!target.url && target.scheduleId) {
        const key = `${target.scheduleId}::${target.title}`;
        setResolvingNoteKey(key);
        notifyStatus('loading', 'Preparing PDF...');
        try {
          const resolved = await resolveAttachmentUrlOnDemand(target);
          if (!resolved?.url) {
            notifyStatus('error', 'Notes PDF not uploaded for this lecture yet');
            return;
          }
          target = resolved;
        } finally {
          setResolvingNoteKey(null);
        }
      }
      if (!target.url) {
        notifyStatus('error', 'PDF unavailable right now');
        return;
      }
      notifyStatus('loading', 'Downloading PDF...');
      try {
        await downloadPdfInPage(target.url, target.title, target.noteLabel);
        void refreshOfflineDownloads();
        setQuotaAlertMessage(null);
        awardXp(5, 'note', {
          notes: 1,
          downloads: 1,
          label: `Downloaded PDF: ${att.title.slice(0, 28)}`,
        });
        hapticSuccess();
        notifyStatus('success', 'Saved in App Downloads');
        setActiveBatch(null);
        setActiveSubject(null);
        setActiveTopic(null);
        setSection('downloads');
      } catch (err) {
        if (err instanceof OfflineQuotaExceededError) {
          setQuotaAlertMessage(err.message);
          notifyStatus('error', err.message);
          setActiveBatch(null);
          setActiveSubject(null);
          setActiveTopic(null);
          setSection('downloads');
        } else {
          notifyStatus('error', err instanceof Error ? err.message : 'Download failed');
        }
      }
    },
    [awardXp, notifyStatus, refreshOfflineDownloads, requireValidAccessKey, resolveAttachmentUrlOnDemand],
  );

  const handleSendNoteOnTelegram = useCallback(
    async (att: ParsedNoteAttachment) => {
      hapticTap();
      if (!requireValidAccessKey()) return;
      let target = att;
      let cleanUrl = normalizeTelegramNoteUrl(target.url);
      if (!cleanUrl && target.scheduleId) {
        const key = `${target.scheduleId}::${target.title}`;
        setResolvingNoteKey(key);
        notifyStatus('loading', 'Preparing PDF...');
        try {
          const resolved = await resolveAttachmentUrlOnDemand(target);
          const resolvedClean = normalizeTelegramNoteUrl(resolved?.url);
          if (!resolved || !resolvedClean) {
            notifyStatus('error', 'Notes PDF not uploaded for this lecture yet');
            return;
          }
          target = { ...resolved, url: resolvedClean };
          cleanUrl = resolvedClean;
        } finally {
          setResolvingNoteKey(null);
        }
      }
      if (!cleanUrl) {
        notifyStatus('error', 'PDF unavailable right now');
        return;
      }
      notifyStatus('loading', 'Opening Telegram...');
      try {
        const prepared = await prepareNoteTelegramToken({
          url: cleanUrl,
          title: target.title,
          subtitle: target.noteLabel || activeBatch?.name || '',
        });
        prewarmNoteTelegramToken(prepared.startParam);
        openTelegramBotLink(prepared.deepLink);
        hapticSuccess();
        notifyStatus('success', 'Opening Telegram Bot...');
      } catch (err) {
        notifyStatus(
          'error',
          err instanceof Error ? err.message : 'Telegram bot is currently unavailable',
        );
      }
    },
    [activeBatch?.name, notifyStatus, requireValidAccessKey, resolveAttachmentUrlOnDemand],
  );

  const openTopic = (topic: VidCloudTopic) => {
    if (!activeBatch || !activeSubject) return;
    hapticBounce();
    preloadVideoPlayerChunk();
    setActiveTopic(topic);
    setContentFilter('');
    setPrefetchedTopicNotes([]);
    const defaultTab: ContentTab =
      (topic.videos ?? 0) > 0 || (topic.lectureVideos ?? 0) > 0 ? 'videos' : 'notes';
    setContentTab(defaultTab);
    void loadTopicContents(topic, defaultTab);
    void prefetchChapterNotes(activeBatch.batch_id, activeSubject.slug, topic.slug);
    if ((topic.DppVideos ?? 0) > 0) {
      const dppQs = new URLSearchParams({
        batchId: activeBatch.batch_id,
        subjectSlug: activeSubject.slug,
        all: '1',
        contentType: 'DppVideos',
        tag: topic.slug,
      });
      prefetchApiJson(`/api/vidcloud/contents?${dppQs.toString()}`);
    }
  };

  const recordWatchHistory = useCallback((entry: Omit<WatchHistoryItem, 'watchedAt'>) => {
    const stamped: WatchHistoryItem = { ...entry, watchedAt: Date.now() };
    setWatchHistory((prev) => {
      const next = [stamped, ...prev.filter((item) => item.id !== entry.id)].slice(0, 40);
      try {
        window.localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  }, []);

  const clearWatchHistory = useCallback(() => {
    hapticTap();
    setWatchHistory([]);
    try {
      window.localStorage.removeItem(WATCH_HISTORY_KEY);
    } catch {
      // ignore
    }
    notifyStatus('success', 'Watch history cleared');
  }, [notifyStatus]);

  const removeWatchHistoryItem = useCallback((id: string) => {
    hapticTap();
    setWatchHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      try {
        window.localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const completedLectureIdsRef = useRef<string[]>(completedLectureIds);
  completedLectureIdsRef.current = completedLectureIds;

  const toggleCompletedLecture = useCallback(
    (lectureId: string, forceState?: boolean, lectureTitle?: string) => {
      if (!lectureId) return;
      const prevIds = completedLectureIdsRef.current;
      const currentlyDone = prevIds.includes(lectureId);
      const nextDone = typeof forceState === 'boolean' ? forceState : !currentlyDone;
      if (nextDone === currentlyDone) return;

      hapticSuccess();
      const next = nextDone
        ? [lectureId, ...prevIds.filter((id) => id !== lectureId)].slice(0, 500)
        : prevIds.filter((id) => id !== lectureId);
      completedLectureIdsRef.current = next;
      setCompletedLectureIds(next);
      try {
        window.localStorage.setItem(COMPLETED_LECTURES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }

      if (nextDone && !currentlyDone) {
        awardXp(25, 'lecture', { label: 'Completed a lecture' });
        showCongratsMessage(lectureTitle);
      }
    },
    [awardXp, showCongratsMessage],
  );

  const handleProgressSave = useCallback(
    (lectureId: string, currentSec: number, durationSec: number) => {
      if (!lectureId || !Number.isFinite(currentSec)) return;
      const floored = Math.floor(currentSec);
      setResumePositions((prev) => ({
        ...prev,
        [lectureId]: { t: floored, d: Math.floor(durationSec || 0) },
      }));

      // Track genuine continuous watch seconds (ignores seeks/jumps > 25s)
      const tracker = watchTrackerRef.current;
      if (tracker.lectureId !== lectureId) {
        watchTrackerRef.current = { lectureId, lastPos: floored, uncreditedSec: 0 };
        return;
      }
      const delta = floored - tracker.lastPos;
      tracker.lastPos = floored;
      if (delta > 0 && delta <= 25) {
        tracker.uncreditedSec += delta;
        if (tracker.uncreditedSec >= 60) {
          const minsEarned = Math.floor(tracker.uncreditedSec / 60);
          tracker.uncreditedSec -= minsEarned * 60;
          awardXp(minsEarned * 2, 'lecture', {
            watchSeconds: minsEarned * 60,
            label: `Watched ${minsEarned} min of lecture`,
          });
        }
      }
    },
    [awardXp],
  );

  const buildLecturePlayUrl = (item: VidCloudContentItem, isDpp: boolean): string | null => {
    if (!activeBatch || !activeSubject || !activeTopic) return null;
    const rawName = item.videoDetails?.name || item.topic || 'Lecture Video';
    const rawImg = item.videoDetails?.image || item.teacherImage || activeBatch.photo || '';
    const embedCode =
      (item.videoDetails as { embedCode?: string } | undefined)?.embedCode || '';
    const candidateUrl =
      item.url ||
      item.videoDetails?.videoUrl ||
      (item.videoDetails as { hls_url?: string } | undefined)?.hls_url ||
      embedCode ||
      '';
    const isYoutube =
      (item.urlType || '').toLowerCase() === 'youtube' ||
      /youtu\.?be|youtube\.com|youtube-nocookie\.com/i.test(candidateUrl);
    const videoType = isYoutube ? 'youtube' : 'new';
    const playType = isDpp ? 'solutions' : 'Lecture';
    const videoId = item._id || item.videoDetails?._id || '';
    const videoDetailsId = item.videoDetails?._id || item.videoDetails?.id || '';

    const params = new URLSearchParams({
      batch_id: activeBatch.batch_id,
      subject_id: activeSubject.slug,
      topic_id: activeTopic.slug,
      video_id: videoId,
      video_name: rawName,
      video_img: rawImg,
      video_type: videoType,
      play_type: playType,
    });
    if (activeSubject._id) {
      params.set('subject_obj_id', activeSubject._id);
    }
    if (activeTopic._id) {
      params.set('topic_obj_id', activeTopic._id);
    }
    if (item.videoDetails?.duration) {
      params.set('duration', item.videoDetails.duration);
    }
    const findKey =
      (item.videoDetails as { findKey?: string } | undefined)?.findKey || '';
    if (videoDetailsId) {
      params.set('videoDetailsId', videoDetailsId);
    }
    if (findKey) {
      params.set('findKey', findKey);
    }
    if (candidateUrl && candidateUrl.startsWith('http')) {
      params.set('video_url', candidateUrl);
    }

    return `https://vidcloud.eu.org/play.php?${params.toString()}`;
  };

  const prewarmLectureOnIntent = (item: VidCloudContentItem, isDpp: boolean) => {
    preloadVideoPlayerChunk();
    if ((item.urlType || '').toLowerCase() === 'youtube') return;
    const url = buildLecturePlayUrl(item, isDpp);
    if (url) {
      void prewarmSingleStreamOnIntent(url);
    }
  };

  const handlePlayNextTopperVideo = useCallback(
    (payload: NextTopperPlayPayload) => {
      hapticBounce();
      if (!requireValidAccessKey()) return;
      recordWatchHistory({
        id: payload.id,
        title: payload.title,
        subtitle: payload.subtitle,
        poster: payload.poster,
        targetUrl: payload.playUrl,
        batchId: `nt_${payload.courseId}`,
      });
      setPlayerOfflineEntry(null);
      setPlayerTitle(payload.title);
      setPlayerSubtitle(payload.subtitle);
      setPlayerPoster(payload.poster);
      setActiveLectureId(payload.id);
      setPlayerBatchId(`nt_${payload.courseId}`);
      setPlayerSubjectSlug('');
      setPlayerPlaylist(payload.playlist);
      setPlayerUrl(payload.playUrl);
      setPlayerOpen(true);
      awardXp(5, 'lecture', {
        lectures: 1,
        label: `Watched ${payload.title.slice(0, 34)}`,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [requireValidAccessKey],
  );

  const handlePlayLecture = (item: VidCloudContentItem, isDpp: boolean, openDownloadSheet = false) => {
    setPlayerAutoOpenDownload(Boolean(openDownloadSheet));
    const directNtUrl =
      typeof item.url === 'string' && item.url.startsWith('https://nexttoppers.app/play')
        ? item.url
        : '';
    if (directNtUrl) {
      hapticBounce();
      if (!requireValidAccessKey()) return;
      const rawName = item.videoDetails?.name || item.topic || 'Lecture Video';
      const rawImg = item.videoDetails?.image || playerPoster || '';
      const vidId = item._id || item.videoDetails?._id || directNtUrl;
      recordWatchHistory({
        id: vidId,
        title: rawName,
        subtitle: playerSubtitle || 'Next Topper',
        poster: rawImg,
        targetUrl: directNtUrl,
        batchId: playerBatchId || 'nt',
      });
      setPlayerOfflineEntry(null);
      setPlayerTitle(rawName);
      setPlayerPoster(rawImg);
      setActiveLectureId(vidId);
      setPlayerUrl(directNtUrl);
      setPlayerOpen(true);
      return;
    }

    if (!activeBatch || !activeSubject || !activeTopic) return;
    hapticBounce();
    if (!requireValidAccessKey()) return;
    const rawName = item.videoDetails?.name || item.topic || 'Lecture Video';
    const rawImg = item.videoDetails?.image || item.teacherImage || activeBatch.photo || '';
    const videoId = item._id || item.videoDetails?._id || '';
    const fullPlayUrl = buildLecturePlayUrl(item, isDpp);
    if (!fullPlayUrl) return;
    const subtitleLabel = `${activeBatch.name} · ${activeSubject.subject} · ${activeTopic.name}`;

    recordWatchHistory({
      id: videoId || fullPlayUrl,
      title: rawName,
      subtitle: subtitleLabel,
      poster: rawImg,
      targetUrl: fullPlayUrl,
      batchId: activeBatch.batch_id,
      subjectSlug: activeSubject.slug,
    });

    setPlayerOfflineEntry(null);
    setPlayerTitle(rawName);
    setPlayerSubtitle(subtitleLabel);
    setPlayerPoster(rawImg);
    setActiveLectureId(videoId);
    setPlayerBatchId(activeBatch.batch_id);
    setPlayerSubjectSlug(activeSubject.slug);
    setPlayerPlaylist(contents);
    setPlayerUrl(fullPlayUrl);
    setPlayerOpen(true);
    awardXp(5, 'lecture', {
      lectures: 1,
      label: `Watched ${rawName.slice(0, 34)}`,
    });
  };

  const handlePlayOfflineLecture = async (summary: OfflineLectureSummary) => {
    hapticBounce();
    const full = await getOfflineLecture(summary.id);
    if (!full) {
      notifyStatus('error', 'Offline file not found');
      void refreshOfflineDownloads();
      return;
    }
    recordWatchHistory({
      id: full.lectureKey || full.id,
      title: full.title,
      subtitle: full.subtitle || 'Saved Offline',
      poster: full.poster || '',
      offlineId: full.id,
    });
    setPlayerOfflineEntry(full);
    setPlayerTitle(full.title);
    setPlayerSubtitle(full.subtitle || 'Saved Offline');
    setPlayerPoster(full.poster || '');
    setActiveLectureId(full.lectureKey);
    setPlayerBatchId('');
    setPlayerSubjectSlug('');
    setPlayerPlaylist([]);
    setPlayerUrl('');
    setPlayerOpen(true);
  };

  const handlePlayHistoryItem = async (entry: WatchHistoryItem) => {
    hapticBounce();
    if (entry.offlineId) {
      const full = await getOfflineLecture(entry.offlineId);
      if (full) {
        recordWatchHistory({
          id: entry.id,
          title: full.title,
          subtitle: full.subtitle || 'Saved Offline',
          poster: full.poster || '',
          offlineId: full.id,
        });
        setPlayerOfflineEntry(full);
        setPlayerTitle(full.title);
        setPlayerSubtitle(full.subtitle || 'Saved Offline');
        setPlayerPoster(full.poster || '');
        setActiveLectureId(full.lectureKey);
        setPlayerBatchId('');
        setPlayerSubjectSlug('');
        setPlayerPlaylist([]);
        setPlayerUrl('');
        setPlayerOpen(true);
        return;
      }
    }
    if (!entry.targetUrl) {
      notifyStatus('error', 'Lecture link unavailable');
      return;
    }
    if (!requireValidAccessKey()) return;
    recordWatchHistory({
      id: entry.id,
      title: entry.title,
      subtitle: entry.subtitle,
      poster: entry.poster,
      targetUrl: entry.targetUrl,
      batchId: entry.batchId,
      subjectSlug: entry.subjectSlug,
    });
    setPlayerOfflineEntry(null);
    setPlayerTitle(entry.title);
    setPlayerSubtitle(entry.subtitle);
    setPlayerPoster(entry.poster || '');
    setActiveLectureId(entry.id);
    setPlayerBatchId(entry.batchId || '');
    setPlayerSubjectSlug(entry.subjectSlug || '');
    setPlayerPlaylist([]);
    setPlayerUrl(entry.targetUrl);
    setPlayerOpen(true);
  };

  const handleDeleteOfflineLecture = async (id: string) => {
    hapticTap();
    await deleteOfflineLecture(id);
    setQuotaAlertMessage(null);
    await refreshOfflineDownloads();
    notifyStatus('success', 'Removed from Downloads');
  };

  const handleOpenOfflinePdf = async (
    summary: OfflinePdfSummary,
    mode: 'offline' | 'online',
  ) => {
    hapticBounce();
    if (mode === 'online' && summary.url && summary.mimeType !== 'text/html') {
      setPdfViewerSource({
        title: summary.title,
        subtitle: summary.subtitle,
        url: summary.url.startsWith('/api/') ? summary.url : preferCloudfrontPdfUrl(summary.url),
        offlineId: summary.id,
        initialMode: 'online',
      });
      return;
    }
    const entry = await getOfflinePdf(summary.id);
    if (!entry?.pdfBlob) {
      if (summary.url && summary.mimeType !== 'text/html') {
        setPdfViewerSource({
          title: summary.title,
          subtitle: summary.subtitle,
          url: summary.url.startsWith('/api/') ? summary.url : preferCloudfrontPdfUrl(summary.url),
          initialMode: 'online',
        });
        return;
      }
      notifyStatus('error', 'Offline file not found');
      return;
    }
    if (entry.mimeType === 'text/html' || entry.pdfBlob.type.includes('html')) {
      openOfflineHtmlBlob(entry.title, entry.subtitle || entry.bookTitle || 'Offline Book', entry.pdfBlob);
      return;
    }
    setPdfViewerSource({
      title: entry.title,
      subtitle: entry.subtitle,
      url: entry.url
        ? entry.url.startsWith('/api/')
          ? entry.url
          : preferCloudfrontPdfUrl(entry.url)
        : undefined,
      offlineId: entry.id,
      offlineBlob: entry.pdfBlob,
      initialMode: 'offline',
    });
  };

  const handleDeleteOfflinePdf = async (id: string) => {
    hapticTap();
    await deleteOfflinePdf(id);
    setQuotaAlertMessage(null);
    await refreshOfflineDownloads();
    notifyStatus('success', 'Removed from Downloads');
  };

  const navigateHome = (
    targetSection: MainSection,
    targetSubView: 'hub' | 'enrolled' | 'history' = 'hub',
  ) => {
    hapticTap();
    hasUserNavigatedRef.current = true;
    setDrawerOpen(false);
    setActivePlatform('pw');
    setNtSubPage(null);
    setStudySubView(targetSubView);
    setActiveBatch(null);
    setActiveSubject(null);
    setActiveTopic(null);
    setSection(targetSection);
    setPage(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const prefetchedPlatformsRef = useRef(new Set<string>());
  const prefetchPlatform = useCallback((target: LauncherTarget) => {
    if (prefetchedPlatformsRef.current.has(target)) return;
    prefetchedPlatformsRef.current.add(target);
    if (target === 'pw') {
      prefetchApiJson('/api/vidcloud/batches?page=1&limit=24');
    } else if (target === 'nexttopper') {
      void import('./components/NextTopperView').catch(() => {});
      prefetchApiJson('/api/nt/batches');
    } else if (target === 'books') {
      void import('./components/BooksLibraryView').catch(() => {});
      prefetchApiJson('/api/books/catalog');
    } else if (target === 'alltests') {
      void import('./components/AllTestsView').catch(() => {});
      prefetchApiJson('/api/vstests/bootstrap');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      prefetchPlatform('pw');
      prefetchPlatform('books');
      prefetchPlatform('alltests');
      prefetchPlatform('nexttopper');
    }, 650);
    return () => window.clearTimeout(timer);
  }, [prefetchPlatform]);

  const handleLaunchPlatform = (target: LauncherTarget) => {
    setLastLauncherPlatform(target);
    try {
      window.localStorage.setItem(LAST_PLATFORM_KEY, target);
    } catch {
      // ignore
    }
    if (target === 'pw') {
      navigateHome('batches');
      return;
    }
    if (target === 'nexttopper') {
      hapticTap();
      hasUserNavigatedRef.current = true;
      setDrawerOpen(false);
      setNtSubPage(null);
      setActiveBatch(null);
      setActiveSubject(null);
      setActiveTopic(null);
      setSection('batches');
      setActivePlatform('nexttopper');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (target === 'books') {
      navigateHome('books');
      return;
    }
    if (target === 'alltests') {
      navigateHome('alltests');
      return;
    }
    if (target === 'downloads') {
      void refreshOfflineDownloads();
      navigateHome('downloads');
      return;
    }
    navigateHome('my-batches', 'hub');
  };

  const handleHomeInstallApp = async () => {
    if (pwaInstall.canNativeInstall) {
      const outcome = await pwaInstall.triggerPrompt();
      if (outcome === 'accepted') {
        notifyStatus('success', 'App installed!');
      }
      return;
    }
    if (siteConfig.downloadApkUrl && siteConfig.downloadApkUrl.trim()) {
      const a = document.createElement('a');
      a.href = siteConfig.downloadApkUrl.trim();
      a.download = '';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      notifyStatus('success', 'Downloading app...');
      return;
    }
    notifyStatus(
      'success',
      pwaInstall.isIOS
        ? 'Tap Share → Add to Home Screen to install'
        : 'Open browser menu (⋮) → Install app / Add to Home Screen',
    );
  };

  const handleDismissTelegram24h = useCallback(() => {
    try {
      window.localStorage.setItem(TG_DISMISS_UNTIL_KEY, String(Date.now() + 24 * 60 * 60 * 1000));
    } catch {
      // ignore
    }
    setTelegramPopupOpen(false);
  }, []);

  // Android Hardware / Browser Back Button Navigation Guard
  const navDepth =
    (((section !== 'my-batches' || studySubView !== 'hub' || activePlatform === 'nexttopper') && !activeBatch) ? 1 : 0) +
    (activeBatch ? 1 : 0) +
    (activeSubject ? 1 : 0) +
    (activeTopic ? 1 : 0) +
    (playerOpen ? 1 : 0) +
    (activeQuiz ? 1 : 0) +
    (announcementsOpen ? 1 : 0) +
    (aboutModalOpen ? 1 : 0) +
    (donateBatchModalOpen ? 1 : 0) +
    (drawerOpen ? 1 : 0) +
    (adminLoginOpen ? 1 : 0) +
    (adminPanelOpen ? 1 : 0) +
    (batchSwitcherOpen ||
    profileModalOpen ||
    noticesModalOpen ||
    communityModalOpen ||
    hubDrawerSheet ||
    detailsModalBatch ||
    lectureNotesModal
      ? 1
      : 0) +
    (pdfViewerSource ? 1 : 0);

  const prevNavDepthRef = useRef(0);
  const popHandlingRef = useRef(false);
  const ignorePopCountRef = useRef(0);

  const handleShareBatch = useCallback(
    async (batch: VidCloudBatch) => {
      hapticTap();
      const shareUrl = `${window.location.origin}/batch/${encodeURIComponent(batch.batch_id)}`;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
          await navigator.share({
            title: batch.name,
            text: `Study ${batch.name} for free on Study Ace`,
            url: shareUrl,
          });
          return;
        }
      } catch {
        // fallback to clipboard
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        notifyStatus('success', 'Batch link copied!');
      } catch {
        notifyStatus('success', shareUrl);
      }
    },
    [notifyStatus],
  );

  const closeTopmostLayer = useCallback(() => {
    hapticTap();
    if (adminLoginOpen) {
      setAdminLoginOpen(false);
      return;
    }
    if (adminPanelOpen) {
      setAdminPanelOpen(false);
      return;
    }
    if (donateBatchModalOpen) {
      setDonateBatchModalOpen(false);
      return;
    }
    if (activeQuiz) {
      setActiveQuiz(null);
      return;
    }
    if (announcementsOpen) {
      setAnnouncementsOpen(false);
      return;
    }
    if (aboutModalOpen) {
      setAboutModalOpen(false);
      return;
    }
    if (profileModalOpen) {
      setProfileModalOpen(false);
      return;
    }
    if (pdfViewerSource) {
      setPdfViewerSource(null);
      return;
    }
    if (lectureNotesModal) {
      setLectureNotesModal(null);
      return;
    }
    if (detailsModalBatch) {
      setDetailsModalBatch(null);
      return;
    }
    if (batchSwitcherOpen) {
      setBatchSwitcherOpen(false);
      return;
    }
    if (noticesModalOpen) {
      setNoticesModalOpen(false);
      return;
    }
    if (communityModalOpen) {
      setCommunityModalOpen(false);
      return;
    }
    if (hubDrawerSheet) {
      setHubDrawerSheet(null);
      return;
    }
    if (platformMenuOpen) {
      setPlatformMenuOpen(false);
      return;
    }
    if (studyBatchDropdownOpen) {
      setStudyBatchDropdownOpen(false);
      return;
    }
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (playerOpen) {
      setPlayerOpen(false);
      setPlayerOfflineEntry(null);
      return;
    }
    if (activeTopic) {
      setActiveTopic(null);
      setContents([]);
      return;
    }
    if (activeSubject) {
      setActiveSubject(null);
      setTopics([]);
      return;
    }
    if (activeBatch) {
      setActiveBatch(null);
      setActiveBatchDetails(null);
      return;
    }
    if (activePlatform === 'nexttopper') {
      if (ntSubPage?.onBack) {
        ntSubPage.onBack();
        return;
      }
      setNtSubPage(null);
      setActivePlatform('pw');
      setSection('my-batches');
      setStudySubView('hub');
      return;
    }
    if (section === 'my-batches' && studySubView !== 'hub') {
      setStudySubView('hub');
      return;
    }
    if (section !== 'my-batches') {
      setStudySubView('hub');
      setSection('my-batches');
      return;
    }
  }, [
    adminLoginOpen,
    adminPanelOpen,
    donateBatchModalOpen,
    activeQuiz,
    announcementsOpen,
    aboutModalOpen,
    profileModalOpen,
    pdfViewerSource,
    lectureNotesModal,
    detailsModalBatch,
    batchSwitcherOpen,
    noticesModalOpen,
    communityModalOpen,
    hubDrawerSheet,
    platformMenuOpen,
    studyBatchDropdownOpen,
    drawerOpen,
    playerOpen,
    activeTopic,
    activeSubject,
    activeBatch,
    activePlatform,
    ntSubPage,
    studySubView,
    section,
  ]);

  const closeTopLayerRef = useRef(closeTopmostLayer);
  closeTopLayerRef.current = closeTopmostLayer;

  useEffect(() => {
    const onPopState = () => {
      if (ignorePopCountRef.current > 0) {
        ignorePopCountRef.current -= 1;
        return;
      }
      popHandlingRef.current = true;
      prevNavDepthRef.current = Math.max(0, prevNavDepthRef.current - 1);
      closeTopLayerRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const currentAppPath = buildAppPathname({
    section,
    studySubView,
    activeBatch,
    activeSubject,
    subjectViewTab,
    activeTopic,
    contentTab,
    playerOpen,
    playerBatchId,
    activeLectureId,
    pdfOpen: Boolean(pdfViewerSource),
    quizOpen: Boolean(activeQuiz),
    adminOpen: adminPanelOpen || adminLoginOpen,
    profileOpen: profileModalOpen,
    profileTab: profileModalTab,
    announcementsOpen,
    noticesOpen: noticesModalOpen,
    aboutOpen: aboutModalOpen,
    hubDrawerSheet,
  });

  // Hydrate direct deep links like /batch/:batchId/:subjectSlug/:topicSlug/:tab or /profile on refresh
  const deepLinkHydratedRef = useRef(false);
  useEffect(() => {
    if (deepLinkHydratedRef.current) return;
    deepLinkHydratedRef.current = true;
    const init = initialRouteRef.current;
    if (init.openModal === 'profile') {
      setProfileModalTab('profile');
      setProfileModalOpen(true);
      return;
    }
    if (init.openModal === 'leaderboard') {
      setProfileModalTab('leaderboard');
      setProfileModalOpen(true);
      return;
    }
    if (init.openModal === 'announcements') {
      setAnnouncementsOpen(true);
      return;
    }
    if (init.openModal === 'about') {
      setAboutModalOpen(true);
      return;
    }
    if (!init.batchId) return;
    let cancelled = false;
    void (async () => {
      try {
        const { ok, data: json } = await fetchApiJson<{
          success?: boolean;
          data?: VidCloudBatchDetails;
        }>(`/api/vidcloud/batch/${encodeURIComponent(init.batchId!)}`);
        if (cancelled || !ok || !json?.success || !json.data) return;
        const details = json.data;
        const stubBatch: VidCloudBatch = {
          batch_id: init.batchId!,
          name: details.name || 'Batch',
          photo: details.previewImage?.baseUrl && details.previewImage?.key
            ? `${details.previewImage.baseUrl.replace(/\/$/, '')}/${details.previewImage.key.replace(/^\//, '')}`
            : '',
          exam: details.exam?.join(', ') || '',
          class: details.class || '',
          language: details.language || '',
        };
        batchDetailCache.set(init.batchId!, details);
        setActiveBatch(stubBatch);
        setActiveBatchDetails(details);
        setLoadingBatchDetail(false);
        if (init.subjectSlug && Array.isArray(details.subjects)) {
          const matchedSub = details.subjects.find(
            (s) => s.slug === init.subjectSlug || s._id === init.subjectSlug,
          );
          if (matchedSub) {
            if (init.subjectViewTab === 'material') {
              setSubjectViewTab('material');
            }
            await openSubject(matchedSub, false, stubBatch);
            if (!cancelled && init.topicSlug) {
              const effSlug = (matchedSub.slug || matchedSub._id || '').trim();
              const cachedTopics = topicsCache.get(`${stubBatch.batch_id}::${effSlug}`) || [];
              const matchedTopic =
                cachedTopics.find((t) => t.slug === init.topicSlug || t._id === init.topicSlug) ||
                ({
                  _id: init.topicSlug,
                  slug: init.topicSlug,
                  name: init.topicSlug.replace(/-\d+$/, '').replace(/-/g, ' '),
                } as VidCloudTopic);
              const targetTab: ContentTab = init.contentTab || 'videos';
              setActiveTopic(matchedTopic);
              setContentTab(targetTab);
              void loadTopicContents(matchedTopic, targetTab);
            }
          }
        }
      } catch {
        // fallback cleanly to /batches
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const brand = siteConfig.siteName || 'Study Ace';
    if (playerOpen && playerTitle) {
      document.title = `${playerTitle} — ${brand}`;
    } else if (activeTopic?.name) {
      document.title = `${activeTopic.name} — ${brand}`;
    } else if (activeSubject?.subject) {
      document.title = `${activeSubject.subject} — ${brand}`;
    } else if (activeBatch?.name) {
      document.title = `${activeBatch.name} — ${brand}`;
    } else if (section === 'home') {
      document.title = `${brand} — Pick Your Institute`;
    } else if (section === 'books') {
      document.title = `Books Library — ${brand}`;
    } else if (section === 'alltests') {
      document.title = `All Tests & PDFs — ${brand}`;
    } else if (section === 'downloads') {
      document.title = `Downloads — ${brand}`;
    } else if (section === 'leaderboard') {
      document.title = `Leaderboard — ${brand}`;
    } else if (section === 'profile') {
      document.title = `Profile — ${brand}`;
    } else if (section === 'my-batches') {
      document.title = `Home — ${brand}`;
    } else {
      document.title = `Batches — ${brand}`;
    }
  }, [playerOpen, playerTitle, activeBatch, activeSubject, activeTopic, section, siteConfig.siteName]);

  useEffect(() => {
    const searchPart = window.location.search || '';
    const desiredUrl = `${currentAppPath}${searchPart}`;
    if (popHandlingRef.current) {
      popHandlingRef.current = false;
      prevNavDepthRef.current = navDepth;
      try {
        if (`${window.location.pathname}${searchPart}` !== desiredUrl) {
          window.history.replaceState(window.history.state, '', desiredUrl);
        }
      } catch {
        // ignore history restrictions
      }
      return;
    }
    const diff = navDepth - prevNavDepthRef.current;
    try {
      if (diff > 0) {
        for (let i = 0; i < diff; i += 1) {
          window.history.pushState(
            { hexLayer: prevNavDepthRef.current + i + 1 },
            '',
            i === diff - 1 ? desiredUrl : undefined,
          );
        }
      } else if (diff < 0) {
        const stepsBack = -diff;
        ignorePopCountRef.current += stepsBack;
        window.history.go(-stepsBack);
        window.setTimeout(() => {
          try {
            if (window.location.pathname !== currentAppPath) {
              window.history.replaceState(window.history.state, '', desiredUrl);
            }
          } catch {
            // ignore
          }
        }, 80);
      } else if (window.location.pathname !== currentAppPath) {
        window.history.pushState({ hexLayer: navDepth }, '', desiredUrl);
      }
    } catch {
      // ignore history restrictions
    }
    prevNavDepthRef.current = navDepth;
  }, [navDepth, currentAppPath]);

  const allAttachments = useMemo(
    () => extractAttachmentsFromContents(contents),
    [contents],
  );

  // Extract lecture number token from titles like "Describing Motion Around Us 06 : ..." or "DHA 04 (Of Lec 06)"
  const extractLectureNum = useCallback((text?: string): string => {
    if (!text) return '';
    const ofLec = text.match(/\bof\s+lec(?:ture)?\s*[-#:]?\s*0*(\d{1,3})\b/i);
    if (ofLec) return ofLec[1];
    const explicitLec = text.match(/\blec(?:ture)?\s*[-#:]?\s*0*(\d{1,3})\b/i);
    if (explicitLec) return explicitLec[1];
    const beforeColon = text.match(/\b0*(\d{1,3})\s*(?::|\||-)/);
    if (beforeColon && Number(beforeColon[1]) < 200) return beforeColon[1];
    return '';
  }, []);

  // Strictly match attachments belonging ONLY to a specific lecture
  const getAttachmentsForLecture = useCallback(
    (item: VidCloudContentItem | undefined, fallbackId?: string): ParsedNoteAttachment[] => {
      if (!item && !fallbackId) return [];
      const itemId = item?._id || item?.videoDetails?._id || fallbackId || '';
      const inline = item ? extractAttachmentsFromContents([item], itemId) : [];
      const itemTitle = item?.videoDetails?.name || item?.topic || '';
      const itemLecNum = extractLectureNum(itemTitle);
      const itemDate = formatDayMonthUpper(item?.date);

      const keyOf = (n: ParsedNoteAttachment) =>
        n.url ||
        `sched::${n.scheduleId || ''}::${n.title.toLowerCase()}::${n.noteLabel.toLowerCase()}`;
      const seen = new Set(inline.map(keyOf));
      const matched = [...inline];

      for (const p of prefetchedTopicNotes) {
        const sameId = Boolean(itemId && p.scheduleId && p.scheduleId === itemId);
        const noteLecNum = extractLectureNum(`${p.title} ${p.noteLabel}`);
        const sameLecNum = Boolean(itemLecNum && noteLecNum && itemLecNum === noteLecNum);
        const noteDate = formatDayMonthUpper(p.date);
        const sameDateNoConflict = Boolean(
          itemDate &&
            noteDate &&
            itemDate === noteDate &&
            (!itemLecNum || !noteLecNum || itemLecNum === noteLecNum),
        );

        if (sameId || sameLecNum || sameDateNoConflict) {
          const k = keyOf(p);
          if (!seen.has(k)) {
            seen.add(k);
            matched.push(p);
          }
        }
      }
      matched.sort((a, b) => Number(Boolean(a.unavailable)) - Number(Boolean(b.unavailable)));
      return matched;
    },
    [extractLectureNum, prefetchedTopicNotes],
  );

  // Strictly only the currently playing lecture's attachments for Player 3-dot -> Attachments
  const combinedPlayerNotes = useMemo(() => {
    if (!activeLectureId) return [];
    const activeItem = contents.find(
      (c) => c._id === activeLectureId || c.videoDetails?._id === activeLectureId,
    );
    return getAttachmentsForLecture(activeItem, activeLectureId);
  }, [contents, activeLectureId, getAttachmentsForLecture]);

  const scoreLocalSearch = useCallback((titleRaw: string, extraRaw: string, queryRaw: string): number => {
    const clean = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');
    const q = clean(queryRaw);
    if (!q) return 0;
    const title = clean(titleRaw);
    const combined = `${title} ${clean(extraRaw)}`.trim();
    const tokens = q.split(' ').filter(Boolean);

    let score = 0;
    if (title === q) {
      score += 2400;
    } else if (title.startsWith(q)) {
      score += 1700 - Math.min(200, (title.length - q.length) * 3);
    } else {
      const idx = title.indexOf(q);
      if (idx !== -1) {
        const atWord = idx === 0 || title[idx - 1] === ' ';
        score += (atWord ? 1350 : 1050) - Math.min(240, idx * 6) - Math.min(180, (title.length - q.length) * 2);
      }
    }

    let inTitle = 0;
    let inAll = 0;
    let inOrder = true;
    let lastPos = -1;
    for (const tok of tokens) {
      const pos = title.indexOf(tok);
      if (pos !== -1) {
        inTitle += 1;
        inAll += 1;
        score += pos === 0 || title[pos - 1] === ' ' ? 160 : 95;
        if (pos < lastPos) inOrder = false;
        lastPos = pos;
      } else if (combined.includes(tok)) {
        inAll += 1;
        score += 55;
        inOrder = false;
      } else {
        inOrder = false;
      }
    }
    if (tokens.length > 0) {
      if (inTitle === tokens.length) score += inOrder ? 650 : 420;
      else if (inAll === tokens.length) score += 240;
    }
    if (score > 0) score -= Math.min(60, Math.floor(title.length / 4));
    return score;
  }, []);

  const visibleBatches = useMemo(() => {
    const filtered =
      batchCategoryChip === 'All'
        ? batches
        : batches.filter((b) => {
            const hay = `${b.name || ''} ${b.exam || ''} ${b.class || ''}`.toLowerCase();
            return hay.includes(batchCategoryChip.toLowerCase());
          });
    const q = searchQuery.trim();
    if (!q || filtered.length <= 1) return filtered;
    return filtered
      .map((b, idx) => ({
        b,
        idx,
        score: scoreLocalSearch(b.name || '', `${b.exam || ''} ${b.class || ''} ${b.byName || ''}`, q),
      }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((x) => x.b);
  }, [batches, batchCategoryChip, searchQuery, scoreLocalSearch]);

  const topicCategoryCounts = useMemo(() => {
    let chapters = 0;
    let materials = 0;
    for (const t of topics) {
      const isMat =
        t._topicCategory === 'material' ||
        (t._topicCategory !== 'chapter' &&
          (t.lectureVideos ?? t.videos ?? 0) === 0 &&
          ((t.notes ?? 0) > 0 || (t.exercises ?? t.DppNotes ?? 0) > 0));
      if (isMat) materials += 1;
      else chapters += 1;
    }
    return { total: topics.length, chapters, materials };
  }, [topics]);

  const filteredTopics = useMemo(() => {
    const byCat =
      topicCategoryFilter === 'all'
        ? topics
        : topics.filter((t) => {
            const isMat =
              t._topicCategory === 'material' ||
              (t._topicCategory !== 'chapter' &&
                (t.lectureVideos ?? t.videos ?? 0) === 0 &&
                ((t.notes ?? 0) > 0 || (t.exercises ?? t.DppNotes ?? 0) > 0));
            return topicCategoryFilter === 'material' ? isMat : !isMat;
          });
    const q = topicFilter.trim();
    if (!q) return byCat;
    const ql = q.toLowerCase();
    const tokens = ql.split(/\s+/).filter(Boolean);
    return byCat
      .filter((t) => {
        const lower = t.name.toLowerCase();
        return lower.includes(ql) || (tokens.length > 1 && tokens.every((tok) => lower.includes(tok)));
      })
      .map((t, idx) => ({ t, idx, score: scoreLocalSearch(t.name, '', q) }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((x) => x.t);
  }, [topics, topicFilter, topicCategoryFilter, scoreLocalSearch]);

  const displayedTopics = useMemo(() => {
    if (topicFilter.trim()) return filteredTopics;
    return filteredTopics.slice(0, visibleTopicsCount);
  }, [filteredTopics, topicFilter, visibleTopicsCount]);

  const completedLectureSet = useMemo(() => new Set(completedLectureIds), [completedLectureIds]);

  const filteredVideoContents = useMemo(() => {
    const q = contentFilter.trim();
    if (!q) return contents;
    const ql = q.toLowerCase();
    const tokens = ql.split(/\s+/).filter(Boolean);
    return contents
      .filter((item) => {
        const label = (item.videoDetails?.name || item.topic || '').toLowerCase();
        return label.includes(ql) || (tokens.length > 1 && tokens.every((tok) => label.includes(tok)));
      })
      .map((item, idx) => ({
        item,
        idx,
        score: scoreLocalSearch(item.videoDetails?.name || item.topic || '', '', q),
      }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((x) => x.item);
  }, [contents, contentFilter, scoreLocalSearch]);

  const filteredAttachments = useMemo(() => {
    const q = contentFilter.trim();
    if (!q) return allAttachments;
    const ql = q.toLowerCase();
    const tokens = ql.split(/\s+/).filter(Boolean);
    return allAttachments
      .filter((att) => {
        const hay = `${att.title} ${att.noteLabel}`.toLowerCase();
        return hay.includes(ql) || (tokens.length > 1 && tokens.every((tok) => hay.includes(tok)));
      })
      .map((att, idx) => ({
        att,
        idx,
        score: scoreLocalSearch(att.title, att.noteLabel, q),
      }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((x) => x.att);
  }, [allAttachments, contentFilter, scoreLocalSearch]);

  // Exact 4-mode Header matching the 10 RolexCoderZ screenshots
  const headerMode = activeBatch
    ? activeTopic
      ? 'topic'
      : activeSubject
        ? 'subject'
        : 'all-classes'
    : section === 'my-batches'
      ? studySubView === 'enrolled'
        ? 'enrolled'
        : studySubView === 'history'
          ? 'history'
          : 'study'
      : section === 'downloads'
        ? 'downloads'
        : 'batches';

  const isGlobalLoading =
    loadingBatches ||
    loadingMore ||
    loadingBatchDetail ||
    loadingTopics ||
    loadingContents ||
    loadingDetailsModal ||
    loadingEnrolled;

  void ACCENT_THEME_MAP;
  void SUBJECT_PALETTES;
  void SubjectIcon;
  void isScrolled;
  void pwaInstall;
  void handleHomeInstallApp;

  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.18, ease: SA_EASE }}>
      <div className="min-h-screen w-full max-w-full overflow-x-clip bg-transparent text-slate-900 dark:text-[#f1f5f9] relative selection:bg-[#0ea5e9]/25">
        {isGlobalLoading && (
          <div className="pointer-events-none fixed top-0 inset-x-0 h-[2px] z-[200] bg-[#0ea5e9]/20 overflow-hidden">
            <div className="h-full w-full hex-top-progress-indicator" />
          </div>
        )}

        <DynamicStatusPill status={statusPill} />

        {siteConfig.underMaintenance && !adminPanelOpen ? (
          <main className="relative z-10 min-h-screen flex items-center justify-center p-4">
            <div className="w-full max-w-sm sr-card rounded-[14px] p-5 flex flex-col items-center text-center gap-3.5">
              <button
                type="button"
                onClick={handleSecretLogoTap}
                aria-label={siteConfig.siteName}
                className="rounded-full p-1 cursor-pointer focus:outline-none"
              >
                <StudyAceLogoBox customSrc={siteConfig.logoUrl} alt={siteConfig.siteName} size="lg" />
              </button>

              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-sky-500/12 text-[#0284c7] dark:text-[#38bdf8] text-[11px] font-bold uppercase tracking-wider">
                <Wrench className="w-3.5 h-3.5" />
                <span>Under Maintenance</span>
              </div>

              <div className="flex flex-col gap-1">
                <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  {siteConfig.maintenanceTitle}
                </h1>
                <p className="text-[13px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {siteConfig.maintenanceMessage}
                </p>
              </div>

              {siteConfig.channelLink && (
                <a
                  href={siteConfig.channelLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-2 px-4 rounded-[9px] sa-btn-cyan text-[13px] font-bold flex items-center justify-center gap-2"
                >
                  <TelegramPlaneIcon className="w-4 h-4 shrink-0" />
                  <span>Join Study Ace</span>
                </a>
              )}
            </div>
          </main>
        ) : (
          <>
            {/* Crisp Top Bar (Brand — Desktop Tabs — Theme/Bell/Profile/Switcher) */}
            <header className="no-print fixed top-0 inset-x-0 z-40 h-[60px] px-3 sm:px-6 hex-glass-bar flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {activeBatch || activeSubject || activeTopic ? (
                  <button
                    type="button"
                    onClick={closeTopmostLayer}
                    aria-label="Back"
                    className="sa-bouncy-press h-10 px-3 rounded-xl bg-white/80 dark:bg-[#16192b] border border-indigo-100 dark:border-white/[0.08] text-slate-800 dark:text-white inline-flex items-center gap-1.5 text-[13.5px] font-bold cursor-pointer shrink-0 transition-colors"
                  >
                    <ChevronLeft className="w-[18px] h-[18px] stroke-[2.3]" />
                    <span className="hidden sm:inline">Back</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      setDrawerOpen(true);
                    }}
                    aria-label="Open menu"
                    className="sa-bouncy-press w-10 h-10 rounded-xl bg-white/85 dark:bg-[#16192b] border border-indigo-100 dark:border-white/[0.09] text-slate-900 dark:text-white flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <Menu className="w-[19px] h-[19px] stroke-[2.2]" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    handleSecretLogoTap();
                    if (section !== 'my-batches' || studySubView !== 'hub' || activePlatform !== 'pw') {
                      navigateHome('my-batches', 'hub');
                    }
                  }}
                  className="flex items-center gap-2.5 min-w-0 cursor-pointer shrink-0"
                >
                  <StudyAceLogoBox customSrc={siteConfig.logoUrl} alt={siteConfig.siteName || 'Study Ace'} size="lg" />
                  <span className="font-display text-[17.5px] font-extrabold text-slate-950 dark:text-white tracking-tight truncate">
                    {activeTopic
                      ? activeTopic.name
                      : activeSubject
                        ? activeSubject.subject
                        : activeBatch
                          ? 'All Classes'
                          : siteConfig.siteName || 'Study Ace'}
                  </span>
                </button>
              </div>

              {/* Desktop Primary Nav */}
              <nav aria-label="Desktop navigation" className="hidden lg:flex items-center gap-1">
                {(
                  [
                    { label: 'Home', active: activePlatform === 'pw' && section === 'my-batches' && studySubView === 'hub' && !activeBatch, onClick: () => navigateHome('my-batches', 'hub') },
                    { label: 'Batches', active: activePlatform === 'pw' && (section === 'batches' || Boolean(activeBatch)), onClick: () => navigateHome('batches') },
                    { label: 'Leaderboard', active: section === 'leaderboard' && !activeBatch, onClick: () => navigateHome('leaderboard') },
                    { label: 'Downloads', active: section === 'downloads' && !activeBatch, onClick: () => { void refreshOfflineDownloads(); navigateHome('downloads'); } },
                    { label: 'Profile', active: section === 'profile' && !activeBatch, onClick: () => navigateHome('profile') },
                  ] as const
                ).map((navItem) => (
                  <button
                    key={navItem.label}
                    type="button"
                    onClick={navItem.onClick}
                    className={`h-[36px] px-4 rounded-full text-[13.5px] font-bold cursor-pointer transition-all ${
                      navItem.active
                        ? 'sa-btn-cyan'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white hover:bg-indigo-100/60 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    {navItem.label}
                  </button>
                ))}
              </nav>

              <div className="flex items-center gap-1.5 shrink-0">
                <StudyAceThemeDropdownButton
                  themePreference={themePreference}
                  resolvedTheme={theme}
                  onSelectTheme={handleSelectThemePreference}
                />

                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setAnnouncementsOpen(true);
                  }}
                  aria-label="Announcements"
                  className="w-9 h-9 rounded-full text-slate-700 dark:text-slate-200 hover:bg-indigo-100/70 dark:hover:bg-indigo-400/15 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  <Bell className="w-[18px] h-[18px]" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    navigateHome('profile');
                  }}
                  aria-label="User profile"
                  className="hidden sm:flex w-9 h-9 rounded-full bg-indigo-100 dark:bg-indigo-500/25 border border-indigo-200/80 dark:border-indigo-400/30 text-[#4f46e5] dark:text-[#a5b4fc] text-[12px] font-extrabold items-center justify-center overflow-hidden shrink-0 cursor-pointer"
                >
                  {userProfile.avatarDataUrl ? (
                    <img
                      src={userProfile.avatarDataUrl}
                      alt={userProfile.displayName || 'User'}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span>{getUserInitials(userProfile.displayName || 'Student')}</span>
                  )}
                </button>

              </div>
            </header>

            {/* Left Slide-Out Drawer (Exact Match Screenshot 14:49 with Dark Mode Switch) */}
            <AnimatePresence>
              {drawerOpen && (
                <div className="fixed inset-0 z-[95] flex">
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={() => setDrawerOpen(false)}
                    className="fixed inset-0 bg-black/65 backdrop-blur-sm"
                  />
                  <motion.aside
                    initial={{ x: -290 }}
                    animate={{ x: 0 }}
                    exit={{ x: -290 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.9 }}
                    className="relative z-10 w-[285px] max-w-[82vw] h-full bg-white dark:bg-[#0d101b] border-r border-indigo-100 dark:border-white/[0.08] flex flex-col shadow-2xl"
                  >
                    <div className="px-4 py-5 border-b border-indigo-100 dark:border-white/[0.08] flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleSecretLogoTap()}
                        aria-label={siteConfig.siteName}
                        className="w-11 h-11 rounded-2xl overflow-hidden bg-indigo-950/60 border border-indigo-200/70 dark:border-white/15 shrink-0 cursor-pointer"
                      >
                        <img
                          src={siteConfig.logoUrl || '/studyace-logo.png'}
                          alt={siteConfig.siteName || 'Study Ace'}
                          className="w-full h-full object-cover"
                        />
                      </button>
                      <span className="font-display text-[19px] font-extrabold text-slate-900 dark:text-white truncate">
                        {siteConfig.siteName || 'Study Ace'}
                      </span>
                    </div>

                    <nav className="flex-1 overflow-y-auto px-3.5 py-4 flex flex-col gap-2">
                      <p className="px-3 text-[11px] font-bold tracking-[0.14em] uppercase text-slate-400 dark:text-slate-500">
                        Learn Online
                      </p>

                      <button
                        type="button"
                        onClick={() => navigateHome('my-batches', 'hub')}
                        className={`sa-bouncy-press w-full px-3.5 py-3 rounded-xl flex items-center gap-3 text-[14.5px] font-semibold cursor-pointer transition-colors ${
                          activePlatform === 'pw' && section === 'my-batches' && !activeBatch
                            ? 'bg-indigo-50 text-[#635bff] dark:bg-[#1e2749] dark:text-[#8b85ff]'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <Pencil className="w-[18px] h-[18px] shrink-0" />
                        <span className="flex-1 text-left">My Batches</span>
                        <span className="min-w-[24px] h-[24px] px-1.5 rounded-lg bg-[#3b82f6] text-white text-[12px] font-bold flex items-center justify-center tabular-nums">
                          {enrolledBatches.length}
                        </span>
                      </button>

                      <p className="px-3 pt-3 text-[11px] font-bold tracking-[0.14em] uppercase text-slate-400 dark:text-slate-500">
                        Study Packs
                      </p>

                      <button
                        type="button"
                        onClick={() => navigateHome('batches')}
                        className={`sa-bouncy-press w-full px-3.5 py-3 rounded-xl flex items-center gap-3 text-[14.5px] font-semibold cursor-pointer transition-colors ${
                          activePlatform === 'pw' && section === 'batches' && !activeBatch
                            ? 'bg-indigo-50 text-[#635bff] dark:bg-[#1e2749] dark:text-[#7fb2ff]'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <Monitor className="w-[18px] h-[18px] shrink-0" />
                        <span>Batches</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => navigateHome('books')}
                        className={`sa-bouncy-press w-full px-3.5 py-3 rounded-xl flex items-center gap-3 text-[14.5px] font-semibold cursor-pointer transition-colors ${
                          section === 'books'
                            ? 'bg-indigo-50 text-[#635bff] dark:bg-[#1e2749] dark:text-[#7fb2ff]'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <BookOpenCheck className="w-[18px] h-[18px] shrink-0" />
                        <span>Book Library</span>
                      </button>

                      <a
                        href={siteConfig.channelLink || 'https://t.me/+s_328SutElUwOWI1'}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setDrawerOpen(false)}
                        className="sa-bouncy-press w-full px-3.5 py-3 rounded-xl flex items-center gap-3 text-[14.5px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.05] transition-colors"
                      >
                        <Send className="w-[18px] h-[18px] shrink-0 text-[#38bdf8]" />
                        <span>Join Telegram</span>
                      </a>

                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setDrawerOpen(false);
                          setAnnouncementsOpen(true);
                        }}
                        className="sa-bouncy-press w-full px-3.5 py-3 rounded-xl flex items-center gap-3 text-[14.5px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.05] cursor-pointer transition-colors"
                      >
                        <Bell className="w-[18px] h-[18px] shrink-0" />
                        <span>Notifications</span>
                      </button>
                    </nav>

                    {/* Bottom Dark Mode Toggle Switch (Exact Match Screenshot 14:49) */}
                    <div className="px-5 py-4 border-t border-indigo-100 dark:border-white/[0.08] flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 text-[14.5px] font-semibold text-slate-800 dark:text-slate-200">
                        {theme === 'dark' ? (
                          <Moon className="w-[18px] h-[18px] text-indigo-300" />
                        ) : (
                          <Sun className="w-[18px] h-[18px] text-amber-500" />
                        )}
                        <span>Dark Mode</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={theme === 'dark'}
                        aria-label="Toggle dark mode"
                        onClick={() => {
                          hapticTap();
                          handleSelectThemePreference(theme === 'dark' ? 'light' : 'dark');
                        }}
                        className={`relative w-[52px] h-[28px] rounded-full transition-colors cursor-pointer shrink-0 ${
                          theme === 'dark' ? 'bg-[#3b82f6]' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`absolute top-[3px] left-[3px] w-[22px] h-[22px] rounded-full bg-white shadow transition-transform duration-200 ${
                            theme === 'dark' ? 'translate-x-[24px]' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  </motion.aside>
                </div>
              )}
            </AnimatePresence>

            <div className="no-print h-[58px] shrink-0" aria-hidden="true" />

            <OfflineModeBanner
              offlineCount={offlineDownloads.length + offlinePdfs.length}
              currentSection={section}
              onOpenDownloads={() => {
                void refreshOfflineDownloads();
                navigateHome('downloads');
              }}
            />

            {/* Main Viewport Container */}
            <main className="w-full max-w-6xl mx-auto px-3.5 sm:px-6 pt-4 pb-24 lg:pb-12">
              {activePlatform === 'nexttopper' ? (
                <Suspense fallback={<BatchSkeletonGrid count={6} />}>
                  <NextTopperView
                    completedLectureIds={completedLectureIds}
                    siteName={siteConfig.siteName || 'STUDYACE'}
                    logoUrl={siteConfig.logoUrl}
                    externalFilterNonce={ntFilterNonce}
                    externalFilterTarget={ntFilterTarget}
                    onSwitchToPw={() => {
                      setNtSubPage(null);
                      setActivePlatform('pw');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    onPlayVideo={handlePlayNextTopperVideo}
                    onOpenPdfUrl={(pdfTitle, pdfUrl) => {
                      if (!requireValidAccessKey()) return;
                      setPdfViewerSource({
                        title: pdfTitle,
                        subtitle: 'Next Toppers Notes',
                        url: pdfUrl,
                        initialMode: 'offline',
                      });
                    }}
                    onNotify={notifyStatus}
                    onSubPageChange={setNtSubPage}
                  />
                </Suspense>
              ) : (
              <>
                {/* VIEW 1: ALL CONTENT (Lectures / Notes / DPP PDF / DPP Quiz / Solutions) */}
                {activeBatch && activeSubject && activeTopic ? (
                  <div className="sr-card rounded-[12px] p-3 sm:p-3.5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setActiveTopic(null);
                          setContents([]);
                        }}
                        className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                        <span>Back to Chapters</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          void loadTopicContents(activeTopic, contentTab, true);
                        }}
                        disabled={loadingContents}
                        className="h-7.5 px-2.5 rounded-[8px] sa-bevel-btn text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingContents ? 'animate-spin text-[#0ea5e9]' : ''}`} />
                        <span>Sync</span>
                      </button>
                    </div>

                    <div className="flex flex-col gap-0.5">
                      <h1 className="font-display text-[17px] sm:text-[18.5px] font-bold text-slate-900 dark:text-white leading-snug">
                        All Content
                      </h1>
                      <p className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                        {activeTopic.name} · {activeSubject.subject}
                      </p>
                    </div>

                    {/* Scrollable Colored Pill-Tab Bar (Exact Match Screenshots 14:49-14:50) */}
                    <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
                      {(
                        [
                          { id: 'videos', label: 'Videos', iconBg: 'bg-[#3b82f6]', activeBorder: 'border-[#635bff] dark:border-[#635bff]', icon: <Video className="w-4 h-4 text-white" /> },
                          { id: 'notes', label: 'Notes', iconBg: 'bg-[#2563eb]', activeBorder: 'border-[#38bdf8] dark:border-[#38bdf8]', icon: <FileText className="w-4 h-4 text-white" /> },
                          { id: 'DppNotes', label: 'DPP', iconBg: 'bg-[#f59e0b]', activeBorder: 'border-[#f59e0b] dark:border-[#f59e0b]', icon: <Pencil className="w-4 h-4 text-white" /> },
                          { id: 'DppVideos', label: 'DPP Videos', iconBg: 'bg-[#ec4899]', activeBorder: 'border-[#ec4899] dark:border-[#ec4899]', icon: <Film className="w-4 h-4 text-white" /> },
                          { id: 'exercises', label: 'DPP Quiz', iconBg: 'bg-[#f59e0b]', activeBorder: 'border-[#f59e0b] dark:border-[#f59e0b]', icon: <ClipboardCheck className="w-4 h-4 text-white" /> },
                        ] as const
                      ).map((tab) => {
                        const isActive = contentTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setContentTab(tab.id);
                              setContentFilter('');
                              void loadTopicContents(activeTopic, tab.id);
                            }}
                            className={`sa-bouncy-press h-[46px] pl-2 pr-3.5 rounded-[14px] text-[13.5px] font-bold inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer border transition-colors ${
                              isActive
                                ? `bg-indigo-50/90 dark:bg-[#161a30] text-slate-900 dark:text-white ${tab.activeBorder} shadow-[0_0_0_1px_rgba(99,91,255,0.2)]`
                                : 'bg-white dark:bg-[#121526] text-slate-600 dark:text-slate-300 border-indigo-100 dark:border-white/[0.08]'
                            }`}
                          >
                            <span className={`w-8 h-8 rounded-[10px] ${tab.iconBg} flex items-center justify-center shrink-0`}>
                              {tab.icon}
                            </span>
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={contentFilter}
                        onChange={(e) => setContentFilter(e.target.value)}
                        placeholder="Search lectures, notes, dpps..."
                        className="w-full h-[44px] pl-10 pr-9 rounded-[14px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.09] focus:border-[#635bff] text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none"
                      />
                      {contentFilter && (
                        <button
                          type="button"
                          onClick={() => setContentFilter('')}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {loadingContents ? (
                      <BouncyContentLoader compact />
                    ) : contentsError ? (
                      <div className="sr-surface rounded-[10px] p-5 text-center flex flex-col items-center gap-2.5">
                        <p className="text-[12.5px] text-rose-500 font-medium">{contentsError}</p>
                        <button
                          type="button"
                          onClick={() => void loadTopicContents(activeTopic, contentTab, true)}
                          className="h-8 px-3.5 rounded-[8px] sa-btn-cyan text-[12px] font-semibold cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    ) : contentTab === 'videos' || contentTab === 'DppVideos' ? (
                      filteredVideoContents.length === 0 ? (
                        <div className="rounded-[20px] bg-white dark:bg-[#121526] border border-dashed border-indigo-200 dark:border-white/15 py-16 px-6 text-center flex flex-col items-center gap-3">
                          <span className="w-16 h-16 rounded-2xl bg-sky-500/12 flex items-center justify-center">
                            <FileText className="w-8 h-8 text-sky-400" />
                          </span>
                          <p className="font-display text-[19px] font-extrabold text-slate-900 dark:text-white">
                            No {contentTab === 'DppVideos' ? 'DPP Videos' : 'Videos'} Yet
                          </p>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3">
                          {filteredVideoContents.map((item, idx) => {
                            const lecId = item._id || item.videoDetails?._id || `lec_${idx}`;
                            const title = item.videoDetails?.name || item.topic || `Lecture ${idx + 1}`;
                            const bannerSrc =
                              item.videoDetails?.image ||
                              item.teacherImage ||
                              activeBatch.photo ||
                              '';
                            const formattedDate = formatShortDate(item.date) || 'Recorded';
                            const durationStr = item.videoDetails?.duration || '';
                            const isDone = completedLectureSet.has(lecId);

                            return (
                              <motion.div
                                key={`${lecId}_${idx}`}
                                initial={{ opacity: 0, y: 10 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ type: 'spring', stiffness: 420, damping: 26, delay: Math.min(idx * 0.03, 0.25) }}
                                onPointerDown={() =>
                                  prewarmLectureOnIntent(item, contentTab === 'DppVideos')
                                }
                                onMouseEnter={() =>
                                  prewarmLectureOnIntent(item, contentTab === 'DppVideos')
                                }
                                className={`relative w-full rounded-[18px] p-3.5 flex items-center gap-3.5 text-left border transition-colors sa-cv-auto ${
                                  isDone
                                    ? 'bg-emerald-50/70 dark:bg-[#0d1f1d] border-emerald-400/50 dark:border-emerald-500/45'
                                    : 'bg-white dark:bg-[#121526] border-indigo-100 dark:border-white/[0.08]'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handlePlayLecture(item, contentTab === 'DppVideos')}
                                  className="relative w-[84px] h-[84px] sm:w-[96px] sm:h-[96px] rounded-[16px] overflow-hidden bg-slate-100 dark:bg-[#1b1f34] shrink-0 cursor-pointer"
                                >
                                  <SmartImage
                                    src={bannerSrc}
                                    alt={title}
                                    eager={idx < 4}
                                    variant="lecture"
                                    className="w-full h-full object-cover object-top"
                                  />
                                  <span className="absolute -bottom-0.5 -right-0.5 w-8 h-8 rounded-full bg-[#ef4444] border-2 border-white dark:border-[#121526] flex items-center justify-center shadow-md">
                                    <Play className="w-3.5 h-3.5 fill-white text-white ml-0.5" />
                                  </span>
                                </button>

                                <div className="min-w-0 flex-1 flex flex-col gap-1.5 pr-7">
                                  <p className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 truncate tabular-nums">
                                    Lecture · {formattedDate}
                                  </p>
                                  <button
                                    type="button"
                                    onClick={() => handlePlayLecture(item, contentTab === 'DppVideos')}
                                    className="text-left cursor-pointer"
                                  >
                                    <h3 className="font-display text-[15px] sm:text-[16px] font-extrabold text-slate-900 dark:text-white line-clamp-2 leading-snug">
                                      {title}
                                    </h3>
                                  </button>
                                  {durationStr && (
                                    <span className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                                      <Clock className="w-3.5 h-3.5 shrink-0" />
                                      <span>{durationStr}</span>
                                    </span>
                                  )}
                                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                                    <button
                                      type="button"
                                      onClick={() => handlePlayLecture(item, contentTab === 'DppVideos')}
                                      className="sa-bouncy-press h-9 px-3.5 rounded-[11px] bg-slate-100 dark:bg-[#1e233a] hover:bg-slate-200 dark:hover:bg-[#272e4a] border border-slate-200 dark:border-white/[0.1] text-slate-900 dark:text-white text-[12.5px] font-bold inline-flex items-center gap-2 cursor-pointer"
                                    >
                                      <span className="w-5 h-5 rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-950 flex items-center justify-center">
                                        <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                                      </span>
                                      <span>Watch</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        hapticTap();
                                        setLectureNotesModal({
                                          title,
                                          attachments: getAttachmentsForLecture(item, lecId),
                                        });
                                      }}
                                      className="sa-bouncy-press h-9 px-3 rounded-[11px] bg-slate-100 dark:bg-[#1a1f34] hover:bg-slate-200 dark:hover:bg-[#242b47] border border-slate-200 dark:border-white/[0.08] text-slate-800 dark:text-slate-100 text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                                    >
                                      <Paperclip className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300 shrink-0" />
                                      <span>Notes &amp; more</span>
                                    </button>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    hapticTap();
                                    toggleCompletedLecture(lecId, !isDone, title);
                                  }}
                                  aria-label={isDone ? 'Mark incomplete' : 'Mark lecture complete'}
                                  className={`sa-bouncy-press absolute top-3.5 right-3.5 w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer shrink-0 transition-colors ${
                                    isDone
                                      ? 'bg-emerald-500 border-emerald-500 text-white shadow-sm'
                                      : 'border-slate-300 dark:border-white/20 text-slate-400 dark:text-slate-400 hover:border-emerald-400'
                                  }`}
                                >
                                  <Check className="w-4 h-4 stroke-[2.8]" />
                                </button>
                              </motion.div>
                            );
                          })}
                        </div>
                      )
                    ) : contentTab === 'exercises' ? (
                      contents.length === 0 ? (
                        <div className="sr-surface rounded-[10px] p-8 text-center flex flex-col items-center gap-2">
                          <ListChecks className="w-7 h-7 text-slate-400" />
                          <p className="text-[12.5px] font-medium text-slate-500 dark:text-slate-400">
                            No DPP Quizzes uploaded in this chapter yet.
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                          {contents
                            .filter((it) => {
                              const q = contentFilter.trim().toLowerCase();
                              if (!q) return true;
                              const label = `${it.topic || ''} ${it.exerciseIds?.[0]?.title || ''}`.toLowerCase();
                              return label.includes(q);
                            })
                            .map((item, idx) => {
                              const firstEx = item.exerciseIds?.[0];
                              const exerciseId =
                                firstEx?.content?.[0]?.exerciseId ||
                                firstEx?._id ||
                                item.exerciseDetails?._id ||
                                item._id;
                              const quizTitle =
                                firstEx?.title ||
                                item.topic ||
                                `DPP Quiz ${idx + 1}`;
                              const totalQ =
                                item.exerciseDetails?.totalQuestions ||
                                firstEx?.questionsCount ||
                                10;
                              const totalMarks =
                                item.exerciseDetails?.totalMarks ||
                                totalQ * 4;
                              const maxDuration =
                                item.exerciseDetails?.maxDuration ||
                                Math.max(10, totalQ * 2);

                              return (
                                <button
                                  key={`${exerciseId || item._id}_${idx}`}
                                  type="button"
                                  onClick={() => {
                                    hapticBounce();
                                    if (!requireValidAccessKey()) return;
                                    setActiveQuiz({
                                      testId: exerciseId,
                                      title: quizTitle,
                                      batchId: activeBatch.batch_id,
                                      subjectSlug: activeSubject.slug,
                                      topicSlug: activeTopic.slug,
                                      batchScheduleId: item._id,
                                      testSource: 'BATCH_QUIZ',
                                      totalQuestions: totalQ,
                                      totalMarks,
                                      maxDuration,
                                    });
                                  }}
                                  className="rounded-[11px] sr-card sa-card-interactive p-3 text-left flex items-center gap-2.5 cursor-pointer"
                                >
                                  <span className="w-9 h-9 rounded-[8px] sa-bevel-tile flex items-center justify-center shrink-0">
                                    <ListChecks className="w-4.5 h-4.5" />
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <h3 className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white leading-snug line-clamp-2">
                                      {quizTitle}
                                    </h3>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                                      {totalQ} Questions · {maxDuration} Min
                                    </p>
                                  </div>
                                </button>
                              );
                            })}
                        </div>
                      )
                    ) : filteredAttachments.length === 0 ? (
                      <div className="rounded-[20px] bg-white dark:bg-[#121526] border border-dashed border-indigo-200 dark:border-white/15 py-16 px-6 text-center flex flex-col items-center gap-3">
                        <span className="w-16 h-16 rounded-2xl bg-sky-500/12 flex items-center justify-center">
                          <FileText className="w-8 h-8 text-sky-400" />
                        </span>
                        <p className="font-display text-[19px] font-extrabold text-slate-900 dark:text-white">
                          No {contentTab === 'DppNotes' ? 'DPP PDFs' : 'Notes'} Yet
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {filteredAttachments.map((att, idx) => {
                          const isLocked = Boolean(att.unavailable || (!att.url && !att.scheduleId));
                          const noteKey = att.scheduleId ? `${att.scheduleId}::${att.title}` : att.url;
                          const isResolving = Boolean(resolvingNoteKey && resolvingNoteKey === noteKey);
                          const isDpp = contentTab === 'DppNotes';

                          return (
                            <motion.article
                              key={`${att.url || att.scheduleId || att.title}_${idx}`}
                              initial={{ opacity: 0, y: 10 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ type: 'spring', stiffness: 420, damping: 26, delay: Math.min(idx * 0.03, 0.25) }}
                              className="rounded-[18px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] p-4 flex items-center gap-4"
                            >
                              <span
                                className={`w-[72px] h-[72px] rounded-[18px] flex items-center justify-center shrink-0 ${
                                  isDpp ? 'bg-[#fef3c7]' : 'bg-[#dbeafe]'
                                }`}
                              >
                                <FileText className={`w-8 h-8 ${isDpp ? 'text-[#d97706]' : 'text-[#2563eb]'}`} />
                              </span>

                              <div className="min-w-0 flex-1 flex flex-col gap-2">
                                <button
                                  type="button"
                                  disabled={isResolving || isLocked}
                                  onClick={() => void handleOpenAttachment(att)}
                                  className="text-left cursor-pointer disabled:opacity-50"
                                >
                                  <p
                                    className={`text-[11px] font-bold tracking-[0.08em] uppercase ${
                                      isDpp ? 'text-amber-500' : 'text-sky-400'
                                    }`}
                                  >
                                    {isDpp ? 'DPP PDF' : 'NOTES'} · {att.noteLabel || 'PDF'}
                                  </p>
                                  <h3 className="font-display text-[15px] sm:text-[16px] font-extrabold text-slate-900 dark:text-white line-clamp-2 leading-snug mt-0.5">
                                    {att.title}
                                  </h3>
                                </button>

                                <div className="flex items-center gap-2 pt-0.5">
                                  <button
                                    type="button"
                                    disabled={isResolving || isLocked}
                                    onClick={() => void handleOpenAttachment(att)}
                                    className="sa-bouncy-press h-9 px-3.5 rounded-[11px] bg-slate-100 dark:bg-[#1a1f34] border border-slate-200 dark:border-white/[0.1] text-slate-900 dark:text-white text-[12.5px] font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-40"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>{isResolving ? 'Opening...' : isDpp ? 'View DPP PDF' : 'View Note'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isResolving || isLocked}
                                    onClick={() => void handleDownloadAttachment(att)}
                                    aria-label="Download PDF"
                                    className="sa-bouncy-press w-9 h-9 rounded-[11px] bg-slate-100 dark:bg-[#1a1f34] border border-slate-200 dark:border-white/[0.1] text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer disabled:opacity-40"
                                  >
                                    <Download className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isResolving || isLocked}
                                    onClick={() => void handleSendNoteOnTelegram(att)}
                                    aria-label="Get on Telegram"
                                    className="sa-bouncy-press w-9 h-9 rounded-[11px] bg-[#0ea5e9]/15 border border-[#0ea5e9]/30 text-[#0ea5e9] flex items-center justify-center cursor-pointer disabled:opacity-40"
                                  >
                                    <TelegramPlaneIcon className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>
                            </motion.article>
                          );
                        })}
                      </div>
                    )}

                    <StudyAceFooterCard
                      siteName={siteConfig.siteName || 'Study Ace'}
                      logoUrl={siteConfig.logoUrl}
                    />
                  </div>
                ) : /* VIEW 2: SUBJECT CHAPTERS LIST */
                activeBatch && activeSubject ? (
                  <div className="sr-card rounded-[12px] p-3 sm:p-3.5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setActiveSubject(null);
                          setClassesTab('subjects');
                        }}
                        className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                        <span>Back to Batch</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          void openSubject(activeSubject, true);
                        }}
                        disabled={loadingTopics}
                        className="h-7.5 px-2.5 rounded-[8px] sa-bevel-btn text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingTopics ? 'animate-spin text-[#0ea5e9]' : ''}`} />
                        <span>Sync</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2 pt-0.5">
                      <BookOpen className="w-4.5 h-4.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                      <h2 className="font-display text-[17px] sm:text-[18.5px] font-bold text-slate-900 dark:text-white tracking-tight leading-snug truncate">
                        {activeSubject.subject}
                      </h2>
                    </div>

                    {!loadingTopics && topicCategoryCounts.chapters > 0 && topicCategoryCounts.materials > 0 && (
                      <div className="bg-slate-200/75 dark:bg-[#0d192d]/75 backdrop-blur-md border border-white/70 dark:border-sky-300/15 rounded-[9px] p-1 flex items-center gap-1 overflow-x-auto no-scrollbar">
                        {(
                          [
                            { id: 'all', label: `All (${topicCategoryCounts.total})` },
                            { id: 'chapter', label: `Chapters (${topicCategoryCounts.chapters})` },
                            { id: 'material', label: `Sheets & PDFs (${topicCategoryCounts.materials})` },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setTopicCategoryFilter(tab.id);
                              setVisibleTopicsCount(12);
                            }}
                            className={`h-7.5 px-3 rounded-[7px] text-[12px] font-semibold shrink-0 cursor-pointer transition-all ${
                              topicCategoryFilter === tab.id
                                ? 'sa-btn-cyan'
                                : 'text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    )}

                    {topics.length > 6 && (
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={topicFilter}
                          onChange={(e) => setTopicFilter(e.target.value)}
                          placeholder="Search chapters..."
                          className="w-full h-[36px] pl-9 pr-8 rounded-[9px] sr-surface focus:border-[#0ea5e9] text-[12.5px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none"
                        />
                        {topicFilter && (
                          <button
                            type="button"
                            onClick={() => setTopicFilter('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}

                    {loadingTopics ? (
                      <BouncyContentLoader compact />
                    ) : topicsError ? (
                      <div className="sr-surface rounded-[10px] p-5 text-center flex flex-col items-center gap-2.5">
                        <p className="text-[12.5px] text-rose-500 font-medium">{topicsError}</p>
                        <button
                          type="button"
                          onClick={() => void openSubject(activeSubject, true)}
                          className="h-8 px-3.5 rounded-[8px] sa-btn-cyan text-[12px] font-semibold cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    ) : filteredTopics.length === 0 ? (
                      <div className="sr-surface rounded-[10px] p-8 text-center text-[13px] text-slate-500 dark:text-slate-400">
                        No chapters found.
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2.5">
                        {displayedTopics.map((topic, idx) => {
                          const lecCount = topic.lectureVideos ?? topic.videos ?? 0;
                          const notesCount = topic.notes ?? 0;
                          const dppCount = (topic.DppNotes ?? 0) + (topic.DppVideos ?? 0);
                          const quizCount = topic.exercises ?? 0;
                          const prog = activeBatch && activeSubject
                            ? computeChapterCompletionPct(
                                chapterRegistry,
                                completedLectureSet,
                                activeBatch.batch_id,
                                activeSubject.slug,
                                [topic.slug, topic._id],
                                lecCount,
                              )
                            : { pct: 0, doneCount: 0, totalCount: lecCount };
                          const badgeColors = [
                            'bg-gradient-to-br from-[#3b82f6] to-[#2563eb]',
                            'bg-gradient-to-br from-[#f97316] to-[#ea580c]',
                            'bg-gradient-to-br from-[#14b8a6] to-[#0d9488]',
                            'bg-gradient-to-br from-[#ec4899] to-[#db2777]',
                            'bg-gradient-to-br from-[#8b5cf6] to-[#635bff]',
                          ];

                          return (
                            <motion.button
                              key={`${topic._id || topic.slug}_${idx}`}
                              type="button"
                              whileTap={{ scale: 0.97 }}
                              transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                              onPointerDown={() => {
                                preloadVideoPlayerChunk();
                                if (activeBatch && activeSubject && topic.slug) {
                                  const qs = new URLSearchParams({
                                    batchId: activeBatch.batch_id,
                                    subjectSlug: (activeSubject.slug || activeSubject._id || '').trim(),
                                    all: '1',
                                    contentType: 'videos',
                                    tag: topic.slug,
                                  });
                                  prefetchApiJson(`/api/vidcloud/contents?${qs.toString()}`);
                                }
                              }}
                              onClick={() => openTopic(topic)}
                              className="w-full rounded-[16px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] hover:border-[#635bff]/45 p-3.5 flex items-center gap-3.5 text-left cursor-pointer sa-cv-auto transition-colors"
                            >
                              <span className={`w-12 h-12 rounded-[14px] ${badgeColors[idx % badgeColors.length]} text-white font-display text-[17px] font-extrabold flex items-center justify-center shrink-0 tabular-nums shadow-sm`}>
                                {String(idx + 1).padStart(2, '0')}
                              </span>

                              <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                                <h3 className="font-display text-[14.5px] sm:text-[15.5px] font-extrabold text-slate-900 dark:text-white leading-snug line-clamp-2">
                                  {topic.name}
                                </h3>

                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] font-semibold tabular-nums">
                                  <span className="text-sky-500">{lecCount} Videos</span>
                                  <span className="text-emerald-500">{notesCount} Notes</span>
                                  <span className="text-amber-500">{quizCount + dppCount} Exercises</span>
                                </div>

                                {prog.pct > 0 && (
                                  <div className="mt-0.5 flex items-center gap-2">
                                    <div className="h-1.5 flex-1 rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden">
                                      <div
                                        className="h-full rounded-full bg-gradient-to-r from-[#635bff] to-[#22d3ee]"
                                        style={{ width: `${prog.pct}%` }}
                                      />
                                    </div>
                                    <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                                      {prog.pct}%
                                    </span>
                                  </div>
                                )}
                              </div>

                              <span className="w-8 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0">
                                <ArrowRight className="w-4 h-4" />
                              </span>
                            </motion.button>
                          );
                        })}
                      </div>
                    )}

                    {!loadingTopics &&
                      !topicsError &&
                      !topicFilter.trim() &&
                      (displayedTopics.length < filteredTopics.length || loadingMoreTopics || moreTopicsNextPage !== null) &&
                      activeSubject &&
                      activeBatch && (
                        <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                          {loadingMoreTopics ? (
                            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-[8px] sr-surface text-[12px] font-medium text-slate-500">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0ea5e9]" />
                              <span>Loading more chapters...</span>
                            </div>
                          ) : displayedTopics.length < filteredTopics.length ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  hapticTap();
                                  setVisibleTopicsCount((c) => c + 12);
                                }}
                                className="h-8 px-3.5 rounded-[8px] sa-btn-cyan text-[12px] font-semibold cursor-pointer inline-flex items-center gap-1.5"
                              >
                                <span>
                                  Load More (+{filteredTopics.length - displayedTopics.length})
                                </span>
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                              {filteredTopics.length - displayedTopics.length > 12 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    hapticTap();
                                    setVisibleTopicsCount(filteredTopics.length);
                                  }}
                                  className="h-8 px-3.5 rounded-[8px] sa-bevel-btn text-[12px] font-semibold cursor-pointer"
                                >
                                  Show All ({filteredTopics.length})
                                </button>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                const nextP = moreTopicsNextPage || 2;
                                const slug = (activeSubject.slug || activeSubject._id || '').trim();
                                const key = `${activeBatch.batch_id}::${slug}`;
                                setLoadingMoreTopics(true);
                                const qs = new URLSearchParams({
                                  batchId: activeBatch.batch_id,
                                  subjectSlug: slug,
                                  all: '1',
                                  startPage: String(nextP),
                                  v: '2',
                                });
                                void fetchApiJson<{
                                  success?: boolean;
                                  data?: VidCloudTopic[];
                                  meta?: { allPages?: boolean; nextPage?: number };
                                }>(`/api/vidcloud/topics?${qs.toString()}`)
                                  .then(({ ok, data: rJson }) => {
                                    if (ok && Array.isArray(rJson.data)) {
                                      setTopics((prev) => {
                                        const seen = new Set<string>();
                                        const merged = [...prev, ...rJson.data!].filter((t, i) => {
                                          const k = t._id || t.slug || String(i);
                                          if (seen.has(k)) return false;
                                          seen.add(k);
                                          return true;
                                        });
                                        if (rJson.meta?.allPages !== false) {
                                          topicsCache.set(key, merged);
                                        }
                                        return merged;
                                      });
                                      setVisibleTopicsCount((c) => c + 12);
                                      setMoreTopicsNextPage(
                                        rJson.meta?.allPages === false ? (rJson.meta?.nextPage || nextP + 1) : null,
                                      );
                                    }
                                  })
                                  .catch(() => {
                                    notifyStatus('error', 'Upstream busy — tap again in a second');
                                  })
                                  .finally(() => setLoadingMoreTopics(false));
                              }}
                              className="h-8 px-3.5 rounded-[8px] sa-btn-cyan text-[12px] font-semibold cursor-pointer inline-flex items-center gap-1.5"
                            >
                              <span>Load More Chapters</span>
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                    <StudyAceFooterCard
                      siteName={siteConfig.siteName || 'Study Ace'}
                      logoUrl={siteConfig.logoUrl}
                    />
                  </div>
                ) : /* VIEW 3: BATCH DETAIL */
                activeBatch ? (
                  <div className="flex flex-col gap-3">
                    {/* Hero Card + Tabs + Share / Announcement */}
                    <div className="sr-card rounded-[12px] p-3 sm:p-3.5 flex flex-col gap-3">
                      <div className="rounded-[10px] bg-gradient-to-r from-[#0284c7] via-[#0ea5e9] to-[#14b8a6] px-4 py-5 text-white shadow-md">
                        <h1 className="font-display text-[18px] sm:text-[20px] font-bold tracking-tight leading-snug">
                          {activeBatch.name}
                        </h1>
                      </div>

                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setClassesTab('description');
                          }}
                          className={`h-8 px-3 rounded-[8px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            classesTab === 'description'
                              ? 'bg-sky-50/95 text-[#0284c7] dark:bg-sky-500/20 dark:text-[#38bdf8] font-semibold'
                              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-sky-400/10'
                          }`}
                        >
                          <BookOpen className="w-3.5 h-3.5 text-[#0ea5e9] shrink-0" />
                          <span>Description</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setClassesTab('subjects');
                          }}
                          className={`h-8 px-3 rounded-[8px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            classesTab === 'subjects' || classesTab === 'live'
                              ? 'bg-sky-50/95 text-[#0284c7] dark:bg-sky-500/20 dark:text-[#38bdf8] font-semibold'
                              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-sky-400/10'
                          }`}
                        >
                          <GraduationCap className="w-3.5 h-3.5 text-[#14b8a6] shrink-0" />
                          <span>All Classes</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setClassesTab('test');
                            void loadBatchTests(activeBatch.batch_id);
                          }}
                          className={`h-8 px-3 rounded-[8px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            classesTab === 'test'
                              ? 'bg-sky-50/95 text-[#0284c7] dark:bg-sky-500/20 dark:text-[#38bdf8] font-semibold'
                              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-sky-400/10'
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          <span>Test Series</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void handleShareBatch(activeBatch)}
                          className="h-8 px-3 rounded-[8px] sa-bevel-btn text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Share Batch</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setNoticesModalOpen(true);
                          }}
                          className="h-8 px-3 rounded-[8px] sa-bevel-btn text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Bell className="w-3.5 h-3.5" />
                          <span>Announcement</span>
                        </button>
                      </div>
                    </div>

                    {classesTab === 'live' ? (
                      (() => {
                        const pwLiveItems: LivePortalItem[] = todaySchedule.map((ev, idx) => {
                          const { isLive, isEnded } = getScheduleLiveState(ev);
                          const startMs = ev.startTime ? Date.parse(ev.startTime) : NaN;
                          const dObj = Number.isFinite(startMs) ? new Date(startMs) : null;
                          return {
                            id: `${ev._id || 'ev'}_${idx}`,
                            title: ev.videoDetails?.name || ev.topic || 'Scheduled Class',
                            batchLabel: ev.subjectId?.name || activeBatch.name,
                            thumbnail: ev.videoDetails?.image || activeBatch.photo,
                            status: isLive ? 'live' : isEnded ? 'completed' : 'upcoming',
                            startTimeMs: Number.isFinite(startMs) ? startMs : undefined,
                            dateLabel: dObj
                              ? dObj.toLocaleDateString('en-GB', {
                                  day: '2-digit',
                                  month: 'short',
                                  year: 'numeric',
                                })
                              : undefined,
                            timeLabel: formatEventTime(ev.startTime) || undefined,
                            onAction: () => handlePlayScheduleEvent(ev),
                          };
                        });
                        return (
                          <StudyAceLivePortal
                            items={pwLiveItems}
                            loading={loadingSchedule}
                            siteName={siteConfig.siteName || 'Study Ace'}
                            logoUrl={siteConfig.logoUrl}
                            fallbackThumb={activeBatch.photo}
                          />
                        );
                      })()
                    ) : classesTab === 'description' ? (
                      <div className="sr-card rounded-[12px] p-3.5 sm:p-4 flex flex-col gap-3">
                        <div className="flex flex-col gap-0.5">
                          <h2 className="font-display text-[15.5px] font-bold text-slate-900 dark:text-white">
                            {activeBatch.name}
                          </h2>
                          {activeBatch.byName && (
                            <p className="text-[12px] text-slate-500 dark:text-slate-400">
                              {activeBatch.byName}
                            </p>
                          )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                          <div className="rounded-[9px] sr-surface p-2.5">
                            <p className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                              Language
                            </p>
                            <p className="text-[12.5px] font-bold text-slate-900 dark:text-white mt-0.5">
                              {activeBatch.language || 'Hinglish'}
                            </p>
                          </div>
                          <div className="rounded-[9px] sr-surface p-2.5">
                            <p className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                              Target Exam
                            </p>
                            <p className="text-[12.5px] font-bold text-slate-900 dark:text-white mt-0.5 truncate">
                              {[activeBatch.exam, activeBatch.class ? `Class ${activeBatch.class}` : null]
                                .filter(Boolean)
                                .join(' · ') || 'All Exams'}
                            </p>
                          </div>
                          <div className="rounded-[9px] sr-surface p-2.5 col-span-2 sm:col-span-1">
                            <p className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                              Starts On
                            </p>
                            <p className="text-[12.5px] font-bold text-[#0284c7] dark:text-[#38bdf8] mt-0.5">
                              {formatShortDate(activeBatch.start_date) || 'Active Now'}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col gap-1 text-[12.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
                          <p className="font-semibold text-slate-900 dark:text-white">
                            Batch Highlights
                          </p>
                          <p>
                            Complete syllabus coverage organized subject-wise and chapter-wise with structured HD video lectures, class notes PDFs, daily practice sheets, and DPP quizzes.
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setClassesTab('subjects');
                          }}
                          className="h-9 px-4 rounded-[9px] sa-btn-cyan text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <span>View All Classes</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : classesTab === 'test' ? (
                      <div className="sr-card rounded-[12px] p-3 sm:p-3.5 flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="font-display text-[15.5px] font-bold text-slate-900 dark:text-white">
                            Test Series
                          </h2>
                          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                            {batchTests.length} Tests
                          </span>
                        </div>

                        {loadingBatchTests ? (
                          <NotesSkeletonGrid count={4} />
                        ) : batchTests.length === 0 ? (
                          <div className="sr-surface rounded-[10px] p-8 text-center flex flex-col items-center gap-2">
                            <ClipboardCheck className="w-7 h-7 text-slate-400" />
                            <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
                              No tests listed in this batch yet. Open any chapter&apos;s DPP Quiz tab for chapter quizzes.
                            </p>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                            {batchTests.map((t, idx) => {
                              const totalQ = t.totalQuestions || 30;
                              const totalMarks = t.totalMarks || totalQ * 4;
                              const maxDuration = t.maxDuration || 60;
                              return (
                                <button
                                  key={`${t._id}_${idx}`}
                                  type="button"
                                  onClick={() => {
                                    hapticBounce();
                                    if (!requireValidAccessKey()) return;
                                    setActiveQuiz({
                                      testId: t._id,
                                      title: t.name,
                                      batchId: activeBatch.batch_id,
                                      testSource: 'BATCH_TEST_SERIES',
                                      totalQuestions: totalQ,
                                      totalMarks,
                                      maxDuration,
                                    });
                                  }}
                                  className="rounded-[11px] sr-card sa-card-interactive p-3 text-left flex items-center gap-2.5 cursor-pointer"
                                >
                                  <span className="w-9 h-9 rounded-[8px] sa-bevel-tile flex items-center justify-center shrink-0">
                                    <ClipboardCheck className="w-4.5 h-4.5" />
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <h3 className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white leading-snug line-clamp-2">
                                      {t.name}
                                    </h3>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                                      {totalQ} Questions · {maxDuration} Min
                                    </p>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {/* Live Classes Section (Non-Zoomed Teacher Portraits + Compact) */}
                        {todaySchedule.length > 0 && (
                          <div className="sr-card rounded-[12px] p-3 sm:p-3.5 flex flex-col gap-3">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="w-7 h-7 rounded-[7px] sa-bevel-tile flex items-center justify-center shrink-0">
                                  <Tv className="w-3.5 h-3.5" />
                                </span>
                                <h2 className="font-display text-[15.5px] font-bold text-slate-900 dark:text-white">
                                  Live Classes
                                </h2>
                              </div>
                              <button
                                type="button"
                                onClick={() => setClassesTab('live')}
                                className="text-[11.5px] font-medium text-[#0284c7] dark:text-[#38bdf8] hover:underline cursor-pointer"
                              >
                                {todaySchedule.length} Classes Scheduled
                              </button>
                            </div>

                            <div className="flex items-stretch gap-2.5 overflow-x-auto pb-1">
                              {todaySchedule.map((ev, idx) => {
                                const { isLive, isEnded } = getScheduleLiveState(ev);
                                const teacherName =
                                  ev.teacherName ||
                                  ev.videoDetails?.name ||
                                  ev.topic ||
                                  'Faculty';
                                const teacherImg =
                                  ev.teacherImage ||
                                  ev.videoDetails?.image ||
                                  activeBatch.photo ||
                                  '';
                                const timeLabel = formatEventTime(ev.startTime);

                                return (
                                  <button
                                    key={`${ev._id || 'live'}_${idx}`}
                                    type="button"
                                    onClick={() => handlePlayScheduleEvent(ev)}
                                    className="w-[178px] sm:w-[194px] shrink-0 rounded-[11px] sr-card sa-card-interactive p-2 flex flex-col gap-2 text-left cursor-pointer"
                                  >
                                    <div className="relative rounded-[7px] overflow-hidden bg-slate-100/80 dark:bg-[#081224]/75">
                                      <div className="aspect-[16/9] w-full overflow-hidden flex items-center justify-center">
                                        <SmartImage
                                          src={teacherImg}
                                          alt={teacherName}
                                          variant="lecture"
                                          className="w-full h-full object-contain object-bottom"
                                        />
                                      </div>
                                      <div className="bg-slate-900/90 dark:bg-sky-950/90 backdrop-blur-md text-white px-2 py-1 text-center text-[11.5px] font-semibold truncate">
                                        {teacherName}
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-1.5 px-0.5">
                                      <span
                                        className={`px-2 py-0.5 rounded-[4px] text-[9.5px] font-bold uppercase tracking-wide ${
                                          isLive
                                            ? 'bg-rose-500 text-white'
                                            : isEnded
                                              ? 'bg-emerald-500 text-white'
                                              : 'bg-[#0284c7] text-white'
                                        }`}
                                      >
                                        {isLive ? 'LIVE' : isEnded ? 'DONE' : 'UPCOMING'}
                                      </span>
                                      <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                                        <Clock className="w-3 h-3" />
                                        <span>{timeLabel}</span>
                                      </span>
                                    </div>

                                    <div className="border-t border-slate-200/70 dark:border-sky-300/14 pt-1.5 text-center">
                                      <p className="text-[12px] font-semibold text-slate-900 dark:text-white truncate">
                                        {ev.subjectId?.name || ev.topic || 'Scheduled Class'}
                                      </p>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Subjects Section (Exact Match All Classes Screenshot 14:48) */}
                        <div className="flex flex-col gap-3">
                          {loadingBatchDetail ? (
                            <BouncyContentLoader compact />
                          ) : batchDetailError ? (
                            <div className="sr-surface rounded-[14px] p-5 text-center flex flex-col items-center gap-2.5">
                              <p className="text-[12.5px] text-rose-500 font-medium">{batchDetailError}</p>
                              <button
                                type="button"
                                onClick={() => void openBatch(activeBatch, true)}
                                className="h-9 px-4 rounded-xl sa-btn-cyan text-[12.5px] font-bold cursor-pointer"
                              >
                                Retry
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-3">
                              {(activeBatchDetails?.subjects || []).map((subject, idx) => {
                                const accentBars = [
                                  'bg-[#635bff]',
                                  'bg-[#f97316]',
                                  'bg-[#14b8a6]',
                                  'bg-[#8b5cf6]',
                                  'bg-[#3b82f6]',
                                ];
                                return (
                                  <motion.button
                                    key={`${subject._id || subject.slug}_${idx}`}
                                    type="button"
                                    whileTap={{ scale: 0.97 }}
                                    transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                                    onPointerDown={() => {
                                      preloadVideoPlayerChunk();
                                      const subSlug = (subject.slug || subject._id || '').trim();
                                      if (activeBatch && subSlug) {
                                        const qs = new URLSearchParams({
                                          batchId: activeBatch.batch_id,
                                          subjectSlug: subSlug,
                                          all: '1',
                                          v: '2',
                                        });
                                        prefetchApiJson(`/api/vidcloud/topics?${qs.toString()}`);
                                      }
                                    }}
                                    onClick={() => void openSubject(subject)}
                                    className="relative w-full rounded-[18px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] hover:border-[#635bff]/45 px-4 py-3.5 flex items-center gap-4 text-left cursor-pointer sa-cv-auto overflow-hidden transition-colors"
                                  >
                                    <span className={`absolute left-0 top-1/2 -translate-y-1/2 w-[3.5px] h-7 rounded-r-full ${accentBars[idx % accentBars.length]}`} />
                                    <StudyAceSubjectIcon name={subject.subject} className="w-[46px] h-[46px] rounded-[14px]" />
                                    <div className="min-w-0 flex-1">
                                      <h3 className="font-display text-[15.5px] sm:text-[16.5px] font-extrabold text-slate-900 dark:text-white leading-snug truncate">
                                        {subject.subject}
                                      </h3>
                                    </div>
                                    <span className="w-8 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0">
                                      <ChevronRight className="w-4 h-4" />
                                    </span>
                                  </motion.button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </>
                    )}

                    <StudyAceFooterCard
                      siteName={siteConfig.siteName || 'Study Ace'}
                      logoUrl={siteConfig.logoUrl}
                    />
                  </div>
                ) : /* ===================================================================== */
                /* VIEW 3.4: DIGITAL BOOKS & NCERT LIBRARY (/books)                       */
                /* ===================================================================== */
                section === 'books' ? (
                  <Suspense fallback={<BatchSkeletonGrid count={6} />}>
                    <BooksLibraryView
                      siteName={siteConfig.siteName || 'STUDYACE'}
                      logoUrl={siteConfig.logoUrl}
                      theme={theme}
                      onOpenPdfUrl={(pdfTitle, pdfUrl, pdfSubtitle, offlineBlob, offlineId) => {
                        setPdfViewerSource({
                          title: pdfTitle,
                          subtitle: pdfSubtitle || 'Digital Book PDF',
                          url: pdfUrl,
                          offlineBlob: offlineBlob || undefined,
                          offlineId: offlineId || undefined,
                          initialMode: 'offline',
                        });
                      }}
                      onOpenOfflineHtml={openOfflineHtmlBlob}
                      onOpenDownloads={() => {
                        navigateHome('downloads');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      onNotify={notifyStatus}
                    />
                  </Suspense>
                ) : /* ===================================================================== */
                /* VIEW 3.5: ALL TESTS & PDFS (/alltests — vstest.ai.studio catalog)      */
                /* ===================================================================== */
                section === 'alltests' ? (
                  <Suspense fallback={<BatchSkeletonGrid count={6} />}>
                    <AllTestsView
                      siteName={siteConfig.siteName || 'STUDYACE'}
                      logoUrl={siteConfig.logoUrl}
                      theme={theme}
                      onOpenPdfUrl={(pdfTitle, pdfUrl, pdfSubtitle) => {
                        setPdfViewerSource({
                          title: pdfTitle,
                          subtitle: pdfSubtitle || 'Test Series PDF',
                          url: pdfUrl,
                          initialMode: 'offline',
                        });
                      }}
                      onNotify={notifyStatus}
                    />
                  </Suspense>
                ) : /* ===================================================================== */
                /* VIEW 4: OFFLINE DOWNLOADS VAULT                                        */
                /* ===================================================================== */
                section === 'downloads' ? (
                  <StudyAceDownloadsView
                    offlineBooks={offlineBooks}
                    offlineDownloads={offlineDownloads}
                    offlineNotesOnly={offlineNotesOnly}
                    offlineStorageStats={offlineStorageStats}
                    activeBookDownloads={activeBookDownloads}
                    activeBgDownloads={activeBgDownloads}
                    loadingDownloads={loadingDownloads}
                    quotaAlertMessage={quotaAlertMessage}
                    onDismissQuotaAlert={() => setQuotaAlertMessage(null)}
                    onBack={() => navigateHome('my-batches', 'hub')}
                    onBrowseBooks={() => {
                      hapticTap();
                      navigateHome('books');
                    }}
                    onPlayOfflineLecture={(item) => void handlePlayOfflineLecture(item)}
                    onDeleteOfflineLecture={(id) => void handleDeleteOfflineLecture(id)}
                    onOpenOfflinePdf={(item, mode) => void handleOpenOfflinePdf(item, mode)}
                    onDeleteOfflinePdf={(id) => void handleDeleteOfflinePdf(id)}
                    onRetryBookDownload={retryBookDownload}
                    onCancelBookDownload={cancelBookDownload}
                    onDismissBookDownload={dismissBookDownload}
                    onRetryBgDownload={(id) => backgroundDownloadManager.retryDownload(id)}
                    onCancelBgDownload={(id) => backgroundDownloadManager.cancelDownload(id)}
                  />
                ) : section === 'leaderboard' ? (
                  <StudyAceLeaderboardView
                    currentUsername={userProfile.username}
                    onBack={() => navigateHome('my-batches', 'hub')}
                    onExploreBatches={() => navigateHome('batches')}
                  />
                ) : section === 'profile' ? (
                  <StudyAceProfileView
                    profile={userProfile}
                    completedCount={completedLectureIds.length}
                    enrolledCount={enrolledBatches.length}
                    watchHistory={watchHistory}
                    themePreference={themePreference}
                    onSelectTheme={handleSelectThemePreference}
                    onSaveName={handleSaveProfileName}
                    onSaveAvatar={handleSaveProfileAvatar}
                    onOpenHistory={() => navigateHome('my-batches', 'history')}
                    onOpenBooks={() => navigateHome('books')}
                    onOpenBatches={() => navigateHome('batches')}
                    onOpenFullProfile={() => {
                      setProfileModalTab('profile');
                      setProfileModalOpen(true);
                    }}
                  />
                ) : /* ===================================================================== */
                /* VIEW 5: WATCH HISTORY VIEW                                             */
                /* ===================================================================== */
                section === 'my-batches' && studySubView === 'history' ? (
                  <div className="sr-card rounded-[12px] p-3.5 flex flex-col gap-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h1 className="font-display text-[18px] font-bold text-slate-900 dark:text-white tracking-tight">
                          Watch History
                        </h1>
                        <p className="text-[12px] text-slate-500 dark:text-slate-400">
                          Last 7 days • continue where you left off
                        </p>
                      </div>
                      {watchHistory.length > 0 && (
                        <button
                          type="button"
                          onClick={clearWatchHistory}
                          className="h-7.5 px-2.5 rounded-[8px] border border-rose-500/30 bg-rose-500/10 text-rose-500 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Clear</span>
                        </button>
                      )}
                    </div>

                    {watchHistory.length === 0 ? (
                      <div className="rounded-[11px] sr-surface py-8 px-4 text-center flex flex-col items-center gap-2">
                        <History className="w-6 h-6 text-slate-400" />
                        <p className="text-[13px] text-slate-600 dark:text-slate-300 font-medium">
                          Lectures you watch will show up here
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                        {watchHistory.map((entry) => (
                          <div
                            key={entry.id}
                            className="rounded-[11px] sr-card sa-card-interactive overflow-hidden relative flex flex-col"
                          >
                            <button
                              type="button"
                              onClick={() => void handlePlayHistoryItem(entry)}
                              className="w-full text-left cursor-pointer flex flex-col flex-1"
                            >
                              <div className="w-full aspect-video bg-slate-100/75 dark:bg-[#071122]/70 relative flex items-center justify-center overflow-hidden">
                                {entry.poster ? (
                                  <SmartImage
                                    src={entry.poster}
                                    alt={entry.title}
                                    variant="lecture"
                                    className="w-full h-full object-contain object-center"
                                  />
                                ) : null}
                                <span className="absolute inset-0 flex items-center justify-center bg-slate-950/20">
                                  <span className="w-9 h-9 rounded-full border-2 border-white/85 bg-sky-500/25 backdrop-blur-sm text-white flex items-center justify-center">
                                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                  </span>
                                </span>
                              </div>
                              <div className="p-2.5 border-t border-slate-200/60 dark:border-sky-300/12">
                                <p className="font-display text-[13px] font-bold text-slate-900 dark:text-white line-clamp-2 leading-snug">
                                  {entry.title}
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                  {entry.subtitle}
                                </p>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeWatchHistoryItem(entry.id);
                              }}
                              aria-label="Remove from history"
                              className="absolute top-1.5 right-1.5 w-6.5 h-6.5 rounded-full bg-slate-950/75 backdrop-blur-sm text-white flex items-center justify-center cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : /* ===================================================================== */
                  /* VIEW 6: STUDY HUB / BATCHES / MY BATCHES (Exact Screenshot Layout)    */
                  /* ===================================================================== */
                  section === 'my-batches' && studySubView === 'hub' ? (
                  <div className="flex flex-col gap-4">
                    {loadingEnrolled && !activeStudyBatch ? (
                      <StudyHubSkeleton />
                    ) : (
                      <StudyAceHomeDashboard
                        displayName={userProfile.displayName || 'Student'}
                        siteKeyEnabled={Boolean(siteConfig.keySystemEnabled)}
                        hasActiveKeySession={hasActiveKeySession}
                        keyLiveCountdown={keyLiveCountdown || ''}
                        onOpenKeyGate={() => setKeyGateOpen(true)}
                        enrolledBatches={enrolledBatches}
                        allBatches={batches}
                        activeStudyBatch={activeStudyBatch}
                        onSelectStudyBatch={(batchId) => {
                          setSelectedStudyBatchId(batchId);
                          try {
                            window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, batchId);
                          } catch {
                            // ignore
                          }
                        }}
                        onOpenBatch={(batch) => void openBatch(batch)}
                        onExploreBatches={() => navigateHome('batches')}
                        onOpenNextToppers={() => handleLaunchPlatform('nexttopper')}
                        onOpenAllTests={() => navigateHome('alltests')}
                        onOpenNotes={() => navigateHome('books')}
                        onOpenDownloads={() => {
                          void refreshOfflineDownloads();
                          navigateHome('downloads');
                        }}
                        onOpenDoubtSolver={() => {
                          setAiQuestionCtx(undefined);
                          setAiInitialPrompt(null);
                          setAiModalOpen(true);
                        }}
                        todaySchedule={todaySchedule}
                        showAllTodayClasses={showAllTodayClasses}
                        onToggleShowAllTodayClasses={() => setShowAllTodayClasses((v) => !v)}
                        onPlayScheduleEvent={handlePlayScheduleEvent}
                        getScheduleLiveState={getScheduleLiveState}
                        formatEventTime={formatEventTime}
                        watchHistory={watchHistory}
                        onPlayHistoryItem={(item) => void handlePlayHistoryItem(item)}
                        onRemoveHistoryItem={removeWatchHistoryItem}
                        onClearWatchHistory={clearWatchHistory}
                      />
                    )}

                    <StudyAceFooterCard
                      siteName={siteConfig.siteName || 'Study Ace'}
                      logoUrl={siteConfig.logoUrl}
                    />
                  </div>
                ) : (
                  /* ===================================================================== */
                  /* VIEW 6B: BATCHES & MY BATCHES                                          */
                  /* ===================================================================== */
                  <div className="sr-card rounded-[12px] p-3.5 flex flex-col gap-3.5">
                    <h1 className="font-display text-[19px] font-bold text-slate-900 dark:text-white tracking-tight">
                      {section === 'my-batches' ? 'My Batches' : 'Batches'}
                    </h1>

                    {section === 'batches' && (
                      <div className="flex flex-col gap-2">
                        <div className="rounded-[10px] sr-surface p-1 pl-3 flex items-center gap-2">
                          <Search className="w-4 h-4 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                          <input
                            ref={searchInputRef}
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void fetchBatches(1, false);
                            }}
                            placeholder="Search Your Batch"
                            className="flex-1 min-w-0 h-8 bg-transparent text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none"
                          />
                          {searchQuery && (
                            <button
                              type="button"
                              onClick={() => setSearchQuery('')}
                              aria-label="Clear search"
                              className="w-6.5 h-6.5 rounded-full text-slate-400 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              void fetchBatches(1, false);
                            }}
                            className="h-8 px-3.5 rounded-[8px] sa-btn-green text-[12.5px] font-semibold shrink-0 cursor-pointer"
                          >
                            Search
                          </button>
                        </div>

                        <div className="flex items-center justify-center gap-1.5 text-[12px] text-slate-500 dark:text-slate-400">
                          <span>Can&apos;t find your batch?</span>
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              searchInputRef.current?.focus();
                              if (searchQuery.trim()) {
                                void fetchBatches(1, false);
                              }
                            }}
                            className="font-semibold text-[#0284c7] dark:text-[#38bdf8] underline underline-offset-4 cursor-pointer inline-flex items-center gap-1"
                          >
                            <span>Try Deep Search</span>
                            <Sparkles className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}

                    {section === 'my-batches' ? (
                      loadingEnrolled ? (
                        <BatchSkeletonGrid count={4} />
                      ) : enrolledBatches.length === 0 ? (
                        <div className="rounded-[11px] sr-surface p-8 text-center flex flex-col items-center gap-2.5">
                          <span className="w-10 h-10 rounded-[9px] bg-sky-500/12 border border-sky-400/25 flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]">
                            <Bookmark className="w-5 h-5" />
                          </span>
                          <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                            No enrolled batches yet
                          </p>
                          <p className="text-[12.5px] text-slate-500 dark:text-slate-400 max-w-xs">
                            Tap Enroll Now on any batch card to save it here for instant access.
                          </p>
                          <button
                            type="button"
                            onClick={() => navigateHome('batches')}
                            className="mt-0.5 h-[36px] px-4 rounded-[9px] sa-btn-green text-[12.5px] font-semibold cursor-pointer"
                          >
                            Browse Batches
                          </button>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                          {enrolledBatches.map((batch, idx) => (
                            <article
                              key={`fav_${batch.batch_id}_${idx}`}
                              onPointerDown={() =>
                                prefetchApiJson(
                                  `/api/vidcloud/batch/${encodeURIComponent(batch.batch_id)}`,
                                )
                              }
                              className="rounded-[12px] sr-card sa-card-interactive p-3 flex flex-col gap-2.5 sa-cv-auto"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => void openBatch(batch)}
                                  className="text-left flex-1 min-w-0 cursor-pointer"
                                >
                                  <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white leading-snug line-clamp-2">
                                    {batch.name}
                                  </h3>
                                </button>
                                <span className="px-2 py-0.5 rounded-[5px] bg-amber-400 text-slate-950 text-[10.5px] font-bold shrink-0">
                                  New
                                </span>
                              </div>

                              <button
                                type="button"
                                onClick={() => void openBatch(batch)}
                                className="relative w-full aspect-[16/9] rounded-[9px] overflow-hidden bg-slate-100/75 dark:bg-[#071122]/75 block cursor-pointer"
                              >
                                <SmartImage
                                  src={batch.photo}
                                  alt={batch.name}
                                  eager={idx < 6}
                                  variant="batch"
                                  className="w-full h-full object-contain object-center"
                                />
                                <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-[5px] bg-emerald-500/95 backdrop-blur-sm text-white text-[10.5px] font-semibold">
                                  {batch.language || 'Hinglish'}
                                </span>
                              </button>

                              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                                <Users className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                                <span className="truncate">
                                  For {[batch.exam, batch.class].filter(Boolean).join(' ') || 'All'} Aspirants
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                                <Calendar className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">
                                  Starts on{' '}
                                  <strong className="text-slate-900 dark:text-white font-semibold">
                                    {formatShortDate(batch.start_date) || 'Active'}
                                  </strong>
                                  {batch.end_date ? ' | Ends on ' : ''}
                                  {batch.end_date && (
                                    <strong className="text-slate-900 dark:text-white font-semibold">
                                      {formatShortDate(batch.end_date)}
                                    </strong>
                                  )}
                                </span>
                              </div>

                              <div className="flex items-center gap-2">
                                <span className="text-[14px] font-extrabold text-emerald-500">₹ FREE</span>
                                <span className="text-[12px] text-slate-400 line-through tabular-nums">
                                  ₹{batch.amount && Number(batch.amount) > 0 ? batch.amount : '2199'}
                                </span>
                                <span className="ml-auto px-2 py-0.5 rounded-[5px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10.5px] font-semibold">
                                  100% Free
                                </span>
                              </div>

                              <div className="mt-auto pt-0.5 flex flex-col gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void openBatch(batch)}
                                  className="w-full h-[35px] rounded-[8px] sr-surface text-slate-900 dark:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <GraduationCap className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                                  <span>Study</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => toggleFavoriteBatch(batch)}
                                  className="w-full h-[35px] rounded-[8px] border border-emerald-500/40 bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Enrolled</span>
                                </button>
                              </div>
                            </article>
                          ))}
                        </div>
                      )
                    ) : loadingBatches ? (
                      <BatchSkeletonGrid count={6} />
                    ) : batchError ? (
                      <div className="rounded-[11px] sr-surface p-7 text-center flex flex-col items-center gap-2.5">
                        <p className="text-[13px] text-rose-500 font-medium">{batchError}</p>
                        <button
                          type="button"
                          onClick={() => void fetchBatches(1, false)}
                          className="h-[36px] px-4 rounded-[9px] sa-btn-cyan text-[12.5px] font-semibold cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    ) : visibleBatches.length === 0 ? (
                      <div className="rounded-[11px] sr-surface p-8 text-center flex flex-col items-center gap-2.5">
                        <span className="w-10 h-10 rounded-[9px] bg-sky-500/12 border border-sky-400/25 flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]">
                          <Search className="w-5 h-5" />
                        </span>
                        <p className="text-[13.5px] font-bold text-slate-800 dark:text-white">
                          No batches matched &ldquo;{searchQuery || batchCategoryChip}&rdquo;
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setBatchCategoryChip('All');
                          }}
                          className="mt-1 h-[34px] px-3.5 rounded-[8px] sr-surface text-slate-800 dark:text-white text-[12px] font-semibold cursor-pointer"
                        >
                          Reset Search
                        </button>
                      </div>
                    ) : (
                      <>
                        {searchQuery.trim() && (
                          <p className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 px-0.5 tabular-nums">
                            Showing {visibleBatches.length} of {filteredTotal || totalBatchesCount} results for &ldquo;{searchQuery.trim()}&rdquo;
                          </p>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                          {[...visibleBatches]
                            .filter((b) => {
                              if (searchQuery.trim()) return true;
                              if (deferredBannerIds[b.batch_id]) return false;
                              return true;
                            })
                            .sort((a, b) => {
                              const aHasPhoto = Boolean(a.photo && a.photo.trim().startsWith('http'));
                              const bHasPhoto = Boolean(b.photo && b.photo.trim().startsWith('http'));
                              if (aHasPhoto === bHasPhoto) return 0;
                              return aHasPhoto ? -1 : 1;
                            })
                            .map((batch, idx) => {
                              const isFav = enrolledIds.includes(batch.batch_id);
                              return (
                                <article
                                  key={`${batch.batch_id}_${idx}`}
                                  onPointerDown={() =>
                                    prefetchApiJson(
                                      `/api/vidcloud/batch/${encodeURIComponent(batch.batch_id)}`,
                                    )
                                  }
                                  onMouseEnter={() =>
                                    prefetchApiJson(
                                      `/api/vidcloud/batch/${encodeURIComponent(batch.batch_id)}`,
                                    )
                                  }
                                  className="rounded-[12px] sr-card sa-card-interactive p-3 flex flex-col gap-2.5 sa-cv-auto"
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void openBatch(batch)}
                                      className="text-left flex-1 min-w-0 cursor-pointer"
                                    >
                                      <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white leading-snug line-clamp-2">
                                        {batch.name}
                                      </h3>
                                    </button>
                                    <span className="px-2 py-0.5 rounded-[5px] bg-amber-400 text-slate-950 text-[10.5px] font-bold shrink-0">
                                      New
                                    </span>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => void openBatch(batch)}
                                    className="relative w-full aspect-[16/9] rounded-[9px] overflow-hidden bg-slate-100/75 dark:bg-[#071122]/75 block cursor-pointer"
                                  >
                                    <SmartImage
                                      src={batch.photo}
                                      alt={batch.name}
                                      eager={idx < 6}
                                      variant="batch"
                                      className="w-full h-full object-contain object-center"
                                    />
                                    <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-[5px] bg-emerald-500/95 backdrop-blur-sm text-white text-[10.5px] font-semibold">
                                      {batch.language || 'Hinglish'}
                                    </span>
                                  </button>

                                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                                    <Users className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                                    <span className="truncate">
                                      For {[batch.exam, batch.class].filter(Boolean).join(' ') || 'All'} Aspirants
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">
                                      Starts on{' '}
                                      <strong className="text-slate-900 dark:text-white font-semibold">
                                        {formatShortDate(batch.start_date) || 'Active'}
                                      </strong>
                                      {batch.end_date ? ' | Ends on ' : ''}
                                      {batch.end_date && (
                                        <strong className="text-slate-900 dark:text-white font-semibold">
                                          {formatShortDate(batch.end_date)}
                                        </strong>
                                      )}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <span className="text-[14px] font-extrabold text-emerald-500">₹ FREE</span>
                                    <span className="text-[12px] text-slate-400 line-through tabular-nums">
                                      ₹{batch.amount && Number(batch.amount) > 0 ? batch.amount : '2199'}
                                    </span>
                                    <span className="ml-auto px-2 py-0.5 rounded-[5px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10.5px] font-semibold">
                                      100% Free
                                    </span>
                                  </div>

                                  <div className="mt-auto pt-1 grid grid-cols-2 gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void openDetailsPreview(batch)}
                                      className="sa-bouncy-press h-[40px] rounded-[11px] bg-slate-100 dark:bg-[#191d32] hover:bg-slate-200 dark:hover:bg-[#232844] border border-slate-200 dark:border-white/[0.1] text-slate-900 dark:text-white text-[12.5px] font-extrabold uppercase tracking-wide inline-flex items-center justify-center cursor-pointer"
                                    >
                                      DETAILS
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => (isFav ? void openBatch(batch) : enrollInBatch(batch))}
                                      className={`sa-bouncy-press h-[40px] rounded-[11px] text-[12.5px] font-extrabold uppercase tracking-wide inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                                        isFav
                                          ? 'border border-emerald-500/45 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                          : 'bg-gradient-to-r from-[#635bff] to-[#7c5cff] text-white shadow-[0_6px_16px_rgba(99,91,255,0.34)]'
                                      }`}
                                    >
                                      <span>{isFav ? 'STUDY' : 'ENROLL FREE'}</span>
                                    </button>
                                  </div>
                                </article>
                              );
                            })}
                        </div>

                        {hasMore && (
                          <div className="flex justify-center pt-1.5">
                            <button
                              type="button"
                              disabled={loadingMore}
                              onClick={() => {
                                hapticTap();
                                const next = page + 1;
                                setPage(next);
                                void fetchBatches(next, true);
                              }}
                              className="h-[38px] px-5 rounded-[9px] sa-btn-cyan text-[13px] font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {loadingMore ? 'Loading more...' : 'Load More Batches'}
                            </button>
                          </div>
                        )}
                      </>
                    )}

                    <StudyAceFooterCard
                      siteName={siteConfig.siteName || 'Study Ace'}
                      logoUrl={siteConfig.logoUrl}
                    />
                  </div>
                )}
              </>
              )}
            </main>

            {!playerOpen && (
              <StudyAceBottomNav
                activeTab={
                  (section === 'leaderboard'
                    ? 'leaderboard'
                    : section === 'downloads'
                      ? 'downloads'
                      : section === 'profile'
                        ? 'profile'
                        : 'home') as BottomNavTab
                }
                downloadCount={offlineDownloads.length + offlinePdfs.length}
                onSelectTab={(tab) => {
                  if (tab === 'home') navigateHome('my-batches', 'hub');
                  else if (tab === 'leaderboard') navigateHome('leaderboard');
                  else if (tab === 'downloads') {
                    void refreshOfflineDownloads();
                    navigateHome('downloads');
                  } else if (tab === 'profile') navigateHome('profile');
                }}
              />
            )}

            {/* Persistent Floating Background Download Pill */}
            {!playerOpen &&
              section !== 'downloads' &&
              activeBgDownloads.some((j) => j.status === 'downloading') && (() => {
                const job = activeBgDownloads.find((j) => j.status === 'downloading')!;
                const pct = Math.min(100, Math.max(0, Math.round(job.progress.percent)));
                const estTotal =
                  job.progress.totalBytes && job.progress.totalBytes > 0
                    ? job.progress.totalBytes
                    : pct > 0 && job.progress.bytes > 0
                      ? Math.round((job.progress.bytes * 100) / pct)
                      : 0;
                return (
                  <button
                    key="bg_dl_float"
                    type="button"
                    onClick={() => {
                      hapticTap();
                      navigateHome('downloads');
                    }}
                    className="fixed bottom-20 lg:bottom-4 left-4 z-40 max-w-[215px] rounded-[11px] hex-glass-popover px-3 py-2 flex flex-col gap-1 text-left cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono font-bold tabular-nums">
                      <span className="text-slate-900 dark:text-white truncate">
                        {estTotal > 0
                          ? `${formatDownloadBytes(job.progress.bytes)} / ${formatDownloadBytes(estTotal)}`
                          : formatDownloadBytes(job.progress.bytes)}
                      </span>
                      <span className="text-[#0284c7] dark:text-[#38bdf8] shrink-0">{pct}%</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-slate-200/80 dark:bg-slate-900/70 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-[#0284c7] to-[#14b8a6] transition-all duration-150"
                        style={{ width: `${Math.max(3, pct)}%` }}
                      />
                    </div>
                  </button>
                );
              })()}

            {/* Study Focus Timer & Revision Pins Toolkit Modal */}
            <StudyFocusToolkitModal
              open={focusToolkitOpen}
              initialTab={focusToolkitTab}
              onClose={() => setFocusToolkitOpen(false)}
              presetId={focusPresetId}
              remainingSec={focusRemainingSec}
              totalSec={focusTotalSec}
              running={focusRunning}
              focusStats={focusStats}
              onSelectPreset={(preset) => {
                hapticTap();
                setFocusRunning(false);
                setFocusPresetId(preset.id);
                setFocusTotalSec(preset.minutes * 60);
                setFocusRemainingSec(preset.minutes * 60);
              }}
              onToggleRun={() => {
                hapticTap();
                setFocusRunning((r) => !r);
              }}
              onResetTimer={() => {
                hapticTap();
                setFocusRunning(false);
                setFocusRemainingSec(focusTotalSec);
              }}
              onChangeDailyGoal={(goalMinutes) => {
                hapticTap();
                setFocusStats((curr) => {
                  const next = { ...curr, dailyGoalMinutes: goalMinutes };
                  saveDailyFocusStats(next);
                  return next;
                });
              }}
              pins={videoPins}
              onJumpToPin={(pin) => {
                hapticBounce();
                if (!requireValidAccessKey()) return;
                setFocusToolkitOpen(false);
                setPendingPinSeek(pin.lectureKey, pin.timeSec);
                setPlayerOfflineEntry(null);
                setPlayerTitle(pin.title);
                setPlayerSubtitle(pin.subtitle);
                setPlayerPoster(pin.poster || '');
                setActiveLectureId(pin.lectureId);
                setPlayerBatchId(pin.batchId || '');
                setPlayerSubjectSlug(pin.subjectSlug || '');
                setPlayerPlaylist([]);
                setPlayerUrl(pin.playUrl);
                setPlayerOpen(true);
              }}
              onDeletePin={(pinId) => {
                hapticTap();
                setVideoPins(deleteVideoPin(pinId));
              }}
            />

            {/* Floating Bottom Toast */}
            {upcomingToast && (
              <div className="fixed bottom-4 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-full sm:max-w-sm z-[90]">
                <div className="rounded-[12px] hex-glass-popover px-3.5 py-3 flex items-start gap-2.5">
                  {upcomingToast.variant === 'added' ? (
                    <span className="w-6.5 h-6.5 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 mt-0.5">
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </span>
                  ) : upcomingToast.variant === 'removed' ? (
                    <span className="w-6.5 h-6.5 rounded-full bg-rose-500 text-white flex items-center justify-center shrink-0 mt-0.5">
                      <Heart className="w-3.5 h-3.5 fill-current" />
                    </span>
                  ) : (
                    <span className="w-6.5 h-6.5 rounded-full bg-sky-500/15 text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center shrink-0 mt-0.5">
                      <Info className="w-3.5 h-3.5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white leading-snug">
                      {upcomingToast.title}
                    </p>
                    <p className="text-[12px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                      {upcomingToast.message}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUpcomingToast(null)}
                    aria-label="Dismiss"
                    className="w-7 h-7 rounded-[7px] sr-surface text-slate-500 dark:text-slate-300 flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Donate Batch Modal */}
            {donateBatchModalOpen && (
              <div
                onClick={() => setDonateBatchModalOpen(false)}
                className="fixed inset-0 z-[85] bg-slate-950/50 backdrop-blur-md flex items-center justify-center p-4"
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-[360px] hex-glass-popover rounded-[13px] p-4 flex flex-col gap-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="w-8 h-8 rounded-[8px] bg-sky-500/12 text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center">
                        <HeartHandshake className="w-4.5 h-4.5" />
                      </span>
                      <div>
                        <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                          Donate Batch
                        </h3>
                        <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                          Request or share a batch for students
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDonateBatchModalOpen(false)}
                      aria-label="Close"
                      className="w-7.5 h-7.5 rounded-[8px] sr-surface text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <form onSubmit={handleSubmitDonateBatch} className="flex flex-col gap-2.5">
                    <div className="flex flex-col gap-1">
                      <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                        Batch Name / Platform
                      </label>
                      <input
                        type="text"
                        required
                        value={donateBatchName}
                        onChange={(e) => setDonateBatchName(e.target.value)}
                        placeholder="e.g. Arjuna JEE 2027 or Aarambh 10th"
                        className="h-9 px-3 rounded-[9px] sr-surface text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-[#0ea5e9]"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                        Details / Token (Optional)
                      </label>
                      <textarea
                        rows={3}
                        value={donateBatchNotes}
                        onChange={(e) => setDonateBatchNotes(e.target.value)}
                        placeholder="Add batch link, exam details, or contact info..."
                        className="p-2.5 rounded-[9px] sr-surface text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-[#0ea5e9] resize-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={donateBatchSubmitting || !donateBatchName.trim()}
                      className="h-9 rounded-[9px] sa-btn-green disabled:opacity-50 text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{donateBatchSubmitting ? 'Submitting...' : 'Submit Batch'}</span>
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* Fullscreen Official Announcements & Contact Us Overlay */}
            {announcementsOpen && (
              <div className="fixed inset-0 z-[80] bg-[#edf4fb]/95 dark:bg-[#050a14]/95 backdrop-blur-xl flex flex-col">
                <div className="h-[50px] hex-glass-bar px-3.5 flex items-center justify-between gap-2.5 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setAnnouncementsOpen(false)}
                      aria-label="Close announcements"
                      className="w-8 h-8 rounded-[8px] sr-surface text-slate-800 dark:text-white flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="w-8 h-8 rounded-full border border-slate-200/70 dark:border-sky-300/20 shrink-0 overflow-hidden bg-slate-100/80 dark:bg-slate-900/60">
                      <HexLogo
                        size="full"
                        shape="circle"
                        customSrc={siteConfig.logoUrl}
                        alt={siteConfig.siteName}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h2 className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white truncate">
                          {siteConfig.siteName || 'Study Ace'} Support
                        </h2>
                        <BadgeCheck className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Announcements &amp; Contact Us
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      void fetchAnnouncements();
                    }}
                    aria-label="Refresh announcements"
                    className="w-8 h-8 rounded-[8px] sr-surface text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingAnnouncements ? 'animate-spin text-[#0ea5e9]' : ''}`} />
                  </button>
                </div>

                {/* Official Admin Announcements Feed */}
                <div className="flex-1 overflow-y-auto px-3.5 py-3.5 max-w-2xl w-full mx-auto flex flex-col gap-2.5">
                  {siteConfig.noticeText && siteConfig.noticeText.trim().length > 0 && (
                    <div className="w-full sr-card rounded-[11px] p-3.5 flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold text-[#0284c7] dark:text-[#38bdf8]">
                          <Megaphone className="w-3.5 h-3.5" />
                          <span>Pinned Announcement</span>
                        </span>
                        <span className="text-[10.5px] text-slate-400">Admin</span>
                      </div>
                      <p className="text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                        {siteConfig.noticeText}
                      </p>
                      {siteConfig.channelLink && (
                        <a
                          href={siteConfig.channelLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 h-8 px-3.5 rounded-[8px] sa-btn-cyan text-xs font-semibold inline-flex items-center justify-center gap-1.5 self-start"
                        >
                          <TelegramPlaneIcon className="w-3.5 h-3.5" />
                          <span>Join Study Ace</span>
                        </a>
                      )}
                    </div>
                  )}

                  {announcementMessages.length === 0 && !loadingAnnouncements ? (
                    <div className="py-8 flex flex-col items-center gap-2 text-center">
                      <Inbox className="w-10 h-10 text-slate-400 dark:text-slate-600" />
                      <p className="text-[13px] font-semibold text-slate-500 dark:text-slate-400">
                        No official announcements yet.
                      </p>
                    </div>
                  ) : (
                    announcementMessages.map((msg) => {
                      const timeLabel = new Date(msg.createdAt).toLocaleString([], {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                      return (
                        <div
                          key={msg.id}
                          className="rounded-[11px] sr-card p-3 flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[12px] font-bold text-slate-900 dark:text-white truncate">
                                {msg.author || siteConfig.siteName || 'Study Ace'}
                              </span>
                              <BadgeCheck className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                            </div>
                            <span className="text-[10.5px] font-mono text-slate-400 tabular-nums shrink-0">
                              {timeLabel}
                            </span>
                          </div>
                          <p className="text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
                            {msg.text}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Send Private Message to Admin */}
                <form
                  onSubmit={handleSendMessageToAdmin}
                  className="shrink-0 hex-glass-bar border-t border-b-0 px-3.5 py-2.5"
                >
                  <div className="max-w-2xl mx-auto flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Send Message to Admin
                      </span>
                      {adminMsgSentNotice && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-500">
                          <Check className="w-3 h-3" />
                          <span>Delivered to Admin</span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={announcementInput}
                        onChange={(e) => {
                          setAnnouncementInput(e.target.value);
                          if (adminMsgSentNotice) setAdminMsgSentNotice(false);
                        }}
                        placeholder="Write a message for Admin..."
                        maxLength={600}
                        className="flex-1 min-w-0 h-9.5 px-3 rounded-[9px] sr-surface focus:border-[#0ea5e9] text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={sendingAnnouncement || !announcementInput.trim()}
                        aria-label="Send message to admin"
                        className="h-9.5 px-3.5 rounded-[9px] sa-btn-cyan disabled:opacity-45 text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Send</span>
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            )}

            {/* Study Ace About Modal */}
            {aboutModalOpen && (
              <div
                onClick={() => setAboutModalOpen(false)}
                className="fixed inset-0 z-[85] bg-slate-950/50 backdrop-blur-md flex items-center justify-center p-4"
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="relative w-full max-w-[330px] hex-glass-popover rounded-[13px] p-5 flex flex-col items-center text-center gap-3.5"
                >
                  <button
                    type="button"
                    onClick={() => setAboutModalOpen(false)}
                    aria-label="Close"
                    className="absolute top-3.5 right-3.5 w-7.5 h-7.5 rounded-[8px] sr-surface text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>

                  <div className="w-14 h-14 rounded-full border border-slate-200/70 dark:border-sky-300/20 bg-slate-100/80 dark:bg-slate-900/60 flex items-center justify-center mt-0.5 overflow-hidden">
                    <HexLogo
                      size="full"
                      shape="circle"
                      customSrc={siteConfig.logoUrl}
                      alt={siteConfig.siteName}
                    />
                  </div>

                  <div>
                    <h3 className="font-display text-[19px] font-bold uppercase tracking-wide text-slate-900 dark:text-white">
                      {siteConfig.siteName || 'Study Ace'}
                    </h3>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {(siteConfig.siteName || 'Study Ace').toUpperCase()} · Since 2026
                    </p>
                  </div>

                  <div className="w-full flex flex-col gap-1.5">
                    <div className="w-full px-3.5 py-2.5 rounded-[9px] sr-surface flex items-center justify-between text-[12.5px]">
                      <span className="inline-flex items-center gap-2 text-slate-500 dark:text-slate-400">
                        <GitBranch className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                        <span>Version</span>
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">1.00</span>
                    </div>
                    <div className="w-full px-3.5 py-2.5 rounded-[9px] sr-surface flex items-center justify-between text-[12.5px]">
                      <span className="inline-flex items-center gap-2 text-slate-500 dark:text-slate-400">
                        <Calendar className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                        <span>Since</span>
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">2026</span>
                    </div>
                  </div>

                  <div className="w-full grid grid-cols-2 gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAboutModalOpen(false);
                        setProfileModalTab('profile');
                        setProfileModalOpen(true);
                      }}
                      className="h-9 rounded-[8px] sr-surface text-slate-800 dark:text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <UserRound className="w-3.5 h-3.5" />
                      <span>Profile</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAboutModalOpen(false);
                        setProfileModalTab('leaderboard');
                        setProfileModalOpen(true);
                      }}
                      className="h-9 rounded-[8px] sa-btn-cyan text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Trophy className="w-3.5 h-3.5" />
                      <span>Top Students</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

      {/* Full-Screen Select Your Batch Screen */}
      {batchSwitcherOpen && (
        <div className="fixed inset-0 z-[70] flex flex-col bg-[#edf4fb]/95 dark:bg-[#050a14]/95 backdrop-blur-xl">
          <div className="h-[50px] px-4 border-b border-slate-200/70 dark:border-sky-300/15 hex-glass-bar flex items-center justify-between shrink-0 max-w-2xl w-full mx-auto">
            <h3 className="font-display text-[16px] font-bold text-slate-900 dark:text-white tracking-tight">
              Select your batch
            </h3>
            <button
              type="button"
              onClick={() => setBatchSwitcherOpen(false)}
              aria-label="Close"
              className="w-8 h-8 rounded-[8px] sr-surface text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 max-w-2xl w-full mx-auto flex flex-col gap-2.5">
            <p className="text-[12.5px] font-medium text-slate-500 dark:text-slate-400">
              Enrolled Batches ({enrolledBatches.length})
            </p>

            {enrolledBatches.length === 0 ? (
              <div className="rounded-[11px] sr-card p-5 text-center flex flex-col items-center gap-2.5">
                <p className="text-[13px] text-slate-500 dark:text-slate-400">
                  No enrolled batches yet.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setBatchSwitcherOpen(false);
                    navigateHome('batches');
                  }}
                  className="h-8.5 px-3.5 rounded-[8px] sa-btn-green text-xs font-semibold cursor-pointer"
                >
                  Browse Batches
                </button>
              </div>
            ) : (
              <div className="rounded-[11px] sr-card overflow-hidden divide-y divide-slate-200/60 dark:divide-sky-300/12">
                {enrolledBatches.map((b, idx) => {
                  const effectiveSelectedId = pendingSwitchBatchId || activeStudyBatch?.batch_id || '';
                  const selected = b.batch_id === effectiveSelectedId;
                  return (
                    <div
                      key={`${b.batch_id}_${idx}`}
                      className={`flex items-center justify-between gap-2.5 px-3.5 py-3 transition-colors ${
                        selected ? 'bg-emerald-500/10' : 'hover:bg-sky-500/5'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setPendingSwitchBatchId(b.batch_id);
                        }}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <span className="font-display text-[14px] font-semibold text-slate-900 dark:text-white line-clamp-2 leading-snug">
                          {b.name}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => unenrollBatch(b)}
                        className="text-[12px] font-semibold text-rose-500 hover:opacity-85 cursor-pointer shrink-0 px-1"
                      >
                        Unenroll
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setPendingSwitchBatchId(b.batch_id);
                        }}
                        aria-label={`Select ${b.name}`}
                        className={`w-5.5 h-5.5 rounded-full border-2 flex items-center justify-center shrink-0 cursor-pointer ${
                          selected
                            ? 'border-emerald-500 bg-emerald-500/15'
                            : 'border-slate-300 dark:border-white/25'
                        }`}
                      >
                        {selected && <span className="w-2 h-2 rounded-full bg-emerald-500" />}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="px-4 pb-4 pt-2.5 max-w-2xl w-full mx-auto shrink-0">
            <button
              type="button"
              onClick={() => {
                hapticTap();
                const chosenId = pendingSwitchBatchId || activeStudyBatch?.batch_id;
                if (chosenId) {
                  setSelectedStudyBatchId(chosenId);
                  try {
                    window.localStorage.setItem(ACTIVE_STUDY_BATCH_KEY, chosenId);
                  } catch {
                    // ignore
                  }
                }
                setBatchSwitcherOpen(false);
              }}
              className="w-full h-10 rounded-[9px] sa-btn-cyan text-[14px] font-semibold flex items-center justify-center cursor-pointer"
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {/* Notices Dedicated Full-Page View */}
      {noticesModalOpen && (
        <div className="fixed inset-0 z-[70] bg-[#edf4fb]/95 dark:bg-[#050a14]/95 backdrop-blur-xl flex flex-col overflow-hidden">
          <div className="shrink-0 h-[50px] px-3 sm:px-5 hex-glass-bar flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setNoticesModalOpen(false)}
              aria-label="Back"
              className="w-8 h-8 rounded-[8px] sr-surface text-slate-900 dark:text-white flex items-center justify-center cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white truncate">
                Batch Notices
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {activeBatch?.name || activeStudyBatch?.name || 'All Batches'}
              </p>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 max-w-2xl w-full mx-auto">
            <div className="rounded-[12px] sr-card p-4 text-[13.5px] text-slate-700 dark:text-slate-200 leading-relaxed flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-[8px] bg-sky-500/12 text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center">
                  <Megaphone className="w-4 h-4" />
                </span>
                <span className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white">
                  Official Notice Board
                </span>
              </div>
              <p className="whitespace-pre-wrap">{siteConfig.noticeText}</p>
              <p className="text-xs font-semibold text-[#0284c7] dark:text-[#38bdf8]">
                Active Batch: {activeBatch?.name || activeStudyBatch?.name || 'All Batches'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Telegram Modal */}
      {communityModalOpen && (
        <div
          onClick={() => setCommunityModalOpen(false)}
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[330px] rounded-[13px] hex-glass-popover p-5 flex flex-col gap-3.5 text-center items-center"
          >
            <div className="w-14 h-14 rounded-full border border-slate-200/70 dark:border-sky-300/20 overflow-hidden flex items-center justify-center">
              <TelegramBadgeIcon className="w-full h-full rounded-full block" />
            </div>
            <div>
              <h3 className="font-display text-[18px] font-bold text-slate-900 dark:text-white">
                Join {siteConfig.siteName || 'Study Ace'}
              </h3>
              <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-0.5">
                {siteConfig.siteName || 'Study Ace'} Batch Updates &amp; Direct Links
              </p>
            </div>
            <div className="w-full flex flex-col gap-2">
              <a
                href={siteConfig.channelLink || 'https://t.me/+s_328SutElUwOWI1'}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setCommunityModalOpen(false)}
                className="w-full py-2 px-3.5 rounded-[9px] sa-btn-cyan text-[13px] font-semibold flex items-center justify-center gap-2"
              >
                <TelegramPlaneIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Join Telegram Channel</span>
              </a>
              <button
                type="button"
                onClick={() => setCommunityModalOpen(false)}
                className="w-full py-2 px-3.5 rounded-[9px] sr-surface text-[13px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* All Tests Study Hub Sheet */}
      {hubDrawerSheet === 'tests' && (
        <div
          onClick={() => setHubDrawerSheet(null)}
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/50 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-[14px] sm:rounded-[13px] hex-glass-popover p-4 flex flex-col gap-3 max-h-[80vh]"
          >
            <div className="flex items-center justify-between gap-2.5 shrink-0">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-[8px] flex items-center justify-center text-emerald-500 bg-emerald-500/12">
                  <ClipboardCheck className="w-4.5 h-4.5" />
                </span>
                <h3 className="font-display text-[15.5px] font-bold text-slate-900 dark:text-white">
                  All Tests &amp; DPP
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHubDrawerSheet(null)}
                aria-label="Close"
                className="w-7.5 h-7.5 rounded-[8px] sr-surface text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Open any subject inside &ldquo;{activeStudyBatch?.name || 'your batch'}&rdquo; and check the DPP PDF &amp; DPP Videos tabs for chapter tests and practice sheets.
            </p>
            {activeStudyBatch && (
              <button
                type="button"
                onClick={() => {
                  const target = activeStudyBatch;
                  setHubDrawerSheet(null);
                  void openBatch(target);
                }}
                className="w-full py-2 px-4 rounded-[9px] text-[13px] font-semibold sa-btn-cyan flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>Open Subjects</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Zero-Lag In-App PDF Viewer (Offline + Online) */}
      {pdfViewerSource && (
        <Suspense fallback={null}>
          <PdfViewerModal
            source={pdfViewerSource}
            onClose={() => setPdfViewerSource(null)}
            onSavedOffline={() => void refreshOfflineDownloads()}
            onOpenDownloads={() => {
              navigateHome('downloads');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onNotify={notifyStatus}
          />
        </Suspense>
      )}

      {/* Offline Interactive NCERT Book Chapter Reader Modal */}
      {offlineHtmlViewer && (
        <div className="fixed inset-0 z-[140] flex flex-col bg-[#edf4fb] text-slate-900 dark:bg-[#050a14] dark:text-white">
          <div className="h-[50px] px-3 sm:px-4 hex-glass-bar flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  closeOfflineHtmlViewer();
                }}
                aria-label="Close offline book"
                className="w-8 h-8 rounded-[8px] sr-surface text-slate-800 dark:text-white flex items-center justify-center shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 stroke-[2.2]" />
              </button>
              <div className="min-w-0">
                <p className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white truncate">
                  {offlineHtmlViewer.title}
                </p>
                {offlineHtmlViewer.subtitle && (
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                    {offlineHtmlViewer.subtitle} · Offline
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                hapticTap();
                try {
                  offlineHtmlIframeRef.current?.contentWindow?.focus();
                  offlineHtmlIframeRef.current?.contentWindow?.print();
                } catch {
                  notifyStatus('error', 'Print unavailable in this browser');
                }
              }}
              className="h-8 px-2.5 rounded-[8px] sr-surface text-slate-700 dark:text-slate-200 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Print / PDF</span>
            </button>
          </div>
          <iframe
            ref={offlineHtmlIframeRef}
            src={offlineHtmlViewer.blobUrl}
            title={offlineHtmlViewer.title}
            onLoad={() => {
              try {
                offlineHtmlIframeRef.current?.contentWindow?.postMessage(
                  { type: 'studyace-theme', theme },
                  '*',
                );
              } catch {
                // ignore
              }
            }}
            className="flex-1 w-full border-0"
          />
        </div>
      )}

      {/* Order Summary / Batch Details Dedicated Full-Page View (Exact Match Screenshot 14:48) */}
      {detailsModalBatch && (
        <div className="fixed inset-0 z-50 bg-[#f5f6fc] dark:bg-[#0b0d17] flex flex-col overflow-hidden">
          <div className="shrink-0 h-[58px] px-3 sm:px-5 hex-glass-bar flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setDetailsModalBatch(null)}
                className="sa-bouncy-press h-9 px-3 rounded-xl bg-white dark:bg-[#16192b] border border-indigo-100 dark:border-white/[0.1] text-slate-900 dark:text-white text-[13px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Back</span>
              </button>
              <h3 className="font-display text-[17px] font-extrabold text-slate-900 dark:text-white truncate">
                Order Summary
              </h3>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 max-w-xl w-full mx-auto flex flex-col gap-4 pb-24">
            <div className="rounded-[20px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] p-4 flex flex-col gap-3">
              <div className="relative w-full aspect-video rounded-[14px] overflow-hidden bg-slate-100 dark:bg-[#0b0d17]">
                <SmartImage
                  src={detailsModalBatch.photo}
                  alt={detailsModalBatch.name}
                  eager
                  variant="batch"
                  className="w-full h-full object-cover object-center"
                />
                <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md bg-amber-300 text-slate-950 text-[11px] font-extrabold">
                  {detailsModalBatch.exam || 'Free Batch'}
                </span>
              </div>

              <h2 className="font-display text-[19px] font-extrabold text-slate-900 dark:text-white leading-snug">
                {detailsModalBatch.name}
              </h2>

              <div className="flex flex-wrap gap-2">
                {detailsModalBatch.class && (
                  <span className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-[#1f2445] text-[#4f46e5] dark:text-[#93a0ff] text-[12px] font-bold">
                    Class {detailsModalBatch.class}
                  </span>
                )}
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[12px] font-bold">
                  {detailsModalBatch.language || 'Hinglish'}
                </span>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <span className="px-3.5 py-1.5 rounded-lg bg-amber-300 text-slate-950 font-display text-[15px] font-extrabold">
                  FREE
                </span>
                <span className="text-[15px] text-slate-400 line-through tabular-nums">
                  ₹{detailsModalBatch.amount && Number(detailsModalBatch.amount) > 0 ? detailsModalBatch.amount : '4,999'}
                </span>
                <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[12px] font-extrabold">
                  100% OFF
                </span>
              </div>
            </div>

            <div className="rounded-[20px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] p-4 flex flex-col gap-3">
              <p className="font-display text-[16px] font-extrabold text-slate-900 dark:text-white">
                This Batch Includes
              </p>
              {loadingDetailsModal ? (
                <BouncyContentLoader compact />
              ) : (
                <div className="flex flex-col gap-3">
                  {(detailsModalData?.subjects && detailsModalData.subjects.length > 0
                    ? detailsModalData.subjects.map((sub) => `${sub.subject} — Complete Lectures, Notes & DPP`)
                    : [
                        'Full syllabus HD live & recorded lectures',
                        'Class notes PDFs & DPP practice sheets',
                        'Unlimited offline downloads & Telegram export',
                      ]
                  ).map((line, i) => (
                    <div key={i} className="flex items-start gap-3">
                      <Star className="w-4 h-4 text-amber-400 fill-amber-400 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <span className="text-[12px] font-bold text-slate-400 block tabular-nums">
                          {String(i + 1).padStart(2, '0')}.
                        </span>
                        <span className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                          {line}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="shrink-0 px-4 py-3 border-t border-indigo-100 dark:border-white/[0.08] bg-white/95 dark:bg-[#0d101b]/95 backdrop-blur-md">
            <div className="max-w-xl mx-auto flex items-center gap-2.5">
              {enrolledIds.includes(detailsModalBatch.batch_id) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = detailsModalBatch;
                    setDetailsModalBatch(null);
                    unenrollBatch(target);
                  }}
                  className="h-[46px] px-4 rounded-[14px] text-[13px] font-bold bg-rose-500/12 text-rose-500 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Unenroll</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = detailsModalBatch;
                  setDetailsModalBatch(null);
                  enrollInBatch(target);
                }}
                className="sa-bouncy-press flex-1 h-[46px] rounded-[14px] text-[14px] font-extrabold bg-gradient-to-r from-[#635bff] to-[#7c5cff] text-white shadow-[0_8px_20px_rgba(99,91,255,0.35)] cursor-pointer"
              >
                {enrolledIds.includes(detailsModalBatch.batch_id) ? "Let's Study →" : 'Enroll Free →'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Enrollment Successful Confetti Overlay (Exact Match Screenshot 14:48) */}
      <AnimatePresence>
        {enrollSuccessBatch && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[130] bg-[#0b0d17]/95 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center overflow-hidden"
          >
            {/* Falling Confetti Particles */}
            {[
              { left: '12%', color: '#fbbf24', delay: 0.05, rot: 25 },
              { left: '24%', color: '#38bdf8', delay: 0.12, rot: -40 },
              { left: '36%', color: '#f472b6', delay: 0.08, rot: 55 },
              { left: '50%', color: '#4ade80', delay: 0.18, rot: -20 },
              { left: '64%', color: '#635bff', delay: 0.03, rot: 35 },
              { left: '76%', color: '#fbbf24', delay: 0.15, rot: -50 },
              { left: '86%', color: '#38bdf8', delay: 0.1, rot: 42 },
              { left: '18%', color: '#4ade80', delay: 0.22, rot: 15 },
              { left: '70%', color: '#f472b6', delay: 0.2, rot: -30 },
              { left: '44%', color: '#fbbf24', delay: 0.25, rot: 60 },
            ].map((c, idx) => (
              <motion.span
                key={idx}
                initial={{ y: -120, opacity: 1, rotate: 0 }}
                animate={{ y: '105vh', opacity: [1, 1, 0], rotate: c.rot * 6 }}
                transition={{ duration: 2.3 + (idx % 3) * 0.4, delay: c.delay, ease: 'easeIn' }}
                style={{ left: c.left, backgroundColor: c.color }}
                className="pointer-events-none absolute top-0 w-2.5 h-4 rounded-[3px]"
              />
            ))}

            <motion.div
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: 'spring', stiffness: 420, damping: 20 }}
              className="relative z-10 flex flex-col items-center gap-4 max-w-sm w-full"
            >
              <span className="w-24 h-24 rounded-full bg-gradient-to-br from-[#4ade80] to-[#10b981] shadow-[0_0_40px_rgba(74,222,128,0.45)] flex items-center justify-center">
                <Check className="w-12 h-12 text-slate-950 stroke-[3.5]" />
              </span>
              <h2 className="font-display text-[28px] font-extrabold text-white tracking-tight">
                Enrollment Successful!
              </h2>
              <p className="text-[14.5px] font-medium text-slate-400">
                Your batch is now saved in My Batches.
              </p>

              <button
                type="button"
                onClick={() => {
                  const target = enrollSuccessBatch;
                  setEnrollSuccessBatch(null);
                  void openBatch(target);
                }}
                className="sa-bouncy-press mt-2 w-full max-w-[230px] h-[50px] rounded-[16px] bg-gradient-to-r from-[#635bff] to-[#8b5cf6] text-white font-display text-[16px] font-extrabold shadow-[0_10px_28px_rgba(99,91,255,0.45)] cursor-pointer"
              >
                Let&apos;s Study →
              </button>

              <button
                type="button"
                onClick={() => {
                  setEnrollSuccessBatch(null);
                  navigateHome('my-batches', 'enrolled');
                }}
                className="sa-bouncy-press w-full max-w-[180px] h-[44px] rounded-[14px] bg-white/[0.05] border border-white/[0.15] text-white font-display text-[14.5px] font-bold cursor-pointer"
              >
                My Batches
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Lecture Quick Notes & DPP Dedicated Full-Page View */}
      {lectureNotesModal && (
        <div className="fixed inset-0 z-[70] bg-[#edf4fb]/95 dark:bg-[#050a14]/95 backdrop-blur-xl flex flex-col overflow-hidden">
          <div className="shrink-0 h-[50px] px-3 sm:px-5 hex-glass-bar flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setLectureNotesModal(null)}
              aria-label="Back"
              className="w-8 h-8 rounded-[8px] sr-surface text-slate-900 dark:text-white flex items-center justify-center cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[#0284c7] dark:text-[#38bdf8] leading-none">
                Notes &amp; DPP PDFs
              </p>
              <h3 className="font-display text-[14px] font-bold text-slate-900 dark:text-white truncate mt-0.5">
                {lectureNotesModal.title}
              </h3>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 max-w-2xl w-full mx-auto text-slate-900 dark:text-slate-100 flex flex-col gap-2.5">
            {lectureNotesModal.attachments.length === 0 ? (
              <div className="p-5 rounded-[11px] sr-card text-center text-[13px] text-slate-500 dark:text-slate-400">
                No PDFs attached yet. Check the Notes or DPP PDF tabs.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {lectureNotesModal.attachments.map((att, i) => {
                  const isLocked = Boolean(att.unavailable || (!att.url && !att.scheduleId));
                  const isDppAtt =
                    att.noteLabel.toLowerCase().includes('dpp') ||
                    att.title.toLowerCase().includes('dpp');
                  const noteKey = att.scheduleId ? `${att.scheduleId}::${att.title}` : att.url;
                  const isResolving = Boolean(resolvingNoteKey && resolvingNoteKey === noteKey);
                  return (
                    <div
                      key={`${att.url || att.scheduleId || att.title}_${i}`}
                      className="rounded-[11px] sr-card flex items-center justify-between gap-2.5 p-2.5"
                    >
                      <button
                        type="button"
                        disabled={isResolving || isLocked}
                        onClick={() => void handleOpenAttachment(att, true)}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer disabled:opacity-70"
                      >
                        <StudyAcePdfMiniIcon className="w-9 h-9" />
                        <div className="min-w-0">
                          <p className="text-[9.5px] font-bold uppercase tracking-wider text-[#0284c7] dark:text-[#38bdf8]">
                            {isResolving
                              ? 'UNLOCKING PDF...'
                              : isLocked
                                ? 'LOCKED'
                                : isDppAtt
                                  ? 'DPP PDF'
                                  : 'NOTES PDF'}
                          </p>
                          <p className="text-[12.5px] font-semibold text-slate-900 dark:text-white line-clamp-2 leading-snug">
                            {att.title}
                          </p>
                        </div>
                      </button>
                      {isLocked ? (
                        <span className="px-2 py-1 rounded-[7px] sr-surface text-[11px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">
                          Locked
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isResolving}
                            onClick={() => void handleOpenAttachment(att, true)}
                            className="w-8 h-8 rounded-[8px] sr-surface text-slate-800 dark:text-white flex items-center justify-center cursor-pointer disabled:opacity-60"
                            title="View PDF"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isResolving}
                            onClick={() => void handleSendNoteOnTelegram(att)}
                            className="w-8 h-8 rounded-[8px] sr-surface flex items-center justify-center cursor-pointer disabled:opacity-60"
                            title="Get on Telegram"
                            aria-label="Get on Telegram"
                          >
                            <TelegramBadgeIcon className="w-4.5 h-4.5 rounded-full" />
                          </button>
                          <button
                            type="button"
                            disabled={isResolving}
                            onClick={() => void handleDownloadAttachment(att)}
                            className="w-8 h-8 rounded-[8px] sa-btn-cyan flex items-center justify-center cursor-pointer disabled:opacity-60"
                            title="Download PDF"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Profile & Real-Only Top Students Leaderboard Modal */}
      {profileModalOpen && (
        <Suspense fallback={null}>
          <ProfileModal
            open={profileModalOpen}
            initialTab={profileModalTab}
            profile={userProfile}
            completedCount={completedLectureIds.length}
            enrolledCount={enrolledBatches.length}
            onClose={() => setProfileModalOpen(false)}
            onSaveName={handleSaveProfileName}
            onSaveAvatar={handleSaveProfileAvatar}
          />
        </Suspense>
      )}

      {/* Fullscreen In-App DPP Quiz & Batch Tests Runner */}
      {activeQuiz && (
        <Suspense fallback={null}>
          <QuizAttemptModal
            quiz={activeQuiz}
            onClose={() => setActiveQuiz(null)}
            onOpenPdf={(url, title) =>
              setPdfViewerSource({
                title,
                subtitle: 'DPP Question Paper',
                url: preferCloudfrontPdfUrl(url),
                initialMode: 'offline',
              })
            }
            onAskAi={(prompt, qCtx) => {
              setAiQuestionCtx(qCtx);
              setAiInitialPrompt(prompt);
              setAiModalOpen(true);
            }}
            onQuizSubmitted={({ title, attempted, total, xpEarned }) => {
              awardXp(xpEarned, 'lecture', {
                label: `Completed quiz: ${title.slice(0, 28)} (${attempted}/${total})`,
              });
              notifyStatus('success', `Quiz submitted! +${xpEarned} XP`);
            }}
          />
        </Suspense>
      )}

      {/* Smooth Blurred Study Ace AI Tutor Modal */}
      {aiModalOpen && (
        <Suspense fallback={null}>
          <StudyAiModal
            open={aiModalOpen}
            context={{
              source: activeQuiz ? 'dpp' : 'home',
              lectureTitle: activeTopic?.name || activeBatch?.name || undefined,
              subject: activeSubject?.subject || undefined,
              questionText: aiQuestionCtx,
            }}
            initialPrompt={aiInitialPrompt}
            onConsumeInitialPrompt={() => setAiInitialPrompt(null)}
            onClose={() => setAiModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Fullscreen Video Overlay */}
      {playerOpen && (
        <Suspense fallback={null}>
          <VidCloudPlayerModal
            open={playerOpen}
            title={playerTitle}
            subtitle={playerSubtitle}
            poster={playerPoster}
            targetUrl={playerUrl}
            offlineEntry={playerOfflineEntry}
            playlist={playerPlaylist}
            externalNotes={combinedPlayerNotes}
            activeLectureId={activeLectureId}
            batchId={playerBatchId || activeBatch?.batch_id || activeStudyBatch?.batch_id}
            subjectSlug={playerSubjectSlug || activeSubject?.slug}
            topicSlug={activeTopic?.slug}
            isCompleted={Boolean(activeLectureId && completedLectureIds.includes(activeLectureId))}
            completedIds={completedLectureIds}
            siteName={siteConfig.siteName}
            allowDownloads={siteConfig.allowDownloads}
            enableTimelineSlides={siteConfig.enableTimelineSlides}
            enableNotes={siteConfig.enableNotes}
            channelLink={siteConfig.channelLink}
            onToggleCompleted={(id, next) => toggleCompletedLecture(id, next, playerTitle)}
            onProgressSave={handleProgressSave}
            onSelectLecture={(nextItem) => handlePlayLecture(nextItem, contentTab === 'DppVideos')}
            onOpenPdf={(note) => openPdfReaderWithNote(note)}
            onResolveAttachment={resolveAttachmentUrlOnDemand}
            onOpenDownloads={() => {
              setPlayerOpen(false);
              void refreshOfflineDownloads();
              navigateHome('downloads');
            }}
            onDownloadSaved={() => void refreshOfflineDownloads()}
            onStatusNotify={notifyStatus}
            initialOpenDownload={playerAutoOpenDownload}
            onClose={() => {
              setPlayerOpen(false);
              setPlayerOfflineEntry(null);
              setPlayerAutoOpenDownload(false);
            }}
          />
        </Suspense>
      )}

        </>
      )}

      {/* Secret Admin Panel (Tap Logo 4 Times) */}
      {(adminLoginOpen || adminPanelOpen) && (
        <Suspense fallback={null}>
          <AdminPanelModal
            loginOpen={adminLoginOpen}
            panelOpen={adminPanelOpen}
            siteConfig={siteConfig}
            onCloseLogin={() => setAdminLoginOpen(false)}
            onUnlockSuccess={(serverCfg) => {
              setAdminLoginOpen(false);
              setSiteConfig(serverCfg);
              saveCachedSiteConfig(serverCfg);
              setAdminPanelOpen(true);
            }}
            onClosePanel={() => setAdminPanelOpen(false)}
            onConfigUpdated={(nextCfg) => {
              setSiteConfig(nextCfg);
              saveCachedSiteConfig(nextCfg);
            }}
            onNotify={notifyStatus}
          />
        </Suspense>
      )}

      {/* Study Access Key Verification Modal */}
      {keyGateOpen && (
        <Suspense fallback={null}>
          <AccessKeyGateModal
            open={keyGateOpen}
            siteName={siteConfig.siteName || 'Study Ace'}
            durationHours={siteConfig.keyDurationHours || 24}
            bannerMessage={siteConfig.keyBannerMessage}
            tutorialUrl={siteConfig.keyTutorialUrl}
            isVerifyingReturn={keyVerifyingReturn}
            verifyError={keyVerifyError}
            hasValidKey={hasActiveKeySession}
            remainingLabel={keyLiveCountdown || keyRemainingLabel}
            username={userProfile.username}
            onClose={() => setKeyGateOpen(false)}
            onCustomKeyUnlocked={(passToken, exp, label) => {
              setAccessPassToken(passToken);
              setAccessPassExp(exp);
              try {
                window.localStorage.setItem(
                  ACCESS_PASS_STORAGE_KEY,
                  JSON.stringify({ token: passToken, exp }),
                );
              } catch {
                // ignore
              }
              awardXp(30, 'key', { keys: 1 }, { hasValidKey: true, keyExp: exp });
              notifyStatus('success', label ? `Unlocked: ${label}` : 'Access Key Unlocked!');
            }}
            onRevokeSession={handleRevokeAccessSession}
            onNotify={notifyStatus}
          />
        </Suspense>
      )}

      {/* Join Telegram Channel Animated Welcome Popup */}
      {telegramPopupOpen && (
        <TelegramWelcomeModal
          open={telegramPopupOpen}
          siteName={siteConfig.siteName || 'Study Ace'}
          logoUrl={siteConfig.logoUrl}
          channelLink={siteConfig.channelLink || 'https://t.me/+s_328SutElUwOWI1'}
          channelHandle={siteConfig.channelHandle}
          apkUrl={siteConfig.downloadApkUrl}
          onClose={() => setTelegramPopupOpen(false)}
          onDismiss24h={handleDismissTelegram24h}
        />
      )}
      {/* Lecture Completed Congratulations Toast */}
      {congratsBanner && (
        <div
          key={congratsBanner.id}
          className="fixed top-[max(1rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-[140] w-[calc(100vw-2rem)] max-w-sm pointer-events-auto"
        >
          <div className="rounded-[12px] hex-glass-popover border border-emerald-500/40 px-3.5 py-3 flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 text-base">
              🎉
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="text-[13.5px] font-bold text-slate-900 dark:text-white leading-tight">
                  Congratulations!
                </p>
                <span className="px-2 py-0.5 rounded-[5px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10.5px] font-bold">
                  +{congratsBanner.xp} XP
                </span>
              </div>
              <p className="text-[12px] text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                {congratsBanner.title
                  ? `Completed: ${congratsBanner.title}`
                  : 'Lecture marked as completed! Keep going!'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCongratsBanner(null)}
              aria-label="Dismiss congratulations"
              className="w-7 h-7 rounded-[7px] text-slate-400 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      <BackgroundDownloadBar
        onOpenDownloads={() => {
          setPlayerOpen(false);
          setPlayerOfflineEntry(null);
          void refreshOfflineDownloads();
          navigateHome('downloads');
        }}
      />
    </div>
    </MotionConfig>
  );
}
