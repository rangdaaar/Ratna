import {
  ArrowLeft,
  ExternalLink,
  GraduationCap,
  LayoutDashboard,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

export type KciPortalTab = 'admin' | 'inv' | 'pay';

interface HiddenKciPortalProps {
  initialMode: 'login' | 'inv';
  onSwitchMode: (nextMode: 'login' | 'inv') => void;
  onExit: () => void;
}

function getExternalKciUrl(tab: KciPortalTab): string {
  if (tab === 'admin') return 'https://kciindia.com/login/dashboard/';
  if (tab === 'pay') return 'https://kciindia.com/inv_pay.php';
  return 'https://kciindia.com/inv';
}

function getInitialTab(initialMode: 'login' | 'inv'): KciPortalTab {
  if (initialMode === 'login') return 'admin';
  if (typeof window !== 'undefined' && window.location.pathname.toLowerCase().startsWith('/inv/pay')) {
    return 'pay';
  }
  return 'inv';
}

export function HiddenKciPortal({
  initialMode,
  onSwitchMode,
  onExit,
}: HiddenKciPortalProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [activeSid, setActiveSid] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<KciPortalTab>(() => getInitialTab(initialMode));
  const [iframeSrc, setIframeSrc] = useState<string>(() => {
    const tab = getInitialTab(initialMode);
    if (tab === 'admin') return '/kci-portal/login/dashboard';
    if (tab === 'pay') return '/kci-portal/inv_pay.php';
    return '/kci-portal/inv';
  });
  const [iframeLoading, setIframeLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [logoFailed, setLogoFailed] = useState(false);

  const buildScopedPath = useCallback(
    (subPath: string) => {
      const clean = subPath.startsWith('/') ? subPath : `/${subPath}`;
      return activeSid ? `/kci-portal/s/${activeSid}${clean}` : `/kci-portal${clean}`;
    },
    [activeSid],
  );

  useEffect(() => {
    if (activeTab === 'admin') {
      document.title = 'KCI Admin — kciindia.com';
    } else if (activeTab === 'pay') {
      document.title = 'Pay Invoice — KCI';
    } else {
      document.title = 'KCI Portal';
    }
  }, [activeTab]);

  const handleSelectTab = (tab: KciPortalTab) => {
    setActiveTab(tab);
    if (tab === 'admin') {
      onSwitchMode('login');
      setIframeSrc(buildScopedPath('/login/dashboard'));
    } else if (tab === 'pay') {
      if (initialMode !== 'login') onSwitchMode('inv');
      setIframeSrc(buildScopedPath('/inv_pay.php'));
    } else {
      if (initialMode !== 'login') onSwitchMode('inv');
      setIframeSrc(buildScopedPath('/inv'));
    }
    setIframeLoading(true);
    setReloadNonce((n) => n + 1);
  };

  const handleIframeLoad = () => {
    setIframeLoading(false);
    try {
      const iframePath = iframeRef.current?.contentWindow?.location?.pathname || '';
      const match = /^\/kci-portal\/s\/([a-f0-9]{48})(?:\/|$)/i.exec(iframePath);
      if (match?.[1]) {
        setActiveSid(match[1].toLowerCase());
      }
    } catch {
      // ignore cross-origin navigation if redirected externally
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#060b14] text-slate-100 antialiased">
      {/* Sleek Frosted Top Navigation */}
      <header className="relative z-10 shrink-0 flex items-center justify-between gap-2 px-3 sm:px-5 py-2.5 border-b border-white/10 bg-[#0b1322]/90 backdrop-blur-xl">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onExit}
            aria-label="Back to Study"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 rounded-xl text-[13px] font-semibold text-slate-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">Study</span>
          </button>

          <div className="flex items-center gap-2 min-w-0 pl-1">
            {!logoFailed ? (
              <img
                src="/kci-portal/login/assets/uploads/logo/1763464564-favicon-icon.png"
                alt="KCI"
                onError={() => setLogoFailed(true)}
                className="w-6 h-6 rounded-md object-contain bg-white/95 p-0.5 shrink-0"
              />
            ) : (
              <div className="w-6 h-6 rounded-md bg-sky-500/20 border border-sky-400/30 flex items-center justify-center shrink-0">
                <GraduationCap className="w-3.5 h-3.5 text-sky-300" />
              </div>
            )}
            <span className="text-[13.5px] font-semibold tracking-tight text-white truncate">
              {initialMode === 'login' ? 'KCI Admin' : 'KCI Portal'}
            </span>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="KCI sections"
          className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/10"
        >
          {initialMode === 'login' && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'admin'}
              onClick={() => handleSelectTab('admin')}
              className={`inline-flex items-center gap-1.5 min-h-[36px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold whitespace-nowrap transition-all cursor-pointer ${
                activeTab === 'admin'
                  ? 'bg-gradient-to-r from-sky-600 to-emerald-500 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-white/5'
              }`}
            >
              <LayoutDashboard className="w-3.5 h-3.5 shrink-0" />
              <span>Admin ERP</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'inv'}
            onClick={() => handleSelectTab('inv')}
            className={`min-h-[36px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold whitespace-nowrap transition-all cursor-pointer ${
              activeTab === 'inv'
                ? 'bg-gradient-to-r from-sky-600 to-teal-500 text-white shadow-sm'
                : 'text-slate-300 hover:text-white hover:bg-white/5'
            }`}
          >
            Website
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pay'}
            onClick={() => handleSelectTab('pay')}
            className={`min-h-[36px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold whitespace-nowrap transition-all cursor-pointer ${
              activeTab === 'pay'
                ? 'bg-gradient-to-r from-sky-600 to-teal-500 text-white shadow-sm'
                : 'text-slate-300 hover:text-white hover:bg-white/5'
            }`}
          >
            Pay Invoice
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <a
            href={getExternalKciUrl(activeTab)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open original kciindia.com in new tab"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 sm:px-3 py-2 rounded-xl text-[12.5px] font-semibold text-sky-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <ExternalLink className="w-4 h-4 shrink-0" />
            <span className="hidden md:inline">Original</span>
          </a>
          <button
            type="button"
            onClick={() => {
              setIframeLoading(true);
              setReloadNonce((n) => n + 1);
            }}
            aria-label="Reload portal"
            className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${iframeLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {/* Direct Live KCI Portal Frame (no custom app-level Gmail/password wall) */}
      <div className="relative z-10 flex-1 flex flex-col bg-white">
        {iframeLoading && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#060b14]/85 backdrop-blur-sm">
            <div className="flex items-center gap-2.5 text-slate-200 text-[13.5px] font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
              <span>Loading KCI Portal...</span>
            </div>
          </div>
        )}
        <iframe
          ref={iframeRef}
          key={`${iframeSrc}::${reloadNonce}`}
          src={iframeSrc}
          title={
            activeTab === 'admin'
              ? 'KCI Admin ERP'
              : activeTab === 'pay'
                ? 'KCI Pay Invoice'
                : 'KCI Portal'
          }
          onLoad={handleIframeLoad}
          className="w-full flex-1 border-0 bg-white"
          allow="payment"
        />
      </div>
    </div>
  );
}
