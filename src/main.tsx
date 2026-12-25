import './polyfills';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __STUDYACE_BOOTED__?: boolean;
  }
}

const CHUNK_RELOAD_KEY = 'studyace_chunk_reload_v1';

async function clearStaleSwAndReload(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
    }
  } catch {
    // ignore storage/SW restrictions
  }
  window.location.reload();
}

function handleChunkLoadFailure(): void {
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    if (last && Date.now() - last < 30_000) return;
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // private mode may restrict sessionStorage
  }
  void clearStaleSwAndReload();
}

if (typeof window !== 'undefined') {
  window.__STUDYACE_BOOTED__ = true;

  // Recover automatically if a browser has a stale cached index.html pointing to old deploy chunks
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    handleChunkLoadFailure();
  });

  window.addEventListener('unhandledrejection', (event) => {
    const msg = String(
      event.reason instanceof Error ? event.reason.message : event.reason || '',
    );
    if (
      /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk \d+ failed/i.test(
        msg,
      )
    ) {
      handleChunkLoadFailure();
    }
  });

  // Safe PWA Service Worker registration (never crashes Firefox Private Mode, Safari Lockdown, or WebViews)
  try {
    const canRegisterSw =
      Boolean(window.isSecureContext) &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      window.location.protocol === 'https:';
    if (canRegisterSw) {
      registerSW({
        immediate: true,
        onRegisteredSW(_swUrl, registration) {
          if (registration) {
            void registration.update().catch(() => {});
          }
        },
        onRegisterError() {
          // Silently skip SW in browsers/WebViews that block Service Workers
        },
      });
    }
  } catch {
    // Never let SW registration block app startup
  }
}

interface RootErrorBoundaryState {
  hasError: boolean;
}

class RootErrorBoundary extends Component<{ children: ReactNode }, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): RootErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const msg = String(error?.message || error || '');
    console.error('[Study Ace UI Error]', msg, info?.componentStack?.slice(0, 300));
    if (
      /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk \d+ failed/i.test(
        msg,
      )
    ) {
      handleChunkLoadFailure();
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen w-full bg-[#050a14] text-white flex items-center justify-center p-6">
          <div className="max-w-sm w-full rounded-[13px] bg-[#0b1424]/75 backdrop-blur-xl border border-sky-300/20 p-5 text-center">
            <h1 className="text-base font-bold text-white mb-2">Study Ace needs a quick refresh</h1>
            <p className="text-xs text-slate-300 mb-4 leading-relaxed">
              Your browser cached an older version of the app. Tap below to refresh cleanly.
            </p>
            <button
              type="button"
              onClick={() => void clearStaleSwAndReload()}
              className="w-full h-10 rounded-[9px] bg-[#0284c7] hover:bg-[#0ea5e9] text-white text-sm font-bold cursor-pointer transition-colors"
            >
              Refresh Study Ace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>,
  );
}
