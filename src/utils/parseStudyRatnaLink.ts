import type { ParsedStudyRatnaLink } from '../types/lecture';

export const DEFAULT_STUDYRATNA_LINK =
  'https://s2-cdn.studyratna.cc/play.php?video_url=&title=Motion%2007%20%3A%20Questions%20%7C%7C%20NO%20DPP%20%7C%7C%20RECORDED%20CLASS%20&poster=https%3A%2F%2Fstatic.pw.live%2F5eb393ee95fab7468a79d189%2FADMIN%2F9a8f6110-9c1f-4959-b737-fe807ee98799.png&video_id=69f04b6c7820b5ef4f04c9fd&video_key=6a103c04c19323e2cad22605&batch_id=698c77d05def5e0977aa2d70&subject_id=%5Bobject%20Object%5D&video_type=pw&subject_id_original=698da7d955e3a63a778658c9&topic_id=69ef37a6d9ea9345021ad65d&subject_slug=physics-348724&topic_slug=motion-188978';

function humanizeSlug(slug: string, fallback: string): string {
  if (!slug.trim()) return fallback;
  const cleaned = slug.replace(/-\d+$/, '').replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function detectStreamKind(url: string): 'hls' | 'mp4' | 'dash' | 'unknown' {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8')) return 'hls';
  if (lower.includes('.mpd')) return 'dash';
  if (lower.includes('.mp4') || lower.includes('.webm') || lower.includes('.mov')) return 'mp4';
  return 'unknown';
}

export function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function parseTimeInput(input: string): number | null {
  const parts = input
    .trim()
    .split(':')
    .map((part) => Number(part));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function parseStudyRatnaUrl(rawInput: string): ParsedStudyRatnaLink | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let urlObj: URL;
  try {
    if (trimmed.startsWith('?')) {
      urlObj = new URL(`https://s2-cdn.studyratna.cc/play.php${trimmed}`);
    } else if (/^https?:\/\//i.test(trimmed)) {
      urlObj = new URL(trimmed);
    } else {
      urlObj = new URL(`https://${trimmed}`);
    }
  } catch {
    return null;
  }

  const params = urlObj.searchParams;
  const knownKeys = new Set([
    'video_url',
    'title',
    'poster',
    'video_id',
    'video_key',
    'batch_id',
    'subject_id',
    'subject_id_original',
    'topic_id',
    'video_type',
    'subject_slug',
    'topic_slug',
  ]);

  const rawPathLower = urlObj.pathname.toLowerCase();
  const isDirectStream =
    rawPathLower.endsWith('.m3u8') ||
    rawPathLower.endsWith('.mp4') ||
    rawPathLower.endsWith('.webm') ||
    rawPathLower.endsWith('.mpd');

  const videoUrl = isDirectStream ? urlObj.toString() : (params.get('video_url') ?? '').trim();
  const rawTitle = (params.get('title') ?? '').trim();
  const title =
    rawTitle ||
    (isDirectStream ? decodeURIComponent(urlObj.pathname.split('/').pop() || 'Direct Lecture Stream') : 'Untitled Lecture');

  const poster = (params.get('poster') ?? '').trim();
  const videoId = (params.get('video_id') ?? '').trim();
  const videoKey = (params.get('video_key') ?? '').trim();
  const batchId = (params.get('batch_id') ?? '').trim();
  const rawSubjectId = (params.get('subject_id') ?? '').trim();
  const subjectIdOriginal = (params.get('subject_id_original') ?? '').trim();
  const subjectId = rawSubjectId === '[object Object]' ? '' : rawSubjectId;
  const topicId = (params.get('topic_id') ?? '').trim();
  const videoType = (params.get('video_type') ?? '').trim();
  const subjectSlug = (params.get('subject_slug') ?? '').trim();
  const topicSlug = (params.get('topic_slug') ?? '').trim();

  const extraParams: Array<{ key: string; value: string }> = [];
  params.forEach((value, key) => {
    if (!knownKeys.has(key)) {
      extraParams.push({ key, value });
    }
  });

  return {
    rawUrl: urlObj.toString(),
    originHost: urlObj.hostname,
    videoUrl,
    title,
    poster,
    videoId,
    videoKey,
    batchId,
    subjectId,
    subjectIdOriginal,
    topicId,
    videoType: videoType || (isDirectStream ? 'direct' : ''),
    subjectSlug,
    topicSlug,
    subjectName: humanizeSlug(subjectSlug, 'General'),
    topicName: humanizeSlug(topicSlug, 'Lecture'),
    extraParams,
    isDirectStream,
  };
}

export function getInitialLinkFromLocation(): string {
  if (typeof window === 'undefined') return DEFAULT_STUDYRATNA_LINK;
  const search = new URLSearchParams(window.location.search);
  const directUrlParam = search.get('url') ?? search.get('link') ?? search.get('src');
  if (directUrlParam && directUrlParam.trim()) {
    return directUrlParam.trim();
  }
  const hasPlayParams =
    search.has('video_id') ||
    search.has('video_url') ||
    search.has('title') ||
    search.has('batch_id');
  if (hasPlayParams) {
    return `https://s2-cdn.studyratna.cc/play.php?${search.toString()}`;
  }
  return DEFAULT_STUDYRATNA_LINK;
}
