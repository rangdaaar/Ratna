import { type ReactNode } from 'react';

interface ScrollRevealProps {
  children: ReactNode;
  index?: number;
  className?: string;
}

/**
 * Zero-latency passthrough wrapper — renders items immediately without
 * scroll-reveal opacity/blur lag for instant page switches and silky scrolling.
 */
export function ScrollReveal({ children, className = '' }: ScrollRevealProps) {
  if (!className) return <>{children}</>;
  return <div className={className}>{children}</div>;
}
