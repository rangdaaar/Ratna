import { useId } from 'react';

/**
 * Authentic circular Telegram brand logo (official #2AABEE -> #229ED9 blue badge
 * with the folded 3-part white/silver paper-plane silhouette).
 */
export function TelegramBadgeIcon({ className = 'w-10 h-10' }: { className?: string }) {
  const gradId = useId();
  const glossId = useId();
  const rimId = useId();
  return (
    <svg
      viewBox="0 0 240 240"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="48" y1="16" x2="196" y2="224" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#43C1F5" />
          <stop offset="52%" stopColor="#2AABEE" />
          <stop offset="100%" stopColor="#1B8BC2" />
        </linearGradient>
        <linearGradient id={glossId} x1="120" y1="10" x2="120" y2="122" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={rimId} x1="120" y1="0" x2="120" y2="240" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.52" />
          <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#083B5C" stopOpacity="0.34" />
        </linearGradient>
      </defs>
      <circle cx="120" cy="120" r="120" fill={`url(#${gradId})`} />
      {/* Subtle top glass bevel sheen */}
      <ellipse cx="120" cy="64" rx="84" ry="44" fill={`url(#${glossId})`} />
      {/* Soft inner rim bevel */}
      <circle cx="120" cy="120" r="115" stroke={`url(#${rimId})`} strokeWidth="10" />
      {/* Back inner shadow wing */}
      <path
        d="M98 175c-3.888 0-3.227-1.468-4.568-5.17L82 132.207 170 80"
        fill="#C8DAEA"
      />
      {/* Lower fold crease */}
      <path
        d="M98 175c3 0 4.325-1.372 6-3l16-15.558-19.958-12.035"
        fill="#A9C9DD"
      />
      {/* Main bright white paper plane */}
      <path
        d="M100.04 144.41l48.36 35.729c5.519 3.045 9.501 1.468 10.876-5.123l19.685-92.763c2.015-8.08-3.08-11.746-8.36-9.349l-115.59 44.571c-7.89 3.165-7.843 7.567-1.438 9.528l29.663 9.259 68.673-43.325c3.242-1.966 6.218-.91 3.776 1.258"
        fill="#FFFFFF"
      />
    </svg>
  );
}

/**
 * Authentic single-color official Telegram paper-plane glyph for inline buttons.
 */
export function TelegramPlaneIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path d="M21.944 4.02c.295-1.23-.452-1.787-1.242-1.477L2.37 9.618c-1.247.498-1.23 1.213-.212 1.529l4.69 1.462 10.892-6.866c.513-.34.98-.152.596.188l-8.82 7.959-.343 4.864c.476 0 .684-.216.95-.474l2.28-2.212 4.737 3.495c.872.482 1.495.233 1.714-.806L21.944 4.02Z" />
    </svg>
  );
}
