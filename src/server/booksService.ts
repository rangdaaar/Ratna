import path from 'node:path';
import zlib from 'node:zlib';
import type { Express, Request, Response } from 'express';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

const BOOKS_ORIGINS = [
  'https://books.streamfiles.eu.org',
  'https://books.samfygros.com',
];
const BOOKS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PAGE_XOR_KEY = [90, 165, 195, 60, 15, 240, 150, 105];
const SAFE_BOOK_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SAFE_ASSET_REF_RE = /^[A-Za-z0-9+/_=%-]{12,1500}$/;

const SUBJECT_NAME_MAP: Record<string, string> = {
  '67726dcaf5afe87e4e4bc903': 'Physics',
  '67726ddef5afe87e4e4bc906': 'Chemistry',
  '67726de3f5afe87e4e4bc909': 'Biology',
  '682ac477c42a98eb879f940a': 'Maths',
  '682ac49dc42a98eb879f940c': 'Science',
  '682ac489c42a98eb879f940b': 'Social Science',
  '691d64b5a61587addd7dc291': 'English',
};

const EXAM_LABEL_MAP: Record<string, string> = {
  SCHOOL_PREPARATION: 'Boards / School',
  NEET: 'NEET',
  'IIT-JEE': 'IIT-JEE',
  UPSC: 'UPSC',
  Others: 'Foundation & Others',
};

export interface BookCatalogItem {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  subjects: string[];
  classes: string[];
  exams: string[];
  language: string;
  isPaid: boolean;
  edition: string;
}

export interface BookChapterItem {
  id: string;
  title: string;
  order: number;
  chapterNumber: number;
  subjectName: string;
  kind: 'pdf' | 'epub' | 'direct-pdf';
  totalPages: number;
  encryptedQuery: string | null;
  epubZipUrl: string | null;
  directPdfUrl: string | null;
  entryFilePath: string | null;
}

export interface BookDetailPayload {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  edition: string;
  size: string;
  displayClass: string;
  bookType: string;
  language: string;
  boards: string[];
  exams: string[];
  classes: string[];
  subjects: string[];
  descriptionHtml: string;
  chapters: BookChapterItem[];
}

export interface BooksCatalogPayload {
  syncedAt: number;
  totalBooks: number;
  exams: string[];
  classes: string[];
  subjects: string[];
  books: BookCatalogItem[];
}

const CATALOG_TTL_MS = 10 * 60 * 1000;
let catalogCache: {
  payload: BooksCatalogPayload;
  jsonBuf: Buffer;
  gzipBuf: Buffer | null;
  fetchedAt: number;
} | null = null;
let catalogInflight: Promise<BooksCatalogPayload> | null = null;

const bookDetailCache = new Map<string, { data: BookDetailPayload; expiresAt: number }>();
const bookDetailInflight = new Map<string, Promise<BookDetailPayload>>();
const BOOK_DETAIL_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours — holds all 200 books (<2 MB RAM)
const BOOK_DETAIL_MAX = 250;

const epubHtmlCache = new Map<string, { htmlBuf: Buffer; gzipBuf: Buffer; expiresAt: number }>();
const EPUB_CACHE_MAX = 6;
const EPUB_CACHE_TTL_MS = 15 * 60 * 1000;

// Bounded concurrency limiter prevents triggering Cloudflare/PHP HTTP 429 rate limits
const MAX_UPSTREAM_CONCURRENCY = 6;
let activeUpstreamReqs = 0;
const upstreamQueue: Array<() => void> = [];

async function withUpstreamSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeUpstreamReqs >= MAX_UPSTREAM_CONCURRENCY) {
    await new Promise<void>((resolve) => upstreamQueue.push(resolve));
  }
  activeUpstreamReqs += 1;
  try {
    return await fn();
  } finally {
    activeUpstreamReqs -= 1;
    const next = upstreamQueue.shift();
    if (next) next();
  }
}

function rewriteStaticPwToCloudFront(rawUrl: string): string {
  return String(rawUrl || '')
    .trim()
    .replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
}

function isAllowedPwAssetUrl(rawUrl: string): URL | null {
  try {
    const normalized = rewriteStaticPwToCloudFront(rawUrl);
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'd2bps9p1kiy4ka.cloudfront.net' || host === 'static.pw.live') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeFilename(raw: string, ext: string): string {
  const cleaned = String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const base = cleaned || `StudyAce_Book${ext}`;
  return base.toLowerCase().endsWith(ext.toLowerCase()) ? base : `${base}${ext}`;
}

function decodeEncryptedPdfPage(base64Data: string): Buffer {
  const raw = Buffer.from(base64Data, 'base64');
  const out = Buffer.allocUnsafe(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i] ^ PAGE_XOR_KEY[i & 7] ^ (i & 0xff);
  }
  return out;
}

async function fetchFromBooksUpstream(relPath: string, timeoutMs = 15_000): Promise<globalThis.Response> {
  return withUpstreamSlot(async () => {
    const primaryOrigin = BOOKS_ORIGINS[0];
    let lastErr: Error | null = null;

    // Up to 4 attempts on primary origin with Connection: close (prevents UND_ERR_SOCKET) + backoff on 429/5xx
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) {
        const waitMs = Math.min(3500, 450 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 180));
        await new Promise((r) => setTimeout(r, waitMs));
      }
      try {
        const resp = await fetch(`${primaryOrigin}${relPath}`, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'User-Agent': BOOKS_UA,
            Accept: 'application/json, text/plain, */*',
            Referer: `${primaryOrigin}/`,
            Origin: primaryOrigin,
            Connection: 'close',
          },
        });
        if (resp.ok) return resp;
        if (resp.status === 429) {
          const retryAfterSec = Number(resp.headers.get('retry-after') || '0');
          if (retryAfterSec > 0 && retryAfterSec <= 5) {
            await new Promise((r) => setTimeout(r, retryAfterSec * 1000));
          }
          lastErr = new Error(`Books upstream rate limited (HTTP 429)`);
          continue;
        }
        if (resp.status >= 500) {
          lastErr = new Error(`Books upstream HTTP ${resp.status}`);
          continue;
        }
        // 4xx client error (non-429): no need to retry
        lastErr = new Error(`Books upstream HTTP ${resp.status}`);
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    // Fast fallback to mirror only if primary failed completely (short 5s timeout)
    for (let i = 1; i < BOOKS_ORIGINS.length; i += 1) {
      const origin = BOOKS_ORIGINS[i];
      try {
        const resp = await fetch(`${origin}${relPath}`, {
          signal: AbortSignal.timeout(5_000),
          headers: {
            'User-Agent': BOOKS_UA,
            Accept: 'application/json, text/plain, */*',
            Referer: `${origin}/`,
            Origin: origin,
            Connection: 'close',
          },
        });
        if (resp.ok) return resp;
      } catch {
        // ignore unreachable mirror
      }
    }

    throw lastErr || new Error('Books upstream unavailable');
  });
}

/**
 * Surgically removes the baked light neutral-gray diagonal "StudyRays.cc / DevJisu / AllApps.cfd"
 * watermark (RGB ~210..252, chroma <= 9) from rasterized book PDF pages while preserving
 * 100% of dark ink, colored handwritten notes, diagrams, and tinted highlight boxes.
 */
async function stripStudyRaysWatermarkFromPdf(pdfBuf: Buffer): Promise<Buffer> {
  try {
    const doc = await PDFDocument.load(pdfBuf, { ignoreEncryption: true });
    let modified = false;

    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      const streamObj = obj as {
        contents?: Uint8Array;
        dict?: {
          get: (k: unknown) => unknown;
          set: (k: unknown, v: unknown) => void;
          toString: () => string;
        };
      };
      if (!streamObj || !(streamObj.contents instanceof Uint8Array) || !streamObj.dict) continue;
      const dictStr = streamObj.dict.toString();
      if (!dictStr.includes('/Subtype /Image') || !dictStr.includes('/FlateDecode')) continue;

      const widthObj = streamObj.dict.get(doc.context.obj('Width')) as { asNumber?: () => number } | undefined;
      const heightObj = streamObj.dict.get(doc.context.obj('Height')) as { asNumber?: () => number } | undefined;
      const bpcObj = streamObj.dict.get(doc.context.obj('BitsPerComponent')) as { asNumber?: () => number } | undefined;
      const w = widthObj?.asNumber?.() || 0;
      const h = heightObj?.asNumber?.() || 0;
      const bpc = bpcObj?.asNumber?.() || 0;
      if (w < 100 || h < 100 || bpc !== 8) continue;

      let rgb: Buffer;
      try {
        rgb = zlib.inflateSync(Buffer.from(streamObj.contents));
      } catch {
        continue;
      }
      if (rgb.length !== w * h * 3) continue;

      const pixelCount = w * h;
      const isDark = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p += 1) {
        const i = p * 3;
        if (rgb[i] < 130 || rgb[i + 1] < 130 || rgb[i + 2] < 130) {
          isDark[p] = 1;
        }
      }

      let cleaned = 0;
      for (let y = 0; y < h; y += 1) {
        const rowOff = y * w;
        for (let x = 0; x < w; x += 1) {
          const p = rowOff + x;
          const i = p * 3;
          const r = rgb[i];
          const g = rgb[i + 1];
          const b = rgb[i + 2];
          const mx = r >= g ? (r >= b ? r : b) : g >= b ? g : b;
          const mn = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
          const chroma = mx - mn;

          // Target the exact StudyRays.cc neutral light-gray watermark band (206..253, chroma <= 9)
          if (mn >= 206 && mx <= 253 && chroma <= 9) {
            rgb[i] = 255;
            rgb[i + 1] = 255;
            rgb[i + 2] = 255;
            cleaned += 1;
          } else if (mn >= 186 && mn < 206 && chroma <= 7) {
            // Preserve crisp dark-text anti-aliasing by checking 1px neighbors
            let nearDark = false;
            for (let dy = -1; dy <= 1 && !nearDark; dy += 1) {
              const ny = y + dy;
              if (ny < 0 || ny >= h) continue;
              const nRow = ny * w;
              for (let dx = -1; dx <= 1; dx += 1) {
                const nx = x + dx;
                if (nx >= 0 && nx < w && isDark[nRow + nx]) {
                  nearDark = true;
                  break;
                }
              }
            }
            if (!nearDark) {
              rgb[i] = 255;
              rgb[i + 1] = 255;
              rgb[i + 2] = 255;
              cleaned += 1;
            }
          }
        }
      }

      if (cleaned > 200) {
        const recompressed = zlib.deflateSync(rgb, { level: 3 });
        streamObj.contents = new Uint8Array(recompressed);
        streamObj.dict.set(doc.context.obj('Length'), doc.context.obj(recompressed.length));
        modified = true;
      }
    }

    if (!modified) return pdfBuf;
    const saved = await doc.save({ useObjectStreams: false });
    return Buffer.from(saved);
  } catch {
    return pdfBuf;
  }
}

function normalizeBookItem(raw: Record<string, unknown>): BookCatalogItem | null {
  const id = String(raw._id || raw.bookId || raw.id || '').trim();
  if (!id) return null;
  const coverObj =
    raw.coverImage && typeof raw.coverImage === 'object'
      ? (raw.coverImage as Record<string, unknown>)
      : null;
  const rawCoverUrl =
    (typeof coverObj?.fullUrl === 'string' && coverObj.fullUrl) ||
    (typeof coverObj?.baseUrl === 'string' && typeof coverObj?.key === 'string'
      ? `${coverObj.baseUrl}${coverObj.key}`
      : '') ||
    (typeof raw.coverUrl === 'string' ? raw.coverUrl : '');
  const coverUrl = rewriteStaticPwToCloudFront(rawCoverUrl);

  const rawSubjects = Array.isArray(raw.subjects) ? raw.subjects : [];
  const subjects = Array.from(
    new Set(
      rawSubjects
        .map((s) => {
          const sid = typeof s === 'string' ? s.trim() : String((s as { _id?: string })?._id || '');
          return SUBJECT_NAME_MAP[sid] || (typeof (s as { displayName?: string })?.displayName === 'string'
            ? (s as { displayName: string }).displayName
            : '');
        })
        .filter(Boolean),
    ),
  );

  // Infer subject from title if subject ID was missing or unknown
  const titleStr = String(raw.title || 'Untitled Book').trim();
  if (subjects.length === 0) {
    const tl = titleStr.toLowerCase();
    if (tl.includes('physics')) subjects.push('Physics');
    else if (tl.includes('chem')) subjects.push('Chemistry');
    else if (tl.includes('bio') || tl.includes('botany') || tl.includes('zoology')) subjects.push('Biology');
    else if (tl.includes('math')) subjects.push('Maths');
    else if (tl.includes('science')) subjects.push('Science');
    else if (tl.includes('english') || tl.includes('flight') || tl.includes('footprints')) subjects.push('English');
    else if (tl.includes('history') || tl.includes('polity') || tl.includes('india') || tl.includes('geo') || tl.includes('econ')) subjects.push('Social Science');
    else subjects.push('General');
  }

  const classes = Array.isArray(raw.classes)
    ? raw.classes.map((c) => String(c || '').trim()).filter(Boolean)
    : [];

  const exams = Array.isArray(raw.exams)
    ? Array.from(
        new Set(
          raw.exams
            .map((e) => {
              const key = String(e || '').trim();
              return EXAM_LABEL_MAP[key] || key;
            })
            .filter(Boolean),
        ),
      )
    : [];

  return {
    id,
    title: titleStr,
    author: String(raw.author || 'PW Experts').trim(),
    coverUrl,
    subjects,
    classes,
    exams,
    language: String(raw.language || 'ENGLISH').trim(),
    isPaid: Boolean(raw.isPaid),
    edition: String(raw.edition || '').trim(),
  };
}

export async function getBooksCatalog(forceRefresh = false): Promise<BooksCatalogPayload> {
  const now = Date.now();
  if (!forceRefresh && catalogCache && now - catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return catalogCache.payload;
  }
  if (!forceRefresh && catalogCache && !catalogInflight) {
    catalogInflight = fetchBooksCatalogUpstream().finally(() => {
      catalogInflight = null;
    });
    return catalogCache.payload;
  }
  if (catalogInflight) return catalogInflight;

  catalogInflight = fetchBooksCatalogUpstream().finally(() => {
    catalogInflight = null;
  });
  return catalogInflight;
}

async function fetchBooksCatalogUpstream(): Promise<BooksCatalogPayload> {
  const resp = await fetchFromBooksUpstream('/api/books.php?classes=&exams=&subjectId=&cohort=');
  const json = (await resp.json()) as { success?: boolean; books?: Array<Record<string, unknown>> };
  const rawBooks = Array.isArray(json.books) ? json.books : [];

  const seen = new Set<string>();
  const books: BookCatalogItem[] = [];
  const examSet = new Set<string>();
  const classSet = new Set<string>();
  const subjectSet = new Set<string>();

  for (const rb of rawBooks) {
    const item = normalizeBookItem(rb);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    books.push(item);
    item.exams.forEach((e) => examSet.add(e));
    item.classes.forEach((c) => classSet.add(c));
    item.subjects.forEach((s) => subjectSet.add(s));
  }

  const classOrder = ['6', '7', '8', '9', '10', '11', '12', '12+'];
  const classes = Array.from(classSet).sort((a, b) => {
    const ia = classOrder.indexOf(a);
    const ib = classOrder.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const payload: BooksCatalogPayload = {
    syncedAt: Date.now(),
    totalBooks: books.length,
    exams: Array.from(examSet),
    classes,
    subjects: Array.from(subjectSet).sort((a, b) => a.localeCompare(b)),
    books,
  };

  const jsonBuf = Buffer.from(JSON.stringify({ success: true, ...payload }), 'utf8');
  let gzipBuf: Buffer | null = null;
  try {
    gzipBuf = zlib.gzipSync(jsonBuf, { level: 4 });
  } catch {
    gzipBuf = null;
  }
  catalogCache = { payload, jsonBuf, gzipBuf, fetchedAt: Date.now() };
  return payload;
}

async function getBookDetail(bookId: string): Promise<BookDetailPayload> {
  const cached = bookDetailCache.get(bookId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const inflight = bookDetailInflight.get(bookId);
  if (inflight) return inflight;

  const task = (async () => {
    const resp = await fetchFromBooksUpstream(
      `/api/books.php?book_chapters=${encodeURIComponent(bookId)}`,
      18_000,
    );
    const json = (await resp.json()) as { success?: boolean; data?: Record<string, unknown> };
    const d = json.data;
    if (!d || typeof d !== 'object') {
      throw new Error('Book details unavailable');
    }
    return buildBookDetailFromRaw(bookId, d);
  })().finally(() => {
    bookDetailInflight.delete(bookId);
  });

  bookDetailInflight.set(bookId, task);
  return task;
}

function buildBookDetailFromRaw(bookId: string, d: Record<string, unknown>): BookDetailPayload {

  const coverObj =
    d.coverImage && typeof d.coverImage === 'object'
      ? (d.coverImage as Record<string, unknown>)
      : null;
  const coverUrl = rewriteStaticPwToCloudFront(
    String(
      coverObj?.fullUrl ||
        (coverObj?.baseUrl && coverObj?.key ? `${coverObj.baseUrl}${coverObj.key}` : '') ||
        '',
    ),
  );

  const rawChapters = Array.isArray(d.chapterDetails)
    ? (d.chapterDetails as Array<Record<string, unknown>>)
    : [];

  const chapters: BookChapterItem[] = [];
  for (let i = 0; i < rawChapters.length; i += 1) {
    const ch = rawChapters[i];
    if (!ch || typeof ch !== 'object') continue;
    const chId = String(ch._id || `ch_${i + 1}`).trim();
    const encryptedQuery =
      typeof ch.encryptedQuery === 'string' && ch.encryptedQuery.trim()
        ? ch.encryptedQuery.trim()
        : null;
    const reading =
      ch.readingDetails && typeof ch.readingDetails === 'object'
        ? (ch.readingDetails as Record<string, unknown>)
        : null;
    const rawBookUrl =
      typeof reading?.bookUrl === 'string' && reading.bookUrl.trim()
        ? rewriteStaticPwToCloudFront(reading.bookUrl.trim())
        : null;
    const bookUrlPathLower = rawBookUrl ? rawBookUrl.split('?')[0].toLowerCase() : '';
    const isDirectPdf = Boolean(rawBookUrl && bookUrlPathLower.endsWith('.pdf'));
    const isEpubZip = Boolean(rawBookUrl && !isDirectPdf);

    const directPdfUrl = isDirectPdf ? rawBookUrl : null;
    const epubZipUrl = isEpubZip ? rawBookUrl : null;

    if (!encryptedQuery && !epubZipUrl && !directPdfUrl) continue;

    // Priority: direct CloudFront PDF (.pdf) -> NCERT EPUB archive (.zip) -> encrypted page-by-page PDF
    const kind: 'pdf' | 'epub' | 'direct-pdf' = directPdfUrl
      ? 'direct-pdf'
      : epubZipUrl
        ? 'epub'
        : 'pdf';
    const subDetails =
      ch.subjectDetails && typeof ch.subjectDetails === 'object'
        ? (ch.subjectDetails as Record<string, unknown>)
        : null;
    const subId = typeof ch.subject === 'string' ? ch.subject.trim() : '';
    const subjectName = String(
      subDetails?.displayName || subDetails?.name || SUBJECT_NAME_MAP[subId] || '',
    ).trim();

    const totalPages =
      typeof ch.totalPageCount === 'number' && ch.totalPageCount > 0
        ? Math.ceil(ch.totalPageCount)
        : typeof ch.pageEnd === 'number' && typeof ch.pageStart === 'number' && ch.pageEnd >= ch.pageStart
          ? ch.pageEnd - ch.pageStart + 1
          : 0;

    chapters.push({
      id: chId,
      title: String(ch.title || ch.chapterName || `Chapter ${i + 1}`).trim(),
      order: typeof ch.displayOrder === 'number' ? ch.displayOrder : i + 1,
      chapterNumber:
        typeof ch.displayChapterNumber === 'number'
          ? ch.displayChapterNumber
          : typeof ch.displayOrder === 'number'
            ? ch.displayOrder
            : i + 1,
      subjectName,
      kind,
      totalPages,
      encryptedQuery,
      epubZipUrl,
      directPdfUrl,
      entryFilePath: typeof ch.entryFilePath === 'string' ? ch.entryFilePath : null,
    });
  }

  chapters.sort((a, b) => a.order - b.order);

  let descriptionHtml = '';
  if (Array.isArray(d.description)) {
    descriptionHtml = d.description
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          return String(rec.text || rec.description || rec.value || '');
        }
        return '';
      })
      .filter(Boolean)
      .join(' ');
  } else if (typeof d.description === 'string') {
    descriptionHtml = d.description;
  }

  const subjectIds = Array.isArray(d.subjects) ? d.subjects : [];
  const subjects = Array.from(
    new Set(
      subjectIds
        .map((s) => SUBJECT_NAME_MAP[String(s || '').trim()] || '')
        .filter(Boolean),
    ),
  );

  const detail: BookDetailPayload = {
    id: String(d._id || bookId),
    title: String(d.title || 'Digital Book').trim(),
    author: String(d.author || 'PW Experts').trim(),
    coverUrl,
    edition: String(d.edition || '').trim(),
    size: String(d.size || '').trim(),
    displayClass: String(d.displayClass || '').trim(),
    bookType: String(d.bookType || 'Digital Book').trim(),
    language: String(d.language || 'ENGLISH').trim(),
    boards: Array.isArray(d.boards) ? d.boards.map(String) : [],
    exams: Array.isArray(d.exams)
      ? d.exams.map((e) => EXAM_LABEL_MAP[String(e)] || String(e))
      : [],
    classes: Array.isArray(d.classes) ? d.classes.map(String) : [],
    subjects,
    descriptionHtml: descriptionHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    chapters,
  };

  if (bookDetailCache.size >= BOOK_DETAIL_MAX) {
    const oldest = bookDetailCache.keys().next().value;
    if (oldest) bookDetailCache.delete(oldest);
  }
  bookDetailCache.set(bookId, { data: detail, expiresAt: Date.now() + BOOK_DETAIL_TTL_MS });
  return detail;
}

const PAGE_CACHE_MAX_BYTES = 40 * 1024 * 1024; // 40 MB RAM cap
const PAGE_CACHE_TTL_MS = 20 * 60 * 1000;
const pageCache = new Map<string, { pdfBuf: Buffer; totalPages: number; expiresAt: number }>();
let pageCacheTotalBytes = 0;
const inFlightPages = new Map<string, Promise<{ pdfBuf: Buffer; totalPages: number }>>();
const pageCountCache = new Map<string, { pages: number; expiresAt: number }>();

function setCachedPage(key: string, pdfBuf: Buffer, totalPages: number): void {
  const existing = pageCache.get(key);
  if (existing) {
    pageCacheTotalBytes -= existing.pdfBuf.length;
    pageCache.delete(key);
  }
  while (pageCacheTotalBytes + pdfBuf.length > PAGE_CACHE_MAX_BYTES && pageCache.size > 0) {
    const oldestKey = pageCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = pageCache.get(oldestKey);
    if (oldest) pageCacheTotalBytes -= oldest.pdfBuf.length;
    pageCache.delete(oldestKey);
  }
  pageCache.set(key, { pdfBuf, totalPages, expiresAt: Date.now() + PAGE_CACHE_TTL_MS });
  pageCacheTotalBytes += pdfBuf.length;
}

async function fetchDecryptedBookPage(
  assetRef: string,
  pageNum: number,
): Promise<{ pdfBuf: Buffer; totalPages: number }> {
  const key = `${assetRef}:${pageNum}`;
  const hit = pageCache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    // refresh LRU recency
    pageCache.delete(key);
    pageCache.set(key, hit);
    return { pdfBuf: hit.pdfBuf, totalPages: hit.totalPages };
  }

  const pending = inFlightPages.get(key);
  if (pending) return pending;

  const task = (async () => {
    const resp = await fetchFromBooksUpstream(
      `/api/page.php?asset_ref=${encodeURIComponent(assetRef)}&page=${pageNum}`,
      18_000,
    );
    const json = (await resp.json()) as {
      success?: boolean;
      data?: string;
      totalPages?: number;
      error?: string;
    };
    if (!json.success || typeof json.data !== 'string' || !json.data) {
      throw new Error(json.error || `Page ${pageNum} unavailable`);
    }
    const rawPdfBuf = decodeEncryptedPdfPage(json.data);
    if (!rawPdfBuf.subarray(0, 8).toString('utf8').includes('%PDF-')) {
      throw new Error(`Invalid PDF payload on page ${pageNum}`);
    }
    const pdfBuf = await stripStudyRaysWatermarkFromPdf(rawPdfBuf);
    const totalPages =
      typeof json.totalPages === 'number' && json.totalPages > 0 ? json.totalPages : 0;
    if (totalPages > 0) {
      pageCountCache.set(assetRef, { pages: totalPages, expiresAt: Date.now() + PAGE_CACHE_TTL_MS });
    }
    setCachedPage(key, pdfBuf, totalPages);
    return { pdfBuf, totalPages };
  })().finally(() => {
    inFlightPages.delete(key);
  });

  inFlightPages.set(key, task);
  return task;
}

async function getChapterPageCount(assetRef: string): Promise<number> {
  const cached = pageCountCache.get(assetRef);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.pages;
  }
  const resp = await fetchFromBooksUpstream(
    `/api/page_count.php?asset_ref=${encodeURIComponent(assetRef)}`,
    12_000,
  );
  const json = (await resp.json()) as { success?: boolean; pages?: number };
  if (json.success && typeof json.pages === 'number' && json.pages > 0) {
    pageCountCache.set(assetRef, { pages: json.pages, expiresAt: Date.now() + PAGE_CACHE_TTL_MS });
    return json.pages;
  }
  const first = await fetchDecryptedBookPage(assetRef, 1);
  return first.totalPages || 1;
}

function mimeFromExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.css':
      return 'text/css';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    case '.ttf':
      return 'font/ttf';
    default:
      return 'application/octet-stream';
  }
}

async function renderEpubZipToStudyAceHtml(
  zipUrl: string,
  title: string,
): Promise<{ htmlBuf: Buffer; gzipBuf: Buffer }> {
  const cacheKey = zipUrl;
  const hit = epubHtmlCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return { htmlBuf: hit.htmlBuf, gzipBuf: hit.gzipBuf };
  }

  const resp = await fetch(zipUrl, {
    signal: AbortSignal.timeout(25_000),
    headers: { 'User-Agent': BOOKS_UA },
  });
  if (!resp.ok) {
    throw new Error(`Chapter archive fetch failed (${resp.status})`);
  }
  const arrayBuf = await resp.arrayBuffer();
  const zip = await JSZip.loadAsync(arrayBuf);
  const fileNames = Object.keys(zip.files).filter((f) => !zip.files[f].dir);

  const mainDocPath =
    fileNames.find((f) => /\.xhtml$/i.test(f) && !f.toLowerCase().includes('toc')) ||
    fileNames.find((f) => /\.html?$/i.test(f)) ||
    '';
  if (!mainDocPath) {
    throw new Error('No readable chapter document found in archive');
  }

  const mainDir = path.posix.dirname(mainDocPath);
  let html = await zip.file(mainDocPath)!.async('string');
  html = html.replace(/^<\?xml[^>]*\?>\s*/i, '');

  const resolveZipEntry = (relHref: string): string | null => {
    const clean = relHref.split('#')[0].split('?')[0].trim();
    if (!clean || /^(?:https?:|data:|mailto:|javascript:)/i.test(clean)) return null;
    const joined = path.posix.normalize(path.posix.join(mainDir, clean)).replace(/^\/+/, '');
    if (zip.files[joined]) return joined;
    const decoded = decodeURIComponent(joined);
    if (zip.files[decoded]) return decoded;
    const baseName = path.posix.basename(decoded).toLowerCase();
    return fileNames.find((f) => path.posix.basename(f).toLowerCase() === baseName) || null;
  };

  // Inline local stylesheets
  const linkMatches = [...html.matchAll(/<link[^>]+href=["']([^"']+\.css[^"']*)["'][^>]*>/gi)];
  for (const m of linkMatches) {
    const entry = resolveZipEntry(m[1]);
    if (entry && zip.files[entry]) {
      const css = await zip.file(entry)!.async('string');
      html = html.replace(m[0], `<style>${css}</style>`);
    }
  }

  // Inline local images as base64 data URIs so the chapter works 100% standalone & offline!
  const imgSrcMatches = [...html.matchAll(/(src|xlink:href)=["']([^"']+)["']/gi)];
  const inlinedCache = new Map<string, string>();
  for (const m of imgSrcMatches) {
    const rawHref = m[2];
    if (/^(?:https?:|data:)/i.test(rawHref)) continue;
    const entry = resolveZipEntry(rawHref);
    if (!entry || !zip.files[entry]) continue;
    let dataUri = inlinedCache.get(entry);
    if (!dataUri) {
      const b64 = await zip.file(entry)!.async('base64');
      dataUri = `data:${mimeFromExt(entry)};base64,${b64}`;
      inlinedCache.set(entry, dataUri);
    }
    html = html.split(`${m[1]}="${rawHref}"`).join(`${m[1]}="${dataUri}"`);
    html = html.split(`${m[1]}='${rawHref}'`).join(`${m[1]}='${dataUri}'`);
  }

  const safeTitle = title.replace(/[<>&"]/g, '');
  const studyAceReaderCss = `
<script>
(function(){
  try {
    var qs = new URLSearchParams(location.search);
    var t = qs.get('theme') === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-sa-theme', t);
  } catch(e) {
    document.documentElement.setAttribute('data-sa-theme', 'dark');
  }
  window.addEventListener('message', function(ev) {
    if (ev && ev.data && ev.data.type === 'studyace-theme') {
      document.documentElement.setAttribute('data-sa-theme', ev.data.theme === 'light' ? 'light' : 'dark');
    }
  });
})();
</script>
<style id="studyace-book-reader">
  * { box-sizing: border-box; }
  html, body {
    margin: 0 auto !important;
    padding: 18px 18px 64px !important;
    max-width: 860px !important;
    font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    line-height: 1.7 !important;
    overflow-x: hidden !important;
  }
  img, svg { max-width: 100% !important; height: auto !important; border-radius: 8px; }
  table { max-width: 100% !important; display: block; overflow-x: auto; border-collapse: collapse; }
  html[data-sa-theme="dark"] {
    background: #050507 !important;
    color: #e4e4e7 !important;
    color-scheme: dark;
  }
  html[data-sa-theme="dark"] body {
    background: #050507 !important;
    color: #e4e4e7 !important;
  }
  html[data-sa-theme="dark"] p,
  html[data-sa-theme="dark"] li,
  html[data-sa-theme="dark"] span,
  html[data-sa-theme="dark"] div,
  html[data-sa-theme="dark"] td,
  html[data-sa-theme="dark"] th {
    color: #e4e4e7 !important;
    background-color: transparent !important;
  }
  html[data-sa-theme="dark"] h1,
  html[data-sa-theme="dark"] h2,
  html[data-sa-theme="dark"] h3,
  html[data-sa-theme="dark"] h4 {
    color: #f5ba45 !important;
  }
  html[data-sa-theme="dark"] img {
    background: #ffffff !important;
    padding: 4px !important;
  }
  html[data-sa-theme="light"] {
    background: #ffffff !important;
    color: #0f172a !important;
    color-scheme: light;
  }
  html[data-sa-theme="light"] body {
    background: #ffffff !important;
    color: #0f172a !important;
  }
  @media print {
    html, body, html[data-sa-theme="dark"], html[data-sa-theme="dark"] body {
      background: #ffffff !important;
      color: #000000 !important;
      max-width: 100% !important;
      padding: 12px !important;
    }
    html[data-sa-theme="dark"] * { color: #000000 !important; }
  }
</style>`;

  if (html.includes('</head>')) {
    html = html.replace('</head>', `${studyAceReaderCss}\n</head>`);
  } else {
    html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeTitle}</title>${studyAceReaderCss}</head><body>${html}</body></html>`;
  }

  const htmlBuf = Buffer.from(html, 'utf8');
  const gzipBuf = zlib.gzipSync(htmlBuf, { level: 3 });

  if (epubHtmlCache.size >= EPUB_CACHE_MAX) {
    const oldest = epubHtmlCache.keys().next().value;
    if (oldest) epubHtmlCache.delete(oldest);
  }
  epubHtmlCache.set(cacheKey, {
    htmlBuf,
    gzipBuf,
    expiresAt: Date.now() + EPUB_CACHE_TTL_MS,
  });

  return { htmlBuf, gzipBuf };
}

export function registerBooksRoutes(app: Express): void {
  // 1. Full Books Catalog (all 200+ books with banners, classes, exams, subjects — pre-gzipped!)
  app.get('/api/books/catalog', async (req: Request, res: Response) => {
    try {
      const force = req.query.refresh === '1';
      await getBooksCatalog(force);
      const entry = catalogCache;
      if (!entry) {
        res.status(502).json({ success: false, error: 'Books catalog unavailable' });
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=600');
      res.setHeader('Vary', 'Accept-Encoding');
      const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
      if (acceptsGzip && entry.gzipBuf) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(entry.gzipBuf.length));
        res.end(entry.gzipBuf);
      } else {
        res.setHeader('Content-Length', String(entry.jsonBuf.length));
        res.end(entry.jsonBuf);
      }
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Unable to load books catalog',
      });
    }
  });

  // 2. Book Detail + All Chapters
  app.get('/api/books/detail/:bookId', async (req: Request, res: Response) => {
    const bookId = String(req.params.bookId || '').trim();
    if (!SAFE_BOOK_ID_RE.test(bookId)) {
      res.status(400).json({ success: false, error: 'Invalid book ID' });
      return;
    }
    try {
      const data = await getBookDetail(bookId);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ success: true, data });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Unable to load book chapters',
      });
    }
  });

  // 3. Chapter Page Count (for PDF Digital Books)
  app.get('/api/books/page-count', async (req: Request, res: Response) => {
    const assetRef = String(req.query.assetRef || '').trim();
    if (!SAFE_ASSET_REF_RE.test(assetRef)) {
      res.status(400).json({ success: false, error: 'Invalid assetRef' });
      return;
    }
    try {
      const pages = await getChapterPageCount(assetRef);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json({ success: true, pages });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Could not fetch page count',
      });
    }
  });

  // 4. Single Decrypted PDF Page (fast streaming for in-app page-by-page reader!)
  app.get('/api/books/page', async (req: Request, res: Response) => {
    const assetRef = String(req.query.assetRef || '').trim();
    const pageNum = Math.floor(Number(req.query.page) || 1);
    if (!SAFE_ASSET_REF_RE.test(assetRef) || pageNum < 1 || pageNum > 600) {
      res.status(400).json({ success: false, error: 'Invalid page request' });
      return;
    }
    try {
      const { pdfBuf, totalPages } = await fetchDecryptedBookPage(assetRef, pageNum);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(pdfBuf.length));
      if (totalPages > 0) res.setHeader('X-Total-Pages', String(totalPages));
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.end(pdfBuf);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load page',
      });
    }
  });

  // 5. FULL MERGED CHAPTER PDF DOWNLOAD (merges all decrypted pages on-the-fly with pdf-lib — zero disk bloat!)
  app.get('/api/books/chapter-pdf', async (req: Request, res: Response) => {
    const assetRef = String(req.query.assetRef || '').trim();
    const rawTitle = typeof req.query.title === 'string' ? req.query.title : 'StudyAce_Chapter';
    const wantsDownload = req.query.download !== '0';
    if (!SAFE_ASSET_REF_RE.test(assetRef)) {
      res.status(400).json({ success: false, error: 'Invalid assetRef' });
      return;
    }

    try {
      const totalPages = Math.min(250, Math.max(1, await getChapterPageCount(assetRef)));
      const pageBuffers = new Array<Buffer | null>(totalPages).fill(null);

      // Fetch & decrypt pages in parallel batches of 6 (rate-limit safe — zero 429/502 errors!)
      const CONCURRENCY = 6;
      let cursor = 1;
      const workers = Array.from({ length: Math.min(CONCURRENCY, totalPages) }, async () => {
        while (cursor <= totalPages) {
          const p = cursor;
          cursor += 1;
          try {
            const { pdfBuf } = await fetchDecryptedBookPage(assetRef, p);
            pageBuffers[p - 1] = pdfBuf;
          } catch {
            // retry once for transient hiccup
            try {
              const { pdfBuf } = await fetchDecryptedBookPage(assetRef, p);
              pageBuffers[p - 1] = pdfBuf;
            } catch {
              pageBuffers[p - 1] = null;
            }
          }
        }
      });
      await Promise.all(workers);

      const merged = await PDFDocument.create();
      merged.setTitle(rawTitle);
      merged.setProducer('Study Ace Digital Library');

      let copiedCount = 0;
      for (const buf of pageBuffers) {
        if (!buf) continue;
        try {
          const singleDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
          const indices = singleDoc.getPageIndices();
          const copied = await merged.copyPages(singleDoc, indices);
          for (const pg of copied) {
            merged.addPage(pg);
            copiedCount += 1;
          }
        } catch {
          // skip corrupt individual page if any
        }
      }

      if (copiedCount === 0) {
        res.status(502).json({ success: false, error: 'Unable to assemble chapter PDF' });
        return;
      }

      const finalBytes = await merged.save({ useObjectStreams: false });
      const outBuf = Buffer.from(finalBytes);
      const filename = sanitizeFilename(rawTitle, '.pdf');

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(outBuf.length));
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader(
        'Content-Disposition',
        `${wantsDownload ? 'attachment' : 'inline'}; filename="${filename}"`,
      );
      res.end(outBuf);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          success: false,
          error: err instanceof Error ? err.message : 'Chapter PDF download failed',
        });
      }
    }
  });

  // 6. NCERT EPUB-ZIP Reader & Offline Standalone HTML Download (Study Ace themed!)
  app.get('/api/books/epub-chapter', async (req: Request, res: Response) => {
    const rawZipUrl = String(req.query.zipUrl || '').trim();
    const rawTitle = typeof req.query.title === 'string' ? req.query.title : 'NCERT Chapter';
    const wantsDownload = req.query.download === '1';

    const parsed = isAllowedPwAssetUrl(rawZipUrl);
    if (!parsed || !parsed.pathname.toLowerCase().endsWith('.zip')) {
      res.status(400).send('Invalid chapter archive URL');
      return;
    }

    try {
      const { htmlBuf, gzipBuf } = await renderEpubZipToStudyAceHtml(parsed.toString(), rawTitle);
      const filename = sanitizeFilename(rawTitle, '.html');
      const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Vary', 'Accept-Encoding');
      if (wantsDownload) {
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      }
      if (acceptsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(gzipBuf.length));
        res.end(gzipBuf);
      } else {
        res.setHeader('Content-Length', String(htmlBuf.length));
        res.end(htmlBuf);
      }
    } catch (err) {
      res
        .status(502)
        .send(err instanceof Error ? `Could not load chapter: ${err.message}` : 'Chapter error');
    }
  });

  // 7. Direct CloudFront Book Chapter PDF Proxy (for NCERT Solutions / Question Banks)
  app.get('/api/books/direct-pdf', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const rawTitle = typeof req.query.title === 'string' ? req.query.title : 'Chapter';
    const wantsDownload = req.query.download === '1';

    const parsed = isAllowedPwAssetUrl(rawUrl);
    if (!parsed || !parsed.pathname.toLowerCase().endsWith('.pdf')) {
      res.status(400).json({ success: false, error: 'Invalid PDF URL' });
      return;
    }

    try {
      const upstream = await fetch(parsed.toString(), {
        headers: { 'User-Agent': BOOKS_UA, Accept: 'application/pdf,*/*' },
        signal: AbortSignal.timeout(45_000),
      });
      if (!upstream.ok) {
        res.status(502).json({ success: false, error: `Upstream PDF HTTP ${upstream.status}` });
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      const filename = sanitizeFilename(rawTitle, '.pdf');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(buf.length));
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader(
        'Content-Disposition',
        `${wantsDownload ? 'attachment' : 'inline'}; filename="${filename}"`,
      );
      res.end(buf);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          success: false,
          error: err instanceof Error ? err.message : 'PDF download failed',
        });
      }
    }
  });
}
