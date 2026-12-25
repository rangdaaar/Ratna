import { ArrowUpRight, X } from 'lucide-react';
import { hapticBounce, hapticTap } from '../utils/haptics';

interface TelegramWelcomeModalProps {
  open: boolean;
  siteName: string;
  logoUrl?: string;
  channelLink: string;
  channelHandle?: string;
  apkUrl?: string;
  onClose: () => void;
  onDismiss24h?: () => void;
}

export function TelegramWelcomeModal({
  open,
  siteName,
  logoUrl,
  channelLink,
  onClose,
  onDismiss24h,
}: TelegramWelcomeModalProps) {
  if (!open) return null;

  const officialLogoSrc = logoUrl && logoUrl.trim() ? logoUrl.trim() : '/studyace-logo.png';

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[130] bg-slate-950/50 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="hex-glass-popover w-full max-w-[324px] rounded-[18px] p-4 shadow-2xl flex flex-col items-center text-center"
      >
        <div className="relative w-full aspect-[16/10] rounded-[12px] overflow-hidden bg-slate-100/80 dark:bg-[#071122]/85">
          <img
            src={officialLogoSrc}
            alt={siteName || 'Study Ace'}
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain object-center block p-2"
          />
          <button
            type="button"
            onClick={() => {
              hapticTap();
              onClose();
            }}
            aria-label="Close popup"
            className="absolute top-2 right-2 w-7 h-7 rounded-full bg-slate-950/60 hover:bg-slate-950/80 backdrop-blur-md text-white flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <h2 className="font-display text-[19px] font-extrabold text-slate-900 dark:text-white leading-tight mt-3.5">
          Telegram Community !!
        </h2>

        <p className="text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed mt-1.5">
          Join The Channel For Latest Updates 👍
          <br />
          Don&apos;t miss any Future updates!
        </p>

        <a
          href={channelLink || 'https://t.me/+s_328SutElUwOWI1'}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            hapticBounce();
            onClose();
          }}
          className="mt-3.5 w-full h-[40px] rounded-[10px] sa-btn-cyan text-[13.5px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
        >
          <span>Join Now!</span>
          <ArrowUpRight className="w-4 h-4 stroke-[2.2]" />
        </a>

        <button
          type="button"
          onClick={() => {
            hapticTap();
            if (onDismiss24h) onDismiss24h();
            else onClose();
          }}
          className="mt-2.5 py-1 text-[12.5px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer transition-colors"
        >
          Maybe Later
        </button>
      </div>
    </div>
  );
}
