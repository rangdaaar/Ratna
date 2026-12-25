import { BookOpen, GraduationCap, Play } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

interface SmartImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  eager?: boolean;
  compact?: boolean;
  variant?: 'batch' | 'lecture';
}

const GRADIENT_THEMES = [
  'from-[#0C0C0F] via-[#07070A] to-[#020203]',
  'from-[#0E0D0B] via-[#070709] to-[#020203]',
  'from-[#0B0B0E] via-[#060608] to-[#020203]',
  'from-[#0D0C0A] via-[#070709] to-[#020203]',
];

function hashTitle(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) {
    h = (h * 31 + text.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function extractStreamTag(title: string): string {
  const upper = title.toUpperCase();
  const matches = [
    'GATE',
    'JEE',
    'NEET',
    'UPSC',
    'SSC',
    'CAIIB',
    'FOUNDATION',
    'NDA',
    'CUET',
    'CA',
    'CLAT',
  ];
  for (const tag of matches) {
    if (upper.includes(tag)) return tag;
  }
  return 'STUDY ACE';
}

function extractBranchLabel(title: string): string {
  const keywords = [
    'Mechanical',
    'Civil',
    'Computer Science',
    'Electrical',
    'Electronics',
    'Physics',
    'Chemistry',
    'Mathematics',
    'Biology',
    'Fastrack',
    'Power Batch',
  ];
  for (const kw of keywords) {
    if (title.toLowerCase().includes(kw.toLowerCase())) return kw;
  }
  return '';
}

function cleanRemoteUrl(raw?: string | null): string {
  const t = (raw || '').trim();
  if (!t) return '';
  if (t.startsWith('https://cors.testfile.eu.org/')) {
    return `https://${t.slice('https://cors.testfile.eu.org/'.length)}`;
  }
  if (t.startsWith('http://cors.testfile.eu.org/')) {
    return `https://${t.slice('http://cors.testfile.eu.org/'.length)}`;
  }
  return t;
}

export function SmartImage({
  src,
  alt,
  className = 'w-full h-full object-cover',
  eager = false,
  compact = false,
  variant = 'batch',
}: SmartImageProps) {
  const trimmed = cleanRemoteUrl(src);
  const hasRemote = /^https?:\/\//i.test(trimmed);
  const imgRef = useRef<HTMLImageElement>(null);

  const [stage, setStage] = useState<'direct' | 'proxy' | 'fallback'>(
    hasRemote ? 'direct' : 'fallback',
  );
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setStage(hasRemote ? 'direct' : 'fallback');
  }, [trimmed, hasRemote]);

  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [stage, trimmed]);

  // Only switch eager above-the-fold images to proxy if direct stalls; NEVER kill lazy images into fallback before they load
  useEffect(() => {
    if (!eager || stage !== 'direct' || loaded || !hasRemote) return;
    const timer = window.setTimeout(() => {
      setStage((curr) => (curr === 'direct' && !loaded ? 'proxy' : curr));
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [eager, stage, loaded, hasRemote]);

  const activeSrc = useMemo(() => {
    if (!hasRemote) return '';
    if (stage === 'proxy') {
      return `/api/proxy?url=${encodeURIComponent(trimmed)}`;
    }
    return trimmed;
  }, [hasRemote, stage, trimmed]);

  const streamTag = extractStreamTag(alt);
  const branchLabel = extractBranchLabel(alt);

  if (stage === 'fallback' || !activeSrc) {
    return (
      <div className="relative w-full h-full bg-slate-100/75 dark:bg-[#0b1424]/65 backdrop-blur-md flex flex-col items-center justify-center p-2.5 text-center overflow-hidden select-none">
        <div className="relative z-10 flex flex-col items-center gap-1 max-w-[92%]">
          <div
            className={`${
              compact ? 'w-8 h-8 rounded-[9px]' : 'w-10 h-10 rounded-[10px]'
            } bg-sky-50/90 dark:bg-sky-500/15 border border-sky-200/70 dark:border-sky-400/25 flex items-center justify-center text-[#0284c7] dark:text-[#38bdf8]`}
          >
            {variant === 'lecture' ? (
              <Play className={compact ? 'w-3.5 h-3.5 fill-current ml-0.5' : 'w-4.5 h-4.5 fill-current ml-0.5'} />
            ) : branchLabel ? (
              <GraduationCap className={compact ? 'w-3.5 h-3.5' : 'w-4.5 h-4.5'} />
            ) : (
              <BookOpen className={compact ? 'w-3.5 h-3.5' : 'w-4.5 h-4.5'} />
            )}
          </div>
          {!compact && (
            <>
              <span className="text-[10px] font-bold tracking-widest uppercase text-[#0284c7] dark:text-[#38bdf8]">
                {streamTag}
              </span>
              <p className="font-display text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white line-clamp-2 leading-tight">
                {branchLabel || alt}
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-slate-100/70 dark:bg-[#0b1424]/55">
      {!loaded && (
        <div
          aria-hidden="true"
          className="sa-skeleton-block absolute inset-0 z-10 pointer-events-none"
        />
      )}

      <img
        ref={imgRef}
        key={activeSrc}
        src={activeSrc}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager ? 'high' : 'auto'}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (stage === 'direct') {
            setStage('proxy');
          } else {
            setStage('fallback');
          }
        }}
        className={`${className} transition-opacity duration-150 ease-out ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
}
