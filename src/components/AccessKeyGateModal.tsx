import {
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  LogOut,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type FormEvent } from 'react';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';

interface AccessKeyGateModalProps {
  open: boolean;
  siteName: string;
  durationHours: number;
  bannerMessage?: string;
  tutorialUrl?: string;
  isVerifyingReturn?: boolean;
  verifyError?: string | null;
  hasValidKey: boolean;
  remainingLabel?: string;
  username?: string;
  onClose: () => void;
  onRevokeSession?: () => void;
  onCustomKeyUnlocked?: (passToken: string, exp: number, label?: string) => void;
  onNotify?: (kind: 'loading' | 'success' | 'error', msg: string) => void;
}

function YouTubeLogoIcon({ className = 'w-6 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 20" fill="none" className={className} aria-hidden="true">
      <rect width="28" height="20" rx="5.5" fill="#FF0000" />
      <path d="M11.5 6.2L18.2 10L11.5 13.8V6.2Z" fill="#FFFFFF" />
    </svg>
  );
}

export function AccessKeyGateModal({
  open,
  siteName,
  durationHours,
  tutorialUrl,
  isVerifyingReturn = false,
  verifyError = null,
  hasValidKey,
  remainingLabel,
  username,
  onClose,
  onRevokeSession,
  onCustomKeyUnlocked,
  onNotify,
}: AccessKeyGateModalProps) {
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState('');

  const [manualKey, setManualKey] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState('');

  const handleGenerateKey = async () => {
    if (generating) return;
    hapticBounce();
    setGenerating(true);
    setGenError('');

    try {
      const resp = await fetch('/api/access-key/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          origin: window.location.origin,
          username: username || '',
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        url?: string;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.url) {
        const msg = json.error || 'Try again';
        setGenError(msg);
        onNotify?.('error', msg);
        setGenerating(false);
        return;
      }

      hapticSuccess();
      onNotify?.('loading', 'Redirecting...');
      // Immediate direct redirect on tap (no intermediate Copy Link / New Link screen)
      window.location.assign(json.url);
    } catch {
      setGenError('Network error');
      onNotify?.('error', 'Network error');
      setGenerating(false);
    }
  };

  const handleRedeemManualKey = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = manualKey.trim();
    if (!cleaned || redeeming) return;
    hapticBounce();
    setRedeeming(true);
    setRedeemError('');

    try {
      const resp = await fetch('/api/access-key/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: cleaned,
          username: username || '',
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        passToken?: string;
        exp?: number;
        label?: string;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.passToken || !json.exp) {
        const msg = json.error || 'Invalid key';
        setRedeemError(msg);
        onNotify?.('error', msg);
        return;
      }

      hapticSuccess();
      setManualKey('');
      onCustomKeyUnlocked?.(json.passToken, json.exp, json.label);
    } catch {
      setRedeemError('Network error');
      onNotify?.('error', 'Network error');
    } finally {
      setRedeeming(false);
    }
  };

  const hasTutorialLink = Boolean(tutorialUrl && /^https?:\/\//i.test(tutorialUrl.trim()));

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-[125] bg-slate-950/55 backdrop-blur-md flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-[372px] rounded-[16px] bg-[#0a1322]/82 backdrop-blur-2xl border border-sky-300/20 p-4 flex flex-col gap-3 text-white shadow-2xl"
          >
            {/* Header Row */}
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-10 h-10 rounded-[10px] border flex items-center justify-center shrink-0 ${
                    hasValidKey
                      ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-400'
                      : 'bg-sky-500/15 border-sky-300/25 text-[#38bdf8]'
                  }`}
                >
                  {isVerifyingReturn ? (
                    <Loader2 className="w-4.5 h-4.5 animate-spin" />
                  ) : hasValidKey ? (
                    <ShieldCheck className="w-4.5 h-4.5" />
                  ) : (
                    <KeyRound className="w-4.5 h-4.5" />
                  )}
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-[16px] font-bold tracking-tight text-white truncate">
                    {isVerifyingReturn
                      ? 'Verifying Key...'
                      : hasValidKey
                        ? 'Access Active'
                        : `Unlock ${siteName}`}
                  </h2>
                  <p className="text-[11.5px] font-semibold text-slate-400">
                    {hasValidKey ? remainingLabel || 'Pass unlocked' : `${durationHours}h Free Access`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  onClose();
                }}
                aria-label="Close"
                className="w-8 h-8 rounded-[9px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/18 text-slate-300 hover:text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {hasValidKey ? (
              <div className="flex flex-col gap-2.5">
                <div className="px-3.5 py-2.5 rounded-[10px] bg-emerald-500/14 border border-emerald-400/30 flex items-center justify-between">
                  <span className="flex items-center gap-2 text-[12.5px] font-bold text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Pass Active</span>
                  </span>
                  {remainingLabel && (
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-mono font-bold text-emerald-300 tabular-nums">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{remainingLabel}</span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full h-10 rounded-[9px] sa-btn-cyan text-[13.5px] font-bold cursor-pointer transition-colors"
                >
                  Continue
                </button>
                {onRevokeSession && (
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      onRevokeSession();
                    }}
                    className="w-full h-9 rounded-[9px] bg-rose-500/12 hover:bg-rose-500/20 border border-rose-400/30 text-rose-300 text-[12.5px] font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Revoke Session</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="rounded-[10px] bg-white/[0.05] border border-sky-300/15 px-3 py-2.5 flex flex-col gap-1.5">
                  <div className="flex items-center gap-2.5 text-[12px] font-medium text-slate-200">
                    <span className="w-5 h-5 rounded-[5px] bg-sky-500/20 border border-sky-300/25 text-sky-200 text-[10.5px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                      1
                    </span>
                    <span>Tap Generate Verification Key</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-[12px] font-medium text-slate-200">
                    <span className="w-5 h-5 rounded-[5px] bg-sky-500/20 border border-sky-300/25 text-sky-200 text-[10.5px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                      2
                    </span>
                    <span>Complete quick verification</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-[12px] font-medium text-slate-200">
                    <span className="w-5 h-5 rounded-[5px] bg-sky-500/20 border border-sky-300/25 text-sky-200 text-[10.5px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                      3
                    </span>
                    <span>Auto-unlock for {durationHours}h</span>
                  </div>
                </div>

                {(verifyError || genError) && (
                  <div className="px-3 py-2 rounded-[8px] bg-rose-500/15 border border-rose-400/30 text-[11.5px] font-semibold text-rose-300 text-center">
                    {verifyError || genError}
                  </div>
                )}

                <button
                  type="button"
                  disabled={generating || isVerifyingReturn}
                  onClick={() => void handleGenerateKey()}
                  className="w-full h-10 rounded-[9px] sa-btn-cyan text-[13.5px] font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-60"
                >
                  {generating ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Redirecting...</span>
                    </>
                  ) : (
                    <>
                      <KeyRound className="w-4 h-4" />
                      <span>Generate Verification Key</span>
                    </>
                  )}
                </button>

                <form onSubmit={handleRedeemManualKey} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={manualKey}
                    onChange={(e) => {
                      setManualKey(e.target.value);
                      setRedeemError('');
                    }}
                    placeholder="Enter access key"
                    className="flex-1 min-w-0 h-9 px-3 rounded-[9px] text-[12.5px] font-medium bg-white/[0.06] border border-sky-300/18 focus:border-[#38bdf8] text-white placeholder:text-slate-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={redeeming || !manualKey.trim()}
                    className="h-9 px-3 rounded-[9px] bg-white/[0.08] hover:bg-white/[0.14] border border-sky-300/20 text-white text-[12px] font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors disabled:opacity-45"
                  >
                    {redeeming ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Unlock className="w-3.5 h-3.5" />
                    )}
                    <span>Unlock</span>
                  </button>
                </form>

                {redeemError && (
                  <p className="text-[11px] font-semibold text-rose-400 text-center">
                    {redeemError}
                  </p>
                )}

                {hasTutorialLink ? (
                  <a
                    href={tutorialUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => hapticTap()}
                    className="w-full h-9 px-3.5 rounded-[9px] bg-white/[0.06] hover:bg-white/[0.12] border border-sky-300/18 text-slate-100 text-[12px] font-semibold flex items-center justify-center gap-2 transition-colors"
                  >
                    <YouTubeLogoIcon className="w-5 h-3.5 shrink-0" />
                    <span>How to Generate Key?</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      onNotify?.('loading', 'Tutorial video coming soon!');
                    }}
                    className="w-full h-9 px-3.5 rounded-[9px] bg-white/[0.06] hover:bg-white/[0.12] border border-sky-300/18 text-slate-100 text-[12px] font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <YouTubeLogoIcon className="w-5 h-3.5 shrink-0" />
                    <span>How to Generate Key?</span>
                  </button>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
