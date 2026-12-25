import {
  Camera,
  Check,
  Crown,
  Flame,
  Pencil,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchApiJson } from '../utils/apiClient';
import { hapticTap } from '../utils/haptics';
import {
  getRankForXp,
  getRankProgressPercent,
  getUserInitials,
  type StudyAceUserProfile,
} from '../utils/userProfile';

interface LeaderboardRow {
  position: number;
  username: string;
  displayName: string;
  xp: number;
  rank: string;
  level: number;
  lecturesWatched: number;
  dailyStreak: number;
}

interface ProfileModalProps {
  open: boolean;
  initialTab?: 'profile' | 'leaderboard';
  profile: StudyAceUserProfile;
  completedCount: number;
  enrolledCount: number;
  onClose: () => void;
  onSaveName: (nextName: string) => void;
  onSaveAvatar?: (dataUrl?: string) => void;
}

export function ProfileModal({
  open,
  initialTab = 'profile',
  profile,
  onClose,
  onSaveName,
  onSaveAvatar,
}: ProfileModalProps) {
  const [tab, setTab] = useState<'profile' | 'leaderboard'>(initialTab);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(profile.displayName || 'Student');
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDraftName(profile.displayName || 'Student');
      setEditingName(false);
    }
  }, [open, initialTab, profile.displayName]);

  useEffect(() => {
    if (!open || tab !== 'leaderboard') return;
    let cancelled = false;
    setLoadingBoard(true);
    fetchApiJson<{ ok?: boolean; entries?: LeaderboardRow[] }>('/api/leaderboard')
      .then(({ data }) => {
        if (cancelled) return;
        setLeaderboard(Array.isArray(data?.entries) ? data.entries : []);
        setLoadingBoard(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLeaderboard([]);
        setLoadingBoard(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab]);

  const rank = useMemo(() => getRankForXp(profile.xp), [profile.xp]);
  const rankPct = useMemo(() => getRankProgressPercent(profile.xp), [profile.xp]);
  const initials = useMemo(() => getUserInitials(profile.displayName), [profile.displayName]);

  const handleCommitName = () => {
    const clean = draftName.replace(/\s+/g, ' ').trim();
    if (!clean) {
      setDraftName(profile.displayName || 'Student');
      setEditingName(false);
      return;
    }
    hapticTap();
    onSaveName(clean);
    setEditingName(false);
  };

  const handleAvatarFile = (file: File | undefined) => {
    if (!file || !onSaveAvatar) return;
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 200;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const compressed = canvas.toDataURL('image/jpeg', 0.82);
        onSaveAvatar(compressed);
      };
      if (typeof reader.result === 'string') {
        img.src = reader.result;
      }
    };
    reader.readAsDataURL(file);
  };

  if (!open) return null;

  return (
        <div
          onClick={onClose}
          className="fixed inset-0 z-[95] bg-slate-950/50 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="hex-glass-popover w-full sm:max-w-[400px] rounded-t-[20px] sm:rounded-[18px] p-4 flex flex-col gap-3.5 max-h-[84vh] overflow-y-auto no-scrollbar shadow-2xl"
          >
            {/* Header + Tabs */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-slate-100/80 dark:bg-white/[0.06] backdrop-blur-md p-1 rounded-[10px] border border-slate-200/80 dark:border-sky-300/15">
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setTab('profile');
                  }}
                  className={`px-3 py-1 rounded-[8px] text-[12px] font-bold cursor-pointer transition-colors ${
                    tab === 'profile'
                      ? 'bg-[#0284c7] text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Profile
                </button>
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setTab('leaderboard');
                  }}
                  className={`px-3 py-1 rounded-[8px] text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    tab === 'leaderboard'
                      ? 'bg-[#0284c7] text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Trophy className="w-3.5 h-3.5" />
                  <span>Top Students</span>
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="w-8 h-8 rounded-full bg-slate-100/80 dark:bg-white/[0.08] border border-slate-200/80 dark:border-sky-300/18 text-slate-600 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {tab === 'profile' ? (
              <div className="flex flex-col items-center gap-3.5 pt-1 pb-1">
                {/* Editable Profile Picture */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Change profile picture"
                    className="w-20 h-20 rounded-full p-[2.5px] bg-gradient-to-br from-[#0ea5e9] to-[#10b981] cursor-pointer group relative overflow-hidden"
                  >
                    <div className="w-full h-full rounded-full overflow-hidden bg-slate-900 dark:bg-[#071122] flex items-center justify-center">
                      {profile.avatarDataUrl ? (
                        <img
                          src={profile.avatarDataUrl}
                          alt={profile.displayName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="font-display text-xl font-extrabold text-white">
                          {initials}
                        </span>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Upload photo"
                    className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[#0284c7] border-2 border-white dark:border-[#071122] text-white flex items-center justify-center shadow-md cursor-pointer"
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

                {/* Editable Name */}
                <div className="w-full flex flex-col items-center gap-1">
                  {editingName ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleCommitName();
                      }}
                      className="w-full flex items-center gap-2"
                    >
                      <input
                        type="text"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        maxLength={32}
                        autoFocus
                        placeholder="Your name"
                        className="flex-1 h-9 px-3 rounded-[9px] sr-surface text-[13.5px] font-semibold text-slate-950 dark:text-white focus:outline-none focus:border-[#0284c7]"
                      />
                      <button
                        type="submit"
                        className="sa-btn-cyan h-9 px-3.5 rounded-[9px] text-[12.5px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Save</span>
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h3 className="text-[18px] font-extrabold text-slate-950 dark:text-white">
                        {profile.displayName || 'Student'}
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setDraftName(profile.displayName || 'Student');
                          setEditingName(true);
                        }}
                        aria-label="Edit name"
                        className="w-6 h-6 rounded-lg bg-slate-100/80 dark:bg-white/[0.08] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                  <p className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                    {rank.name} · Level {rank.level}
                  </p>
                </div>

                {/* Total XP Card */}
                <div className="w-full rounded-[13px] sr-surface p-3.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-[9px] bg-sky-500/12 border border-sky-400/25 text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center">
                        <Trophy className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Total XP
                        </p>
                        <p className="text-[18px] font-extrabold text-slate-950 dark:text-white tabular-nums leading-tight">
                          {profile.xp} XP
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-[#0284c7] dark:text-[#38bdf8] tabular-nums">
                      {Math.max(0, rank.nextXp - profile.xp)} XP to Lv.{rank.level + 1}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200/80 dark:bg-white/[0.1] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#0284c7] to-[#10b981] transition-[width] duration-300"
                      style={{ width: `${Math.max(profile.xp > 0 ? 5 : 0, rankPct)}%` }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-[11.5px] text-slate-500 dark:text-slate-400 px-0.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <Users className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                    Real Active Students Only
                  </span>
                  <span className="font-mono font-bold text-[#0284c7] dark:text-[#38bdf8]">Your XP: {profile.xp}</span>
                </div>

                {loadingBoard ? (
                  <div className="flex flex-col gap-2">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="h-12 rounded-[10px] sa-skeleton-block" />
                    ))}
                  </div>
                ) : leaderboard.length === 0 ? (
                  <div className="rounded-[12px] sr-surface p-5 text-center flex flex-col items-center gap-2">
                    <Trophy className="w-7 h-7 text-slate-400 dark:text-slate-500" />
                    <p className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                      No ranked students yet
                    </p>
                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                      Watch a lecture, complete a quiz, or open notes to earn real XP and take #1 on the leaderboard.
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {leaderboard.map((row) => {
                      const isMe = row.username === profile.username;
                      return (
                        <div
                          key={row.username}
                          className={`px-3 py-2.5 rounded-[10px] border flex items-center justify-between gap-3 ${
                            isMe
                              ? 'bg-sky-500/12 border-sky-400/50 text-slate-950 dark:text-white'
                              : 'sr-surface'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-7 h-7 rounded-[8px] font-extrabold text-[12px] flex items-center justify-center shrink-0 ${
                                row.position === 1
                                  ? 'bg-sky-500/18 text-[#0284c7] dark:text-[#38bdf8] border border-sky-400/40'
                                  : row.position === 2
                                    ? 'bg-slate-200/80 dark:bg-white/[0.1] text-slate-700 dark:text-slate-200 border border-slate-300/70 dark:border-white/15'
                                    : row.position === 3
                                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/35'
                                      : 'bg-slate-200/60 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {row.position === 1 ? <Crown className="w-3.5 h-3.5" /> : `#${row.position}`}
                            </div>
                            <div className="min-w-0">
                              <p className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                                {row.displayName} {isMe ? '(You)' : ''}
                              </p>
                              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
                                <span>{row.rank} · Lv.{row.level}</span>
                                {row.dailyStreak > 0 && (
                                  <span className="inline-flex items-center gap-0.5 text-[#0284c7] dark:text-[#38bdf8]">
                                    <Flame className="w-3 h-3" />
                                    {row.dailyStreak}d
                                  </span>
                                )}
                              </p>
                            </div>
                          </div>
                          <span className="font-mono text-[12.5px] font-extrabold text-[#0284c7] dark:text-[#38bdf8] tabular-nums shrink-0">
                            {row.xp} XP
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
  );
}
