import React, { useMemo, useState } from 'react';
import {
  Bookmark,
  Flame,
  Pause,
  Play,
  RotateCcw,
  Target,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatPinTime,
  type DailyFocusStats,
  type RevisionPinTag,
  type VideoRevisionPin,
} from '../utils/studyToolkit';

export interface FocusPreset {
  id: 'pomodoro' | 'deep' | 'sprint' | 'break';
  label: string;
  minutes: number;
  sublabel: string;
}

export const FOCUS_PRESETS: FocusPreset[] = [
  { id: 'pomodoro', label: '25m', minutes: 25, sublabel: 'Pomodoro' },
  { id: 'deep', label: '50m', minutes: 50, sublabel: 'Deep Study' },
  { id: 'sprint', label: '90m', minutes: 90, sublabel: 'Exam Sprint' },
  { id: 'break', label: '5m', minutes: 5, sublabel: 'Short Break' },
];

interface StudyFocusToolkitModalProps {
  open: boolean;
  initialTab?: 'timer' | 'pins';
  onClose: () => void;
  presetId: FocusPreset['id'];
  remainingSec: number;
  totalSec: number;
  running: boolean;
  focusStats: DailyFocusStats;
  onSelectPreset: (preset: FocusPreset) => void;
  onToggleRun: () => void;
  onResetTimer: () => void;
  onChangeDailyGoal: (goalMinutes: number) => void;
  pins: VideoRevisionPin[];
  onJumpToPin: (pin: VideoRevisionPin) => void;
  onDeletePin: (pinId: string) => void;
}

const TAG_STYLES: Record<RevisionPinTag, string> = {
  Important: 'bg-[#0ea5e9]/18 text-[#38bdf8] border-[#38bdf8]/35',
  Formula: 'bg-cyan-500/18 text-cyan-300 border-cyan-400/35',
  Doubt: 'bg-amber-500/18 text-amber-300 border-amber-400/35',
  PYQ: 'bg-emerald-500/18 text-emerald-300 border-emerald-400/35',
};

export const StudyFocusToolkitModal: React.FC<StudyFocusToolkitModalProps> = ({
  open,
  initialTab = 'timer',
  onClose,
  presetId,
  remainingSec,
  totalSec,
  running,
  focusStats,
  onSelectPreset,
  onToggleRun,
  onResetTimer,
  onChangeDailyGoal,
  pins,
  onJumpToPin,
  onDeletePin,
}) => {
  const [activeTab, setActiveTab] = useState<'timer' | 'pins'>(initialTab);
  const [pinTagFilter, setPinTagFilter] = useState<'All' | RevisionPinTag>('All');

  const filteredPins = useMemo(() => {
    if (pinTagFilter === 'All') return pins;
    return pins.filter((p) => p.tag === pinTagFilter);
  }, [pins, pinTagFilter]);

  if (!open) return null;

  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  const clockStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const pct = totalSec > 0 ? Math.min(100, Math.max(0, ((totalSec - remainingSec) / totalSec) * 100)) : 0;
  const ringRadius = 74;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - pct / 100);

  const goalPct =
    focusStats.dailyGoalMinutes > 0
      ? Math.min(100, Math.round((focusStats.focusMinutesToday / focusStats.dailyGoalMinutes) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/55 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[420px] max-h-[84vh] rounded-t-2xl sm:rounded-2xl bg-[#0a1322]/85 backdrop-blur-2xl border border-sky-300/20 shadow-2xl text-white flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 pt-3.5 pb-2.5 border-b border-sky-300/15 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#0ea5e9]/18 border border-[#38bdf8]/35 flex items-center justify-center text-[#38bdf8]">
              {activeTab === 'timer' ? <Timer className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
            </div>
            <div>
              <h2 className="font-display text-[15px] font-bold text-white leading-tight">
                Study Focus &amp; Pins
              </h2>
              <p className="text-[11px] text-slate-400">
                {focusStats.focusMinutesToday}m focused today · {pins.length} saved pins
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Study Toolkit"
            className="w-7.5 h-7.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] flex items-center justify-center text-slate-300 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Segmented Switcher */}
        <div className="px-4 pt-2.5">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/[0.05] border border-sky-300/12">
            <button
              type="button"
              onClick={() => setActiveTab('timer')}
              className={`h-8 rounded-lg text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'timer'
                  ? 'sa-btn-cyan text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Timer className="w-3.5 h-3.5" />
              <span>Focus Timer</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pins')}
              className={`h-8 rounded-lg text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'pins'
                  ? 'sa-btn-cyan text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span>Revision Pins ({pins.length})</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3.5">
          {activeTab === 'timer' ? (
            <div className="flex flex-col items-center gap-3.5">
              {/* Preset Buttons */}
              <div className="w-full grid grid-cols-4 gap-1.5">
                {FOCUS_PRESETS.map((p) => {
                  const active = presetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onSelectPreset(p)}
                      className={`py-1.5 px-1 rounded-xl border text-center cursor-pointer transition-all ${
                        active
                          ? 'bg-[#0ea5e9]/22 border-[#38bdf8]/65 text-white'
                          : 'bg-white/[0.05] border-sky-300/12 text-slate-400 hover:text-white'
                      }`}
                    >
                      <div className="text-[13px] font-bold leading-tight">{p.label}</div>
                      <div className="text-[9.5px] opacity-80 mt-0.5 truncate">{p.sublabel}</div>
                    </button>
                  );
                })}
              </div>

              {/* Circular Countdown Ring */}
              <div className="relative w-40 h-40 flex items-center justify-center my-0.5">
                <svg className="w-full h-full -rotate-90" viewBox="0 0 176 176">
                  <circle
                    cx="88"
                    cy="88"
                    r={ringRadius}
                    fill="none"
                    stroke="rgba(56,189,248,0.12)"
                    strokeWidth="8"
                  />
                  <circle
                    cx="88"
                    cy="88"
                    r={ringRadius}
                    fill="none"
                    stroke={presetId === 'break' ? '#10b981' : '#0ea5e9'}
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-[stroke-dashoffset] duration-500"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-mono text-[32px] font-extrabold tracking-tight text-white tabular-nums">
                    {clockStr}
                  </span>
                  <span className="text-[10.5px] font-medium text-slate-400 uppercase tracking-wider mt-0.5">
                    {running ? (presetId === 'break' ? 'Break Running' : 'Deep Focus') : 'Ready'}
                  </span>
                </div>
              </div>

              {/* Timer Controls */}
              <div className="w-full flex items-center gap-2">
                <button
                  type="button"
                  onClick={onToggleRun}
                  className="flex-1 h-10 rounded-xl sa-btn-cyan text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] transition-transform"
                >
                  {running ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
                  <span>{running ? 'Pause Session' : 'Start Focus'}</span>
                </button>
                <button
                  type="button"
                  onClick={onResetTimer}
                  aria-label="Reset timer"
                  className="w-10 h-10 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-sky-300/15 text-slate-200 flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              </div>

              {/* Daily Goal Progress Card */}
              <div className="w-full rounded-xl bg-white/[0.05] border border-sky-300/14 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-white">
                    <Target className="w-3.5 h-3.5 text-[#38bdf8]" />
                    <span>Today&apos;s Study Goal</span>
                  </div>
                  <span className="text-[11.5px] font-semibold text-[#38bdf8] tabular-nums">
                    {focusStats.focusMinutesToday} / {focusStats.dailyGoalMinutes} min ({goalPct}%)
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    style={{ width: `${goalPct}%` }}
                    className={`h-full rounded-full transition-all duration-300 ${
                      goalPct >= 100
                        ? 'bg-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.6)]'
                        : 'bg-gradient-to-r from-[#0284c7] to-[#10b981] shadow-[0_0_10px_rgba(14,165,233,0.5)]'
                    }`}
                  />
                </div>
                <div className="flex items-center justify-between pt-0.5">
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                    <Flame className="w-3.5 h-3.5 text-amber-400" />
                    {focusStats.sessionsToday} completed {focusStats.sessionsToday === 1 ? 'session' : 'sessions'}
                  </span>
                  <div className="flex items-center gap-1">
                    {[60, 120, 240, 360].map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => onChangeDailyGoal(g)}
                        className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer ${
                          focusStats.dailyGoalMinutes === g
                            ? 'bg-[#0ea5e9] text-white'
                            : 'bg-white/[0.07] text-slate-400 hover:text-white'
                        }`}
                      >
                        {g / 60}h
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Tag Filters */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {(['All', 'Important', 'Formula', 'Doubt', 'PYQ'] as const).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setPinTagFilter(tag)}
                    className={`px-2.5 py-1 rounded-lg text-[11.5px] font-semibold shrink-0 cursor-pointer border transition-colors ${
                      pinTagFilter === tag
                        ? 'bg-[#0ea5e9] border-[#38bdf8] text-white'
                        : 'bg-white/[0.05] border-sky-300/12 text-slate-400 hover:text-white'
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>

              {filteredPins.length === 0 ? (
                <div className="rounded-xl bg-white/[0.04] border border-sky-300/12 p-5 text-center space-y-1.5">
                  <Bookmark className="w-6 h-6 text-[#38bdf8] mx-auto opacity-85" />
                  <p className="text-[13px] font-semibold text-white">No saved revision pins yet</p>
                  <p className="text-[11.5px] text-slate-400 leading-relaxed">
                    While watching any lecture, tap the <strong className="text-white">Pin</strong> button in the player top bar to save Formulas, Doubts, or PYQ timestamps for 1-tap revision.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredPins.map((pin) => (
                    <div
                      key={pin.id}
                      className="rounded-xl bg-white/[0.05] border border-sky-300/14 p-2.5 flex items-start justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => onJumpToPin(pin)}
                        className="flex-1 min-w-0 text-left cursor-pointer group"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-2 py-0.5 rounded-md bg-[#0ea5e9]/22 text-[#38bdf8] font-mono text-[11px] font-bold">
                            {formatPinTime(pin.timeSec)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${TAG_STYLES[pin.tag]}`}
                          >
                            {pin.tag}
                          </span>
                        </div>
                        <p className="text-[12.5px] font-semibold text-white group-hover:text-[#38bdf8] mt-1 line-clamp-1">
                          {pin.note || pin.title}
                        </p>
                        <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                          {pin.title}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeletePin(pin.id)}
                        aria-label="Delete pin"
                        className="w-7.5 h-7.5 rounded-lg bg-white/[0.06] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
