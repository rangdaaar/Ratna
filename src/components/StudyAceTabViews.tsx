import {
  ArrowLeft,
  ArrowRight,
  Atom,
  Award,
  Bookmark,
  BookOpen,
  Calculator,
  CalendarX,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Crown,
  Download,
  FileText,
  Flame,
  FlaskConical,
  Globe2,
  HardDrive,
  History,
  Home,
  Leaf,
  MessageCircle,
  Monitor,
  Moon,
  Pencil,
  Play,
  Radio,
  Search,
  Settings,
  Share2,
  Sun,
  Target,
  Trash2,
  Trophy,
  Tv,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AVATAR_BOY_1,
  AVATAR_BOY_2,
  AVATAR_GIRL,
  BATCH_COVER_ART,
  DOWNLOADS_HERO_ART,
  PANDA_HERO_ART,
  pickStudentAvatar,
} from '../assets/studyAceArt';
import type {
  VidCloudBatch,
  VidCloudScheduleItem,
} from '../types/vidcloud';
import { fetchApiJson } from '../utils/apiClient';
import type { ActiveBackgroundDownload } from '../utils/backgroundDownloads';
import type { BookDownloadJob } from '../utils/bookDownloadManager';
import { hapticTap } from '../utils/haptics';
import { formatOfflineBytes, type OfflineLectureSummary, type OfflinePdfSummary } from '../utils/offlineVault';
import {
  getRankForXp,
  getRankProgressPercent,
  type StudyAceUserProfile,
} from '../utils/userProfile';
import { AppleEmoji, type AppleEmojiName } from './AppleEmoji';
import { SmartImage } from './SmartImage';
import type { ThemePreference } from './StudyAceUi';

export type BottomNavTab = 'home' | 'leaderboard' | 'downloads' | 'profile';

export interface WatchHistoryCardItem {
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

export interface OfflineStorageSummary {
  usedBytes: number;
  remainingBytes: number;
  percent: number;
  bookBytes: number;
  videoBytes: number;
  noteBytes: number;
}

export interface LeaderboardEntry {
  position: number;
  username: string;
  displayName: string;
  xp: number;
  rank: string;
  level: number;
  lecturesWatched: number;
  dailyStreak: number;
}

/* ========================================================================= */
/* 1. MOBILE BOTTOM NAVIGATION BAR (4 Tabs — Matching Reference Mockup)      */
/* ========================================================================= */

export function StudyAceBottomNav({
  activeTab,
  downloadCount,
  onSelectTab,
}: {
  activeTab: BottomNavTab;
  downloadCount?: number;
  onSelectTab: (tab: BottomNavTab) => void;
}) {
  const items: Array<{
    id: BottomNavTab;
    label: string;
    icon: typeof Home;
  }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
    { id: 'downloads', label: 'Downloads', icon: Download },
    { id: 'profile', label: 'Profile', icon: UserRound },
  ];

  return (
    <nav
      aria-label="Primary navigation"
      className="no-print lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#0d101c]/95 backdrop-blur-xl border-t border-indigo-100 dark:border-indigo-400/12 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(30,27,75,0.06)] dark:shadow-[0_-6px_28px_rgba(0,0,0,0.55)]"
    >
      <div className="h-[62px] max-w-lg mx-auto grid grid-cols-4 px-2">
        {items.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                hapticTap();
                onSelectTab(item.id);
              }}
              className="sa-bouncy-press relative flex flex-col items-center justify-center gap-0.5 cursor-pointer min-h-[44px] transition-colors"
            >
              <span className="relative flex items-center justify-center">
                <Icon
                  className={`w-[21px] h-[21px] transition-colors ${
                    active
                      ? 'text-[#635bff] dark:text-[#8b85ff] stroke-[2.3]'
                      : 'text-slate-500 dark:text-slate-400 stroke-[1.9]'
                  }`}
                />
                {item.id === 'downloads' && Boolean(downloadCount && downloadCount > 0) && (
                  <span className="absolute -top-1 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#635bff] text-white text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                    {downloadCount && downloadCount > 99 ? '99+' : downloadCount}
                  </span>
                )}
              </span>
              <span
                className={`text-[11px] leading-none tracking-[-0.01em] ${
                  active
                    ? 'font-bold text-[#635bff] dark:text-[#8b85ff]'
                    : 'font-medium text-slate-500 dark:text-slate-400'
                }`}
              >
                {item.label}
              </span>
              {active && (
                <span className="absolute bottom-1 w-8 h-[2.5px] rounded-full bg-gradient-to-r from-[#635bff] to-[#8b5cf6]" />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/* ========================================================================= */
/* 2. HOME DASHBOARD (Hero Panda + Quick Actions + Our Batches + Subjects)   */
/* ========================================================================= */

export function StudyAceHomeDashboard({
  displayName,
  siteKeyEnabled,
  hasActiveKeySession,
  keyLiveCountdown,
  onOpenKeyGate,
  enrolledBatches,
  allBatches,
  activeStudyBatch,
  onSelectStudyBatch,
  onOpenBatch,
  onExploreBatches,
  onOpenNextToppers,
  onOpenAllTests,
  onOpenNotes,
  onOpenDownloads,
  onOpenDoubtSolver,
  todaySchedule,
  showAllTodayClasses,
  onToggleShowAllTodayClasses,
  onPlayScheduleEvent,
  getScheduleLiveState,
  formatEventTime,
  watchHistory,
  onPlayHistoryItem,
  onRemoveHistoryItem,
  onClearWatchHistory,
}: {
  displayName: string;
  siteKeyEnabled: boolean;
  hasActiveKeySession: boolean;
  keyLiveCountdown: string;
  onOpenKeyGate: () => void;
  enrolledBatches: VidCloudBatch[];
  allBatches: VidCloudBatch[];
  activeStudyBatch: VidCloudBatch | null;
  onSelectStudyBatch: (batchId: string) => void;
  onOpenBatch: (batch: VidCloudBatch) => void;
  onExploreBatches: () => void;
  onOpenNextToppers: () => void;
  onOpenAllTests: () => void;
  onOpenNotes: () => void;
  onOpenDownloads: () => void;
  onOpenDoubtSolver: () => void;
  todaySchedule: VidCloudScheduleItem[];
  showAllTodayClasses: boolean;
  onToggleShowAllTodayClasses: () => void;
  onPlayScheduleEvent: (ev: VidCloudScheduleItem) => void;
  getScheduleLiveState: (ev: VidCloudScheduleItem) => { isLive: boolean; isEnded: boolean };
  formatEventTime: (raw?: string) => string;
  watchHistory: WatchHistoryCardItem[];
  onPlayHistoryItem: (item: WatchHistoryCardItem) => void;
  onRemoveHistoryItem: (id: string) => void;
  onClearWatchHistory: () => void;
}) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const todaySectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!dropdownOpen) return;
    const onOutside = (e: MouseEvent | TouchEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
    };
  }, [dropdownOpen]);

  const greetingName = useMemo(() => {
    const clean = (displayName || '').trim();
    if (!clean || /^student$/i.test(clean)) return 'Student';
    return clean.split(/\s+/)[0];
  }, [displayName]);

  const featuredBatches = useMemo(() => {
    const merged: VidCloudBatch[] = [];
    const seen = new Set<string>();
    for (const b of [...enrolledBatches, ...allBatches]) {
      if (!b?.batch_id || seen.has(b.batch_id)) continue;
      seen.add(b.batch_id);
      merged.push(b);
      if (merged.length >= 4) break;
    }
    return merged;
  }, [enrolledBatches, allBatches]);

  const SPRING_BOUNCE = { type: 'spring' as const, stiffness: 420, damping: 24, mass: 0.8 };

  const offerings: Array<{
    id: string;
    label: string;
    badge?: string;
    iconBg: string;
    icon: ReactNode;
    onClick: () => void;
  }> = [
    {
      id: 'all-classes',
      label: 'All Classes',
      iconBg: 'bg-[#ffe4df] dark:bg-[#ffe4df]',
      icon: <Tv className="w-6 h-6 text-[#e1493e] stroke-[2.2]" />,
      onClick: () => {
        hapticTap();
        if (activeStudyBatch) onOpenBatch(activeStudyBatch);
        else onExploreBatches();
      },
    },
    {
      id: 'all-tests',
      label: 'All Tests',
      iconBg: 'bg-[#ffe3f1] dark:bg-[#ffe3f1]',
      icon: <Clock className="w-6 h-6 text-[#ec4899] stroke-[2.3]" />,
      onClick: () => {
        hapticTap();
        onOpenAllTests();
      },
    },
    {
      id: 'community',
      label: 'Community',
      badge: 'NEW',
      iconBg: 'bg-[#eee5ff] dark:bg-[#eee5ff]',
      icon: <Users className="w-6 h-6 text-[#8b5cf6] stroke-[2.2]" />,
      onClick: () => {
        hapticTap();
        onOpenDoubtSolver();
      },
    },
    {
      id: 'books',
      label: 'Pi',
      badge: 'NEW',
      iconBg: 'bg-[#9d8f44] dark:bg-[#9d8f44]',
      icon: <span className="font-serif italic font-bold text-[24px] leading-none text-white">pi</span>,
      onClick: () => {
        hapticTap();
        onOpenNotes();
      },
    },
  ];

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SPRING_BOUNCE}
      className="flex flex-col gap-5 sm:gap-6"
    >
      {/* Compact Access Key Row (only when enabled) */}
      {siteKeyEnabled && (
        <button
          type="button"
          onClick={() => {
            hapticTap();
            onOpenKeyGate();
          }}
          className="sa-bouncy-press w-full rounded-2xl sr-card sa-card-interactive px-4 py-2.5 flex items-center justify-between gap-2 cursor-pointer text-left"
        >
          <div className="min-w-0 flex items-center gap-2.5">
            <Clock
              className={`w-4 h-4 shrink-0 ${
                hasActiveKeySession && keyLiveCountdown
                  ? 'text-emerald-500'
                  : 'text-[#635bff] dark:text-[#8b85ff]'
              }`}
            />
            <span className="text-[13px] font-semibold text-slate-900 dark:text-white truncate tabular-nums">
              {hasActiveKeySession && keyLiveCountdown
                ? `Access Active · ${keyLiveCountdown}`
                : 'Unlock HD Live Classes with Access Key'}
            </span>
          </div>
          <span
            className={`text-[11.5px] font-bold px-3 py-1 rounded-lg shrink-0 ${
              hasActiveKeySession && keyLiveCountdown
                ? 'sr-surface text-slate-700 dark:text-slate-200'
                : 'sa-btn-cyan'
            }`}
          >
            {hasActiveKeySession && keyLiveCountdown ? 'Manage' : 'Get Key'}
          </span>
        </button>
      )}

      {/* YOUR BATCH Gradient Hero Card (Exact Match Screenshot 14:48) */}
      <section
        ref={dropdownRef}
        className="relative -mx-3 sm:mx-0 sm:rounded-[20px] px-4 sm:px-6 py-5 sm:py-6 bg-gradient-to-br from-[#231942] via-[#1b1636] to-[#121526] border-b sm:border border-indigo-400/20 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
      >
        <div className="flex items-center gap-2 mb-1.5">
          <span className="text-[11.5px] font-bold tracking-[0.14em] uppercase text-indigo-200/80">
            YOUR BATCH
          </span>
          <Crown className="w-4 h-4 text-amber-400 fill-amber-400 shrink-0" />
        </div>

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0 max-w-full">
            <button
              type="button"
              onClick={() => {
                hapticTap();
                if (activeStudyBatch) onOpenBatch(activeStudyBatch);
                else onExploreBatches();
              }}
              className="font-display text-[21px] sm:text-[26px] font-extrabold text-white tracking-tight truncate cursor-pointer hover:text-indigo-200 transition-colors text-left"
            >
              {activeStudyBatch?.name || (enrolledBatches.length > 0 ? enrolledBatches[0].name : 'Pick Your Batch')}
            </button>
            <button
              type="button"
              onClick={() => {
                hapticTap();
                setDropdownOpen((v) => !v);
              }}
              aria-label="Switch active batch"
              className="w-8 h-8 rounded-full bg-white/12 hover:bg-white/20 border border-white/15 flex items-center justify-center text-white shrink-0 cursor-pointer sa-bouncy-press"
            >
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-200 ${
                  dropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
          {greetingName && greetingName !== 'Student' && (
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[12px] font-semibold text-indigo-200/85">
              <span>Hi, {greetingName}</span>
              <AppleEmoji name="wave" className="w-4 h-4" />
            </span>
          )}
        </div>

        {dropdownOpen && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={SPRING_BOUNCE}
            className="absolute left-4 right-4 sm:right-auto sm:w-[330px] top-[calc(100%-6px)] z-30 rounded-2xl hex-glass-popover divide-y divide-indigo-50 dark:divide-indigo-400/10 max-h-[270px] overflow-y-auto"
          >
            {(enrolledBatches.length > 0 ? enrolledBatches : allBatches.slice(0, 12)).map((b) => {
              const selected = activeStudyBatch?.batch_id === b.batch_id;
              return (
                <button
                  key={`home_dd_${b.batch_id}`}
                  type="button"
                  onClick={() => {
                    hapticTap();
                    onSelectStudyBatch(b.batch_id);
                    setDropdownOpen(false);
                  }}
                  className={`w-full px-3.5 py-2.5 text-left text-[13px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    selected
                      ? 'bg-indigo-50 dark:bg-[#635bff]/20 font-semibold text-[#4f46e5] dark:text-[#a5b4fc]'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-indigo-50/50 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="truncate">{b.name}</span>
                  {selected && <Check className="w-4 h-4 shrink-0" />}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setDropdownOpen(false);
                onExploreBatches();
              }}
              className="w-full px-3.5 py-2.5 text-left text-[13px] font-bold text-[#635bff] dark:text-[#8b85ff] hover:bg-indigo-50/50 dark:hover:bg-white/[0.04] flex items-center justify-between cursor-pointer"
            >
              <span>Browse All Batches</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </section>

      {/* Batch Offerings — 2x2 Grid (Exact Match Screenshot 14:48) */}
      <section aria-label="Batch Offerings" className="flex flex-col gap-3.5 px-0.5">
        <div className="flex items-center gap-2.5">
          <span className="w-[4px] h-5 rounded-full bg-gradient-to-b from-[#635bff] to-[#38bdf8] shrink-0" />
          <h2 className="font-display text-[19px] sm:text-[21px] font-extrabold text-slate-950 dark:text-white tracking-tight">
            Batch Offerings
          </h2>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {offerings.map((item, idx) => (
            <motion.button
              key={item.id}
              type="button"
              initial={{ opacity: 0, y: 14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              whileTap={{ scale: 0.94 }}
              transition={{ ...SPRING_BOUNCE, delay: idx * 0.04 }}
              onClick={item.onClick}
              className="relative rounded-[18px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] hover:border-[#635bff]/50 dark:hover:border-[#635bff]/50 shadow-[0_6px_22px_rgba(30,27,75,0.06)] dark:shadow-[0_8px_24px_rgba(0,0,0,0.34)] p-4 sm:p-5 flex flex-col items-start gap-3.5 text-left cursor-pointer transition-colors"
            >
              {item.badge && (
                <span className="absolute -top-2.5 left-0 px-2.5 py-0.5 rounded-md bg-gradient-to-r from-[#22c55e] to-[#10b981] text-white text-[10px] font-extrabold tracking-wide uppercase shadow-sm">
                  {item.badge}
                </span>
              )}
              <span className={`w-14 h-14 rounded-[16px] flex items-center justify-center shadow-sm ${item.iconBg}`}>
                {item.icon}
              </span>
              <span className="font-display text-[15.5px] sm:text-[16.5px] font-extrabold text-slate-900 dark:text-white leading-tight">
                {item.label}
              </span>
            </motion.button>
          ))}
        </div>
      </section>

      {/* Upcoming Events (Exact Match Screenshot 14:48) */}
      <section
        ref={todaySectionRef}
        className="rounded-[20px] bg-white dark:bg-[#121526] border border-indigo-100 dark:border-white/[0.08] shadow-[0_6px_22px_rgba(30,27,75,0.06)] dark:shadow-[0_8px_26px_rgba(0,0,0,0.36)] p-4 sm:p-5 flex flex-col gap-4 scroll-mt-20"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-[4px] h-5 rounded-full bg-gradient-to-b from-[#635bff] to-[#38bdf8] shrink-0" />
            <h2 className="font-display text-[18px] sm:text-[20px] font-extrabold text-slate-950 dark:text-white tracking-tight">
              Upcoming Events ( {todaySchedule.length} )
            </h2>
          </div>
          {activeStudyBatch && (
            <button
              type="button"
              onClick={() => onOpenBatch(activeStudyBatch)}
              className="text-[12.5px] font-bold text-[#635bff] dark:text-[#8b85ff] hover:underline cursor-pointer shrink-0"
            >
              All Classes →
            </button>
          )}
        </div>

        {todaySchedule.length === 0 ? (
          <div className="py-10 px-4 flex flex-col items-center justify-center gap-3 text-center">
            <CalendarX className="w-11 h-11 text-slate-400 dark:text-slate-500 stroke-[1.6]" />
            <p className="text-[14.5px] font-medium text-slate-500 dark:text-slate-400">
              No live classes scheduled
            </p>
          </div>
        ) : (
          <>
            <div
              className={
                showAllTodayClasses
                  ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3'
                  : 'flex items-stretch gap-3 overflow-x-auto pb-1 no-scrollbar'
              }
            >
              {todaySchedule.map((ev, idx) => {
                const { isLive, isEnded } = getScheduleLiveState(ev);
                const teacherName = ev.teacherName || ev.videoDetails?.name || ev.topic || 'Faculty';
                const teacherImg = ev.teacherImage || ev.videoDetails?.image || activeStudyBatch?.photo || '';
                const timeLabel = formatEventTime(ev.startTime);

                return (
                  <motion.button
                    key={`${ev._id || 'today'}_${idx}`}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={SPRING_BOUNCE}
                    onClick={() => onPlayScheduleEvent(ev)}
                    className={`${
                      showAllTodayClasses ? 'w-full' : 'w-[192px] sm:w-[220px] shrink-0'
                    } rounded-xl sr-surface sa-card-interactive p-2.5 flex flex-col gap-2 text-left cursor-pointer`}
                  >
                    <div className="relative rounded-lg overflow-hidden bg-slate-100 dark:bg-[#0d1122]">
                      <div className="aspect-[16/9] w-full flex items-center justify-center overflow-hidden">
                        <SmartImage
                          src={teacherImg}
                          alt={teacherName}
                          variant="lecture"
                          className="w-full h-full object-contain object-bottom"
                        />
                      </div>
                      <div className="bg-slate-900/90 text-white px-2 py-1 text-center text-[11.5px] font-semibold truncate">
                        {teacherName}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1.5 px-0.5">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase text-white ${
                          isLive ? 'bg-rose-500' : isEnded ? 'bg-emerald-500' : 'bg-[#635bff]'
                        }`}
                      >
                        {isLive ? 'LIVE' : isEnded ? 'DONE' : 'UPCOMING'}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                        <Clock className="w-3 h-3" />
                        <span>{timeLabel}</span>
                      </span>
                    </div>
                    <p className="text-[12.5px] font-bold text-slate-900 dark:text-white truncate px-0.5">
                      {ev.subjectId?.name || ev.topic || 'Scheduled Class'}
                    </p>
                  </motion.button>
                );
              })}
            </div>
            {todaySchedule.length > 2 && (
              <button
                type="button"
                onClick={onToggleShowAllTodayClasses}
                className="h-[36px] px-4 rounded-xl sa-btn-cyan text-[12.5px] font-bold inline-flex items-center gap-1.5 mx-auto cursor-pointer"
              >
                <span>{showAllTodayClasses ? 'Collapse Classes' : 'View All Classes'}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${showAllTodayClasses ? 'rotate-180' : ''}`}
                />
              </button>
            )}
          </>
        )}
      </section>

      {/* Platforms & Quick Links */}
      <section aria-label="Platforms" className="flex flex-col gap-3 px-0.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-[4px] h-5 rounded-full bg-gradient-to-b from-[#635bff] to-[#38bdf8] shrink-0" />
            <h2 className="font-display text-[18px] sm:text-[19px] font-extrabold text-slate-950 dark:text-white tracking-tight">
              Platforms
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              hapticTap();
              onExploreBatches();
            }}
            className="text-[12.5px] font-bold text-[#635bff] dark:text-[#8b85ff] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>All Batches</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <motion.button
            type="button"
            whileTap={{ scale: 0.95 }}
            transition={SPRING_BOUNCE}
            onClick={() => {
              hapticTap();
              onExploreBatches();
            }}
            className="rounded-2xl bg-gradient-to-br from-[#3730a3] via-[#5349e6] to-[#635bff] p-3.5 text-left shadow-[0_8px_20px_rgba(99,91,255,0.28)] cursor-pointer flex items-center gap-3"
          >
            <img
              src="/logos/pw-logo.png"
              alt="Physics Wallah"
              className="w-10 h-10 rounded-xl object-cover bg-white ring-2 ring-white/35 shrink-0"
            />
            <div className="min-w-0">
              <p className="font-display text-[13.5px] font-extrabold text-white truncate">Physics Wallah</p>
              <p className="text-[11px] font-semibold text-indigo-100/85 truncate">Live + Batches</p>
            </div>
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.95 }}
            transition={SPRING_BOUNCE}
            onClick={() => {
              hapticTap();
              onOpenNextToppers();
            }}
            className="rounded-2xl bg-gradient-to-br from-[#0f766e] via-[#0d9488] to-[#10b981] p-3.5 text-left shadow-[0_8px_20px_rgba(13,148,136,0.28)] cursor-pointer flex items-center gap-3"
          >
            <img
              src="/logos/nexttoppers-logo.png"
              alt="Next Toppers"
              className="w-10 h-10 rounded-xl object-cover bg-white ring-2 ring-white/35 shrink-0"
            />
            <div className="min-w-0">
              <p className="font-display text-[13.5px] font-extrabold text-white truncate">Next Toppers</p>
              <p className="text-[11px] font-semibold text-emerald-100/85 truncate">Class 9–12</p>
            </div>
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.95 }}
            transition={SPRING_BOUNCE}
            onClick={() => {
              hapticTap();
              onOpenNotes();
            }}
            className="rounded-2xl bg-gradient-to-br from-[#ea580c] to-[#f59e0b] p-3.5 text-left shadow-[0_8px_20px_rgba(245,158,11,0.24)] cursor-pointer flex items-center gap-3"
          >
            <span className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
              <AppleEmoji name="books" className="w-6 h-6" />
            </span>
            <div className="min-w-0">
              <p className="font-display text-[13.5px] font-extrabold text-white truncate">Books</p>
              <p className="text-[11px] font-semibold text-amber-50/90 truncate">Free PDFs</p>
            </div>
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.95 }}
            transition={SPRING_BOUNCE}
            onClick={() => {
              hapticTap();
              onOpenDownloads();
            }}
            className="rounded-2xl bg-gradient-to-br from-[#1d4ed8] to-[#0ea5e9] p-3.5 text-left shadow-[0_8px_20px_rgba(14,165,233,0.26)] cursor-pointer flex items-center gap-3"
          >
            <span className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
              <Download className="w-5 h-5 text-white" />
            </span>
            <div className="min-w-0">
              <p className="font-display text-[13.5px] font-extrabold text-white truncate">Downloads</p>
              <p className="text-[11px] font-semibold text-sky-100/90 truncate">Offline Ready</p>
            </div>
          </motion.button>
        </div>
      </section>

      {/* Continue Watching (Real Watch History) */}
      {watchHistory.length > 0 && (
        <section className="sr-card rounded-[20px] p-4 sm:p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="w-4.5 h-4.5 text-[#635bff] dark:text-[#8b85ff]" />
              <h2 className="font-display text-[17px] font-extrabold text-slate-950 dark:text-white">
                Continue Watching
              </h2>
            </div>
            <button
              type="button"
              onClick={onClearWatchHistory}
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-500 dark:text-slate-400 hover:text-rose-500 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
          <div className="flex items-stretch gap-3 overflow-x-auto pb-1 no-scrollbar">
            {watchHistory.map((entry) => (
              <div
                key={`home_hist_${entry.id}`}
                className="w-[196px] sm:w-[220px] shrink-0 rounded-xl sr-surface sa-card-interactive overflow-hidden relative flex flex-col"
              >
                <button
                  type="button"
                  onClick={() => onPlayHistoryItem(entry)}
                  className="w-full text-left cursor-pointer flex flex-col flex-1"
                >
                  <div className="w-full aspect-video bg-slate-100 dark:bg-[#0d1122] relative flex items-center justify-center overflow-hidden">
                    {entry.poster ? (
                      <SmartImage
                        src={entry.poster}
                        alt={entry.title}
                        variant="lecture"
                        className="w-full h-full object-contain object-center"
                      />
                    ) : null}
                    <span className="absolute inset-0 flex items-center justify-center bg-slate-950/25">
                      <span className="w-9 h-9 rounded-full bg-[#635bff] text-white flex items-center justify-center shadow">
                        <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                      </span>
                    </span>
                  </div>
                  <div className="p-2.5">
                    <p className="text-[12.5px] font-bold text-slate-900 dark:text-white line-clamp-2 leading-snug">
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
                    onRemoveHistoryItem(entry.id);
                  }}
                  aria-label="Remove from history"
                  className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-slate-950/75 text-white flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </motion.div>
  );
}

/* ========================================================================= */
/* 3. LEADERBOARD VIEW (Segmented Tabs + Podium + Ranked Rows + Real API)    */
/* ========================================================================= */

export function StudyAceLeaderboardView({
  currentUsername,
  onBack,
  onExploreBatches,
}: {
  currentUsername: string;
  onBack: () => void;
  onExploreBatches: () => void;
}) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterTier, setFilterTier] = useState<'all' | 'top' | 'streak' | 'active'>('all');
  const [copiedShare, setCopiedShare] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchApiJson<{ ok?: boolean; entries?: LeaderboardEntry[] }>('/api/leaderboard')
      .then(({ data }) => {
        if (cancelled) return;
        setEntries(Array.isArray(data?.entries) ? data.entries : []);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setEntries([]);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    const list = [...entries];
    if (filterTier === 'streak') {
      list.sort((a, b) => b.dailyStreak - a.dailyStreak || b.xp - a.xp);
    } else if (filterTier === 'active') {
      list.sort((a, b) => b.lecturesWatched - a.lecturesWatched || b.xp - a.xp);
    } else if (filterTier === 'top') {
      list.sort((a, b) => b.level - a.level || b.xp - a.xp);
    }
    return list;
  }, [entries, filterTier]);

  const topThree = filtered.slice(0, 3);
  const rest = filtered.slice(3);

  const avatarFor = (entry: LeaderboardEntry, idx: number) => {
    if (idx === 0) return AVATAR_BOY_1;
    if (idx === 1) return AVATAR_BOY_2;
    if (idx === 2) return AVATAR_GIRL;
    return pickStudentAvatar(entry.username || entry.displayName);
  };

  const handleShare = () => {
    hapticTap();
    const shareUrl = `${window.location.origin}/leaderboard`;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(shareUrl).catch(() => {});
    }
    setCopiedShare(true);
    window.setTimeout(() => setCopiedShare(false), 1800);
  };

  const podiumSlots = [
    {
      entry: topThree[1],
      place: 2,
      avatar: topThree[1] ? avatarFor(topThree[1], 1) : AVATAR_BOY_2,
      crownCls: 'text-slate-400',
      pillarCls:
        'bg-gradient-to-b from-slate-200 to-slate-100 dark:from-slate-700/70 dark:to-slate-800/70 h-[126px] sm:h-[146px]',
      ringCls: 'ring-slate-300 dark:ring-slate-500',
      badgeCls: 'bg-slate-200/90 text-slate-700 dark:bg-slate-600 dark:text-slate-100',
    },
    {
      entry: topThree[0],
      place: 1,
      avatar: topThree[0] ? avatarFor(topThree[0], 0) : AVATAR_BOY_1,
      crownCls: 'text-amber-400',
      pillarCls:
        'bg-gradient-to-b from-[#fde047] via-[#fde68a] to-[#fef3c7] dark:from-amber-500/45 dark:to-amber-600/20 h-[156px] sm:h-[178px]',
      ringCls: 'ring-amber-400',
      badgeCls: 'bg-amber-400/90 text-amber-950',
    },
    {
      entry: topThree[2],
      place: 3,
      avatar: topThree[2] ? avatarFor(topThree[2], 2) : AVATAR_GIRL,
      crownCls: 'text-amber-600',
      pillarCls:
        'bg-gradient-to-b from-[#fed7aa] to-[#ffedd5] dark:from-orange-500/35 dark:to-orange-600/15 h-[112px] sm:h-[130px]',
      ringCls: 'ring-orange-300 dark:ring-orange-500/60',
      badgeCls: 'bg-orange-200/90 text-orange-900 dark:bg-orange-500/40 dark:text-orange-100',
    },
  ];

  return (
    <div className="max-w-3xl mx-auto flex flex-col gap-5">
      {/* Screen Header */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <button
          type="button"
          onClick={onBack}
          aria-label="Go back"
          className="w-10 h-10 rounded-full hover:bg-indigo-50 dark:hover:bg-white/10 flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h1 className="font-display text-[22px] sm:text-[25px] font-extrabold text-slate-950 dark:text-white tracking-tight">
          Leaderboard
        </h1>
        <button
          type="button"
          onClick={handleShare}
          aria-label="Share leaderboard"
          className="w-10 h-10 rounded-full hover:bg-indigo-50 dark:hover:bg-white/10 flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          {copiedShare ? <Check className="w-5 h-5 text-emerald-600" /> : <Share2 className="w-5 h-5" />}
        </button>
      </div>

      {/* Segmented Filter Chips */}
      <div className="grid grid-cols-4 gap-2">
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'top', label: 'Top XP' },
            { id: 'streak', label: 'Streaks' },
            { id: 'active', label: 'Lectures' },
          ] as const
        ).map((tab) => {
          const active = filterTier === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                hapticTap();
                setFilterTier(tab.id);
              }}
              className={`h-[40px] rounded-full text-[13px] font-bold cursor-pointer transition-all ${
                active
                  ? 'sa-btn-cyan'
                  : 'bg-[#eef0fb] dark:bg-[#191f38] text-slate-700 dark:text-slate-200 hover:bg-indigo-100/70 dark:hover:bg-[#232a4a]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="flex flex-col gap-3 py-4">
          <div className="h-[220px] rounded-3xl sa-skeleton-block" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[58px] rounded-2xl sa-skeleton-block" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="sr-card rounded-3xl py-12 px-6 text-center flex flex-col items-center gap-3">
          <span className="w-16 h-16 rounded-2xl bg-indigo-50 dark:bg-indigo-500/15 text-[#4f46e5] dark:text-[#818cf8] flex items-center justify-center">
            <Users className="w-8 h-8" />
          </span>
          <h2 className="font-display text-[19px] font-extrabold text-slate-900 dark:text-white">
            No ranked students yet
          </h2>
          <p className="text-[13.5px] text-slate-500 dark:text-slate-400 max-w-sm">
            Watch lectures and earn XP to take the #1 spot on the live Study Ace leaderboard.
          </p>
          <button
            type="button"
            onClick={onExploreBatches}
            className="mt-1 h-[42px] px-6 rounded-full sa-btn-cyan text-[13.5px] font-bold cursor-pointer"
          >
            Start Watching
          </button>
        </div>
      ) : (
        <>
          {/* Top 3 Podium */}
          <div className="pt-8 px-1 grid grid-cols-3 items-end gap-2 sm:gap-4">
            {podiumSlots.map((slot) => {
              const e = slot.entry;
              if (!e) {
                return (
                  <div
                    key={`empty_slot_${slot.place}`}
                    className={`rounded-t-2xl border border-dashed border-slate-300 dark:border-slate-700 flex flex-col items-center justify-center ${
                      slot.place === 1 ? 'h-[150px]' : 'h-[112px]'
                    }`}
                  >
                    <span className="text-[16px] font-extrabold text-slate-400">#{slot.place}</span>
                    <span className="text-[11px] font-medium text-slate-400">Open</span>
                  </div>
                );
              }
              return (
                <div key={`podium_${e.username}`} className="flex flex-col items-center">
                  <div className="relative mb-2.5 flex flex-col items-center">
                    {slot.place === 1 ? (
                      <AppleEmoji name="crown" className="w-7 h-7 -mb-1.5 z-10" />
                    ) : (
                      <Award className={`w-6 h-6 -mb-1.5 z-10 fill-current ${slot.crownCls}`} />
                    )}
                    <img
                      src={slot.avatar}
                      alt={e.displayName}
                      className={`rounded-full object-cover ring-[3.5px] shadow-md ${slot.ringCls} ${
                        slot.place === 1 ? 'w-[74px] h-[74px] sm:w-[86px] sm:h-[86px]' : 'w-[62px] h-[62px] sm:w-[70px] sm:h-[70px]'
                      }`}
                    />
                  </div>
                  <div
                    className={`w-full rounded-t-2xl px-2 pt-3 pb-3 flex flex-col items-center justify-start gap-1 shadow-sm ${slot.pillarCls}`}
                  >
                    <span className={`w-7 h-7 rounded-full text-[13px] font-extrabold flex items-center justify-center tabular-nums ${slot.badgeCls}`}>
                      {slot.place}
                    </span>
                    <p className="text-[13px] sm:text-[14.5px] font-extrabold text-slate-900 dark:text-white truncate max-w-full">
                      {e.displayName}
                    </p>
                    <p className="text-[15px] sm:text-[17px] font-extrabold text-slate-900 dark:text-white tabular-nums">
                      {e.xp.toLocaleString()} XP
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Remaining Ranked List */}
          {rest.length > 0 && (
            <div className="flex flex-col gap-2">
              {rest.map((row, i) => {
                const isMe = row.username === currentUsername;
                return (
                  <div
                    key={row.username}
                    className={`rounded-2xl px-3.5 py-2.5 flex items-center gap-3 border transition-colors ${
                      isMe
                        ? 'bg-indigo-50 border-indigo-300 dark:bg-indigo-500/18 dark:border-indigo-400/45'
                        : 'bg-white border-indigo-100/70 dark:bg-[#13172a] dark:border-indigo-400/15'
                    }`}
                  >
                    <span className="w-6 text-[14px] font-extrabold text-slate-700 dark:text-slate-200 tabular-nums shrink-0">
                      {i + 4}
                    </span>
                    <img
                      src={avatarFor(row, i + 3)}
                      alt={row.displayName}
                      className="w-9 h-9 rounded-full object-cover shrink-0 ring-2 ring-indigo-100 dark:ring-indigo-400/20"
                    />
                    <span className="flex-1 min-w-0 font-bold text-[14px] text-slate-900 dark:text-white truncate">
                      {row.displayName}
                      {isMe ? ' (You)' : ''}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[12.5px] font-bold text-orange-500 tabular-nums shrink-0">
                      <AppleEmoji name="fire" className="w-4 h-4" />
                      {row.dailyStreak}d
                    </span>
                    <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300 text-[12.5px] font-extrabold tabular-nums shrink-0">
                      {row.xp.toLocaleString()} XP
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Bottom Motivational Banner */}
      <button
        type="button"
        onClick={onExploreBatches}
        className="w-full rounded-2xl bg-gradient-to-r from-[#4f46e5] to-[#7c3aed] px-5 py-4 flex items-center justify-between gap-4 text-left shadow-[0_10px_24px_rgba(79,70,229,0.28)] cursor-pointer hover:brightness-105 transition-all"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <span className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <AppleEmoji name="trophy" className="w-7 h-7" />
          </span>
          <div className="min-w-0">
            <p className="font-display text-[16px] font-extrabold text-white leading-tight">
              Are you next?
            </p>
            <p className="text-[12.5px] text-indigo-100 font-medium mt-0.5">
              Give your best!
            </p>
          </div>
        </div>
        <ArrowRight className="w-5 h-5 text-white shrink-0" />
      </button>
    </div>
  );
}

/* ========================================================================= */
/* 4. DOWNLOADS VIEW (Indigo Banner + Content Rows + 3 GB Meter)             */
/* ========================================================================= */

export function StudyAceDownloadsView({
  offlineBooks,
  offlineDownloads,
  offlineNotesOnly,
  offlineStorageStats,
  activeBookDownloads,
  activeBgDownloads,
  loadingDownloads,
  quotaAlertMessage,
  onDismissQuotaAlert,
  onBack,
  onBrowseBooks,
  onPlayOfflineLecture,
  onDeleteOfflineLecture,
  onOpenOfflinePdf,
  onDeleteOfflinePdf,
  onRetryBookDownload,
  onCancelBookDownload,
  onDismissBookDownload,
  onRetryBgDownload,
  onCancelBgDownload,
}: {
  offlineBooks: OfflinePdfSummary[];
  offlineDownloads: OfflineLectureSummary[];
  offlineNotesOnly: OfflinePdfSummary[];
  offlineStorageStats: OfflineStorageSummary;
  activeBookDownloads: BookDownloadJob[];
  activeBgDownloads: ActiveBackgroundDownload[];
  loadingDownloads: boolean;
  quotaAlertMessage: string | null;
  onDismissQuotaAlert: () => void;
  onBack: () => void;
  onBrowseBooks: () => void;
  onPlayOfflineLecture: (item: OfflineLectureSummary) => void;
  onDeleteOfflineLecture: (id: string) => void;
  onOpenOfflinePdf: (item: OfflinePdfSummary, mode: 'offline' | 'online') => void;
  onDeleteOfflinePdf: (id: string) => void;
  onRetryBookDownload: (id: string) => void;
  onCancelBookDownload: (id: string) => void;
  onDismissBookDownload: (id: string) => void;
  onRetryBgDownload: (id: string) => void;
  onCancelBgDownload: (id: string) => void;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const q = searchQuery.trim().toLowerCase();
  const filteredBooks = q ? offlineBooks.filter((b) => b.title.toLowerCase().includes(q)) : offlineBooks;
  const filteredVideos = q ? offlineDownloads.filter((v) => v.title.toLowerCase().includes(q)) : offlineDownloads;
  const filteredNotes = q ? offlineNotesOnly.filter((n) => n.title.toLowerCase().includes(q)) : offlineNotesOnly;
  const totalSaved = offlineBooks.length + offlineDownloads.length + offlineNotesOnly.length;

  return (
    <div className="max-w-3xl mx-auto flex flex-col gap-5">
      {/* Screen Header */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <button
          type="button"
          onClick={onBack}
          aria-label="Go back"
          className="w-10 h-10 rounded-full hover:bg-indigo-50 dark:hover:bg-white/10 flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h1 className="font-display text-[22px] sm:text-[25px] font-extrabold text-slate-950 dark:text-white tracking-tight">
          Downloads
        </h1>
        <button
          type="button"
          onClick={() => {
            hapticTap();
            setSearchOpen((v) => !v);
            if (searchOpen) setSearchQuery('');
          }}
          aria-label="Search downloads"
          className="w-10 h-10 rounded-full hover:bg-indigo-50 dark:hover:bg-white/10 flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          {searchOpen ? <X className="w-5 h-5" /> : <Search className="w-5 h-5" />}
        </button>
      </div>

      {searchOpen && (
        <div className="sr-card rounded-2xl px-3.5 py-2 flex items-center gap-2.5">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search offline books, lectures, or PDFs…"
            className="flex-1 bg-transparent text-[14px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Downloads Hero Banner */}
      <section className="relative rounded-[22px] overflow-hidden min-h-[160px] sm:min-h-[188px] bg-gradient-to-r from-[#312e81] via-[#4f46e5] to-[#7c3aed] shadow-[0_14px_30px_rgba(79,70,229,0.25)] flex items-center">
        <img
          src={DOWNLOADS_HERO_ART}
          alt="Offline downloads illustration"
          className="absolute inset-0 w-full h-full object-cover object-right pointer-events-none select-none"
        />
        <div
          className="absolute inset-0 bg-gradient-to-r from-[#312e81]/92 via-[#4338ca]/74 to-transparent pointer-events-none"
          aria-hidden="true"
        />
        <div className="relative z-10 p-5 sm:p-7 max-w-[66%] flex flex-col gap-1.5">
          <span className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center text-white mb-1">
            <Download className="w-5 h-5 stroke-[2.4]" />
          </span>
          <h2 className="font-display text-[21px] sm:text-[26px] font-extrabold text-white leading-tight">
            Your Downloads
          </h2>
          <p className="text-[12.5px] sm:text-[14px] text-indigo-100 font-medium">
            Access anytime, offline · {totalSaved} saved
          </p>
        </div>
      </section>

      {/* 3 GB Storage Meter */}
      <div className="sr-card rounded-2xl p-4 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-500/20 text-[#4f46e5] dark:text-[#a5b4fc] flex items-center justify-center shrink-0">
              <HardDrive className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[13.5px] font-bold text-slate-900 dark:text-white tabular-nums">
                {formatOfflineBytes(offlineStorageStats.usedBytes)} / 3.00 GB used
              </p>
              <p className="text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                {formatOfflineBytes(offlineStorageStats.remainingBytes)} free
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBrowseBooks}
            className="h-[34px] px-3 rounded-xl sr-surface text-[12px] font-bold text-[#4f46e5] dark:text-[#a5b4fc] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Books</span>
          </button>
        </div>
        <div className="w-full h-2 rounded-full bg-indigo-100 dark:bg-indigo-950/60 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              offlineStorageStats.percent >= 95
                ? 'bg-rose-500'
                : offlineStorageStats.percent >= 80
                  ? 'bg-amber-500'
                  : 'bg-gradient-to-r from-[#4f46e5] to-[#7c3aed]'
            }`}
            style={{ width: `${Math.max(offlineStorageStats.usedBytes > 0 ? 3 : 0, offlineStorageStats.percent)}%` }}
          />
        </div>
      </div>

      {quotaAlertMessage && (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-500/35 bg-rose-50 dark:bg-rose-500/12 p-3.5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-display text-[14px] font-bold text-rose-700 dark:text-rose-300">
              3 GB Storage Limit Reached
            </p>
            <p className="text-[12.5px] text-rose-600 dark:text-rose-200 mt-0.5">{quotaAlertMessage}</p>
          </div>
          <button
            type="button"
            onClick={onDismissQuotaAlert}
            className="w-8 h-8 rounded-lg text-rose-600 dark:text-rose-300 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Active Downloads */}
      {(activeBookDownloads.length > 0 || activeBgDownloads.length > 0) && (
        <div className="flex flex-col gap-2.5">
          <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white px-0.5">
            In Progress
          </h3>
          {activeBookDownloads.map((job) => {
            const pct = Math.min(100, Math.max(0, Math.round(job.percent)));
            const isErr = job.status === 'error' || job.status === 'quota-exceeded';
            return (
              <div key={job.id} className="sr-card rounded-2xl p-3 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                    {job.title}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isErr && (
                      <button
                        type="button"
                        onClick={() => onRetryBookDownload(job.id)}
                        className="px-2.5 py-1 rounded-lg sa-btn-cyan text-[11px] font-bold cursor-pointer"
                      >
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        job.status === 'done' || isErr
                          ? onDismissBookDownload(job.id)
                          : onCancelBookDownload(job.id)
                      }
                      className="px-2.5 py-1 rounded-lg sr-surface text-[11px] font-bold text-rose-500 cursor-pointer"
                    >
                      {job.status === 'done' || isErr ? 'Dismiss' : 'Cancel'}
                    </button>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${isErr ? 'bg-rose-500' : 'bg-[#4f46e5]'}`}
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11.5px] tabular-nums text-slate-500 dark:text-slate-400">
                  <span className="truncate">{job.statusText}</span>
                  <span className="font-bold text-[#4f46e5] dark:text-[#818cf8]">{pct}%</span>
                </div>
              </div>
            );
          })}
          {activeBgDownloads.map((job) => {
            const pct = Math.min(100, Math.max(0, Math.round(job.progress.percent)));
            return (
              <div key={job.id} className="sr-card rounded-2xl p-3 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                    {job.title}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {job.status === 'error' && (
                      <button
                        type="button"
                        onClick={() => onRetryBgDownload(job.id)}
                        className="px-2.5 py-1 rounded-lg sa-btn-cyan text-[11px] font-bold cursor-pointer"
                      >
                        Resume
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onCancelBgDownload(job.id)}
                      className="px-2.5 py-1 rounded-lg sr-surface text-[11px] font-bold text-rose-500 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 overflow-hidden">
                  <div className="h-full rounded-full bg-[#4f46e5]" style={{ width: `${Math.max(4, pct)}%` }} />
                </div>
                <div className="flex items-center justify-between text-[11.5px] tabular-nums text-slate-500 dark:text-slate-400">
                  <span>{formatOfflineBytes(job.progress.bytes)}</span>
                  <span className="font-bold text-[#4f46e5] dark:text-[#818cf8]">{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Downloaded Content List */}
      <section className="flex flex-col gap-3">
        <h2 className="font-display text-[19px] font-extrabold text-slate-950 dark:text-white px-0.5">
          Downloaded Content
        </h2>

        {loadingDownloads ? (
          <div className="flex flex-col gap-2.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-[72px] rounded-2xl sa-skeleton-block" />
            ))}
          </div>
        ) : filteredBooks.length === 0 && filteredVideos.length === 0 && filteredNotes.length === 0 ? (
          <div className="sr-card rounded-2xl py-10 px-6 text-center flex flex-col items-center gap-2.5">
            <span className="w-14 h-14 rounded-2xl bg-indigo-50 dark:bg-indigo-500/15 text-[#4f46e5] dark:text-[#818cf8] flex items-center justify-center">
              <Download className="w-7 h-7" />
            </span>
            <p className="font-display text-[16.5px] font-extrabold text-slate-900 dark:text-white">
              {q ? 'No matching downloads' : 'No downloads yet'}
            </p>
            <p className="text-[13px] text-slate-500 dark:text-slate-400 max-w-xs">
              Save lectures, notes, and books to study anytime without internet.
            </p>
            {!q && (
              <button
                type="button"
                onClick={onBrowseBooks}
                className="mt-1 h-[40px] px-5 rounded-full sa-btn-cyan text-[13px] font-bold cursor-pointer"
              >
                Browse Books
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {filteredBooks.map((bookItem) => (
              <div
                key={bookItem.id}
                className="sr-card sa-card-interactive rounded-2xl p-3 flex items-center gap-3.5"
              >
                <button
                  type="button"
                  onClick={() => onOpenOfflinePdf(bookItem, 'offline')}
                  className="flex items-center gap-3.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <span className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-500/18 text-rose-500 dark:text-rose-300 flex items-center justify-center shrink-0">
                    <FileText className="w-6 h-6" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white truncate">
                      {bookItem.title}
                    </p>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                      {formatOfflineBytes(bookItem.sizeBytes)} · Book PDF
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteOfflinePdf(bookItem.id)}
                  aria-label="Delete book"
                  className="w-9 h-9 rounded-xl sr-surface text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onOpenOfflinePdf(bookItem, 'offline')}
                  aria-label="Open book"
                  className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-[#4f46e5] cursor-pointer shrink-0"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            ))}

            {filteredVideos.map((vid) => (
              <div
                key={vid.id}
                className="sr-card sa-card-interactive rounded-2xl p-3 flex items-center gap-3.5"
              >
                <button
                  type="button"
                  onClick={() => onPlayOfflineLecture(vid)}
                  className="flex items-center gap-3.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <span className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-500/20 text-[#4f46e5] dark:text-[#a5b4fc] flex items-center justify-center shrink-0">
                    <Play className="w-5.5 h-5.5 fill-current ml-0.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white truncate">
                      {vid.title}
                    </p>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                      {formatOfflineBytes(vid.sizeBytes)} · Offline Lecture
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteOfflineLecture(vid.id)}
                  aria-label="Delete lecture"
                  className="w-9 h-9 rounded-xl sr-surface text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onPlayOfflineLecture(vid)}
                  aria-label="Play lecture"
                  className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-[#4f46e5] cursor-pointer shrink-0"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            ))}

            {filteredNotes.map((pdf) => (
              <div
                key={pdf.id}
                className="sr-card sa-card-interactive rounded-2xl p-3 flex items-center gap-3.5"
              >
                <button
                  type="button"
                  onClick={() => onOpenOfflinePdf(pdf, 'offline')}
                  className="flex items-center gap-3.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <span className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-500/18 text-rose-500 dark:text-rose-300 flex items-center justify-center shrink-0">
                    <FileText className="w-6 h-6" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[14.5px] font-bold text-slate-900 dark:text-white truncate">
                      {pdf.title}
                    </p>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                      {formatOfflineBytes(pdf.sizeBytes)} · Notes PDF
                    </p>
                  </div>
                </button>
                {pdf.url && (
                  <button
                    type="button"
                    onClick={() => onOpenOfflinePdf(pdf, 'online')}
                    aria-label="Open online"
                    className="w-9 h-9 rounded-xl sr-surface text-[#4f46e5] dark:text-[#a5b4fc] flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <Globe2 className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDeleteOfflinePdf(pdf.id)}
                  aria-label="Delete PDF"
                  className="w-9 h-9 rounded-xl sr-surface text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Reassurance Footer Row */}
      <div className="rounded-2xl bg-[#eceefb] dark:bg-[#191f38] px-4 py-3.5 flex items-center justify-center gap-2.5 text-center">
        <span className="w-6 h-6 rounded-full bg-[#4f46e5] text-white flex items-center justify-center shrink-0">
          <Check className="w-3.5 h-3.5 stroke-[3]" />
        </span>
        <p className="text-[13px] font-bold text-slate-800 dark:text-slate-100">
          All downloads are saved for offline use
        </p>
      </div>
    </div>
  );
}

/* ========================================================================= */
/* 5. PROFILE VIEW (Avatar + 2x2 Pastel Stats + Subject Mastery + Settings)  */
/* ========================================================================= */

export function StudyAceProfileView({
  profile,
  completedCount,
  enrolledCount,
  watchHistory,
  themePreference,
  onSelectTheme,
  onSaveName,
  onSaveAvatar,
  onOpenHistory,
  onOpenBooks,
  onOpenBatches,
  onOpenFullProfile,
}: {
  profile: StudyAceUserProfile;
  completedCount: number;
  enrolledCount: number;
  watchHistory: WatchHistoryCardItem[];
  themePreference: ThemePreference;
  onSelectTheme: (pref: ThemePreference) => void;
  onSaveName: (name: string) => void;
  onSaveAvatar: (dataUrl?: string) => void;
  onOpenHistory: () => void;
  onOpenBooks: () => void;
  onOpenBatches: () => void;
  onOpenFullProfile: () => void;
}) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(profile.displayName || 'Student');
  const [showSettings, setShowSettings] = useState(false);
  const [serverRankPos, setServerRankPos] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftName(profile.displayName || 'Student');
  }, [profile.displayName]);

  useEffect(() => {
    let cancelled = false;
    fetchApiJson<{ ok?: boolean; entries?: LeaderboardEntry[] }>('/api/leaderboard')
      .then(({ data }) => {
        if (cancelled || !Array.isArray(data?.entries)) return;
        const found = data.entries.find((e) => e.username === profile.username);
        setServerRankPos(found ? found.position : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [profile.username, profile.xp]);

  const rank = useMemo(() => getRankForXp(profile.xp), [profile.xp]);
  const rankPct = useMemo(() => getRankProgressPercent(profile.xp), [profile.xp]);

  const subjectMastery = useMemo(() => {
    const counts = {
      Biology: 0,
      Physics: 0,
      Chemistry: 0,
      Maths: 0,
    };
    for (const h of watchHistory) {
      const hay = `${h.title} ${h.subtitle} ${h.subjectSlug || ''}`.toLowerCase();
      if (/bio|botany|zoology|cell|plant|human|life/.test(hay)) counts.Biology += 1;
      else if (/phys|force|motion|optics|electro|magnet|wave|thermo/.test(hay)) counts.Physics += 1;
      else if (/chem|organic|inorganic|mole|acid|atom|reaction/.test(hay)) counts.Chemistry += 1;
      else if (/math|algebra|calcul|trigo|geomet|number|probab/.test(hay)) counts.Maths += 1;
    }
    const maxRef = Math.max(4, counts.Biology, counts.Physics, counts.Chemistry, counts.Maths);
    return [
      { name: 'Biology', icon: Leaf, color: 'bg-emerald-500', iconCls: 'text-emerald-600 dark:text-emerald-400', count: counts.Biology, pct: counts.Biology ? Math.min(100, Math.round((counts.Biology / maxRef) * 100)) : 0 },
      { name: 'Physics', icon: Atom, color: 'bg-blue-500', iconCls: 'text-blue-600 dark:text-blue-400', count: counts.Physics, pct: counts.Physics ? Math.min(100, Math.round((counts.Physics / maxRef) * 100)) : 0 },
      { name: 'Chemistry', icon: FlaskConical, color: 'bg-amber-500', iconCls: 'text-amber-600 dark:text-amber-400', count: counts.Chemistry, pct: counts.Chemistry ? Math.min(100, Math.round((counts.Chemistry / maxRef) * 100)) : 0 },
      { name: 'Maths', icon: Calculator, color: 'bg-rose-500', iconCls: 'text-rose-500 dark:text-rose-400', count: counts.Maths, pct: counts.Maths ? Math.min(100, Math.round((counts.Maths / maxRef) * 100)) : 0 },
    ];
  }, [watchHistory]);

  const handleAvatarFile = (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 220;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        onSaveAvatar(canvas.toDataURL('image/jpeg', 0.85));
      };
      if (typeof reader.result === 'string') img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const commitName = () => {
    const clean = draftName.replace(/\s+/g, ' ').trim();
    if (clean) onSaveName(clean);
    else setDraftName(profile.displayName || 'Student');
    setEditingName(false);
  };

  return (
    <div className="max-w-3xl mx-auto flex flex-col gap-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="w-10" aria-hidden="true" />
        <h1 className="font-display text-[22px] sm:text-[25px] font-extrabold text-slate-950 dark:text-white tracking-tight">
          Profile
        </h1>
        <button
          type="button"
          onClick={() => {
            hapticTap();
            setShowSettings((v) => !v);
          }}
          aria-label="Toggle settings"
          className="w-10 h-10 rounded-full hover:bg-indigo-50 dark:hover:bg-white/10 flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          <Settings className="w-5.5 h-5.5" />
        </button>
      </div>

      {/* Hero Identity Row */}
      <div className="sr-card rounded-3xl p-5 flex items-center gap-4 sm:gap-5">
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Change avatar photo"
            className="w-[82px] h-[82px] sm:w-[94px] sm:h-[94px] rounded-full overflow-hidden ring-[3.5px] ring-indigo-100 dark:ring-indigo-400/25 shadow-md cursor-pointer block"
          >
            <img
              src={profile.avatarDataUrl || AVATAR_BOY_1}
              alt={profile.displayName || 'Student'}
              className="w-full h-full object-cover"
            />
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Upload photo"
            className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[#4f46e5] border-2 border-white dark:border-[#13172a] text-white flex items-center justify-center shadow cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => handleAvatarFile(e.target.files?.[0])}
          />
        </div>

        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
          {editingName ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commitName();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                autoFocus
                maxLength={32}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                className="flex-1 min-w-0 h-9 px-3 rounded-xl sr-surface text-[14px] font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#4f46e5]"
              />
              <button
                type="submit"
                className="h-9 px-3 rounded-xl sa-btn-cyan text-[12.5px] font-bold cursor-pointer"
              >
                Save
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-display text-[21px] sm:text-[24px] font-extrabold text-slate-950 dark:text-white truncate leading-tight">
                {profile.displayName || 'Student'}
              </h2>
              <button
                type="button"
                onClick={() => setEditingName(true)}
                aria-label="Edit display name"
                className="w-7 h-7 rounded-full hover:bg-indigo-50 dark:hover:bg-white/10 text-slate-400 hover:text-[#4f46e5] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <p className="text-[13px] font-semibold text-[#4f46e5] dark:text-[#a5b4fc]">
            {rank.name} · Level {rank.level} · {enrolledCount} Batches
          </p>

          <div className="mt-1 flex items-center gap-2">
            <div className="flex-1 h-1.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#4f46e5] to-[#7c3aed]"
                style={{ width: `${Math.max(4, rankPct)}%` }}
              />
            </div>
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
              {rankPct}%
            </span>
          </div>
        </div>
      </div>

      {/* Inline Settings Drawer */}
      {showSettings && (
        <div className="sr-card rounded-2xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
              Appearance &amp; Preferences
            </p>
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'light', label: 'Light', icon: Sun },
                { id: 'dark', label: 'Dark', icon: Moon },
                { id: 'system', label: 'System', icon: Monitor },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = themePreference === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    hapticTap();
                    onSelectTheme(opt.id);
                  }}
                  className={`h-[40px] rounded-xl text-[13px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                    active ? 'sa-btn-cyan' : 'sr-surface text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 2x2 Pastel Stat Cards (iPhone Emojis) */}
      <div className="grid grid-cols-2 gap-3.5">
        <div className="rounded-2xl bg-[#eef0fe] dark:bg-indigo-500/15 border border-indigo-200/50 dark:border-indigo-400/20 p-4 flex flex-col items-center text-center gap-1">
          <AppleEmoji name="check" className="w-8 h-8 mb-1" />
          <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
            Lectures Done
          </span>
          <span className="font-display text-[26px] font-extrabold text-slate-950 dark:text-white leading-none tabular-nums">
            {Math.max(completedCount, profile.lecturesWatched)}
          </span>
        </div>

        <div className="rounded-2xl bg-[#e9f8f0] dark:bg-emerald-500/15 border border-emerald-200/50 dark:border-emerald-400/20 p-4 flex flex-col items-center text-center gap-1">
          <AppleEmoji name="target" className="w-8 h-8 mb-1" />
          <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
            Total XP
          </span>
          <span className="font-display text-[26px] font-extrabold text-slate-950 dark:text-white leading-none tabular-nums">
            {profile.xp.toLocaleString()}
          </span>
        </div>

        <div className="rounded-2xl bg-[#fff7e2] dark:bg-amber-500/15 border border-amber-200/50 dark:border-amber-400/20 p-4 flex flex-col items-center text-center gap-1">
          <AppleEmoji name="trophy" className="w-8 h-8 mb-1" />
          <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
            Rank
          </span>
          <span className="font-display text-[26px] font-extrabold text-slate-950 dark:text-white leading-none tabular-nums">
            {serverRankPos ? `#${serverRankPos}` : '—'}
          </span>
        </div>

        <div className="rounded-2xl bg-[#fdeef0] dark:bg-rose-500/15 border border-rose-200/50 dark:border-rose-400/20 p-4 flex flex-col items-center text-center gap-1">
          <AppleEmoji name="fire" className="w-8 h-8 mb-1" />
          <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
            Day Streak
          </span>
          <span className="font-display text-[26px] font-extrabold text-slate-950 dark:text-white leading-none tabular-nums">
            {profile.dailyStreak}d
          </span>
        </div>
      </div>

      {/* Subject Mastery Bars (Computed from Real Watch History) */}
      <section className="sr-card rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-[18px] font-extrabold text-slate-950 dark:text-white">
            Subject Mastery
          </h2>
          <button
            type="button"
            onClick={onOpenBatches}
            className="text-[13px] font-bold text-[#4f46e5] dark:text-[#818cf8] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>See All</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          {subjectMastery.map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.name} className="grid grid-cols-[100px_1fr_44px] items-center gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Icon className={`w-4.5 h-4.5 shrink-0 ${s.iconCls}`} />
                  <span className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {s.name}
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${s.color}`}
                    style={{ width: `${s.pct}%` }}
                  />
                </div>
                <span className="text-right text-[13px] font-bold text-slate-800 dark:text-slate-100 tabular-nums">
                  {s.pct}%
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Action Rows */}
      <div className="sr-card rounded-2xl divide-y divide-indigo-50 dark:divide-indigo-400/10 overflow-hidden">
        <button
          type="button"
          onClick={() => {
            hapticTap();
            onOpenHistory();
          }}
          className="w-full px-4 py-3.5 flex items-center gap-3.5 text-left hover:bg-indigo-50/50 dark:hover:bg-white/[0.04] cursor-pointer transition-colors"
        >
          <span className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-white/10 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
            <History className="w-4.5 h-4.5" />
          </span>
          <span className="flex-1 text-[14.5px] font-bold text-slate-900 dark:text-white">
            Practice History
          </span>
          <ChevronRight className="w-4.5 h-4.5 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => {
            hapticTap();
            onOpenBooks();
          }}
          className="w-full px-4 py-3.5 flex items-center gap-3.5 text-left hover:bg-indigo-50/50 dark:hover:bg-white/[0.04] cursor-pointer transition-colors"
        >
          <span className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-500/20 text-[#4f46e5] dark:text-[#a5b4fc] flex items-center justify-center shrink-0">
            <Bookmark className="w-4.5 h-4.5 fill-current" />
          </span>
          <span className="flex-1 text-[14.5px] font-bold text-slate-900 dark:text-white">
            Saved Notes &amp; Books
          </span>
          <ChevronRight className="w-4.5 h-4.5 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => {
            hapticTap();
            onOpenFullProfile();
          }}
          className="w-full px-4 py-3.5 flex items-center gap-3.5 text-left hover:bg-indigo-50/50 dark:hover:bg-white/[0.04] cursor-pointer transition-colors"
        >
          <span className="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-500/20 text-violet-600 dark:text-violet-300 flex items-center justify-center shrink-0">
            <Settings className="w-4.5 h-4.5" />
          </span>
          <span className="flex-1 text-[14.5px] font-bold text-slate-900 dark:text-white">
            Profile Details &amp; Settings
          </span>
          <ChevronRight className="w-4.5 h-4.5 text-slate-400" />
        </button>
      </div>
    </div>
  );
}
