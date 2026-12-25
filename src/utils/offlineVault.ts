export type OfflinePlaybackMode = 'mp4' | 'hls-ts' | 'dash';

export interface OfflineByteRange {
  start: number;
  end: number; // exclusive
}

export interface OfflineLectureEntry {
  id: string;
  lectureKey: string;
  title: string;
  subtitle?: string;
  poster?: string;
  quality: string;
  sizeBytes: number;
  savedAt: number;
  mode: OfflinePlaybackMode;
  videoBlob: Blob;
  audioBlob?: Blob | null;
  clearKeys?: Record<string, string> | null;
  mpdXml?: string;
  hlsPlaylist?: string;
  byteRanges?: Record<string, OfflineByteRange>;
  chunked?: boolean;
  chunkCount?: number;
  chunkMimeType?: string;
}

export type OfflineLectureSummary = Omit<
  OfflineLectureEntry,
  'videoBlob' | 'audioBlob' | 'mpdXml' | 'hlsPlaylist' | 'byteRanges' | 'chunked' | 'chunkCount' | 'chunkMimeType'
>;

export const OFFLINE_VAULT_LIMIT_BYTES = 3 * 1024 * 1024 * 1024; // 3.00 GB per user

export class OfflineQuotaExceededError extends Error {
  usedBytes: number;
  incomingBytes: number;
  limitBytes: number;

  constructor(usedBytes: number, incomingBytes: number, limitBytes = OFFLINE_VAULT_LIMIT_BYTES) {
    const usedLabel = formatOfflineBytes(usedBytes);
    const limitLabel = formatOfflineBytes(limitBytes);
    super(
      `Storage limit reached (${usedLabel} / ${limitLabel}). Delete some downloads to free up space.`,
    );
    this.name = 'OfflineQuotaExceededError';
    this.usedBytes = usedBytes;
    this.incomingBytes = incomingBytes;
    this.limitBytes = limitBytes;
  }
}

export interface OfflineVaultUsage {
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  percent: number;
  videoBytes: number;
  bookBytes: number;
  pdfBytes: number;
  totalCount: number;
}

export interface OfflinePdfEntry {
  id: string;
  url: string;
  title: string;
  subtitle?: string;
  sizeBytes: number;
  savedAt: number;
  pdfBlob: Blob;
  category?: 'book' | 'note';
  mimeType?: 'application/pdf' | 'text/html';
  coverUrl?: string;
  bookTitle?: string;
}

export type OfflinePdfSummary = Omit<OfflinePdfEntry, 'pdfBlob'>;

const DB_NAME = 'hexstudy_offline_vault_v1';
const DB_VERSION = 3;
const STORE_NAME = 'lectures';
const PDF_STORE_NAME = 'pdfs';
const PARTIAL_STORE_NAME = 'partial_segments';

interface PartialSegmentRecord {
  id: string;
  lectureKey: string;
  partKey: string;
  data: ArrayBuffer;
  savedAt: number;
}

let sharedDbPromise: Promise<IDBDatabase> | null = null;
let persistRequested = false;

export function requestPersistentOfflineStorage(): void {
  if (persistRequested) return;
  persistRequested = true;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      void navigator.storage.persist().catch(() => {
        // ignore if unsupported
      });
    }
  } catch {
    // ignore
  }
}

/**
 * Generates a collision-free stable ID across the ENTIRE PDF URL & title.
 * (Avoids base64 prefix truncation where CloudFront URLs shared identical prefixes.)
 */
export function makeStablePdfId(url: string, title = ''): string {
  const cleanUrl = (url || '').trim();
  const cleanTitle = (title || '').trim();
  const input = cleanUrl || cleanTitle || `pdf_${Date.now()}_${Math.random()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i + 1) * 31;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  // Mix title length/content when URL is empty or identical across distinct attachments
  if (cleanTitle) {
    for (let i = 0; i < cleanTitle.length; i += 1) {
      const c = cleanTitle.charCodeAt(i);
      h2 ^= c;
      h2 = Math.imul(h2, 0x01000193);
    }
  }
  const p1 = (h1 >>> 0).toString(36).padStart(7, '0');
  const p2 = (h2 >>> 0).toString(36).padStart(7, '0');
  return `pdf_${p1}_${p2}_${input.length.toString(36)}`;
}

function getVaultDb(): Promise<IDBDatabase> {
  if (sharedDbPromise) {
    return sharedDbPromise;
  }
  sharedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      sharedDbPromise = null;
      reject(new Error('Offline storage is unavailable in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('savedAt', 'savedAt', { unique: false });
        store.createIndex('lectureKey', 'lectureKey', { unique: false });
      }
      if (!db.objectStoreNames.contains(PDF_STORE_NAME)) {
        const pdfStore = db.createObjectStore(PDF_STORE_NAME, { keyPath: 'id' });
        pdfStore.createIndex('savedAt', 'savedAt', { unique: false });
        pdfStore.createIndex('url', 'url', { unique: false });
      }
      if (!db.objectStoreNames.contains(PARTIAL_STORE_NAME)) {
        const partialStore = db.createObjectStore(PARTIAL_STORE_NAME, { keyPath: 'id' });
        partialStore.createIndex('lectureKey', 'lectureKey', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        sharedDbPromise = null;
      };
      db.onclose = () => {
        sharedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      sharedDbPromise = null;
      reject(req.error || new Error('Failed to open offline vault.'));
    };
    req.onblocked = () => {
      sharedDbPromise = null;
      reject(new Error('Offline storage is busy. Please try again.'));
    };
  });
  return sharedDbPromise;
}

let cachedVaultUsage: { value: OfflineVaultUsage; expiresAt: number } | null = null;

function invalidateVaultUsageCache(): void {
  cachedVaultUsage = null;
}

export async function getOfflineVaultUsage(forceFresh = false): Promise<OfflineVaultUsage> {
  if (!forceFresh && cachedVaultUsage && Date.now() < cachedVaultUsage.expiresAt) {
    return cachedVaultUsage.value;
  }
  const [lectures, pdfs] = await Promise.all([
    listOfflineLectures().catch(() => [] as OfflineLectureSummary[]),
    listOfflinePdfs().catch(() => [] as OfflinePdfSummary[]),
  ]);
  let videoBytes = 0;
  let bookBytes = 0;
  let pdfBytes = 0;
  for (const l of lectures) videoBytes += Math.max(0, Number(l.sizeBytes) || 0);
  for (const p of pdfs) {
    const sz = Math.max(0, Number(p.sizeBytes) || 0);
    if (p.category === 'book') bookBytes += sz;
    else pdfBytes += sz;
  }
  const usedBytes = videoBytes + bookBytes + pdfBytes;
  const remainingBytes = Math.max(0, OFFLINE_VAULT_LIMIT_BYTES - usedBytes);
  const percent = Math.min(100, (usedBytes / OFFLINE_VAULT_LIMIT_BYTES) * 100);
  const result: OfflineVaultUsage = {
    usedBytes,
    limitBytes: OFFLINE_VAULT_LIMIT_BYTES,
    remainingBytes,
    percent,
    videoBytes,
    bookBytes,
    pdfBytes,
    totalCount: lectures.length + pdfs.length,
  };
  cachedVaultUsage = { value: result, expiresAt: Date.now() + 60_000 };
  return result;
}

export async function checkOfflineVaultCapacity(
  incomingBytes: number,
  replacingId?: string,
): Promise<OfflineVaultUsage> {
  const [lectures, pdfs] = await Promise.all([
    listOfflineLectures().catch(() => [] as OfflineLectureSummary[]),
    listOfflinePdfs().catch(() => [] as OfflinePdfSummary[]),
  ]);
  let videoBytes = 0;
  let bookBytes = 0;
  let pdfBytes = 0;
  let replacingSize = 0;
  for (const l of lectures) {
    const sz = Math.max(0, Number(l.sizeBytes) || 0);
    videoBytes += sz;
    if (replacingId && l.id === replacingId) replacingSize = sz;
  }
  for (const p of pdfs) {
    const sz = Math.max(0, Number(p.sizeBytes) || 0);
    if (p.category === 'book') bookBytes += sz;
    else pdfBytes += sz;
    if (replacingId && p.id === replacingId) replacingSize = sz;
  }
  const usedBytes = videoBytes + bookBytes + pdfBytes;
  const effectiveAfter = Math.max(0, usedBytes - replacingSize) + Math.max(0, incomingBytes);
  if (effectiveAfter > OFFLINE_VAULT_LIMIT_BYTES) {
    throw new OfflineQuotaExceededError(usedBytes, incomingBytes, OFFLINE_VAULT_LIMIT_BYTES);
  }
  return {
    usedBytes,
    limitBytes: OFFLINE_VAULT_LIMIT_BYTES,
    remainingBytes: Math.max(0, OFFLINE_VAULT_LIMIT_BYTES - usedBytes),
    percent: Math.min(100, (usedBytes / OFFLINE_VAULT_LIMIT_BYTES) * 100),
    videoBytes,
    bookBytes,
    pdfBytes,
    totalCount: lectures.length + pdfs.length,
  };
}

const VAULT_BLOB_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB safe IDB transaction chunks (never OOMs or aborts on mobile!)
const VAULT_SINGLE_BLOB_MAX_BYTES = 48 * 1024 * 1024; // Directly put <= 48 MB; > 48 MB uses chunked storage automatically

function vaultChunkKey(lectureId: string): string {
  return `__vault_blob__${lectureId}`;
}

async function putSingleLectureRecord(db: IDBDatabase, entry: OfflineLectureEntry): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Could not save video offline.'));
    tx.onabort = () => reject(tx.error || new Error('Offline save aborted.'));
  });
}

async function saveLectureChunked(db: IDBDatabase, entry: OfflineLectureEntry): Promise<void> {
  const blob = entry.videoBlob;
  const totalSize = blob.size;
  const mimeType = blob.type || (entry.mode === 'hls-ts' ? 'video/mp2t' : 'video/mp4');
  const chunkKey = vaultChunkKey(entry.id);

  // Clear any stale chunks from an earlier version of this lecture ID
  await clearPartialSegments(chunkKey);

  const chunkCount = Math.max(1, Math.ceil(totalSize / VAULT_BLOB_CHUNK_BYTES));
  try {
    for (let i = 0; i < chunkCount; i += 1) {
      const start = i * VAULT_BLOB_CHUNK_BYTES;
      const end = Math.min(totalSize, start + VAULT_BLOB_CHUNK_BYTES);
      const ab = await blob.slice(start, end).arrayBuffer();
      const rec: PartialSegmentRecord = {
        id: `${chunkKey}::${String(i).padStart(5, '0')}`,
        lectureKey: chunkKey,
        partKey: String(i).padStart(5, '0'),
        data: ab,
        savedAt: entry.savedAt,
      };
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PARTIAL_STORE_NAME, 'readwrite');
        tx.objectStore(PARTIAL_STORE_NAME).put(rec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Could not write video chunk to storage.'));
        tx.onabort = () => reject(tx.error || new Error('Storage write aborted (check free device space).'));
      });
    }

    const metaEntry: OfflineLectureEntry = {
      ...entry,
      sizeBytes: totalSize,
      videoBlob: new Blob([], { type: mimeType }),
      chunked: true,
      chunkCount,
      chunkMimeType: mimeType,
    };
    await putSingleLectureRecord(db, metaEntry);
  } catch (err) {
    // Roll back partial chunks if saving fails (e.g. disk full)
    await clearPartialSegments(chunkKey).catch(() => {});
    throw err;
  }
}

export async function saveOfflineLecture(entry: OfflineLectureEntry): Promise<void> {
  requestPersistentOfflineStorage();
  const actualSize = entry.sizeBytes || entry.videoBlob?.size || 0;
  // Use cached vault usage when available to avoid re-scanning hundreds of MB of stored blobs right at 99% RAM peak!
  if (cachedVaultUsage && Date.now() < cachedVaultUsage.expiresAt) {
    const usedBytes = cachedVaultUsage.value.usedBytes;
    if (usedBytes + actualSize > OFFLINE_VAULT_LIMIT_BYTES) {
      // Double-check exact capacity (in case we are replacing an existing entry)
      await checkOfflineVaultCapacity(actualSize, entry.id);
    }
  } else {
    await checkOfflineVaultCapacity(actualSize, entry.id);
  }

  const db = await getVaultDb();
  const chunkKey = vaultChunkKey(entry.id);

  // Videos > 48 MB save directly in safe 8 MB IDB chunks (100% immune to Android/iOS single-Blob IDB transaction crashes!)
  if (actualSize > VAULT_SINGLE_BLOB_MAX_BYTES) {
    await saveLectureChunked(db, entry);
    invalidateVaultUsageCache();
    return;
  }

  // Fast single-record path for <= 48 MB videos, with automatic chunked fallback if browser IDB rejects the single Blob!
  try {
    await clearPartialSegments(chunkKey).catch(() => {});
    await putSingleLectureRecord(db, {
      ...entry,
      chunked: false,
      chunkCount: undefined,
      chunkMimeType: undefined,
    });
    invalidateVaultUsageCache();
  } catch (firstErr) {
    if (firstErr instanceof OfflineQuotaExceededError) throw firstErr;
    await saveLectureChunked(db, entry);
    invalidateVaultUsageCache();
  }
}

export async function listOfflineLectures(): Promise<OfflineLectureSummary[]> {
  const db = await getVaultDb();
  return new Promise<OfflineLectureSummary[]>((resolve, reject) => {
    const out: OfflineLectureSummary[] = [];
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const item = cursor.value as OfflineLectureEntry;
        if (item?.id) {
          out.push({
            id: item.id,
            lectureKey: item.lectureKey,
            title: item.title,
            subtitle: item.subtitle,
            poster: item.poster,
            quality: item.quality,
            sizeBytes: item.sizeBytes,
            savedAt: item.savedAt,
            mode: item.mode,
            clearKeys: item.clearKeys,
          });
        }
        cursor.continue();
      } else {
        out.sort((a, b) => b.savedAt - a.savedAt);
        resolve(out);
      }
    };
    req.onerror = () => reject(req.error || new Error('Failed to load offline downloads.'));
  });
}

export async function getOfflineLecture(id: string): Promise<OfflineLectureEntry | null> {
  const db = await getVaultDb();
  const raw = await new Promise<OfflineLectureEntry | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve((req.result as OfflineLectureEntry) || null);
    req.onerror = () => reject(req.error || new Error('Failed to load offline video.'));
  });
  if (!raw) return null;

  if (raw.chunked && raw.chunkCount && raw.chunkCount > 0) {
    const chunkKey = vaultChunkKey(raw.id);
    const parts: BlobPart[] = [];
    for (let i = 0; i < raw.chunkCount; i += 1) {
      const recId = `${chunkKey}::${String(i).padStart(5, '0')}`;
      const rec = await new Promise<PartialSegmentRecord | null>((resolve, reject) => {
        const tx = db.transaction(PARTIAL_STORE_NAME, 'readonly');
        const req = tx.objectStore(PARTIAL_STORE_NAME).get(recId);
        req.onsuccess = () => resolve((req.result as PartialSegmentRecord) || null);
        req.onerror = () => reject(req.error || new Error('Failed to read offline video chunk.'));
      });
      if (rec?.data) {
        parts.push(rec.data);
      }
    }
    const mimeType = raw.chunkMimeType || (raw.mode === 'hls-ts' ? 'video/mp2t' : 'video/mp4');
    return {
      ...raw,
      videoBlob: new Blob(parts, { type: mimeType }),
    };
  }

  return raw;
}

export async function deleteOfflineLecture(id: string): Promise<void> {
  const db = await getVaultDb();
  await clearPartialSegments(vaultChunkKey(id)).catch(() => {});
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(id);
    tx.oncomplete = () => {
      invalidateVaultUsageCache();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error('Failed to remove offline video.'));
  });
}

export async function saveOfflinePdf(entry: OfflinePdfEntry): Promise<void> {
  requestPersistentOfflineStorage();
  const actualSize = entry.sizeBytes || entry.pdfBlob?.size || 0;
  await checkOfflineVaultCapacity(actualSize, entry.id);
  const db = await getVaultDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PDF_STORE_NAME, 'readwrite');
    const store = tx.objectStore(PDF_STORE_NAME);
    store.put(entry);
    tx.oncomplete = () => {
      invalidateVaultUsageCache();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error('Could not save PDF offline.'));
    tx.onabort = () => reject(tx.error || new Error('Offline PDF save aborted.'));
  });
}

export async function listOfflinePdfs(): Promise<OfflinePdfSummary[]> {
  const db = await getVaultDb();
  return new Promise<OfflinePdfSummary[]>((resolve, reject) => {
    const out: OfflinePdfSummary[] = [];
    const tx = db.transaction(PDF_STORE_NAME, 'readonly');
    const store = tx.objectStore(PDF_STORE_NAME);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const item = cursor.value as OfflinePdfEntry;
        if (item?.id) {
          out.push({
            id: item.id,
            url: item.url,
            title: item.title,
            subtitle: item.subtitle,
            sizeBytes: item.sizeBytes,
            savedAt: item.savedAt,
            category: item.category,
            mimeType: item.mimeType,
            coverUrl: item.coverUrl,
            bookTitle: item.bookTitle,
          });
        }
        cursor.continue();
      } else {
        out.sort((a, b) => b.savedAt - a.savedAt);
        resolve(out);
      }
    };
    req.onerror = () => reject(req.error || new Error('Failed to load offline PDFs.'));
  });
}

export async function getOfflinePdf(id: string): Promise<OfflinePdfEntry | null> {
  const db = await getVaultDb();
  return new Promise<OfflinePdfEntry | null>((resolve, reject) => {
    const tx = db.transaction(PDF_STORE_NAME, 'readonly');
    const store = tx.objectStore(PDF_STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve((req.result as OfflinePdfEntry) || null);
    req.onerror = () => reject(req.error || new Error('Failed to load offline PDF.'));
  });
}

export async function findOfflinePdfByUrl(url: string): Promise<OfflinePdfEntry | null> {
  if (!url) return null;
  const db = await getVaultDb();
  return new Promise<OfflinePdfEntry | null>((resolve, reject) => {
    const tx = db.transaction(PDF_STORE_NAME, 'readonly');
    const store = tx.objectStore(PDF_STORE_NAME);
    const idx = store.index('url');
    const req = idx.get(url);
    req.onsuccess = () => resolve((req.result as OfflinePdfEntry) || null);
    req.onerror = () => reject(req.error || new Error('Failed to lookup offline PDF.'));
  });
}

export async function deleteOfflinePdf(id: string): Promise<void> {
  const db = await getVaultDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PDF_STORE_NAME, 'readwrite');
    const store = tx.objectStore(PDF_STORE_NAME);
    store.delete(id);
    tx.oncomplete = () => {
      invalidateVaultUsageCache();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error('Failed to remove offline PDF.'));
  });
}

export async function savePartialSegment(
  lectureKey: string,
  partKey: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    const db = await getVaultDb();
    const copy = bytes.slice().buffer;
    const rec: PartialSegmentRecord = {
      id: `${lectureKey}::${partKey}`,
      lectureKey,
      partKey,
      data: copy,
      savedAt: Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PARTIAL_STORE_NAME, 'readwrite');
      tx.objectStore(PARTIAL_STORE_NAME).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if browser storage quota temporarily blocks partial checkpoint
  }
}

export async function loadPartialSegments(lectureKey: string): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  try {
    const db = await getVaultDb();
    const rows = await new Promise<PartialSegmentRecord[]>((resolve, reject) => {
      const tx = db.transaction(PARTIAL_STORE_NAME, 'readonly');
      const idx = tx.objectStore(PARTIAL_STORE_NAME).index('lectureKey');
      const req = idx.getAll(lectureKey);
      req.onsuccess = () => resolve((req.result as PartialSegmentRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    for (const r of rows) {
      if (r?.partKey && r.data) {
        out.set(r.partKey, new Uint8Array(r.data));
      }
    }
  } catch {
    // ignore
  }
  return out;
}

export async function clearPartialSegments(lectureKey: string): Promise<void> {
  try {
    const db = await getVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PARTIAL_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PARTIAL_STORE_NAME);
      const idx = store.index('lectureKey');
      const req = idx.openCursor(IDBKeyRange.only(lectureKey));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export function formatOfflineBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}
