import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  Flame,
  Home,
  Menu,
  Moon,
  Sparkles,
  Sun,
  User,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import iconAllTests from '../assets/images/icon_all_tests_1797328241464.jpg';
import iconDigitalBooks from '../assets/images/icon_digital_books_1797328240880.jpg';
import iconOfflineDownloads from '../assets/images/icon_downloads_front_1797328266211.jpg';
import iconStudyHub from '../assets/images/icon_study_hub_1797328242275.jpg';
import { hapticBounce, hapticTap } from '../utils/haptics';
import { TelegramBadgeIcon } from './TelegramLogo';

export type LauncherTarget =
  | 'pw'
  | 'nexttopper'
  | 'books'
  | 'alltests'
  | 'downloads'
  | 'favourite';

interface StudyAceHomeLauncherProps {
  siteName: string;
  logoUrl?: string;
  channelLink?: string;
  userName: string;
  streakDays: number;
  offlineCount: number;
  lastPlatform: LauncherTarget;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onSelectPlatform: (target: LauncherTarget) => void;
  onPrefetchPlatform?: (target: LauncherTarget) => void;
  onOpenProfile: () => void;
  onLogoTap?: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

const EASE_SILK: [number, number, number, number] = [0.22, 1, 0.36, 1];

const SPRING_SILKY = {
  type: 'spring' as const,
  stiffness: 230,
  damping: 25,
  mass: 0.9,
};

const SPRING_DRAWER = {
  type: 'spring' as const,
  stiffness: 290,
  damping: 30,
  mass: 0.9,
};

export function StudyAceHomeLauncher({
  siteName,
  logoUrl,
  channelLink,
  userName,
  streakDays,
  offlineCount,
  lastPlatform,
  theme,
  onToggleTheme,
  onSelectPlatform,
  onPrefetchPlatform,
  onOpenProfile,
  onLogoTap,
  canInstallPwa = true,
  onInstallPwa,
}: StudyAceHomeLauncherProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [joinModalOpen, setJoinModalOpen] = useState(false);
  const [expandedMenuId, setExpandedMenuId] = useState<string | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);

  const officialLogoSrc = logoUrl && logoUrl.trim() ? logoUrl.trim() : '/studyace-logo.png';

  useEffect(() => {
    const onScroll = () => {
      setShowScrollTop(window.scrollY > 140);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!drawerOpen && !joinModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setJoinModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, joinModalOpen]);

  const brandClean = (siteName || 'Study Ace').trim();
  const hasSpace = brandClean.includes(' ');
  const brandLead = hasSpace
    ? brandClean.slice(0, brandClean.indexOf(' '))
    : brandClean.toLowerCase().startsWith('study')
      ? brandClean.slice(0, 5)
      : brandClean.slice(0, Math.ceil(brandClean.length / 2));
  const brandTail = hasSpace
    ? brandClean.slice(brandClean.indexOf(' ') + 1)
    : brandClean.toLowerCase().startsWith('study')
      ? brandClean.slice(5)
      : brandClean.slice(Math.ceil(brandClean.length / 2));

  const telegramHref =
    channelLink && /^https?:\/\//i.test(channelLink.trim())
      ? channelLink.trim()
      : 'https://t.me/+s_328SutElUwOWI1';

  const cards: Array<{
    id: LauncherTarget;
    title: string;
    subtitle: string;
    drawerSub: string;
    iconSrc: string;
    iconAlt: string;
    iconScale: string;
    iconBg: string;
  }> = [
    {
      id: 'pw',
      title: 'Physics Wallah',
      subtitle: 'Batches & Live',
      drawerSub: 'All Classes · Lectures & DPPs',
      iconSrc: '/logos/pw-logo.png',
      iconAlt: 'Physics Wallah official logo',
      iconScale: 'scale-[1.06]',
      iconBg: 'bg-white',
    },
    {
      id: 'nexttopper',
      title: 'Next Toppers',
      subtitle: 'Board Exams',
      drawerSub: 'Class 9 to 12 · Topper Batches',
      iconSrc: '/logos/nexttoppers-logo.png',
      iconAlt: 'Next Toppers official logo',
      iconScale: 'scale-[1.06]',
      iconBg: 'bg-[#4D4D4D]',
    },
    {
      id: 'books',
      title: 'Digital Books',
      subtitle: '200+ Free Books',
      drawerSub: 'NCERT, Med Easy & Clean PDFs',
      iconSrc: iconDigitalBooks,
      iconAlt: 'Digital Books icon',
      iconScale: 'scale-[1.28]',
      iconBg: 'bg-[#12100C]',
    },
    {
      id: 'alltests',
      title: 'All Tests & PDFs',
      subtitle: '344+ CBT Series',
      drawerSub: 'JEE / NEET · Bilingual Tests',
      iconSrc: iconAllTests,
      iconAlt: 'All Tests icon',
      iconScale: 'scale-[1.30]',
      iconBg: 'bg-[#0C1024]',
    },
    {
      id: 'downloads',
      title: 'Offline Downloads',
      subtitle: offlineCount > 0 ? `${offlineCount} Saved` : '3 GB App Vault',
      drawerSub: 'Offline Books, Videos & Notes',
      iconSrc: iconOfflineDownloads,
      iconAlt: 'Offline Downloads icon',
      iconScale: 'scale-[1.08]',
      iconBg: 'bg-[#120C06]',
    },
    {
      id: 'favourite',
      title: 'My Study Hub',
      subtitle: 'History & Focus',
      drawerSub: 'Favourites, Watch History & XP',
      iconSrc: iconStudyHub,
      iconAlt: 'My Study Hub icon',
      iconScale: 'scale-[1.35]',
      iconBg: 'bg-[#21101C]',
    },
  ];

  const handleSelect = (target: LauncherTarget) => {
    hapticBounce();
    setDrawerOpen(false);
    onSelectPlatform(target);
  };

  return (
    <div className="relative min-h-screen w-full overflow-x-clip bg-[#ECF1F8] dark:bg-[#050608] text-slate-950 dark:text-white transition-colors duration-300">
      {/* Zero-GPU-blur radial golden + pearl ambient atmosphere (60fps on every device) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            theme === 'dark'
              ? [
                  'radial-gradient(ellipse 75% 44% at 50% 0%, rgba(245, 178, 52, 0.2) 0%, rgba(168, 102, 16, 0.07) 46%, transparent 74%)',
                  'radial-gradient(ellipse 58% 42% at 10% 56%, rgba(56, 108, 224, 0.13) 0%, transparent 72%)',
                  'radial-gradient(ellipse 56% 42% at 90% 85%, rgba(235, 148, 54, 0.11) 0%, transparent 72%)',
                ].join(', ')
              : [
                  'radial-gradient(ellipse 76% 46% at 50% 0%, rgba(245, 182, 58, 0.28) 0%, rgba(251, 212, 126, 0.11) 48%, transparent 76%)',
                  'radial-gradient(ellipse 60% 44% at 8% 52%, rgba(114, 172, 255, 0.22) 0%, transparent 74%)',
                  'radial-gradient(ellipse 58% 44% at 92% 86%, rgba(249, 186, 142, 0.2) 0%, transparent 74%)',
                ].join(', '),
        }}
      />

      <div className="relative z-10 max-w-[760px] mx-auto px-4 sm:px-6 pt-4 sm:pt-6 pb-24 flex flex-col gap-6">
        {/* 1. Minimal Top Navigation Bar */}
        <motion.header
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, ease: EASE_SILK }}
          className="flex items-center justify-between gap-3"
        >
          {/* Left 3-line Menu Button (Warm gold refined smooth bevel) */}
          <motion.button
            type="button"
            whileHover={{ scale: 1.045, y: -1 }}
            whileTap={{ scale: 0.93 }}
            transition={{ duration: 0.2, ease: EASE_SILK }}
            onClick={() => {
              hapticTap();
              setDrawerOpen(true);
            }}
            aria-label="Open navigation menu"
            className="sa-home-pill-bevel-gold w-12 h-12 rounded-[16px] flex items-center justify-center text-[#B56E04] dark:text-[#F5BA45] cursor-pointer shrink-0"
          >
            <Menu className="w-[22px] h-[22px] stroke-[2.2]" />
          </motion.button>

          {/* Right Quick Actions */}
          <div className="flex items-center gap-2">
            <motion.button
              type="button"
              whileHover={{ scale: 1.035, y: -1 }}
              whileTap={{ scale: 0.94 }}
              transition={{ duration: 0.2, ease: EASE_SILK }}
              onClick={() => {
                hapticTap();
                onOpenProfile();
              }}
              aria-label="Open profile and streak"
              className="sa-home-pill-bevel h-11 px-3.5 rounded-[15px] text-slate-800 dark:text-zinc-100 text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer tabular-nums"
            >
              <Flame className="w-4 h-4 text-[#F59E2B] fill-[#F59E2B]/35 shrink-0" />
              <span>Day {Math.max(1, streakDays)}</span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ scale: 1.06, y: -1 }}
              whileTap={{ scale: 0.92 }}
              transition={{ duration: 0.2, ease: EASE_SILK }}
              onClick={() => {
                hapticTap();
                setJoinModalOpen(true);
              }}
              aria-label="Join Study Ace Telegram"
              className="sa-home-pill-bevel w-11 h-11 rounded-[15px] flex items-center justify-center cursor-pointer shrink-0"
            >
              <span className="sa-telegram-logo-bevel w-[26px] h-[26px] p-[1px] flex items-center justify-center">
                <TelegramBadgeIcon className="w-full h-full rounded-full block" />
              </span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ scale: 1.05, y: -1 }}
              whileTap={{ scale: 0.92 }}
              transition={{ duration: 0.2, ease: EASE_SILK }}
              onClick={() => {
                hapticTap();
                onToggleTheme();
              }}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="sa-home-pill-bevel w-11 h-11 rounded-[15px] text-slate-700 dark:text-[#F5BA45] flex items-center justify-center cursor-pointer shrink-0 overflow-hidden"
            >
              <AnimatePresence mode="wait" initial={false}>
                {theme === 'dark' ? (
                  <motion.span
                    key="sun"
                    initial={{ rotate: -70, opacity: 0, scale: 0.65 }}
                    animate={{ rotate: 0, opacity: 1, scale: 1 }}
                    exit={{ rotate: 70, opacity: 0, scale: 0.65 }}
                    transition={{ duration: 0.24, ease: EASE_SILK }}
                  >
                    <Sun className="w-[18px] h-[18px]" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="moon"
                    initial={{ rotate: 70, opacity: 0, scale: 0.65 }}
                    animate={{ rotate: 0, opacity: 1, scale: 1 }}
                    exit={{ rotate: -70, opacity: 0, scale: 0.65 }}
                    transition={{ duration: 0.24, ease: EASE_SILK }}
                  >
                    <Moon className="w-[18px] h-[18px]" />
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </motion.header>

        {/* 2. Centered Official Study Ace Logo + Study Ace Typography */}
        <motion.section
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.05, ease: EASE_SILK }}
          className="flex flex-col items-center text-center pt-1 pb-1"
        >
          {/* Floating Official Study Ace Logo inside Subtle Smooth Bevel Squircle */}
          <motion.button
            type="button"
            onClick={() => {
              hapticTap();
              onLogoTap?.();
            }}
            animate={{ y: [0, -4, 0] }}
            transition={{ duration: 4.2, repeat: Infinity, ease: 'easeInOut' }}
            whileHover={{ scale: 1.055 }}
            whileTap={{ scale: 0.94 }}
            aria-label={brandClean}
            className="sa-home-icon-bevel !rounded-[26px] w-[88px] h-[88px] sm:w-[98px] sm:h-[98px] bg-[#040816] cursor-pointer mb-4 ring-1 ring-[#F5BA45]/30 shadow-[0_14px_30px_rgba(245,174,45,0.2)]"
          >
            <img
              src={officialLogoSrc}
              alt={`${brandClean} official logo`}
              width={98}
              height={98}
              loading="eager"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover scale-[1.06] select-none"
            />
          </motion.button>

          <motion.h1
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.48, delay: 0.1, ease: EASE_SILK }}
            className="font-display text-[32px] sm:text-[44px] font-extrabold tracking-[-0.025em] leading-[1.08] text-slate-950 dark:text-white"
          >
            Welcome to
            <span className="block mt-0.5 text-[38px] sm:text-[50px] font-black bg-gradient-to-r from-[#D9820B] via-[#F5B031] to-[#FFD26F] bg-clip-text text-transparent">
              {brandLead}
              {brandTail ? ` ${brandTail}` : ''}
            </span>
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.46, delay: 0.16, ease: EASE_SILK }}
            className="mt-2.5 text-[14.5px] sm:text-[15.5px] font-semibold text-slate-600 dark:text-zinc-300/90"
          >
            Education Must Be{' '}
            <span className="text-[#C87D07] dark:text-[#F5BA45] font-extrabold">Free</span> For
            Everyone
          </motion.p>
        </motion.section>

        {/* 3. 2-Column Centered Subtle-Bevel Frosted Glass Platform Grid */}
        <section
          aria-label="Course platforms"
          className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 sm:gap-4"
        >
          {cards.map((card, index) => {
            const isRecent = card.id === lastPlatform;
            return (
              <motion.button
                key={card.id}
                type="button"
                initial={{ opacity: 0, y: 18, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{
                  duration: 0.48,
                  delay: 0.12 + index * 0.055,
                  ease: EASE_SILK,
                }}
                whileHover={{ y: -3.5, scale: 1.015 }}
                whileTap={{ scale: 0.965 }}
                onMouseEnter={() => onPrefetchPlatform?.(card.id)}
                onTouchStart={() => onPrefetchPlatform?.(card.id)}
                onFocus={() => onPrefetchPlatform?.(card.id)}
                onClick={() => handleSelect(card.id)}
                className={`group sa-home-glass-card rounded-[24px] px-3.5 py-6 sm:py-7 flex flex-col items-center justify-center text-center gap-3.5 cursor-pointer ${
                  isRecent ? 'sa-home-glass-card-featured' : ''
                }`}
              >
                {/* Specular hover sheen sweep */}
                <span aria-hidden="true" className="sa-home-sheen" />

                {/* Subtle RECENT tag in warm champagne gold */}
                {isRecent && (
                  <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold uppercase tracking-wider bg-[#F5BA45]/18 text-[#9B6003] dark:text-[#FFD67B] border border-[#F5BA45]/35">
                    Recent
                  </span>
                )}

                {/* Large Centered Subtle Smooth-Beveled App Icon */}
                <div
                  className={`sa-home-icon-bevel !rounded-[21px] w-[74px] h-[74px] sm:w-[82px] sm:h-[82px] shrink-0 flex items-center justify-center ${card.iconBg}`}
                >
                  <img
                    src={card.iconSrc}
                    alt={card.iconAlt}
                    width={82}
                    height={82}
                    loading="eager"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className={`w-full h-full object-cover select-none ${card.iconScale}`}
                  />
                </div>

                {/* Centered Title + Quiet Subtitle */}
                <div className="relative z-10 min-w-0 w-full">
                  <h2 className="font-display text-[15px] sm:text-[16px] font-bold text-slate-950 dark:text-white leading-snug group-hover:text-[#B87206] dark:group-hover:text-[#F5BA45] transition-colors duration-200 truncate">
                    {card.title}
                  </h2>
                  <p className="mt-0.5 text-[11.5px] font-medium text-slate-500 dark:text-zinc-400 truncate tabular-nums">
                    {card.subtitle}
                  </p>
                </div>
              </motion.button>
            );
          })}
        </section>

        {/* Quiet Personalized Footer Note */}
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.45, delay: 0.42, ease: EASE_SILK }}
          className="text-center text-[12px] font-medium text-slate-500 dark:text-zinc-500 pt-1"
        >
          Made for{' '}
          <span className="font-bold text-slate-800 dark:text-zinc-200">
            {userName || 'Student'}
          </span>{' '}
          · Tap menu to explore all tools
        </motion.p>
      </div>

      {/* 4. Floating Scroll-to-Top Smooth-Beveled Golden Button */}
      <AnimatePresence>
        {showScrollTop && (
          <motion.button
            type="button"
            initial={{ opacity: 0, scale: 0.75, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.75, y: 14 }}
            transition={SPRING_SILKY}
            whileHover={{ scale: 1.07, y: -2 }}
            whileTap={{ scale: 0.92 }}
            onClick={() => {
              hapticTap();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            aria-label="Scroll to top"
            className="sa-home-arrow-bevel-gold fixed bottom-5 right-5 z-30 w-12 h-12 rounded-full text-[#140D02] flex items-center justify-center cursor-pointer"
          >
            <ArrowUp className="w-5 h-5 stroke-[2.4]" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* 5. Slide-Out Frosted-Glass Navigation Drawer (Official Study Ace Logo + Silky Animations) */}
      <AnimatePresence>
        {drawerOpen && (
          <div className="fixed inset-0 z-50 flex">
            {/* Frosted Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25, ease: EASE_SILK }}
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-0 bg-black/52 backdrop-blur-sm"
            />

            {/* Slide-Out Drawer Panel */}
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={SPRING_DRAWER}
              className="relative z-10 w-[84%] max-w-[330px] h-full flex flex-col bg-white/90 dark:bg-[#0B0C10]/94 backdrop-blur-2xl border-r border-slate-200/75 dark:border-white/[0.08] shadow-[16px_0_42px_rgba(0,0,0,0.4)]"
            >
              {/* Drawer Top Header: Official Study Ace Logo + Brand + Close */}
              <div className="px-4 pt-5 pb-4 flex items-center justify-between gap-3 border-b border-slate-200/70 dark:border-white/[0.07]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="sa-home-icon-bevel !rounded-[14px] w-11 h-11 bg-[#040816] shrink-0">
                    <img
                      src={officialLogoSrc}
                      alt={`${brandClean} official logo`}
                      width={44}
                      height={44}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover scale-[1.06]"
                    />
                  </div>
                  <span className="font-display text-[21px] font-black tracking-tight truncate">
                    <span className="text-slate-950 dark:text-white">{brandLead}</span>
                    <span className="bg-gradient-to-r from-[#D9820B] via-[#F5B031] to-[#FFD26F] bg-clip-text text-transparent">
                      {brandTail ? ` ${brandTail}` : ''}
                    </span>
                  </span>
                </div>

                <motion.button
                  type="button"
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.88 }}
                  onClick={() => {
                    hapticTap();
                    setDrawerOpen(false);
                  }}
                  aria-label="Close navigation menu"
                  className="sa-home-arrow-bevel w-9 h-9 rounded-full text-slate-600 dark:text-zinc-300 flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-[18px] h-[18px]" />
                </motion.button>
              </div>

              {/* Drawer Scrollable Menu Items */}
              <nav className="flex-1 overflow-y-auto px-3.5 py-4 flex flex-col gap-1.5">
                {/* Active Home Pill */}
                <motion.button
                  type="button"
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.28, delay: 0.04, ease: EASE_SILK }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => {
                    hapticTap();
                    setDrawerOpen(false);
                  }}
                  className="sa-home-pill-bevel-gold w-full h-[50px] px-4 rounded-[16px] flex items-center gap-3.5 text-[#9B5E02] dark:text-[#FFD67B] font-display text-[15.5px] font-bold cursor-pointer mb-2"
                >
                  <Home className="w-5 h-5 stroke-[2.2]" />
                  <span>Home</span>
                </motion.button>

                {/* All Platform Rows with Subtle Beveled Icons & Smooth Expandable Preview */}
                <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                  {cards.map((card, idx) => {
                    const isExpanded = expandedMenuId === card.id;
                    return (
                      <motion.div
                        key={card.id}
                        initial={{ opacity: 0, x: -12 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ duration: 0.28, delay: 0.06 + idx * 0.03, ease: EASE_SILK }}
                        className="py-1"
                      >
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onMouseEnter={() => onPrefetchPlatform?.(card.id)}
                            onTouchStart={() => onPrefetchPlatform?.(card.id)}
                            onClick={() => handleSelect(card.id)}
                            className="flex-1 min-w-0 py-2.5 px-2 rounded-[14px] hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.05] flex items-center gap-3.5 text-left cursor-pointer transition-colors duration-200"
                          >
                            <div
                              className={`sa-home-icon-bevel !rounded-[12px] w-10 h-10 shrink-0 ${card.iconBg}`}
                            >
                              <img
                                src={card.iconSrc}
                                alt={card.iconAlt}
                                width={40}
                                height={40}
                                referrerPolicy="no-referrer"
                                className={`w-full h-full object-cover ${card.iconScale}`}
                              />
                            </div>
                            <span className="font-display text-[15px] font-bold text-slate-800 dark:text-zinc-100 truncate">
                              {card.title}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              setExpandedMenuId(isExpanded ? null : card.id);
                            }}
                            aria-label={`Details for ${card.title}`}
                            className="w-9 h-9 rounded-xl hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.06] text-slate-400 dark:text-zinc-500 flex items-center justify-center cursor-pointer shrink-0 transition-colors duration-200"
                          >
                            <ChevronDown
                              className={`w-4 h-4 transition-transform duration-250 ease-out ${
                                isExpanded ? 'rotate-180 text-[#D99116] dark:text-[#F5BA45]' : ''
                              }`}
                            />
                          </button>
                        </div>

                        <AnimatePresence initial={false}>
                          {isExpanded && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.24, ease: EASE_SILK }}
                              className="overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={() => handleSelect(card.id)}
                                className="w-full pl-[56px] pr-3 pb-2.5 pt-0.5 flex items-center justify-between text-[12.5px] font-medium text-slate-500 dark:text-zinc-400 hover:text-[#B87206] dark:hover:text-[#F5BA45] cursor-pointer transition-colors"
                              >
                                <span className="truncate">{card.drawerSub}</span>
                                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                              </button>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </motion.div>
                    );
                  })}

                  {/* Quick Profile & Join Community Entries */}
                  <motion.div
                    initial={{ opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.3, delay: 0.24, ease: EASE_SILK }}
                    className="pt-2 flex flex-col gap-1"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setDrawerOpen(false);
                        onOpenProfile();
                      }}
                      className="w-full py-2.5 px-2 rounded-[14px] hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.05] flex items-center gap-3.5 text-left cursor-pointer transition-colors duration-200"
                    >
                      <span className="sa-home-arrow-bevel w-10 h-10 rounded-[12px] text-[#D99116] dark:text-[#F5BA45] flex items-center justify-center shrink-0">
                        <User className="w-[18px] h-[18px]" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-display text-[14.5px] font-bold text-slate-800 dark:text-zinc-100 truncate">
                          {userName || 'Student Profile'}
                        </p>
                        <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 tabular-nums">
                          Day {Math.max(1, streakDays)} Streak & XP
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        setDrawerOpen(false);
                        setJoinModalOpen(true);
                      }}
                      className="w-full py-2.5 px-2 rounded-[14px] hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.05] flex items-center gap-3.5 text-left cursor-pointer transition-colors duration-200"
                    >
                      <span className="sa-telegram-logo-bevel w-10 h-10 p-[1.5px] flex items-center justify-center shrink-0">
                        <TelegramBadgeIcon className="w-full h-full rounded-full block" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-display text-[14.5px] font-bold text-slate-800 dark:text-zinc-100 truncate">
                          Join {brandClean}
                        </p>
                        <p className="text-[11.5px] text-slate-500 dark:text-zinc-400">
                          Instant updates & backup links
                        </p>
                      </div>
                    </button>
                  </motion.div>
                </div>
              </nav>

              {/* Drawer Pinned Bottom Install Button */}
              {canInstallPwa && onInstallPwa && (
                <div className="p-3.5 border-t border-slate-200/70 dark:border-white/[0.07]">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.015 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() => {
                      hapticBounce();
                      setDrawerOpen(false);
                      onInstallPwa();
                    }}
                    className="sa-home-pill-bevel-gold w-full h-[48px] px-4 rounded-[15px] text-[#9B5E02] dark:text-[#FFD67B] font-display text-[14.5px] font-extrabold flex items-center justify-center gap-2.5 cursor-pointer"
                  >
                    <Download className="w-[18px] h-[18px] stroke-[2.2]" />
                    <span>Install {brandClean} App</span>
                  </motion.button>
                </div>
              )}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* 6. "Join Study Ace" Frosted-Glass Popup with Official Logo + Smooth-Bevel Telegram Logo + Silky Animations */}
      <AnimatePresence>
        {joinModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25, ease: EASE_SILK }}
              onClick={() => setJoinModalOpen(false)}
              className="fixed inset-0 bg-black/62 backdrop-blur-md"
            />

            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 14 }}
              transition={SPRING_SILKY}
              className="sa-home-glass-header relative z-10 w-full max-w-[380px] rounded-[26px] p-6 flex flex-col items-center text-center overflow-hidden"
            >
              {/* Warm Gold Top Glow Rim */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 inset-x-10 h-[1.5px] rounded-full bg-gradient-to-r from-transparent via-[#F5BA45]/90 to-transparent"
              />

              <motion.button
                type="button"
                whileHover={{ scale: 1.07 }}
                whileTap={{ scale: 0.9 }}
                transition={{ duration: 0.18, ease: EASE_SILK }}
                onClick={() => {
                  hapticTap();
                  setJoinModalOpen(false);
                }}
                aria-label="Close popup"
                className="sa-home-arrow-bevel absolute top-4 right-4 w-9 h-9 rounded-full text-slate-600 dark:text-zinc-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </motion.button>

              {/* Official Study Ace Logo Emblem with Subtle Floating Animation */}
              <motion.div
                initial={{ opacity: 0, scale: 0.82, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={{ ...SPRING_SILKY, delay: 0.05 }}
                className="mt-1 mb-4"
              >
                <motion.div
                  animate={{ y: [0, -3.5, 0] }}
                  transition={{ duration: 3.8, repeat: Infinity, ease: 'easeInOut' }}
                  className="sa-home-icon-bevel !rounded-[20px] w-[72px] h-[72px] bg-[#040816]"
                >
                  <img
                    src={officialLogoSrc}
                    alt={`${brandClean} official logo`}
                    width={72}
                    height={72}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover scale-[1.06]"
                  />
                </motion.div>
              </motion.div>

              <motion.h2
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.34, delay: 0.09, ease: EASE_SILK }}
                className="font-display text-[25px] font-black tracking-tight text-slate-950 dark:text-white"
              >
                Join{' '}
                <span className="bg-gradient-to-r from-[#D9820B] via-[#F5B031] to-[#FFD26F] bg-clip-text text-transparent">
                  {brandClean}
                </span>
              </motion.h2>
              <motion.p
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.34, delay: 0.13, ease: EASE_SILK }}
                className="mt-1.5 text-[13.5px] text-slate-600 dark:text-zinc-400 leading-relaxed max-w-[280px]"
              >
                Stay connected for instant updates, new batches & backup links
              </motion.p>

              <div className="w-full mt-5 flex flex-col gap-3">
                {/* Official Telegram Row with Smooth-Beveled Telegram Logo & Silky Hover */}
                <motion.a
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.36, delay: 0.16, ease: EASE_SILK }}
                  whileHover={{ y: -2, scale: 1.012 }}
                  whileTap={{ scale: 0.975 }}
                  href={telegramHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => hapticBounce()}
                  className="group sa-home-glass-card rounded-[18px] p-3.5 flex items-center justify-between gap-3 text-left"
                >
                  <span aria-hidden="true" className="sa-home-sheen" />
                  <div className="relative z-10 flex items-center gap-3 min-w-0">
                    <motion.span
                      whileHover={{ scale: 1.08, rotate: -5 }}
                      transition={{ duration: 0.22, ease: EASE_SILK }}
                      className="sa-telegram-logo-bevel w-11 h-11 p-[1.5px] flex items-center justify-center shrink-0"
                    >
                      <TelegramBadgeIcon className="w-full h-full rounded-full block" />
                    </motion.span>
                    <div className="min-w-0">
                      <p className="font-display text-[15px] font-bold text-slate-950 dark:text-white truncate">
                        Official Telegram
                      </p>
                      <p className="text-[12px] text-[#0284C7] dark:text-[#38BDF8] font-semibold truncate">
                        Daily Updates & Direct Links
                      </p>
                    </div>
                  </div>
                  <span className="relative z-10 sa-telegram-cta-bevel h-9 px-4 rounded-full text-white text-[12px] font-extrabold tracking-wide inline-flex items-center justify-center shrink-0">
                    JOIN
                  </span>
                </motion.a>

                {/* Install App Fast & Free Row (Warm Gold) */}
                {canInstallPwa && onInstallPwa && (
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.36, delay: 0.22, ease: EASE_SILK }}
                    whileHover={{ y: -2, scale: 1.012 }}
                    whileTap={{ scale: 0.975 }}
                    onClick={() => {
                      hapticBounce();
                      setJoinModalOpen(false);
                      onInstallPwa();
                    }}
                    className="group sa-home-glass-card sa-home-glass-card-featured rounded-[18px] p-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <span aria-hidden="true" className="sa-home-sheen" />
                    <div className="relative z-10 flex items-center gap-3 min-w-0">
                      <span className="sa-home-arrow-bevel-gold w-11 h-11 rounded-full text-[#140D02] flex items-center justify-center shrink-0">
                        <Sparkles className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <p className="font-display text-[15px] font-bold text-slate-950 dark:text-white truncate">
                          {brandClean} App
                        </p>
                        <p className="text-[12px] text-[#A86504] dark:text-[#F5BA45] font-semibold truncate">
                          Fast Offline Vault & Zero Lag
                        </p>
                      </div>
                    </div>
                    <span className="relative z-10 sa-home-arrow-bevel-gold h-9 px-4 rounded-full text-[#140D02] text-[12px] font-extrabold tracking-wide inline-flex items-center justify-center shrink-0">
                      INSTALL
                    </span>
                  </motion.button>
                )}
              </div>

              <motion.button
                type="button"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.3, delay: 0.28 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => {
                  hapticTap();
                  setJoinModalOpen(false);
                }}
                className="mt-4 py-1.5 px-4 text-[13px] font-semibold text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white cursor-pointer transition-colors"
              >
                Maybe later
              </motion.button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
