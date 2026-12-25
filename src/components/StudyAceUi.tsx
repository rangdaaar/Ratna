import { Calendar, Clock, Monitor, Moon, Play, Radio, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { hapticTap } from '../utils/haptics';
import { SmartImage } from './SmartImage';

export const SA_EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];
export type ThemePreference = 'light' | 'dark' | 'system';

/** Clean Circular Study Ace Logo */
export function StudyAceLogoBox({
  customSrc,
  alt = 'Study Ace',
  size = 'md',
}: {
  customSrc?: string;
  alt?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dim =
    size === 'sm'
      ? 'w-7 h-7 rounded-full'
      : size === 'lg'
        ? 'w-9 h-9 rounded-full'
        : 'w-8 h-8 rounded-full';
  const src = customSrc && customSrc.trim() ? customSrc : '/studyace-logo.png';

  return (
    <span className={`${dim} relative overflow-hidden flex items-center justify-center shrink-0 bg-sky-950/70 ring-1 ring-white/25`}>
      <img src={src} alt={alt} className="w-full h-full object-cover object-center block" />
    </span>
  );
}

/** Crisp Geometric Wordmark */
export function StudyAceWordmark({
  siteName = 'Study Ace',
  size = 'md',
}: {
  siteName?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const clean = (siteName || 'Study Ace').trim();
  const displayTitle = /^studyace$/i.test(clean) ? 'Study Ace' : clean;
  const textSize =
    size === 'sm'
      ? 'text-[14px]'
      : size === 'lg'
        ? 'text-[17px]'
        : 'text-[15.5px]';

  return (
    <span
      className={`font-display font-bold leading-none whitespace-nowrap truncate min-w-0 select-none ${textSize} text-slate-900 dark:text-white`}
    >
      {displayTitle}
    </span>
  );
}

/** Clean Telegram CTA Pill */
export function StudyAceTelegramButton({
  href,
  onClick,
}: {
  href?: string;
  onClick?: () => void;
}) {
  const cls =
    'h-[32px] px-3 rounded-[9px] bg-white/70 dark:bg-[#0b1424]/65 backdrop-blur-md border border-white/80 dark:border-sky-300/20 text-slate-900 dark:text-white text-[11.5px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer hover:bg-white/90 dark:hover:bg-sky-950/60 transition-all';

  const icon = (
    <svg viewBox="0 0 24 24" fill="none" className="w-3.5 h-3.5 shrink-0 text-[#0ea5e9]" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="currentColor" />
      <path
        d="M16.5 8.2L14.7 16.5C14.56 17.1 14.2 17.24 13.7 16.95L11 14.95L9.7 16.2C9.55 16.35 9.43 16.47 9.15 16.47L9.34 13.7L14.38 9.15C14.6 8.95 14.33 8.85 14.04 9.04L7.82 12.96L5.14 12.12C4.56 11.94 4.55 11.54 5.26 11.26L15.72 7.23C16.2 7.05 16.63 7.35 16.5 8.2Z"
        fill="#FFFFFF"
      />
    </svg>
  );

  if (href && href.trim()) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => hapticTap()}
        className={cls}
      >
        {icon}
        <span>Telegram</span>
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        hapticTap();
        onClick?.();
      }}
      className={cls}
    >
      {icon}
      <span>Telegram</span>
    </button>
  );
}

/** Frosted Glass Light / Dark / System Dropdown */
export function StudyAceThemeDropdownButton({
  themePreference,
  resolvedTheme,
  onSelectTheme,
}: {
  themePreference: ThemePreference;
  resolvedTheme: 'dark' | 'light';
  onSelectTheme: (pref: ThemePreference) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, { passive: true });
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          hapticTap();
          setOpen((v) => !v);
        }}
        aria-label="Theme mode"
        aria-expanded={open}
        title="Theme mode"
        className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer text-slate-800 dark:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-sky-400/15 transition-colors"
      >
        {resolvedTheme === 'dark' ? (
          <Moon className="w-[16px] h-[16px] stroke-[2]" />
        ) : (
          <Sun className="w-[16px] h-[16px] stroke-[2]" />
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-[calc(100%+6px)] w-[152px] rounded-[11px] hex-glass-popover overflow-hidden z-[130] divide-y divide-slate-200/70 dark:divide-sky-300/12">
          {(
            [
              { id: 'light', label: 'Light', icon: <Sun className="w-[15px] h-[15px] stroke-[1.9]" /> },
              { id: 'dark', label: 'Dark', icon: <Moon className="w-[15px] h-[15px] stroke-[1.9]" /> },
              { id: 'system', label: 'System', icon: <Monitor className="w-[15px] h-[15px] stroke-[1.9]" /> },
            ] as const
          ).map((item) => {
            const active = themePreference === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  hapticTap();
                  onSelectTheme(item.id);
                  setOpen(false);
                }}
                className={`w-full px-3 py-2 text-left text-[13px] flex items-center gap-2.5 cursor-pointer transition-colors ${
                  active
                    ? 'bg-indigo-50/90 dark:bg-indigo-500/20 font-semibold text-[#4f46e5] dark:text-[#a5b4fc]'
                    : 'font-medium text-slate-800 dark:text-slate-100 hover:bg-indigo-50/50 dark:hover:bg-white/[0.06]'
                }`}
              >
                <span className={active ? 'text-[#4f46e5] dark:text-[#a5b4fc]' : 'text-slate-600 dark:text-slate-300'}>
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Backwards-compatible simple theme button */
export function StudyAceThemeToggleButton({
  theme,
  onToggle,
}: {
  theme: 'dark' | 'light';
  onToggle: () => void;
}) {
  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      onClick={() => {
        hapticTap();
        onToggle();
      }}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Light mode' : 'Dark mode'}
      className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer text-slate-800 dark:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-sky-400/15 transition-colors"
    >
      {isDark ? <Moon className="w-[16px] h-[16px] stroke-[2]" /> : <Sun className="w-[16px] h-[16px] stroke-[2]" />}
    </button>
  );
}

/** Compact Frosted Glass Footer */
export function StudyAceFooterCard({
  siteName = 'Study Ace',
  logoUrl,
}: {
  siteName?: string;
  logoUrl?: string;
}) {
  return (
    <footer className="sr-card rounded-2xl px-4 py-3.5 mt-2 flex flex-col items-center justify-center gap-2 text-center">
      <div className="flex items-center gap-2.5">
        <StudyAceLogoBox customSrc={logoUrl} alt={siteName} size="sm" />
        <div className="text-left">
          <div className="leading-none">
            <StudyAceWordmark siteName={siteName} size="sm" />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Structured Batches, Lectures &amp; Notes
          </p>
        </div>
      </div>
    </footer>
  );
}

/** Clean Ocean-Cyan Empty Folder Icon */
export function StudyAceFolderIcon({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <div className="w-13 h-13 rounded-[12px] bg-sky-50/85 dark:bg-sky-500/12 border border-sky-200/80 dark:border-sky-400/25 flex items-center justify-center">
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <path
          d="M8 14C8 11.2386 10.2386 9 13 9H19.1716C20.4977 9 21.7694 9.52678 22.7071 10.4645L24.7929 12.5503C25.168 12.9253 25.6767 13.136 26.2071 13.136H35C37.7614 13.136 40 15.3746 40 18.136V34C40 36.7614 37.7614 39 35 39H13C10.2386 39 8 36.7614 8 34V14Z"
          fill="rgba(14,165,233,0.16)"
          stroke="#0ea5e9"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

/** Compact Subject Icon Tile */
export function StudyAceSubjectIcon({
  name,
  className = 'w-[40px] h-[40px] rounded-[10px]',
}: {
  name: string;
  className?: string;
}) {
  const clean = (name || '').toLowerCase();

  const renderGlyph = () => {
    if (/notice|circular|announce|update|orient|planner|schedule|info|guide/.test(clean)) {
      return (
        <svg viewBox="0 0 36 36" fill="none" className="w-[21px] h-[21px]" aria-hidden="true">
          <path d="M27.5 8.5L13 13.5H8.5C6.84 13.5 5.5 14.84 5.5 16.5V19.5C5.5 21.16 6.84 22.5 8.5 22.5H13L27.5 27.5V8.5Z" stroke="#0ea5e9" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M10.5 22.5L12.2 28.2C12.45 29.05 13.35 29.5 14.2 29.25L15.4 28.9C16.25 28.65 16.72 27.75 16.45 26.9L15.2 23.2" stroke="#14b8a6" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    }

    if (/physics|mechanics|optics|electro|magnet|wave|thermo|kinematics|modern\s*phys/.test(clean)) {
      return (
        <svg viewBox="0 0 36 36" fill="none" className="w-[22px] h-[22px]" aria-hidden="true">
          <rect x="6" y="7" width="24" height="17" rx="2.5" stroke="#38bdf8" strokeWidth="2" />
          <path d="M12 24L9.5 30M24 24L26.5 30M18 24V28" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
          <text x="18" y="18.2" textAnchor="middle" fill="#38bdf8" fontSize="8" fontWeight="700" fontFamily="sans-serif">
            E=mc²
          </text>
        </svg>
      );
    }

    if (/math|calcul|algebr|trigo|geometr|quant|aptitude|statist|probab|number/.test(clean)) {
      return (
        <svg viewBox="0 0 36 36" fill="none" className="w-[21px] h-[21px]" aria-hidden="true">
          <path d="M10 11H16M13 8V14" stroke="#0ea5e9" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M21 11H27" stroke="#14b8a6" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M10.5 21.5L15.5 26.5M15.5 21.5L10.5 26.5" stroke="#94a3b8" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M21 24H27" stroke="#0ea5e9" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="24" cy="21" r="1.2" fill="#38bdf8" />
          <circle cx="24" cy="27" r="1.2" fill="#38bdf8" />
        </svg>
      );
    }

    if (/chem|organic|inorganic|physical\s*chem|reaction|mole/.test(clean)) {
      return (
        <svg viewBox="0 0 36 36" fill="none" className="w-[22px] h-[22px]" aria-hidden="true">
          <ellipse cx="18" cy="18" rx="12" ry="5" transform="rotate(30 18 18)" stroke="#14b8a6" strokeWidth="1.9" />
          <ellipse cx="18" cy="18" rx="12" ry="5" transform="rotate(-30 18 18)" stroke="#0ea5e9" strokeWidth="1.9" />
          <ellipse cx="18" cy="18" rx="12" ry="5" transform="rotate(90 18 18)" stroke="#38bdf8" strokeWidth="1.9" />
          <circle cx="18" cy="18" r="2.6" fill="#38bdf8" />
        </svg>
      );
    }

    if (/bio|botany|zoology|genetics|anatomy|human|plant|cell|life/.test(clean)) {
      return (
        <svg viewBox="0 0 36 36" fill="none" className="w-[21px] h-[21px]" aria-hidden="true">
          <path d="M11 6C11 12 25 12 25 18C25 24 11 24 11 30" stroke="#10b981" strokeWidth="2.3" strokeLinecap="round" />
          <path d="M25 6C25 12 11 12 11 18C11 24 25 24 25 30" stroke="#34d399" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
      );
    }

    return (
      <svg viewBox="0 0 36 36" fill="none" className="w-[21px] h-[21px]" aria-hidden="true">
        <path d="M18 10.5C15.4 8.5 11.2 8.2 7 9.5V26.2C11.2 24.9 15.4 25.2 18 27.2M18 10.5C20.6 8.5 24.8 8.2 29 9.5V26.2C24.8 24.9 20.6 25.2 18 27.2M18 10.5V27.2" stroke="#0ea5e9" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  };

  return (
    <span
      className={`${className} bg-white dark:bg-white shadow-[0_2px_10px_rgba(0,0,0,0.18)] border border-indigo-100/80 dark:border-white/20 flex items-center justify-center shrink-0`}
    >
      {renderGlyph()}
    </span>
  );
}

/** 3-dot bouncy "Hang tight, we're preparing your content." loader matching screenshots */
export function BouncyContentLoader({
  title = "Hang tight, we're preparing your content.",
  subtitle = "We're getting everything ready for you",
  compact = false,
}: {
  title?: string;
  subtitle?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={`w-full flex flex-col items-center justify-center text-center select-none px-4 ${
        compact ? 'py-10 gap-3' : 'py-20 gap-4'
      }`}
    >
      <div className="flex items-center gap-2.5">
        <span className="w-3 h-3 rounded-full bg-[#635bff] sa-bouncy-dot" style={{ animationDelay: '0ms' }} />
        <span className="w-3 h-3 rounded-full bg-[#8b5cf6] sa-bouncy-dot" style={{ animationDelay: '150ms' }} />
        <span className="w-3 h-3 rounded-full bg-[#22d3ee] sa-bouncy-dot" style={{ animationDelay: '300ms' }} />
      </div>
      <div className="max-w-xs">
        <p className="font-display text-[17px] sm:text-[19px] font-extrabold text-slate-900 dark:text-white leading-snug tracking-tight">
          {title}
        </p>
        {subtitle && (
          <p className="text-[13px] font-medium text-slate-500 dark:text-slate-400 mt-1.5">
            {subtitle}
          </p>
        )}
      </div>
    </div>
  );
}

/** Subject Banner Emblem */
export function StudyAceSubjectLogo({
  name,
}: {
  name: string;
  teacherName?: string;
  className?: string;
}) {
  const clean = (name || 'Subject').trim();
  return (
    <div className="relative w-full h-full flex flex-col items-center justify-center px-3 py-2 overflow-hidden bg-gradient-to-br from-[#4f46e5] to-[#7c3aed]">
      <span className="relative z-10 font-display font-bold text-center leading-tight break-words text-[13.5px] text-white">
        {clean}
      </span>
    </div>
  );
}

/** Clean Coral-Red PDF Document Icon */
export function StudyAcePdfIcon({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <div className="w-13 h-13 rounded-[12px] bg-rose-50/85 dark:bg-rose-950/35 backdrop-blur-md border border-rose-200 dark:border-rose-500/30 flex items-center justify-center">
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <path
          d="M14 8H28L36 16V37C36 39.2091 34.2091 41 32 41H14C11.7909 41 10 39.2091 10 37V12C10 9.79086 11.7909 8 14 8Z"
          fill="rgba(239,68,68,0.12)"
          stroke="#ef4444"
          strokeWidth="2.8"
          strokeLinejoin="round"
        />
        <path d="M27.5 8V16.5H36" stroke="#ef4444" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M17 23.5H30M17 29.5H30M17 35H24.5" stroke="#ef4444" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** Compact PDF Icon Badge for Rows */
export function StudyAcePdfMiniIcon({ className = 'w-9 h-9' }: { className?: string }) {
  return (
    <span
      className={`${className} rounded-[9px] bg-slate-100/80 dark:bg-sky-950/35 backdrop-blur-md border border-slate-200/80 dark:border-sky-300/20 inline-flex items-center justify-center shrink-0 text-slate-800 dark:text-sky-200`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill="none" className="w-4.5 h-4.5" stroke="currentColor" strokeWidth="1.9">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" strokeLinecap="round" strokeLinejoin="round" />
        <polyline points="14 2 14 8 20 8" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="16" y1="13" x2="8" y2="13" strokeLinecap="round" />
        <line x1="16" y1="17" x2="8" y2="17" strokeLinecap="round" />
        <polyline points="10 9 9 9 8 9" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export interface LivePortalItem {
  id: string;
  title: string;
  batchLabel?: string;
  thumbnail?: string;
  status: 'live' | 'upcoming' | 'completed';
  startTimeMs?: number;
  dateLabel?: string;
  timeLabel?: string;
  onAction: () => void;
}

function LiveCountdownBox({ targetMs }: { targetMs: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;

  return (
    <div className="rounded-[9px] sr-surface p-2 text-center">
      <p className="text-[9.5px] font-bold tracking-[0.14em] text-[#0284c7] dark:text-[#38bdf8] uppercase mb-1">
        STARTS IN
      </p>
      <div className="flex items-center justify-center gap-2 font-mono text-[14px] font-bold text-slate-900 dark:text-white tabular-nums">
        <span>{String(hrs).padStart(2, '0')}h</span>
        <span className="text-slate-400">:</span>
        <span>{String(mins).padStart(2, '0')}m</span>
        <span className="text-slate-400">:</span>
        <span className="text-[#0284c7] dark:text-[#38bdf8]">{String(secs).padStart(2, '0')}s</span>
      </div>
    </div>
  );
}

/** Frosted Glass Live Classes Portal with Non-Zoomed Teacher Portraits */
export function StudyAceLivePortal({
  items,
  loading,
  fallbackThumb,
}: {
  items: LivePortalItem[];
  loading: boolean;
  siteName?: string;
  logoUrl?: string;
  fallbackThumb?: string;
}) {
  const liveList = items.filter((i) => i.status === 'live');
  const upcomingList = items.filter((i) => i.status === 'upcoming');
  const completedList = items.filter((i) => i.status === 'completed');

  const [subTab, setSubTab] = useState<'live' | 'upcoming' | 'completed'>('live');

  const activeList =
    subTab === 'live' ? liveList : subTab === 'upcoming' ? upcomingList : completedList;

  return (
    <div className="flex flex-col gap-3">
      <div className="w-full rounded-[11px] bg-slate-200/75 dark:bg-[#0d192d]/75 backdrop-blur-md border border-white/70 dark:border-sky-300/15 p-1 flex items-center gap-1 overflow-x-auto no-scrollbar">
        {(
          [
            { id: 'live', label: 'Live', count: liveList.length },
            { id: 'upcoming', label: 'Upcoming', count: upcomingList.length },
            { id: 'completed', label: 'Completed', count: completedList.length },
          ] as const
        ).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                hapticTap();
                setSubTab(tab.id);
              }}
              className={`flex-1 h-[34px] px-2.5 rounded-[8px] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-all ${
                active
                  ? 'sa-btn-cyan'
                  : 'text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white'
              }`}
            >
              {tab.id === 'live' && (
                <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
              )}
              <span>{tab.label}</span>
              {tab.count > 0 && (
                <span className="text-[11px] opacity-85 tabular-nums">({tab.count})</span>
              )}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="sr-card rounded-[12px] p-2.5 flex flex-col gap-2.5">
              <div className="w-full aspect-[16/9] rounded-[8px] sa-skeleton-block" />
              <div className="h-3.5 w-4/5 rounded sa-skeleton-block" />
              <div className="h-8 w-full rounded-[8px] sa-skeleton-block" />
            </div>
          ))}
        </div>
      ) : activeList.length === 0 ? (
        <div className="sr-card rounded-[12px] py-10 px-4 flex flex-col items-center justify-center text-center">
          <span className="w-12 h-12 rounded-[11px] sa-bevel-tile flex items-center justify-center mb-3">
            <Radio className="w-6 h-6 stroke-[1.9]" />
          </span>
          <p className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
            {subTab === 'live'
              ? 'No classes are live right now'
              : subTab === 'upcoming'
                ? 'No upcoming classes scheduled'
                : 'No completed live classes yet'}
          </p>
          <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1 max-w-sm">
            {subTab === 'live'
              ? 'When faculty starts a live class, it appears here automatically.'
              : 'Check back later for upcoming schedules and recordings.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {activeList.map((item) => (
            <article
              key={item.id}
              onClick={item.onAction}
              className="sr-card sa-card-interactive rounded-[12px] p-2.5 flex flex-col gap-2 cursor-pointer"
            >
              <div className="relative w-full aspect-[16/9] rounded-[8px] bg-slate-100/80 dark:bg-[#071122]/75 overflow-hidden flex items-center justify-center">
                <SmartImage
                  src={item.thumbnail || fallbackThumb || ''}
                  alt={item.title}
                  variant="lecture"
                  className="w-full h-full object-contain object-center"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span
                  className={`px-2 py-0.5 rounded-[5px] text-[10px] font-bold uppercase tracking-wide inline-flex items-center gap-1 text-white ${
                    item.status === 'live'
                      ? 'bg-rose-600'
                      : item.status === 'upcoming'
                        ? 'bg-[#0284c7]'
                        : 'bg-emerald-600'
                  }`}
                >
                  {item.status === 'live' ? 'LIVE' : item.status === 'upcoming' ? 'UPCOMING' : 'RECORDED'}
                </span>

                {(item.timeLabel || item.dateLabel) && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>{item.timeLabel || item.dateLabel}</span>
                  </span>
                )}
              </div>

              <div className="border-t border-slate-200/70 dark:border-sky-300/12 pt-1.5">
                <h3 className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white leading-snug line-clamp-2">
                  {item.title}
                </h3>
                {item.dateLabel && (
                  <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                    <Calendar className="w-3 h-3 shrink-0" />
                    <span>{item.dateLabel}</span>
                  </p>
                )}
              </div>

              {item.status === 'upcoming' && item.startTimeMs && item.startTimeMs > Date.now() ? (
                <LiveCountdownBox targetMs={item.startTimeMs} />
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    hapticTap();
                    item.onAction();
                  }}
                  className="mt-auto w-full h-[34px] rounded-[8px] sa-btn-cyan text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3 h-3 fill-current" />
                  <span>
                    {item.status === 'live'
                      ? 'Watch Live'
                      : item.status === 'upcoming'
                        ? 'Open Class'
                        : 'Watch Recording'}
                  </span>
                </button>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
