export type AppleEmojiName =
  | 'abacus'
  | 'alembic'
  | 'atom'
  | 'bookmark'
  | 'books'
  | 'check'
  | 'clock'
  | 'crown'
  | 'fire'
  | 'graduation'
  | 'herb'
  | 'inbox'
  | 'memo'
  | 'rocket'
  | 'sparkles'
  | 'speech'
  | 'star'
  | 'target'
  | 'trophy'
  | 'tv'
  | 'wave'
  | 'zap';

export function AppleEmoji({
  name,
  className = 'w-5 h-5',
  alt = '',
}: {
  name: AppleEmojiName;
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src={`/emojis/${name}.png`}
      alt={alt}
      aria-hidden={!alt}
      draggable={false}
      loading="lazy"
      decoding="async"
      className={`inline-block shrink-0 select-none pointer-events-none object-contain align-middle ${className}`}
    />
  );
}
