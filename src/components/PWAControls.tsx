import {
  CheckCircle2,
  Download,
  ExternalLink,
  MoreVertical,
  Share,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const standaloneMq =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(display-mode: standalone)').matches;
      return Boolean(
        standaloneMq || (window.navigator as { standalone?: boolean }).standalone === true,
      );
    } catch {
      return false;
    }
  });

  const isIOS =
    typeof navigator !== 'undefined' &&
    /iPad|iPhone|iPod/.test(navigator.userAgent) &&
    !(window as unknown as { MSStream?: unknown }).MSStream;

  const isInIframe = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      if (typeof window.matchMedia === 'function') {
        mq = window.matchMedia('(display-mode: standalone)');
      }
    } catch {
      mq = null;
    }
    const onModeChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
    };
    mq?.addEventListener?.('change', onModeChange);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);

    return () => {
      mq?.removeEventListener?.('change', onModeChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const triggerPrompt = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
    return outcome;
  }, [deferredPrompt]);

  return {
    canNativeInstall: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isInIframe,
    triggerPrompt,
  };
}

export function PWAInstallButton({
  variant = 'drawer',
  enabled = true,
  apkUrl,
  siteName = 'Study Ace',
  logoUrl = '/studyace-logo.png',
  onOpenCallback,
}: {
  variant?: 'drawer' | 'card' | 'menu' | 'header' | 'banner';
  enabled?: boolean;
  apkUrl?: string;
  siteName?: string;
  logoUrl?: string;
  onOpenCallback?: () => void;
}) {
  const { canNativeInstall, isInstalled, isIOS, isInIframe, triggerPrompt } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  if (!enabled) {
    return null;
  }

  if (isInstalled && variant !== 'menu') {
    return null;
  }

  if (variant === 'banner' && bannerDismissed) {
    return null;
  }

  const safeApkUrl =
    apkUrl && (/^https?:\/\//i.test(apkUrl.trim()) || apkUrl.trim().startsWith('/api/download/'))
      ? apkUrl.trim()
      : '';

  const handleInstallClick = async () => {
    hapticBounce();
    if (canNativeInstall) {
      const outcome = await triggerPrompt();
      if (outcome === 'accepted') {
        hapticSuccess();
        onOpenCallback?.();
        return;
      }
    }
    setShowGuide(true);
  };

  if (safeApkUrl) {
    if (variant === 'header') {
      return (
        <a
          href={safeApkUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            hapticBounce();
            onOpenCallback?.();
          }}
          className="h-8 px-2.5 rounded-[8px] sa-btn-cyan text-[11.5px] font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>Install</span>
        </a>
      );
    }

    if (variant === 'banner') {
      return (
        <div className="hex-glass-card mb-3 p-2.5 rounded-[12px] flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={logoUrl || '/studyace-logo.png'}
              alt={siteName}
              className="w-8 h-8 rounded-[8px] object-contain shrink-0"
            />
            <div className="min-w-0">
              <p className="font-display text-[13px] font-bold text-slate-900 dark:text-white truncate">
                Install {siteName} App
              </p>
              <p className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
                Fast access &amp; offline lectures
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <a
              href={safeApkUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => hapticBounce()}
              className="px-2.5 py-1.5 rounded-[8px] sa-btn-cyan text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install</span>
            </a>
            <button
              type="button"
              onClick={() => setBannerDismissed(true)}
              aria-label="Dismiss install banner"
              className="w-7 h-7 rounded-lg bg-slate-200/75 dark:bg-white/[0.08] text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      );
    }

    if (variant === 'menu') {
      return (
        <a
          href={safeApkUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            hapticBounce();
            onOpenCallback?.();
          }}
          className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-[10px] text-[13.5px] font-semibold text-slate-700 dark:text-slate-100 bg-slate-100/75 dark:bg-white/[0.06] backdrop-blur-md hover:bg-slate-200/70 dark:hover:bg-white/[0.1] transition-colors"
        >
          <span className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-[8px] bg-[#0284c7] text-white flex items-center justify-center shrink-0">
              <Smartphone className="w-3.5 h-3.5" />
            </span>
            <span>Download Our App</span>
          </span>
          <Download className="w-4 h-4 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
        </a>
      );
    }

    return (
      <a
        href={safeApkUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          hapticBounce();
          onOpenCallback?.();
        }}
        className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] sa-btn-cyan text-xs font-semibold transition-colors"
      >
        <Smartphone className="w-3.5 h-3.5" />
        <span>Install App</span>
      </a>
    );
  }

  return (
    <>
      {variant === 'header' ? (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="h-8 px-2.5 rounded-[8px] sa-btn-cyan text-[11.5px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>Install</span>
        </button>
      ) : variant === 'banner' ? (
        <div className="hex-glass-card mb-3 p-2.5 rounded-[12px] flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={logoUrl || '/studyace-logo.png'}
              alt={siteName}
              className="w-8 h-8 rounded-[8px] object-contain shrink-0"
            />
            <div className="min-w-0">
              <p className="font-display text-[13px] font-bold text-slate-900 dark:text-white truncate">
                Install {siteName} App
              </p>
              <p className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
                Fast access &amp; offline lectures
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              className="px-2.5 py-1.5 rounded-[8px] sa-btn-cyan text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install</span>
            </button>
            <button
              type="button"
              onClick={() => setBannerDismissed(true)}
              aria-label="Dismiss install banner"
              className="w-7 h-7 rounded-lg bg-slate-200/75 dark:bg-white/[0.08] text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : variant === 'menu' ? (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-[10px] text-[13.5px] font-semibold text-slate-700 dark:text-slate-100 bg-slate-100/75 dark:bg-white/[0.06] backdrop-blur-md hover:bg-slate-200/70 dark:hover:bg-white/[0.1] cursor-pointer transition-colors"
        >
          <span className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-[8px] bg-[#0284c7] text-white flex items-center justify-center shrink-0">
              <Smartphone className="w-3.5 h-3.5" />
            </span>
            <span>{isInstalled ? 'App Installed' : 'Install Our App'}</span>
          </span>
          <Download className="w-4 h-4 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
        </button>
      ) : variant === 'drawer' ? (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-[10px] text-[13px] font-bold sa-btn-cyan cursor-pointer transition-colors"
        >
          <span className="flex items-center gap-2.5">
            <span className="w-6 h-6 rounded-lg bg-white/18 flex items-center justify-center shrink-0">
              <Smartphone className="w-3.5 h-3.5" />
            </span>
            <span>Install Our App</span>
          </span>
          <Download className="w-4 h-4 shrink-0" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] sa-btn-cyan text-xs font-semibold cursor-pointer transition-colors"
        >
          <Smartphone className="w-3.5 h-3.5" />
          <span>Install App</span>
        </button>
      )}

      {showGuide &&
        createPortal(
          <div
            onClick={() => setShowGuide(false)}
            className="fixed inset-0 z-[120] bg-slate-950/50 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-5"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="hex-glass-popover w-full sm:max-w-md rounded-t-[18px] sm:rounded-[16px] p-4 sm:p-5 flex flex-col gap-3.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={logoUrl || '/studyace-logo.png'}
                    alt={siteName}
                    className="w-10 h-10 rounded-[10px] object-contain shrink-0"
                  />
                  <div className="min-w-0">
                    <h3 className="font-display text-[15px] font-extrabold text-slate-900 dark:text-white truncate">
                      Install {siteName}
                    </h3>
                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                      Official App · Offline Classes &amp; Instant Open
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    hapticTap();
                    setShowGuide(false);
                  }}
                  aria-label="Close install guide"
                  className="w-8 h-8 rounded-full bg-slate-100/80 dark:bg-white/10 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-[11px] bg-emerald-500/12 border border-emerald-400/25 p-2.5 flex items-start gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Installs cleanly on your home screen with the official {siteName} icon and works
                  offline for saved lectures.
                </span>
              </div>

              {canNativeInstall ? (
                <button
                  type="button"
                  onClick={async () => {
                    const outcome = await triggerPrompt();
                    if (outcome === 'accepted') {
                      hapticSuccess();
                      setShowGuide(false);
                      onOpenCallback?.();
                    }
                  }}
                  className="w-full py-2.5 rounded-[10px] sa-btn-cyan text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>Install {siteName} Now</span>
                </button>
              ) : isIOS ? (
                <ol className="flex flex-col gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-200 sr-surface rounded-[11px] p-3">
                  <li className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#0284c7] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span className="flex items-center gap-1 flex-wrap">
                      Tap Safari&apos;s <Share className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] inline" /> Share
                      button
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#0284c7] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span>Scroll down and tap &ldquo;Add to Home Screen&rdquo;</span>
                  </li>
                </ol>
              ) : (
                <ol className="flex flex-col gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-200 sr-surface rounded-[11px] p-3">
                  {isInIframe && (
                    <li className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-[#0284c7] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                        1
                      </span>
                      <span className="flex items-center gap-1 flex-wrap">
                        Open the app URL directly in Chrome{' '}
                        <ExternalLink className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] inline" /> (outside
                        preview frame)
                      </span>
                    </li>
                  )}
                  <li className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#0284c7] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      {isInIframe ? 2 : 1}
                    </span>
                    <span className="flex items-center gap-1 flex-wrap">
                      Tap Chrome&apos;s <MoreVertical className="w-3.5 h-3.5 text-[#0284c7] dark:text-[#38bdf8] inline" />{' '}
                      menu and choose &ldquo;Install app&rdquo; / &ldquo;Add to Home screen&rdquo;
                    </span>
                  </li>
                </ol>
              )}

              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setShowGuide(false);
                }}
                className="w-full py-2 rounded-[9px] sa-btn-cyan text-sm font-semibold cursor-pointer transition-colors"
              >
                Got it
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function OfflineModeBanner({
  offlineCount,
  currentSection,
  onOpenDownloads,
}: {
  offlineCount: number;
  currentSection: string;
  onOpenDownloads: () => void;
}) {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-3 rounded-[12px] bg-sky-500/12 backdrop-blur-xl border border-sky-400/25 px-3 py-2 flex items-center justify-between gap-2.5"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-7 h-7 rounded-[8px] bg-sky-500/20 text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center shrink-0">
          <WifiOff className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0">
          <p className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-sky-100 truncate">
            Offline Mode — No Internet
          </p>
          <p className="text-[11px] font-medium text-slate-600 dark:text-sky-200/80 truncate">
            {offlineCount > 0
              ? `${offlineCount} saved ${offlineCount === 1 ? 'lecture' : 'lectures'} ready to play offline`
              : 'Connect to internet to stream online classes'}
          </p>
        </div>
      </div>

      {offlineCount > 0 && currentSection !== 'downloads' && (
        <button
          type="button"
          onClick={() => {
            hapticBounce();
            onOpenDownloads();
          }}
          className="shrink-0 px-3 py-1.5 rounded-[8px] sa-btn-cyan text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Downloads</span>
        </button>
      )}
    </div>
  );
}
