import {
  clearPartialSegments,
  loadPartialSegments,
  saveOfflineLecture,
  savePartialSegment,
  type OfflineByteRange,
  type OfflineLectureEntry,
} from './offlineVault';

export interface StreamQualityOption {
  label: string;
  bandwidth: number;
  url: string;
  representationId?: string;
  height?: number;
  estimatedBytes?: number;
}

export type HlsVariantOption = StreamQualityOption;

export interface DownloadProgress {
  phase: 'manifest' | 'segments' | 'packaging';
  done: number;
  total: number;
  percent: number;
  bytes: number;
  totalBytes?: number;
  speedMbps: number; // MB/s
}

export function formatDownloadBytes(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function pickProxyReferer(rawUrl: string, refererHint?: string | null): string {
  const lower = rawUrl.toLowerCase();
  if (lower.includes('pwmarco.xyz')) return 'https://web.pwmarco.xyz/watch';
  if (lower.includes('rolexcoderz.pw')) return 'https://rolexcoderz.pw/RC/player/';
  if (refererHint && /^https?:\/\//i.test(refererHint.trim())) return refererHint.trim();
  return 'https://vidcloud.eu.org/';
}

function isProxyMandatoryHost(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return (
    lower.includes('rolexcoderz.pw') ||
    lower.includes('pwmarco.xyz') ||
    lower.includes('testwave.cc') ||
    lower.includes('studyratna.cc') ||
    lower.includes('vidcloud.eu.org') ||
    lower.includes('samfygros.com')
  );
}

function toProxyUrl(rawUrl: string, refererHint?: string | null): string {
  if (rawUrl.startsWith(window.location.origin + '/api/proxy?')) return rawUrl;
  const referer = pickProxyReferer(rawUrl, refererHint);
  return `${window.location.origin}/api/proxy?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(referer)}`;
}

function unwrapProxyUrl(rawUrl: string): string {
  try {
    if (rawUrl.includes('/api/proxy?')) {
      const u = new URL(rawUrl, window.location.origin);
      const inner = u.searchParams.get('url');
      if (inner) return inner;
    }
  } catch {
    // ignore
  }
  return rawUrl;
}

function resolvePreservingAuth(
  rawTarget: string,
  baseUrl: string,
  rootUrl?: string,
  extraQuery?: string | null,
): string {
  const cleanTarget = unwrapProxyUrl(rawTarget);
  const abs = new URL(cleanTarget, baseUrl).toString();
  try {
    const targetObj = new URL(abs);
    if (targetObj.search) return abs;
    const refUrl = rootUrl || baseUrl;
    const refObj = new URL(unwrapProxyUrl(refUrl));
    const seedQuery =
      extraQuery && extraQuery.trim()
        ? extraQuery.startsWith('?')
          ? extraQuery.trim()
          : `?${extraQuery.trim()}`
        : refObj.search;
    if (seedQuery && targetObj.hostname === refObj.hostname) {
      return `${abs}${seedQuery}`;
    }
  } catch {
    // ignore URL parse edge cases
  }
  return abs;
}

function isTrapResponseContentType(resp: Response): boolean {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  return ct.includes('application/json') || ct.includes('text/html');
}

class SmartTransportFetcher {
  directOk: boolean | null;
  readonly refererHint?: string | null;
  private probePromise: Promise<boolean> | null = null;

  constructor(corsDirectAllowed?: boolean, refererHint?: string | null) {
    this.refererHint = refererHint;
    if (corsDirectAllowed === true) this.directOk = true;
    else if (corsDirectAllowed === false) this.directOk = false;
    else this.directOk = null;
  }

  async fetch(
    url: string,
    init?: RequestInit & { timeoutMs?: number; forceProxy?: boolean },
  ): Promise<Response> {
    const clean = unwrapProxyUrl(url);
    const { timeoutMs = 25000, forceProxy = false, ...cleanFetchInit } = init ?? {};
    const blockedDirect = forceProxy || isProxyMandatoryHost(clean);

    const runWithTimeout = async (reqUrl: string, extraInit?: RequestInit) => {
      const reqCtrl = new AbortController();
      const parentSig = cleanFetchInit.signal;
      if (parentSig?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const onParentAbort = () => reqCtrl.abort();
      parentSig?.addEventListener('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => reqCtrl.abort(), timeoutMs);
      try {
        return await fetch(reqUrl, {
          ...cleanFetchInit,
          ...extraInit,
          signal: reqCtrl.signal,
        });
      } finally {
        clearTimeout(timer);
        parentSig?.removeEventListener('abort', onParentAbort);
      }
    };

    // Fast single probe on first request to unlock direct CDN downloads when CORS is truly open
    if (!blockedDirect && this.directOk === null && !this.probePromise) {
      this.probePromise = (async () => {
        try {
          const directResp = await runWithTimeout(clean, {
            mode: 'cors',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
          });
          if ((directResp.ok || directResp.status === 206) && !isTrapResponseContentType(directResp)) {
            this.directOk = true;
            return true;
          }
          this.directOk = false;
          return false;
        } catch (err) {
          if ((err as Error)?.name === 'AbortError' && init?.signal?.aborted) {
            throw err;
          }
          this.directOk = false;
          return false;
        }
      })();
      const directWorked = await this.probePromise;
      if (!directWorked) {
        return runWithTimeout(toProxyUrl(clean, this.refererHint));
      }
    } else if (!blockedDirect && this.probePromise && this.directOk === null) {
      await this.probePromise.catch(() => false);
    }

    if (!blockedDirect && this.directOk === true) {
      try {
        const directResp = await runWithTimeout(clean, {
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
        if ((directResp.ok || directResp.status === 206) && !isTrapResponseContentType(directResp)) {
          return directResp;
        }
        const isOpenEdge = clean.toLowerCase().includes('proxy.studyparcham.in');
        if (
          !isOpenEdge &&
          (directResp.status === 401 ||
            directResp.status === 403 ||
            isTrapResponseContentType(directResp))
        ) {
          this.directOk = false;
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' && init?.signal?.aborted) {
          throw err;
        }
        const isOpenEdge = clean.toLowerCase().includes('proxy.studyparcham.in');
        if (!isOpenEdge || (err as Error)?.name !== 'AbortError') {
          this.directOk = false;
        }
      }
    }

    return runWithTimeout(toProxyUrl(clean, this.refererHint));
  }
}

export function generateProPdfFilename(title: string, _urlHint = ''): string {
  const cleaned = (title || '')
    .replace(/\.pdf$/i, '')
    .replace(/^NX[A-Z]{2}\d{5,}_+/i, '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s*\|\|\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const base = cleaned || 'Class Notes';
  return `${base}.pdf`;
}

export function buildNotesDocUrl(rawUrl: string, title: string, download = false): string {
  if (rawUrl.startsWith('/api/vstests/') || rawUrl.startsWith('/api/books/')) {
    const u = new URL(rawUrl, window.location.origin);
    if (download) u.searchParams.set('download', '1');
    if (title && !u.searchParams.has('name') && !u.searchParams.has('title')) {
      u.searchParams.set(rawUrl.startsWith('/api/books/') ? 'title' : 'name', title);
    }
    return u.toString();
  }
  let realUrl = unwrapProxyUrl(rawUrl);
  realUrl = realUrl.replace(
    /^https?:\/\/(?:www\.)?static\.pw\.live\//i,
    'https://d2bps9p1kiy4ka.cloudfront.net/',
  );
  const docName = generateProPdfFilename(title, realUrl);
  return `${window.location.origin}/api/docs/${encodeURIComponent(docName)}?url=${encodeURIComponent(realUrl)}${download ? '&download=1' : ''}`;
}

export function triggerFileDownload(blobOrUrl: Blob | string, filename: string): void {
  const a = document.createElement('a');
  let objectUrl: string | null = null;
  if (typeof blobOrUrl === 'string') {
    a.href = blobOrUrl;
  } else {
    objectUrl = URL.createObjectURL(blobOrUrl);
    a.href = objectUrl;
  }
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (objectUrl) {
    setTimeout(() => URL.revokeObjectURL(objectUrl!), 20000);
  }
}

export async function downloadPdfInPage(
  rawUrl: string,
  title: string,
  subtitle?: string,
): Promise<string> {
  const filename = generateProPdfFilename(title, rawUrl);
  const fetchUrl = buildNotesDocUrl(rawUrl, title, false);
  const cleanRaw = unwrapProxyUrl(rawUrl);

  let blob: Blob | null = null;
  // Fast direct-CDN path for CloudFront/Akamai PDFs before falling back to proxy
  const lowerRaw = cleanRaw.toLowerCase();
  if (
    /^https:\/\//i.test(cleanRaw) &&
    (lowerRaw.includes('cloudfront.net') || lowerRaw.includes('akamaized.net'))
  ) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const directResp = await fetch(cleanRaw, {
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: ctrl.signal,
      });
      if (directResp.ok) {
        const candidate = await directResp.blob();
        if (candidate.size >= 256) {
          const head = await candidate.slice(0, 1024).text();
          if (head.includes('%PDF-')) {
            blob = candidate;
          }
        }
      }
    } catch {
      // fall through cleanly to proxy endpoint
    } finally {
      clearTimeout(timer);
    }
  }

  if (!blob) {
    const resp = await fetch(fetchUrl);
    if (!resp.ok) {
      throw new Error(`Could not download PDF (${resp.status})`);
    }
    blob = await resp.blob();
  }

  if (blob.size < 256) {
    throw new Error('PDF file is empty');
  }
  const { makeStablePdfId, saveOfflinePdf } = await import('./offlineVault');
  const cleanTitle = filename.replace(/\.pdf$/i, '');
  const stableId = makeStablePdfId(rawUrl, cleanTitle);
  await saveOfflinePdf({
    id: stableId,
    url: rawUrl,
    title: cleanTitle,
    subtitle,
    sizeBytes: blob.size,
    savedAt: Date.now(),
    pdfBlob: blob,
  });
  return cleanTitle;
}

export function sanitizeDownloadName(name: string, ext: string): string {
  if (ext.toLowerCase() === 'pdf') {
    return generateProPdfFilename(name);
  }
  const clean = name
    .replace(/[^a-zA-Z0-9._ -]+/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 80);
  const base = clean || 'HX_Lecture_Media';
  return base.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? base : `${base}.${ext}`;
}

export function buildProxyDownloadUrl(rawUrl: string, filename: string): string {
  const realUrl = unwrapProxyUrl(rawUrl);
  if (filename.toLowerCase().endsWith('.pdf')) {
    return buildNotesDocUrl(realUrl, filename, true);
  }
  return `${window.location.origin}/api/proxy?url=${encodeURIComponent(realUrl)}&referer=${encodeURIComponent('https://vidcloud.eu.org/')}&download=1&filename=${encodeURIComponent(filename)}`;
}

async function fetchManifestText(
  manifestUrl: string,
  signal?: AbortSignal,
  fetcher?: SmartTransportFetcher,
): Promise<{ text: string; finalUrl: string }> {
  const cleanUrl = unwrapProxyUrl(manifestUrl);
  const resp = fetcher
    ? await fetcher.fetch(cleanUrl, { signal, timeoutMs: 22000 })
    : await fetch(toProxyUrl(cleanUrl), { signal });
  if (!resp.ok) throw new Error(`Could not load stream (${resp.status})`);
  const text = await resp.text();
  const trimmed = text.trimStart();
  const looksValidManifest = trimmed.startsWith('#EXTM3U') || trimmed.includes('<MPD');
  if (!looksValidManifest && fetcher && fetcher.directOk !== false) {
    fetcher.directOk = false;
    const proxyResp = await fetcher.fetch(cleanUrl, { signal, timeoutMs: 22000, forceProxy: true });
    if (!proxyResp.ok) throw new Error(`Could not load stream (${proxyResp.status})`);
    return { text: await proxyResp.text(), finalUrl: cleanUrl };
  }
  return { text, finalUrl: cleanUrl };
}

function parseIsoDurationSeconds(iso: string | null): number {
  if (!iso) return 0;
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/i.exec(iso.trim());
  if (!m) return 0;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const mins = Number(m[3] || 0);
  const secs = Number(m[4] || 0);
  return days * 86400 + hours * 3600 + mins * 60 + secs;
}

function sumHlsDurationSeconds(playlistText: string): number {
  let total = 0;
  for (const m of playlistText.matchAll(/#EXTINF:([\d.]+)/g)) {
    const dur = Number(m[1]);
    if (Number.isFinite(dur) && dur > 0) total += dur;
  }
  return total;
}

export async function inspectHlsVariants(
  manifestUrl: string,
  signal?: AbortSignal,
  corsDirectAllowed?: boolean,
  durationHintSec?: number,
  extraQuery?: string | null,
  refererHint?: string | null,
): Promise<{ isMaster: boolean; variants: StreamQualityOption[]; durationSec: number }> {
  const fetcher = new SmartTransportFetcher(corsDirectAllowed, refererHint);
  const { text, finalUrl } = await fetchManifestText(manifestUrl, signal, fetcher);
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants: StreamQualityOption[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
      const resMatch = /RESOLUTION=\d+x(\d+)/i.exec(line);
      const bw = bwMatch ? Number(bwMatch[1]) : 0;
      const h = resMatch ? Number(resMatch[1]) : 0;
      const height = h ? `${h}p` : bw ? `${Math.round(bw / 1000)}k` : 'HD';
      let nextUri = '';
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j] && !lines[j].startsWith('#')) {
          nextUri = lines[j];
          break;
        }
      }
      if (nextUri) {
        const absUrl = resolvePreservingAuth(nextUri, finalUrl, manifestUrl, extraQuery);
        variants.push({ label: height, bandwidth: bw, url: absUrl, height: h || undefined });
      }
    }
  }

  variants.sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);

  let durationSec = durationHintSec && durationHintSec > 0 ? durationHintSec : sumHlsDurationSeconds(text);
  if (durationSec <= 0 && variants.length > 0) {
    try {
      const sample = await fetchManifestText(variants[variants.length - 1].url, signal, fetcher);
      durationSec = sumHlsDurationSeconds(sample.text);
    } catch {
      // ignore
    }
  }

  if (durationSec > 0) {
    for (const v of variants) {
      if (v.bandwidth > 0) {
        v.estimatedBytes = Math.round((durationSec * v.bandwidth) / 8);
      }
    }
  }

  return { isMaster: variants.length > 0, variants, durationSec };
}

export async function inspectDashVariants(
  manifestUrl: string,
  signal?: AbortSignal,
  corsDirectAllowed?: boolean,
  durationHintSec?: number,
  refererHint?: string | null,
): Promise<StreamQualityOption[]> {
  const fetcher = new SmartTransportFetcher(corsDirectAllowed, refererHint);
  const { text, finalUrl } = await fetchManifestText(manifestUrl, signal, fetcher);
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const adaptationSets = Array.from(doc.querySelectorAll('AdaptationSet'));

  const periodDurSec =
    parseIsoDurationSeconds(doc.querySelector('Period')?.getAttribute('duration') || null) ||
    parseIsoDurationSeconds(doc.documentElement.getAttribute('mediaPresentationDuration')) ||
    (durationHintSec && durationHintSec > 0 ? durationHintSec : 0);

  let topAudioBandwidth = 0;
  for (const aset of adaptationSets) {
    const contentType = (aset.getAttribute('contentType') || '').toLowerCase();
    const mimeType = (aset.getAttribute('mimeType') || '').toLowerCase();
    const reps = Array.from(aset.querySelectorAll('Representation'));
    const looksAudio =
      contentType === 'audio' ||
      mimeType.includes('audio') ||
      reps.some((r) => (r.getAttribute('mimeType') || '').includes('audio'));
    if (looksAudio) {
      for (const r of reps) {
        topAudioBandwidth = Math.max(topAudioBandwidth, Number(r.getAttribute('bandwidth') || 0));
      }
    }
  }

  const byLabel = new Map<string, StreamQualityOption>();
  for (const aset of adaptationSets) {
    const contentType = (aset.getAttribute('contentType') || '').toLowerCase();
    const mimeType = (aset.getAttribute('mimeType') || '').toLowerCase();
    const reps = Array.from(aset.querySelectorAll('Representation'));
    const looksVideo =
      contentType === 'video' ||
      mimeType.includes('video') ||
      reps.some((r) => r.hasAttribute('height') || (r.getAttribute('mimeType') || '').includes('video'));
    if (!looksVideo) continue;

    for (const rep of reps) {
      const id = rep.getAttribute('id') || '';
      const h = Number(rep.getAttribute('height') || aset.getAttribute('height') || 0);
      const bw = Number(rep.getAttribute('bandwidth') || 0);
      const label = h > 0 ? `${h}p` : bw > 0 ? `${Math.round(bw / 1000)}k` : 'HD';
      const totalBw = bw + topAudioBandwidth;
      const estBytes = periodDurSec > 0 && totalBw > 0 ? Math.round((periodDurSec * totalBw) / 8) : undefined;
      const existing = byLabel.get(label);
      if (!existing || bw > existing.bandwidth) {
        byLabel.set(label, {
          label,
          bandwidth: bw,
          url: finalUrl,
          representationId: id,
          height: h || undefined,
          estimatedBytes: estBytes,
        });
      }
    }
  }

  return Array.from(byLabel.values()).sort(
    (a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth,
  );
}

export async function inspectStreamQualities(
  kind: 'dash' | 'hls' | 'mp4' | 'youtube',
  manifestUrl: string,
  signal?: AbortSignal,
  options?: {
    corsDirectAllowed?: boolean;
    durationSec?: number;
    extraQuery?: string | null;
    refererHint?: string | null;
  },
): Promise<StreamQualityOption[]> {
  if (kind === 'hls') {
    const res = await inspectHlsVariants(
      manifestUrl,
      signal,
      options?.corsDirectAllowed,
      options?.durationSec,
      options?.extraQuery,
      options?.refererHint,
    );
    const estSingleBytes =
      res.durationSec > 0 ? Math.round((res.durationSec * 520_000) / 8) : undefined;
    return res.variants.length > 0
      ? res.variants
      : [{ label: 'HD', bandwidth: 520_000, url: unwrapProxyUrl(manifestUrl), estimatedBytes: estSingleBytes }];
  }
  if (kind === 'dash') {
    const list = await inspectDashVariants(
      manifestUrl,
      signal,
      options?.corsDirectAllowed,
      options?.durationSec,
      options?.refererHint,
    );
    return list.length > 0
      ? list
      : [{ label: 'HD', bandwidth: 0, url: unwrapProxyUrl(manifestUrl) }];
  }
  if (kind === 'mp4') {
    const clean = unwrapProxyUrl(manifestUrl);
    let realBytes: number | undefined;
    try {
      const fetcher = new SmartTransportFetcher(options?.corsDirectAllowed, options?.refererHint);
      const head = await fetcher.fetch(clean, { method: 'HEAD', signal, timeoutMs: 8000 });
      const cl = Number(head.headers.get('content-length') || 0);
      if (cl > 0) realBytes = cl;
    } catch {
      // ignore probe failure
    }
    return [{ label: 'HD MP4', bandwidth: 0, url: clean, estimatedBytes: realBytes }];
  }
  return [];
}

function parseAesKeyTag(
  line: string,
  baseUrl: string,
  rootUrl?: string,
  extraQuery?: string | null,
): { method: string; uri: string | null; ivHex: string | null } | null {
  if (!line.startsWith('#EXT-X-KEY:')) return null;
  const methodMatch = /METHOD=([^,]+)/i.exec(line);
  const method = (methodMatch?.[1] || 'NONE').toUpperCase();
  if (method === 'NONE') return { method: 'NONE', uri: null, ivHex: null };
  const uriMatch = /URI="([^"]+)"/i.exec(line);
  const ivMatch = /IV=0x([0-9a-fA-F]+)/i.exec(line);
  return {
    method,
    uri: uriMatch?.[1]
      ? resolvePreservingAuth(uriMatch[1], baseUrl, rootUrl, extraQuery)
      : null,
    ivHex: ivMatch?.[1] ? ivMatch[1].padStart(32, '0') : null,
  };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '').padStart(32, '0').slice(0, 32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function sequenceToIv(seq: number): Uint8Array {
  const iv = new Uint8Array(16);
  const view = new DataView(iv.buffer);
  view.setUint32(12, seq >>> 0, false);
  return iv;
}

class SpeedTracker {
  private startTs = performance.now();
  private lastTs = performance.now();
  private lastBytes = 0;
  private smoothedMbps = 0;

  update(totalBytes: number): number {
    const now = performance.now();
    const dt = (now - this.lastTs) / 1000;
    if (dt >= 0.25) {
      const deltaBytes = Math.max(0, totalBytes - this.lastBytes);
      const instantMbps = deltaBytes / (1024 * 1024) / dt;
      this.smoothedMbps =
        this.smoothedMbps === 0 ? instantMbps : this.smoothedMbps * 0.6 + instantMbps * 0.4;
      this.lastTs = now;
      this.lastBytes = totalBytes;
      return Math.max(0, this.smoothedMbps);
    }
    const totalDt = Math.max(0.15, (now - this.startTs) / 1000);
    return this.smoothedMbps > 0 ? this.smoothedMbps : totalBytes / (1024 * 1024) / totalDt;
  }
}

interface DashTrackPlan {
  kind: 'video' | 'audio';
  adaptationSet: Element;
  representation: Element;
  mimeType: string;
  codecs: string;
  width?: string | null;
  height?: string | null;
  bandwidth: string;
  timescale: number;
  initUrl: string | null;
  singleFileUrl: string | null;
  segments: Array<{ url: string; duration: number }>;
  contentProtections: Element[];
}

function expandDashTemplate(
  template: string,
  repId: string,
  bandwidth: string,
  number?: number,
  time?: number,
): string {
  return template
    .replace(/\$RepresentationID\$/g, repId)
    .replace(/\$Bandwidth\$/g, bandwidth)
    .replace(/\$Number(?:%0(\d+)d)?\$/g, (_m, pad) => {
      const val = String(number ?? 1);
      return pad ? val.padStart(Number(pad), '0') : val;
    })
    .replace(/\$Time(?:%0(\d+)d)?\$/g, (_m, pad) => {
      const val = String(time ?? 0);
      return pad ? val.padStart(Number(pad), '0') : val;
    });
}

function resolveDashBase(el: Element | null, parentUrl: string): string {
  if (!el) return parentUrl;
  const directBase = Array.from(el.children).find((c) => c.tagName === 'BaseURL')?.textContent?.trim();
  if (!directBase) return parentUrl;
  try {
    return new URL(directBase, parentUrl).toString();
  } catch {
    return parentUrl;
  }
}

function buildDashTrackPlan(
  kind: 'video' | 'audio',
  mpdDoc: Document,
  mpdBaseUrl: string,
  adaptationSet: Element,
  representation: Element,
  extraQuery?: string | null,
): DashTrackPlan {
  const period = adaptationSet.closest('Period');
  const mpdEl = mpdDoc.documentElement;

  const baseAfterMpd = resolveDashBase(mpdEl, mpdBaseUrl);
  const baseAfterPeriod = resolveDashBase(period, baseAfterMpd);
  const baseAfterAset = resolveDashBase(adaptationSet, baseAfterPeriod);
  const baseAfterRep = resolveDashBase(representation, baseAfterAset);

  const repId = representation.getAttribute('id') || '0';
  const bandwidth = representation.getAttribute('bandwidth') || '1000000';
  const mimeType =
    representation.getAttribute('mimeType') ||
    adaptationSet.getAttribute('mimeType') ||
    (kind === 'video' ? 'video/mp4' : 'audio/mp4');
  const codecs =
    representation.getAttribute('codecs') ||
    adaptationSet.getAttribute('codecs') ||
    '';

  const periodDurSec =
    parseIsoDurationSeconds(period?.getAttribute('duration') || null) ||
    parseIsoDurationSeconds(mpdEl.getAttribute('mediaPresentationDuration'));

  const segTemplate =
    representation.querySelector(':scope > SegmentTemplate') ||
    adaptationSet.querySelector(':scope > SegmentTemplate');
  const segList =
    representation.querySelector(':scope > SegmentList') ||
    adaptationSet.querySelector(':scope > SegmentList');
  const repBaseOnly = Array.from(representation.children).find((c) => c.tagName === 'BaseURL')?.textContent?.trim();

  const contentProtections = [
    ...Array.from(adaptationSet.querySelectorAll(':scope > ContentProtection')),
    ...Array.from(representation.querySelectorAll(':scope > ContentProtection')),
  ];

  let timescale = 1;
  let initUrl: string | null = null;
  let singleFileUrl: string | null = null;
  const segments: Array<{ url: string; duration: number }> = [];

  if (segTemplate) {
    timescale = Number(segTemplate.getAttribute('timescale') || 1) || 1;
    const initRaw = segTemplate.getAttribute('initialization');
    if (initRaw) {
      const expandedInit = expandDashTemplate(initRaw, repId, bandwidth);
      initUrl = resolvePreservingAuth(expandedInit, baseAfterRep, mpdBaseUrl, extraQuery);
    }

    const mediaRaw = segTemplate.getAttribute('media') || '';
    const startNumber = Number(segTemplate.getAttribute('startNumber') || 1);
    const timeline = segTemplate.querySelector('SegmentTimeline');

    if (timeline && mediaRaw) {
      const sNodes = Array.from(timeline.querySelectorAll('S'));
      let currentTime = 0;
      let segNum = startNumber;
      for (const s of sNodes) {
        const tAttr = s.getAttribute('t');
        if (tAttr !== null) currentTime = Number(tAttr);
        const d = Number(s.getAttribute('d') || 0);
        const r = Number(s.getAttribute('r') || 0);
        const count = r >= 0 ? r + 1 : 1;
        for (let i = 0; i < count; i += 1) {
          const expanded = expandDashTemplate(mediaRaw, repId, bandwidth, segNum, currentTime);
          segments.push({
            url: resolvePreservingAuth(expanded, baseAfterRep, mpdBaseUrl, extraQuery),
            duration: d,
          });
          currentTime += d;
          segNum += 1;
        }
      }
    } else if (mediaRaw) {
      const segDur = Number(segTemplate.getAttribute('duration') || 0);
      if (segDur > 0 && periodDurSec > 0) {
        const segDurSec = segDur / timescale;
        const count = Math.max(1, Math.ceil(periodDurSec / segDurSec));
        for (let i = 0; i < count; i += 1) {
          const num = startNumber + i;
          const expanded = expandDashTemplate(mediaRaw, repId, bandwidth, num, i * segDur);
          segments.push({
            url: resolvePreservingAuth(expanded, baseAfterRep, mpdBaseUrl, extraQuery),
            duration: segDur,
          });
        }
      }
    }
  } else if (segList) {
    timescale = Number(segList.getAttribute('timescale') || 1) || 1;
    const segDur = Number(segList.getAttribute('duration') || timescale);
    const initEl = segList.querySelector('Initialization');
    const initSrc = initEl?.getAttribute('sourceURL');
    if (initSrc) initUrl = resolvePreservingAuth(initSrc, baseAfterRep, mpdBaseUrl, extraQuery);
    const urls = Array.from(segList.querySelectorAll('SegmentURL'));
    for (const u of urls) {
      const m = u.getAttribute('media');
      if (m) {
        segments.push({
          url: resolvePreservingAuth(m, baseAfterRep, mpdBaseUrl, extraQuery),
          duration: segDur,
        });
      }
    }
  } else if (repBaseOnly) {
    singleFileUrl = resolvePreservingAuth(baseAfterRep, mpdBaseUrl, mpdBaseUrl, extraQuery);
  }

  return {
    kind,
    adaptationSet,
    representation,
    mimeType,
    codecs,
    width: representation.getAttribute('width') || adaptationSet.getAttribute('width'),
    height: representation.getAttribute('height') || adaptationSet.getAttribute('height'),
    bandwidth,
    timescale,
    initUrl,
    singleFileUrl,
    segments,
    contentProtections,
  };
}

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildOfflineMpdXml(
  totalDurationIso: string,
  tracks: Array<{
    plan: DashTrackPlan;
    initUri?: string;
    singleUri?: string;
    segmentUris: Array<{ uri: string; duration: number }>;
  }>,
): string {
  const serializer = new XMLSerializer();
  const asetBlocks = tracks
    .map((tr, tIdx) => {
      const { plan } = tr;
      const cpXml = plan.contentProtections.map((el) => serializer.serializeToString(el)).join('\n      ');
      const repAttrs = [
        `id="${escapeXmlAttr(plan.representation.getAttribute('id') || `${plan.kind}_${tIdx}`)}"`,
        `bandwidth="${escapeXmlAttr(plan.bandwidth)}"`,
        `mimeType="${escapeXmlAttr(plan.mimeType)}"`,
        plan.codecs ? `codecs="${escapeXmlAttr(plan.codecs)}"` : '',
        plan.width ? `width="${escapeXmlAttr(plan.width)}"` : '',
        plan.height ? `height="${escapeXmlAttr(plan.height)}"` : '',
      ]
        .filter(Boolean)
        .join(' ');

      if (tr.singleUri) {
        return `<AdaptationSet contentType="${plan.kind}" mimeType="${escapeXmlAttr(plan.mimeType)}">
      ${cpXml}
      <Representation ${repAttrs}>
        <BaseURL>${escapeXmlAttr(tr.singleUri)}</BaseURL>
      </Representation>
    </AdaptationSet>`;
      }

      const initTag = tr.initUri ? `<Initialization sourceURL="${escapeXmlAttr(tr.initUri)}"/>` : '';
      const timelineNodes = tr.segmentUris
        .map((s) => `<S d="${Math.max(1, Math.round(s.duration))}"/>`)
        .join('');
      const segUrls = tr.segmentUris
        .map((s) => `<SegmentURL media="${escapeXmlAttr(s.uri)}"/>`)
        .join('\n          ');

      return `<AdaptationSet contentType="${plan.kind}" mimeType="${escapeXmlAttr(plan.mimeType)}">
      ${cpXml}
      <Representation ${repAttrs}>
        <SegmentList timescale="${plan.timescale}">
          ${initTag}
          <SegmentTimeline>${timelineNodes}</SegmentTimeline>
          ${segUrls}
        </SegmentList>
      </Representation>
    </AdaptationSet>`;
    })
    .join('\n    ');

  return `<?xml version="1.0" encoding="utf-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="${escapeXmlAttr(totalDurationIso || 'PT1H')}" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
  <Period start="PT0S"${totalDurationIso ? ` duration="${escapeXmlAttr(totalDurationIso)}"` : ''}>
    ${asetBlocks}
  </Period>
</MPD>`;
}

export async function downloadStreamToVault(params: {
  lectureKey: string;
  title: string;
  subtitle?: string;
  poster?: string;
  kind: 'dash' | 'hls' | 'mp4';
  manifestUrl: string;
  clearKeys?: Record<string, string> | null;
  corsDirectAllowed?: boolean;
  extraQuery?: string | null;
  refererHint?: string | null;
  qualityOption?: StreamQualityOption | null;
  onProgress: (p: DownloadProgress) => void;
  signal: AbortSignal;
}): Promise<OfflineLectureEntry> {
  const {
    lectureKey,
    title,
    subtitle,
    poster,
    kind,
    manifestUrl,
    clearKeys,
    corsDirectAllowed,
    extraQuery,
    refererHint,
    qualityOption,
    onProgress,
    signal,
  } = params;

  const fetcher = new SmartTransportFetcher(corsDirectAllowed, refererHint);
  const speedTracker = new SpeedTracker();
  const uniqueSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  const id = `dl_${Date.now()}_${uniqueSuffix}`;
  const qualityLabel = qualityOption?.label || 'HD';
  const estTotalBytes = qualityOption?.estimatedBytes;

  onProgress({
    phase: 'manifest',
    done: 0,
    total: 1,
    percent: 2,
    bytes: 0,
    totalBytes: estTotalBytes,
    speedMbps: 0,
  });

  if (kind === 'mp4') {
    const target = unwrapProxyUrl(qualityOption?.url || manifestUrl);

    let totalLen = estTotalBytes || 0;
    let supportsRanges = false;
    try {
      const headResp = await fetcher.fetch(target, { method: 'HEAD', signal, timeoutMs: 8000 });
      if (headResp.ok) {
        totalLen = Number(headResp.headers.get('content-length') || totalLen || 0);
        const ar = (headResp.headers.get('accept-ranges') || '').toLowerCase();
        supportsRanges = ar.includes('bytes') && totalLen > 2 * 1024 * 1024;
      }
    } catch {
      // fall back to standard stream GET
    }

    let videoBlob: Blob;

    if (supportsRanges && totalLen > 0) {
      const chunkSize = 2 * 1024 * 1024;
      const ranges: Array<{ idx: number; start: number; end: number }> = [];
      for (let start = 0, idx = 0; start < totalLen; start += chunkSize, idx += 1) {
        ranges.push({ idx, start, end: Math.min(totalLen - 1, start + chunkSize - 1) });
      }
      const chunkBufs = new Array<Uint8Array | null>(ranges.length).fill(null);
      let received = 0;
      let cursor = 0;

      const mp4Worker = async () => {
        while (!signal.aborted) {
          const pos = cursor;
          cursor += 1;
          if (pos >= ranges.length) return;
          const r = ranges[pos];
          let attempt = 0;
          while (attempt < 4 && !signal.aborted) {
            try {
              const resp = await fetcher.fetch(target, {
                signal,
                timeoutMs: 35000,
                headers: { Range: `bytes=${r.start}-${r.end}` },
              });
              if (!resp.ok && resp.status !== 206) throw new Error(`HTTP ${resp.status}`);
              const buf = new Uint8Array(await resp.arrayBuffer());
              chunkBufs[r.idx] = buf;
              received += buf.byteLength;
              const pct = Math.min(98, Math.max(3, Math.round((received / totalLen) * 97)));
              onProgress({
                phase: 'segments',
                done: received,
                total: totalLen,
                percent: pct,
                bytes: received,
                totalBytes: totalLen,
                speedMbps: speedTracker.update(received),
              });
              break;
            } catch (err) {
              attempt += 1;
              if (attempt >= 4 || signal.aborted) throw err;
              await new Promise((res) => setTimeout(res, 100 * attempt));
            }
          }
        }
      };

      const workerCount = fetcher.directOk === false ? Math.min(16, ranges.length) : Math.min(24, ranges.length);
      await Promise.all(Array.from({ length: workerCount }, () => mp4Worker()));
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      videoBlob = new Blob(
        chunkBufs.filter((c): c is Uint8Array => c !== null) as BlobPart[],
        { type: 'video/mp4' },
      );
    } else {
      const resp = await fetcher.fetch(target, { signal, timeoutMs: 60000 });
      if (!resp.ok || !resp.body) throw new Error(`Download failed (${resp.status})`);
      totalLen = totalLen || Number(resp.headers.get('content-length') || 0);
      const reader = resp.body.getReader();
      const chunks: BlobPart[] = [];
      let received = 0;

      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(new Uint8Array(value));
          received += value.byteLength;
          const pct = totalLen > 0 ? Math.min(98, Math.max(3, Math.round((received / totalLen) * 97))) : 50;
          onProgress({
            phase: 'segments',
            done: received,
            total: totalLen || received,
            percent: pct,
            bytes: received,
            totalBytes: totalLen || undefined,
            speedMbps: speedTracker.update(received),
          });
        }
      }
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      videoBlob = new Blob(chunks, { type: 'video/mp4' });
    }

    const entry: OfflineLectureEntry = {
      id,
      lectureKey,
      title,
      subtitle,
      poster,
      quality: qualityLabel,
      sizeBytes: videoBlob.size,
      savedAt: Date.now(),
      mode: 'mp4',
      videoBlob,
    };
    await saveOfflineLecture(entry);
    onProgress({
      phase: 'packaging',
      done: 1,
      total: 1,
      percent: 100,
      bytes: videoBlob.size,
      totalBytes: videoBlob.size,
      speedMbps: 0,
    });
    return entry;
  }

  if (kind === 'hls') {
    let activeUrl = unwrapProxyUrl(qualityOption?.url || manifestUrl);
    let { text: playlistText } = await fetchManifestText(activeUrl, signal, fetcher);

    if (playlistText.includes('#EXT-X-STREAM-INF:')) {
      const inspected = await inspectHlsVariants(
        activeUrl,
        signal,
        fetcher.directOk === true ? true : fetcher.directOk === false ? false : undefined,
        undefined,
        extraQuery,
        refererHint,
      );
      if (inspected.variants.length > 0) {
        activeUrl = inspected.variants[0].url;
        playlistText = (await fetchManifestText(activeUrl, signal, fetcher)).text;
      }
    }

    const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
    const baseUrl = unwrapProxyUrl(activeUrl);

    let mediaSeq = 0;
    const seqMatch = /#EXT-X-MEDIA-SEQUENCE:(\d+)/i.exec(playlistText);
    if (seqMatch) mediaSeq = Number(seqMatch[1]) || 0;

    let initUri: string | null = null;
    let currentKeyInfo: { method: string; uri: string | null; ivHex: string | null } | null = null;
    const segments: Array<{
      url: string;
      seq: number;
      dur: number;
      keyInfo: { method: string; uri: string | null; ivHex: string | null } | null;
    }> = [];

    let pendingDur = 4;
    let segSeq = mediaSeq;
    let totalDurationSec = 0;
    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith('#EXT-X-MAP:')) {
        const mapMatch = /URI="([^"]+)"/i.exec(line);
        if (mapMatch?.[1]) {
          initUri = resolvePreservingAuth(mapMatch[1], baseUrl, manifestUrl, extraQuery);
        }
        continue;
      }
      if (line.startsWith('#EXT-X-KEY:')) {
        currentKeyInfo = parseAesKeyTag(line, baseUrl, manifestUrl, extraQuery);
        if (currentKeyInfo && currentKeyInfo.method !== 'NONE' && currentKeyInfo.method !== 'AES-128') {
          throw new Error(`Unsupported encryption (${currentKeyInfo.method}).`);
        }
        continue;
      }
      if (line.startsWith('#EXTINF:')) {
        const dm = /#EXTINF:([\d.]+)/.exec(line);
        if (dm) pendingDur = Number(dm[1]) || 4;
        continue;
      }
      if (line.startsWith('#')) continue;

      const segAbs = resolvePreservingAuth(line, baseUrl, manifestUrl, extraQuery);
      segments.push({
        url: segAbs,
        seq: segSeq,
        dur: pendingDur,
        keyInfo: currentKeyInfo,
      });
      totalDurationSec += pendingDur;
      segSeq += 1;
    }

    if (segments.length === 0) throw new Error('No video segments found.');

    const estimatedTotalHls =
      estTotalBytes ||
      (qualityOption?.bandwidth && totalDurationSec > 0
        ? Math.round((totalDurationSec * qualityOption.bandwidth) / 8)
        : undefined);

    onProgress({
      phase: 'segments',
      done: 0,
      total: segments.length,
      percent: 3,
      bytes: 0,
      totalBytes: estimatedTotalHls,
      speedMbps: 0,
    });

    const keyCache = new Map<string, CryptoKey>();
    const getCryptoKey = async (keyUri: string): Promise<CryptoKey> => {
      const existing = keyCache.get(keyUri);
      if (existing) return existing;
      const keyResp = await fetcher.fetch(keyUri, { signal, timeoutMs: 12000 });
      if (!keyResp.ok) throw new Error(`Failed to fetch stream key (${keyResp.status})`);
      const rawKey = await keyResp.arrayBuffer();
      const imported = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-CBC' }, false, ['decrypt']);
      keyCache.set(keyUri, imported);
      return imported;
    };

    const parts: BlobPart[] = [];
    let totalBytes = 0;

    if (initUri) {
      const initResp = await fetcher.fetch(initUri, { signal, timeoutMs: 15000 });
      if (initResp.ok) {
        const initBuf = new Uint8Array(await initResp.arrayBuffer());
        parts.push(initBuf);
        totalBytes += initBuf.byteLength;
      }
    }

    const total = segments.length;
    const avgSegDur = totalDurationSec / Math.max(1, total);
    const maxSegDur = segments.reduce((m, s) => Math.max(m, s.dur), 10);
    const isLargeSegments = avgSegDur > 20;
    const segTimeoutMs = isLargeSegments ? 90000 : 45000;
    const results: Array<Uint8Array | null> = new Array(total).fill(null);
    let completed = 0;
    let cursor = 0;
    let streamedBytes = totalBytes;
    let lastEmitTs = 0;

    // Restore any previously downloaded segments from IndexedDB so leaving the page never loses progress
    const cachedParts = await loadPartialSegments(lectureKey);
    if (cachedParts.size > 0) {
      for (let i = 0; i < total; i += 1) {
        const saved = cachedParts.get(`hls_${i}`);
        if (saved && saved.byteLength > 0) {
          results[i] = saved;
          totalBytes += saved.byteLength;
          streamedBytes += saved.byteLength;
          completed += 1;
        }
      }
    }

    const emitLiveProgress = (force = false) => {
      const now = performance.now();
      if (!force && now - lastEmitTs < 150) return;
      lastEmitTs = now;
      const projectedTotal =
        estimatedTotalHls ||
        (completed >= 1
          ? Math.max(streamedBytes, Math.round((totalBytes / completed) * total))
          : undefined);
      const pctByBytes =
        projectedTotal && projectedTotal > 0
          ? Math.round(3 + (Math.min(streamedBytes, projectedTotal) / projectedTotal) * 94)
          : Math.round(3 + (completed / total) * 94);
      onProgress({
        phase: 'segments',
        done: completed,
        total,
        percent: Math.min(97, Math.max(3, pctByBytes)),
        bytes: streamedBytes,
        totalBytes: projectedTotal,
        speedMbps: speedTracker.update(streamedBytes),
      });
    };

    if (completed > 0) {
      emitLiveProgress(true);
    }

    const worker = async () => {
      while (!signal.aborted) {
        const idx = cursor;
        cursor += 1;
        if (idx >= total) return;
        if (results[idx]) continue; // Already restored from IndexedDB checkpoint

        const seg = segments[idx];
        let attempt = 0;
        let segBytes: Uint8Array | null = null;
        while (attempt < 6 && !signal.aborted) {
          let attemptBytes = 0;
          try {
            const resp = await fetcher.fetch(seg.url, { signal, timeoutMs: segTimeoutMs });
            if (!resp.ok) throw new Error(`Segment error (${resp.status})`);
            if (isTrapResponseContentType(resp)) {
              fetcher.directOk = false;
              throw new Error('Blocked direct segment response, switching to proxy');
            }
            let rawBuf: ArrayBuffer;
            if (resp.body) {
              const reader = resp.body.getReader();
              const chunks: Uint8Array[] = [];
              let len = 0;
              while (!signal.aborted) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                  chunks.push(value);
                  len += value.byteLength;
                  attemptBytes += value.byteLength;
                  streamedBytes += value.byteLength;
                  emitLiveProgress(false);
                }
              }
              const merged = new Uint8Array(len);
              let off = 0;
              for (const c of chunks) {
                merged.set(c, off);
                off += c.byteLength;
              }
              rawBuf = merged.buffer;
            } else {
              rawBuf = await resp.arrayBuffer();
              attemptBytes = rawBuf.byteLength;
              streamedBytes += rawBuf.byteLength;
            }
            if (rawBuf.byteLength < 128) {
              streamedBytes = Math.max(0, streamedBytes - attemptBytes);
              fetcher.directOk = false;
              throw new Error('Empty segment payload');
            }
            if (seg.keyInfo && seg.keyInfo.method === 'AES-128' && seg.keyInfo.uri) {
              const cKey = await getCryptoKey(seg.keyInfo.uri);
              const ivBytes = seg.keyInfo.ivHex ? hexToBytes(seg.keyInfo.ivHex) : sequenceToIv(seg.seq);
              const decrypted = await crypto.subtle.decrypt(
                { name: 'AES-CBC', iv: ivBytes as BufferSource },
                cKey,
                rawBuf,
              );
              segBytes = new Uint8Array(decrypted);
            } else {
              segBytes = new Uint8Array(rawBuf);
            }
            break;
          } catch (err) {
            streamedBytes = Math.max(0, streamedBytes - attemptBytes);
            attempt += 1;
            if (attempt >= 6 || signal.aborted) throw err;
            await new Promise((r) => setTimeout(r, 350 * attempt));
          }
        }
        if (segBytes) {
          results[idx] = segBytes;
          totalBytes += segBytes.byteLength;
          void savePartialSegment(lectureKey, `hls_${idx}`, segBytes);
        }
        completed += 1;
        emitLiveProgress(true);
      }
    };

    const hlsWorkers = isLargeSegments
      ? Math.min(16, total)
      : fetcher.directOk === false
        ? Math.min(18, total)
        : Math.min(28, total);
    await Promise.all(Array.from({ length: hlsWorkers }, () => worker()));
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    onProgress({
      phase: 'packaging',
      done: total,
      total,
      percent: 99,
      bytes: totalBytes,
      totalBytes,
      speedMbps: 0,
    });

    const isFmp4 = Boolean(initUri);
    let hlsPlaylist: string | undefined;
    let offset = 0;
    const hlsLines = [
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      `#EXT-X-TARGETDURATION:${Math.max(15, Math.ceil(maxSegDur))}`,
      '#EXT-X-PLAYLIST-TYPE:VOD',
    ];

    for (let i = 0; i < results.length; i += 1) {
      const chunk = results[i];
      if (!chunk) continue;
      parts.push(chunk as unknown as BlobPart);
      if (!isFmp4) {
        hlsLines.push(`#EXTINF:${segments[i].dur.toFixed(3)},`);
        hlsLines.push(`#EXT-X-BYTERANGE:${chunk.byteLength}@${offset}`);
        hlsLines.push('__HEX_TS_BLOB__');
        offset += chunk.byteLength;
      }
    }
    if (!isFmp4) {
      hlsLines.push('#EXT-X-ENDLIST');
      hlsPlaylist = hlsLines.join('\n');
    }

    const videoBlob = new Blob(parts, { type: isFmp4 ? 'video/mp4' : 'video/mp2t' });
    const entry: OfflineLectureEntry = {
      id,
      lectureKey,
      title,
      subtitle,
      poster,
      quality: qualityLabel,
      sizeBytes: videoBlob.size,
      savedAt: Date.now(),
      mode: isFmp4 ? 'mp4' : 'hls-ts',
      videoBlob,
      hlsPlaylist,
    };
    await saveOfflineLecture(entry);
    await clearPartialSegments(lectureKey);
    onProgress({
      phase: 'packaging',
      done: total,
      total,
      percent: 100,
      bytes: videoBlob.size,
      totalBytes: videoBlob.size,
      speedMbps: 0,
    });
    return entry;
  }

  // DASH (.mpd) Offline Packager (supports ClearKey DRM + Signed Query Auth + Smart Proxy/CDN)
  const { text: mpdText, finalUrl: mpdBaseUrl } = await fetchManifestText(manifestUrl, signal, fetcher);
  const parser = new DOMParser();
  const doc = parser.parseFromString(mpdText, 'application/xml');
  const adaptationSets = Array.from(doc.querySelectorAll('AdaptationSet'));

  let chosenVideoPlan: DashTrackPlan | null = null;
  let chosenAudioPlan: DashTrackPlan | null = null;

  for (const aset of adaptationSets) {
    const ct = (aset.getAttribute('contentType') || '').toLowerCase();
    const mt = (aset.getAttribute('mimeType') || '').toLowerCase();
    const reps = Array.from(aset.querySelectorAll('Representation'));
    const isVideo =
      ct === 'video' || mt.includes('video') || reps.some((r) => r.hasAttribute('height'));
    const isAudio =
      ct === 'audio' || mt.includes('audio') || reps.some((r) => (r.getAttribute('mimeType') || '').includes('audio'));

    if (isVideo && !chosenVideoPlan && reps.length > 0) {
      let targetRep = reps[0];
      if (qualityOption?.representationId) {
        const matchById = reps.find((r) => r.getAttribute('id') === qualityOption.representationId);
        if (matchById) targetRep = matchById;
      } else if (qualityOption?.height) {
        const matchByHeight = reps.find(
          (r) => Number(r.getAttribute('height') || 0) === qualityOption.height,
        );
        if (matchByHeight) targetRep = matchByHeight;
      } else {
        targetRep = [...reps].sort(
          (a, b) => Number(b.getAttribute('bandwidth') || 0) - Number(a.getAttribute('bandwidth') || 0),
        )[0];
      }
      chosenVideoPlan = buildDashTrackPlan('video', doc, mpdBaseUrl, aset, targetRep, extraQuery);
    } else if (isAudio && !chosenAudioPlan && reps.length > 0) {
      const bestAudio = [...reps].sort(
        (a, b) => Number(b.getAttribute('bandwidth') || 0) - Number(a.getAttribute('bandwidth') || 0),
      )[0];
      chosenAudioPlan = buildDashTrackPlan('audio', doc, mpdBaseUrl, aset, bestAudio, extraQuery);
    }
  }

  if (!chosenVideoPlan) {
    throw new Error('Could not read video tracks from stream manifest.');
  }

  interface DownloadJob {
    track: 'video' | 'audio';
    key: string;
    url: string;
    isInit: boolean;
    segIdx: number;
  }

  const jobs: DownloadJob[] = [];
  const registerPlanJobs = (plan: DashTrackPlan) => {
    if (plan.singleFileUrl) {
      jobs.push({
        track: plan.kind,
        key: `hexoffline://${plan.kind}/full`,
        url: plan.singleFileUrl,
        isInit: true,
        segIdx: -1,
      });
      return;
    }
    if (plan.initUrl) {
      jobs.push({
        track: plan.kind,
        key: `hexoffline://${plan.kind}/init`,
        url: plan.initUrl,
        isInit: true,
        segIdx: -1,
      });
    }
    plan.segments.forEach((s, idx) => {
      jobs.push({
        track: plan.kind,
        key: `hexoffline://${plan.kind}/seg/${idx}`,
        url: s.url,
        isInit: false,
        segIdx: idx,
      });
    });
  };

  registerPlanJobs(chosenVideoPlan);
  if (chosenAudioPlan) registerPlanJobs(chosenAudioPlan);

  if (jobs.length === 0) {
    throw new Error('No downloadable DASH segments found.');
  }

  // Prioritize init segments at the very front so progress advances immediately & auth validates first
  jobs.sort((a, b) => Number(b.isInit) - Number(a.isInit));

  const mpdDurationSec =
    parseIsoDurationSeconds(doc.querySelector('Period')?.getAttribute('duration') || null) ||
    parseIsoDurationSeconds(doc.documentElement.getAttribute('mediaPresentationDuration'));
  const combinedBw =
    Number(chosenVideoPlan.bandwidth || 0) + Number(chosenAudioPlan?.bandwidth || 0);
  const estimatedDashBytes =
    estTotalBytes ||
    (mpdDurationSec > 0 && combinedBw > 0 ? Math.round((mpdDurationSec * combinedBw) / 8) : undefined);

  onProgress({
    phase: 'segments',
    done: 0,
    total: jobs.length,
    percent: 3,
    bytes: 0,
    totalBytes: estimatedDashBytes,
    speedMbps: 0,
  });

  const jobBuffers = new Array<Uint8Array | null>(jobs.length).fill(null);
  let totalBytes = 0;
  let completed = 0;
  let cursor = 0;

  // Restore any previously downloaded DASH segments from IndexedDB
  const cachedDashParts = await loadPartialSegments(lectureKey);
  if (cachedDashParts.size > 0) {
    for (let i = 0; i < jobs.length; i += 1) {
      const saved = cachedDashParts.get(`dash_${jobs[i].key}`);
      if (saved && saved.byteLength > 0) {
        jobBuffers[i] = saved;
        totalBytes += saved.byteLength;
        completed += 1;
      }
    }
    if (completed > 0) {
      onProgress({
        phase: 'segments',
        done: completed,
        total: jobs.length,
        percent: Math.min(97, Math.max(4, Math.round(3 + (completed / jobs.length) * 94))),
        bytes: totalBytes,
        totalBytes: estimatedDashBytes,
        speedMbps: 0,
      });
    }
  }

  const dashWorker = async () => {
    while (!signal.aborted) {
      const idx = cursor;
      cursor += 1;
      if (idx >= jobs.length) return;
      if (jobBuffers[idx]) continue; // Already restored from IndexedDB checkpoint
      const job = jobs[idx];

      let attempt = 0;
      let bytes: Uint8Array | null = null;
      while (attempt < 6 && !signal.aborted) {
        try {
          const resp = await fetcher.fetch(job.url, { signal, timeoutMs: 45000 });
          if (!resp.ok) throw new Error(`Segment error (${resp.status})`);
          if (isTrapResponseContentType(resp)) {
            fetcher.directOk = false;
            throw new Error('Blocked direct segment response, switching to proxy');
          }
          bytes = new Uint8Array(await resp.arrayBuffer());
          break;
        } catch (err) {
          attempt += 1;
          if (attempt >= 6 || signal.aborted) throw err;
          await new Promise((r) => setTimeout(r, 350 * attempt));
        }
      }

      if (bytes) {
        jobBuffers[idx] = bytes;
        totalBytes += bytes.byteLength;
        void savePartialSegment(lectureKey, `dash_${job.key}`, bytes);
      }
      completed += 1;
      const projectedTotal =
        estimatedDashBytes ||
        (completed >= 5 ? Math.round((totalBytes / completed) * jobs.length) : undefined);
      onProgress({
        phase: 'segments',
        done: completed,
        total: jobs.length,
        percent: Math.min(97, Math.max(4, Math.round(3 + (completed / jobs.length) * 94))),
        bytes: totalBytes,
        totalBytes: projectedTotal,
        speedMbps: speedTracker.update(totalBytes),
      });
    }
  };

  const dashWorkers = fetcher.directOk === false ? Math.min(10, jobs.length) : Math.min(16, jobs.length);
  await Promise.all(Array.from({ length: dashWorkers }, () => dashWorker()));
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  onProgress({
    phase: 'packaging',
    done: jobs.length,
    total: jobs.length,
    percent: 99,
    bytes: totalBytes,
    totalBytes,
    speedMbps: 0,
  });

  const byteRanges: Record<string, OfflineByteRange> = {};
  const videoParts: BlobPart[] = [];
  const audioParts: BlobPart[] = [];
  let videoOffset = 0;
  let audioOffset = 0;

  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    const buf = jobBuffers[i];
    if (!buf) continue;
    if (job.track === 'video') {
      byteRanges[job.key] = { start: videoOffset, end: videoOffset + buf.byteLength };
      videoParts.push(buf as unknown as BlobPart);
      videoOffset += buf.byteLength;
    } else {
      byteRanges[job.key] = { start: audioOffset, end: audioOffset + buf.byteLength };
      audioParts.push(buf as unknown as BlobPart);
      audioOffset += buf.byteLength;
    }
  }

  const mpdDur =
    doc.documentElement.getAttribute('mediaPresentationDuration') ||
    doc.querySelector('Period')?.getAttribute('duration') ||
    'PT1H';

  const trackEntries = [chosenVideoPlan, ...(chosenAudioPlan ? [chosenAudioPlan] : [])].map((plan) => ({
    plan,
    initUri: plan.initUrl ? `hexoffline://${plan.kind}/init` : undefined,
    singleUri: plan.singleFileUrl ? `hexoffline://${plan.kind}/full` : undefined,
    segmentUris: plan.segments.map((s, idx) => ({
      uri: `hexoffline://${plan.kind}/seg/${idx}`,
      duration: s.duration,
    })),
  }));

  const mpdXml = buildOfflineMpdXml(mpdDur, trackEntries);
  const videoBlob = new Blob(videoParts, { type: 'video/mp4' });
  const audioBlob = audioParts.length > 0 ? new Blob(audioParts, { type: 'audio/mp4' }) : null;
  const combinedSize = videoBlob.size + (audioBlob ? audioBlob.size : 0);

  const entry: OfflineLectureEntry = {
    id,
    lectureKey,
    title,
    subtitle,
    poster,
    quality: chosenVideoPlan.height ? `${chosenVideoPlan.height}p` : qualityLabel,
    sizeBytes: combinedSize,
    savedAt: Date.now(),
    mode: 'dash',
    videoBlob,
    audioBlob,
    clearKeys: clearKeys || null,
    mpdXml,
    byteRanges,
  };

  await saveOfflineLecture(entry);
  await clearPartialSegments(lectureKey);
  onProgress({
    phase: 'packaging',
    done: jobs.length,
    total: jobs.length,
    percent: 100,
    bytes: combinedSize,
    totalBytes: combinedSize,
    speedMbps: 0,
  });
  return entry;
}
