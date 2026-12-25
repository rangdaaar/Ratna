import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';

export const DEFAULT_STUDYACE_LOGO = '/studyace-logo.png';

interface HexLogoProps {
  size?: 'sm' | 'md' | 'lg' | 'full';
  shape?: 'circle' | 'rounded';
  customSrc?: string;
  alt?: string;
}

export function HexLogo({
  size = 'md',
  shape = 'circle',
  customSrc,
  alt = 'Study Ace',
}: HexLogoProps) {
  const rawCustom = customSrc && customSrc.trim() ? customSrc.trim() : '';
  const normalizedCustom =
    rawCustom === 'https://ibb.co/VWsfYRnQ' || rawCustom === 'http://ibb.co/VWsfYRnQ'
      ? DEFAULT_STUDYACE_LOGO
      : rawCustom;
  const initialSrc = normalizedCustom || DEFAULT_STUDYACE_LOGO;
  const [stage, setStage] = useState<'direct' | 'proxy' | 'local' | 'fallback'>('direct');

  useEffect(() => {
    setStage('direct');
  }, [initialSrc]);

  const effectiveSrc =
    stage === 'proxy' && /^https?:\/\//i.test(normalizedCustom)
      ? `/api/proxy?url=${encodeURIComponent(normalizedCustom)}`
      : stage === 'local'
        ? DEFAULT_STUDYACE_LOGO
        : initialSrc;

  const sizeClass =
    size === 'full'
      ? 'w-full h-full'
      : size === 'sm'
        ? 'w-8 h-8'
        : size === 'lg'
          ? 'w-11 h-11'
          : 'w-9 h-9';

  const shapeClass = shape === 'rounded' ? 'rounded-xl' : 'rounded-full';

  return (
    <div
      className={`relative flex items-center justify-center shrink-0 overflow-hidden bg-[#060913] ${shapeClass} ${sizeClass}`}
    >
      {stage !== 'fallback' ? (
        <img
          src={effectiveSrc}
          alt={alt}
          onError={() => {
            if (stage === 'direct' && normalizedCustom && /^https?:\/\//i.test(normalizedCustom)) {
              setStage('proxy');
            } else if (stage !== 'local' && effectiveSrc !== DEFAULT_STUDYACE_LOGO) {
              setStage('local');
            } else {
              setStage('fallback');
            }
          }}
          className="w-full h-full object-cover object-center relative z-10"
        />
      ) : (
        <BookOpen className="w-1/2 h-1/2 text-white relative z-10" />
      )}
    </div>
  );
}
