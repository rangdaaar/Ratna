export type RevisionPinTag = 'Important' | 'Formula' | 'Doubt' | 'PYQ';

export interface VideoRevisionPin {
  id: string;
  lectureKey: string;
  lectureId: string;
  title: string;
  subtitle: string;
  playUrl: string;
  poster?: string;
  batchId?: string;
  subjectSlug?: string;
  timeSec: number;
  tag: RevisionPinTag;
  note: string;
  createdAt: number;
}

export interface ChapterLectureRegistryEntry {
  lectureIds: string[];
  totalLectures: number;
  updatedAt: number;
}

export interface DailyFocusStats {
  dateKey: string;
  focusMinutesToday: number;
  sessionsToday: number;
  dailyGoalMinutes: number;
}

const VIDEO_PINS_KEY = 'studyace_video_pins_v1';
const CHAPTER_REGISTRY_KEY = 'studyace_chapter_registry_v1';
const FOCUS_STATS_KEY = 'studyace_focus_stats_v1';
const PENDING_SEEK_PIN_KEY = 'studyace_pending_pin_seek_v1';

export function getTodayDateKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatPinTime(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return '0:00';
  const s = Math.floor(totalSec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function readVideoPins(): VideoRevisionPin[] {
  try {
    const raw = window.localStorage.getItem(VIDEO_PINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is VideoRevisionPin =>
        Boolean(p && typeof p === 'object' && typeof p.id === 'string' && typeof p.timeSec === 'number'),
    );
  } catch {
    return [];
  }
}

export function saveVideoPin(pin: Omit<VideoRevisionPin, 'id' | 'createdAt'>): VideoRevisionPin {
  const created: VideoRevisionPin = {
    ...pin,
    id: `pin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timeSec: Math.max(0, Math.floor(pin.timeSec)),
    note: pin.note.trim().slice(0, 140),
    createdAt: Date.now(),
  };
  const existing = readVideoPins();
  const next = [created, ...existing].slice(0, 200);
  try {
    window.localStorage.setItem(VIDEO_PINS_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event('studyace:pins-changed'));
  } catch {
    // ignore storage quota errors
  }
  return created;
}

export function deleteVideoPin(pinId: string): VideoRevisionPin[] {
  const next = readVideoPins().filter((p) => p.id !== pinId);
  try {
    window.localStorage.setItem(VIDEO_PINS_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event('studyace:pins-changed'));
  } catch {
    // ignore
  }
  return next;
}

export function setPendingPinSeek(lectureKey: string, timeSec: number): void {
  try {
    window.sessionStorage.setItem(
      PENDING_SEEK_PIN_KEY,
      JSON.stringify({ lectureKey, timeSec: Math.max(0, Math.floor(timeSec)), ts: Date.now() }),
    );
  } catch {
    // ignore
  }
}

export function consumePendingPinSeek(lectureKey: string): number | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_SEEK_PIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { lectureKey?: string; timeSec?: number; ts?: number };
    if (!parsed || typeof parsed.timeSec !== 'number') return null;
    if (Date.now() - (parsed.ts || 0) > 60_000) {
      window.sessionStorage.removeItem(PENDING_SEEK_PIN_KEY);
      return null;
    }
    if (parsed.lectureKey === lectureKey || !parsed.lectureKey) {
      window.sessionStorage.removeItem(PENDING_SEEK_PIN_KEY);
      return parsed.timeSec;
    }
    return null;
  } catch {
    return null;
  }
}

export function readChapterRegistry(): Record<string, ChapterLectureRegistryEntry> {
  try {
    const raw = window.localStorage.getItem(CHAPTER_REGISTRY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ChapterLectureRegistryEntry>) : {};
  } catch {
    return {};
  }
}

export function registerChapterLectures(
  batchId: string,
  subjectSlug: string,
  topicKey: string,
  lectureIds: string[],
  totalLecturesHint?: number,
): Record<string, ChapterLectureRegistryEntry> {
  if (!batchId || !subjectSlug || !topicKey) return readChapterRegistry();
  const reg = readChapterRegistry();
  const key = `${batchId}::${subjectSlug}::${topicKey}`;
  const cleanIds = Array.from(new Set(lectureIds.filter(Boolean))).slice(0, 250);
  const existing = reg[key];
  const mergedIds = existing
    ? Array.from(new Set([...existing.lectureIds, ...cleanIds])).slice(0, 250)
    : cleanIds;
  const total = Math.max(totalLecturesHint || 0, mergedIds.length);
  reg[key] = {
    lectureIds: mergedIds,
    totalLectures: total,
    updatedAt: Date.now(),
  };
  const keys = Object.keys(reg);
  if (keys.length > 300) {
    keys
      .sort((a, b) => (reg[a]?.updatedAt || 0) - (reg[b]?.updatedAt || 0))
      .slice(0, keys.length - 250)
      .forEach((k) => delete reg[k]);
  }
  try {
    window.localStorage.setItem(CHAPTER_REGISTRY_KEY, JSON.stringify(reg));
  } catch {
    // ignore
  }
  return reg;
}

export function computeChapterCompletionPct(
  registry: Record<string, ChapterLectureRegistryEntry>,
  completedSet: Set<string>,
  batchId: string,
  subjectSlug: string,
  topicKeys: string[],
  fallbackTotalLectures: number,
): { pct: number; doneCount: number; totalCount: number } {
  let entry: ChapterLectureRegistryEntry | undefined;
  for (const tk of topicKeys) {
    if (!tk) continue;
    const hit = registry[`${batchId}::${subjectSlug}::${tk}`];
    if (hit && hit.lectureIds.length > 0) {
      entry = hit;
      break;
    }
  }
  if (!entry || entry.lectureIds.length === 0) {
    return { pct: 0, doneCount: 0, totalCount: Math.max(0, fallbackTotalLectures) };
  }
  let done = 0;
  for (const id of entry.lectureIds) {
    if (completedSet.has(id)) done += 1;
  }
  const total = Math.max(fallbackTotalLectures, entry.totalLectures, entry.lectureIds.length);
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return { pct, doneCount: done, totalCount: total };
}

export function readDailyFocusStats(): DailyFocusStats {
  const today = getTodayDateKey();
  try {
    const raw = window.localStorage.getItem(FOCUS_STATS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DailyFocusStats>;
      const goal =
        typeof parsed.dailyGoalMinutes === 'number' && parsed.dailyGoalMinutes >= 30
          ? Math.min(720, parsed.dailyGoalMinutes)
          : 120;
      if (parsed.dateKey === today) {
        return {
          dateKey: today,
          focusMinutesToday: Math.max(0, Number(parsed.focusMinutesToday) || 0),
          sessionsToday: Math.max(0, Number(parsed.sessionsToday) || 0),
          dailyGoalMinutes: goal,
        };
      }
      return {
        dateKey: today,
        focusMinutesToday: 0,
        sessionsToday: 0,
        dailyGoalMinutes: goal,
      };
    }
  } catch {
    // ignore
  }
  return {
    dateKey: today,
    focusMinutesToday: 0,
    sessionsToday: 0,
    dailyGoalMinutes: 120,
  };
}

export function saveDailyFocusStats(next: DailyFocusStats): void {
  try {
    window.localStorage.setItem(FOCUS_STATS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function playSoftFocusChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.45);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1200);
  } catch {
    // ignore audio block
  }
}
