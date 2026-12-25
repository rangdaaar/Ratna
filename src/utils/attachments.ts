import type { VidCloudAttachment, VidCloudContentItem } from '../types/vidcloud';

export interface ParsedNoteAttachment {
  title: string;
  rawName?: string;
  noteLabel: string;
  url: string;
  date?: string;
  scheduleId?: string;
  isCurrentLecture?: boolean;
  unavailable?: boolean;
}

function unwrapCorsProxyWrapper(raw: string): string {
  let current = (raw || '').trim();
  for (let i = 0; i < 3; i += 1) {
    if (!current) break;
    if (current.startsWith('//')) {
      current = `https:${current}`;
    }
    if (current.startsWith('https://cors.testfile.eu.org/')) {
      current = `https://${current.slice('https://cors.testfile.eu.org/'.length)}`;
      continue;
    }
    if (current.startsWith('http://cors.testfile.eu.org/')) {
      current = `https://${current.slice('http://cors.testfile.eu.org/'.length)}`;
      continue;
    }
    if (
      /^\/api\/(?:proxy|pw-pdf|notes-doc)\b/i.test(current) ||
      /^https?:\/\/[^/]+\/api\/(?:proxy|pw-pdf|notes-doc)\b/i.test(current)
    ) {
      try {
        const parsed = new URL(current, 'https://studyace.local');
        const inner = (parsed.searchParams.get('url') || parsed.searchParams.get('src') || '').trim();
        if (inner && inner !== current) {
          current = inner;
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }
  return current.replace(/ /g, '%20');
}

function isBareRootUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath) return true;
    return false;
  } catch {
    return false;
  }
}

export function preferCloudfrontPdfUrl(raw: string): string {
  const cleaned = unwrapCorsProxyWrapper(raw);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if (
      parsed.hostname.toLowerCase() === 'static.pw.live' ||
      parsed.hostname.toLowerCase() === 'www.static.pw.live'
    ) {
      parsed.protocol = 'https:';
      parsed.hostname = 'd2bps9p1kiy4ka.cloudfront.net';
      return parsed.toString();
    }
    return cleaned;
  } catch {
    return cleaned.replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
  }
}

type ExtendedAttachment = VidCloudAttachment & {
  url?: string;
  fileUrl?: string;
  pdfUrl?: string;
  downloadUrl?: string;
  docUrl?: string;
  attachment?: string;
  pdf?: string;
  link?: string;
  file?: string;
  path?: string;
  base_url?: string;
};

export function resolveAttachmentUrl(att: VidCloudAttachment): string {
  const ext = att as ExtendedAttachment;
  const directCandidate = [
    ext.url,
    ext.fileUrl,
    ext.pdfUrl,
    ext.downloadUrl,
    ext.docUrl,
    ext.attachment,
    ext.pdf,
    ext.link,
  ].find((v) => typeof v === 'string' && /^(?:https?:\/\/|\/\/|\/api\/(?:proxy|pw-pdf|notes-doc))/i.test(v.trim()));
  if (directCandidate) {
    const cleanDirect = preferCloudfrontPdfUrl(directCandidate);
    if (/^https?:\/\//i.test(cleanDirect) && !isBareRootUrl(cleanDirect)) return cleanDirect;
  }

  const base = unwrapCorsProxyWrapper(att.baseUrl || ext.base_url || '');
  const key = (att.key || ext.file || ext.path || '').trim();
  if (!base && !key) return '';
  if (/^(?:https?:\/\/|\/\/|\/api\/(?:proxy|pw-pdf|notes-doc))/i.test(key)) {
    const cleanKey = preferCloudfrontPdfUrl(key);
    return /^https?:\/\//i.test(cleanKey) && !isBareRootUrl(cleanKey) ? cleanKey : '';
  }
  if (!base) {
    // Handle relative PenPencil/CloudFront keys that omit baseUrl
    if (/\.pdf(\?|$)/i.test(key) || key.includes('/')) {
      return preferCloudfrontPdfUrl(`https://d2bps9p1kiy4ka.cloudfront.net/${key.replace(/^\/+/, '')}`);
    }
    return '';
  }
  if (!key) {
    const cleanBase = preferCloudfrontPdfUrl(base);
    return /^https?:\/\//i.test(cleanBase) && !isBareRootUrl(cleanBase) ? cleanBase : '';
  }
  const joined = preferCloudfrontPdfUrl(`${base.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`);
  return /^https?:\/\//i.test(joined) && !isBareRootUrl(joined) ? joined : '';
}

function looksRandomOrGibberishName(name: string): boolean {
  const s = name.trim();
  if (!s) return true;
  // Pure hex, UUID, or long numeric/code token
  if (/^[0-9a-f-]{8,}$/i.test(s)) return true;
  if (/^(?:doc|file|pdf|img|scan|note|notes|dpp|dha|attachment|class\s*notes?|handwritten|slide|document)[ _-]*\d*$/i.test(s)) {
    return true;
  }
  // Single token with no spaces that mixes digits & letters randomly (e.g. "a8f3k92x1" or "7baa7cc0")
  if (!/\s/.test(s)) {
    const digits = (s.match(/\d/g) || []).length;
    const letters = (s.match(/[a-zA-Z]/g) || []).length;
    if (s.length >= 10 && digits >= 3 && letters >= 3) return true;
    if (s.length >= 16 && /^[a-zA-Z0-9_-]+$/.test(s)) return true;
  }
  // Random token inside short name (e.g. "1742081234567_notes" or "9f4b2c1a 8832")
  const words = s.split(/\s+/).filter(Boolean);
  const randomTokens = words.filter(
    (w) => /^[0-9a-f-]{8,}$/i.test(w) || (w.length >= 8 && /\d/.test(w) && /[a-z]/i.test(w) && !/^(?:lecture|chapter|class|part|batch|neev|udaan|arjuna|lakshya|yakeen|prayas|202\d)/i.test(w)),
  );
  if (randomTokens.length > 0 && randomTokens.length >= Math.ceil(words.length / 2)) {
    return true;
  }
  return false;
}

function cleanNoteDisplayTitle(rawName: string, fallbackTopic: string, noteHint = ''): string {
  const stripNoise = (val: string) =>
    (val || '')
      .replace(/\.pdf$/i, '')
      .replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[ _-]*/i, '')
      .replace(/^[0-9a-f]{12,}[ _-]+/i, '')
      .replace(/^\d{10,}[ _-]+/, '')
      .replace(/^NX[A-Z]{2}\d{5,}_+/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s*\|\|\s*.*$/, '')
      .replace(/\s+/g, ' ')
      .trim();

  const cleanRaw = stripNoise(rawName);
  const cleanTopic = stripNoise(fallbackTopic);
  const cleanHint = stripNoise(noteHint);

  const rawIsRandom = looksRandomOrGibberishName(cleanRaw);
  const topicIsGood = Boolean(cleanTopic) && !looksRandomOrGibberishName(cleanTopic);

  // Prefer the real PW homework/lecture topic whenever raw attachment filename is random, generic, or much less descriptive
  if (topicIsGood && (rawIsRandom || (cleanTopic.length >= cleanRaw.length + 6 && !cleanRaw.toLowerCase().includes(cleanTopic.slice(0, 12).toLowerCase())))) {
    const hintLower = `${rawName} ${cleanHint}`.toLowerCase();
    const isDpp = hintLower.includes('dpp') || hintLower.includes('dha');
    const isHandwritten = hintLower.includes('handwritten');
    if (isDpp && !/(?:dpp|dha)/i.test(cleanTopic)) {
      return `${cleanTopic} - DPP`;
    }
    if (isHandwritten && !/handwritten/i.test(cleanTopic)) {
      return `${cleanTopic} - Handwritten Notes`;
    }
    return cleanTopic;
  }

  const chosen = (!rawIsRandom && cleanRaw) || (topicIsGood && cleanTopic) || cleanHint || 'Class Notes';
  return chosen.replace(/\s+/g, ' ').trim() || 'Class Notes';
}

/**
 * Extracts PDFs/attachments from VidCloud / PenPencil content responses across all known shapes:
 * - item.homeworkIds[].attachmentIds[] / item.homeworkIds[].attachments[]
 * - item.dppIds[] / item.notes[]
 * - item.attachmentIds[] / item.attachments[]
 * - direct item.url (when non-video PDF)
 */
export function extractAttachmentsFromContents(
  items: VidCloudContentItem[],
  activeLectureId?: string,
): ParsedNoteAttachment[] {
  const out: ParsedNoteAttachment[] = [];
  const seen = new Set<string>();

  const pushUnique = (entry: ParsedNoteAttachment) => {
    const cleanUrl = entry.url.trim();
    const dedupKey =
      cleanUrl ||
      `sched::${entry.scheduleId || ''}::${entry.title.trim().toLowerCase()}::${entry.noteLabel.trim().toLowerCase()}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    out.push({
      ...entry,
      url: cleanUrl,
      unavailable: !cleanUrl && !entry.scheduleId,
    });
  };

  for (const item of items) {
    const itemId = item._id || item.videoDetails?._id || '';
    const scheduleId = item._id || '';
    const isCurrent = Boolean(activeLectureId && itemId === activeLectureId);
    const parentLabel = item.videoDetails?.name || item.topic || 'Class Note';

    for (const hw of item.homeworkIds || []) {
      const hwTopic = hw.topic || parentLabel;
      const hwNote = hw.note || hw.topic || 'PDF Material';
      const hwAny = hw as typeof hw & {
        attachments?: VidCloudAttachment[];
        url?: string;
        baseUrl?: string;
        key?: string;
      };
      const hwList = [...(hw.attachmentIds || []), ...(hwAny.attachments || [])];
      if (hwList.length === 0 && (hwAny.url || hwAny.key)) {
        hwList.push({
          name: hwTopic,
          baseUrl: hwAny.baseUrl,
          key: hwAny.key || hwAny.url,
        });
      }
      for (const att of hwList) {
        const url = resolveAttachmentUrl(att);
        const rawTitle = (att.name || hwTopic || '').trim();
        const title = cleanNoteDisplayTitle(rawTitle, hwTopic, hwNote);
        if (url || rawTitle) {
          pushUnique({
            title,
            rawName: att.name || rawTitle,
            noteLabel: hwNote,
            url,
            date: item.date,
            scheduleId: scheduleId || undefined,
            isCurrentLecture: isCurrent,
          });
        }
      }
    }

    const extraItem = item as VidCloudContentItem & {
      attachmentIds?: VidCloudAttachment[];
      attachments?: VidCloudAttachment[];
      notes?: VidCloudAttachment[];
      dpp?: VidCloudAttachment[];
    };

    for (const att of [
      ...(extraItem.attachmentIds || []),
      ...(extraItem.attachments || []),
      ...(extraItem.notes || []),
      ...(extraItem.dpp || []),
    ]) {
      const url = resolveAttachmentUrl(att);
      const rawTitle = (att.name || parentLabel || '').trim();
      const title = cleanNoteDisplayTitle(rawTitle, parentLabel, item.topic || '');
      if (url || rawTitle) {
        pushUnique({
          title,
          rawName: att.name || rawTitle,
          noteLabel: item.topic || 'Attached PDF',
          url,
          date: item.date,
          scheduleId: scheduleId || undefined,
          isCurrentLecture: isCurrent,
        });
      }
    }

    if (item.url && /\.pdf(\?|$)/i.test(item.url)) {
      const clean = preferCloudfrontPdfUrl(item.url);
      if (!isBareRootUrl(clean)) {
        pushUnique({
          title: cleanNoteDisplayTitle(item.topic || item.videoDetails?.name || '', parentLabel),
          noteLabel: 'Lecture Document',
          url: clean,
          date: item.date,
          scheduleId: scheduleId || undefined,
          isCurrentLecture: isCurrent,
        });
      }
    }
  }

  out.sort((a, b) => {
    const availDiff = Number(Boolean(a.unavailable)) - Number(Boolean(b.unavailable));
    if (availDiff !== 0) return availDiff;
    return Number(Boolean(b.isCurrentLecture)) - Number(Boolean(a.isCurrentLecture));
  });
  return out;
}
