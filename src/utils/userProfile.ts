export interface UserRankInfo {
  name: string;
  level: number;
  minXp: number;
  nextXp: number;
  color: string;
  badgeBg: string;
}

export interface XpActivityLog {
  id: string;
  label: string;
  delta: number;
  at: number;
}

export interface StudyAceUserProfile {
  username: string;
  displayName: string;
  avatarDataUrl?: string;
  xp: number;
  lecturesWatched: number;
  notesOpened: number;
  keysGenerated: number;
  downloadsSaved: number;
  watchSecondsTotal: number;
  dailyStreak: number;
  longestStreak: number;
  activeDays: string[];
  lastCheckInDay: string;
  recentXpLogs: XpActivityLog[];
  createdAt: number;
}

const USER_PROFILE_KEY = 'studyace_user_profile_v1';

export const RANK_TIERS: UserRankInfo[] = [
  {
    name: 'Beginner',
    level: 1,
    minXp: 0,
    nextXp: 100,
    color: '#94A3B8',
    badgeBg: 'bg-slate-600',
  },
  {
    name: 'Learner',
    level: 2,
    minXp: 100,
    nextXp: 300,
    color: '#0ea5e9',
    badgeBg: 'bg-[#0ea5e9]',
  },
  {
    name: 'Scholar',
    level: 3,
    minXp: 300,
    nextXp: 700,
    color: '#38bdf8',
    badgeBg: 'bg-sky-600',
  },
  {
    name: 'Achiever',
    level: 4,
    minXp: 700,
    nextXp: 1400,
    color: '#14b8a6',
    badgeBg: 'bg-teal-600',
  },
  {
    name: 'Ace',
    level: 5,
    minXp: 1400,
    nextXp: 2800,
    color: '#10b981',
    badgeBg: 'bg-emerald-600',
  },
  {
    name: 'Legend',
    level: 6,
    minXp: 2800,
    nextXp: 5500,
    color: '#0284c7',
    badgeBg: 'bg-[#0284c7]',
  },
  {
    name: 'Grandmaster',
    level: 7,
    minXp: 5500,
    nextXp: 10000,
    color: '#f43f5e',
    badgeBg: 'bg-rose-600',
  },
];

export function getRankForXp(xp: number): UserRankInfo {
  const safeXp = Math.max(0, Math.floor(xp || 0));
  let current = RANK_TIERS[0];
  for (const tier of RANK_TIERS) {
    if (safeXp >= tier.minXp) {
      current = tier;
    }
  }
  return current;
}

export function getRankProgressPercent(xp: number): number {
  const rank = getRankForXp(xp);
  const span = Math.max(1, rank.nextXp - rank.minXp);
  return Math.min(100, Math.max(0, Math.round(((xp - rank.minXp) / span) * 100)));
}

export function getLocalDayKey(dateInput: Date = new Date()): string {
  const d = dateInput;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysToKey(dayKey: string, deltaDays: number): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return getLocalDayKey(dt);
}

export function getUserInitials(name?: string | null): string {
  const clean = (name || '').trim();
  if (!clean) return 'ST';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export interface RealStreakSnapshot {
  currentStreak: number;
  longestStreak: number;
  studiedToday: boolean;
  last7Days: Array<{
    key: string;
    dayShort: string;
    dateNum: number;
    active: boolean;
    isToday: boolean;
  }>;
}

export function computeRealStreak(activeDaysRaw: string[] = []): RealStreakSnapshot {
  const today = getLocalDayKey();
  const yesterday = addDaysToKey(today, -1);

  const uniqueSet = new Set(
    (Array.isArray(activeDaysRaw) ? activeDaysRaw : []).filter((d) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d),
    ),
  );
  const sorted = Array.from(uniqueSet).sort();
  const studiedToday = uniqueSet.has(today);

  // Compute active consecutive streak ending today (or yesterday if not yet studied today)
  let currentStreak = 0;
  let cursor = studiedToday ? today : uniqueSet.has(yesterday) ? yesterday : '';
  while (cursor && uniqueSet.has(cursor)) {
    currentStreak += 1;
    cursor = addDaysToKey(cursor, -1);
  }

  // Compute longest historical streak
  let longestStreak = 0;
  let running = 0;
  let prevKey = '';
  for (const key of sorted) {
    if (prevKey && addDaysToKey(prevKey, 1) === key) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevKey = key;
  }

  // Build last 7 calendar days (oldest -> today)
  const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const last7Days: RealStreakSnapshot['last7Days'] = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const dt = new Date();
    dt.setDate(dt.getDate() + offset);
    const key = getLocalDayKey(dt);
    last7Days.push({
      key,
      dayShort: weekdayLabels[dt.getDay()],
      dateNum: dt.getDate(),
      active: uniqueSet.has(key),
      isToday: key === today,
    });
  }

  return {
    currentStreak,
    longestStreak: Math.max(longestStreak, currentStreak),
    studiedToday,
    last7Days,
  };
}

function generateStudyAceUsername(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `STUDYACEUSER${suffix}`;
}

export function loadOrCreateUserProfile(): StudyAceUserProfile {
  if (typeof window === 'undefined') {
    return {
      username: 'STUDYACEUSER000001',
      displayName: 'Student',
      xp: 0,
      lecturesWatched: 0,
      notesOpened: 0,
      keysGenerated: 0,
      downloadsSaved: 0,
      watchSecondsTotal: 0,
      dailyStreak: 0,
      longestStreak: 0,
      activeDays: [],
      lastCheckInDay: '',
      recentXpLogs: [],
      createdAt: Date.now(),
    };
  }

  try {
    const raw = window.localStorage.getItem(USER_PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StudyAceUserProfile>;
      if (parsed && typeof parsed.username === 'string' && parsed.username.trim()) {
        const activeDays = Array.isArray(parsed.activeDays)
          ? parsed.activeDays.filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
          : [];
        const streakSnap = computeRealStreak(activeDays);

        // Migrate legacy auto-seeded profiles that had fake XP/streak with 0 real activity
        const hasRealActivity =
          activeDays.length > 0 ||
          (typeof parsed.lecturesWatched === 'number' && parsed.lecturesWatched > 0) ||
          (typeof parsed.notesOpened === 'number' && parsed.notesOpened > 0) ||
          (typeof parsed.watchSecondsTotal === 'number' && parsed.watchSecondsTotal > 0) ||
          (typeof parsed.downloadsSaved === 'number' && parsed.downloadsSaved > 0);

        const rawXp = typeof parsed.xp === 'number' && Number.isFinite(parsed.xp) ? Math.max(0, Math.floor(parsed.xp)) : 0;
        const cleanXp = hasRealActivity ? rawXp : 0;

        const profile: StudyAceUserProfile = {
          username: parsed.username.trim(),
          displayName:
            typeof parsed.displayName === 'string' && parsed.displayName.trim()
              ? parsed.displayName.trim().slice(0, 32)
              : 'Student',
          avatarDataUrl:
            typeof parsed.avatarDataUrl === 'string' && parsed.avatarDataUrl.startsWith('data:image/')
              ? parsed.avatarDataUrl
              : undefined,
          xp: cleanXp,
          lecturesWatched: typeof parsed.lecturesWatched === 'number' ? Math.max(0, parsed.lecturesWatched) : 0,
          notesOpened: typeof parsed.notesOpened === 'number' ? Math.max(0, parsed.notesOpened) : 0,
          keysGenerated: typeof parsed.keysGenerated === 'number' ? Math.max(0, parsed.keysGenerated) : 0,
          downloadsSaved: typeof parsed.downloadsSaved === 'number' ? Math.max(0, parsed.downloadsSaved) : 0,
          watchSecondsTotal: typeof parsed.watchSecondsTotal === 'number' ? Math.max(0, parsed.watchSecondsTotal) : 0,
          dailyStreak: streakSnap.currentStreak,
          longestStreak: Math.max(
            typeof parsed.longestStreak === 'number' ? parsed.longestStreak : 0,
            streakSnap.longestStreak,
          ),
          activeDays,
          lastCheckInDay: activeDays[activeDays.length - 1] || '',
          recentXpLogs: Array.isArray(parsed.recentXpLogs) ? parsed.recentXpLogs.slice(0, 20) : [],
          createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
        };

        saveUserProfile(profile);
        return profile;
      }
    }
  } catch {
    // ignore storage errors
  }

  const fresh: StudyAceUserProfile = {
    username: generateStudyAceUsername(),
    displayName: 'Student',
    xp: 0,
    lecturesWatched: 0,
    notesOpened: 0,
    keysGenerated: 0,
    downloadsSaved: 0,
    watchSecondsTotal: 0,
    dailyStreak: 0,
    longestStreak: 0,
    activeDays: [],
    lastCheckInDay: '',
    recentXpLogs: [],
    createdAt: Date.now(),
  };
  saveUserProfile(fresh);
  return fresh;
}

export function applyRealStudyActivity(
  prev: StudyAceUserProfile,
  opts: {
    xpDelta: number;
    label?: string;
    lectures?: number;
    notes?: number;
    keys?: number;
    downloads?: number;
    watchSeconds?: number;
    countsForStreak?: boolean;
  },
): StudyAceUserProfile {
  const today = getLocalDayKey();
  const shouldCountDay = opts.countsForStreak !== false && (
    opts.xpDelta > 0 ||
    (opts.lectures || 0) > 0 ||
    (opts.notes || 0) > 0 ||
    (opts.downloads || 0) > 0 ||
    (opts.watchSeconds || 0) >= 15
  );

  let nextActiveDays = Array.isArray(prev.activeDays) ? [...prev.activeDays] : [];
  let streakBonusXp = 0;
  const newLogs: XpActivityLog[] = [];

  if (shouldCountDay && !nextActiveDays.includes(today)) {
    nextActiveDays.push(today);
    nextActiveDays = Array.from(new Set(nextActiveDays)).sort().slice(-90);
    streakBonusXp = 10;
    newLogs.push({
      id: `streak_${today}`,
      label: 'Daily study streak bonus',
      delta: 10,
      at: Date.now(),
    });
  }

  if (opts.xpDelta > 0 && opts.label) {
    newLogs.unshift({
      id: `xp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: opts.label,
      delta: opts.xpDelta,
      at: Date.now(),
    });
  }

  const streakSnap = computeRealStreak(nextActiveDays);
  const next: StudyAceUserProfile = {
    ...prev,
    xp: Math.max(0, prev.xp + Math.max(0, Math.round(opts.xpDelta)) + streakBonusXp),
    lecturesWatched: prev.lecturesWatched + (opts.lectures || 0),
    notesOpened: prev.notesOpened + (opts.notes || 0),
    keysGenerated: prev.keysGenerated + (opts.keys || 0),
    downloadsSaved: (prev.downloadsSaved || 0) + (opts.downloads || 0),
    watchSecondsTotal: (prev.watchSecondsTotal || 0) + Math.max(0, Math.round(opts.watchSeconds || 0)),
    activeDays: nextActiveDays,
    dailyStreak: streakSnap.currentStreak,
    longestStreak: Math.max(prev.longestStreak || 0, streakSnap.longestStreak),
    lastCheckInDay: nextActiveDays[nextActiveDays.length - 1] || prev.lastCheckInDay || '',
    recentXpLogs: [...newLogs, ...(prev.recentXpLogs || [])].slice(0, 20),
  };

  saveUserProfile(next);
  return next;
}

export function updateProfileDisplayName(
  prev: StudyAceUserProfile,
  nextName: string,
): StudyAceUserProfile {
  const cleaned = nextName.replace(/\s+/g, ' ').trim().slice(0, 32) || 'Student';
  const next: StudyAceUserProfile = {
    ...prev,
    displayName: cleaned,
  };
  saveUserProfile(next);
  return next;
}

export function updateProfileAvatar(
  prev: StudyAceUserProfile,
  avatarDataUrl?: string,
): StudyAceUserProfile {
  const next: StudyAceUserProfile = {
    ...prev,
    avatarDataUrl: avatarDataUrl || undefined,
  };
  saveUserProfile(next);
  return next;
}

export function saveUserProfile(profile: StudyAceUserProfile): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // ignore quota errors
  }
}

export async function syncUserProfileToServer(
  profile: StudyAceUserProfile,
  extra?: { hasValidKey?: boolean; keyExp?: number | null; event?: 'heartbeat' | 'lecture' | 'note' | 'key' },
): Promise<void> {
  try {
    const rank = getRankForXp(profile.xp);
    await fetch('/api/users/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: profile.username,
        displayName: profile.displayName || 'Student',
        xp: profile.xp,
        rank: rank.name,
        level: rank.level,
        lecturesWatched: profile.lecturesWatched,
        notesOpened: profile.notesOpened,
        keysGenerated: profile.keysGenerated,
        dailyStreak: profile.dailyStreak,
        hasValidKey: Boolean(extra?.hasValidKey),
        keyExp: extra?.keyExp ?? null,
        event: extra?.event || 'heartbeat',
      }),
    });
  } catch {
    // non-fatal telemetry sync
  }
}
