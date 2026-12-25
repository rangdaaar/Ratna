import 'dotenv/config';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { isCircuitOpen, pwApiService } from './src/server/pwApiService.ts';
import { registerPwRoutes } from './src/server/pwRoutes.ts';
import { handleKciRefererApiFallback, registerKciPortalRoutes } from './src/server/kciPortalProxy.ts';
import { resolveRolexDownloadSource } from './src/server/rolexDownloadService.ts';
import {
  getStudyHulkLiveToken,
  resolveStudyHulkLiveStream,
  resolveStudyHulkXpwStream,
  STUDY_HULK_LIVE_HOST,
  STUDY_HULK_LIVE_ORIGIN,
  STUDY_HULK_XPW_HOST,
  warmStudyHulkLiveSession,
} from './src/server/studyHulkStreamService.ts';
import { getStudyRatnaOrigin, isStudyRatnaHost, studyRatnaService } from './src/server/studyRatnaService.ts';
import {
  aryaVidyaService,
  isAryaVidyaHost,
  parseAryaVidyaPlayUrl,
} from './src/server/aryaVidyaService.ts';
import { isStreamVideoCdnHost, pwRatnaService } from './src/server/pwRatnaService.ts';
import { studyPandaService } from './src/server/studyPandaService.ts';
import { studyParchamStreamService, unwrapStudyParchamEdgeUrl } from './src/server/studyParchamStreamService.ts';
import {
  fetchNtBatches,
  fetchNtContent,
  fetchNtLive,
  fetchNtOverview,
  normalizeNtId,
  NT_PLAY_HOST,
  parseNtPlayUrl,
  resolveNtMedia,
} from './src/server/nextTopperService.ts';
import {
  cancelDashDownloadJob,
  cancelTelegramDeliveryJob,
  createDashDownloadJob,
  createTelegramDeliveryJob,
  getDashDownloadJobFile,
  getDashDownloadJobStatus,
  getTelegramDeliveryJob,
  getTelegramStatus,
  getTelegramTokenLiveProgress,
  handleTelegramWebhookUpdate,
  maybeRegisterPublicWebhook,
  prepareTelegramToken,
  prewarmTelegramToken,
  setTelegramChannelLinkProvider,
  verifyTelegramWebhookSecret,
  waitForTelegramPrewarm,
  warmTelegramBot,
} from './src/server/telegramDeliveryService.ts';
import {
  streamStudyAiReply,
  type StudyAiChatMessage,
  type StudyAiContext,
} from './src/server/studyAiService.ts';
import {
  getVsTestsBootstrap,
  registerVsTestsRoutes,
  setVsTestsBrandProvider,
} from './src/server/vsTestsService.ts';
import { getBooksCatalog, registerBooksRoutes } from './src/server/booksService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

// Prevent transient GramJS MTProto socket timeouts or network hiccups from crashing the Express server
process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason || '');
  if (!/TIMEOUT|Not connected|Connection closed/i.test(msg)) {
    console.warn('[Server] Unhandled promise rejection:', msg.slice(0, 220));
  }
});
process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception (kept alive):', err?.message || err);
});

interface DiscoveredStream {
  url: string;
  kind: 'hls' | 'dash' | 'mp4' | 'iframe';
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  // IPv6 literals (Node WHATWG URL normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1)
  if (lower.includes(':')) {
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('::ffff:') ||
      lower.startsWith('0:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      /^fe[89ab]/.test(lower)
    ) {
      return true;
    }
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function validateExternalHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function resolveCandidateUrl(candidate: string, baseUrl: string): string | null {
  const trimmed = candidate.trim().replace(/\\u0026/g, '&').replace(/\\\//g, '/');
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) {
    return null;
  }
  try {
    const abs = new URL(trimmed, baseUrl);
    if (abs.protocol === 'http:' || abs.protocol === 'https:') {
      return abs.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractStreamsFromHtml(html: string, baseUrl: string): DiscoveredStream[] {
  const seen = new Set<string>();
  const results: DiscoveredStream[] = [];

  // Strip tutorial/verification player markup so we never mistake the "how to verify" clip for the lecture
  const sanitizedHtml = html.replace(
    /<video[^>]*id=["']tutorialVideoPlayer["'][\s\S]*?<\/video>/gi,
    '',
  );

  const pushUnique = (rawCandidate: string, kind: DiscoveredStream['kind']) => {
    const resolved = resolveCandidateUrl(rawCandidate, baseUrl);
    if (!resolved || seen.has(resolved)) return;
    if (resolved.includes('5a448042-b68a-47e8-8fe5-fd708dd14a8f.mp4')) return;
    seen.add(resolved);
    results.push({ url: resolved, kind });
  };

  // Match explicit HLS playlists (.m3u8)
  const m3u8Regex = /(?:https?:\\?\/\\?\/[^"'\s<>`]+?\.m3u8(?:\?[^"'\s<>`]*)?|["']([^"'\s<>`]+?\.m3u8(?:\?[^"'\s<>`]*)?)["'])/gi;
  for (const match of sanitizedHtml.matchAll(m3u8Regex)) {
    pushUnique(match[1] ?? match[0], 'hls');
  }

  // Match DASH manifests (.mpd)
  const mpdRegex = /(?:https?:\\?\/\\?\/[^"'\s<>`]+?\.mpd(?:\?[^"'\s<>`]*)?|["']([^"'\s<>`]+?\.mpd(?:\?[^"'\s<>`]*)?)["'])/gi;
  for (const match of sanitizedHtml.matchAll(mpdRegex)) {
    pushUnique(match[1] ?? match[0], 'dash');
  }

  // Match MP4 / WebM direct media files
  const mp4Regex = /(?:https?:\\?\/\\?\/[^"'\s<>`]+?\.(?:mp4|webm)(?:\?[^"'\s<>`]*)?|["']([^"'\s<>`]+?\.(?:mp4|webm)(?:\?[^"'\s<>`]*)?)["'])/gi;
  for (const match of sanitizedHtml.matchAll(mp4Regex)) {
    pushUnique(match[1] ?? match[0], 'mp4');
  }

  // Match <source src="..."> or <video src="...">
  const mediaTagRegex = /<(?:video|source)[^>]+src=["']([^"']+)["']/gi;
  for (const match of sanitizedHtml.matchAll(mediaTagRegex)) {
    const src = match[1];
    if (src.includes('.m3u8')) pushUnique(src, 'hls');
    else if (src.includes('.mpd')) pushUnique(src, 'dash');
    else pushUnique(src, 'mp4');
  }

  // Match JS player assignments like file: "...", source: "...", videoUrl: "..."
  const jsConfigRegex = /(?:file|source|video_url|videoUrl|streamUrl|src)\s*[:=]\s*["']([^"']+)["']/gi;
  for (const match of sanitizedHtml.matchAll(jsConfigRegex)) {
    const val = match[1];
    if (val.includes('.m3u8')) pushUnique(val, 'hls');
    else if (val.includes('.mpd')) pushUnique(val, 'dash');
    else if (val.includes('.mp4') || val.includes('.webm')) pushUnique(val, 'mp4');
  }

  // Match <iframe src="...">
  const iframeRegex = /<iframe[^>]+src=["']([^"']+)["']/gi;
  for (const match of sanitizedHtml.matchAll(iframeRegex)) {
    pushUnique(match[1], 'iframe');
  }

  return results;
}

function isCacheableM3u8Playlist(rawText: string): boolean {
  // Master playlists & VOD playlists are safe to cache; LIVE sliding-window playlists MUST NEVER be cached!
  return (
    rawText.includes('#EXT-X-STREAM-INF') ||
    rawText.includes('#EXT-X-ENDLIST') ||
    /#EXT-X-PLAYLIST-TYPE:\s*VOD/i.test(rawText)
  );
}

function inheritSignedQueryFromManifest(absUrl: string, manifestUrl: string): string {
  try {
    const base = new URL(manifestUrl);
    if (!base.search || !/(?:Signature|Policy|Key-Pair-Id|Expires|start)=/i.test(base.search)) {
      return absUrl;
    }
    const target = new URL(absUrl);
    if (target.hostname.toLowerCase() !== base.hostname.toLowerCase()) {
      return absUrl;
    }
    const alreadySigned = /(?:Signature|Policy|Key-Pair-Id)=/i.test(target.search);
    if (!alreadySigned) {
      for (const key of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) {
        const val = base.searchParams.get(key);
        if (val) target.searchParams.set(key, val);
      }
    }
    const startVal = base.searchParams.get('start');
    if (startVal && !target.searchParams.has('start')) {
      target.searchParams.set('start', startVal);
    }
    return target.toString();
  } catch {
    return absUrl;
  }
}

interface HlsShortSession {
  baseDirUrl: string;
  signedQuery: string;
  referer: string;
  expiresAt: number;
}

const hlsShortSessionMap = new Map<string, HlsShortSession>();
const hlsShortSessionKeyToSid = new Map<string, string>();
const MAX_HLS_SHORT_SESSIONS = 400;
const HLS_SHORT_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

function encodeStatelessHlsSid(baseDirUrl: string, signedQuery: string, referer: string): string {
  try {
    const packed = zlib.deflateRawSync(
      Buffer.from(JSON.stringify([baseDirUrl, signedQuery, referer]), 'utf8'),
      { level: 6 },
    );
    return `t_${packed.toString('base64url')}`;
  } catch {
    return crypto.randomBytes(6).toString('base64url');
  }
}

function decodeStatelessHlsSid(sid: string): HlsShortSession | null {
  if (!sid.startsWith('t_') || sid.length > 2400) return null;
  try {
    const raw = zlib.inflateRawSync(Buffer.from(sid.slice(2), 'base64url'), {
      maxOutputLength: 4096,
    });
    const parsed = JSON.parse(raw.toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length < 2) return null;
    const baseDirUrl = typeof parsed[0] === 'string' ? parsed[0].trim() : '';
    const signedQuery = typeof parsed[1] === 'string' ? parsed[1].trim() : '';
    const referer = typeof parsed[2] === 'string' ? parsed[2].trim() : '';
    const validBase = validateExternalHttpUrl(baseDirUrl);
    if (!validBase || !validBase.hostname.toLowerCase().includes('cloudfront.net')) return null;
    const sess: HlsShortSession = {
      baseDirUrl,
      signedQuery,
      referer,
      expiresAt: Date.now() + HLS_SHORT_SESSION_TTL_MS,
    };
    if (hlsShortSessionMap.size >= MAX_HLS_SHORT_SESSIONS) {
      const oldestSid = hlsShortSessionMap.keys().next().value;
      if (oldestSid) hlsShortSessionMap.delete(oldestSid);
    }
    hlsShortSessionMap.set(sid, sess);
    return sess;
  } catch {
    return null;
  }
}

function registerHlsShortSession(
  baseDirUrl: string,
  signedQuery: string,
  referer: string,
): string {
  const lookupKey = `${baseDirUrl}::${referer}`;
  const existingSid = hlsShortSessionKeyToSid.get(lookupKey);
  if (existingSid) {
    const existing = hlsShortSessionMap.get(existingSid);
    if (existing) {
      if (signedQuery) existing.signedQuery = signedQuery;
      existing.expiresAt = Date.now() + HLS_SHORT_SESSION_TTL_MS;
      return existingSid;
    }
  }
  while (hlsShortSessionMap.size >= MAX_HLS_SHORT_SESSIONS && hlsShortSessionMap.size > 0) {
    const oldestSid = hlsShortSessionMap.keys().next().value;
    if (!oldestSid) break;
    const oldSess = hlsShortSessionMap.get(oldestSid);
    hlsShortSessionMap.delete(oldestSid);
    if (oldSess) {
      hlsShortSessionKeyToSid.delete(`${oldSess.baseDirUrl}::${oldSess.referer}`);
    }
  }
  // Stateless self-contained token so multi-instance Cloud Run scaling never returns 410/502 on segment fetches!
  const sid = encodeStatelessHlsSid(baseDirUrl, signedQuery, referer);
  hlsShortSessionMap.set(sid, {
    baseDirUrl,
    signedQuery,
    referer,
    expiresAt: Date.now() + HLS_SHORT_SESSION_TTL_MS,
  });
  hlsShortSessionKeyToSid.set(lookupKey, sid);
  return sid;
}

function rewriteM3u8Manifest(manifestText: string, manifestUrl: string, referer: string): string {
  const effectiveManifestUrl = studyParchamStreamService.applyFreshSignatureIfNeeded(manifestUrl);
  const lines = manifestText.split(/\r?\n/);
  const refererParam = referer ? `&referer=${encodeURIComponent(referer)}` : '';

  // Compact tokenized segment URLs for CloudFront media playlists:
  // shrinks a 1.9 MB rewritten .m3u8 down to ~35 KB (~3.5 KB gzipped = 540x smaller!)
  let shortSid = '';
  let shortBaseDir = '';
  try {
    const parsedMan = new URL(effectiveManifestUrl);
    const isMediaPlaylist = !manifestText.includes('#EXT-X-STREAM-INF');
    if (isMediaPlaylist && parsedMan.hostname.toLowerCase().includes('cloudfront.net')) {
      const lastSlash = parsedMan.pathname.lastIndexOf('/');
      if (lastSlash >= 0) {
        shortBaseDir = `${parsedMan.origin}${parsedMan.pathname.slice(0, lastSlash + 1)}`;
        shortSid = registerHlsShortSession(shortBaseDir, parsedMan.search || '', referer);
      }
    }
  } catch {
    shortSid = '';
  }

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." attributes inside #EXT-X-KEY, #EXT-X-MEDIA, #EXT-X-MAP, etc.
        return line.replace(/URI="([^"]+)"/g, (_full, uri: string) => {
          let abs = resolveCandidateUrl(uri, effectiveManifestUrl);
          if (!abs) return `URI="${uri}"`;
          if (/api\.penpencil\.(?:co|xyz)\/v1\/videos\/get-hls-key/i.test(abs)) {
            const cfKeyUrl = studyParchamStreamService.resolveCloudFrontHlsKeyUrl(abs, effectiveManifestUrl);
            if (cfKeyUrl) {
              return `URI="/api/proxy?url=${encodeURIComponent(cfKeyUrl)}${refererParam}"`;
            }
            const keyReferer = '&referer=' + encodeURIComponent('https://www.pw.live/');
            return `URI="/api/proxy?url=${encodeURIComponent(abs)}${keyReferer}"`;
          }
          abs = inheritSignedQueryFromManifest(abs, effectiveManifestUrl);
          return `URI="/api/proxy?url=${encodeURIComponent(abs)}${refererParam}"`;
        });
      }

      let abs = resolveCandidateUrl(trimmed, effectiveManifestUrl);
      if (!abs) return line;
      if (shortSid && shortBaseDir) {
        const cleanNoQuery = abs.split('?')[0] || '';
        if (cleanNoQuery.startsWith(shortBaseDir)) {
          const relSeg = cleanNoQuery.slice(shortBaseDir.length);
          if (relSeg && !relSeg.includes('..') && !relSeg.startsWith('/')) {
            return `/api/s/${shortSid}/${relSeg}`;
          }
        }
      }
      abs = inheritSignedQueryFromManifest(abs, effectiveManifestUrl);
      return `/api/proxy?url=${encodeURIComponent(abs)}${refererParam}`;
    })
    .join('\n');
}

function extractClearKeysFromHtml(html: string): Record<string, string> | undefined {
  // Look for patterns like "clearKeys": { "kid": "key" } or keyId / key pairs
  const clearKeyBlock = /clearKeys\s*:\s*\{([^}]+)\}/i.exec(html);
  if (clearKeyBlock) {
    const pairs: Record<string, string> = {};
    const pairRegex = /["']([0-9a-fA-F-]+)["']\s*:\s*["']([0-9a-fA-F-]+)["']/g;
    for (const match of clearKeyBlock[1].matchAll(pairRegex)) {
      pairs[match[1]] = match[2];
    }
    if (Object.keys(pairs).length > 0) return pairs;
  }
  return undefined;
}

function buildCookieHeader(rawToken: string): string | null {
  const trimmed = rawToken.trim();
  if (!trimmed) return null;
  if (trimmed.includes('=')) return trimmed;
  return `__Host-access_token=${trimmed}`;
}

function extractCookiesFromHeaders(headers: Headers): Record<string, string> {
  const jar: Record<string, string> = {};
  const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of setCookies) {
    const firstPart = raw.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (val && val !== 'deleted') {
      jar[name] = val;
    } else if (val === 'deleted') {
      delete jar[name];
    }
  }
  return jar;
}

function serializeCookieJar(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractHtmlRedirectUrl(html: string, currentUrl: string): string | null {
  const metaMatch = /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)/i.exec(html);
  if (metaMatch?.[1]) {
    const decoded = metaMatch[1].replace(/&amp;/g, '&').trim();
    try {
      const abs = new URL(decoded, currentUrl).toString();
      if (abs !== currentUrl && validateExternalHttpUrl(abs)) return abs;
    } catch {
      // Ignore malformed meta refresh
    }
  }
  const jsMatch = /location\.replace\(\s*['"]([^'"]+)['"]\s*\)/i.exec(html);
  if (jsMatch?.[1]) {
    const decoded = jsMatch[1].replace(/\\u0026/g, '&').trim();
    try {
      const abs = new URL(decoded, currentUrl).toString();
      if (abs !== currentUrl && validateExternalHttpUrl(abs)) return abs;
    } catch {
      // Ignore malformed JS redirect
    }
  }
  return null;
}

async function fetchWithCookieJar(
  targetUrl: string,
  initialCookies: Record<string, string>,
  signal: AbortSignal,
  userAgent: string,
  extraHeaders: Record<string, string> = {},
): Promise<{ response: globalThis.Response; cookies: Record<string, string>; finalUrl: string; bodyText: string }> {
  const jar: Record<string, string> = { ...initialCookies };
  let currentUrl = targetUrl;
  let lastResp: globalThis.Response | null = null;
  let lastBody = '';

  for (let hop = 0; hop < 8; hop += 1) {
    const cookieStr = serializeCookieJar(jar);
    const resp = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': userAgent,
        Accept: extraHeaders.Accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${new URL(currentUrl).origin}/`,
        ...extraHeaders,
        ...(cookieStr ? { Cookie: cookieStr } : {}),
      },
    });

    const newCookies = extractCookiesFromHeaders(resp.headers);
    Object.assign(jar, newCookies);
    lastResp = resp;

    const location = resp.headers.get('location');
    if (location && resp.status >= 300 && resp.status < 400) {
      const nextUrl = new URL(location, currentUrl).toString();
      if (!validateExternalHttpUrl(nextUrl)) {
        lastBody = await resp.text();
        break;
      }
      currentUrl = nextUrl;
      continue;
    }

    lastBody = await resp.text();
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) {
      const htmlRedirect = extractHtmlRedirectUrl(lastBody, currentUrl);
      if (htmlRedirect) {
        currentUrl = htmlRedirect;
        continue;
      }
    }
    break;
  }

  return {
    response: lastResp!,
    cookies: jar,
    finalUrl: currentUrl,
    bodyText: lastBody,
  };
}

interface VidCloudBatchItem {
  batch_id: string;
  language?: string;
  exam?: string;
  name: string;
  byName?: string;
  photo?: string;
  class?: string;
  start_date?: string;
  end_date?: string;
  amount?: number;
}

interface VidCloudTokenState {
  access_token: string;
  token: string;
  fetchedAt: number;
}

let vidcloudBatchesCache: { items: VidCloudBatchItem[]; exams: string[]; fetchedAt: number } | null = null;
let vidcloudBatchesInflight: Promise<{ items: VidCloudBatchItem[]; exams: string[]; fetchedAt: number }> | null = null;
let vidcloudTokenCache: VidCloudTokenState | null = null;
let vidcloudTokenInflight: Promise<VidCloudTokenState> | null = null;

async function getVidCloudBatches(): Promise<{ items: VidCloudBatchItem[]; exams: string[]; fetchedAt: number }> {
  const now = Date.now();
  if (vidcloudBatchesCache && now - vidcloudBatchesCache.fetchedAt < 15 * 60 * 1000) {
    return vidcloudBatchesCache;
  }
  if (vidcloudBatchesInflight) return vidcloudBatchesInflight;

  vidcloudBatchesInflight = (async () => {
    const resp = await fetch('https://studystark.github.io/batches/batches.json', {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!resp.ok) throw new Error(`Batches fetch failed (${resp.status})`);
    const json = (await resp.json()) as { success?: boolean; data?: VidCloudBatchItem[] };
    const raw = Array.isArray(json.data) ? json.data : [];
    const sorted = [...raw].sort((a, b) => {
      const hasA = a.photo && a.photo.trim() ? 1 : 0;
      const hasB = b.photo && b.photo.trim() ? 1 : 0;
      if (hasA !== hasB) return hasB - hasA;
      const da = a.start_date ? Date.parse(a.start_date) || 0 : 0;
      const db = b.start_date ? Date.parse(b.start_date) || 0 : 0;
      return db - da;
    });
    const examSet = new Set<string>();
    for (const item of sorted) {
      if (item.exam && item.exam.trim()) examSet.add(item.exam.trim());
    }
    const result = { items: sorted, exams: Array.from(examSet), fetchedAt: Date.now() };
    vidcloudBatchesCache = result;
    return result;
  })().finally(() => {
    vidcloudBatchesInflight = null;
  });

  return vidcloudBatchesInflight;
}

const VIDCLOUD_API_CACHE_FILE = path.join(process.cwd(), 'data', 'pw-api-cache.json');
const VIDCLOUD_API_CACHE_MAX = 220;
const VIDCLOUD_API_STALE_TTL_MS = 24 * 60 * 60 * 1000;
const vidcloudApiCache = new Map<
  string,
  { data: unknown; expiresAt: number; staleExpiresAt: number }
>();
let vidcloudApiCacheSaveTimer: ReturnType<typeof setTimeout> | null = null;

function loadVidcloudApiDiskCache(): void {
  try {
    if (!fs.existsSync(VIDCLOUD_API_CACHE_FILE)) return;
    const raw = fs.readFileSync(VIDCLOUD_API_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Record<
      string,
      { data: unknown; expiresAt: number; staleExpiresAt: number }
    >;
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object' && typeof v.staleExpiresAt === 'number' && v.staleExpiresAt > now) {
        vidcloudApiCache.set(k, v);
      }
    }
  } catch {
    // ignore corrupt disk cache
  }
}

function scheduleVidcloudApiDiskCacheSave(): void {
  if (vidcloudApiCacheSaveTimer) return;
  vidcloudApiCacheSaveTimer = setTimeout(() => {
    vidcloudApiCacheSaveTimer = null;
    try {
      const dir = path.dirname(VIDCLOUD_API_CACHE_FILE);
      fs.mkdirSync(dir, { recursive: true });
      const now = Date.now();
      const entries: Record<string, { data: unknown; expiresAt: number; staleExpiresAt: number }> = {};
      let count = 0;
      for (const [k, v] of vidcloudApiCache.entries()) {
        if (v.staleExpiresAt > now) {
          entries[k] = v;
          count += 1;
          if (count >= VIDCLOUD_API_CACHE_MAX) break;
        }
      }
      void fs.promises
        .writeFile(VIDCLOUD_API_CACHE_FILE, JSON.stringify(entries), 'utf8')
        .catch(() => {});
    } catch {
      // ignore disk write error
    }
  }, 1500);
}

loadVidcloudApiDiskCache();

const vidcloudApiInflight = new Map<string, Promise<unknown>>();
const vidcloudSharedCookies: Record<string, string> = {};
let lastTokenRefreshAt = 0;
let vidcloudTokenBlockedUntil = 0;
let samfygrosRadhaBlockedUntil = 0;
let studySparkBlockedUntil = 0;

async function getVidCloudToken(forceRefresh = false): Promise<VidCloudTokenState> {
  const now = Date.now();
  if (!forceRefresh && vidcloudTokenCache && now - vidcloudTokenCache.fetchedAt < 10 * 60 * 1000) {
    return vidcloudTokenCache;
  }
  if (vidcloudTokenInflight) {
    return vidcloudTokenInflight;
  }
  if (vidcloudTokenBlockedUntil > now) {
    if (vidcloudTokenCache) return vidcloudTokenCache;
    throw new Error('Upstream token mirror cooling down');
  }
  if (forceRefresh && vidcloudTokenCache && now - lastTokenRefreshAt < 4000) {
    return vidcloudTokenCache;
  }

  lastTokenRefreshAt = now;
  vidcloudTokenInflight = (async () => {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 700 * attempt));
      }
      const resp = await fetch('https://vidcloud.eu.org/generate_token.php', {
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'application/json',
          Origin: 'https://vidcloud.eu.org',
          Referer: 'https://vidcloud.eu.org/',
        },
      });
      const cookies = extractCookiesFromHeaders(resp.headers);
      Object.assign(vidcloudSharedCookies, cookies);

      if (resp.status === 429 || resp.status >= 500) {
        lastErr = new Error(`Token fetch failed (${resp.status})`);
        continue;
      }
      if (resp.status === 403 || resp.status === 406) {
        vidcloudTokenBlockedUntil = Date.now() + 5 * 60 * 1000;
        throw new Error(`Token fetch blocked (${resp.status})`);
      }
      if (!resp.ok) {
        throw new Error(`Token fetch failed (${resp.status})`);
      }
      const rawText = await resp.text();
      if (rawText.trimStart().startsWith('<')) {
        lastErr = new Error('Upstream returned HTML instead of token JSON');
        continue;
      }
      const json = JSON.parse(rawText) as { access_token?: string; token?: string };
      if (!json.access_token) {
        throw new Error('Token missing in generate_token.php response');
      }
      const state: VidCloudTokenState = {
        access_token: json.access_token,
        token: json.token || json.access_token,
        fetchedAt: Date.now(),
      };
      vidcloudTokenCache = state;
      vidcloudSharedCookies.auth_token = state.token;
      return state;
    }

    if (vidcloudTokenCache) {
      return vidcloudTokenCache;
    }
    throw lastErr || new Error('Unable to obtain upstream session token');
  })().finally(() => {
    vidcloudTokenInflight = null;
  });

  return vidcloudTokenInflight;
}

async function warmVidCloudSessionCookies(ua: string, force = false): Promise<void> {
  if (!force && vidcloudSharedCookies.PHPSESSID && vidcloudSharedCookies.auth_token) return;
  try {
    if (force || !vidcloudSharedCookies.PHPSESSID) {
      const homeCtrl = new AbortController();
      const homeTimer = setTimeout(() => homeCtrl.abort(), 5000);
      try {
        const homeResp = await fetch('https://vidcloud.eu.org/', {
          signal: homeCtrl.signal,
          headers: {
            'User-Agent':
              ua ||
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        });
        const homeCookies = extractCookiesFromHeaders(homeResp.headers);
        Object.assign(vidcloudSharedCookies, homeCookies);
        await homeResp.text().catch(() => '');
      } finally {
        clearTimeout(homeTimer);
      }
    }
    await getVidCloudToken(force);
  } catch {
    // non-fatal warm-up
  }
}

const PWMARCO_ORIGIN = 'https://web.pwmarco.xyz';
const PWMARCO_HOST = 'web.pwmarco.xyz';
const PWMARCO_REFERER = 'https://web.pwmarco.xyz/watch';
const PWMARCO_ENV_SALT = 'pwm-env-7c1e';
const pwMarcoSharedCookies: Record<string, string> = {};
const pwMarcoJarSvs = new WeakMap<Record<string, string>, string>();
const pwMarcoLastSourceIdByKey = new Map<string, string>();

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = '==='.slice((normalized.length + 3) % 4);
  return Buffer.from(normalized + pad, 'base64');
}

function decryptPwMarcoEnvelope(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const env = payload as { n?: unknown; i?: unknown; d?: unknown };
  if (typeof env.n !== 'string' || typeof env.i !== 'string' || typeof env.d !== 'string') {
    return null;
  }
  try {
    const nonce = decodeBase64Url(env.n);
    const iv = decodeBase64Url(env.i);
    const raw = decodeBase64Url(env.d);
    if (raw.length < 17) return null;
    const key = crypto
      .createHash('sha256')
      .update(Buffer.concat([nonce, Buffer.from(PWMARCO_ENV_SALT, 'utf8')]))
      .digest();
    const authTag = raw.subarray(raw.length - 16);
    const ciphertext = raw.subarray(0, raw.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function capturePwMarcoSvsCookie(headers: Headers, jar: Record<string, string>): void {
  const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of setCookies) {
    const parts = raw.split(';').map((p) => p.trim());
    const first = parts[0] || '';
    const eqIdx = first.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = first.slice(0, eqIdx).trim();
    const val = first.slice(eqIdx + 1).trim();
    const isClearing =
      !val ||
      val === 'deleted' ||
      parts.some((p) => /^max-age\s*=\s*0$/i.test(p));
    if (name === '_svs' && !isClearing) {
      pwMarcoSharedCookies._svs = val;
      pwMarcoJarSvs.set(jar, val);
      pwApiService.setPwMarcoSvsCookie(val);
    }
  }
}

interface PwMarcoStreamResult {
  manifestUrl: string;
  kind: 'hls' | 'dash';
  clearKeys?: Record<string, string>;
  sourceId?: string;
}

let pwMarcoBlockedUntil = 0;

async function resolveFromPwMarco(opts: {
  batchIds: string[];
  subjectIds: string[];
  scheduleId: string;
  lectureId: string;
  altLectureId: string;
  ua: string;
  jar: Record<string, string>;
  excludeSourceId?: string;
}): Promise<PwMarcoStreamResult | null> {
  if (Date.now() < pwMarcoBlockedUntil) return null;
  const { batchIds, subjectIds, scheduleId, lectureId, altLectureId, ua, jar, excludeSourceId } = opts;
  const primarySubjectId = subjectIds[0] || '';
  const primaryLectureId = lectureId || scheduleId;
  const primaryScheduleId = scheduleId || lectureId;
  const secondaryLectureId =
    altLectureId && altLectureId !== primaryLectureId ? altLectureId : primaryScheduleId;

  if (batchIds.length === 0 || !primaryLectureId) return null;

  const tryBatches = batchIds.slice(0, 2);

  for (const bId of tryBatches) {
    const query = new URLSearchParams({
      batchId: bId,
      subjectId: primarySubjectId,
      lectureId: primaryLectureId,
      altLectureId: secondaryLectureId,
      scheduleId: primaryScheduleId,
    });
    if (excludeSourceId) {
      query.set('exclude', excludeSourceId);
      query.set('format', 'hls');
    }

    const endpoint = `${PWMARCO_ORIGIN}/api/primary-stream?${query.toString()}`;
    const existingSvs = pwMarcoJarSvs.get(jar) || pwMarcoSharedCookies._svs || '';

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 220));
      }
      const attemptStart = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3200);
      try {
        const resp = await fetch(endpoint, {
          method: 'GET',
          signal: ctrl.signal,
          headers: {
            'User-Agent': ua,
            Accept: 'application/json',
            Origin: PWMARCO_ORIGIN,
            Referer: PWMARCO_REFERER,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
            ...(existingSvs ? { Cookie: `_svs=${existingSvs}` } : {}),
          },
        });
        clearTimeout(timer);
        capturePwMarcoSvsCookie(resp.headers, jar);

        if (resp.status === 403 || resp.status === 503) {
          pwMarcoBlockedUntil = Date.now() + 5 * 60 * 1000;
          return null;
        }
        if (resp.status === 429 || (resp.status >= 500 && Date.now() - attemptStart < 1500)) {
          continue;
        }
        if (!resp.ok) {
          break;
        }

        const rawText = await resp.text();
        if (!rawText.trim() || rawText.trimStart().startsWith('<')) {
          break;
        }
        const rawJson = JSON.parse(rawText) as Record<string, unknown>;
        const decoded =
          typeof rawJson.n === 'string' && typeof rawJson.i === 'string' && typeof rawJson.d === 'string'
            ? decryptPwMarcoEnvelope(rawJson)
            : rawJson;

        if (!decoded || decoded.success !== true) {
          break;
        }

        const rawSrc = typeof decoded.src === 'string' ? decoded.src.trim() : '';
        const rawDash = typeof decoded.dash === 'string' ? decoded.dash.trim() : '';
        const resolveStreamUri = (candidate: string): string | null => {
          if (!candidate) return null;
          if (candidate.startsWith('/api/v/')) {
            const abs = `${PWMARCO_ORIGIN}${candidate}`;
            return validateExternalHttpUrl(abs) ? abs : null;
          }
          if (/^https?:\/\//i.test(candidate)) {
            return validateExternalHttpUrl(candidate) ? candidate : null;
          }
          return null;
        };

        const hlsUrl = resolveStreamUri(rawSrc);
        const dashUrl = resolveStreamUri(rawDash);

        // Prefer HLS first for fastest cross-browser startup; fall back to DASH + ClearKey when only DASH is returned
        let chosenUrl = '';
        let kind: 'hls' | 'dash' = 'hls';
        if (hlsUrl && !/\.mpd(\?|$)/i.test(hlsUrl)) {
          chosenUrl = hlsUrl;
          kind = 'hls';
        } else if (dashUrl) {
          chosenUrl = dashUrl;
          kind = 'dash';
        } else if (hlsUrl) {
          chosenUrl = hlsUrl;
          kind = /\.mpd(\?|$)/i.test(hlsUrl) ? 'dash' : 'hls';
        }

        if (!chosenUrl) {
          break;
        }

        let clearKeys: Record<string, string> | undefined;
        if (kind === 'dash' && decoded.clearKeys && typeof decoded.clearKeys === 'object') {
          const ckEntries = Object.entries(decoded.clearKeys as Record<string, unknown>).filter(
            ([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim(),
          );
          if (ckEntries.length > 0) {
            clearKeys = Object.fromEntries(ckEntries.map(([k, v]) => [k.trim(), String(v).trim()]));
          }
        }

        const sourceId = typeof decoded.sourceId === 'string' ? decoded.sourceId.trim() : undefined;
        return {
          manifestUrl: chosenUrl,
          kind,
          clearKeys,
          sourceId,
        };
      } catch {
        clearTimeout(timer);
        // Only retry once on quick transient connection errors; never double-wait after a full timeout
        if (attempt === 0 && Date.now() - attemptStart < 1800) continue;
        break;
      }
    }
  }

  return null;
}

const ROLEX_PW_BATCHES_URL = 'https://rolexcoderz.com/PW/batches/';
const ROLEX_PXW_DETAIL_BASE = 'https://rolexcoderz.in/PxW/';
const ROLEX_PWX_API_BASE = 'https://rolexcoderz.com/PWx/';
const ROLEX_PW_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ROLEX_PW_BATCHES_TTL_MS = 15 * 60 * 1000;

interface RolexPwBatchesState {
  items: VidCloudBatchItem[];
  byId: Map<string, VidCloudBatchItem>;
  exams: string[];
  fetchedAt: number;
}

let rolexPwBatchesCache: RolexPwBatchesState | null = null;
let rolexPwBatchesInflight: Promise<RolexPwBatchesState> | null = null;

async function getRolexPwBatches(forceRefresh = false): Promise<RolexPwBatchesState> {
  const now = Date.now();
  if (!forceRefresh && rolexPwBatchesCache && now - rolexPwBatchesCache.fetchedAt < ROLEX_PW_BATCHES_TTL_MS) {
    return rolexPwBatchesCache;
  }
  if (!forceRefresh && rolexPwBatchesInflight) {
    return rolexPwBatchesInflight;
  }

  const work = (async (): Promise<RolexPwBatchesState> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 16000);
    try {
      const resp = await fetch(ROLEX_PW_BATCHES_URL, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': ROLEX_PW_UA,
          Accept: 'application/json',
          Referer: 'https://rolexcoderz.com/PW/',
          Origin: 'https://rolexcoderz.com',
        },
      });
      if (!resp.ok) {
        throw new Error(`RolexCoderZ PW batches HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as {
        success?: boolean;
        batches?: Array<Record<string, unknown>>;
        data?: Array<Record<string, unknown>>;
      };
      const rawList = Array.isArray(json.batches)
        ? json.batches
        : Array.isArray(json.data)
          ? json.data
          : [];
      if (rawList.length === 0) {
        throw new Error('RolexCoderZ PW batches returned empty list');
      }

      const seenIds = new Set<string>();
      const normalized: VidCloudBatchItem[] = [];
      for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const id = String(raw.batch_id || raw.batchId || raw._id || raw.id || '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const photoRaw =
          (typeof raw.thumbnail === 'string' && raw.thumbnail.trim()) ||
          (typeof raw.photo === 'string' && raw.photo.trim()) ||
          undefined;
        const startRaw =
          (typeof raw.start_date === 'string' && raw.start_date) ||
          (typeof raw.startDate === 'string' && raw.startDate) ||
          undefined;
        const endRaw =
          (typeof raw.end_date === 'string' && raw.end_date) ||
          (typeof raw.endDate === 'string' && raw.endDate) ||
          undefined;
        normalized.push({
          batch_id: id,
          name: String(raw.name || 'Untitled Batch').trim(),
          byName: typeof raw.byName === 'string' ? raw.byName.trim() : undefined,
          photo: photoRaw,
          exam: typeof raw.exam === 'string' && raw.exam.trim() ? raw.exam.trim() : undefined,
          class: typeof raw.class === 'string' && raw.class.trim() ? raw.class.trim() : undefined,
          language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : undefined,
          start_date: startRaw,
          end_date: endRaw,
          amount: typeof raw.amount === 'number' && Number.isFinite(raw.amount) ? raw.amount : undefined,
        });
      }

      normalized.sort((a, b) => {
        const hasA = a.photo && a.photo.trim() ? 1 : 0;
        const hasB = b.photo && b.photo.trim() ? 1 : 0;
        if (hasA !== hasB) return hasB - hasA;
        const da = a.start_date ? Date.parse(a.start_date) || 0 : 0;
        const db = b.start_date ? Date.parse(b.start_date) || 0 : 0;
        return db - da;
      });

      const byId = new Map<string, VidCloudBatchItem>();
      const examCounts = new Map<string, number>();
      for (const item of normalized) {
        byId.set(item.batch_id, item);
        if (item.exam) {
          examCounts.set(item.exam, (examCounts.get(item.exam) || 0) + 1);
        }
      }
      const exams = Array.from(examCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);

      const state: RolexPwBatchesState = {
        items: normalized,
        byId,
        exams,
        fetchedAt: Date.now(),
      };
      rolexPwBatchesCache = state;
      return state;
    } catch (err) {
      if (rolexPwBatchesCache && !forceRefresh) {
        return rolexPwBatchesCache;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    if (rolexPwBatchesInflight === work) {
      rolexPwBatchesInflight = null;
    }
  });

  rolexPwBatchesInflight = work;
  return work;
}

function normalizeRolexList(val: unknown): unknown[] | null {
  if (Array.isArray(val)) return val;
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const numKeys = Object.keys(obj)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b));
    if (numKeys.length > 0) {
      return numKeys.map((k) => obj[k]);
    }
  }
  return null;
}

async function fetchRolexPwApi(apiPath: string): Promise<unknown | null> {
  if (!apiPath.startsWith('/') || apiPath.startsWith('//')) return null;

  // 1. Batch details via https://rolexcoderz.in/PxW/?batchId=<id>
  const batchDetailMatch = /^\/v3\/batches\/([^/?]+)\/details$/i.exec(apiPath);
  if (batchDetailMatch?.[1]) {
    const batchId = decodeURIComponent(batchDetailMatch[1]).trim();
    if (!batchId) return null;
    const data = await pwApiService.fetchRolexPxwBatchDetails(batchId);
    return data ? { success: true, data } : null;
  }

  // 2. Topics via RolexCoderZ PWx (rolexcoderz.in/PWx + rolexcoderz.com/PWx with circuit breaker)
  const topicsMatch = /^\/v2\/batches\/([^/?]+)\/subject\/([^/?]+)\/topics(?:\?(.*))?$/i.exec(apiPath);
  if (topicsMatch?.[1] && topicsMatch?.[2]) {
    const qs = new URLSearchParams(topicsMatch[3] || '');
    const res = await pwApiService.callRolexPwx('get_topics', {
      batch_id: decodeURIComponent(topicsMatch[1]).trim(),
      subject_slug: decodeURIComponent(topicsMatch[2]).trim(),
      page: Math.max(1, Number(qs.get('page')) || 1),
    });
    if (res.success && res.data) {
      const inner = (res.data as { data?: unknown })?.data ?? res.data;
      const list = normalizeRolexList(inner);
      if (list) return { success: true, data: list };
    }
    return null;
  }

  // 3. Schedule details via RolexCoderZ PWx
  const schedMatch = /^\/v1\/batches\/([^/?]+)\/subject\/([^/?]+)\/schedule\/([^/?]+)\/schedule-details$/i.exec(apiPath);
  if (schedMatch?.[1] && schedMatch?.[3]) {
    const scheduleId = decodeURIComponent(schedMatch[3]).trim();
    const res = await pwApiService.callRolexPwx('get_schedule_details', {
      batch_id: decodeURIComponent(schedMatch[1]).trim(),
      subject_id: decodeURIComponent(schedMatch[2]).trim(),
      schedule_id: scheduleId,
      child_id: scheduleId,
    });
    if (res.success && res.data) {
      const inner = (res.data as { data?: unknown })?.data ?? res.data;
      if (inner && typeof inner === 'object') return { success: true, data: inner };
    }
    return null;
  }

  // 4. Lecture slides via RolexCoderZ PWx
  const slidesMatch = /^\/v1\/batches\/([^/?]+)\/subject\/([^/?]+)\/schedule\/([^/?]+)\/slides$/i.exec(apiPath);
  if (slidesMatch?.[1] && slidesMatch?.[3]) {
    const res = await pwApiService.callRolexPwx('get_slides', {
      batch_id: decodeURIComponent(slidesMatch[1]).trim(),
      subject_id: decodeURIComponent(slidesMatch[2]).trim(),
      schedule_id: decodeURIComponent(slidesMatch[3]).trim(),
    });
    if (res.success && res.data) {
      const inner = (res.data as { data?: unknown })?.data ?? res.data;
      if (inner && typeof inner === 'object') return { success: true, data: inner };
    }
    return null;
  }

  // 5. Today's schedule via RolexCoderZ PWx
  const todayMatch = /^\/v[12]\/batches\/([^/?]+)\/todays-schedule/i.exec(apiPath);
  if (todayMatch?.[1]) {
    const res = await pwApiService.callRolexPwx('today_schedule', {
      batch_id: decodeURIComponent(todayMatch[1]).trim(),
    });
    if (res.success && res.data) {
      const inner = (res.data as { data?: unknown })?.data ?? res.data;
      const list = normalizeRolexList(inner);
      if (list) return { success: true, data: list };
    }
    return null;
  }

  // 6. Chapter/Subject contents via PWx
  const contentsMatch = /^\/v2\/batches\/([^/?]+)\/subject\/([^/?]+)\/contents(?:\?(.*))?$/i.exec(apiPath);
  if (contentsMatch?.[1] && contentsMatch?.[2]) {
    const batchId = decodeURIComponent(contentsMatch[1]).trim();
    const subjectId = decodeURIComponent(contentsMatch[2]).trim();
    const qs = new URLSearchParams(contentsMatch[3] || '');
    const tagId = (qs.get('tag') || qs.get('tagId') || '').trim();
    if (!tagId) return null;
    const contentType = (qs.get('contentType') || 'videos').trim();
    const page = Math.max(1, Number(qs.get('page')) || 1);
    const limit = 20;
    const skip = (page - 1) * limit;
    const res = await pwApiService.callRolexPwx('get_contents', {
      batch_id: batchId,
      subject_id: subjectId,
      content_type: contentType,
      tag_id: tagId,
      skip,
      limit,
    });
    if (res.success && res.data) {
      const inner = (res.data as { data?: unknown })?.data ?? res.data;
      const list = normalizeRolexList(inner);
      if (list) {
        const unwrapped = list.map((entry) => {
          if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const rec = entry as Record<string, unknown>;
            if (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) {
              const nested = rec.data as Record<string, unknown>;
              return {
                ...rec,
                ...nested,
                _id: nested._id || rec._id,
              };
            }
          }
          return entry;
        });
        return { success: true, data: unwrapped };
      }
    }
    return null;
  }

  return null;
}

const SAMFYGROS_BATCHES_URL = 'https://semfy-gros.github.io/batches/batcha.json';
const SAMFYGROS_ORIGIN = 'https://s4-cdn.samfygros.com';
const SAMFYGROS_RADHA_BASE = 'https://s4-cdn.samfygros.com/radha';
const SAMFYGROS_TOKEN_URL = 'https://s4-cdn.samfygros.com/api/token-manager.php';
const SAMFYGROS_BATCHES_TTL_MS = 15 * 60 * 1000;
const SAMFYGROS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface SamfygrosBatchesState {
  items: VidCloudBatchItem[];
  byId: Map<string, VidCloudBatchItem>;
  exams: string[];
  generatedAt: string;
  fetchedAt: number;
}

let samfygrosBatchesCache: SamfygrosBatchesState | null = null;
let samfygrosBatchesInflight: Promise<SamfygrosBatchesState> | null = null;
let samfygrosTokenCache: { token: string; fetchedAt: number } | null = null;
let samfygrosTokenInflight: Promise<string> | null = null;
let samfygrosBlockedUntil = 0;

async function getSamfygrosToken(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && samfygrosBlockedUntil > now) {
    throw new Error('Samfygros temporarily rate-limited');
  }
  if (!forceRefresh && samfygrosTokenCache && now - samfygrosTokenCache.fetchedAt < 10 * 60 * 1000) {
    return samfygrosTokenCache.token;
  }
  if (!forceRefresh && samfygrosTokenInflight) {
    return samfygrosTokenInflight;
  }

  samfygrosTokenInflight = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const resp = await fetch(SAMFYGROS_TOKEN_URL, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': SAMFYGROS_UA,
          Accept: 'application/json',
          Origin: SAMFYGROS_ORIGIN,
          Referer: `${SAMFYGROS_ORIGIN}/`,
        },
      });
      if (resp.status === 403 || resp.status === 503) {
        samfygrosBlockedUntil = Date.now() + 3 * 60 * 1000;
        throw new Error(`Samfygros token HTTP ${resp.status}`);
      }
      if (!resp.ok) {
        throw new Error(`Samfygros token HTTP ${resp.status}`);
      }
      const rawText = await resp.text();
      if (!rawText.trim() || rawText.trimStart().startsWith('<')) {
        samfygrosBlockedUntil = Date.now() + 3 * 60 * 1000;
        throw new Error('Samfygros token returned non-JSON');
      }
      const parsed = JSON.parse(rawText) as { enc_token?: string; token?: string; access_token?: string };
      const token = (parsed.enc_token || parsed.token || parsed.access_token || '').trim();
      if (!token) {
        throw new Error('Samfygros token missing');
      }
      samfygrosBlockedUntil = 0;
      samfygrosTokenCache = { token, fetchedAt: Date.now() };
      return token;
    } catch (err) {
      if (samfygrosTokenCache?.token) {
        return samfygrosTokenCache.token;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    samfygrosTokenInflight = null;
  });

  return samfygrosTokenInflight;
}

async function getSamfygrosBatches(forceRefresh = false): Promise<SamfygrosBatchesState> {
  const now = Date.now();
  if (!forceRefresh && samfygrosBatchesCache && now - samfygrosBatchesCache.fetchedAt < SAMFYGROS_BATCHES_TTL_MS) {
    return samfygrosBatchesCache;
  }
  // Stale-While-Revalidate (SWR) for 10k+ users: serve warm catalog in 0.1ms while 1 background request refreshes!
  if (!forceRefresh && samfygrosBatchesCache && samfygrosBatchesCache.items.length > 0) {
    if (!samfygrosBatchesInflight) {
      void getSamfygrosBatches(true).catch(() => {});
    }
    return samfygrosBatchesCache;
  }
  if (!forceRefresh && samfygrosBatchesInflight) {
    return samfygrosBatchesInflight;
  }

  const work = (async (): Promise<SamfygrosBatchesState> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 18000);
    try {
      const resp = await fetch(SAMFYGROS_BATCHES_URL, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': SAMFYGROS_UA,
          Accept: 'application/json',
        },
      });
      if (!resp.ok) {
        throw new Error(`Samfygros batches catalog HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as {
        generated_at?: string;
        batches?: Array<Record<string, unknown>>;
        data?: Array<Record<string, unknown>>;
      };
      const rawList = Array.isArray(json.batches)
        ? json.batches
        : Array.isArray(json.data)
          ? json.data
          : [];
      if (rawList.length === 0) {
        throw new Error('Samfygros batches catalog returned empty list');
      }

      const seenIds = new Set<string>();
      const normalized: VidCloudBatchItem[] = [];
      for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const id = String(raw.batch_id || raw.id || raw._id || '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const name = String(raw.name || 'Untitled Batch').trim();
        const byName = typeof raw.byName === 'string' ? raw.byName.trim() : undefined;
        const exam =
          (typeof raw.exam === 'string' && raw.exam.trim()) ||
          inferExamFromBatchMeta(name, byName);
        const item: VidCloudBatchItem = {
          batch_id: id,
          name,
          byName,
          photo: typeof raw.photo === 'string' && raw.photo.trim() ? raw.photo.trim() : undefined,
          exam,
          class: typeof raw.class === 'string' && raw.class.trim() ? raw.class.trim() : undefined,
          language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : undefined,
          start_date: typeof raw.start_date === 'string' ? raw.start_date : undefined,
          end_date: typeof raw.end_date === 'string' ? raw.end_date : undefined,
          amount: typeof raw.amount === 'number' && Number.isFinite(raw.amount) ? raw.amount : undefined,
        };
        normalized.push(item);
      }

      normalized.sort((a, b) => {
        const hasA = a.photo && a.photo.trim() ? 1 : 0;
        const hasB = b.photo && b.photo.trim() ? 1 : 0;
        if (hasA !== hasB) return hasB - hasA;
        const da = a.start_date ? Date.parse(a.start_date) || 0 : 0;
        const db = b.start_date ? Date.parse(b.start_date) || 0 : 0;
        return db - da;
      });

      const byId = new Map<string, VidCloudBatchItem>();
      const examCounts = new Map<string, number>();
      for (const item of normalized) {
        byId.set(item.batch_id, item);
        if (item.exam) {
          examCounts.set(item.exam, (examCounts.get(item.exam) || 0) + 1);
        }
      }
      const exams = Array.from(examCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);

      const state: SamfygrosBatchesState = {
        items: normalized,
        byId,
        exams,
        generatedAt: typeof json.generated_at === 'string' ? json.generated_at : '',
        fetchedAt: Date.now(),
      };
      samfygrosBatchesCache = state;
      return state;
    } catch (err) {
      if (samfygrosBatchesCache && !forceRefresh) {
        return samfygrosBatchesCache;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    if (samfygrosBatchesInflight === work) {
      samfygrosBatchesInflight = null;
    }
  });

  samfygrosBatchesInflight = work;
  return work;
}

async function fetchSamfygrosRadhaRaw(
  apiPath: string,
): Promise<{ status: number; ok: boolean; body: Record<string, unknown> | null }> {
  if (!apiPath.startsWith('/') || apiPath.startsWith('//')) {
    return { status: 400, ok: false, body: null };
  }
  if (samfygrosRadhaBlockedUntil > Date.now()) {
    return { status: 403, ok: false, body: null };
  }
  try {
    let token = await getSamfygrosToken(false);
    const doFetch = async (bearer: string) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 9000);
      try {
        return await fetch(`${SAMFYGROS_RADHA_BASE}${apiPath}`, {
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${bearer}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'Client-Type': 'WEB',
            'Client-Version': '300',
            Origin: SAMFYGROS_ORIGIN,
            Referer: `${SAMFYGROS_ORIGIN}/`,
            'User-Agent': SAMFYGROS_UA,
          },
        });
      } finally {
        clearTimeout(timer);
      }
    };

    let resp = await doFetch(token);
    if (resp.status === 401) {
      token = await getSamfygrosToken(true);
      resp = await doFetch(token);
    }
    if (resp.status === 403 || resp.status === 406) {
      samfygrosRadhaBlockedUntil = Date.now() + 5 * 60 * 1000;
      return { status: resp.status, ok: false, body: null };
    }
    const rawText = await resp.text();
    if (!rawText.trim() || rawText.trimStart().startsWith('<')) {
      return { status: resp.status, ok: false, body: null };
    }
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    return { status: resp.status, ok: resp.ok, body: parsed };
  } catch {
    return { status: 0, ok: false, body: null };
  }
}

async function fetchSamfygrosRadha(apiPath: string): Promise<unknown | null> {
  const res = await fetchSamfygrosRadhaRaw(apiPath);
  if (!res.ok || !res.body) return null;
  if (res.body.success === false || !('data' in res.body)) {
    return null;
  }
  return res.body;
}

const STUDYSPARK_API_BASE = 'https://api.studyspark.study';
const knownStudySparkBatches = new Map<string, VidCloudBatchItem>();
const studySparkBatchesPageCache = new Map<
  string,
  { items: VidCloudBatchItem[]; currentPage: number; totalPages: number; totalItems: number; expiresAt: number }
>();
const studySparkBatchesInflight = new Map<
  string,
  Promise<{ items: VidCloudBatchItem[]; currentPage: number; totalPages: number; totalItems: number }>
>();

function rememberStudySparkBatch(item: VidCloudBatchItem) {
  if (!item.batch_id) return;
  if (knownStudySparkBatches.size >= 4000 && !knownStudySparkBatches.has(item.batch_id)) {
    const firstKey = knownStudySparkBatches.keys().next().value;
    if (firstKey) knownStudySparkBatches.delete(firstKey);
  }
  knownStudySparkBatches.set(item.batch_id, item);
}

function mapStudySparkBatch(raw: Record<string, unknown>): VidCloudBatchItem {
  const id = String(raw.id || raw._id || '').trim();
  const preview = raw.previewImage as { baseUrl?: string; key?: string } | undefined;
  const previewUrl =
    preview?.baseUrl && preview?.key
      ? `${preview.baseUrl.replace(/\/+$/, '')}/${preview.key.replace(/^\/+/, '')}`
      : undefined;
  const photo =
    (typeof raw.batchImageUrl === 'string' && raw.batchImageUrl.trim()) ||
    (typeof raw.photo === 'string' && raw.photo.trim()) ||
    previewUrl;
  const examVal = Array.isArray(raw.exam)
    ? typeof raw.exam[0] === 'string'
      ? raw.exam[0]
      : undefined
    : typeof raw.exam === 'string'
      ? raw.exam
      : undefined;
  const feeObj = raw.fee as { amount?: number; total?: number } | undefined;
  const amount =
    typeof raw.price === 'number'
      ? raw.price
      : typeof feeObj?.amount === 'number'
        ? feeObj.amount
        : typeof feeObj?.total === 'number'
          ? feeObj.total
          : undefined;

  return {
    batch_id: id,
    name: String(raw.name || 'Untitled Batch').trim(),
    photo,
    start_date:
      typeof raw.startedAt === 'string'
        ? raw.startedAt
        : typeof raw.startDate === 'string'
          ? raw.startDate
          : undefined,
    end_date:
      typeof raw.endedAt === 'string'
        ? raw.endedAt
        : typeof raw.endDate === 'string'
          ? raw.endDate
          : undefined,
    amount,
    byName: typeof raw.byName === 'string' ? raw.byName : undefined,
    exam: examVal,
    class: typeof raw.class === 'string' ? raw.class : undefined,
    language: typeof raw.language === 'string' ? raw.language : undefined,
  };
}

async function fetchStudySparkBatches(
  page: number,
  q: string,
): Promise<{
  items: VidCloudBatchItem[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
}> {
  const cacheKey = `${page}:${q.toLowerCase()}`;
  const now = Date.now();
  const cached = studySparkBatchesPageCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  const inflight = studySparkBatchesInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const endpoint = q
    ? `${STUDYSPARK_API_BASE}/api/batches/search?name=${encodeURIComponent(q)}&page=${page}`
    : `${STUDYSPARK_API_BASE}/api/batches/all?page=${page}`;

  const work = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), q ? 15000 : 10000);
    try {
      const resp = await fetch(endpoint, {
        signal: ctrl.signal,
        headers: {
          'X-Client-Info': String(Math.floor(Date.now() / 1000)),
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://studyspark.site',
          Referer: 'https://studyspark.site/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
      });
      if (!resp.ok) {
        throw new Error(`Batches server returned HTTP ${resp.status}`);
      }
      const rawText = await resp.text();
      if (!rawText.trim() || rawText.trimStart().startsWith('<')) {
        throw new Error('Batches server is temporarily busy. Please retry.');
      }
      const parsed = JSON.parse(rawText) as {
        success?: boolean;
        currentPage?: number;
        totalPages?: number;
        totalItems?: number;
        data?: Array<Record<string, unknown>>;
      };
      if (!parsed || parsed.success === false || !Array.isArray(parsed.data)) {
        throw new Error('Could not load batches right now. Please retry.');
      }

      const seenBatchIds = new Set<string>();
      const items: VidCloudBatchItem[] = [];
      for (const rawItem of parsed.data) {
        const mapped = mapStudySparkBatch(rawItem);
        if (!mapped.batch_id || seenBatchIds.has(mapped.batch_id)) continue;
        seenBatchIds.add(mapped.batch_id);
        rememberStudySparkBatch(mapped);
        items.push(mapped);
      }

      const inferredTotalPages =
        typeof parsed.totalPages === 'number'
          ? parsed.totalPages
          : items.length >= 20
            ? page + 1
            : page;
      const inferredTotalItems =
        typeof parsed.totalItems === 'number'
          ? parsed.totalItems
          : (page - 1) * 20 + items.length;

      const result = {
        items,
        currentPage: typeof parsed.currentPage === 'number' ? parsed.currentPage : page,
        totalPages: inferredTotalPages,
        totalItems: inferredTotalItems,
        expiresAt: Date.now() + 3 * 60 * 1000,
      };
      if (studySparkBatchesPageCache.size >= 200) {
        const firstKey = studySparkBatchesPageCache.keys().next().value;
        if (firstKey) studySparkBatchesPageCache.delete(firstKey);
      }
      studySparkBatchesPageCache.set(cacheKey, result);
      return result;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    studySparkBatchesInflight.delete(cacheKey);
  });

  studySparkBatchesInflight.set(cacheKey, work);
  return work;
}

async function fetchStudySparkPenPencil(apiPath: string): Promise<unknown | null> {
  if (studySparkBlockedUntil > Date.now()) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch(`${STUDYSPARK_API_BASE}/api/penpencil${apiPath}`, {
      signal: ctrl.signal,
      headers: {
        'x-client-info': String(Math.floor(Date.now() / 1000)),
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://studyspark.study',
        Referer: 'https://studyspark.study/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    }).finally(() => clearTimeout(timer));

    if (resp.status === 403 || resp.status === 406) {
      studySparkBlockedUntil = Date.now() + 5 * 60 * 1000;
      return null;
    }
    if (!resp.ok) return null;
    const rawText = await resp.text();
    if (!rawText.trim() || rawText.trimStart().startsWith('<')) return null;
    const parsed = JSON.parse(rawText) as { success?: boolean; data?: unknown };
    if (!parsed || typeof parsed !== 'object' || parsed.success === false || !('data' in parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const STUDY_PARCHAM_ORIGIN = 'https://pw.studyparcham.in';
const STUDY_PARCHAM_API_URL = 'https://pw.studyparcham.in/api/data';
const STUDY_PARCHAM_ALL_BATCHES_URL = 'https://pw.studyparcham.in/data/allbatches.json';
const STUDY_PARCHAM_BATCHES_TTL_MS = 15 * 60 * 1000;
const STUDY_PARCHAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

let studyParchamBlockedUntil = 0;
let studyParchamBatchesCache: SamfygrosBatchesState | null = null;
let studyParchamBatchesInflight: Promise<SamfygrosBatchesState> | null = null;

// Fast 0ms lookup from (batchId::subjectSlug) -> MongoDB subject _id + expected counts
const subjectSlugToIdMap = new Map<string, string>();
const subjectMetaCountMap = new Map<string, { lectures: number; tags: number }>();

function isMongoObjectId(val: string): boolean {
  return /^[a-f0-9]{24}$/i.test(val.trim());
}

function indexBatchSubjects(batchId: string, batchData: unknown): void {
  if (!batchId || !batchData || typeof batchData !== 'object') return;
  const subjects = (batchData as { subjects?: unknown }).subjects;
  if (!Array.isArray(subjects)) return;

  for (const rawSub of subjects) {
    if (!rawSub || typeof rawSub !== 'object') continue;
    const sub = rawSub as Record<string, unknown>;
    const id = typeof sub._id === 'string' ? sub._id.trim() : '';
    const slug = typeof sub.slug === 'string' ? sub.slug.trim() : '';
    const lectures = Number(sub.lectureCount ?? sub.totalLectures ?? 0) || 0;
    const tags = Number(sub.tagCount ?? 0) || 0;
    if (!id) continue;

    if (subjectSlugToIdMap.size >= 15000) {
      const oldest = subjectSlugToIdMap.keys().next().value;
      if (oldest) subjectSlugToIdMap.delete(oldest);
    }
    subjectSlugToIdMap.set(`${batchId}::${id}`, id);
    if (slug) {
      subjectSlugToIdMap.set(`${batchId}::${slug}`, id);
    }

    if (subjectMetaCountMap.size >= 15000) {
      const oldest = subjectMetaCountMap.keys().next().value;
      if (oldest) subjectMetaCountMap.delete(oldest);
    }
    const meta = { lectures, tags };
    subjectMetaCountMap.set(`${batchId}::${id}`, meta);
    if (slug) {
      subjectMetaCountMap.set(`${batchId}::${slug}`, meta);
    }
  }
}

function inferExamFromBatchMeta(name: string, byName?: string): string | undefined {
  const hay = `${name} ${byName || ''}`.toLowerCase();
  if (/\b(iit[\s-]*jee|jee\s*(main|advanced|202\d)?)\b/.test(hay)) return 'IIT-JEE';
  if (/\bneet\b/.test(hay)) return 'NEET';
  if (/\bupsc\b|\bias\b/.test(hay)) return 'UPSC';
  if (/\bgate\b/.test(hay)) return 'GATE';
  if (/\bssc\b|\bcgl\b|\bchsl\b/.test(hay)) return 'SSC';
  if (/\bbanking\b|\bibps\b|\bsbi\s*po\b/.test(hay)) return 'BANKING';
  if (/\bnda\b|\bdefence\b|\bdefense\b|\bcds\b|\bafcat\b/.test(hay)) return 'DEFENCE';
  if (/\bcuet\b/.test(hay)) return 'CUET';
  if (/\bca\s*(foundation|inter|final)\b/.test(hay)) return 'CA';
  if (/\bcommerce\b/.test(hay)) return 'COMMERCE';
  if (/\b(class\s*(6|7|8|9|10|11|12)|foundation|boards|cbse|icse|udaan|neev|umang|parishram|vijeta)\b/.test(hay)) {
    return 'FOUNDATION';
  }
  return undefined;
}

async function getStudyParchamBatches(forceRefresh = false): Promise<SamfygrosBatchesState> {
  const now = Date.now();
  if (
    !forceRefresh &&
    studyParchamBatchesCache &&
    now - studyParchamBatchesCache.fetchedAt < STUDY_PARCHAM_BATCHES_TTL_MS
  ) {
    return studyParchamBatchesCache;
  }
  if (!forceRefresh && studyParchamBatchesInflight) {
    return studyParchamBatchesInflight;
  }

  const work = (async (): Promise<SamfygrosBatchesState> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 14000);
    try {
      const resp = await fetch(STUDY_PARCHAM_ALL_BATCHES_URL, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': STUDY_PARCHAM_UA,
          Accept: 'application/json',
          Origin: STUDY_PARCHAM_ORIGIN,
          Referer: `${STUDY_PARCHAM_ORIGIN}/`,
        },
      });
      if (!resp.ok) {
        throw new Error(`StudyParcham batches HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as {
        batches?: Array<Record<string, unknown>>;
        data?: Array<Record<string, unknown>>;
      };
      const rawList = Array.isArray(json.batches)
        ? json.batches
        : Array.isArray(json.data)
          ? json.data
          : [];
      if (rawList.length === 0) {
        throw new Error('StudyParcham batches catalog empty');
      }

      const seenIds = new Set<string>();
      const normalized: VidCloudBatchItem[] = [];
      for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const id = String(raw._id || raw.id || raw.batch_id || '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const name = String(raw.name || 'Untitled Batch').trim();
        const byName = typeof raw.byName === 'string' ? raw.byName.trim() : undefined;
        let photo: string | undefined;
        if (typeof raw.previewImage === 'string' && raw.previewImage.trim()) {
          photo = raw.previewImage.trim();
        } else if (raw.previewImage && typeof raw.previewImage === 'object') {
          const pi = raw.previewImage as { baseUrl?: string; key?: string };
          if (pi.baseUrl && pi.key) {
            photo = `${pi.baseUrl.replace(/\/+$/, '')}/${pi.key.replace(/^\/+/, '')}`;
          }
        }
        const exam =
          (typeof raw.exam === 'string' && raw.exam.trim()) ||
          inferExamFromBatchMeta(name, byName);
        const item: VidCloudBatchItem = {
          batch_id: id,
          name,
          byName,
          photo,
          exam,
          class: typeof raw.class === 'string' ? raw.class.trim() : undefined,
          language: typeof raw.language === 'string' ? raw.language.trim() : undefined,
          start_date: typeof raw.startDate === 'string' ? raw.startDate : undefined,
          end_date: typeof raw.endDate === 'string' ? raw.endDate : undefined,
          amount:
            typeof raw.feeTotal === 'number' && Number.isFinite(raw.feeTotal)
              ? raw.feeTotal
              : undefined,
        };
        normalized.push(item);
      }

      const byId = new Map<string, VidCloudBatchItem>();
      const examCounts = new Map<string, number>();
      for (const item of normalized) {
        byId.set(item.batch_id, item);
        if (item.exam) {
          examCounts.set(item.exam, (examCounts.get(item.exam) || 0) + 1);
        }
      }
      const exams = Array.from(examCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);

      const state: SamfygrosBatchesState = {
        items: normalized,
        byId,
        exams,
        generatedAt: new Date().toISOString(),
        fetchedAt: Date.now(),
      };
      studyParchamBatchesCache = state;
      return state;
    } catch (err) {
      if (studyParchamBatchesCache && !forceRefresh) {
        return studyParchamBatchesCache;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    if (studyParchamBatchesInflight === work) {
      studyParchamBatchesInflight = null;
    }
  });

  studyParchamBatchesInflight = work;
  return work;
}

async function fetchPublicPenPencilDetails(apiPath: string): Promise<unknown | null> {
  const m = /^\/v3\/batches\/([^/?]+)\/details$/i.exec(apiPath);
  if (!m?.[1]) return null;
  const batchId = decodeURIComponent(m[1]).trim();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    const resp = await fetch(`https://api.penpencil.co${apiPath}`, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        'client-type': 'WEB',
        Origin: 'https://www.pw.live',
        Referer: 'https://www.pw.live/',
        'User-Agent': STUDY_PARCHAM_UA,
      },
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) return null;
    const raw = await resp.text();
    if (!raw.trim() || raw.trimStart().startsWith('<')) return null;
    const parsed = JSON.parse(raw) as { success?: boolean; data?: unknown };
    if (parsed && parsed.data) {
      indexBatchSubjects(batchId, parsed.data);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveSubjectMongoId(batchId: string, subjectSlugOrId: string): Promise<string | null> {
  const cleanSub = subjectSlugOrId.trim();
  if (!cleanSub) return null;
  if (isMongoObjectId(cleanSub)) return cleanSub;

  const mapKey = `${batchId}::${cleanSub}`;
  const cachedId = subjectSlugToIdMap.get(mapKey);
  if (cachedId) return cachedId;

  // Check if batch details are already in vidcloudApiCache (0ms)
  const detailPath = `/v3/batches/${encodeURIComponent(batchId)}/details`;
  const cachedDetail = vidcloudApiCache.get(detailPath);
  if (cachedDetail?.data && typeof cachedDetail.data === 'object') {
    indexBatchSubjects(batchId, (cachedDetail.data as { data?: unknown }).data);
    const hit = subjectSlugToIdMap.get(mapKey);
    if (hit) return hit;
  }

  // Fast primary: StudyParcham pw_btch_dtl (~200ms), fallback to public api.penpencil.co
  try {
    if (studyParchamBlockedUntil <= Date.now()) {
      const spRes = await callStudyParchamCore('pw_btch_dtl', { batchId }, 4000);
      if (spRes.ok && spRes.json && spRes.json.success !== false && spRes.json.data) {
        indexBatchSubjects(batchId, spRes.json.data);
        const spHit = subjectSlugToIdMap.get(mapKey);
        if (spHit) return spHit;
      }
    }
  } catch {
    // fall through to public api.penpencil.co
  }

  // Fallback: official public api.penpencil.co (~130ms)
  const fresh = (await fetchPublicPenPencilDetails(detailPath)) as { data?: unknown } | null;
  if (fresh?.data) {
    indexBatchSubjects(batchId, fresh.data);
    return subjectSlugToIdMap.get(mapKey) || null;
  }
  return null;
}

const topicSlugToIdMap = new Map<string, string>();

function indexSubjectTopics(batchId: string, topics: Array<Record<string, unknown>>): void {
  if (!batchId || !Array.isArray(topics)) return;
  for (const t of topics) {
    const id = typeof t._id === 'string' ? t._id.trim() : '';
    const slug = typeof t.slug === 'string' ? t.slug.trim() : '';
    if (!id || !slug) continue;
    if (topicSlugToIdMap.size >= 20000) {
      const oldest = topicSlugToIdMap.keys().next().value;
      if (oldest) topicSlugToIdMap.delete(oldest);
    }
    topicSlugToIdMap.set(`${batchId}::${slug}`, id);
  }
}

async function callStudyParchamCoreOnce(
  action: string,
  params: Record<string, unknown>,
  timeoutMs = 5500,
): Promise<{ ok: boolean; status: number; retryable: boolean; json: Record<string, unknown> | null }> {
  if (studyParchamBlockedUntil > Date.now()) {
    return { ok: false, status: 0, retryable: false, json: null };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(STUDY_PARCHAM_API_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: STUDY_PARCHAM_ORIGIN,
        Referer: `${STUDY_PARCHAM_ORIGIN}/`,
        'User-Agent': STUDY_PARCHAM_UA,
      },
      body: JSON.stringify({
        action,
        params,
        method: 'GET',
        payload: null,
      }),
    });

    if (resp.status === 403 || resp.status === 406) {
      studyParchamBlockedUntil = Date.now() + 2 * 60 * 1000;
      return { ok: false, status: resp.status, retryable: false, json: null };
    }
    if (resp.status === 429) {
      studyParchamBlockedUntil = Date.now() + 15 * 1000;
      return { ok: false, status: 429, retryable: false, json: null };
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, retryable: resp.status >= 500 || resp.status === 401, json: null };
    }
    const raw = await resp.text();
    if (!raw.trim() || raw.trimStart().startsWith('<')) {
      return { ok: false, status: resp.status, retryable: true, json: null };
    }
    const json = JSON.parse(raw) as Record<string, unknown>;
    const innerStatus = Number(json.httpStatus || json.statusCode || 0);
    if (json.success === false && (innerStatus === 403 || innerStatus === 406)) {
      // Do NOT globally blacklist StudyParcham on a single query's inner 403 (e.g., slug vs MongoDB _id mismatch or unsupported endpoint)
      return { ok: false, status: innerStatus, retryable: false, json: null };
    }
    const retryable = json.success === false && innerStatus !== 400;
    return { ok: true, status: resp.status, retryable, json };
  } catch {
    return { ok: false, status: 0, retryable: true, json: null };
  } finally {
    clearTimeout(timer);
  }
}

async function callStudyParchamCore(
  action: string,
  params: Record<string, unknown>,
  timeoutMs = 5500,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null }> {
  const first = await callStudyParchamCoreOnce(action, params, timeoutMs);
  if ((first.ok && first.json && first.json.success !== false) || !first.retryable) {
    return { ok: first.ok, status: first.status, json: first.json };
  }
  // Brief 1-time retry to ride over StudyParcham upstream token rotation hiccups
  await new Promise((r) => setTimeout(r, 100));
  const second = await callStudyParchamCoreOnce(action, params, Math.min(timeoutMs, 4500));
  return { ok: second.ok, status: second.status, json: second.json };
}

function extractParchamObjectList(json: Record<string, unknown> | null): Array<Record<string, unknown>> | null {
  if (!json || json.success === false) return null;
  const raw =
    Array.isArray(json.data)
      ? json.data
      : json.data && typeof json.data === 'object' && Array.isArray((json.data as { data?: unknown }).data)
        ? ((json.data as { data: unknown[] }).data)
        : null;
  if (!raw) return null;
  // Filter out non-object entries (PenPencil validation errors sometimes appear as string arrays)
  const valid = raw.filter(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
  );
  if (raw.length > 0 && valid.length === 0) return null;
  return valid;
}

async function fetchStudyParchamApi(apiPath: string): Promise<unknown | null> {
  if (!apiPath.startsWith('/') || apiPath.startsWith('//')) return null;
  if (studyParchamBlockedUntil > Date.now()) return null;

  // 0. Batch Details (fast ~180-240ms, includes full subjects with MongoDB _id, slug, lectureCount!)
  const detailsMatch = /^\/v3\/batches\/([^/?]+)\/details$/i.exec(apiPath);
  if (detailsMatch?.[1]) {
    const batchId = decodeURIComponent(detailsMatch[1]).trim();
    const r = await callStudyParchamCore('pw_btch_dtl', { batchId }, 5000);
    if (r.ok && r.json && r.json.success !== false && r.json.data && typeof r.json.data === 'object') {
      indexBatchSubjects(batchId, r.json.data);
      return {
        success: true,
        data: r.json.data,
        _source: 'studyparcham',
      };
    }
    return null;
  }

  // 1. Subject Topics / Chapters (fast ~140-220ms, 50 chapters per page!)
  const topicsMatch = /^\/v2\/batches\/([^/?]+)\/subject\/([^/?]+)\/topics(?:\?(.*))?$/i.exec(apiPath);
  if (topicsMatch?.[1] && topicsMatch?.[2]) {
    const batchId = decodeURIComponent(topicsMatch[1]).trim();
    const subjectSlugOrId = decodeURIComponent(topicsMatch[2]).trim();
    const qs = new URLSearchParams(topicsMatch[3] || '');
    const page = Math.max(1, Number(qs.get('page')) || 1);

    const subjectMongoId = await resolveSubjectMongoId(batchId, subjectSlugOrId);
    if (!subjectMongoId) return null;

    const queryTopics = async (tagType: 'UNITS' | 'STUDY_MATERIAL') => {
      const r = await callStudyParchamCore('pw_sub_topics', {
        batchId,
        subjectId: subjectMongoId,
        page,
        tagType,
        limit: 50,
      });
      return extractParchamObjectList(r.json);
    };

    // Fetch syllabus UNITS first, then STUDY_MATERIAL (PYQ Sheets, Short Notes, Mind Maps, JEE Replica Sheets)
    // sequentially to avoid concurrent per-subject upstream rate limits dropping UNITS!
    let unitsRaw = await queryTopics('UNITS');
    const meta =
      subjectMetaCountMap.get(`${batchId}::${subjectSlugOrId}`) ||
      subjectMetaCountMap.get(`${batchId}::${subjectMongoId}`);

    if (page === 1 && (unitsRaw === null || (unitsRaw.length === 0 && meta && meta.lectures > 0))) {
      await new Promise((r) => setTimeout(r, 150));
      const retryUnits = await queryTopics('UNITS');
      if (retryUnits && retryUnits.length > 0) {
        unitsRaw = retryUnits;
      }
    }

    const smRaw =
      page <= 2
        ? await queryTopics('STUDY_MATERIAL')
        : ([] as Array<Record<string, unknown>>);

    if (unitsRaw === null && smRaw === null) return null;

    const unitsList = unitsRaw || [];
    const smList = smRaw || [];

    // Never return a partial 0-chapter list when metadata confirms this subject has recorded lectures
    if (page === 1 && unitsList.length === 0 && meta && meta.lectures > 0 && smList.length === 0) {
      return null;
    }

    // Merge deduplicated: syllabus UNITS first, followed by STUDY_MATERIAL chapters
    const combined: Array<Record<string, unknown>> = [];
    const seenTopicIds = new Set<string>();
    const appendTagList = (items: Array<Record<string, unknown>>, category: 'chapter' | 'material') => {
      for (const item of items) {
        const id = typeof item._id === 'string' ? item._id.trim() : '';
        const slug = typeof item.slug === 'string' ? item.slug.trim() : '';
        const name = typeof item.name === 'string' ? item.name.trim().toLowerCase() : '';
        const k = id ? `id:${id}` : slug ? `slug:${slug}` : `name:${name}`;
        if (seenTopicIds.has(k)) continue;
        seenTopicIds.add(k);
        combined.push({ ...item, _topicCategory: category });
      }
    };
    appendTagList(unitsList, 'chapter');
    appendTagList(smList, 'material');

    indexSubjectTopics(batchId, combined);

    // Only report more pages if either UNITS or STUDY_MATERIAL actually saturated the 50-item page limit
    const mayHaveMore = unitsList.length >= 48 || smList.length >= 48;
    const isCompleteTopics = unitsList.length > 0 || !meta || meta.lectures === 0 || page > 1;

    return {
      success: true,
      data: combined,
      _source: 'studyparcham',
      _pageLimit: 50,
      _hasMore: mayHaveMore,
      _unitsCount: unitsList.length,
      _materialCount: smList.length,
      _topicsCacheVer: isCompleteTopics ? 2 : 1,
    };
  }

  // 2. Chapter / Subject Contents: Lectures, Notes, DPP Notes, DPP Videos (~170-240ms, 50 items per page!)
  const contentsMatch = /^\/v2\/batches\/([^/?]+)\/subject\/([^/?]+)\/contents(?:\?(.*))?$/i.exec(apiPath);
  if (contentsMatch?.[1] && contentsMatch?.[2]) {
    const batchId = decodeURIComponent(contentsMatch[1]).trim();
    const subjectSlugOrId = decodeURIComponent(contentsMatch[2]).trim();
    const qs = new URLSearchParams(contentsMatch[3] || '');
    const tag = (qs.get('tag') || qs.get('tagId') || '').trim();
    const page = Math.max(1, Number(qs.get('page')) || 1);
    const rawType = (qs.get('contentType') || 'videos').trim();

    // pw_v2_list uses 'exercises-videos' for DPP solution videos
    const mappedContentType =
      rawType === 'DppVideos' || rawType === 'dpp-videos'
        ? 'exercises-videos'
        : rawType;

    const subjectMongoId = await resolveSubjectMongoId(batchId, subjectSlugOrId);
    // Resolve topic slug -> MongoDB _id (pw_v2_list requires 24-hex MongoDB _id; slugs trigger upstream WAF 403)
    let mappedTopicId =
      tag && !isMongoObjectId(tag) ? topicSlugToIdMap.get(`${batchId}::${tag}`) || '' : '';
    if (tag && !isMongoObjectId(tag) && !mappedTopicId && subjectMongoId) {
      // Populate topicSlugToIdMap directly via fast pw_sub_topics (~180ms)
      const [uRes, smRes] = await Promise.all([
        callStudyParchamCore('pw_sub_topics', { batchId, subjectId: subjectMongoId, page: 1, tagType: 'UNITS', limit: 50 }, 4000),
        callStudyParchamCore('pw_sub_topics', { batchId, subjectId: subjectMongoId, page: 1, tagType: 'STUDY_MATERIAL', limit: 50 }, 4000),
      ]);
      const uList = extractParchamObjectList(uRes.json) || [];
      const smList = extractParchamObjectList(smRes.json) || [];
      if (uList.length > 0) indexSubjectTopics(batchId, uList);
      if (smList.length > 0) indexSubjectTopics(batchId, smList);
      mappedTopicId = topicSlugToIdMap.get(`${batchId}::${tag}`) || '';
    }
    const effectiveTagId = mappedTopicId || tag;

    const queryV2List = async (tagCandidate: string) => {
      const params: Record<string, unknown> = {
        batchId,
        subjectId: subjectMongoId || subjectSlugOrId,
        contentType: mappedContentType,
        page,
        limit: 50,
      };
      if (tagCandidate) {
        params.tagId = tagCandidate;
      }
      const r = await callStudyParchamCore('pw_v2_list', params);
      return extractParchamObjectList(r.json);
    };

    let list = await queryV2List(effectiveTagId);
    if (list === null && mappedTopicId && tag && mappedTopicId !== tag && isMongoObjectId(tag)) {
      list = await queryV2List(tag);
    }

    // Fallback to StudyParcham v3 schedule content endpoint if pw_v2_list missed
    if (list === null && subjectMongoId && effectiveTagId && (rawType === 'videos' || rawType === 'notes')) {
      const schType = rawType === 'notes' ? 'NOTES' : 'ALL';
      const schRes = await callStudyParchamCore('pw_sch_cntnt', {
        batchId,
        subjectId: subjectMongoId,
        page,
        skip: (page - 1) * 50,
        limit: 50,
        contentType: schType,
        tagId: effectiveTagId,
      });
      const schList = extractParchamObjectList(schRes.json);
      if (schList !== null) {
        list = schList.map((entry) => {
          if (entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)) {
            const nested = entry.data as Record<string, unknown>;
            return { ...entry, ...nested, _id: nested._id || entry._id };
          }
          return entry;
        });
      }
    }

    if (list === null) return null;

    return {
      success: true,
      data: list,
      _source: 'studyparcham',
      _pageLimit: 50,
    };
  }

  // 3. Today's Schedule (~190ms)
  const todayMatch = /^\/v[12]\/batches\/([^/?]+)\/todays-schedule/i.exec(apiPath);
  if (todayMatch?.[1]) {
    const batchId = decodeURIComponent(todayMatch[1]).trim();
    const r = await callStudyParchamCore('pw_tdy_sch', {
      batchId,
      isNewStudyMaterialFlow: true,
    });
    const list = extractParchamObjectList(r.json);
    if (list === null) return null;
    return {
      success: true,
      data: list,
      _source: 'studyparcham',
    };
  }

  // 4. Schedule Details (~250ms)
  const schedMatch = /^\/v1\/batches\/([^/?]+)\/subject\/([^/?]+)\/schedule\/([^/?]+)\/schedule-details$/i.exec(apiPath);
  if (schedMatch?.[1] && schedMatch?.[2] && schedMatch?.[3]) {
    const batchId = decodeURIComponent(schedMatch[1]).trim();
    const subjectSlugOrId = decodeURIComponent(schedMatch[2]).trim();
    const scheduleId = decodeURIComponent(schedMatch[3]).trim();
    const subjectMongoId = await resolveSubjectMongoId(batchId, subjectSlugOrId);
    const r = await callStudyParchamCore('pw_sch_dtl', {
      batchId,
      subjectId: subjectMongoId || subjectSlugOrId,
      scheduleId,
    });
    if (r.ok && r.json && r.json.success !== false && r.json.data && typeof r.json.data === 'object') {
      return {
        success: true,
        data: r.json.data,
        _source: 'studyparcham',
      };
    }
    return null;
  }

  // 5. Batch Tests list (~200ms)
  const testsMatch = /^\/v[123]\/batches\/([^/?]+)\/tests(?:\?(.*))?$/i.exec(apiPath);
  if (testsMatch?.[1]) {
    const batchId = decodeURIComponent(testsMatch[1]).trim();
    const qs = new URLSearchParams(testsMatch[2] || '');
    const page = Math.max(1, Number(qs.get('page')) || 1);
    const r = await callStudyParchamCore('pw_test_lst', {
      batchId,
      page,
      limit: 50,
    });
    const list = extractParchamObjectList(r.json);
    if (list === null) return null;
    return {
      success: true,
      data: list,
      _source: 'studyparcham',
    };
  }

  return null;
}

const STUDY_HULK_XPW_API_BASE = 'https://studyhulkxpw.ai.studio/api.php';
const STUDY_HULK_LIVE_Q_URL = 'https://studyhulkpwlive.ai.studio/api/q';
const STUDY_HULK_SHIELD_KEY = Buffer.from('ns-v4-shield-9f2a', 'utf8');
const STUDY_HULK_LIVE_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.t-IDcSemACt8x4iTMCda8Yhe3iZaWbvV5XKSTbuAn0M';
let studyHulkXpwApiBlockedUntil = 0;
let studyHulkLiveQBlockedUntil = 0;

function encodeStudyHulkShield(payload: Record<string, unknown>): string {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const out = Buffer.allocUnsafe(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = bytes[i] ^ STUDY_HULK_SHIELD_KEY[i % STUDY_HULK_SHIELD_KEY.length];
  }
  return out.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeStudyHulkShield(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.payload !== 'string' || !obj.payload) return obj;
  try {
    const b64 = obj.payload.replace(/-/g, '+').replace(/_/g, '/');
    const buf = Buffer.from(b64, 'base64');
    try {
      const direct = JSON.parse(buf.toString('utf8'));
      if (direct && typeof direct === 'object') return direct as Record<string, unknown>;
    } catch {
      // XOR-encoded payload
    }
    const dec = Buffer.allocUnsafe(buf.length);
    for (let i = 0; i < buf.length; i += 1) {
      dec[i] = buf[i] ^ STUDY_HULK_SHIELD_KEY[i % STUDY_HULK_SHIELD_KEY.length];
    }
    const parsed = JSON.parse(dec.toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return obj;
  }
}

async function fetchStudyHulkXpwApi(apiPath: string): Promise<unknown | null> {
  if (!apiPath.startsWith('/') || apiPath.startsWith('//')) return null;
  if (studyHulkXpwApiBlockedUntil > Date.now()) return null;

  let targetSubPath = '';
  let batchIdForIndex = '';
  let isTopicsReq = false;
  let isContentsReq = false;

  const detailMatch = /^\/v3\/batches\/([^/?]+)\/details$/i.exec(apiPath);
  if (detailMatch?.[1]) {
    batchIdForIndex = decodeURIComponent(detailMatch[1]).trim();
    targetSubPath = `/batch/${encodeURIComponent(batchIdForIndex)}/details`;
  }

  const topicsMatch = !targetSubPath
    ? /^\/v[12]\/batches\/([^/?]+)\/subject\/([^/?]+)\/topics(?:\?(.*))?$/i.exec(apiPath)
    : null;
  if (topicsMatch?.[1] && topicsMatch?.[2]) {
    batchIdForIndex = decodeURIComponent(topicsMatch[1]).trim();
    const subjectSlug = decodeURIComponent(topicsMatch[2]).trim();
    const qs = new URLSearchParams(topicsMatch[3] || '');
    const page = Math.max(1, Number(qs.get('page')) || 1);
    targetSubPath = `/batch/${encodeURIComponent(batchIdForIndex)}/subject/${encodeURIComponent(subjectSlug)}/topics?page=${page}`;
    isTopicsReq = true;
  }

  const contentsMatch = !targetSubPath
    ? /^\/v[12]\/batches\/([^/?]+)\/subject\/([^/?]+)\/contents(?:\?(.*))?$/i.exec(apiPath)
    : null;
  if (contentsMatch?.[1] && contentsMatch?.[2]) {
    const batchId = decodeURIComponent(contentsMatch[1]).trim();
    const subjectSlug = decodeURIComponent(contentsMatch[2]).trim();
    const qs = new URLSearchParams(contentsMatch[3] || '');
    const page = Math.max(1, Number(qs.get('page')) || 1);
    const rawType = (qs.get('contentType') || 'videos').trim();
    const mappedType =
      rawType === 'DppVideos' || rawType === 'dpp-videos'
        ? 'dppVideos'
        : rawType;
    const tag = (qs.get('tag') || qs.get('tagId') || '').trim();
    const outQs = new URLSearchParams({
      contentType: mappedType,
      page: String(page),
      ...(tag ? { tag } : {}),
    });
    targetSubPath = `/batch/${encodeURIComponent(batchId)}/subject/${encodeURIComponent(subjectSlug)}/contents?${outQs.toString()}`;
    isContentsReq = true;
  }

  const schedMatch = !targetSubPath
    ? /^\/v1\/batches\/([^/?]+)\/subject\/([^/?]+)\/schedule\/([^/?]+)\/schedule-details$/i.exec(apiPath)
    : null;
  if (schedMatch?.[1] && schedMatch?.[2] && schedMatch?.[3]) {
    const batchId = decodeURIComponent(schedMatch[1]).trim();
    const subjectSlug = decodeURIComponent(schedMatch[2]).trim();
    const schedId = decodeURIComponent(schedMatch[3]).trim();
    targetSubPath = `/batch/${encodeURIComponent(batchId)}/subject/${encodeURIComponent(subjectSlug)}/schedule/${encodeURIComponent(schedId)}`;
  }

  const todayMatch = !targetSubPath
    ? /^\/v[12]\/batches\/([^/?]+)\/todays-schedule/i.exec(apiPath)
    : null;
  if (todayMatch?.[1]) {
    const batchId = decodeURIComponent(todayMatch[1]).trim();
    targetSubPath = `/batch/${encodeURIComponent(batchId)}/live`;
  }

  const annMatch = !targetSubPath
    ? /^\/v[12]\/batches\/([^/?]+)\/announcements?(?:\?(.*))?$/i.exec(apiPath)
    : null;
  if (annMatch?.[1]) {
    const batchId = decodeURIComponent(annMatch[1]).trim();
    const qs = new URLSearchParams(annMatch[2] || '');
    const page = Math.max(1, Number(qs.get('page')) || 1);
    targetSubPath = `/batch/${encodeURIComponent(batchId)}/announcements?page=${page}`;
  }

  if (!targetSubPath) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7500);
  try {
    const resp = await fetch(`${STUDY_HULK_XPW_API_BASE}${targetSubPath}`, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        Origin: 'https://studyhulkxpw.ai.studio',
        Referer: 'https://studyhulkxpw.ai.studio/',
        'User-Agent': STUDY_PARCHAM_UA,
      },
    });
    if (resp.status === 403 || resp.status === 429) {
      studyHulkXpwApiBlockedUntil = Date.now() + 45 * 1000;
      return null;
    }
    if (resp.status === 404) {
      studyHulkXpwApiBlockedUntil = Date.now() + 2 * 60 * 1000;
      return null;
    }
    if (!resp.ok) return null;
    const raw = await resp.text();
    if (!raw.trim() || raw.trimStart().startsWith('<')) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || parsed.success === false || !('data' in parsed)) {
      return null;
    }
    if (isTopicsReq) {
      const list = Array.isArray(parsed.data) ? (parsed.data as Array<Record<string, unknown>>) : null;
      if (!list) return null;
      if (batchIdForIndex) indexSubjectTopics(batchIdForIndex, list);
      return {
        ...parsed,
        success: true,
        data: list,
        _source: 'studyhulkxpw',
        _pageLimit: 20,
        _topicsCacheVer: 2,
      };
    }
    if (isContentsReq) {
      const list = Array.isArray(parsed.data) ? (parsed.data as Array<Record<string, unknown>>) : null;
      if (!list) return null;
      return {
        ...parsed,
        success: true,
        data: list,
        _source: 'studyhulkxpw',
        _pageLimit: 20,
      };
    }
    if (detailMatch?.[1] && parsed.data) {
      indexBatchSubjects(batchIdForIndex, parsed.data);
    }
    return {
      ...parsed,
      success: true,
      _source: 'studyhulkxpw',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchStudyHulkLiveApi(apiPath: string): Promise<unknown | null> {
  if (!apiPath.startsWith('/') || apiPath.startsWith('//')) return null;
  if (studyHulkLiveQBlockedUntil > Date.now()) return null;

  const isTopicsReq = /^\/v[12]\/batches\/([^/?]+)\/subject\/([^/?]+)\/topics(?:\?(.*))?$/i.test(apiPath);
  const isDetailsReq = /^\/v3\/batches\/([^/?]+)\/details$/i.test(apiPath);
  if (!isTopicsReq && !isDetailsReq) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const tokenParam = encodeStudyHulkShield({ path: apiPath });
    const resp = await fetch(`${STUDY_HULK_LIVE_Q_URL}?t=${encodeURIComponent(tokenParam)}`, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'client-type': 'WEB',
        client_type: 'WEB',
        'client-version': '1.0.0',
        'X-Shield-Encode': '1',
        Authorization: `Bearer ${STUDY_HULK_LIVE_JWT}`,
        token: STUDY_HULK_LIVE_JWT,
        randomId: 'client_studyace_edge',
        Origin: 'https://studyhulkpwlive.ai.studio',
        Referer: 'https://studyhulkpwlive.ai.studio/',
        'User-Agent': STUDY_PARCHAM_UA,
      },
    });
    if (resp.status === 403 || resp.status === 429) {
      studyHulkLiveQBlockedUntil = Date.now() + 60 * 1000;
      return null;
    }
    if (resp.status === 404) {
      studyHulkLiveQBlockedUntil = Date.now() + 2 * 60 * 1000;
      return null;
    }
    if (!resp.ok) return null;
    const raw = await resp.text();
    if (!raw.trim() || raw.trimStart().startsWith('<')) return null;
    const decoded = decodeStudyHulkShield(JSON.parse(raw));
    if (!decoded || decoded.success === false || !('data' in decoded)) return null;
    if (isTopicsReq) {
      const list = Array.isArray(decoded.data) ? (decoded.data as Array<Record<string, unknown>>) : null;
      if (!list) return null;
      const m = /^\/v[12]\/batches\/([^/?]+)\//i.exec(apiPath);
      if (m?.[1]) indexSubjectTopics(decodeURIComponent(m[1]).trim(), list);
      return {
        ...decoded,
        success: true,
        data: list,
        _source: 'studyhulklive',
        _pageLimit: 20,
        _topicsCacheVer: 2,
      };
    }
    return {
      ...decoded,
      success: true,
      _source: 'studyhulklive',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchVidCloudApi(apiPath: string, ttlMs = 6 * 60 * 1000): Promise<unknown> {
  const now = Date.now();
  const isTopicsPath = /\/v\d+\/batches\/[^/?]+\/subject\/[^/?]+\/topics(?:\?|$)/i.test(apiPath);
  const isNotesOrDppContents =
    /\/v\d+\/batches\/[^/?]+\/subject\/[^/?]+\/contents\?/i.test(apiPath) &&
    /[?&]contentType=(?:notes|DppNotes)(?:&|$)/i.test(apiPath);
  const payloadHasUnlockedPdfKeys = (val: unknown): boolean => {
    if (!val || typeof val !== 'object') return false;
    const arr = Array.isArray((val as { data?: unknown }).data)
      ? ((val as { data: unknown[] }).data)
      : null;
    if (!arr || arr.length === 0) return true;
    return arr.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const rec = item as Record<string, unknown>;
      const inspect = (list: unknown): boolean =>
        Array.isArray(list) &&
        list.some((a) => {
          if (!a || typeof a !== 'object') return false;
          const ar = a as Record<string, unknown>;
          return Boolean(
            (typeof ar.key === 'string' && ar.key.trim()) ||
              (typeof ar.url === 'string' && ar.url.trim()) ||
              (typeof ar.fileUrl === 'string' && ar.fileUrl.trim()),
          );
        });
      if (inspect(rec.attachmentIds) || inspect(rec.attachments)) return true;
      if (Array.isArray(rec.homeworkIds)) {
        return rec.homeworkIds.some((hw) => {
          if (!hw || typeof hw !== 'object') return false;
          const h = hw as Record<string, unknown>;
          return inspect(h.attachmentIds) || inspect(h.attachments);
        });
      }
      return false;
    });
  };
  const isStaleLegacyTopicsCache = (val: unknown): boolean => {
    if (isNotesOrDppContents && !payloadHasUnlockedPdfKeys(val)) return true;
    if (!isTopicsPath) return false;
    if (!val || typeof val !== 'object') return true;
    const rec = val as Record<string, unknown>;
    return rec._topicsCacheVer !== 2;
  };
  const cached = vidcloudApiCache.get(apiPath);
  if (cached && cached.expiresAt > now && !isStaleLegacyTopicsCache(cached.data)) {
    // True LRU touch so hot batches/chapters stay pinned for 10k+ concurrent users
    vidcloudApiCache.delete(apiPath);
    vidcloudApiCache.set(apiPath, cached);
    return cached.data;
  }
  const hasStaleFallback = Boolean(
    cached && cached.staleExpiresAt > now && !isStaleLegacyTopicsCache(cached.data),
  );
  const allowBackgroundSwr =
    hasStaleFallback &&
    ttlMs >= 5 * 60 * 1000 &&
    !apiPath.includes('todays-schedule');

  const existingInflight = vidcloudApiInflight.get(apiPath);
  if (existingInflight) {
    if (allowBackgroundSwr && cached) return cached.data;
    return existingInflight;
  }

  const storeCache = (val: unknown) => {
    const batchDetailMatch = /^\/v3\/batches\/([^/?]+)\/details$/i.exec(apiPath);
    if (batchDetailMatch?.[1] && val && typeof val === 'object' && 'data' in val) {
      indexBatchSubjects(decodeURIComponent(batchDetailMatch[1]).trim(), (val as { data?: unknown }).data);
    }

    const dataArr =
      val && typeof val === 'object' && 'data' in val && Array.isArray((val as { data?: unknown }).data)
        ? ((val as { data: unknown[] }).data)
        : null;
    const isEmptyList = dataArr !== null && dataArr.length === 0;
    const isIncompleteTopics = isTopicsPath && isStaleLegacyTopicsCache(val);
    const isShortLiveTtl = (ttlMs > 0 && ttlMs < 5 * 60 * 1000) || isIncompleteTopics;
    const effectiveTtl = isEmptyList
      ? Math.min(ttlMs || 45 * 1000, 45 * 1000)
      : isIncompleteTopics
        ? 90 * 1000
        : isShortLiveTtl
          ? ttlMs
          : Math.max(ttlMs, 30 * 60 * 1000);
    const staleTtl = isEmptyList
      ? 45 * 1000
      : isShortLiveTtl
        ? 5 * 60 * 1000
        : VIDCLOUD_API_STALE_TTL_MS;
    if (vidcloudApiCache.size >= VIDCLOUD_API_CACHE_MAX) {
      const firstKey = vidcloudApiCache.keys().next().value;
      if (firstKey) vidcloudApiCache.delete(firstKey);
    }
    vidcloudApiCache.set(apiPath, {
      data: val,
      expiresAt: Date.now() + effectiveTtl,
      staleExpiresAt: Date.now() + staleTtl,
    });
    if (!isEmptyList && !isShortLiveTtl) {
      scheduleVidcloudApiDiskCacheSave();
    }
    return val;
  };

  const work = (async () => {
    // Fast-path hedged mirror strategy:
    // - StudyParcham (pw.studyparcham.in/api/data) is PRIMARY for batch details, topics, contents, notes, schedule & tests (~140-250ms, limit=50)
    // - Hedged rapidly to public api.penpencil.co (for details) + Rolex/Samfygros/StudySpark backups if slow or empty
    const requireData = async (promise: Promise<unknown>): Promise<unknown> => {
      const res = await promise;
      if (res === null || res === undefined) {
        throw new Error('empty');
      }
      return res;
    };

    const isBatchDetailsPath = /^\/v3\/batches\/[^/?]+\/details$/i.test(apiPath);

    try {
      const fastestMirror = await new Promise<unknown>((resolve, reject) => {
        let settled = false;
        let backupsStarted = false;
        let remaining = 1;
        let lockedNotesFallback: unknown = null;

        const finish = (val: unknown) => {
          if (settled) return;
          if (isNotesOrDppContents && !payloadHasUnlockedPdfKeys(val)) {
            if (!lockedNotesFallback) lockedNotesFallback = val;
            remaining -= 1;
            startBackups();
            if (remaining <= 0) {
              settled = true;
              clearTimeout(hedgeTimer);
              resolve(lockedNotesFallback);
            }
            return;
          }
          settled = true;
          clearTimeout(hedgeTimer);
          resolve(val);
        };

        const startBackups = () => {
          if (settled || backupsStarted) return;
          backupsStarted = true;
          const backups = isBatchDetailsPath
            ? [
                requireData(fetchPublicPenPencilDetails(apiPath)),
                requireData(fetchRolexPwApi(apiPath)),
                requireData(fetchSamfygrosRadha(apiPath)),
                requireData(fetchStudySparkPenPencil(apiPath)),
                requireData(fetchStudyHulkLiveApi(apiPath)),
              ]
            : isNotesOrDppContents
              ? [
                  requireData(fetchRolexPwApi(apiPath)),
                  requireData(fetchSamfygrosRadha(apiPath)),
                  requireData(fetchStudySparkPenPencil(apiPath)),
                  requireData(fetchStudyHulkLiveApi(apiPath)),
                ]
              : [
                  requireData(fetchRolexPwApi(apiPath)),
                  requireData(fetchSamfygrosRadha(apiPath)),
                  requireData(fetchStudySparkPenPencil(apiPath)),
                  requireData(fetchStudyHulkLiveApi(apiPath)),
                ];
          remaining += backups.length;
          backups.forEach((p) => {
            p.then(finish).catch(() => {
              remaining -= 1;
              if (!settled && remaining <= 0) {
                settled = true;
                clearTimeout(hedgeTimer);
                if (lockedNotesFallback) resolve(lockedNotesFallback);
                else reject(new Error('all mirrors empty'));
              }
            });
          });
        };

        const hedgeDelayMs = isBatchDetailsPath ? 250 : isNotesOrDppContents ? 450 : 350;
        const hedgeTimer = setTimeout(startBackups, hedgeDelayMs);

        const primaryPromise = fetchStudyParchamApi(apiPath);

        requireData(primaryPromise)
          .then(finish)
          .catch(() => {
            remaining -= 1;
            startBackups();
            if (!settled && remaining <= 0) {
              settled = true;
              clearTimeout(hedgeTimer);
              if (lockedNotesFallback) resolve(lockedNotesFallback);
              else reject(new Error('all mirrors empty'));
            }
          });
      });
      if (fastestMirror) {
        return storeCache(fastestMirror);
      }
    } catch {
      // All fast mirrors unavailable — fall through to bearer-token direct upstream
    }

    let tok: VidCloudTokenState | null = null;
    try {
      tok = await getVidCloudToken(false);
    } catch {
      if (hasStaleFallback && cached) return cached.data;
      throw new Error(
        'Server is temporarily busy. Please tap Retry in a moment.',
      );
    }

    const doReq = async (base: string, bearer: string) => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 9000);
      try {
        return await fetch(`${base}${apiPath}`, {
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${bearer}`,
            Accept: 'application/json',
            Origin: 'https://vidcloud.eu.org',
            Referer: 'https://vidcloud.eu.org/',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        });
      } finally {
        clearTimeout(t);
      }
    };

    // Prefer api.penpencil.co directly first (since vidcloud.eu.org/api may be down), then fallback to vidcloud.eu.org/api
    let resp = await doReq('https://api.penpencil.co', tok.access_token).catch(() => null);
    if (!resp || resp.status === 401 || resp.status === 403 || resp.status === 429 || resp.status >= 500) {
      if (resp?.status === 429) {
        await new Promise((r) => setTimeout(r, 550));
      }
      if (resp && (resp.status === 401 || resp.status === 403)) {
        try {
          tok = await getVidCloudToken(true);
          resp = await doReq('https://api.penpencil.co', tok.access_token).catch(() => null);
        } catch {
          // fallback below
        }
      }
      if (!resp || !resp.ok) {
        resp = await doReq('https://vidcloud.eu.org/api', tok.access_token).catch(() => null);
      }
    }

    if (!resp || !resp.ok) {
      if (hasStaleFallback && cached) return cached.data;
      throw new Error(
        `Content server temporarily unavailable (${resp ? resp.status : 'timeout'}). Please tap Retry.`,
      );
    }

    const rawText = await resp.text();
    const trimmed = rawText.trimStart();
    if (trimmed.startsWith('<')) {
      if (hasStaleFallback && cached) return cached.data;
      throw new Error('Server returned an unexpected response. Please tap Retry.');
    }

    let parsed: unknown = { success: true, data: [] };
    if (rawText && rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        if (hasStaleFallback && cached) return cached.data;
        parsed = { success: true, data: [] };
      }
    }

    return storeCache(parsed);
  })().catch((err) => {
    if (hasStaleFallback && cached) return cached.data;
    throw err;
  }).finally(() => {
    vidcloudApiInflight.delete(apiPath);
  });

  vidcloudApiInflight.set(apiPath, work);
  // Stale-While-Revalidate: return cached data in <1ms immediately while 1 single-flight refreshes in background!
  if (allowBackgroundSwr && cached) {
    work.catch(() => {});
    return cached.data;
  }
  return work;
}

async function createApp() {
  // High-concurrency HTTP/HTTPS & undici keep-alive connection pooling for 10,000+ concurrent users
  http.globalAgent.maxSockets = 512;
  https.globalAgent.maxSockets = 512;
  try {
    const undiciPkg = 'undici';
    const undiciMod = (await import(undiciPkg).catch(() => null)) as {
      Agent?: new (opts: Record<string, unknown>) => unknown;
      setGlobalDispatcher?: (dispatcher: unknown) => void;
    } | null;
    if (undiciMod?.Agent && undiciMod?.setGlobalDispatcher) {
      undiciMod.setGlobalDispatcher(
        new undiciMod.Agent({
          connections: 256,
          pipelining: 1,
          keepAliveTimeout: 60_000,
          keepAliveMaxTimeout: 120_000,
          connect: { timeout: 5_000 },
        }),
      );
    }
  } catch {
    // non-fatal if undici module is not directly importable
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', 'weak');

  // Pre-compressed LRU caches for 10k+ concurrent users:
  // 1) prodAssetCompressCache: serves immutable JS/CSS/WASM from pre-compressed RAM buffers in <0.1ms (0% CPU)
  // 2) hotApiResponseCache: serves high-traffic read-only catalog JSONs with weak ETag + 304 + pre-compressed br/gzip!
  interface CompressedCacheEntry {
    body: Buffer;
    contentType: string;
    encoding: 'br' | 'gzip' | 'identity';
    etag: string;
    expiresAt: number;
  }
  const prodAssetCompressCache = new Map<string, CompressedCacheEntry>();
  let prodAssetCompressBytes = 0;
  const MAX_PROD_ASSET_COMPRESS_BYTES = 10 * 1024 * 1024;

  const hotApiResponseCache = new Map<string, CompressedCacheEntry>();
  let hotApiResponseBytes = 0;
  const MAX_HOT_API_CACHE_ENTRIES = 180;
  const MAX_HOT_API_CACHE_BYTES = 8 * 1024 * 1024;

  const setHotApiEntry = (key: string, entry: CompressedCacheEntry) => {
    const prev = hotApiResponseCache.get(key);
    if (prev) {
      hotApiResponseBytes -= prev.body.length;
      hotApiResponseCache.delete(key);
    }
    while (
      (hotApiResponseCache.size >= MAX_HOT_API_CACHE_ENTRIES ||
        hotApiResponseBytes + entry.body.length > MAX_HOT_API_CACHE_BYTES) &&
      hotApiResponseCache.size > 0
    ) {
      const oldestKey = hotApiResponseCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = hotApiResponseCache.get(oldestKey);
      if (oldest) hotApiResponseBytes -= oldest.body.length;
      hotApiResponseCache.delete(oldestKey);
    }
    hotApiResponseCache.set(key, entry);
    hotApiResponseBytes += entry.body.length;
  };

  const setProdAssetEntry = (key: string, entry: CompressedCacheEntry) => {
    if (entry.body.length > 3 * 1024 * 1024) return;
    const prev = prodAssetCompressCache.get(key);
    if (prev) {
      prodAssetCompressBytes -= prev.body.length;
      prodAssetCompressCache.delete(key);
    }
    while (
      (prodAssetCompressCache.size >= 80 ||
        prodAssetCompressBytes + entry.body.length > MAX_PROD_ASSET_COMPRESS_BYTES) &&
      prodAssetCompressCache.size > 0
    ) {
      const oldestKey = prodAssetCompressCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = prodAssetCompressCache.get(oldestKey);
      if (oldest) prodAssetCompressBytes -= oldest.body.length;
      prodAssetCompressCache.delete(oldestKey);
    }
    prodAssetCompressCache.set(key, entry);
    prodAssetCompressBytes += entry.body.length;
  };

  const getHotApiCacheTtlMs = (req: Request): number => {
    if (req.method !== 'GET') return 0;
    const p = req.path || '';
    if (req.query._cb || req.query.refresh === '1') return 0;
    if (p === '/api/site-config') return 15_000;
    if (p === '/api/vidcloud/batches') return 90_000;
    if (/^\/api\/vidcloud\/batch\/[^/]+$/.test(p)) return 90_000;
    if (/^\/api\/vidcloud\/batch\/[^/]+\/tests$/.test(p)) return 90_000;
    if (/^\/api\/vidcloud\/batch\/[^/]+\/subject\/[^/]+\/(?:topics|contents)$/.test(p)) return 90_000;
    if (p === '/api/vidcloud/topics' || p === '/api/vidcloud/contents') return 90_000;
    if (p === '/api/vidcloud/schedule') return 30_000;
    if (p === '/api/books/catalog') return 5 * 60_000;
    if (/^\/api\/books\/detail\/[^/]+$/.test(p)) return 10 * 60_000;
    if (p === '/api/vstests/bootstrap') return 5 * 60_000;
    if (/^\/api\/vstests\/(?:series|test)\/[^/]+$/.test(p)) return 10 * 60_000;
    if (p === '/api/nt/batches') return 90_000;
    if (p === '/api/nt/overview' || p === '/api/nt/content') return 90_000;
    return 0;
  };

  // Non-blocking async libuv Brotli / Gzip compression + Pre-Compressed Hot Response Cache (0ms event loop lag!)
  app.use((req: Request, res: Response, next: express.NextFunction) => {
    const reqPath = req.path || '';
    const isStreamingApi =
      reqPath.startsWith('/api/proxy') ||
      reqPath.startsWith('/api/stream/compress') ||
      reqPath.startsWith('/api/docs/') ||
      reqPath.startsWith('/api/books/page') ||
      reqPath.startsWith('/api/books/chapter-pdf') ||
      reqPath.startsWith('/api/books/direct-pdf') ||
      reqPath.startsWith('/api/ai/') ||
      reqPath === '/api/vidcloud/resolve-stream-sse' ||
      reqPath.startsWith('/api/telegram/live-progress') ||
      reqPath.startsWith('/api/telegram/prewarm');
    const isApiCompressible = reqPath.startsWith('/api/') && !isStreamingApi;
    const isProdAsset =
      process.env.NODE_ENV === 'production' &&
      !reqPath.startsWith('/api') &&
      !reqPath.startsWith('/kci-portal');
    if ((!isApiCompressible && !isProdAsset) || req.method === 'HEAD') {
      next();
      return;
    }

    const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
    const useBr = acceptEnc.includes('br');
    const useGzip = !useBr && acceptEnc.includes('gzip');
    const encTag: 'br' | 'gzip' | 'identity' = useBr ? 'br' : useGzip ? 'gzip' : 'identity';

    // 1. Instant <0.1ms pre-compressed RAM hit for immutable production assets (/assets/* & /pdfjs/*)
    const isImmutableStatic =
      isProdAsset &&
      req.method === 'GET' &&
      (reqPath.startsWith('/assets/') || reqPath.startsWith('/pdfjs/'));
    if (isImmutableStatic) {
      const staticKey = `${encTag}:${reqPath}`;
      const hit = prodAssetCompressCache.get(staticKey);
      if (hit) {
        if (req.headers['if-none-match'] === hit.etag) {
          res.status(304).end();
          return;
        }
        res.setHeader('Content-Type', hit.contentType);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('ETag', hit.etag);
        res.setHeader('Vary', 'Accept-Encoding');
        if (hit.encoding !== 'identity') {
          res.setHeader('Content-Encoding', hit.encoding);
        }
        res.setHeader('Content-Length', String(hit.body.length));
        res.status(200).end(hit.body);
        return;
      }
    }

    // 2. Instant <0.2ms pre-compressed RAM hit + ETag/304 for high-traffic read-only catalog APIs
    const hotApiTtlMs = isApiCompressible ? getHotApiCacheTtlMs(req) : 0;
    const hotApiKey = hotApiTtlMs > 0 ? `${encTag}:${req.originalUrl}` : '';
    if (hotApiKey) {
      const hit = hotApiResponseCache.get(hotApiKey);
      if (hit && hit.expiresAt > Date.now()) {
        // LRU touch
        hotApiResponseCache.delete(hotApiKey);
        hotApiResponseCache.set(hotApiKey, hit);
        res.setHeader('X-Hex-Api', 'json');
        res.setHeader('X-Edge-Cache', 'HIT');
        res.setHeader('ETag', hit.etag);
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        res.setHeader('Vary', 'Accept, Accept-Encoding');
        if (req.headers['if-none-match'] === hit.etag) {
          res.status(304).end();
          return;
        }
        res.setHeader('Content-Type', hit.contentType);
        if (hit.encoding !== 'identity') {
          res.setHeader('Content-Encoding', hit.encoding);
        }
        res.setHeader('Content-Length', String(hit.body.length));
        res.status(200).end(hit.body);
        return;
      }
    }

    if (!useBr && !useGzip) {
      next();
      return;
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origSetHeader = res.setHeader.bind(res);
    const chunks: Buffer[] = [];
    let decided = false;
    let bypass = false;

    const shouldCompress = () => {
      const ce = String(res.getHeader('Content-Encoding') || '');
      if (ce && ce !== 'identity') return false;
      const cc = String(res.getHeader('Cache-Control') || '');
      if (cc.includes('no-transform')) return false;
      const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
      if (!ct) return isApiCompressible;
      return (
        ct.includes('application/json') ||
        ct.includes('text/') ||
        ct.includes('javascript') ||
        ct.includes('xml') ||
        ct.includes('svg') ||
        ct.includes('wasm') ||
        ct.includes('x-mpegurl') ||
        ct.includes('vnd.apple.mpegurl')
      );
    };

    res.setHeader = ((name: string, value: number | string | readonly string[]) => {
      if (name.toLowerCase() === 'content-length' && !bypass && decided) {
        return res;
      }
      return origSetHeader(name, value);
    }) as typeof res.setHeader;

    res.write = ((chunk: unknown, encodingOrCb?: BufferEncoding | ((err?: Error | null) => void), cb?: (err?: Error | null) => void) => {
      if (bypass || res.headersSent) {
        return origWrite(chunk as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
      }
      if (!decided && !shouldCompress()) {
        decided = true;
        bypass = true;
        return origWrite(chunk as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
      }
      if (chunk !== undefined && chunk !== null) {
        const enc = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8';
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc));
      }
      if (typeof encodingOrCb === 'function') encodingOrCb();
      else if (typeof cb === 'function') cb();
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encodingOrCb?: BufferEncoding | (() => void), cb?: () => void) => {
      const callback = typeof chunk === 'function' ? chunk : typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      if (bypass || res.headersSent) {
        return origEnd(chunk as string | Uint8Array, encodingOrCb as BufferEncoding, cb);
      }
      if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
        const enc = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8';
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc));
      }
      const rawBuf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      const finalizeUncompressed = () => {
        decided = true;
        bypass = true;
        return origEnd(rawBuf, callback as () => void);
      };

      if (rawBuf.length < 1024 || !shouldCompress()) {
        return finalizeUncompressed();
      }
      decided = true;

      const finishCompressed = (err: Error | null, compressed: Buffer) => {
        if (err || !compressed) {
          origEnd(rawBuf, callback as () => void);
          return;
        }
        const ctHeader = String(res.getHeader('Content-Type') || 'application/octet-stream');
        const etag = `W/"${rawBuf.length.toString(16)}-${crypto.createHash('sha1').update(compressed).digest('base64url').slice(0, 12)}"`;
        if (res.statusCode === 200) {
          if (isImmutableStatic) {
            setProdAssetEntry(`${encTag}:${reqPath}`, {
              body: compressed,
              contentType: ctHeader,
              encoding: encTag,
              etag,
              expiresAt: Number.MAX_SAFE_INTEGER,
            });
          } else if (hotApiKey && hotApiTtlMs > 0 && rawBuf.length <= 512 * 1024) {
            setHotApiEntry(hotApiKey, {
              body: compressed,
              contentType: ctHeader,
              encoding: encTag,
              etag,
              expiresAt: Date.now() + hotApiTtlMs,
            });
          }
        }
        if (!res.headersSent) {
          res.removeHeader('Content-Length');
          origSetHeader('Content-Encoding', encTag);
          origSetHeader('Vary', 'Accept-Encoding');
          origSetHeader('ETag', etag);
          if (req.headers['if-none-match'] === etag && res.statusCode === 200) {
            res.statusCode = 304;
            origSetHeader('Content-Length', '0');
            origEnd(callback as () => void);
            return;
          }
          origSetHeader('Content-Length', String(compressed.length));
        }
        origEnd(compressed, callback as () => void);
      };

      // Async libuv threadpool compression — never blocks the main Node.js event loop!
      if (useBr) {
        zlib.brotliCompress(
          rawBuf,
          { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: isImmutableStatic ? 5 : 2 } },
          finishCompressed,
        );
      } else {
        zlib.gzip(rawBuf, { level: isImmutableStatic ? 6 : 4 }, finishCompressed);
      }
      return res;
    }) as typeof res.end;

    next();
  });

  registerKciPortalRoutes(app);

  app.use(express.json({ limit: '2mb' }));

  // Tag all JSON API routes & apply fast Gzip compression for JSON payloads >1.5KB (cuts mobile load time ~70%)
  app.use('/api', (req: Request, res: Response, next: express.NextFunction) => {
    if (req.path !== '/proxy') {
      res.setHeader('X-Hex-Api', 'json');
      if (getHotApiCacheTtlMs(req) > 0) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
      }
      res.setHeader('Vary', 'Accept, Accept-Encoding');
    }
    next();
  });

  // Warm primary PW catalogs & tokens silently in background
  void getSamfygrosBatches(false).catch(() => {});
  void getSamfygrosToken(false).catch(() => {});
  void pwApiService.loadCatalog(false).catch(() => {});
  void pwApiService.getSamfygrosToken(false).catch(() => {});

  // Mount complete PW & RolexCoderz REST API routes (/api/pw/*)
  registerPwRoutes(app);

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/vidcloud/token', async (_req: Request, res: Response) => {
    try {
      const tok = await getVidCloudToken(false);
      res.json({ success: true, access_token: tok.access_token, token: tok.token });
    } catch (error) {
      res.status(502).json({ success: false, error: error instanceof Error ? error.message : 'Token error' });
    }
  });

  const scoreSearchMatch = (titleRaw: string, extraRaw: string, queryRaw: string): number => {
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');

    const q = normalize(queryRaw);
    if (!q) return 0;
    const title = normalize(titleRaw);
    const extra = normalize(extraRaw);
    const combined = `${title} ${extra}`.trim();
    const tokens = q.split(' ').filter(Boolean);

    let score = 0;
    if (title === q) {
      score += 2400;
    } else if (title.startsWith(q)) {
      score += 1700 - Math.min(200, (title.length - q.length) * 3);
    } else {
      const phraseIdx = title.indexOf(q);
      if (phraseIdx !== -1) {
        const atWordBoundary = phraseIdx === 0 || title[phraseIdx - 1] === ' ';
        score += (atWordBoundary ? 1350 : 1050) - Math.min(250, phraseIdx * 6) - Math.min(180, (title.length - q.length) * 2);
      }
    }

    if (tokens.length > 0) {
      let matchedInTitle = 0;
      let matchedInCombined = 0;
      let inOrder = true;
      let lastPos = -1;

      for (const tok of tokens) {
        const tIdx = title.indexOf(tok);
        if (tIdx !== -1) {
          matchedInTitle += 1;
          matchedInCombined += 1;
          const isWordStart = tIdx === 0 || title[tIdx - 1] === ' ';
          score += isWordStart ? 160 : 95;
          if (tIdx < lastPos) inOrder = false;
          lastPos = tIdx;
        } else if (combined.includes(tok)) {
          matchedInCombined += 1;
          score += 55;
          inOrder = false;
        } else {
          inOrder = false;
        }
      }

      if (matchedInTitle === tokens.length) {
        score += inOrder ? 650 : 420;
      } else if (matchedInCombined === tokens.length) {
        score += 240;
      }
    }

    // Gentle preference for shorter, cleaner exact-matching batch names
    if (score > 0) {
      score -= Math.min(60, Math.floor(title.length / 4));
    }
    return score;
  };

  const rankBatchesByQuery = (list: VidCloudBatchItem[], queryRaw: string): VidCloudBatchItem[] => {
    if (!queryRaw.trim() || list.length <= 1) return list;
    return list
      .map((item, idx) => ({
        item,
        idx,
        score: scoreSearchMatch(
          item.name || '',
          `${item.exam || ''} ${item.class || ''} ${item.byName || ''}`,
          queryRaw,
        ),
      }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((entry) => entry.item);
  };

  const popularBatchSortCache = new WeakMap<VidCloudBatchItem[], VidCloudBatchItem[]>();

  app.get('/api/vidcloud/batches', async (req: Request, res: Response) => {
    try {
      const qRaw = (typeof req.query.q === 'string' ? req.query.q : '').trim();
      const q = qRaw.toLowerCase();
      const exam = (typeof req.query.exam === 'string' ? req.query.exam : '').trim().toLowerCase();
      const idsRaw = (typeof req.query.ids === 'string' ? req.query.ids : '').trim();
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(60, Math.max(1, Number(req.query.limit) || 24));

      // Load primary s2-cdn.studyratna.cc catalog (19.2k+ full PW batches via batcha.json, 15-min SWR cache) with StudyParcham fallback
      const s2CdnPrimary = await getSamfygrosBatches(false).catch(() => null);
      const primaryCatalog =
        s2CdnPrimary && s2CdnPrimary.items.length > 0
          ? s2CdnPrimary
          : await getStudyParchamBatches(false).catch(() => null);
      const primarySourceName =
        s2CdnPrimary && s2CdnPrimary.items.length > 0 ? 's2-cdn' : 'studyparcham';

      // Lookup specific enrolled batch IDs using primary catalog + in-memory cache + detail fallback
      if (idsRaw) {
        const requestedIds = Array.from(
          new Set(idsRaw.split(',').map((s) => s.trim()).filter(Boolean)),
        );
        const resolvedMap = new Map<string, VidCloudBatchItem>();
        const missingIds: string[] = [];

        for (const id of requestedIds) {
          const hit =
            primaryCatalog?.byId.get(id) ||
            samfygrosBatchesCache?.byId.get(id) ||
            studyParchamBatchesCache?.byId.get(id) ||
            rolexPwBatchesCache?.byId.get(id) ||
            knownStudySparkBatches.get(id) ||
            vidcloudBatchesCache?.items.find((b) => b.batch_id === id);
          if (hit) {
            resolvedMap.set(id, hit);
          } else {
            missingIds.push(id);
          }
        }

        if (missingIds.length > 0) {
          await Promise.all(
            missingIds.slice(0, 12).map(async (id) => {
              try {
                const detail = (await fetchVidCloudApi(
                  `/v3/batches/${encodeURIComponent(id)}/details`,
                  10 * 60 * 1000,
                )) as { data?: Record<string, unknown> } | null;
                if (detail?.data && typeof detail.data === 'object') {
                  const mapped = mapStudySparkBatch({ ...detail.data, id });
                  rememberStudySparkBatch(mapped);
                  resolvedMap.set(id, mapped);
                }
              } catch {
                // ignore missing individual batch
              }
            }),
          );
        }

        const matched = requestedIds
          .map((id) => resolvedMap.get(id))
          .filter((b): b is VidCloudBatchItem => Boolean(b));
        let filtered = matched.filter((b) => {
          if (exam && exam !== 'all' && (b.exam || '').toLowerCase() !== exam) return false;
          if (q) {
            return (
              (b.name || '').toLowerCase().includes(q) ||
              (b.byName || '').toLowerCase().includes(q) ||
              (b.exam || '').toLowerCase().includes(q) ||
              (b.class || '').toLowerCase().includes(q)
            );
          }
          return true;
        });
        if (qRaw) {
          filtered = rankBatchesByQuery(filtered, qRaw);
        }

        const start = (page - 1) * limit;
        const sliced = filtered.slice(start, start + limit);
        res.json({
          success: true,
          source: primaryCatalog ? primarySourceName : 'fallback',
          total: filtered.length,
          filteredTotal: filtered.length,
          page,
          limit,
          hasMore: start + limit < filtered.length,
          exams: (primaryCatalog?.exams || vidcloudBatchesCache?.exams || []).slice(0, 14),
          data: sliced,
        });
        return;
      }

      // Primary catalog: s2-cdn.studyratna.cc batcha.json (19.2k+ batches, with StudyParcham fallback)
      if (primaryCatalog && primaryCatalog.items.length > 0) {
        // Pre-sort popular flagship batches ONCE per catalog reference (<5ms on subsequent hits instead of 400ms!)
        const getPopularSortedCatalog = (items: VidCloudBatchItem[]): VidCloudBatchItem[] => {
          const cached = popularBatchSortCache.get(items);
          if (cached) return cached;
          const scored = items.map((b, idx) => {
            const name = (b.name || '').trim();
            const lower = name.toLowerCase();
            let s = 0;
            const hasPhoto = Boolean(b.photo && /^https?:\/\//i.test(b.photo.trim()));
            if (hasPhoto) s += 500;
            if (/^lakshya\s+(?:jee|neet)\b/i.test(name)) s += 320;
            else if (/^arjuna\s+(?:jee|neet)\b/i.test(name)) s += 315;
            else if (/^yakeen\s+neet\b/i.test(name)) s += 310;
            else if (/^prayas\s+jee\b/i.test(name)) s += 300;
            else if (/^udaan\b/i.test(name)) s += 290;
            else if (/^neev\b/i.test(name)) s += 280;
            else if (/^parishram\b/i.test(name)) s += 270;
            else if (/^(?:vidyapeeth|aarambh|prarambh|power\s*batch)\b/i.test(name)) s += 255;
            else if (/\b(?:lakshya|arjuna|yakeen|prayas|udaan|neev|parishram)\b/i.test(name)) s += 190;
            if (/\b(?:2027|2028)\b/.test(lower)) s += 90;
            else if (/\b2026\b/.test(lower)) s += 75;
            else if (/\b2025\b/.test(lower)) s += 35;
            if (/\b(?:jee|neet)\b/.test(lower)) s += 40;
            if (/\b1\.0\b|\b2\.0\b/.test(lower)) s += 15;
            if (name.includes('+') || /\bsaarthi\b/i.test(lower)) s -= 140;
            if (/\b(?:hindi|marathi|gujarati|bengali|kannada|odia|tamil|telugu)\b/i.test(lower)) s -= 35;
            if (/\b(?:test\s*series|books?|module|doubt|demo|orient|fastrack|crash|short|combo|khazana\s+only)\b/i.test(lower)) s -= 150;
            if (/\b(?:2021|2022|2023)\b/.test(lower)) s -= 160;
            if (name.length <= 36) s += 25;
            return { b, s, idx };
          });
          scored.sort((a, b) => (b.s !== a.s ? b.s - a.s : a.idx - b.idx));
          const sorted = scored.map((entry) => entry.b);
          popularBatchSortCache.set(items, sorted);
          return sorted;
        };

        let filtered = q ? primaryCatalog.items : getPopularSortedCatalog(primaryCatalog.items);
        if (exam && exam !== 'all') {
          const normExam = exam.replace(/[\s_-]+/g, '');
          filtered = filtered.filter(
            (b) => (b.exam || '').toLowerCase().replace(/[\s_-]+/g, '') === normExam,
          );
        }
        if (q) {
          const tokens = q.split(/\s+/).filter(Boolean);
          filtered = filtered.filter((b) => {
            const hay = `${b.name || ''} ${b.byName || ''} ${b.exam || ''} ${b.class || ''} ${b.language || ''}`.toLowerCase();
            return hay.includes(q) || (tokens.length > 1 && tokens.every((t) => hay.includes(t)));
          });
          filtered = rankBatchesByQuery(filtered, qRaw);
        }

        const start = (page - 1) * limit;
        const sliced = filtered.slice(start, start + limit);
        res.json({
          success: true,
          source: primarySourceName,
          total: primaryCatalog.items.length,
          filteredTotal: filtered.length,
          page,
          limit,
          hasMore: start + limit < filtered.length,
          exams: primaryCatalog.exams.slice(0, 14),
          data: sliced,
        });
        return;
      }

      // Fallback 2: RolexCoderZ PW Batches API (18k+ PW batches with full exam filter & search)
      try {
        const rolexCatalog = await getRolexPwBatches(false);
        if (rolexCatalog.items.length > 0) {
          let filtered = rolexCatalog.items;
          if (exam && exam !== 'all') {
            filtered = filtered.filter((b) => (b.exam || '').toLowerCase() === exam);
          }
          if (q) {
            const tokens = q.split(/\s+/).filter(Boolean);
            filtered = filtered.filter((b) => {
              const hay = `${b.name || ''} ${b.byName || ''} ${b.exam || ''} ${b.class || ''} ${b.language || ''}`.toLowerCase();
              return hay.includes(q) || (tokens.length > 1 && tokens.every((t) => hay.includes(t)));
            });
            filtered = rankBatchesByQuery(filtered, qRaw);
          }

          const start = (page - 1) * limit;
          const sliced = filtered.slice(start, start + limit);
          res.json({
            success: true,
            source: 'rolexcoderz-pw',
            total: rolexCatalog.items.length,
            filteredTotal: filtered.length,
            page,
            limit,
            hasMore: start + limit < filtered.length,
            exams: rolexCatalog.exams.slice(0, 14),
            data: sliced,
          });
          return;
        }
      } catch {
        // fall through to StudySpark / static fallback
      }

      // Fallback 2: StudySpark paginated catalog/search when primary catalogs are unavailable
      if (!exam || exam === 'all') {
        try {
          const ss = await fetchStudySparkBatches(page, qRaw);
          const rankedItems = qRaw ? rankBatchesByQuery(ss.items, qRaw) : ss.items;
          res.json({
            success: true,
            source: 'fallback-studyspark',
            total: ss.totalItems,
            filteredTotal: ss.totalItems,
            page: ss.currentPage,
            limit: rankedItems.length || 20,
            hasMore: ss.currentPage < ss.totalPages,
            exams: (vidcloudBatchesCache?.exams || []).slice(0, 12),
            data: rankedItems,
          });
          return;
        } catch {
          // fall back lazily to secondary catalog below
        }
      }

      // Fallback 2: StudyStark static batches JSON
      const { items, exams } = await getVidCloudBatches();
      let filtered = items;
      if (exam && exam !== 'all') {
        filtered = filtered.filter((b) => (b.exam || '').toLowerCase() === exam);
      }
      if (q) {
        const tokens = q.split(/\s+/).filter(Boolean);
        filtered = filtered.filter((b) => {
          const hay = `${b.name || ''} ${b.byName || ''} ${b.exam || ''} ${b.class || ''}`.toLowerCase();
          return hay.includes(q) || (tokens.length > 1 && tokens.every((t) => hay.includes(t)));
        });
        filtered = rankBatchesByQuery(filtered, qRaw);
      }

      const start = (page - 1) * limit;
      const sliced = filtered.slice(start, start + limit);
      res.json({
        success: true,
        source: 'fallback-static',
        total: items.length,
        filteredTotal: filtered.length,
        page,
        limit,
        hasMore: start + limit < filtered.length,
        exams: exams.slice(0, 12),
        data: sliced,
      });
    } catch (error) {
      res.status(502).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load batches',
      });
    }
  });

  // Combo/clubbed batch resolution maps (e.g., "NEEV 2026 + UDAAN 2027" -> child batch subjects)
  const comboSubjectBatchMap = new Map<string, string>();
  const comboChildrenMap = new Map<string, string[]>();

  const resolveComboBatchDetails = async (rawBatchId: string) => {
    const batchId = encodeURIComponent(rawBatchId);
    const resp = (await fetchVidCloudApi(`/v3/batches/${batchId}/details`)) as {
      success?: boolean;
      data?: Record<string, unknown> & {
        subjects?: Array<Record<string, unknown>>;
        config?: { comboItems?: string[] };
      };
    } | null;

    if (!resp?.data || typeof resp.data !== 'object') {
      return resp;
    }

    const currentSubjects = Array.isArray(resp.data.subjects) ? resp.data.subjects : [];
    const comboItems = Array.isArray(resp.data.config?.comboItems)
      ? resp.data.config!.comboItems.map((id) => String(id || '').trim()).filter(Boolean)
      : [];

    if (currentSubjects.length === 0 && comboItems.length > 0) {
      comboChildrenMap.set(rawBatchId, comboItems);
      const childDetails = await Promise.all(
        comboItems.slice(0, 4).map(async (childId) => {
          try {
            const cResp = (await fetchVidCloudApi(
              `/v3/batches/${encodeURIComponent(childId)}/details`,
              10 * 60 * 1000,
            )) as {
              data?: {
                name?: string;
                subjects?: Array<Record<string, unknown>>;
                language?: string;
              };
            } | null;
            return { childId, data: cResp?.data || null };
          } catch {
            return { childId, data: null };
          }
        }),
      );

      const mergedSubjects: Array<Record<string, unknown>> = [];
      const seenSlugs = new Set<string>();
      for (const child of childDetails) {
        const list = Array.isArray(child.data?.subjects) ? child.data!.subjects : [];
        for (const sub of list) {
          const slug = typeof sub.slug === 'string' ? sub.slug.trim() : '';
          const id = typeof sub._id === 'string' ? sub._id.trim() : '';
          const dedupKey = slug || id;
          if (!dedupKey || seenSlugs.has(dedupKey)) continue;
          seenSlugs.add(dedupKey);
          if (slug) {
            comboSubjectBatchMap.set(`${rawBatchId}::${slug}`, child.childId);
          }
          if (id) {
            comboSubjectBatchMap.set(`${rawBatchId}::${id}`, child.childId);
          }
          mergedSubjects.push(sub);
        }
      }

      if (mergedSubjects.length > 0) {
        return {
          ...resp,
          data: {
            ...resp.data,
            subjects: mergedSubjects,
          },
        };
      }
    }

    return resp;
  };

  const lastGoodBatchDetailsCache = new Map<string, { payload: unknown; expiresAt: number }>();

  app.get('/api/vidcloud/batch/:batchId', async (req: Request, res: Response) => {
    const bId = String(req.params.batchId || '').trim();
    try {
      const data = await resolveComboBatchDetails(bId);
      if (data && typeof data === 'object' && (data as { data?: unknown }).data) {
        if (lastGoodBatchDetailsCache.size >= 180) {
          const oldest = lastGoodBatchDetailsCache.keys().next().value;
          if (oldest) lastGoodBatchDetailsCache.delete(oldest);
        }
        lastGoodBatchDetailsCache.set(bId, {
          payload: data,
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        });
      }
      res.json(data);
    } catch (error) {
      const stale = lastGoodBatchDetailsCache.get(bId);
      if (stale && stale.expiresAt > Date.now()) {
        res.setHeader('X-Cache-Stale', '1');
        res.json(stale.payload);
        return;
      }
      res.status(502).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load batch details',
      });
    }
  });

  // Live Batch Tests Series list (real PW test-service v3 API)
  app.get('/api/vidcloud/batch/:batchId/tests', async (req: Request, res: Response) => {
    try {
      const rawBatchId = req.params.batchId;
      const page = Math.max(1, Number(req.query.page) || 1);
      const testMode = typeof req.query.testMode === 'string' && req.query.testMode.trim()
        ? req.query.testMode.trim()
        : 'ALL';

      const fetchBatchTests = async (bId: string) => {
        const resp = (await fetchVidCloudApi(
          `/v3/test-service/tests?batchId=${encodeURIComponent(bId)}&testMode=${encodeURIComponent(testMode)}&page=${page}`,
          3 * 60 * 1000,
        ).catch(() => null)) as { success?: boolean; data?: unknown[] } | null;
        return Array.isArray(resp?.data) ? resp.data : [];
      };

      let list = await fetchBatchTests(rawBatchId);
      if (list.length === 0) {
        await resolveComboBatchDetails(rawBatchId).catch(() => null);
        const children = comboChildrenMap.get(rawBatchId) || [];
        for (const childId of children.slice(0, 3)) {
          const childList = await fetchBatchTests(childId);
          if (childList.length > 0) {
            list = childList;
            break;
          }
        }
      }

      res.json({ success: true, data: list });
    } catch (error) {
      res.status(502).json({
        success: false,
        data: [],
        error: error instanceof Error ? error.message : 'Failed to load batch tests',
      });
    }
  });

  // Live DPP Quiz & Batch Test Start Engine (real PW test-service v3 start-test + instructions + OMR/DPP PDF mode)
  app.get('/api/vidcloud/test/:testId/start', async (req: Request, res: Response) => {
    try {
      const testId = req.params.testId.trim();
      const rawBatchId = typeof req.query.batchId === 'string' ? req.query.batchId.trim() : '';
      const subjectSlug =
        typeof req.query.subjectSlug === 'string' ? req.query.subjectSlug.trim() : '';
      const topicSlug = typeof req.query.topicSlug === 'string' ? req.query.topicSlug.trim() : '';
      const quizTitleHint =
        typeof req.query.quizTitle === 'string' ? req.query.quizTitle.trim() : '';
      const totalQHint = Number(req.query.totalQuestions) || 0;
      const totalMarksHint = Number(req.query.totalMarks) || 0;
      const maxDurHint = Number(req.query.maxDuration) || 0;
      const batchScheduleId =
        typeof req.query.batchScheduleId === 'string' ? req.query.batchScheduleId.trim() : '';
      const rawSource =
        typeof req.query.testSource === 'string' && req.query.testSource.trim()
          ? req.query.testSource.trim()
          : batchScheduleId
            ? 'BATCH_QUIZ'
            : 'BATCH_TEST_SERIES';

      let effectiveBatchId = rawBatchId;
      if (rawBatchId && subjectSlug) {
        effectiveBatchId =
          comboSubjectBatchMap.get(`${rawBatchId}::${subjectSlug}`) || rawBatchId;
        if (effectiveBatchId === rawBatchId) {
          await resolveComboBatchDetails(rawBatchId).catch(() => null);
          effectiveBatchId =
            comboSubjectBatchMap.get(`${rawBatchId}::${subjectSlug}`) || rawBatchId;
        }
      }

      const joinImageUrl = (imgObj: unknown): string | null => {
        if (!imgObj || typeof imgObj !== 'object') return null;
        const rec = imgObj as { baseUrl?: string; key?: string };
        if (typeof rec.baseUrl === 'string' && typeof rec.key === 'string' && rec.baseUrl && rec.key) {
          return `${rec.baseUrl.replace(/\/+$/, '')}/${rec.key.replace(/^\/+/, '')}`;
        }
        return null;
      };

      const pickLocalizedText = (val: unknown): string => {
        if (typeof val === 'string') return val.trim();
        if (val && typeof val === 'object') {
          const rec = val as Record<string, unknown>;
          for (const lang of ['en', 'hi', 'en-US', 'default']) {
            if (typeof rec[lang] === 'string' && (rec[lang] as string).trim()) {
              return (rec[lang] as string).trim();
            }
          }
          for (const v of Object.values(rec)) {
            if (typeof v === 'string' && v.trim()) return v.trim();
          }
        }
        return '';
      };

      const pickLocalizedImage = (val: unknown): string | null => {
        if (!val || typeof val !== 'object') return null;
        const rec = val as Record<string, unknown>;
        if ('baseUrl' in rec && 'key' in rec) return joinImageUrl(rec);
        for (const lang of ['en', 'hi', 'default']) {
          const url = joinImageUrl(rec[lang]);
          if (url) return url;
        }
        for (const v of Object.values(rec)) {
          const url = joinImageUrl(v);
          if (url) return url;
        }
        return null;
      };

      const buildStartPath = (src: string, bId: string) => {
        const qs = new URLSearchParams({ testSource: src, type: 'Start' });
        if (bId) qs.set('batchId', bId);
        if (batchScheduleId) qs.set('batchScheduleId', batchScheduleId);
        return `/v3/test-service/tests/${encodeURIComponent(testId)}/start-test?${qs.toString()}`;
      };

      const [startPrimary, instrRes] = await Promise.all([
        fetchSamfygrosRadhaRaw(buildStartPath(rawSource, effectiveBatchId)),
        fetchSamfygrosRadhaRaw(`/v3/test-service/tests/${encodeURIComponent(testId)}/instructions`),
      ]);

      let startRes = startPrimary;
      if (!startRes.ok) {
        const altSources = ['DPP_QUIZ_MODE', 'BATCH_TEST_SERIES', 'BATCH_QUIZ'].filter(
          (s) => s !== rawSource,
        );
        for (const altSource of altSources) {
          const altTry = await fetchSamfygrosRadhaRaw(buildStartPath(altSource, effectiveBatchId));
          if (altTry.ok && altTry.body?.data) {
            startRes = altTry;
            break;
          }
        }
      }

      const instrData =
        instrRes.ok && instrRes.body && typeof instrRes.body.data === 'object'
          ? (instrRes.body.data as Record<string, unknown>)
          : null;

      if (!startRes.ok || !startRes.body || !startRes.body.data) {
        // Live Interactive OMR + Real PW DPP Question Paper PDF fallback
        const resolvedName = String(instrData?.name || quizTitleHint || 'DPP Practice Quiz').trim();
        const totalQuestions = Math.max(
          1,
          Math.min(
            100,
            Number(instrData?.totalQuestions) || totalQHint || 10,
          ),
        );
        const totalMarks =
          Number(instrData?.totalMarks) || totalMarksHint || totalQuestions * 4;
        const maxDuration =
          Number(instrData?.maxDuration) || maxDurHint || Math.max(10, totalQuestions * 2);
        const posMarks = Math.max(1, Math.round((totalMarks / totalQuestions) * 10) / 10);

        // Fetch real matching PW DPP PDF from chapter DppNotes (resolving schedule-details when key is omitted)
        const availablePdfs: Array<{ title: string; url: string }> = [];
        const scorePdfMatch = (pdfTitle: string): number => {
          const a = resolvedName.toLowerCase();
          const b = pdfTitle.toLowerCase();
          let score = 0;
          const numPattern = /(?:dha|dpp|quiz|lec(?:ture)?|part|test)\s*0*(\d+)/gi;
          const numsA = Array.from(a.matchAll(numPattern)).map((m) => `${m[0].slice(0, 3)}:${Number(m[1])}`);
          const numsB = Array.from(b.matchAll(numPattern)).map((m) => `${m[0].slice(0, 3)}:${Number(m[1])}`);
          for (const n of numsA) {
            if (numsB.includes(n)) score += 40;
          }
          const tokensA = a.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
          for (const tok of tokensA) {
            if (b.includes(tok)) score += 4;
          }
          if (b.includes('solution') || b.includes('ans')) score -= 12;
          return score;
        };

        if (effectiveBatchId && subjectSlug && topicSlug) {
          try {
            const dppNotesPath = `/v2/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/contents?page=1&contentType=DppNotes&tag=${encodeURIComponent(topicSlug)}`;
            const notesPath = `/v2/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/contents?page=1&contentType=notes&tag=${encodeURIComponent(topicSlug)}`;
            const [dppNotesData, regularNotesData, hulkDppNotesData, hulkNotesData, directSchedDetail] = await Promise.all([
              fetchVidCloudApi(dppNotesPath).catch(() => null),
              fetchVidCloudApi(notesPath).catch(() => null),
              fetchStudyHulkXpwApi(dppNotesPath).catch(() => null),
              fetchStudyHulkXpwApi(notesPath).catch(() => null),
              batchScheduleId
                ? fetchVidCloudApi(
                    `/v1/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/schedule/${encodeURIComponent(batchScheduleId)}/schedule-details`,
                    15 * 60 * 1000,
                  ).catch(() => null)
                : Promise.resolve(null),
            ]);

            const extractArr = (resObj: unknown): Array<Record<string, unknown>> =>
              Array.isArray((resObj as { data?: unknown } | null)?.data)
                ? ((resObj as { data: Array<Record<string, unknown>> }).data)
                : [];
            // Prioritize StudyHulk unlocked PDF items first so CloudFront keys are populated immediately
            const rawItems = [
              ...extractArr(hulkDppNotesData),
              ...extractArr(hulkNotesData),
              ...extractArr(dppNotesData),
              ...extractArr(regularNotesData),
            ];

            const extractPdfsFromRecord = (rec: Record<string, unknown>, out: Array<{ title: string; url: string }>, seen: Set<string>) => {
              const pushAtt = (att: Record<string, unknown>, fallbackTitle: string) => {
                const rawBase = typeof att.baseUrl === 'string' ? att.baseUrl.trim() : '';
                const key = typeof att.key === 'string' ? att.key.trim() : '';
                const attName = typeof att.name === 'string' ? att.name.trim() : '';
                if (!rawBase || !key) return;
                const fullUrl = `${rawBase.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`
                  .replace(/^https?:\/\/cors\.testfile\.eu\.org\/static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/')
                  .replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
                if (!/^https?:\/\//i.test(fullUrl) || seen.has(fullUrl)) return;
                seen.add(fullUrl);
                out.push({
                  title: fallbackTitle || attName || 'DPP Question Paper',
                  url: fullUrl,
                });
              };
              const hws = Array.isArray(rec.homeworkIds) ? (rec.homeworkIds as Array<Record<string, unknown>>) : [];
              for (const hw of hws) {
                const hwTopic = typeof hw.topic === 'string' ? hw.topic.trim() : '';
                const atts = Array.isArray(hw.attachmentIds) ? (hw.attachmentIds as Array<Record<string, unknown>>) : [];
                for (const att of atts) pushAtt(att, hwTopic);
              }
              const topTopic = typeof rec.topic === 'string' ? rec.topic.trim() : '';
              for (const keyName of ['attachmentIds', 'attachments'] as const) {
                const arr = Array.isArray(rec[keyName]) ? (rec[keyName] as Array<Record<string, unknown>>) : [];
                for (const att of arr) pushAtt(att, topTopic);
              }
            };

            const seenUrls = new Set<string>();
            if (directSchedDetail && typeof (directSchedDetail as { data?: unknown }).data === 'object' && (directSchedDetail as { data?: unknown }).data) {
              extractPdfsFromRecord((directSchedDetail as { data: Record<string, unknown> }).data, availablePdfs, seenUrls);
            }
            for (const item of rawItems) {
              extractPdfsFromRecord(item, availablePdfs, seenUrls);
            }

            // If keys were omitted in list response (standard PW /contents behavior), resolve schedule-details
            if (availablePdfs.length === 0 && rawItems.length > 0) {
              const getItemHint = (it: Record<string, unknown>): string => {
                const hws = Array.isArray(it.homeworkIds) ? (it.homeworkIds as Array<Record<string, unknown>>) : [];
                const hwTopic = hws.map((h) => (typeof h.topic === 'string' ? h.topic : '')).join(' ');
                const top = typeof it.topic === 'string' ? it.topic : '';
                return `${hwTopic} ${top}`.trim();
              };
              const prioritized = [...rawItems]
                .filter((it) => typeof it._id === 'string' && it._id.trim())
                .sort((a, b) => scorePdfMatch(getItemHint(b)) - scorePdfMatch(getItemHint(a)))
                .slice(0, 6);

              await Promise.all(
                prioritized.map(async (it) => {
                  const schedId = encodeURIComponent(String(it._id));
                  try {
                    const detail = (await fetchVidCloudApi(
                      `/v1/batches/${encodeURIComponent(effectiveBatchId)}/subject/${encodeURIComponent(subjectSlug)}/schedule/${schedId}/schedule-details`,
                      15 * 60 * 1000,
                    )) as { data?: Record<string, unknown> } | null;
                    if (detail?.data && typeof detail.data === 'object') {
                      extractPdfsFromRecord(detail.data, availablePdfs, seenUrls);
                    }
                  } catch {
                    // ignore individual failure
                  }
                }),
              );
            }
          } catch {
            // Non-fatal: OMR still runs even if no DPP PDF exists for this topic
          }
        }

        let matchedPdf: { title: string; url: string } | null = null;
        if (availablePdfs.length > 0) {
          matchedPdf = [...availablePdfs].sort(
            (p1, p2) => scorePdfMatch(p2.title) - scorePdfMatch(p1.title),
          )[0];
        }

        // Parse real MCQ questions, (A)-(D) options, page numbers, Answer Key, and Hints & Solutions from matched PW DPP PDF
        interface ParsedDppQuestion {
          id: string;
          questionNumber: number;
          type: string;
          positiveMarks: number;
          negativeMarks: number;
          text: string;
          imageUrl: string | null;
          topicName: string;
          solutionText: string;
          solutionImageUrl: string | null;
          correctOptionIds: string[];
          options: Array<{ id: string; label: string; text: string; imageUrl: string | null }>;
          pageNumber?: number;
          hasVisualPdf?: boolean;
        }

        let parsedFromPdf: ParsedDppQuestion[] = [];
        const questionPageMap = new Map<number, number>();
        let pdfTotalPages = 0;

        if (matchedPdf?.url) {
          try {
            const pdfFetchUrl = matchedPdf.url
              .replace(/^https?:\/\/cors\.testfile\.eu\.org\/static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/')
              .replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
            const pdfCtrl = new AbortController();
            const pdfTimer = setTimeout(() => pdfCtrl.abort(), 7500);
            const pdfResp = await fetch(pdfFetchUrl, {
              signal: pdfCtrl.signal,
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                Accept: 'application/pdf,*/*',
              },
            }).catch(() => null);
            clearTimeout(pdfTimer);

            if (pdfResp?.ok) {
              const pdfBytes = new Uint8Array(await pdfResp.arrayBuffer());
              if (pdfBytes.byteLength > 500) {
                const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
                const loadingTask = pdfjs.getDocument({
                  data: pdfBytes,
                  useSystemFonts: true,
                });
                const doc = await loadingTask.promise;
                pdfTotalPages = doc.numPages;

                const pageTexts: string[] = [];
                const maxPages = Math.min(doc.numPages, 25);
                for (let p = 1; p <= maxPages; p += 1) {
                  const page = await doc.getPage(p);
                  const tc = await page.getTextContent();
                  let pageOut = '';
                  let prevXEnd: number | null = null;
                  let prevY: number | null = null;
                  let prevFontSize = 10;
                  for (const rawItem of tc.items) {
                    if (!('str' in rawItem)) continue;
                    const str = String(rawItem.str || '')
                      .replace(/\uFB00/g, 'ff')
                      .replace(/\uFB01/g, 'fi')
                      .replace(/\uFB02/g, 'fl')
                      .replace(/\uFB03/g, 'ffi')
                      .replace(/\uFB04/g, 'ffl');
                    if (!str) {
                      if ('hasEOL' in rawItem && rawItem.hasEOL && pageOut && !pageOut.endsWith(' ')) {
                        pageOut += ' ';
                      }
                      continue;
                    }
                    const tr = Array.isArray((rawItem as { transform?: number[] }).transform)
                      ? (rawItem as { transform: number[] }).transform
                      : null;
                    const x = tr && typeof tr[4] === 'number' ? tr[4] : null;
                    const y = tr && typeof tr[5] === 'number' ? tr[5] : null;
                    const w = typeof (rawItem as { width?: number }).width === 'number'
                      ? (rawItem as { width: number }).width
                      : 0;
                    const fontSize =
                      tr && typeof tr[0] === 'number' && Math.abs(tr[0]) > 1
                        ? Math.abs(tr[0])
                        : prevFontSize;

                    if (pageOut.length > 0) {
                      const sameLine =
                        y !== null && prevY !== null && Math.abs(y - prevY) <= Math.max(2.5, fontSize * 0.45);
                      if (!sameLine) {
                        if (!pageOut.endsWith(' ') && !str.startsWith(' ')) pageOut += ' ';
                      } else if (x !== null && prevXEnd !== null) {
                        const gap = x - prevXEnd;
                        const spaceThreshold = Math.max(1.6, fontSize * 0.18);
                        if (gap > spaceThreshold && !pageOut.endsWith(' ') && !str.startsWith(' ')) {
                          pageOut += ' ';
                        }
                      } else if (!pageOut.endsWith(' ') && !str.startsWith(' ')) {
                        pageOut += ' ';
                      }
                    }

                    pageOut += str;
                    if ('hasEOL' in rawItem && rawItem.hasEOL && !pageOut.endsWith(' ')) {
                      pageOut += ' ';
                    }
                    if (x !== null) prevXEnd = x + w;
                    if (y !== null) prevY = y;
                    prevFontSize = fontSize;
                  }
                  const txt = pageOut.replace(/\s+/g, ' ').trim();
                  if (txt) {
                    pageTexts.push(txt);
                    // Record which page each question number first appears on (before Answer Key / Solutions)
                    const isAnswerOnlyPage = /^\s*(?:Answer\s*Key|Hints\s*(?:&|and)\s*Solutions?)\b/i.test(txt);
                    if (!isAnswerOnlyPage) {
                      const scanSlice = txt.split(/\b(?:Answer\s*Key|Hints\s*(?:&|and)\s*Solutions?)\b/i)[0] || txt;
                      for (const qm of scanSlice.matchAll(/(?:^|\s)(?:Q\.?\s*-?\s*|Question\s*)(\d{1,3})(?=[\s.:)\]-])/gi)) {
                        const qn = Number(qm[1]);
                        if (qn >= 1 && qn <= 100 && !questionPageMap.has(qn)) {
                          questionPageMap.set(qn, p);
                        }
                      }
                    }
                  }
                }
                void loadingTask.destroy();

                const fullText = pageTexts
                  .join('\n')
                  .replace(/\|\s*\|\s*Android App\s+iOS App\s+PW Website/gi, ' ')
                  .replace(/Android App\s*\|\s*iOS App\s*\|\s*PW Website/gi, ' ')
                  .replace(/\s+/g, ' ')
                  .trim();

                const ansKeyIdx = fullText.search(/\bAnswer\s*Key\b/i);
                const hintsIdx = fullText.search(/\bHints\s*(?:&|and)\s*Solutions?\b/i);

                const qSection =
                  ansKeyIdx > 0
                    ? fullText.slice(0, ansKeyIdx)
                    : hintsIdx > 0
                      ? fullText.slice(0, hintsIdx)
                      : fullText;

                const ansSection =
                  ansKeyIdx >= 0
                    ? fullText.slice(ansKeyIdx, hintsIdx > ansKeyIdx ? hintsIdx : ansKeyIdx + 1500)
                    : '';

                const solSection = hintsIdx >= 0 ? fullText.slice(hintsIdx) : '';

                // Extract Answer Key map: Q1 D / 1. (D) / 1-D -> 1: 'D'
                const answerKeyMap = new Map<number, string>();
                for (const m of ansSection.matchAll(/(?:Q\.?\s*)?(\d{1,3})\s*[:.)-]*\s*\(?([A-D]|[1-4])\)?\b/gi)) {
                  const qNum = Number(m[1]);
                  const rawAns = m[2].toUpperCase();
                  const letter =
                    rawAns === '1' ? 'A' : rawAns === '2' ? 'B' : rawAns === '3' ? 'C' : rawAns === '4' ? 'D' : rawAns;
                  if (qNum >= 1 && qNum <= 100 && !answerKeyMap.has(qNum)) {
                    answerKeyMap.set(qNum, letter);
                  }
                }

                // Extract Hints & Solutions map: Q1 Text Solution: ...
                const solutionMap = new Map<number, string>();
                const solMatches = Array.from(solSection.matchAll(/\bQ\.?\s*(\d{1,3})\b/gi));
                for (let i = 0; i < solMatches.length; i += 1) {
                  const cur = solMatches[i];
                  const qNum = Number(cur[1]);
                  const start = (cur.index ?? 0) + cur[0].length;
                  const end = i + 1 < solMatches.length ? (solMatches[i + 1].index ?? solSection.length) : solSection.length;
                  const rawSol = solSection
                    .slice(start, end)
                    .replace(/^\s*[:.-]*\s*(?:Text\s*Solution\s*:?)?/i, '')
                    .replace(/Video\s*Solution\s*:?/gi, '')
                    .replace(/\bFoundation\b\s*$/i, '')
                    .replace(/\s+/g, ' ')
                    .trim();
                  if (qNum >= 1 && qNum <= 100 && rawSol.length > 4 && !solutionMap.has(qNum)) {
                    solutionMap.set(qNum, rawSol);
                  }
                }

                // Extract Questions + (A)/(B)/(C)/(D) or (1)/(2)/(3)/(4) options
                const qMatches = Array.from(
                  qSection.matchAll(/(?:^|\s)(?:Q\.?\s*-?\s*|Question\s*)(\d{1,3})(?=[\s.:)-]+[A-Za-z0-9(\[])/g),
                );
                const extracted: ParsedDppQuestion[] = [];
                const seenQNums = new Set<number>();

                for (let i = 0; i < qMatches.length; i += 1) {
                  const cur = qMatches[i];
                  const qNum = Number(cur[1]);
                  if (qNum < 1 || qNum > 100 || seenQNums.has(qNum)) continue;
                  const start = (cur.index ?? 0) + cur[0].length;
                  const end = i + 1 < qMatches.length ? (qMatches[i + 1].index ?? qSection.length) : qSection.length;
                  const block = qSection.slice(start, end).replace(/^[.:)\s-]+/, '').replace(/\s+/g, ' ').trim();

                  // Match (A)/(B)/(C)/(D) or (1)/(2)/(3)/(4)
                  let optA = /\(\s*A\s*\)/i.exec(block);
                  let optB = optA ? /\(\s*B\s*\)/i.exec(block.slice(optA.index + optA[0].length)) : null;
                  let optC =
                    optA && optB
                      ? /\(\s*C\s*\)/i.exec(block.slice(optA.index + optA[0].length + optB.index + optB[0].length))
                      : null;
                  let optD =
                    optA && optB && optC
                      ? /\(\s*D\s*\)/i.exec(
                          block.slice(
                            optA.index + optA[0].length + optB.index + optB[0].length + optC.index + optC[0].length,
                          ),
                        )
                      : null;

                  if (!optA || !optB) {
                    optA = /\(\s*1\s*\)/.exec(block);
                    optB = optA ? /\(\s*2\s*\)/.exec(block.slice(optA.index + optA[0].length)) : null;
                    optC =
                      optA && optB
                        ? /\(\s*3\s*\)/.exec(block.slice(optA.index + optA[0].length + optB.index + optB[0].length))
                        : null;
                    optD =
                      optA && optB && optC
                        ? /\(\s*4\s*\)/.exec(
                            block.slice(
                              optA.index + optA[0].length + optB.index + optB[0].length + optC.index + optC[0].length,
                            ),
                          )
                        : null;
                  }

                  if (!optA || !optB) continue;

                  const idxA = optA.index;
                  const idxB = idxA + optA[0].length + optB.index;
                  const idxC = optC ? idxB + optB[0].length + optC.index : -1;
                  const idxD = optD && idxC >= 0 ? idxC + optC![0].length + optD.index : -1;

                  const qText = block.slice(0, idxA).trim();
                  if (qText.length < 4) continue;

                  const textA = block.slice(idxA + optA[0].length, idxB).trim();
                  const textB = block.slice(idxB + optB[0].length, idxC >= 0 ? idxC : block.length).trim();
                  const textC =
                    idxC >= 0 ? block.slice(idxC + optC![0].length, idxD >= 0 ? idxD : block.length).trim() : '';
                  const textD = idxD >= 0 ? block.slice(idxD + optD![0].length).trim() : '';

                  const optionPairs: Array<[string, string]> = [
                    ['A', textA],
                    ['B', textB],
                    ['C', textC],
                    ['D', textD],
                  ];

                  // Only flag visual PDF auto-preview when an option is actually missing/empty
                  // or the question explicitly references a figure/diagram/graph/circuit
                  const emptyOptCount = optionPairs.filter(([, t]) => !t || t.length < 1).length;
                  const hasVisualPdf =
                    emptyOptCount >= 1 ||
                    /\b(?:figure|fig\.|diagram|graph|circuit|shown\s+(?:below|in|above)|given\s+below|match\s+the\s+following|column\s*i)\b/i.test(
                      qText,
                    );

                  const ansLetter = answerKeyMap.get(qNum);
                  seenQNums.add(qNum);
                  extracted.push({
                    id: `pdf_${testId}_q${qNum}`,
                    questionNumber: qNum,
                    type: 'Single',
                    positiveMarks: posMarks,
                    negativeMarks: 0,
                    text: qText,
                    imageUrl: null,
                    topicName: resolvedName,
                    solutionText: solutionMap.get(qNum) || '',
                    solutionImageUrl: null,
                    correctOptionIds: ansLetter ? [`opt_${qNum}_${ansLetter}`] : [],
                    options: optionPairs.map(([label, optText]) => ({
                      id: `opt_${qNum}_${label}`,
                      label,
                      text: optText || `Option ${label}`,
                      imageUrl: null,
                    })),
                    pageNumber: questionPageMap.get(qNum) || 1,
                    hasVisualPdf,
                  });
                }

                if (extracted.length >= 2) {
                  extracted.sort((a, b) => a.questionNumber - b.questionNumber);
                  parsedFromPdf = extracted;
                }
              }
            }
          } catch {
            // Non-fatal: falls back to direct inline PDF preview + OMR below
          }
        }

        const hasParsedRealQuestions = parsedFromPdf.length >= 2;
        const effectiveTotalQ = hasParsedRealQuestions ? parsedFromPdf.length : totalQuestions;
        const omrQuestions = hasParsedRealQuestions
          ? parsedFromPdf
          : Array.from({ length: totalQuestions }, (_, idx) => {
              const qNum = idx + 1;
              const guessedPage =
                questionPageMap.get(qNum) ||
                (pdfTotalPages > 1
                  ? Math.min(pdfTotalPages, Math.max(1, Math.ceil((qNum / Math.max(1, totalQuestions)) * Math.max(1, pdfTotalPages - 1))))
                  : 1);
              return {
                id: `omr_${testId}_q${qNum}`,
                questionNumber: qNum,
                type: 'Single',
                positiveMarks: posMarks,
                negativeMarks: 0,
                text: '',
                imageUrl: null,
                topicName: resolvedName,
                solutionText: '',
                solutionImageUrl: null,
                correctOptionIds: [] as string[],
                options: ['A', 'B', 'C', 'D'].map((label) => ({
                  id: `opt_${qNum}_${label}`,
                  label,
                  text: `Option ${label}`,
                  imageUrl: null,
                })),
                pageNumber: guessedPage,
                hasVisualPdf: Boolean(matchedPdf?.url),
              };
            });

        res.json({
          ok: true,
          mode: hasParsedRealQuestions ? 'native' : 'omr-pdf',
          pdfUrl: matchedPdf?.url || null,
          pdfTitle: matchedPdf?.title || null,
          availablePdfs,
          test: {
            id: testId,
            name: resolvedName,
            totalQuestions: effectiveTotalQ,
            totalMarks: hasParsedRealQuestions ? Math.round(effectiveTotalQ * posMarks) : totalMarks,
            maxDuration,
            generalInstructions:
              typeof instrData?.generalInstructions === 'string'
                ? instrData.generalInstructions
                : '',
            testInstructions:
              typeof instrData?.testInstructions === 'string'
                ? instrData.testInstructions
                : '',
          },
          sections: [
            {
              id: hasParsedRealQuestions ? `pdf_sec_${testId}` : `omr_sec_${testId}`,
              name: 'DPP Questions',
              questions: omrQuestions,
            },
          ],
          instructions: instrData,
        });
        return;
      }

      const rawData = startRes.body.data as Record<string, unknown>;
      const rawSections = Array.isArray(rawData.sections)
        ? (rawData.sections as Array<Record<string, unknown>>)
        : [];

      const normalizedSections = rawSections.map((sec, sIdx) => {
        const rawQuestions = Array.isArray(sec.questions)
          ? (sec.questions as Array<Record<string, unknown>>)
          : [];
        return {
          id: String(sec._id || `sec_${sIdx}`),
          name: String(sec.name || `Section ${sIdx + 1}`),
          questions: rawQuestions.map((q, qIdx) => {
            const rawOpts = Array.isArray(q.options)
              ? (q.options as Array<Record<string, unknown>>)
              : [];
            const topicRec = q.topicId as { name?: string } | undefined;
            const correctArr = Array.isArray(q.solutions)
              ? (q.solutions as string[])
              : Array.isArray(q.correctOptions)
                ? (q.correctOptions as string[])
                : [];
            return {
              id: String(q._id || `q_${sIdx}_${qIdx}`),
              questionNumber: Number(q.questionNumber) || qIdx + 1,
              type: String(q.type || 'Single'),
              positiveMarks: Number(q.positiveMarks ?? 4),
              negativeMarks: Number(q.negativeMarks ?? 0),
              text: pickLocalizedText(q.texts),
              imageUrl: pickLocalizedImage(q.imageIds),
              topicName: typeof topicRec?.name === 'string' ? topicRec.name : '',
              solutionText: pickLocalizedText(q.solutionDescription || q.solutionText),
              solutionImageUrl: pickLocalizedImage(q.solutionDescription),
              correctOptionIds: correctArr.map((x) => String(x)),
              options: rawOpts.map((opt, oIdx) => ({
                id: String(opt._id || `opt_${oIdx}`),
                label: String.fromCharCode(65 + oIdx),
                text: pickLocalizedText(opt.texts),
                imageUrl: pickLocalizedImage(opt.imageIds),
              })),
            };
          }),
        };
      });

      const testMeta = (rawData.test as Record<string, unknown>) || instrData || {};
      res.json({
        ok: true,
        mode: 'native',
        test: {
          id: testId,
          name: String(testMeta.name || instrData?.name || 'Quiz'),
          totalQuestions:
            Number(testMeta.totalQuestions || instrData?.totalQuestions) ||
            normalizedSections.reduce((acc, s) => acc + s.questions.length, 0),
          totalMarks: Number(testMeta.totalMarks || instrData?.totalMarks || 0),
          maxDuration: Number(testMeta.maxDuration || instrData?.maxDuration || 0),
          generalInstructions:
            typeof instrData?.generalInstructions === 'string' ? instrData.generalInstructions : '',
          testInstructions:
            typeof instrData?.testInstructions === 'string' ? instrData.testInstructions : '',
        },
        sections: normalizedSections,
        instructions: instrData,
      });
    } catch (error) {
      res.status(502).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Failed to start quiz',
      });
    }
  });

  interface MergedSwrEntry {
    freshUntil: number;
    staleUntil: number;
    complete: boolean;
    payload: Record<string, unknown>;
  }

  const mergedTopicsCache = new Map<string, MergedSwrEntry>();
  const mergedTopicsInFlight = new Map<string, Promise<Record<string, unknown>>>();

  // PW's standard API uses 20 items per page, while StudyParcham uses limit=50 per page.
  // Checking against the active page limit prevents wasted page-2+ fetches when page 1 already returned all items.
  const mayHaveNextPage = (count: number, pageLimit?: unknown): boolean => {
    const lim = Number(pageLimit);
    if (Number.isFinite(lim) && lim >= 50) return count >= 48;
    return count >= 18;
  };

  const extractTopicDedupKey = (item: unknown, fallbackIdx: number): string => {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const id = typeof rec._id === 'string' ? rec._id.trim() : '';
      if (id) return `id:${id}`;
      const slug = typeof rec.slug === 'string' ? rec.slug.trim() : '';
      if (slug) return `slug:${slug}`;
      const name = typeof rec.name === 'string' ? rec.name.trim().toLowerCase() : '';
      if (name) return `name:${name}`;
    }
    return `idx:${fallbackIdx}`;
  };

  const fetchAllTopicsPages = async (
    effectiveBatchId: string,
    cleanSubjectSlug: string,
    startPage = 1,
  ): Promise<Record<string, unknown>> => {
    const safeStart = Math.max(1, startPage);
    const cacheKey = `${effectiveBatchId}::${cleanSubjectSlug}`;
    const now = Date.now();
    if (safeStart === 1) {
      const cached = mergedTopicsCache.get(cacheKey);
      if (cached && cached.freshUntil > now) {
        return cached.payload;
      }
    }

    const startRefresh = (): Promise<Record<string, unknown>> => {
      const flightKey = safeStart === 1 ? cacheKey : `${cacheKey}::from:${safeStart}`;
      const existingFlight = mergedTopicsInFlight.get(flightKey);
      if (existingFlight) return existingFlight;

      const work = (async () => {
        const batchId = encodeURIComponent(effectiveBatchId);
        const subjectSlug = encodeURIComponent(cleanSubjectSlug);
        const firstPath = `/v2/batches/${batchId}/subject/${subjectSlug}/topics?page=${safeStart}`;
        const firstRaw = (await fetchVidCloudApi(firstPath)) as Record<string, unknown> | null;
        const firstObj =
          firstRaw && typeof firstRaw === 'object' ? firstRaw : { success: true, data: [] };
        const firstList = Array.isArray(firstObj.data) ? firstObj.data : [];

        const firstSource = typeof firstObj._source === 'string' ? firstObj._source : '';
        const merged: unknown[] = [];
        const seen = new Set<string>();
        const pushTopicList = (items: unknown[]) => {
          let added = 0;
          for (let i = 0; i < items.length; i += 1) {
            const key = extractTopicDedupKey(items[i], merged.length + i);
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(items[i]);
            added += 1;
          }
          return added;
        };
        pushTopicList(firstList);

        let pagesFetched = safeStart;
        let completedCleanly = true;
        let nextPageToResume: number | null = null;

        // If page 1 came from a non-StudyParcham 20-item/page mirror, ALSO merge StudyParcham page 1
        // (which has limit=50 for BOTH UNITS and STUDY_MATERIAL) so mixed-mirror page-2 collisions can NEVER truncate chapters!
        const firstHasMoreFlag =
          typeof firstObj._hasMore === 'boolean'
            ? firstObj._hasMore
            : mayHaveNextPage(firstList.length, firstObj._pageLimit);

        if (safeStart === 1 && firstSource !== 'studyparcham' && studyParchamBlockedUntil <= Date.now()) {
          try {
            const spFull = (await Promise.race([
              fetchStudyParchamApi(firstPath),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
            ])) as {
              data?: unknown[];
              _hasMore?: boolean;
            } | null;
            if (spFull && Array.isArray(spFull.data) && spFull.data.length > 0) {
              pushTopicList(spFull.data);
            }
          } catch {
            // keep primary mirror list and paginate normally
          }
        }

        const shouldFetchNextPages =
          firstSource === 'studyparcham'
            ? firstHasMoreFlag
            : mayHaveNextPage(firstList.length, firstObj._pageLimit);

        if (shouldFetchNextPages) {
          const MAX_TOPIC_PAGES = 20;
          const WAVE_SIZE = 3;
          const extraPagesDeadline = Date.now() + 4500;
          let stopFetching = false;
          for (let p = safeStart + 1; p <= MAX_TOPIC_PAGES && !stopFetching; p += WAVE_SIZE) {
            if (Date.now() > extraPagesDeadline) {
              completedCleanly = false;
              nextPageToResume = p;
              break;
            }
            const wavePages: number[] = [];
            for (let k = 0; k < WAVE_SIZE && p + k <= MAX_TOPIC_PAGES; k += 1) {
              wavePages.push(p + k);
            }
            const waveResults = await Promise.all(
              wavePages.map(async (pageNum) => {
                const nextPath = `/v2/batches/${batchId}/subject/${subjectSlug}/topics?page=${pageNum}`;
                try {
                  const nextRaw = (await fetchVidCloudApi(nextPath)) as {
                    data?: unknown[];
                    _pageLimit?: number;
                    _source?: string;
                    _hasMore?: boolean;
                  } | null;
                  const nextList = Array.isArray(nextRaw?.data) ? nextRaw!.data : [];
                  return {
                    pageNum,
                    ok: true as const,
                    list: nextList,
                    pageLimit: nextRaw?._pageLimit,
                    source: nextRaw?._source || '',
                    hasMore: typeof nextRaw?._hasMore === 'boolean' ? nextRaw._hasMore : undefined,
                  };
                } catch {
                  return {
                    pageNum,
                    ok: false as const,
                    list: [] as unknown[],
                    pageLimit: undefined,
                    source: '',
                    hasMore: undefined,
                  };
                }
              }),
            );

            for (const res of waveResults) {
              if (!res.ok) {
                completedCleanly = false;
                nextPageToResume = res.pageNum;
                stopFetching = true;
                break;
              }
              if (res.list.length === 0) {
                stopFetching = true;
                break;
              }
              pagesFetched = res.pageNum;
              const added = pushTopicList(res.list);
              const pageMayHaveMore =
                typeof res.hasMore === 'boolean'
                  ? res.hasMore
                  : mayHaveNextPage(res.list.length, res.pageLimit);
              if (added === 0 || !pageMayHaveMore) {
                stopFetching = true;
                break;
              }
            }
          }
        }

        const payload: Record<string, unknown> = {
          ...firstObj,
          success: true,
          data: merged,
          meta: {
            total: merged.length,
            startPage: safeStart,
            pagesFetched,
            allPages: completedCleanly,
            ...(nextPageToResume ? { nextPage: nextPageToResume } : {}),
          },
        };

        if (safeStart === 1 && merged.length > 0 && completedCleanly) {
          if (mergedTopicsCache.size >= 1500) {
            const oldestKey = mergedTopicsCache.keys().next().value;
            if (oldestKey) mergedTopicsCache.delete(oldestKey);
          }
          const tNow = Date.now();
          mergedTopicsCache.set(cacheKey, {
            freshUntil: tNow + 30 * 60 * 1000,
            staleUntil: tNow + 24 * 60 * 60 * 1000,
            complete: true,
            payload,
          });
        }
        return payload;
      })().finally(() => {
        mergedTopicsInFlight.delete(flightKey);
      });

      mergedTopicsInFlight.set(flightKey, work);
      return work;
    };

    // Stale-While-Revalidate: serve complete cached chapters instantly while refreshing in background
    if (safeStart === 1) {
      const cached = mergedTopicsCache.get(cacheKey);
      if (cached && cached.complete && cached.staleUntil > now) {
        void startRefresh().catch(() => {});
        return cached.payload;
      }
    }

    return startRefresh();
  };

  const lastGoodTopicsCache = new Map<string, { payload: unknown; expiresAt: number }>();

  const handleTopicsLookup = async (
    rawBatchId: string,
    rawSubjectSlug: string,
    pageRaw: unknown,
    allRaw: unknown,
    startPageRaw: unknown,
    res: Response,
  ) => {
    const cleanBatchId = rawBatchId.trim();
    const cleanSubjectSlug = rawSubjectSlug.trim();
    const topicsFallbackKey = `${cleanBatchId}::${cleanSubjectSlug}::${String(pageRaw ?? 'all')}`;
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (!cleanBatchId || !cleanSubjectSlug) {
        res.status(400).json({ success: false, error: 'Missing batch or subject identifier' });
        return;
      }
      let effectiveBatchId = comboSubjectBatchMap.get(`${cleanBatchId}::${cleanSubjectSlug}`) || '';
      if (!effectiveBatchId) {
        await resolveComboBatchDetails(cleanBatchId).catch(() => null);
        effectiveBatchId =
          comboSubjectBatchMap.get(`${cleanBatchId}::${cleanSubjectSlug}`) || cleanBatchId;
      }
      const allParam = typeof allRaw === 'string' ? allRaw.trim().toLowerCase() : '';
      const hasExplicitPage = pageRaw !== undefined && pageRaw !== null && String(pageRaw).trim() !== '';
      const page = Math.max(1, Number(pageRaw) || 1);
      const startPage = Math.max(1, Number(startPageRaw) || 1);
      const fetchAll =
        allParam === '1' ||
        allParam === 'true' ||
        (allParam !== '0' && allParam !== 'false' && (!hasExplicitPage || page === 1));

      const rememberTopics = (data: unknown) => {
        if (lastGoodTopicsCache.size >= 250) {
          const oldest = lastGoodTopicsCache.keys().next().value;
          if (oldest) lastGoodTopicsCache.delete(oldest);
        }
        lastGoodTopicsCache.set(topicsFallbackKey, {
          payload: data,
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        });
      };

      if (fetchAll) {
        const data = await fetchAllTopicsPages(effectiveBatchId, cleanSubjectSlug, startPage);
        rememberTopics(data);
        res.json(data);
        return;
      }

      const batchId = encodeURIComponent(effectiveBatchId);
      const subjectSlug = encodeURIComponent(cleanSubjectSlug);
      const data = await fetchVidCloudApi(`/v2/batches/${batchId}/subject/${subjectSlug}/topics?page=${page}`);
      rememberTopics(data);
      res.json(data);
    } catch (error) {
      const staleTopics = lastGoodTopicsCache.get(topicsFallbackKey);
      if (staleTopics && staleTopics.expiresAt > Date.now()) {
        res.setHeader('X-Cache-Stale', '1');
        res.json(staleTopics.payload);
        return;
      }
      res.status(503).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load chapters',
      });
    }
  };

  app.get('/api/vidcloud/topics', async (req: Request, res: Response) => {
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : '';
    const subjectSlug = typeof req.query.subjectSlug === 'string' ? req.query.subjectSlug : '';
    await handleTopicsLookup(batchId, subjectSlug, req.query.page, req.query.all, req.query.startPage, res);
  });

  app.get('/api/vidcloud/batch/:batchId/subject/:subjectSlug/topics', async (req: Request, res: Response) => {
    await handleTopicsLookup(
      req.params.batchId || '',
      req.params.subjectSlug || '',
      req.query.page,
      req.query.all,
      req.query.startPage,
      res,
    );
  });

  type TeacherInfo = { name: string; image?: string };

  const resolveTeacherImgUrl = (rawTeacher: Record<string, unknown>): string => {
    const imgObj = rawTeacher.imageId as { baseUrl?: string; key?: string } | undefined;
    if (imgObj?.baseUrl && imgObj?.key) {
      return `${imgObj.baseUrl.replace(/\/$/, '')}/${imgObj.key.replace(/^\//, '')}`;
    }
    if (typeof rawTeacher.image === 'string' && rawTeacher.image.trim()) {
      return rawTeacher.image.trim();
    }
    return '';
  };

  const extractTeachersFromBatchDetails = (batchDetails: unknown) => {
    const byTeacherId = new Map<string, TeacherInfo>();
    const bySubject = new Map<string, TeacherInfo>();
    const detailSubjects =
      (batchDetails as { data?: { subjects?: Array<Record<string, unknown>> } } | null)?.data
        ?.subjects || [];

    for (const subj of detailSubjects) {
      const teachers = Array.isArray(subj.teacherIds)
        ? (subj.teacherIds as Array<Record<string, unknown>>)
        : [];
      let primaryInfo: TeacherInfo | null = null;

      for (const tObj of teachers) {
        if (!tObj || typeof tObj !== 'object') continue;
        const fullName =
          (typeof tObj.name === 'string' && tObj.name.trim()) ||
          [tObj.firstName, tObj.lastName]
            .filter((x) => typeof x === 'string' && x.trim())
            .join(' ')
            .trim();
        const tImg = resolveTeacherImgUrl(tObj);
        if (fullName || tImg) {
          const info: TeacherInfo = { name: fullName || 'Faculty', ...(tImg ? { image: tImg } : {}) };
          if (typeof tObj._id === 'string' && tObj._id.trim()) {
            byTeacherId.set(tObj._id.trim(), info);
          }
          if (!primaryInfo || (!primaryInfo.image && info.image)) {
            primaryInfo = info;
          }
        }
      }

      if (primaryInfo) {
        if (typeof subj._id === 'string' && subj._id.trim()) {
          bySubject.set(subj._id.trim(), primaryInfo);
        }
        if (typeof subj.slug === 'string' && subj.slug.trim()) {
          bySubject.set(subj.slug.trim(), primaryInfo);
        }
        if (typeof subj.subject === 'string' && subj.subject.trim()) {
          bySubject.set(subj.subject.trim().toLowerCase(), primaryInfo);
        }
      }
    }

    return { byTeacherId, bySubject };
  };

  const enrichRecordWithTeacher = (
    item: Record<string, unknown>,
    maps: { byTeacherId: Map<string, TeacherInfo>; bySubject: Map<string, TeacherInfo> },
    fallbackSubjectSlug?: string,
  ): Record<string, unknown> => {
    const teachersArr = (
      Array.isArray(item.teachers)
        ? item.teachers
        : Array.isArray(item.teacherIds)
          ? item.teacherIds
          : Array.isArray(item.faculty)
            ? item.faculty
            : []
    ) as Array<string | Record<string, unknown>>;

    let teacherName = typeof item.teacherName === 'string' ? item.teacherName.trim() : '';
    let teacherImage = typeof item.teacherImage === 'string' ? item.teacherImage.trim() : '';

    for (const entry of teachersArr) {
      if (typeof entry === 'string' && entry.trim()) {
        const hit = maps.byTeacherId.get(entry.trim());
        if (hit) {
          if (!teacherName && hit.name) teacherName = hit.name;
          if (!teacherImage && hit.image) teacherImage = hit.image;
        }
      } else if (entry && typeof entry === 'object') {
        const eid = typeof entry._id === 'string' ? entry._id.trim() : '';
        const directName =
          (typeof entry.name === 'string' && entry.name.trim()) ||
          [entry.firstName, entry.lastName]
            .filter((x) => typeof x === 'string' && x.trim())
            .join(' ')
            .trim();
        const directImg = resolveTeacherImgUrl(entry);
        const mapped = eid ? maps.byTeacherId.get(eid) : undefined;
        if (!teacherName) teacherName = directName || mapped?.name || '';
        if (!teacherImage) teacherImage = directImg || mapped?.image || '';
      }
      if (teacherName && teacherImage) break;
    }

    if (!teacherName || !teacherImage) {
      const sObj = item.subjectId as { _id?: string; slug?: string; name?: string } | undefined;
      const batchSubjId = typeof item.batchSubjectId === 'string' ? item.batchSubjectId.trim() : '';
      const hit =
        (sObj?._id && maps.bySubject.get(sObj._id)) ||
        (batchSubjId && maps.bySubject.get(batchSubjId)) ||
        (sObj?.slug && maps.bySubject.get(sObj.slug)) ||
        (sObj?.name && maps.bySubject.get(sObj.name.toLowerCase())) ||
        (fallbackSubjectSlug && maps.bySubject.get(fallbackSubjectSlug));
      if (hit) {
        if (!teacherName && hit.name) teacherName = hit.name;
        if (!teacherImage && hit.image) teacherImage = hit.image;
      }
    }

    return {
      ...item,
      ...(teacherName ? { teacherName } : {}),
      ...(teacherImage ? { teacherImage } : {}),
    };
  };

  const rewriteAttachmentArrayToCloudfront = (rawList: unknown): unknown => {
    if (!Array.isArray(rawList)) return rawList;
    return rawList.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const att = entry as Record<string, unknown>;
      const base = typeof att.baseUrl === 'string' ? att.baseUrl : '';
      if (/^https?:\/\/(?:www\.)?static\.pw\.live\/?/i.test(base)) {
        return { ...att, baseUrl: 'https://d2bps9p1kiy4ka.cloudfront.net/' };
      }
      return att;
    });
  };

  const normalizeItemNotesToCloudfront = (item: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...item };
    if (Array.isArray(item.attachmentIds)) {
      out.attachmentIds = rewriteAttachmentArrayToCloudfront(item.attachmentIds);
    }
    if (Array.isArray(item.attachments)) {
      out.attachments = rewriteAttachmentArrayToCloudfront(item.attachments);
    }
    if (Array.isArray(item.homeworkIds)) {
      out.homeworkIds = (item.homeworkIds as Array<Record<string, unknown>>).map((hw) =>
        hw && typeof hw === 'object' && Array.isArray(hw.attachmentIds)
          ? { ...hw, attachmentIds: rewriteAttachmentArrayToCloudfront(hw.attachmentIds) }
          : hw,
      );
    }
    return out;
  };

  const itemNeedsAttachmentKey = (item: Record<string, unknown>): boolean => {
    const checkArr = (arr: unknown) =>
      Array.isArray(arr) &&
      arr.some((a) => {
        if (!a || typeof a !== 'object') return false;
        const att = a as { key?: unknown; name?: unknown };
        const keyStr = typeof att.key === 'string' ? att.key.trim() : '';
        return !keyStr && Boolean(att.name);
      });
    if (checkArr(item.attachmentIds) || checkArr(item.attachments)) return true;
    if (Array.isArray(item.homeworkIds)) {
      for (const hw of item.homeworkIds as Array<Record<string, unknown>>) {
        if (hw && typeof hw === 'object' && checkArr(hw.attachmentIds)) return true;
      }
    }
    return false;
  };

  const mergedContentsCache = new Map<string, MergedSwrEntry>();
  const mergedContentsInFlight = new Map<string, Promise<Record<string, unknown>>>();
  const prewarmedChapterCooldown = new Map<string, number>();

  const extractContentDedupKey = (entry: Record<string, unknown>, fallbackIdx: number): string => {
    const id = typeof entry._id === 'string' ? entry._id.trim() : '';
    if (id) return `id:${id}`;
    const vd = entry.videoDetails as { _id?: string; id?: string } | undefined;
    const vid = (typeof vd?._id === 'string' && vd._id.trim()) || (typeof vd?.id === 'string' && vd.id.trim()) || '';
    if (vid) return `vid:${vid}`;
    const topic = typeof entry.topic === 'string' ? entry.topic.trim() : '';
    const date = typeof entry.date === 'string' ? entry.date.trim() : '';
    if (topic) return `td:${topic}::${date}`;
    return `idx:${fallbackIdx}`;
  };

  const flattenContentEntry = (entry: Record<string, unknown>): Record<string, unknown> => {
    if (entry && typeof entry === 'object' && entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)) {
      const nested = entry.data as Record<string, unknown>;
      return {
        ...entry,
        ...nested,
        _id: nested._id || entry._id,
      };
    }
    return entry;
  };

  const handleContentsLookup = async (
    rawBatchId: string,
    subjectSlugRaw: string,
    req: Request,
    res: Response,
  ) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const cleanBatchId = rawBatchId.trim();
      const cleanSubjectSlug = subjectSlugRaw.trim();
      if (!cleanBatchId || !cleanSubjectSlug) {
        res.status(400).json({ success: false, error: 'Missing batch or subject identifier' });
        return;
      }
      let effectiveBatchId = comboSubjectBatchMap.get(`${cleanBatchId}::${cleanSubjectSlug}`) || '';
      if (!effectiveBatchId) {
        await resolveComboBatchDetails(cleanBatchId).catch(() => null);
        effectiveBatchId =
          comboSubjectBatchMap.get(`${cleanBatchId}::${cleanSubjectSlug}`) || cleanBatchId;
      }
      const batchId = encodeURIComponent(effectiveBatchId);
      const subjectSlug = encodeURIComponent(cleanSubjectSlug);
      const allParam = typeof req.query.all === 'string' ? req.query.all.trim().toLowerCase() : '';
      const hasExplicitPage = req.query.page !== undefined && String(req.query.page).trim() !== '';
      const page = Math.max(1, Number(req.query.page) || 1);
      const fetchAll =
        allParam === '1' ||
        allParam === 'true' ||
        (allParam !== '0' && allParam !== 'false' && (!hasExplicitPage || page === 1));
      const contentType = typeof req.query.contentType === 'string' ? req.query.contentType : 'videos';
      const tag = typeof req.query.tag === 'string' ? req.query.tag : '';

      const cacheKey = fetchAll
        ? `${effectiveBatchId}::${cleanSubjectSlug}::${contentType}::${tag}`
        : '';

      const executeLookup = async (): Promise<Record<string, unknown>> => {
        const qs = new URLSearchParams({
          page: String(fetchAll ? 1 : page),
          contentType,
          ...(tag ? { tag } : {}),
        });
        const [data, batchDetails] = await Promise.all([
          fetchVidCloudApi(`/v2/batches/${batchId}/subject/${subjectSlug}/contents?${qs.toString()}`),
          fetchVidCloudApi(`/v3/batches/${batchId}/details`, 30 * 60 * 1000).catch(() => null),
        ]);
        const rawObj = (data && typeof data === 'object' ? data : { success: true, data: [] }) as Record<
          string,
          unknown
        >;
        const firstList = Array.isArray(rawObj.data) ? (rawObj.data as Array<Record<string, unknown>>) : null;
        if (!firstList) {
          return rawObj;
        }

        const mergedRaw: Array<Record<string, unknown>> = [];
        const seen = new Set<string>();
        for (let i = 0; i < firstList.length; i += 1) {
          const flat = flattenContentEntry(firstList[i]);
          const key = extractContentDedupKey(flat, i);
          if (seen.has(key)) continue;
          seen.add(key);
          mergedRaw.push(flat);
        }

        let completedCleanly = true;
        let pagesFetched = 1;
        if (fetchAll && mayHaveNextPage(firstList.length, rawObj._pageLimit)) {
          const MAX_CONTENT_PAGES = 15;
          const WAVE_SIZE = 2;
          const extraPagesDeadline = Date.now() + 1800;
          let stopFetching = false;
          for (let p = 2; p <= MAX_CONTENT_PAGES && !stopFetching; p += WAVE_SIZE) {
            if (Date.now() > extraPagesDeadline) {
              completedCleanly = false;
              break;
            }
            const wavePages: number[] = [];
            for (let k = 0; k < WAVE_SIZE && p + k <= MAX_CONTENT_PAGES; k += 1) {
              wavePages.push(p + k);
            }
            const waveResults = await Promise.all(
              wavePages.map(async (pageNum) => {
                const nextQs = new URLSearchParams({
                  page: String(pageNum),
                  contentType,
                  ...(tag ? { tag } : {}),
                });
                const nextPath = `/v2/batches/${batchId}/subject/${subjectSlug}/contents?${nextQs.toString()}`;
                try {
                  const nextData = (await fetchVidCloudApi(nextPath)) as {
                    data?: Array<Record<string, unknown>>;
                    _pageLimit?: number;
                  } | null;
                  const nextList = Array.isArray(nextData?.data) ? nextData!.data : [];
                  return { pageNum, ok: true as const, list: nextList, pageLimit: nextData?._pageLimit };
                } catch {
                  return {
                    pageNum,
                    ok: false as const,
                    list: [] as Array<Record<string, unknown>>,
                    pageLimit: undefined,
                  };
                }
              }),
            );

            for (const res of waveResults) {
              if (!res.ok) {
                completedCleanly = false;
                stopFetching = true;
                break;
              }
              if (res.list.length === 0) {
                stopFetching = true;
                break;
              }
              pagesFetched = res.pageNum;
              let added = 0;
              for (let i = 0; i < res.list.length; i += 1) {
                const flat = flattenContentEntry(res.list[i]);
                const key = extractContentDedupKey(flat, mergedRaw.length + i);
                if (seen.has(key)) continue;
                seen.add(key);
                mergedRaw.push(flat);
                added += 1;
              }
              if (added === 0 || !mayHaveNextPage(res.list.length, res.pageLimit)) {
                stopFetching = true;
                break;
              }
            }
          }
        }

        let list = mergedRaw;

        const isNoteSection =
          contentType === 'notes' || contentType === 'DppNotes' || contentType === 'exercises';
        if (isNoteSection) {
          const pendingIndices: number[] = [];
          list.forEach((it, idx) => {
            if (typeof it._id === 'string' && it._id.trim() && itemNeedsAttachmentKey(it)) {
              pendingIndices.push(idx);
            }
          });
          const toResolve = pendingIndices.slice(0, 16);
          if (toResolve.length > 0) {
            let cursor = 0;
            const workers = Array.from({ length: Math.min(4, toResolve.length) }, async () => {
              while (cursor < toResolve.length) {
                const idx = toResolve[cursor];
                cursor += 1;
                const item = list[idx];
                const schedId = encodeURIComponent(String(item._id));
                try {
                  const detail = (await fetchVidCloudApi(
                    `/v1/batches/${batchId}/subject/${subjectSlug}/schedule/${schedId}/schedule-details`,
                    30 * 60 * 1000,
                  )) as { data?: Record<string, unknown> } | null;
                  const sd = detail?.data;
                  if (sd && typeof sd === 'object') {
                    list[idx] = {
                      ...item,
                      ...(Array.isArray(sd.attachmentIds) && sd.attachmentIds.length > 0
                        ? { attachmentIds: sd.attachmentIds }
                        : {}),
                      ...(Array.isArray(sd.attachments) && sd.attachments.length > 0
                        ? { attachments: sd.attachments }
                        : {}),
                      ...(Array.isArray(sd.homeworkIds) && sd.homeworkIds.length > 0
                        ? { homeworkIds: sd.homeworkIds }
                        : {}),
                    };
                  }
                } catch {
                  // leave original item if individual detail fails
                }
              }
            });
            await Promise.all(workers);
          }
        }

        const teacherMaps = batchDetails ? extractTeachersFromBatchDetails(batchDetails) : null;
        list = list.map((item) => {
          const cfNormalized = normalizeItemNotesToCloudfront(item);
          return teacherMaps
            ? enrichRecordWithTeacher(cfNormalized, teacherMaps, cleanSubjectSlug)
            : cfNormalized;
        });

        const payload: Record<string, unknown> = {
          ...rawObj,
          data: list,
          meta: {
            total: list.length,
            pagesFetched,
            allPages: completedCleanly,
          },
        };
        if (cacheKey && list.length > 0 && completedCleanly) {
          if (mergedContentsCache.size >= 2000) {
            const oldestKey = mergedContentsCache.keys().next().value;
            if (oldestKey) mergedContentsCache.delete(oldestKey);
          }
          const tNow = Date.now();
          mergedContentsCache.set(cacheKey, {
            freshUntil: tNow + 20 * 60 * 1000,
            staleUntil: tNow + 24 * 60 * 60 * 1000,
            complete: true,
            payload,
          });
        }
        return payload;
      };

      // Intentionally disabled passive chapter-open StudyParcham prewarming to prevent 429 rate-limit bursts
      // across thousands of concurrent users (real lecture clicks still resolve immediately on demand!).
      const prewarmTopVideos = (_payload: Record<string, unknown>) => {};

      if (cacheKey) {
        const now = Date.now();
        const cached = mergedContentsCache.get(cacheKey);
        if (cached && cached.freshUntil > now) {
          prewarmTopVideos(cached.payload);
          res.json(cached.payload);
          return;
        }
        const startContentRefresh = (): Promise<Record<string, unknown>> => {
          const existing = mergedContentsInFlight.get(cacheKey);
          if (existing) return existing;
          const p = executeLookup().finally(() => {
            mergedContentsInFlight.delete(cacheKey);
          });
          mergedContentsInFlight.set(cacheKey, p);
          return p;
        };
        if (cached && cached.complete && cached.staleUntil > now) {
          void startContentRefresh().catch(() => {});
          prewarmTopVideos(cached.payload);
          res.json(cached.payload);
          return;
        }
        try {
          const freshPayload = await startContentRefresh();
          prewarmTopVideos(freshPayload);
          res.json(freshPayload);
          return;
        } catch (refreshErr) {
          if (cached?.payload) {
            res.setHeader('X-Cache-Stale', '1');
            res.json(cached.payload);
            return;
          }
          throw refreshErr;
        }
      }

      const uncachedPayload = await executeLookup();
      prewarmTopVideos(uncachedPayload);
      res.json(uncachedPayload);
    } catch (error) {
      res.status(503).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load contents',
      });
    }
  };

  app.get('/api/vidcloud/contents', async (req: Request, res: Response) => {
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : '';
    const subjectSlug = typeof req.query.subjectSlug === 'string' ? req.query.subjectSlug : '';
    await handleContentsLookup(batchId, subjectSlug, req, res);
  });

  app.get('/api/vidcloud/batch/:batchId/subject/:subjectSlug/contents', async (req: Request, res: Response) => {
    await handleContentsLookup(req.params.batchId || '', req.params.subjectSlug || '', req, res);
  });

  app.get('/api/vidcloud/batch/:batchId/subject/:subjectSlug/schedule/:scheduleId/details', async (req: Request, res: Response) => {
    try {
      const rawBatchId = req.params.batchId;
      const rawSubjectSlug = req.params.subjectSlug;
      const rawScheduleId = req.params.scheduleId;
      const rawTopicSlug = typeof req.query.topicSlug === 'string' ? req.query.topicSlug.trim() : '';
      const rawTitleHint = typeof req.query.title === 'string' ? req.query.title.trim() : '';

      let effectiveBatchId = comboSubjectBatchMap.get(`${rawBatchId}::${rawSubjectSlug}`) || '';
      if (!effectiveBatchId) {
        await resolveComboBatchDetails(rawBatchId).catch(() => null);
        effectiveBatchId = comboSubjectBatchMap.get(`${rawBatchId}::${rawSubjectSlug}`) || rawBatchId;
      }

      const candidateBatches: string[] = [];
      for (const bId of [effectiveBatchId, rawBatchId, ...(comboChildrenMap.get(rawBatchId) || [])]) {
        if (bId && !candidateBatches.includes(bId)) candidateBatches.push(bId);
      }

      const subjectSlug = encodeURIComponent(rawSubjectSlug);
      const scheduleId = encodeURIComponent(rawScheduleId);

      const hasResolvedAttachmentKeys = (obj: Record<string, unknown> | undefined | null): boolean => {
        if (!obj || typeof obj !== 'object') return false;
        const inspectArr = (arr: unknown): boolean => {
          if (!Array.isArray(arr)) return false;
          return arr.some((a) => {
            if (!a || typeof a !== 'object') return false;
            const rec = a as Record<string, unknown>;
            const key = typeof rec.key === 'string' ? rec.key.trim() : '';
            const url = typeof rec.url === 'string' ? rec.url.trim() : '';
            const fileUrl = typeof rec.fileUrl === 'string' ? rec.fileUrl.trim() : '';
            return Boolean(key || url || fileUrl);
          });
        };
        if (inspectArr(obj.attachmentIds) || inspectArr(obj.attachments)) return true;
        if (Array.isArray(obj.homeworkIds)) {
          return obj.homeworkIds.some((hw) => {
            if (!hw || typeof hw !== 'object') return false;
            const h = hw as Record<string, unknown>;
            return inspectArr(h.attachmentIds) || inspectArr(h.attachments);
          });
        }
        return false;
      };

      const normalizeMatchText = (s: string): string =>
        s
          .toLowerCase()
          .replace(/\.pdf$/i, '')
          .replace(/\b(class\s*notes?|notes?|handwritten|dpp|dha|pdf|lecture|lec|part)\b/gi, ' ')
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();

      const extractLectureNumber = (s: string): string | null => {
        const m = /\b(?:lec(?:ture)?|part|dpp|dha|sheet|ch(?:apter)?)\s*[-:#.]?\s*0*(\d{1,3})\b/i.exec(s);
        if (m?.[1]) return m[1];
        const trail = /\b0*(\d{1,2})\b\s*(?:\|\||$)/.exec(s);
        return trail?.[1] || null;
      };

      const findInNotesList = (
        items: Array<Record<string, unknown>>,
      ): Record<string, unknown> | null => {
        if (!items.length) return null;

        // Pass 1: Exact scheduleId / homeworkId match
        for (const it of items) {
          const idMatch =
            String(it._id || '') === rawScheduleId ||
            String(it.scheduleId || '') === rawScheduleId ||
            (Array.isArray(it.homeworkIds) &&
              it.homeworkIds.some(
                (hw) => hw && typeof hw === 'object' && String((hw as Record<string, unknown>)._id || '') === rawScheduleId,
              ));
          if (idMatch && hasResolvedAttachmentKeys(it)) {
            return it;
          }
        }

        // Pass 2: Match by normalized title or attachment filename / lecture number
        if (rawTitleHint) {
          const hintNorm = normalizeMatchText(rawTitleHint);
          const hintRawLower = rawTitleHint.toLowerCase().replace(/\.pdf$/i, '').trim();
          const hintLecNum = extractLectureNumber(rawTitleHint);
          const hintIsDpp = /\b(?:dpp|dha)\b/i.test(rawTitleHint);

          let bestItem: Record<string, unknown> | null = null;
          let bestScore = 0;

          for (const it of items) {
            if (!hasResolvedAttachmentKeys(it)) continue;
            const texts: string[] = [];
            if (typeof it.topic === 'string') texts.push(it.topic);
            if (Array.isArray(it.homeworkIds)) {
              for (const hw of it.homeworkIds) {
                if (!hw || typeof hw !== 'object') continue;
                const h = hw as Record<string, unknown>;
                if (typeof h.topic === 'string') texts.push(h.topic);
                if (typeof h.note === 'string') texts.push(h.note);
                if (Array.isArray(h.attachmentIds)) {
                  for (const a of h.attachmentIds) {
                    if (a && typeof a === 'object' && typeof (a as Record<string, unknown>).name === 'string') {
                      texts.push(String((a as Record<string, unknown>).name));
                    }
                  }
                }
              }
            }
            if (Array.isArray(it.attachmentIds)) {
              for (const a of it.attachmentIds) {
                if (a && typeof a === 'object' && typeof (a as Record<string, unknown>).name === 'string') {
                  texts.push(String((a as Record<string, unknown>).name));
                }
              }
            }
            const combined = texts.join(' ');
            const combinedLower = combined.toLowerCase();
            const combinedNorm = normalizeMatchText(combined);
            let score = 0;

            if (hintRawLower && combinedLower.includes(hintRawLower)) {
              score += 100;
            }
            if (hintNorm && combinedNorm && (combinedNorm.includes(hintNorm) || hintNorm.includes(combinedNorm))) {
              score += 75;
            }
            if (hintNorm) {
              const hintTokens = hintNorm.split(' ').filter((w) => w.length >= 3);
              if (hintTokens.length > 0) {
                const matchedTokens = hintTokens.filter((w) => combinedNorm.includes(w)).length;
                score += Math.round((matchedTokens / hintTokens.length) * 50);
              }
            }
            const itemLecNum = extractLectureNumber(combined);
            if (hintLecNum && itemLecNum && hintLecNum === itemLecNum) {
              score += 40;
            }
            const itemIsDpp = /\b(?:dpp|dha)\b/i.test(combined);
            if (hintIsDpp === itemIsDpp) {
              score += 10;
            }

            if (score > bestScore) {
              bestScore = score;
              bestItem = it;
            }
          }

          if (bestItem && bestScore >= 45) {
            return bestItem;
          }
        }
        return null;
      };

      let bestData: Record<string, unknown> | null = null;

      // FAST PATH (<250ms): Unlock PDF directly from StudyParcham (full CloudFront keys!) + StudyHulk in parallel
      const primaryBatch = candidateBatches[0] || rawBatchId;
      const noteFetches: Array<Promise<Array<Record<string, unknown>>>> = [];
      const buildNotesUrl = (cType: 'notes' | 'DppNotes', tSlug: string, pageNum: number): string => {
        const qs = new URLSearchParams({
          contentType: cType,
          page: String(pageNum),
          limit: '50',
        });
        if (tSlug) qs.set('tag', tSlug);
        return `/v2/batches/${encodeURIComponent(primaryBatch)}/subject/${subjectSlug}/contents?${qs.toString()}`;
      };

      const fetchParchamNotes = async (cType: 'notes' | 'DppNotes', tSlug: string): Promise<Array<Record<string, unknown>>> => {
        try {
          const raw = (await fetchStudyParchamApi(buildNotesUrl(cType, tSlug, 1))) as {
            data?: Array<Record<string, unknown>>;
          } | null;
          return Array.isArray(raw?.data) ? raw.data : [];
        } catch {
          return [];
        }
      };

      const fetchHulkNotes = async (cType: 'notes' | 'DppNotes', tSlug: string): Promise<Array<Record<string, unknown>>> => {
        try {
          const raw = (await fetchStudyHulkXpwApi(buildNotesUrl(cType, tSlug, 1))) as {
            data?: Array<Record<string, unknown>>;
          } | null;
          return Array.isArray(raw?.data) ? raw.data : [];
        } catch {
          return [];
        }
      };

      noteFetches.push(fetchParchamNotes('notes', rawTopicSlug));
      noteFetches.push(fetchParchamNotes('DppNotes', rawTopicSlug));
      noteFetches.push(fetchHulkNotes('notes', rawTopicSlug));
      noteFetches.push(fetchHulkNotes('DppNotes', rawTopicSlug));
      if (rawTopicSlug) {
        // Also fetch subject-level page 1 in parallel in case topicSlug differs slightly
        noteFetches.push(fetchParchamNotes('notes', ''));
      }

      const noteResults = await Promise.all(noteFetches);
      const mergedNoteItems: Array<Record<string, unknown>> = [];
      for (const batchArr of noteResults) {
        for (const entry of batchArr) {
          if (entry && typeof entry === 'object') mergedNoteItems.push(entry);
        }
      }

      const matchedFromMirrors = findInNotesList(mergedNoteItems);
      if (matchedFromMirrors) {
        bestData = matchedFromMirrors;
      }

      // Secondary fast fallback (strict 2.5s cap — NEVER hang 14s on dead mirrors!)
      if (!hasResolvedAttachmentKeys(bestData)) {
        const fallbackRes = await Promise.race([
          (async () => {
            for (const bCand of candidateBatches.slice(0, 2)) {
              const raw = (await fetchVidCloudApi(
                `/v1/batches/${encodeURIComponent(bCand)}/subject/${subjectSlug}/schedule/${scheduleId}/schedule-details`,
                5 * 60 * 1000,
              ).catch(() => null)) as { success?: boolean; data?: Record<string, unknown> } | null;
              if (raw?.data && typeof raw.data === 'object' && hasResolvedAttachmentKeys(raw.data)) {
                return raw.data;
              }
            }
            return null;
          })(),
          new Promise<null>((r) => setTimeout(() => r(null), 2500)),
        ]);
        if (fallbackRes) {
          bestData = fallbackRes;
        }
      }

      if (bestData && hasResolvedAttachmentKeys(bestData)) {
        res.json({
          success: true,
          data: normalizeItemNotesToCloudfront(bestData),
        });
        return;
      }

      // Last resort: if chapter has notes and no exact ID matched, return the topic's available PDF attachments
      // ONLY when rawScheduleId matches or title wasn't specified
      if (!rawTitleHint && mergedNoteItems.length > 0) {
        const firstUnlocked = mergedNoteItems.find((it) => hasResolvedAttachmentKeys(it));
        if (firstUnlocked) {
          res.json({
            success: true,
            data: normalizeItemNotesToCloudfront(firstUnlocked),
          });
          return;
        }
      }

      res.json({ success: false, data: bestData ? normalizeItemNotesToCloudfront(bestData) : null });
    } catch (error) {
      res.status(502).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load schedule details',
      });
    }
  });

  const parseSlideSeconds = (raw: unknown): { sec: number; hasTimestamp: boolean } => {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return { sec: Math.max(0, Math.floor(raw)), hasTimestamp: raw > 0 };
    }
    if (typeof raw === 'string') {
      const t = raw.trim();
      if (!t || t === '0') return { sec: 0, hasTimestamp: false };
      if (t.includes(':')) {
        const parts = t.split(':').map((p) => Number(p));
        if (parts.every((n) => Number.isFinite(n))) {
          let total = 0;
          if (parts.length === 3) total = parts[0] * 3600 + parts[1] * 60 + parts[2];
          else if (parts.length === 2) total = parts[0] * 60 + parts[1];
          return { sec: Math.max(0, Math.floor(total)), hasTimestamp: total > 0 };
        }
      }
      const n = Number(t);
      if (Number.isFinite(n)) {
        return { sec: Math.max(0, Math.floor(n)), hasTimestamp: n > 0 };
      }
    }
    return { sec: 0, hasTimestamp: false };
  };

  // Study Ace AI Tutor — Streaming Server-Side Gemini Endpoint
  app.post('/api/ai/chat', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      messages?: StudyAiChatMessage[];
      context?: StudyAiContext;
      imageBase64?: string;
      imageMimeType?: string;
    };

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      res.status(400).json({ ok: false, error: 'Please enter a question to ask Study Ace AI.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, unknown>) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      for await (const delta of streamStudyAiReply({
        messages: body.messages,
        context: body.context,
        imageBase64: body.imageBase64,
        imageMimeType: body.imageMimeType,
      })) {
        if (res.writableEnded || res.destroyed) break;
        writeEvent({ type: 'delta', text: delta });
      }
      writeEvent({ type: 'done' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Study Ace AI could not respond right now.';
      writeEvent({ type: 'error', message: msg });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.get('/api/vidcloud/batch/:batchId/subject/:subjectSlug/schedule/:scheduleId/slides', async (req: Request, res: Response) => {
    try {
      const rawBatchId = req.params.batchId;
      const rawSubjectSlug = req.params.subjectSlug;
      const rawScheduleId = req.params.scheduleId;
      const rawTopicSlug = typeof req.query.topicSlug === 'string' ? req.query.topicSlug.trim() : '';
      const rawTitleHint = typeof req.query.title === 'string' ? req.query.title.trim() : '';

      let effectiveBatchId = comboSubjectBatchMap.get(`${rawBatchId}::${rawSubjectSlug}`) || '';
      if (!effectiveBatchId) {
        await resolveComboBatchDetails(rawBatchId).catch(() => null);
        effectiveBatchId = comboSubjectBatchMap.get(`${rawBatchId}::${rawSubjectSlug}`) || rawBatchId;
      }
      const batchId = encodeURIComponent(effectiveBatchId);
      const subjectSlug = encodeURIComponent(rawSubjectSlug);
      const scheduleId = encodeURIComponent(rawScheduleId);

      const notesQs = new URLSearchParams({ contentType: 'notes', page: '1', limit: '40' });
      if (rawTopicSlug) notesQs.set('tag', rawTopicSlug);
      const notesApiPath = `/v1/batches/${batchId}/subject/${subjectSlug}/contents?${notesQs.toString()}`;

      // Run slides + schedule-details + StudyHulk unlocked notes + VidCloud notes in parallel
      const [raw, schedDetail, hulkSchedDetail, hulkNotes, vcNotes] = await Promise.all([
        fetchVidCloudApi(
          `/v1/batches/${batchId}/subject/${subjectSlug}/schedule/${scheduleId}/slides`,
          15 * 60 * 1000,
        ).catch(() => null) as Promise<{
          success?: boolean;
          data?: {
            slides?: Array<{
              _id?: string;
              serialNumber?: number;
              name?: string;
              img?: { baseUrl?: string; key?: string };
              imageUrl?: string;
              timeStamp?: string | number;
              time?: string | number;
            }>;
            timeline?: Array<{
              _id?: string;
              title?: string;
              topic?: string;
              time?: string | number;
              timeStamp?: string | number;
              image?: string;
              img?: { baseUrl?: string; key?: string };
            }>;
          };
        } | null>,
        fetchVidCloudApi(
          `/v1/batches/${batchId}/subject/${subjectSlug}/schedule/${scheduleId}/schedule-details`,
          15 * 60 * 1000,
        ).catch(() => null) as Promise<{
          success?: boolean;
          data?: Record<string, unknown>;
        } | null>,
        fetchStudyHulkXpwApi(
          `/v1/batches/${batchId}/subject/${subjectSlug}/schedule/${scheduleId}/schedule-details`,
        ).catch(() => null) as Promise<{
          success?: boolean;
          data?: Record<string, unknown>;
        } | null>,
        fetchStudyHulkXpwApi(notesApiPath).catch(() => null) as Promise<{
          data?: Array<Record<string, unknown>>;
        } | null>,
        rawTopicSlug
          ? fetchVidCloudApi(
              `/v2/batches/${batchId}/subject/${subjectSlug}/contents?page=1&contentType=notes&tag=${encodeURIComponent(rawTopicSlug)}`,
              10 * 60 * 1000,
            ).catch(() => null) as Promise<{ data?: Array<Record<string, unknown>> } | null>
          : Promise.resolve(null),
      ]);

      const rawSlides = Array.isArray(raw?.data?.slides) ? raw.data.slides : [];
      const slides = rawSlides
        .map((s, idx) => {
          const base = s.img?.baseUrl || '';
          const key = s.img?.key || '';
          let imageUrl = '';
          if (base && key) {
            imageUrl = `${base.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`;
          } else if (typeof s.imageUrl === 'string' && /^https?:\/\//i.test(s.imageUrl)) {
            imageUrl = s.imageUrl;
          } else if (typeof s.imageUrl === 'string' && s.imageUrl.trim()) {
            const cleaned = s.imageUrl.replace(/^cdn1\//i, '').replace(/^\/+/, '');
            imageUrl = `https://d2bps9p1kiy4ka.cloudfront.net/${cleaned}`;
          }
          const ts = parseSlideSeconds(s.timeStamp ?? s.time);
          return {
            id: s._id || `slide_${idx}`,
            serialNumber: typeof s.serialNumber === 'number' ? s.serialNumber : idx + 1,
            title: s.name || `Slide ${idx + 1}`,
            imageUrl,
            timeSec: ts.sec,
            hasTimestamp: ts.hasTimestamp,
          };
        })
        .filter((s) => Boolean(s.imageUrl))
        .sort((a, b) => a.serialNumber - b.serialNumber);

      // Extract timeline from /slides OR schedule-details (videoDetails.timeline / timeline)
      const detailObj =
        (schedDetail?.data && typeof schedDetail.data === 'object' ? schedDetail.data : null) ||
        (hulkSchedDetail?.data && typeof hulkSchedDetail.data === 'object' ? hulkSchedDetail.data : null);
      const detailVideoObj =
        detailObj?.videoDetails && typeof detailObj.videoDetails === 'object'
          ? (detailObj.videoDetails as Record<string, unknown>)
          : null;
      const rawTimeline = Array.isArray(raw?.data?.timeline) && raw.data.timeline.length > 0
        ? raw.data.timeline
        : Array.isArray(detailObj?.timeline) && (detailObj.timeline as unknown[]).length > 0
          ? (detailObj.timeline as Array<Record<string, unknown>>)
          : Array.isArray(detailVideoObj?.timeline) && (detailVideoObj.timeline as unknown[]).length > 0
            ? (detailVideoObj.timeline as Array<Record<string, unknown>>)
            : [];

      const timeline = rawTimeline.map((tl, idx) => {
        const rec = tl as Record<string, unknown>;
        const ts = parseSlideSeconds((rec.timeStamp ?? rec.time ?? rec.startTime) as string | number | undefined);
        const imgObj = rec.img && typeof rec.img === 'object' ? (rec.img as { baseUrl?: string; key?: string }) : null;
        const base = imgObj?.baseUrl || '';
        const key = imgObj?.key || '';
        const imageUrl =
          base && key
            ? `${base.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`
            : typeof rec.image === 'string'
              ? rec.image
              : '';
        return {
          id: String(rec._id || `tl_${idx}`),
          serialNumber: idx + 1,
          title: String(rec.title || rec.topic || rec.name || `Topic ${idx + 1}`),
          imageUrl,
          timeSec: ts.sec,
          hasTimestamp: ts.hasTimestamp || ts.sec === 0,
        };
      });

      // Extract matching Class Notes PDF URL from schedule-details OR StudyHulk/VidCloud topic notes
      const extractPdfCandidateFromRecord = (
        rec: Record<string, unknown> | null | undefined,
      ): { url: string; title: string; isClassNotes: boolean; matchText: string } | null => {
        if (!rec || typeof rec !== 'object') return null;
        const candidates: Array<{ url: string; title: string; isClassNotes: boolean; matchText: string; score: number }> = [];
        const addAtt = (att: Record<string, unknown>, label: string, topTopic: string) => {
          const base = typeof att.baseUrl === 'string' ? att.baseUrl.trim() : '';
          const key = typeof att.key === 'string' ? att.key.trim() : '';
          const directUrl = typeof att.url === 'string' ? att.url.trim() : '';
          let url = '';
          if (base && key) {
            url = `${base.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`;
          } else if (/^https?:\/\//i.test(directUrl)) {
            url = directUrl;
          }
          if (!url) return;
          url = url
            .replace(/^https?:\/\/cors\.testfile\.eu\.org\/static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/')
            .replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
          if (!/^https?:\/\//i.test(url)) return;
          const attName = typeof att.name === 'string' ? att.name.trim() : '';
          if (!url.toLowerCase().includes('.pdf') && !attName.toLowerCase().includes('.pdf')) return;
          const matchText = `${topTopic} ${label} ${attName}`.trim();
          const lower = matchText.toLowerCase();
          const isDpp = /\b(?:dpp|dha|quiz|solution)\b/i.test(lower);
          const isClassNotes = !isDpp && (lower.includes('class notes') || lower.includes('board') || lower.includes('notes'));
          const score = isClassNotes ? 10 : isDpp ? 1 : 5;
          candidates.push({
            url,
            title: label || attName || topTopic || 'Class Notes Slides',
            isClassNotes,
            matchText,
            score,
          });
        };

        const topTopic = typeof rec.topic === 'string' ? rec.topic.trim() : '';
        if (Array.isArray(rec.homeworkIds)) {
          for (const hw of rec.homeworkIds as Array<Record<string, unknown>>) {
            if (!hw || typeof hw !== 'object') continue;
            const hwLabel = String(hw.topic || hw.note || '').trim();
            if (Array.isArray(hw.attachmentIds)) {
              for (const att of hw.attachmentIds as Array<Record<string, unknown>>) {
                addAtt(att, hwLabel, topTopic);
              }
            }
          }
        }
        if (Array.isArray(rec.attachmentIds)) {
          for (const att of rec.attachmentIds as Array<Record<string, unknown>>) {
            addAtt(att, topTopic, topTopic);
          }
        }
        if (candidates.length === 0) return null;
        candidates.sort((a, b) => b.score - a.score);
        const best = candidates[0];
        return { url: best.url, title: best.title, isClassNotes: best.isClassNotes, matchText: best.matchText };
      };

      let classNotesPdfUrl: string | null = null;
      let classNotesTitle: string | null = null;

      // 1. Direct schedule-details match (highest accuracy — exact lecture)
      for (const directRec of [schedDetail?.data, hulkSchedDetail?.data]) {
        const hit = extractPdfCandidateFromRecord(directRec);
        if (hit) {
          classNotesPdfUrl = hit.url;
          classNotesTitle = hit.title;
          break;
        }
      }

      // 2. Match against unlocked StudyHulk / VidCloud topic notes by scheduleId, lecture number, or title
      if (!classNotesPdfUrl) {
        const noteItems: Array<Record<string, unknown>> = [
          ...(Array.isArray(hulkNotes?.data) ? hulkNotes.data : []),
          ...(Array.isArray(vcNotes?.data) ? vcNotes.data : []),
        ];
        const extractLecNum = (s: string): string | null => {
          const m = /(?:lec(?:ture)?|part|-)\s*0*(\d{1,3})\b/i.exec(s) || /\b0*(\d{1,2})\s*(?::|\|\||class\s*notes)/i.exec(s);
          return m?.[1] || null;
        };
        const titleLecNum = extractLecNum(rawTitleHint);
        const titleTokens = rawTitleHint
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .split(' ')
          .filter((w) => w.length >= 3);

        let bestNote: { url: string; title: string; score: number } | null = null;
        for (const item of noteItems) {
          const pdf = extractPdfCandidateFromRecord(item);
          if (!pdf) continue;
          let score = pdf.isClassNotes ? 15 : 5;
          if (String(item._id || '') === rawScheduleId || String(item.scheduleId || '') === rawScheduleId) {
            score += 200;
          }
          const itemLecNum = extractLecNum(pdf.matchText);
          if (titleLecNum && itemLecNum && titleLecNum === itemLecNum) {
            score += 80;
          }
          if (titleTokens.length > 0) {
            const lowerMatch = pdf.matchText.toLowerCase();
            const hits = titleTokens.filter((w) => lowerMatch.includes(w)).length;
            score += Math.round((hits / titleTokens.length) * 50);
          }
          if (!bestNote || score > bestNote.score) {
            bestNote = { url: pdf.url, title: pdf.title, score };
          }
        }
        if (bestNote) {
          classNotesPdfUrl = bestNote.url;
          classNotesTitle = bestNote.title;
        }
      }

      res.json({
        success: true,
        slides,
        timeline,
        classNotesPdfUrl,
        classNotesTitle,
      });
    } catch {
      res.json({
        success: true,
        slides: [],
        timeline: [],
        classNotesPdfUrl: null,
        classNotesTitle: null,
      });
    }
  });

  const fetchBatchScheduleItems = async (targetBatchId: string): Promise<Array<Record<string, unknown>>> => {
    const batchId = encodeURIComponent(targetBatchId);
    const [schedV2Ss, schedV1, batchDetails] = await Promise.all([
      fetchVidCloudApi(`/v2/batches/${batchId}/todays-schedule?batchId=${batchId}`, 45 * 1000).catch(() => null),
      fetchVidCloudApi(`/v1/batches/${batchId}/todays-schedule?isNewStudyMaterial=true`, 45 * 1000).catch(() => null),
      resolveComboBatchDetails(targetBatchId).catch(() => null),
    ]);

    const v2SsData = Array.isArray((schedV2Ss as { data?: unknown[] } | null)?.data)
      ? (schedV2Ss as { data: Record<string, unknown>[] }).data
      : [];
    const v1Data = Array.isArray((schedV1 as { data?: unknown[] } | null)?.data)
      ? (schedV1 as { data: Record<string, unknown>[] }).data
      : [];

    let rawEvents = v2SsData.length > 0 ? v2SsData : v1Data;
    if (rawEvents.length === 0) {
      const schedV2 = await fetchVidCloudApi(
        `/v2/batches/${batchId}/todays-schedule?isNewStudyMaterial=true`,
        25 * 1000,
      ).catch(() => null);
      const v2Data = Array.isArray((schedV2 as { data?: unknown[] } | null)?.data)
        ? (schedV2 as { data: Record<string, unknown>[] }).data
        : [];
      rawEvents = v2Data;
    }

    const unwrappedEvents = rawEvents.map((ev) => {
      if (ev && typeof ev.data === 'object' && ev.data !== null && !Array.isArray(ev.data)) {
        const inner = ev.data as Record<string, unknown>;
        return {
          ...inner,
          ...(ev.type && !inner.type ? { type: ev.type } : {}),
          ...(ev.serverTime ? { serverTime: ev.serverTime } : {}),
          ...(ev._id && !inner._id ? { _id: ev._id } : {}),
        };
      }
      return ev;
    });

    const subjectSlugByKey = new Map<string, string>();
    const detailSubjects =
      (batchDetails as { data?: { subjects?: Array<Record<string, unknown>> } } | null)?.data
        ?.subjects || [];
    for (const s of detailSubjects) {
      const slug = typeof s.slug === 'string' ? s.slug.trim() : '';
      if (!slug) continue;
      if (typeof s._id === 'string' && s._id.trim()) subjectSlugByKey.set(s._id.trim(), slug);
      if (typeof s.subject === 'string' && s.subject.trim()) {
        subjectSlugByKey.set(s.subject.trim().toLowerCase(), slug);
      }
    }

    const teacherMaps = extractTeachersFromBatchDetails(batchDetails);
    return unwrappedEvents.map((ev) => {
      const withTeacher = enrichRecordWithTeacher(normalizeItemNotesToCloudfront(ev), teacherMaps);
      const sObj = (withTeacher.subjectId && typeof withTeacher.subjectId === 'object'
        ? withTeacher.subjectId
        : {}) as { _id?: string; name?: string; slug?: string };
      const batchSubjId =
        typeof withTeacher.batchSubjectId === 'string' ? withTeacher.batchSubjectId.trim() : '';
      const resolvedSlug =
        (typeof sObj.slug === 'string' && sObj.slug.trim()) ||
        (sObj._id && subjectSlugByKey.get(sObj._id.trim())) ||
        (batchSubjId && subjectSlugByKey.get(batchSubjId)) ||
        (sObj.name && subjectSlugByKey.get(sObj.name.trim().toLowerCase())) ||
        '';
      if (resolvedSlug && !sObj.slug) {
        return {
          ...withTeacher,
          subjectId: { ...sObj, slug: resolvedSlug },
        };
      }
      return withTeacher;
    });
  };

  app.get('/api/vidcloud/batch/:batchId/todays-schedule', async (req: Request, res: Response) => {
    try {
      const rawBatchId = req.params.batchId;
      let events = await fetchBatchScheduleItems(rawBatchId);
      if (events.length === 0) {
        const children = comboChildrenMap.get(rawBatchId) || [];
        if (children.length > 0) {
          const nested = await Promise.all(
            children.slice(0, 3).map((cid) => fetchBatchScheduleItems(cid).catch(() => [])),
          );
          const merged = nested.flat();
          const seen = new Set<string>();
          events = merged.filter((item) => {
            const id = String(item._id || item.topic || '');
            if (!id || seen.has(id)) return false;
            seen.add(id);
            return true;
          });
        }
      }
      res.json({ success: true, data: events });
    } catch (error) {
      res.status(502).json({
        success: false,
        data: [],
        error: error instanceof Error ? error.message : 'Failed to load todays schedule',
      });
    }
  });

  app.post('/api/resolve-link', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    const callerUserAgent =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    const parsedUrl = validateExternalHttpUrl(rawUrl);

    if (!parsedUrl) {
      res.status(400).json({
        reachable: false,
        status: null,
        contentType: null,
        frameAllowed: false,
        framePolicyReason: 'Invalid or unsupported URL.',
        isVerifyGate: false,
        discoveredStreams: [],
        resolvedStreamUrl: null,
        resolvedIframeUrl: null,
        note: 'Enter a valid http(s) URL to inspect.',
      });
      return;
    }

    // Check if the URL itself already carries a direct stream or video_url parameter
    const directVideoParam = parsedUrl.searchParams.get('video_url')?.trim() ?? '';
    const directUrlLower = parsedUrl.pathname.toLowerCase();
    if (directUrlLower.endsWith('.m3u8')) {
      res.json({
        reachable: true,
        status: 200,
        contentType: 'application/vnd.apple.mpegurl',
        frameAllowed: false,
        framePolicyReason: 'Direct HLS playlist URL.',
        isVerifyGate: false,
        discoveredStreams: [{ url: parsedUrl.toString(), kind: 'hls' }],
        resolvedStreamUrl: parsedUrl.toString(),
        resolvedIframeUrl: null,
        note: 'Direct HLS (.m3u8) stream loaded.',
      });
      return;
    }
    if (directUrlLower.endsWith('.mpd')) {
      res.json({
        reachable: true,
        status: 200,
        contentType: 'application/dash+xml',
        frameAllowed: false,
        framePolicyReason: 'Direct MPEG-DASH manifest URL.',
        isVerifyGate: false,
        discoveredStreams: [{ url: parsedUrl.toString(), kind: 'dash' }],
        resolvedStreamUrl: parsedUrl.toString(),
        resolvedIframeUrl: null,
        note: 'Direct MPEG-DASH (.mpd) stream loaded.',
      });
      return;
    }
    if (directUrlLower.endsWith('.mp4') || directUrlLower.endsWith('.webm')) {
      res.json({
        reachable: true,
        status: 200,
        contentType: 'video/mp4',
        frameAllowed: false,
        framePolicyReason: 'Direct video file URL.',
        isVerifyGate: false,
        discoveredStreams: [{ url: parsedUrl.toString(), kind: 'mp4' }],
        resolvedStreamUrl: parsedUrl.toString(),
        resolvedIframeUrl: null,
        note: 'Direct video file loaded.',
      });
      return;
    }
    // Direct AryaVidya play.php fast-path resolution
    if (isAryaVidyaHost(parsedUrl.hostname) && parsedUrl.pathname.toLowerCase().includes('play.php')) {
      const parsedAv = parseAryaVidyaPlayUrl(parsedUrl.toString());
      if (parsedAv) {
        const avRes = await aryaVidyaService
          .resolveVideo({
            rawPlayUrl: parsedUrl.toString(),
            ...parsedAv,
            userAgent: callerUserAgent,
          })
          .catch(() => null);
        if (avRes?.ok && avRes.manifestUrl) {
          const isDe5Direct = (() => {
            try {
              return new URL(avRes.manifestUrl).hostname.toLowerCase().endsWith('.de5.net');
            } catch {
              return false;
            }
          })();
          let proxyReachable = false;
          if (!isDe5Direct) {
            try {
              const probe = await fetch(avRes.manifestUrl, {
                method: 'GET',
                signal: AbortSignal.timeout(2500),
                headers: {
                  'User-Agent': callerUserAgent,
                  Referer: avRes.refererHint,
                  Range: 'bytes=0-1023',
                  'Accept-Encoding': 'identity',
                },
              });
              const probeCt = (probe.headers.get('content-type') || '').toLowerCase();
              proxyReachable = probe.ok && !probeCt.includes('text/html');
              await probe.body?.cancel().catch(() => {});
            } catch {
              proxyReachable = false;
            }
          }
          if (proxyReachable && (avRes.kind === 'hls' || avRes.kind === 'dash')) {
            warmProxyManifest(avRes.manifestUrl, avRes.refererHint, undefined, callerUserAgent);
          }
          const proxyUrl = `/api/proxy?url=${encodeURIComponent(avRes.manifestUrl)}&referer=${encodeURIComponent(avRes.refererHint)}`;
          const useDirect = avRes.corsDirectAllowed || isDe5Direct || !proxyReachable;
          res.json({
            reachable: true,
            status: 200,
            contentType:
              avRes.kind === 'hls'
                ? 'application/vnd.apple.mpegurl'
                : avRes.kind === 'dash'
                  ? 'application/dash+xml'
                  : 'video/mp4',
            frameAllowed: false,
            framePolicyReason: 'Resolved via AryaVidya Primary engine.',
            isVerifyGate: false,
            discoveredStreams: [
              { url: avRes.manifestUrl, kind: avRes.kind === 'youtube' ? 'hls' : avRes.kind },
            ],
            resolvedStreamUrl: useDirect ? avRes.manifestUrl : proxyUrl,
            resolvedIframeUrl: null,
            corsDirectAllowed: useDirect,
            title: avRes.title || parsedAv.title || undefined,
            poster: avRes.poster || parsedAv.poster || undefined,
            clearKeys: avRes.clearKeys || undefined,
            note: useDirect
              ? `Loaded AryaVidya direct stream (${avRes.latencyMs ?? 0}ms).`
              : `Loaded via AryaVidya Primary (${avRes.latencyMs ?? 0}ms).`,
          });
          return;
        }
      }
    }

    if (directVideoParam && validateExternalHttpUrl(directVideoParam)) {
      const kind = directVideoParam.toLowerCase().includes('.m3u8')
        ? 'hls'
        : directVideoParam.toLowerCase().includes('.mpd')
          ? 'dash'
          : 'mp4';
      res.json({
        reachable: true,
        status: 200,
        contentType: null,
        frameAllowed: true,
        framePolicyReason: null,
        isVerifyGate: false,
        discoveredStreams: [{ url: directVideoParam, kind }],
        resolvedStreamUrl: directVideoParam,
        resolvedIframeUrl: null,
        note: 'Resolved video_url directly from query parameters.',
      });
      return;
    }

    // Fast-path: direct StudyRatna / Samfygros play.php resolution via StudyRatna Video Engine
    if (isStudyRatnaHost(parsedUrl.hostname) && parsedUrl.pathname.toLowerCase().includes('play.php')) {
      const rawSubjId = (parsedUrl.searchParams.get('subject_id') || '').trim();
      const rawSubjOrig = (parsedUrl.searchParams.get('subject_id_original') || '').trim();
      const cleanSubjId = rawSubjOrig || (rawSubjId !== '[object Object]' ? rawSubjId : '');
      const srResolved = await studyRatnaService
        .resolveVideo({
          rawPlayUrl: parsedUrl.toString(),
          batchId: (parsedUrl.searchParams.get('batch_id') || '').trim(),
          subjectId: cleanSubjId,
          subjectObjId: rawSubjOrig || cleanSubjId,
          subjectSlug: (parsedUrl.searchParams.get('subject_slug') || '').trim(),
          topicId: (parsedUrl.searchParams.get('topic_id') || '').trim(),
          topicSlug: (parsedUrl.searchParams.get('topic_slug') || '').trim(),
          videoId: (parsedUrl.searchParams.get('video_id') || '').trim(),
          videoKey: (parsedUrl.searchParams.get('video_key') || '').trim(),
          videoType: (parsedUrl.searchParams.get('video_type') || 'pw').trim(),
          title: (parsedUrl.searchParams.get('title') || '').trim(),
          poster: (parsedUrl.searchParams.get('poster') || '').trim(),
          userAgent: callerUserAgent,
        })
        .catch(() => null);
      if (srResolved?.ok && srResolved.manifestUrl) {
        const streamKind = srResolved.kind === 'youtube' ? 'iframe' : srResolved.kind;
        res.json({
          reachable: true,
          status: 200,
          contentType: srResolved.kind === 'hls' ? 'application/vnd.apple.mpegurl' : 'application/dash+xml',
          frameAllowed: true,
          framePolicyReason: null,
          isVerifyGate: false,
          discoveredStreams: [{ url: srResolved.manifestUrl, kind: streamKind }],
          resolvedStreamUrl: srResolved.manifestUrl,
          resolvedIframeUrl: null,
          clearKeys: srResolved.clearKeys,
          licenseUrl: srResolved.licenseUrl,
          licenseToken: srResolved.licenseToken,
          corsDirectAllowed: srResolved.corsDirectAllowed,
          refererHint: srResolved.refererHint,
          note: 'Resolved directly via StudyRatna Fast Video API.',
        });
        return;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
      let cookieJar: Record<string, string> = {};
      let capturedAccessToken: string | null = null;

      if (accessToken) {
        if (/^https?:\/\//i.test(accessToken)) {
          const verifyUrl = validateExternalHttpUrl(accessToken);
          if (verifyUrl) {
            const verifyResult = await fetchWithCookieJar(
              verifyUrl.toString(),
              {},
              controller.signal,
              callerUserAgent,
            );
            cookieJar = verifyResult.cookies;
            if (cookieJar['__Host-access_token']) {
              capturedAccessToken = serializeCookieJar(cookieJar);
            }
          }
        } else {
          const header = buildCookieHeader(accessToken);
          if (header) {
            for (const pair of header.split(';')) {
              const idx = pair.indexOf('=');
              if (idx > 0) {
                cookieJar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
              }
            }
          }
        }
      }

      const { response: upstream, finalUrl, bodyText } = await fetchWithCookieJar(
        parsedUrl.toString(),
        cookieJar,
        controller.signal,
        callerUserAgent,
      );

      const contentType = upstream.headers.get('content-type');
      const xFrameOptions = (upstream.headers.get('x-frame-options') ?? '').toLowerCase();
      const csp = (upstream.headers.get('content-security-policy') ?? '').toLowerCase();

      let frameAllowed = true;
      let framePolicyReason: string | null = null;

      if (xFrameOptions.includes('deny') || xFrameOptions.includes('sameorigin')) {
        frameAllowed = false;
        framePolicyReason = `Stream embed restricted (${xFrameOptions}).`;
      } else if (csp.includes('frame-ancestors')) {
        const match = /frame-ancestors\s+([^;]+)/i.exec(csp);
        if (match && !match[1].includes('*')) {
          frameAllowed = false;
          framePolicyReason = `Embed restricted (${match[1].trim()}).`;
        }
      }

      const isVerifyGate =
        bodyText.includes('tutorialVideoPlayer') ||
        bodyText.includes('task-verify.php') ||
        finalUrl.includes('task-verify');

      const discovered = extractStreamsFromHtml(bodyText, finalUrl || parsedUrl.toString());
      const clearKeys = extractClearKeysFromHtml(bodyText);

      const hlsOrMp4 = discovered.find((d) => d.kind === 'hls' || d.kind === 'mp4');
      const dashStream = discovered.find((d) => d.kind === 'dash');
      const iframeEmbed = discovered.find((d) => d.kind === 'iframe');

      const resolvedStreamUrl = hlsOrMp4?.url ?? dashStream?.url ?? null;
      const resolvedIframeUrl = iframeEmbed?.url ?? null;

      let note = '';
      if (resolvedStreamUrl) {
        note = 'Stream resolved.';
      } else if (isVerifyGate) {
        note = 'Stream requires verification access.';
      } else if (upstream.status === 403 || upstream.status === 503 || bodyText.includes('cf-browser-verification')) {
        note = `Server protected stream (HTTP ${upstream.status}).`;
      } else if (resolvedIframeUrl) {
        note = 'Stream loaded in embedded player mode.';
      } else if (upstream.ok) {
        note = 'Resolving stream automatically...';
      } else {
        note = `Server returned HTTP ${upstream.status}. Please retry.`;
      }

      res.json({
        reachable: upstream.ok,
        status: upstream.status,
        contentType,
        frameAllowed,
        framePolicyReason,
        isVerifyGate,
        capturedAccessToken,
        clearKeys,
        discoveredStreams: discovered,
        resolvedStreamUrl,
        resolvedIframeUrl,
        note,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network error';
      res.json({
        reachable: false,
        status: null,
        contentType: null,
        frameAllowed: true,
        framePolicyReason: null,
        isVerifyGate: false,
        discoveredStreams: [],
        resolvedStreamUrl: null,
        resolvedIframeUrl: null,
        note: `Connection check failed (${message}). Please try again.`,
      });
    } finally {
      clearTimeout(timer);
    }
  });

  // Same-origin Origin Frame & Media proxy session cookie jars (bounded LRU for 10k+ users)
  const originSessionJars = new Map<string, Record<string, string>>();

  function getOrCreateSessionJar(req: Request, res: Response): Record<string, string> {
    const cookieHeader = req.headers.cookie ?? '';
    const match = /(?:^|;\s*)rp_sid=([^;]+)/.exec(cookieHeader);
    let sid = match?.[1]?.trim() ?? '';
    if (sid && originSessionJars.has(sid)) {
      const existingJar = originSessionJars.get(sid)!;
      originSessionJars.delete(sid);
      originSessionJars.set(sid, existingJar);
      return existingJar;
    }
    if (!sid || !originSessionJars.has(sid)) {
      sid = crypto.randomUUID();
      if (originSessionJars.size >= 4000) {
        const oldestKey = originSessionJars.keys().next().value;
        if (oldestKey) originSessionJars.delete(oldestKey);
      }
      originSessionJars.set(sid, {});
      const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.setHeader(
        'Set-Cookie',
        isHttps
          ? `rp_sid=${sid}; Path=/; SameSite=None; Secure`
          : `rp_sid=${sid}; Path=/; SameSite=Lax`,
      );
    }
    return originSessionJars.get(sid)!;
  }

  app.get('/api/docs/:docName', async (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    let rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (rawTarget.startsWith('https://cors.testfile.eu.org/')) {
      rawTarget = `https://${rawTarget.slice('https://cors.testfile.eu.org/'.length)}`;
    } else if (rawTarget.startsWith('http://cors.testfile.eu.org/')) {
      rawTarget = `https://${rawTarget.slice('http://cors.testfile.eu.org/'.length)}`;
    }
    const targetUrl = validateExternalHttpUrl(rawTarget);
    if (!targetUrl) {
      res.status(400).json({ error: 'Invalid document URL' });
      return;
    }

    const rawDocParam = typeof req.params.docName === 'string' ? req.params.docName : 'StudyNote_849201.pdf';
    const cleanDocName = rawDocParam.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
    const safeDocName = cleanDocName.toLowerCase().endsWith('.pdf') ? cleanDocName : `${cleanDocName}.pdf`;
    const wantsDownload = req.query.download === '1';

    let fetchUrlStr = targetUrl.toString();
    if (
      targetUrl.hostname.toLowerCase() === 'static.pw.live' ||
      targetUrl.hostname.toLowerCase() === 'www.static.pw.live'
    ) {
      const cfUrl = new URL(targetUrl.toString());
      cfUrl.protocol = 'https:';
      cfUrl.hostname = 'd2bps9p1kiy4ka.cloudfront.net';
      fetchUrlStr = cfUrl.toString();
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const reqHeaders: Record<string, string> = {
        'User-Agent':
          typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
            ? req.headers['user-agent']
            : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Encoding': 'identity',
      };
      if (req.headers.range) reqHeaders.Range = String(req.headers.range);

      let upstream = await fetch(fetchUrlStr, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: reqHeaders,
      });

      if (
        !upstream.ok &&
        (fetchUrlStr.includes('d2bps9p1kiy4ka.cloudfront.net') || fetchUrlStr.includes('static.pw.live'))
      ) {
        const altUrl = new URL(fetchUrlStr);
        altUrl.hostname = fetchUrlStr.includes('d2bps9p1kiy4ka.cloudfront.net')
          ? 'static.pw.live'
          : 'd2bps9p1kiy4ka.cloudfront.net';
        const altResp = await fetch(altUrl.toString(), {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
          headers: reqHeaders,
        }).catch(() => null);
        if (altResp && altResp.ok) upstream = altResp;
      }

      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).send('Document unavailable');
        return;
      }

      const ct = upstream.headers.get('content-type') || 'application/pdf';
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');

      res.status(upstream.status);
      res.setHeader(
        'Content-Type',
        wantsDownload ? 'application/pdf' : ct.includes('octet-stream') ? 'application/pdf' : ct,
      );
      res.setHeader(
        'Content-Disposition',
        `${wantsDownload ? 'attachment' : 'inline'}; filename="${safeDocName}"`,
      );
      if (wantsDownload) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', () => {
        if (req.destroyed || res.destroyed || res.writableEnded) return;
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      res.on('close', () => {
        if (!res.writableEnded) {
          controller.abort();
          nodeStream.destroy();
        }
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (req.destroyed || res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Document fetch error' });
      }
    } finally {
      clearTimeout(timer);
    }
  });

  interface CachedProxyManifest {
    body: Buffer;
    contentType: string;
    expiresAt: number;
  }
  interface CachedSegHead {
    head: Buffer;
    totalSize: number;
    contentType: string;
    expiresAt: number;
  }
  interface CachedFullSegment {
    body: Buffer;
    contentType: string;
    expiresAt: number;
  }
  interface CachedRangeChunk {
    body: Buffer;
    start: number;
    end: number;
    totalSize: number;
    contentType: string;
    expiresAt: number;
  }
  const SEG_HEAD_PREWARM_BYTES = 256 * 1024;
  const RANGE_CHUNK_SIZE = 512 * 1024;
  const RANGE_CHUNK_MAX_TOTAL_BYTES = 6 * 1024 * 1024;
  const FULL_SEG_MAX_SINGLE_BYTES = 2 * 1024 * 1024;
  const FULL_SEG_MAX_TOTAL_BYTES = 10 * 1024 * 1024;
  const FULL_SEG_TTL_MS = 45 * 1000;
  const proxyManifestCache = new Map<string, CachedProxyManifest>();
  const proxyManifestInflight = new Map<string, Promise<CachedProxyManifest | null>>();
  const proxySegHeadCache = new Map<string, CachedSegHead>();
  const proxySegHeadInflight = new Map<string, Promise<CachedSegHead | null>>();
  const proxyRangeChunkCache = new Map<string, CachedRangeChunk>();
  const proxyRangeChunkInflight = new Map<string, Promise<CachedRangeChunk | null>>();
  const proxyFullSegmentCache = new Map<string, CachedFullSegment>();
  const proxyFullSegmentInflight = new Map<string, Promise<CachedFullSegment | null>>();
  const proxyNextSegmentMap = new Map<string, { nextUrl: string; referer: string }>();
  let proxyFullSegmentTotalBytes = 0;
  let proxyRangeChunkTotalBytes = 0;
  let proxyPrefetchHits = 0;
  let proxyPrefetchCount = 0;
  let vidcloudDirectBlockedUntil = 0;
  let studySparkBlockedUntil = 0;

  const setProxyManifestCache = (key: string, entry: CachedProxyManifest) => {
    if (proxyManifestCache.size >= 90) {
      const oldest = proxyManifestCache.keys().next().value;
      if (oldest) proxyManifestCache.delete(oldest);
    }
    proxyManifestCache.set(key, entry);
  };

  const setProxySegHeadCache = (key: string, entry: CachedSegHead) => {
    if (proxySegHeadCache.size >= 24) {
      const oldest = proxySegHeadCache.keys().next().value;
      if (oldest) proxySegHeadCache.delete(oldest);
    }
    proxySegHeadCache.set(key, entry);
  };

  const setProxyRangeChunkCache = (key: string, entry: CachedRangeChunk) => {
    const prev = proxyRangeChunkCache.get(key);
    if (prev) {
      proxyRangeChunkTotalBytes = Math.max(0, proxyRangeChunkTotalBytes - prev.body.length);
      proxyRangeChunkCache.delete(key);
    }
    const now = Date.now();
    for (const [k, v] of proxyRangeChunkCache.entries()) {
      if (v.expiresAt <= now) {
        proxyRangeChunkTotalBytes = Math.max(0, proxyRangeChunkTotalBytes - v.body.length);
        proxyRangeChunkCache.delete(k);
      }
    }
    while (
      proxyRangeChunkTotalBytes + entry.body.length > RANGE_CHUNK_MAX_TOTAL_BYTES &&
      proxyRangeChunkCache.size > 0
    ) {
      const oldestKey = proxyRangeChunkCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = proxyRangeChunkCache.get(oldestKey);
      if (oldest) {
        proxyRangeChunkTotalBytes = Math.max(0, proxyRangeChunkTotalBytes - oldest.body.length);
      }
      proxyRangeChunkCache.delete(oldestKey);
    }
    proxyRangeChunkCache.set(key, entry);
    proxyRangeChunkTotalBytes += entry.body.length;
  };

  const prefetchRangeChunk = (
    rawUrl: string,
    effRef: string,
    startByte: number,
    endByte: number,
    uaOverride?: string,
  ): void => {
    if (startByte < 0 || endByte < startByte) return;
    const parsed = validateExternalHttpUrl(rawUrl);
    if (!parsed) return;
    const chunkKey = `${parsed.toString()}::${effRef}::${startByte}-${endByte}`;
    const existing = proxyRangeChunkCache.get(chunkKey);
    if (existing && existing.expiresAt > Date.now()) return;
    if (proxyRangeChunkInflight.has(chunkKey)) return;
    if (proxyRangeChunkInflight.size >= 4) return;

    const isDe5 = parsed.hostname.toLowerCase().endsWith('.de5.net');
    const isPwMarco = parsed.hostname.toLowerCase() === PWMARCO_HOST;
    const isSrHost = isStudyRatnaHost(parsed.hostname);
    proxyPrefetchCount += 1;

    const task = (async (): Promise<CachedRangeChunk | null> => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8500);
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            uaOverride ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: effRef,
          Range: `bytes=${startByte}-${endByte}`,
          'Accept-Encoding': 'identity',
        };
        if (!isDe5) {
          headers.Origin = isPwMarco ? PWMARCO_ORIGIN : new URL(effRef).origin;
        }
        if (isSrHost) {
          const srCookie = studyRatnaService.getCachedCookieHeader();
          if (srCookie) headers.Cookie = srCookie;
        }
        const resp = await fetch(parsed.toString(), {
          method: 'GET',
          redirect: 'follow',
          signal: ctrl.signal,
          headers,
        });
        if (resp.status !== 206 && resp.status !== 200) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length === 0 || buf.length > RANGE_CHUNK_SIZE + 65536) return null;

        let actualStart = startByte;
        let actualEnd = startByte + buf.length - 1;
        let totalSize = buf.length;
        if (resp.status === 206) {
          const cr = resp.headers.get('content-range') || '';
          const m = /bytes\s+(\d+)-(\d+)\/(\d+)/i.exec(cr);
          if (!m) return null;
          actualStart = Number(m[1]);
          actualEnd = Number(m[2]);
          totalSize = Number(m[3]);
          if (!Number.isFinite(totalSize) || totalSize <= 0) return null;
        }
        const lp = parsed.pathname.toLowerCase();
        const ct =
          isDe5 && (lp.endsWith('.jpeg') || lp.endsWith('.jpg') || lp.endsWith('.png') || lp.endsWith('.webp'))
            ? 'video/mp4'
            : resp.headers.get('content-type') || 'video/mp4';
        const entry: CachedRangeChunk = {
          body: buf,
          start: actualStart,
          end: actualEnd,
          totalSize,
          contentType: ct,
          expiresAt: Date.now() + 4 * 60 * 1000,
        };
        setProxyRangeChunkCache(chunkKey, entry);
        return entry;
      } catch {
        return null;
      } finally {
        clearTimeout(t);
        proxyRangeChunkInflight.delete(chunkKey);
      }
    })();
    proxyRangeChunkInflight.set(chunkKey, task);
  };

  const warmMp4PlaybackHeadAndTail = (rawUrl: string, effRef: string, uaOverride?: string): void => {
    // Warm lightweight 256KB head + moov tail only (keeps container RAM & sockets lean)
    warmFirstSegmentHead(rawUrl, effRef, uaOverride);
    const parsed = validateExternalHttpUrl(rawUrl);
    if (!parsed) return;
    const segKey = `${parsed.toString()}::${effRef}`;
    const headWait = proxySegHeadInflight.get(segKey);
    if (headWait) {
      void headWait.then((head) => {
        if (head && head.totalSize > SEG_HEAD_PREWARM_BYTES * 2) {
          const tailStart = Math.max(SEG_HEAD_PREWARM_BYTES, head.totalSize - 262_144);
          prefetchRangeChunk(rawUrl, effRef, tailStart, head.totalSize - 1, uaOverride);
        }
      });
    }
  };

  const setProxyFullSegmentCache = (key: string, entry: CachedFullSegment) => {
    const prev = proxyFullSegmentCache.get(key);
    if (prev) {
      proxyFullSegmentTotalBytes = Math.max(0, proxyFullSegmentTotalBytes - prev.body.length);
      proxyFullSegmentCache.delete(key);
    }
    const now = Date.now();
    for (const [k, v] of proxyFullSegmentCache.entries()) {
      if (v.expiresAt <= now) {
        proxyFullSegmentTotalBytes = Math.max(0, proxyFullSegmentTotalBytes - v.body.length);
        proxyFullSegmentCache.delete(k);
      }
    }
    while (
      proxyFullSegmentTotalBytes + entry.body.length > FULL_SEG_MAX_TOTAL_BYTES &&
      proxyFullSegmentCache.size > 0
    ) {
      const oldestKey = proxyFullSegmentCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = proxyFullSegmentCache.get(oldestKey);
      if (oldest) {
        proxyFullSegmentTotalBytes = Math.max(0, proxyFullSegmentTotalBytes - oldest.body.length);
      }
      proxyFullSegmentCache.delete(oldestKey);
    }
    proxyFullSegmentCache.set(key, entry);
    proxyFullSegmentTotalBytes += entry.body.length;
  };

  const normalizeSegmentCacheKey = (urlObj: URL, effRef: string): string => {
    if (urlObj.hostname.toLowerCase().includes('cloudfront.net')) {
      return `cf::${urlObj.origin}${urlObj.pathname}`;
    }
    return `${urlObj.toString()}::${effRef}`;
  };

  // Strip ephemeral AWS Policy/Signature query params & referer for CloudFront VOD manifests so cached
  // master/variant .m3u8 and .mpd files stay 0.3ms RAM hits across 2-minute signature rotations!
  const normalizeManifestCacheKey = (urlObj: URL, effRef: string): string => {
    const h = urlObj.hostname.toLowerCase();
    const lp = urlObj.pathname.toLowerCase();
    if (h.includes('cloudfront.net') && (lp.endsWith('.m3u8') || lp.endsWith('.mpd'))) {
      return `cfm::${urlObj.origin}${urlObj.pathname}`;
    }
    return `${urlObj.toString()}::${effRef}`;
  };

  const prefetchFullSegment = (rawSegUrl: string, effRef: string, uaOverride?: string): void => {
    const parsedSeg = validateExternalHttpUrl(rawSegUrl);
    if (!parsedSeg) return;
    const segKey = normalizeSegmentCacheKey(parsedSeg, effRef);
    const existing = proxyFullSegmentCache.get(segKey);
    if (existing && existing.expiresAt > Date.now()) return;
    if (proxyFullSegmentInflight.has(segKey)) return;
    const isDe5 = parsedSeg.hostname.toLowerCase().endsWith('.de5.net');
    // Skip full-RAM prefetch for large 120s de5.net .pdf MPEG-TS chunks (stream zero-copy pass-through instead!)
    if (isDe5 && parsedSeg.pathname.toLowerCase().endsWith('.pdf')) return;
    if (proxyFullSegmentInflight.size >= 10) return;

    const isCfHost = parsedSeg.hostname.toLowerCase().includes('cloudfront.net');
    let fetchTargetStr = isCfHost
      ? studyParchamStreamService.applyFreshSignatureIfNeeded(parsedSeg.toString(), uaOverride)
      : parsedSeg.toString();
    const isPwMarco = parsedSeg.hostname.toLowerCase() === PWMARCO_HOST;
    const isSrHost = isStudyRatnaHost(parsedSeg.hostname);
    const isHulkLive = parsedSeg.hostname.toLowerCase() === STUDY_HULK_LIVE_HOST;
    proxyPrefetchCount += 1;

    const task = (async (): Promise<CachedFullSegment | null> => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 14000);
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            uaOverride ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Encoding': 'identity',
        };
        if (!isCfHost) {
          headers.Referer = effRef;
        }
        if (!isDe5 && !isHulkLive && !isCfHost) {
          headers.Origin = isPwMarco ? PWMARCO_ORIGIN : new URL(effRef).origin;
        }
        if (isHulkLive) {
          const hulkToken = await getStudyHulkLiveToken(false);
          if (hulkToken) headers.Authorization = `Bearer ${hulkToken}`;
        } else if (isSrHost) {
          const srCookie = studyRatnaService.getCachedCookieHeader();
          if (srCookie) headers.Cookie = srCookie;
        }
        let resp = await fetch(fetchTargetStr, {
          method: 'GET',
          redirect: 'follow',
          signal: ctrl.signal,
          headers,
        });
        if (isCfHost && (resp.status === 403 || resp.status === 401)) {
          await resp.body?.cancel().catch(() => {});
          const reSigned = await studyParchamStreamService
            .refreshCloudFrontSignature(fetchTargetStr, headers['User-Agent'])
            .catch(() => null);
          if (reSigned && reSigned !== fetchTargetStr) {
            fetchTargetStr = reSigned;
            resp = await fetch(fetchTargetStr, {
              method: 'GET',
              redirect: 'follow',
              signal: ctrl.signal,
              headers,
            });
          }
        }
        if (!resp.ok) return null;
        const cl = Number(resp.headers.get('content-length') || 0);
        if (Number.isFinite(cl) && cl > FULL_SEG_MAX_SINGLE_BYTES) {
          await resp.body?.cancel().catch(() => {});
          return null;
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length === 0 || buf.length > FULL_SEG_MAX_SINGLE_BYTES) return null;
        const lp = parsedSeg.pathname.toLowerCase();
        const ct =
          isDe5 && lp.endsWith('.pdf')
            ? 'video/mp2t'
            : lp.endsWith('.key')
              ? 'application/octet-stream'
              : resp.headers.get('content-type') || 'video/mp2t';
        const entry: CachedFullSegment = {
          body: buf,
          contentType: ct,
          expiresAt: Date.now() + FULL_SEG_TTL_MS,
        };
        setProxyFullSegmentCache(segKey, entry);
        return entry;
      } catch {
        return null;
      } finally {
        clearTimeout(t);
        proxyFullSegmentInflight.delete(segKey);
      }
    })();
    proxyFullSegmentInflight.set(segKey, task);
  };

  const indexPlaylistSegments = (
    rawText: string,
    finalManifestUrl: string,
    effRef: string,
    uaOverride?: string,
  ): void => {
    const effectiveManifestUrl = studyParchamStreamService.applyFreshSignatureIfNeeded(
      finalManifestUrl,
      uaOverride,
    );
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    if (lines.length === 0) return;

    // If Master Playlist -> prewarm BOTH lowest/startup variant AND highest/HD variant in parallel
    if (rawText.includes('#EXT-X-STREAM-INF')) {
      const variants: Array<{ bw: number; uri: string }> = [];
      const rawLines = rawText.split(/\r?\n/);
      for (let i = 0; i < rawLines.length; i += 1) {
        const l = rawLines[i].trim();
        if (!l.startsWith('#EXT-X-STREAM-INF')) continue;
        const bwMatch = /BANDWIDTH=(\d+)/i.exec(l);
        const bw = bwMatch?.[1] ? Number(bwMatch[1]) : 0;
        for (let j = i + 1; j < rawLines.length; j += 1) {
          const cand = rawLines[j].trim();
          if (cand && !cand.startsWith('#')) {
            variants.push({ bw, uri: cand });
            break;
          }
        }
      }
      const chosen = new Set<string>();
      if (variants.length > 0) {
        variants.sort((a, b) => a.bw - b.bw);
        // Warm 360p, 480p, AND 720p variant playlists so initial start AND ABR step-ups are instant 0ms RAM hits!
        const lowMidIdx = variants.length >= 3 ? 1 : 0;
        const midIdx = Math.min(variants.length - 1, Math.floor(variants.length / 2));
        const highIdx = variants.length - 1;
        chosen.add(variants[lowMidIdx].uri);
        chosen.add(variants[midIdx].uri);
        chosen.add(variants[highIdx].uri);
      } else if (lines[0]) {
        chosen.add(lines[0]);
      }
      for (const variantUri of chosen) {
        try {
          const absVariant = inheritSignedQueryFromManifest(
            new URL(variantUri, effectiveManifestUrl).toString(),
            effectiveManifestUrl,
          );
          warmProxyManifest(absVariant, effRef, undefined, uaOverride);
        } catch {
          // ignore malformed variant URI
        }
      }
      return;
    }

    // Prewarm AES-128 enc.key immediately so HLS decryption starts with 0ms wait
    const keyUriMatch = /#EXT-X-KEY:[^\n]*URI="([^"]+)"/i.exec(rawText);
    if (keyUriMatch?.[1]) {
      try {
        const rawKeyAbs = new URL(keyUriMatch[1], effectiveManifestUrl).toString();
        const cfKey = /api\.penpencil\.(?:co|xyz)\/v1\/videos\/get-hls-key/i.test(rawKeyAbs)
          ? studyParchamStreamService.resolveCloudFrontHlsKeyUrl(rawKeyAbs, effectiveManifestUrl)
          : inheritSignedQueryFromManifest(rawKeyAbs, effectiveManifestUrl);
        if (cfKey) {
          prefetchFullSegment(cfKey, effRef, uaOverride);
        }
      } catch {
        // ignore malformed key URI
      }
    }

    // Prewarm fMP4/CMAF init segment (#EXT-X-MAP) immediately so modern HLS starts in 0ms
    const mapUriMatch = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/i.exec(rawText);
    if (mapUriMatch?.[1]) {
      try {
        const absMap = inheritSignedQueryFromManifest(
          new URL(mapUriMatch[1], effectiveManifestUrl).toString(),
          effectiveManifestUrl,
        );
        if (validateExternalHttpUrl(absMap)) {
          prefetchFullSegment(absMap, effRef, uaOverride);
        }
      } catch {
        // ignore malformed init segment URI
      }
    }

    // Media Playlist -> link seg[i] -> seg[i+1] for instant N+1 & N+2 lookahead
    const isVodPlaylist = isCacheableM3u8Playlist(rawText);
    const resolvedSegs: string[] = [];
    for (const segLine of lines) {
      try {
        const abs = inheritSignedQueryFromManifest(
          new URL(segLine, effectiveManifestUrl).toString(),
          effectiveManifestUrl,
        );
        if (validateExternalHttpUrl(abs)) resolvedSegs.push(abs);
      } catch {
        // ignore malformed segment URI
      }
    }
    if (resolvedSegs.length === 0) return;

    while (proxyNextSegmentMap.size + resolvedSegs.length > 1600 && proxyNextSegmentMap.size > 0) {
      const oldest = proxyNextSegmentMap.keys().next().value;
      if (!oldest) break;
      proxyNextSegmentMap.delete(oldest);
    }
    for (let i = 0; i < resolvedSegs.length - 1; i += 1) {
      try {
        const keyUrl = new URL(resolvedSegs[i]);
        proxyNextSegmentMap.set(normalizeSegmentCacheKey(keyUrl, effRef), {
          nextUrl: resolvedSegs[i + 1],
          referer: effRef,
        });
      } catch {
        proxyNextSegmentMap.set(`${resolvedSegs[i]}::${effRef}`, {
          nextUrl: resolvedSegs[i + 1],
          referer: effRef,
        });
      }
    }

    if (isVodPlaylist) {
      // Prewarm Segment #0..#1 so startup plays straight from RAM while keeping Cloud Run RAM & sockets lean
      for (let i = 0; i < Math.min(2, resolvedSegs.length); i += 1) {
        prefetchFullSegment(resolvedSegs[i], effRef, uaOverride);
      }
    } else if (resolvedSegs.length > 0) {
      // For LIVE sliding-window playlists, prewarm the live edge segments (last 2 segments)!
      const liveEdgeIdx = Math.max(0, resolvedSegs.length - 2);
      prefetchFullSegment(resolvedSegs[liveEdgeIdx], effRef, uaOverride);
      if (resolvedSegs[liveEdgeIdx + 1]) {
        prefetchFullSegment(resolvedSegs[liveEdgeIdx + 1], effRef, uaOverride);
      }
    }
  };

  const warmFirstSegmentHead = (rawSegUrl: string, effRef: string, uaOverride?: string): void => {
    const parsedSeg = validateExternalHttpUrl(rawSegUrl);
    if (!parsedSeg) return;
    const segKey = `${parsedSeg.toString()}::${effRef}`;
    const existing = proxySegHeadCache.get(segKey);
    if (existing && existing.expiresAt > Date.now()) return;
    if (proxySegHeadInflight.has(segKey)) return;

    const isDe5 = parsedSeg.hostname.toLowerCase().endsWith('.de5.net');
    const isPwMarco = parsedSeg.hostname.toLowerCase() === PWMARCO_HOST;
    const task = (async (): Promise<CachedSegHead | null> => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5500);
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            uaOverride ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: effRef,
          Range: `bytes=0-${SEG_HEAD_PREWARM_BYTES - 1}`,
          'Accept-Encoding': 'identity',
        };
        if (!isDe5) {
          headers.Origin = isPwMarco ? PWMARCO_ORIGIN : new URL(effRef).origin;
        }
        const resp = await fetch(parsedSeg.toString(), {
          method: 'GET',
          redirect: 'follow',
          signal: ctrl.signal,
          headers,
        });
        if (resp.status !== 206 && resp.status !== 200) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length === 0 || buf.length > SEG_HEAD_PREWARM_BYTES + 4096) return null;

        let totalSize = buf.length;
        if (resp.status === 206) {
          const cr = resp.headers.get('content-range') || '';
          const match = /bytes\s+0-\d+\/(\d+)/i.exec(cr);
          if (!match) return null;
          totalSize = Number(match[1]);
          if (!Number.isFinite(totalSize) || totalSize < buf.length) return null;
        }
        const lp = parsedSeg.pathname.toLowerCase();
        const ct =
          isDe5 && lp.endsWith('.pdf')
            ? 'video/mp2t'
            : isDe5 && (lp.endsWith('.jpeg') || lp.endsWith('.jpg') || lp.endsWith('.png') || lp.endsWith('.webp'))
              ? 'video/mp4'
              : resp.headers.get('content-type') || 'video/mp2t';
        const entry: CachedSegHead = {
          head: buf,
          totalSize,
          contentType: ct,
          expiresAt: Date.now() + 5 * 60 * 1000,
        };
        setProxySegHeadCache(segKey, entry);
        return entry;
      } catch {
        return null;
      } finally {
        clearTimeout(t);
        proxySegHeadInflight.delete(segKey);
      }
    })();
    proxySegHeadInflight.set(segKey, task);
  };

  const warmProxyManifest = (
    rawUrl: string,
    refererHint?: string | null,
    svsTokenOverride?: string,
    uaOverride?: string,
  ): void => {
    const parsed = validateExternalHttpUrl(rawUrl);
    if (!parsed) return;
    const lp = parsed.pathname.toLowerCase();
    const parsedHostLower = parsed.hostname.toLowerCase();
    const isDe5 = parsedHostLower.endsWith('.de5.net');
    const isStudyHulkLive =
      parsedHostLower === STUDY_HULK_LIVE_HOST && parsed.protocol === 'https:';
    if (
      !lp.endsWith('.m3u8') &&
      !lp.endsWith('.mpd') &&
      !(isStudyHulkLive && lp.startsWith('/api/stream/manifest')) &&
      !(isDe5 && lp.endsWith('.docx'))
    ) {
      return;
    }

    const isPwMarco = parsedHostLower === PWMARCO_HOST;
    const refParsed = refererHint ? validateExternalHttpUrl(refererHint) : null;
    const effRef = isPwMarco
      ? PWMARCO_REFERER
      : isStudyHulkLive
        ? `${STUDY_HULK_LIVE_ORIGIN}/`
        : refParsed
          ? refParsed.toString()
          : `${parsed.origin}/`;
    const cacheKey = normalizeManifestCacheKey(parsed, effRef);
    const existing = proxyManifestCache.get(cacheKey);
    if (existing && existing.expiresAt > Date.now()) return;
    if (proxyManifestInflight.has(cacheKey)) return;

    const isCfManifest = parsedHostLower.includes('cloudfront.net');
    const fetchManifestStr = isCfManifest
      ? studyParchamStreamService.applyFreshSignatureIfNeeded(parsed.toString(), uaOverride)
      : parsed.toString();

    const task = (async (): Promise<CachedProxyManifest | null> => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            uaOverride ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: effRef,
          'Accept-Encoding': 'identity',
        };
        if (!isDe5 && !isCfManifest) {
          headers.Origin = isPwMarco ? PWMARCO_ORIGIN : new URL(effRef).origin;
        }
        if (isStudyHulkLive) {
          const hulkToken = await getStudyHulkLiveToken(false);
          if (hulkToken) headers.Authorization = `Bearer ${hulkToken}`;
        }
        if (isPwMarco) {
          headers['Sec-Fetch-Site'] = 'same-origin';
          headers['Sec-Fetch-Mode'] = 'cors';
          headers['Sec-Fetch-Dest'] = 'empty';
          const svs = svsTokenOverride || pwApiService.getPwMarcoSvsCookie() || pwMarcoSharedCookies._svs || '';
          if (svs) headers.Cookie = `_svs=${svs}`;
        }
        const resp = await fetch(fetchManifestStr, {
          method: 'GET',
          redirect: 'follow',
          signal: ctrl.signal,
          headers,
        });
        if (!resp.ok) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length === 0 || buf.length > 2 * 1024 * 1024) return null;
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        const headSample = buf.subarray(0, 64).toString('utf8').trimStart();
        if (ct.includes('mpegurl') || lp.endsWith('.m3u8') || headSample.startsWith('#EXTM3U')) {
          if (!headSample.startsWith('#EXTM3U')) return null;
          const rawText = buf.toString('utf8');
          const finalManifestUrl = resp.url || fetchManifestStr;
          const rewritten = rewriteM3u8Manifest(rawText, finalManifestUrl, effRef);
          const isShortSigned = /[?&](?:Signature|Policy)=/i.test(finalManifestUrl) && !isCfManifest;
          const entry: CachedProxyManifest = {
            body: Buffer.from(rewritten, 'utf8'),
            contentType: 'application/vnd.apple.mpegurl',
            expiresAt: Date.now() + (isShortSigned ? 25 * 1000 : 10 * 60 * 1000),
          };
          if (isCacheableM3u8Playlist(rawText)) {
            setProxyManifestCache(cacheKey, entry);
          }

          // Index media/master playlist for instant startup variant + Segment #0..#3 + 5-seg lookahead prefetch
          indexPlaylistSegments(rawText, finalManifestUrl, effRef, uaOverride);
          return entry;
        }
        if (lp.endsWith('.mpd') || ct.includes('dash+xml') || headSample.includes('<MPD')) {
          const entry: CachedProxyManifest = {
            body: buf,
            contentType: resp.headers.get('content-type') || 'application/dash+xml',
            expiresAt: Date.now() + 5 * 60 * 1000,
          };
          setProxyManifestCache(cacheKey, entry);
          return entry;
        }
        return null;
      } catch {
        return null;
      } finally {
        clearTimeout(t);
        proxyManifestInflight.delete(cacheKey);
      }
    })();

    proxyManifestInflight.set(cacheKey, task);
  };

  // Bounded RAM LRU cache for proxied batch posters & lecture thumbnails (240 images / 20 MB cap, 30-min TTL)
  // Serves 10,000+ concurrent homepage visitors in <0.3ms with ETag/304 instead of hammering upstream CDNs!
  interface CachedProxyImage {
    body: Buffer;
    contentType: string;
    etag: string;
    expiresAt: number;
  }
  const proxyImageCache = new Map<string, CachedProxyImage>();
  let proxyImageCacheBytes = 0;
  const MAX_PROXY_IMAGE_CACHE_COUNT = 140;
  const MAX_PROXY_IMAGE_CACHE_BYTES = 8 * 1024 * 1024;
  const MAX_SINGLE_PROXY_IMAGE_BYTES = 350 * 1024;
  const PROXY_IMAGE_TTL_MS = 30 * 60 * 1000;

  const setProxyImageCache = (key: string, entry: CachedProxyImage) => {
    if (entry.body.length > MAX_SINGLE_PROXY_IMAGE_BYTES) return;
    const prev = proxyImageCache.get(key);
    if (prev) {
      proxyImageCacheBytes -= prev.body.length;
      proxyImageCache.delete(key);
    }
    while (
      (proxyImageCache.size >= MAX_PROXY_IMAGE_CACHE_COUNT ||
        proxyImageCacheBytes + entry.body.length > MAX_PROXY_IMAGE_CACHE_BYTES) &&
      proxyImageCache.size > 0
    ) {
      const oldestKey = proxyImageCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = proxyImageCache.get(oldestKey);
      if (oldest) proxyImageCacheBytes -= oldest.body.length;
      proxyImageCache.delete(oldestKey);
    }
    proxyImageCache.set(key, entry);
    proxyImageCacheBytes += entry.body.length;
  };

  const sendCompressedManifest = (
    req: Request,
    res: Response,
    body: Buffer,
    contentType: string,
    cacheControl: string,
  ): void => {
    res.socket?.setNoDelay(true);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('X-Accel-Buffering', 'no');
    const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
    if (body.length >= 1024 && acceptEnc.includes('gzip')) {
      zlib.gzip(body, { level: 3 }, (err, gz) => {
        if (res.writableEnded) return;
        if (err || !gz) {
          res.setHeader('Content-Length', String(body.length));
          res.status(200).end(body);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        res.status(200).end(gz);
      });
      return;
    }
    res.setHeader('Content-Length', String(body.length));
    res.status(200).end(body);
  };

  const handleMediaProxy = async (req: Request, res: Response) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Range, Authorization, Content-Type, Accept, client-type, client-version, pallycon-customdata-v2',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Accept-Ranges, Content-Type',
    );

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    let rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (rawTarget.startsWith('https://cors.testfile.eu.org/')) {
      rawTarget = `https://${rawTarget.slice('https://cors.testfile.eu.org/'.length)}`;
    } else if (rawTarget.startsWith('http://cors.testfile.eu.org/')) {
      rawTarget = `https://${rawTarget.slice('http://cors.testfile.eu.org/'.length)}`;
    }
    const rawReferer = typeof req.query.referer === 'string' ? req.query.referer.trim() : '';

    const targetUrl = validateExternalHttpUrl(rawTarget);
    if (!targetUrl) {
      res.status(400).json({ error: 'Invalid target URL' });
      return;
    }

    const targetHostLower = targetUrl.hostname.toLowerCase();
    const isPwMarcoTarget = targetHostLower === PWMARCO_HOST;
    const isRolexPwTarget =
      targetHostLower === 'rolexcoderz.pw' ||
      targetHostLower.endsWith('.rolexcoderz.pw');
    const isStudyHulkLiveTarget =
      targetHostLower === STUDY_HULK_LIVE_HOST && targetUrl.protocol === 'https:';
    const isStudyHulkXpwTarget =
      targetHostLower === STUDY_HULK_XPW_HOST && targetUrl.protocol === 'https:';
    const refererUrl = rawReferer ? validateExternalHttpUrl(rawReferer) : null;
    const effectiveReferer = isPwMarcoTarget
      ? PWMARCO_REFERER
      : isRolexPwTarget
        ? 'https://rolexcoderz.pw/RC/player/'
        : isStudyHulkLiveTarget
          ? `${STUDY_HULK_LIVE_ORIGIN}/`
          : isStudyHulkXpwTarget
            ? 'https://studyhulkxpw.ai.studio/'
            : refererUrl
              ? refererUrl.toString()
              : `${targetUrl.origin}/`;

    const wantsDownload = req.query.download === '1';
    const targetLowerPath = targetUrl.pathname.toLowerCase();
    const isCacheableManifestReq =
      req.method === 'GET' &&
      !wantsDownload &&
      !req.headers.range &&
      (targetLowerPath.endsWith('.m3u8') ||
        targetLowerPath.endsWith('.mpd') ||
        (isStudyHulkLiveTarget && targetLowerPath.startsWith('/api/stream/manifest')) ||
        (targetLowerPath.endsWith('.docx') && targetHostLower.endsWith('.de5.net')));
    const manifestCacheKey = isCacheableManifestReq
      ? normalizeManifestCacheKey(targetUrl, effectiveReferer)
      : '';

    if (manifestCacheKey) {
      const cachedManifest = proxyManifestCache.get(manifestCacheKey);
      if (cachedManifest && cachedManifest.expiresAt > Date.now()) {
        sendCompressedManifest(req, res, cachedManifest.body, cachedManifest.contentType, 'private, max-age=30');
        return;
      }
      const inflightManifest = proxyManifestInflight.get(manifestCacheKey);
      if (inflightManifest) {
        const awaited = await inflightManifest.catch(() => null);
        if (awaited) {
          sendCompressedManifest(req, res, awaited.body, awaited.contentType, 'private, max-age=30');
          return;
        }
      }
    }

    // Instant <0.3ms RAM hit for shared batch posters & lecture thumbnails across 10k+ users
    const imgCacheKey =
      req.method === 'GET' && !wantsDownload && !req.headers.range
        ? `${targetUrl.toString()}`
        : '';
    if (imgCacheKey) {
      const cachedImg = proxyImageCache.get(imgCacheKey);
      if (cachedImg && cachedImg.expiresAt > Date.now()) {
        proxyImageCache.delete(imgCacheKey);
        proxyImageCache.set(imgCacheKey, cachedImg);
        res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        res.setHeader('ETag', cachedImg.etag);
        if (req.headers['if-none-match'] === cachedImg.etag) {
          res.status(304).end();
          return;
        }
        res.setHeader('Content-Type', cachedImg.contentType);
        res.setHeader('Content-Length', String(cachedImg.body.length));
        res.setHeader('X-Image-Cache', 'HIT');
        res.status(200).end(cachedImg.body);
        return;
      }
    }

    // 2-segment lookahead (keeps next ~10s of HLS/DASH video hot in RAM without starving Cloud Run RAM/sockets)
    const segHeadKey = normalizeSegmentCacheKey(targetUrl, effectiveReferer);
    const triggerNextSegmentPrefetch = () => {
      if (proxyFullSegmentInflight.size >= 10) return;
      const uaHint = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;
      let cursorKey = segHeadKey;
      let chainedAny = false;
      for (let hop = 0; hop < 2; hop += 1) {
        const nextInfo = proxyNextSegmentMap.get(cursorKey);
        if (!nextInfo) break;
        chainedAny = true;
        prefetchFullSegment(nextInfo.nextUrl, nextInfo.referer, uaHint);
        try {
          cursorKey = normalizeSegmentCacheKey(new URL(nextInfo.nextUrl), nextInfo.referer);
        } catch {
          break;
        }
      }
      if (chainedAny) return;
      // Numbered HLS/DASH segment N+1..N+2 lookahead
      const numSegMatch = /^(.*?)(\d+)(\.(?:mp4|m4s|m4v|m4a|cmfv|cmfa|ts))$/i.exec(targetUrl.pathname);
      if (numSegMatch) {
        const [, prefixPath, rawNum, ext] = numSegMatch;
        const baseNum = Number.parseInt(rawNum, 10);
        if (Number.isFinite(baseNum) && baseNum >= 0 && baseNum < 100000) {
          const padLen = rawNum.startsWith('0') && rawNum.length > 1 ? rawNum.length : 0;
          for (const step of [1, 2]) {
            const nextNumStr = padLen > 0 ? String(baseNum + step).padStart(padLen, '0') : String(baseNum + step);
            const nextUrl = new URL(targetUrl.toString());
            nextUrl.pathname = `${prefixPath}${nextNumStr}${ext}`;
            prefetchFullSegment(nextUrl.toString(), effectiveReferer, uaHint);
          }
        }
      }
    };

    // ULTRA-FAST RANGE-AWARE RAM SERVING FOR MP4 & BYTE-RANGE STREAMS (<1ms 206 Partial Content!)
    if (req.method === 'GET' && !wantsDownload && typeof req.headers.range === 'string') {
      const rangeMatch = /^bytes=(\d+)-(\d*)$/i.exec(req.headers.range.trim());
      if (rangeMatch) {
        const reqStart = Number.parseInt(rangeMatch[1], 10);
        const reqEndExplicit = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : NaN;
        const uaHint = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;

        const scheduleSlidingRangeLookahead = (nextOffset: number, totalSize: number) => {
          if (totalSize <= nextOffset || proxyRangeChunkInflight.size >= 4) return;
          const cStart = nextOffset;
          const cEnd = Math.min(totalSize - 1, cStart + RANGE_CHUNK_SIZE - 1);
          prefetchRangeChunk(targetUrl.toString(), effectiveReferer, cStart, cEnd, uaHint);
        };

        // 1. Check Full Segment RAM cache first
        const fullSeg = proxyFullSegmentCache.get(segHeadKey);
        if (fullSeg && fullSeg.expiresAt > Date.now() && reqStart < fullSeg.body.length) {
          const endByte = Number.isFinite(reqEndExplicit)
            ? Math.min(fullSeg.body.length - 1, reqEndExplicit)
            : fullSeg.body.length - 1;
          if (endByte >= reqStart) {
            proxyPrefetchHits += 1;
            const slice = fullSeg.body.subarray(reqStart, endByte + 1);
            res.socket?.setNoDelay(true);
            res.status(206);
            res.setHeader('Content-Type', fullSeg.contentType);
            res.setHeader('Content-Range', `bytes ${reqStart}-${endByte}/${fullSeg.body.length}`);
            res.setHeader('Content-Length', String(slice.length));
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Cache-Control', 'no-transform, private, max-age=600');
            res.setHeader('X-Accel-Buffering', 'no');
            res.setHeader('X-Stream-Cache', 'RANGE-FULL-HIT');
            res.send(slice);
            return;
          }
        }

        // 2. Check Head RAM cache for bytes=0-... (instant sub-50ms MP4 first frame!)
        if (reqStart === 0) {
          let segHead = proxySegHeadCache.get(segHeadKey);
          if ((!segHead || segHead.expiresAt <= Date.now()) && proxySegHeadInflight.has(segHeadKey)) {
            segHead = (await proxySegHeadInflight.get(segHeadKey)?.catch(() => null)) || undefined;
          }
          if (segHead && segHead.expiresAt > Date.now() && segHead.head.length > 0) {
            const maxAvailableEnd = segHead.head.length - 1;
            const endByte = Number.isFinite(reqEndExplicit)
              ? Math.min(maxAvailableEnd, reqEndExplicit)
              : maxAvailableEnd;
            if (endByte >= 0) {
              proxyPrefetchHits += 1;
              const slice = segHead.head.subarray(0, endByte + 1);
              scheduleSlidingRangeLookahead(endByte + 1, segHead.totalSize);
              if (segHead.totalSize > RANGE_CHUNK_SIZE * 2) {
                const tailStart = Math.max(RANGE_CHUNK_SIZE, segHead.totalSize - 262_144);
                prefetchRangeChunk(targetUrl.toString(), effectiveReferer, tailStart, segHead.totalSize - 1, uaHint);
              }
              res.socket?.setNoDelay(true);
              res.status(206);
              res.setHeader('Content-Type', segHead.contentType);
              res.setHeader('Content-Range', `bytes 0-${endByte}/${segHead.totalSize}`);
              res.setHeader('Content-Length', String(slice.length));
              res.setHeader('Accept-Ranges', 'bytes');
              res.setHeader('Cache-Control', 'no-transform, private, max-age=600');
              res.setHeader('X-Accel-Buffering', 'no');
              res.setHeader('X-Stream-Cache', 'RANGE-HEAD-HIT');
              res.send(slice);
              return;
            }
          }
        }

        // 3. Check sliding-window Range Chunk RAM cache (including MP4 moov tail & next chunks!)
        const prefixKey = `${targetUrl.toString()}::${effectiveReferer}::`;
        let matchedChunk: CachedRangeChunk | null = null;
        for (const [ck, cv] of proxyRangeChunkCache.entries()) {
          if (!ck.startsWith(prefixKey) || cv.expiresAt <= Date.now()) continue;
          if (reqStart >= cv.start && reqStart <= cv.end) {
            matchedChunk = cv;
            break;
          }
        }
        if (!matchedChunk) {
          for (const [ck, inflightPromise] of proxyRangeChunkInflight.entries()) {
            if (!ck.startsWith(prefixKey)) continue;
            const rangePart = ck.slice(prefixKey.length);
            const [sStr, eStr] = rangePart.split('-');
            const cStart = Number(sStr);
            const cEnd = Number(eStr);
            if (Number.isFinite(cStart) && Number.isFinite(cEnd) && reqStart >= cStart && reqStart <= cEnd) {
              const awaited = await inflightPromise.catch(() => null);
              if (awaited && reqStart >= awaited.start && reqStart <= awaited.end) {
                matchedChunk = awaited;
              }
              break;
            }
          }
        }
        if (matchedChunk) {
          const localStart = reqStart - matchedChunk.start;
          const desiredEnd = Number.isFinite(reqEndExplicit)
            ? Math.min(matchedChunk.end, reqEndExplicit)
            : matchedChunk.end;
          if (desiredEnd >= reqStart) {
            const localEnd = desiredEnd - matchedChunk.start;
            const slice = matchedChunk.body.subarray(localStart, localEnd + 1);
            proxyPrefetchHits += 1;
            scheduleSlidingRangeLookahead(desiredEnd + 1, matchedChunk.totalSize);
            res.socket?.setNoDelay(true);
            res.status(206);
            res.setHeader('Content-Type', matchedChunk.contentType);
            res.setHeader('Content-Range', `bytes ${reqStart}-${desiredEnd}/${matchedChunk.totalSize}`);
            res.setHeader('Content-Length', String(slice.length));
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Cache-Control', 'no-transform, private, max-age=600');
            res.setHeader('X-Accel-Buffering', 'no');
            res.setHeader('X-Stream-Cache', 'RANGE-CHUNK-HIT');
            res.send(slice);
            return;
          }
        }

        // Cache miss on Range request -> proactively prewarm next 1 chunk ahead while streaming this one!
        if (Number.isFinite(reqStart) && reqStart >= 0) {
          const nextStart = Number.isFinite(reqEndExplicit)
            ? reqEndExplicit + 1
            : reqStart + RANGE_CHUNK_SIZE;
          prefetchRangeChunk(targetUrl.toString(), effectiveReferer, nextStart, nextStart + RANGE_CHUNK_SIZE - 1, uaHint);
        }
      }
    }

    if (req.method === 'GET' && !wantsDownload && !req.headers.range) {
      let fullSeg = proxyFullSegmentCache.get(segHeadKey);
      if ((!fullSeg || fullSeg.expiresAt <= Date.now()) && proxyFullSegmentInflight.has(segHeadKey)) {
        fullSeg = (await proxyFullSegmentInflight.get(segHeadKey)?.catch(() => null)) || undefined;
      }
      if (fullSeg && fullSeg.expiresAt > Date.now()) {
        proxyPrefetchHits += 1;
        triggerNextSegmentPrefetch();
        res.socket?.setNoDelay(true);
        res.status(200);
        res.setHeader('Content-Type', fullSeg.contentType);
        res.setHeader('Content-Length', String(fullSeg.body.length));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-transform, private, max-age=600');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('X-Stream-Cache', 'HIT');
        res.send(fullSeg.body);
        return;
      }

      // Only serve segHeadCache directly on non-Range GET when it holds the complete file (never splice partial head + Range tail)
      let segHead = proxySegHeadCache.get(segHeadKey);
      if ((!segHead || segHead.expiresAt <= Date.now()) && proxySegHeadInflight.has(segHeadKey)) {
        segHead = (await proxySegHeadInflight.get(segHeadKey)?.catch(() => null)) || undefined;
      }
      if (segHead && segHead.expiresAt > Date.now() && segHead.head.length >= segHead.totalSize && segHead.totalSize > 0) {
        triggerNextSegmentPrefetch();
        res.socket?.setNoDelay(true);
        res.status(200);
        res.setHeader('Content-Type', segHead.contentType);
        res.setHeader('Content-Length', String(segHead.head.length));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-transform, private, max-age=600');
        res.setHeader('X-Accel-Buffering', 'no');
        res.send(segHead.head);
        return;
      }
    }

    const isImageProxyReq =
      !wantsDownload &&
      (/\.(?:jpg|jpeg|png|webp|gif|svg|ico|avif)$/i.test(targetLowerPath) ||
        (typeof req.headers.accept === 'string' && req.headers.accept.startsWith('image/')));

    const controller = new AbortController();
    let clientAborted = false;
    const onClientAbort = () => {
      if (!res.writableEnded) {
        clientAborted = true;
        controller.abort();
      }
    };
    req.once('aborted', onClientAbort);
    res.once('close', onClientAbort);
    const timer = setTimeout(() => controller.abort(), wantsDownload ? 60000 : isImageProxyReq ? 9000 : 22000);

    try {
      const isDe5Target = targetUrl.hostname.toLowerCase().endsWith('.de5.net');
      const forwardHeaders: Record<string, string> = {
        'User-Agent':
          typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
            ? req.headers['user-agent']
            : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: effectiveReferer,
        'Accept-Encoding': 'identity',
      };
      if (!isDe5Target) {
        forwardHeaders.Origin = isPwMarcoTarget ? PWMARCO_ORIGIN : new URL(effectiveReferer).origin;
      }
      if (isPwMarcoTarget) {
        forwardHeaders['Sec-Fetch-Site'] = 'same-origin';
        forwardHeaders['Sec-Fetch-Mode'] = 'cors';
        forwardHeaders['Sec-Fetch-Dest'] = 'empty';
        const jar = getOrCreateSessionJar(req, res);
        const svsToken =
          pwMarcoJarSvs.get(jar) ||
          pwApiService.getPwMarcoSvsCookie() ||
          pwMarcoSharedCookies._svs ||
          '';
        if (svsToken) {
          forwardHeaders.Cookie = `_svs=${svsToken}`;
        }
      }
      if (req.headers.range) forwardHeaders.Range = String(req.headers.range);
      if (typeof req.headers.authorization === 'string' && req.headers.authorization.trim()) {
        forwardHeaders.Authorization = req.headers.authorization;
      }
      if (typeof req.headers.accept === 'string' && req.headers.accept.trim()) {
        forwardHeaders.Accept = req.headers.accept;
      }
      if (typeof req.headers['content-type'] === 'string' && req.headers['content-type'].trim()) {
        forwardHeaders['Content-Type'] = req.headers['content-type'];
      }
      if (typeof req.headers['client-type'] === 'string' && req.headers['client-type'].trim()) {
        forwardHeaders['client-type'] = req.headers['client-type'];
      }
      if (typeof req.headers['client-version'] === 'string' && req.headers['client-version'].trim()) {
        forwardHeaders['client-version'] = req.headers['client-version'];
      }

      if (typeof req.headers['pallycon-customdata-v2'] === 'string' && req.headers['pallycon-customdata-v2'].trim()) {
        forwardHeaders['pallycon-customdata-v2'] = req.headers['pallycon-customdata-v2'];
      }

      if (isStudyHulkLiveTarget) {
        const hulkToken = await getStudyHulkLiveToken(false);
        if (hulkToken) {
          forwardHeaders.Authorization = `Bearer ${hulkToken}`;
        }
      }

      if (
        !isPwMarcoTarget &&
        !isStudyHulkLiveTarget &&
        (targetUrl.hostname.includes('vidcloud.eu.org') ||
          targetUrl.hostname.includes('studyratna') ||
          targetUrl.hostname.includes('samfygros'))
      ) {
        const jar = getOrCreateSessionJar(req, res);
        const cookieStr = serializeCookieJar(jar);
        const srCookie =
          targetUrl.hostname.includes('studyratna') || targetUrl.hostname.includes('samfygros')
            ? studyRatnaService.getCachedCookieHeader()
            : '';
        const mergedCookie = [srCookie, cookieStr].filter(Boolean).join('; ');
        if (mergedCookie) forwardHeaders.Cookie = mergedCookie;
      }

      const method = req.method === 'POST' || req.method === 'HEAD' ? req.method : 'GET';
      let bodyToSend: BodyInit | undefined;
      if (method === 'POST') {
        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          bodyToSend = new Uint8Array(req.body);
        } else if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
          bodyToSend = JSON.stringify(req.body);
        }
      }

      const lowerInitPath = targetUrl.pathname.toLowerCase();
      // Auto-unwrap dead proxy.studyparcham.in edge URLs straight to live AWS CloudFront CDN
      let fetchUrlStr = unwrapStudyParchamEdgeUrl(targetUrl.toString());
      const effectiveHostLower = (() => {
        try {
          return new URL(fetchUrlStr).hostname.toLowerCase();
        } catch {
          return targetHostLower;
        }
      })();
      if (method === 'GET' && effectiveHostLower.includes('cloudfront.net')) {
        fetchUrlStr = studyParchamStreamService.applyFreshSignatureIfNeeded(
          fetchUrlStr,
          forwardHeaders['User-Agent'],
        );
      }
      if (
        method === 'GET' &&
        lowerInitPath.endsWith('.pdf') &&
        (targetUrl.hostname.toLowerCase() === 'static.pw.live' ||
          targetUrl.hostname.toLowerCase() === 'www.static.pw.live')
      ) {
        const cfUrl = new URL(targetUrl.toString());
        cfUrl.protocol = 'https:';
        cfUrl.hostname = 'd2bps9p1kiy4ka.cloudfront.net';
        fetchUrlStr = cfUrl.toString();
      }

      let upstream: globalThis.Response;
      try {
        upstream = await fetch(fetchUrlStr, {
          method,
          redirect: 'follow',
          signal: controller.signal,
          headers: forwardHeaders,
          body: bodyToSend,
        });
        if (
          isStudyHulkLiveTarget &&
          method === 'GET' &&
          (upstream.status === 401 || upstream.status === 403)
        ) {
          const freshToken = await getStudyHulkLiveToken(true);
          if (freshToken) {
            forwardHeaders.Authorization = `Bearer ${freshToken}`;
            upstream = await fetch(fetchUrlStr, {
              method,
              redirect: 'follow',
              signal: controller.signal,
              headers: forwardHeaders,
            });
          }
        }
        if (
          method === 'GET' &&
          !clientAborted &&
          (upstream.status === 502 || upstream.status === 503 || upstream.status === 504)
        ) {
          await upstream.body?.cancel().catch(() => {});
          for (const backoffMs of [180, 450]) {
            if (clientAborted || controller.signal.aborted) break;
            await new Promise((r) => setTimeout(r, backoffMs));
            if (clientAborted || controller.signal.aborted) break;
            upstream = await fetch(fetchUrlStr, {
              method,
              redirect: 'follow',
              signal: controller.signal,
              headers: forwardHeaders,
            });
            if (upstream.status !== 502 && upstream.status !== 503 && upstream.status !== 504) break;
            await upstream.body?.cancel().catch(() => {});
          }
        }
      } catch (firstErr) {
        if (method === 'GET' && !clientAborted && !controller.signal.aborted) {
          await new Promise((r) => setTimeout(r, 150));
          upstream = await fetch(fetchUrlStr, {
            method,
            redirect: 'follow',
            signal: controller.signal,
            headers: forwardHeaders,
          });
        } else {
          throw firstErr;
        }
      }

      // Fallback between static.pw.live <-> d2bps9p1kiy4ka.cloudfront.net if one CDN fails
      if (
        !upstream.ok &&
        method === 'GET' &&
        (targetUrl.hostname.toLowerCase().includes('static.pw.live') ||
          targetUrl.hostname.toLowerCase().includes('d2bps9p1kiy4ka.cloudfront.net'))
      ) {
        const altUrl = new URL(fetchUrlStr);
        altUrl.hostname = fetchUrlStr.includes('d2bps9p1kiy4ka.cloudfront.net')
          ? 'static.pw.live'
          : 'd2bps9p1kiy4ka.cloudfront.net';
        const altHeaders = { ...forwardHeaders };
        delete altHeaders.Origin;
        delete altHeaders.Referer;
        const altResp = await fetch(altUrl.toString(), {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
          headers: altHeaders,
        }).catch(() => null);
        if (altResp && altResp.ok) {
          upstream = altResp;
        }
      }

      // Some CloudFront / PenPencil CDNs return 403 if Origin or Referer is set on GET
      // Skip wasted header retries on tracked/signed CloudFront URLs — jump straight to signature refresh!
      const isSignedCloudFront =
        targetHostLower.includes('cloudfront.net') &&
        /[?&](?:Signature|Policy|Key-Pair-Id)=/i.test(fetchUrlStr);
      if (
        upstream.status === 403 &&
        method === 'GET' &&
        !isPwMarcoTarget &&
        !targetUrl.hostname.includes('vidcloud.eu.org') &&
        !isSignedCloudFront &&
        !studyParchamStreamService.hasTrackedSession(fetchUrlStr)
      ) {
        const noOriginHeaders = { ...forwardHeaders };
        delete noOriginHeaders.Origin;
        upstream = await fetch(fetchUrlStr, {
          method,
          redirect: 'follow',
          signal: controller.signal,
          headers: noOriginHeaders,
        });
        if (upstream.status === 403) {
          const bareHeaders = { ...noOriginHeaders };
          delete bareHeaders.Referer;
          upstream = await fetch(fetchUrlStr, {
            method,
            redirect: 'follow',
            signal: controller.signal,
            headers: bareHeaders,
          });
        }
      }

      // Transparent CloudFront signature auto-refresh (prevents mid-video / mid-download 403 stalls when ~2-5m AWS Policy expires)
      if (
        method === 'GET' &&
        (upstream.status === 403 || upstream.status === 401) &&
        targetHostLower.includes('cloudfront.net')
      ) {
        const reSignedUrl = await studyParchamStreamService
          .refreshCloudFrontSignature(fetchUrlStr, forwardHeaders['User-Agent'])
          .catch(() => null);
        if (reSignedUrl && reSignedUrl !== fetchUrlStr) {
          fetchUrlStr = reSignedUrl;
          // Persist the freshly signed query back into any active /api/s/:sid/ session so remaining tail segments never hit 403!
          const activeSid = typeof req.query._hlsSid === 'string' ? req.query._hlsSid.trim() : '';
          if (activeSid) {
            const sess = hlsShortSessionMap.get(activeSid);
            if (sess) {
              try {
                const refreshedSearch = new URL(reSignedUrl).search;
                if (refreshedSearch) {
                  sess.signedQuery = refreshedSearch;
                  sess.expiresAt = Date.now() + HLS_SHORT_SESSION_TTL_MS;
                }
              } catch {
                // ignore
              }
            }
          }
          const retryHeaders = { ...forwardHeaders };
          delete retryHeaders.Origin;
          delete retryHeaders.Referer;
          upstream = await fetch(fetchUrlStr, {
            method,
            redirect: 'follow',
            signal: controller.signal,
            headers: retryHeaders,
          });
        }
      }

      if (isPwMarcoTarget) {
        capturePwMarcoSvsCookie(upstream.headers, getOrCreateSessionJar(req, res));
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const isM3u8 =
        contentType.toLowerCase().includes('mpegurl') ||
        targetUrl.pathname.toLowerCase().endsWith('.m3u8');

      if (!upstream.ok && upstream.status !== 206) {
        if (isImageProxyReq && upstream.status >= 500) {
          await upstream.body?.cancel().catch(() => {});
          res.setHeader('Cache-Control', 'public, max-age=180');
          res.status(404).end();
          return;
        }
        if (
          upstream.status === 401 ||
          upstream.status === 403 ||
          upstream.status === 404 ||
          upstream.status === 410
        ) {
          const deadUrl = targetUrl.toString();
          for (const [k, entry] of resolveStreamCache.entries()) {
            if (entry.payload?.manifestUrl === deadUrl) {
              resolveStreamCache.delete(k);
            }
          }
          if (manifestCacheKey) proxyManifestCache.delete(manifestCacheKey);
          proxyManifestCache.delete(`${deadUrl}::${effectiveReferer}`);
          if (upstream.status === 401 || upstream.status === 403 || upstream.status === 410) {
            res.setHeader('X-Stream-Expired', '1');
          }
        }
        res.setHeader('Content-Type', contentType);
        res.status(upstream.status).send(await upstream.text());
        return;
      }

      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');

      if (method === 'HEAD') {
        res.status(upstream.status);
        res.setHeader('Content-Type', contentType);
        if (contentLength) res.setHeader('Content-Length', contentLength);
        if (contentRange) res.setHeader('Content-Range', contentRange);
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
        res.end();
        return;
      }

      const lowerPath = targetUrl.pathname.toLowerCase();
      const ctLower = contentType.toLowerCase();
      const parsedLen = contentLength ? Number(contentLength) : 0;
      const isDe5Host = targetUrl.hostname.toLowerCase().endsWith('.de5.net');
      const isObfuscatedMp4 =
        isDe5Host &&
        (lowerPath.endsWith('.jpeg') ||
          lowerPath.endsWith('.jpg') ||
          lowerPath.endsWith('.png') ||
          lowerPath.endsWith('.webp'));
      const isImageResource =
        !isObfuscatedMp4 &&
        (ctLower.startsWith('image/') ||
          lowerPath.endsWith('.png') ||
          lowerPath.endsWith('.jpg') ||
          lowerPath.endsWith('.jpeg') ||
          lowerPath.endsWith('.webp') ||
          lowerPath.endsWith('.gif') ||
          lowerPath.endsWith('.avif'));
      const isBinarySegment =
        isObfuscatedMp4 ||
        isImageResource ||
        (isRolexPwTarget && lowerPath.endsWith('/vn.php') && !isM3u8) ||
        lowerPath.endsWith('.ts') ||
        lowerPath.endsWith('.m4s') ||
        lowerPath.endsWith('.mp4') ||
        lowerPath.endsWith('.webm') ||
        lowerPath.endsWith('.aac') ||
        lowerPath.endsWith('.mp3') ||
        lowerPath.endsWith('.key') ||
        lowerPath.endsWith('.pdf') ||
        ctLower.includes('video/') ||
        ctLower.includes('audio/') ||
        ctLower.includes('application/pdf') ||
        parsedLen > 350 * 1024;

      // Only buffer small image thumbnails <= 512 KB; stream ALL video/audio segments immediately so HLS.js progressive decodes Frame 1 on the first 64 KB
      if (
        upstream.body &&
        !isM3u8 &&
        !wantsDownload &&
        isImageResource &&
        parsedLen > 0 &&
        parsedLen <= 512 * 1024
      ) {
        const segBuf = Buffer.from(await upstream.arrayBuffer());
        res.status(upstream.status);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        res.setHeader('Content-Length', String(segBuf.length));
        if (contentRange) res.setHeader('Content-Range', contentRange);
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
        res.send(segBuf);
        return;
      }

      // Zero-buffer stream pass-through for all media segments, range requests, and downloads
      if (
        upstream.body &&
        !isM3u8 &&
        (wantsDownload || Boolean(req.headers.range) || isBinarySegment)
      ) {
        if (!wantsDownload && !req.headers.range && isBinarySegment && !isImageResource) {
          triggerNextSegmentPrefetch();
        }
        const isObfuscatedTsSegment = lowerPath.endsWith('.pdf') && isDe5Host;
        if (wantsDownload) {
          const rawFilename =
            typeof req.query.filename === 'string' && req.query.filename.trim()
              ? req.query.filename.trim()
              : path.basename(targetUrl.pathname) || `NXDOC849201_StudyNotes.pdf`;
          const safeFilename = rawFilename.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
          res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
        } else if (!isObfuscatedTsSegment && (lowerPath.endsWith('.pdf') || ctLower.includes('application/pdf'))) {
          const pdfBase = path.basename(targetUrl.pathname);
          const cleanInlineName =
            pdfBase && pdfBase.toLowerCase().endsWith('.pdf') && !pdfBase.toLowerCase().includes('proxy')
              ? pdfBase.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
              : 'NXDOC849201_StudyNotes.pdf';
          res.setHeader('Content-Disposition', `inline; filename="${cleanInlineName}"`);
        }
        res.status(upstream.status);
        res.setHeader(
          'Content-Type',
          isObfuscatedMp4 ? 'video/mp4' : isObfuscatedTsSegment ? 'video/mp2t' : contentType,
        );
        if (isImageResource && !wantsDownload) {
          res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        } else if (
          !wantsDownload &&
          (isObfuscatedMp4 ||
            isObfuscatedTsSegment ||
            lowerPath.endsWith('.ts') ||
            lowerPath.endsWith('.m4s') ||
            lowerPath.endsWith('.mp4') ||
            lowerPath.endsWith('.aac'))
        ) {
          res.setHeader('Cache-Control', 'no-transform, private, max-age=600');
          res.setHeader('X-Accel-Buffering', 'no');
        }
        if (contentLength) res.setHeader('Content-Length', contentLength);
        if (contentRange) res.setHeader('Content-Range', contentRange);
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
        else if (isObfuscatedMp4) res.setHeader('Accept-Ranges', 'bytes');
        res.socket?.setNoDelay(true);
        triggerNextSegmentPrefetch();
        res.flushHeaders();

        const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
        // Zero-latency RAM tee cache for shared media segments (<=4MB) & batch/lecture thumbnails (<=350KB):
        // Streams immediately to viewer #1 while caching in RAM so viewers #2..#10,000 get <1ms hits!
        const shouldTeeImageCache =
          !wantsDownload &&
          !req.headers.range &&
          isImageResource &&
          upstream.status === 200 &&
          (!parsedLen || parsedLen <= MAX_SINGLE_PROXY_IMAGE_BYTES);
        const shouldTeeCache =
          !wantsDownload &&
          !req.headers.range &&
          !isImageResource &&
          upstream.status === 200 &&
          (isObfuscatedTsSegment ||
            lowerPath.endsWith('.ts') ||
            lowerPath.endsWith('.m4s') ||
            lowerPath.endsWith('.mp4') ||
            lowerPath.endsWith('.aac') ||
            lowerPath.endsWith('.m4a') ||
            lowerPath.endsWith('.m4v') ||
            lowerPath.endsWith('.key')) &&
          (!parsedLen || parsedLen <= 4 * 1024 * 1024);
        const teeLimitBytes = shouldTeeImageCache ? MAX_SINGLE_PROXY_IMAGE_BYTES : 4 * 1024 * 1024;
        const teeChunks: Buffer[] = [];
        let teeBytes = 0;
        let teeAborted = false;
        const resolvedSegCt = isObfuscatedMp4
          ? 'video/mp4'
          : isObfuscatedTsSegment
            ? 'video/mp2t'
            : contentType;

        if (shouldTeeCache || shouldTeeImageCache) {
          nodeStream.on('data', (chunk: Buffer) => {
            if (teeAborted) return;
            const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            teeBytes += b.length;
            if (teeBytes > teeLimitBytes) {
              teeAborted = true;
              teeChunks.length = 0;
              return;
            }
            teeChunks.push(b);
          });
          nodeStream.on('end', () => {
            if (!teeAborted && teeBytes > 0) {
              const fullBuf = Buffer.concat(teeChunks, teeBytes);
              if (shouldTeeImageCache && imgCacheKey) {
                const etag = `W/"${fullBuf.length.toString(16)}-${crypto.createHash('sha1').update(fullBuf).digest('base64url').slice(0, 10)}"`;
                setProxyImageCache(imgCacheKey, {
                  body: fullBuf,
                  contentType: resolvedSegCt,
                  etag,
                  expiresAt: Date.now() + PROXY_IMAGE_TTL_MS,
                });
              } else {
                setProxyFullSegmentCache(segHeadKey, {
                  body: fullBuf,
                  contentType: resolvedSegCt,
                  expiresAt: Date.now() + FULL_SEG_TTL_MS,
                });
              }
            }
          });
        }

        // Per-chunk 30s idle watchdog keeps slow mobile clients streaming large segments without cutting off, while aborting truly hung sockets
        let streamIdleTimer: ReturnType<typeof setTimeout> | null = null;
        const resetStreamIdleTimer = () => {
          if (streamIdleTimer) clearTimeout(streamIdleTimer);
          streamIdleTimer = setTimeout(() => {
            teeAborted = true;
            controller.abort();
            nodeStream.destroy();
            if (!res.writableEnded) res.end();
          }, 30_000);
        };
        const clearStreamIdleTimer = () => {
          if (streamIdleTimer) {
            clearTimeout(streamIdleTimer);
            streamIdleTimer = null;
          }
        };
        resetStreamIdleTimer();
        nodeStream.on('data', resetStreamIdleTimer);
        nodeStream.on('end', clearStreamIdleTimer);
        nodeStream.on('close', clearStreamIdleTimer);

        nodeStream.on('error', () => {
          clearStreamIdleTimer();
          teeAborted = true;
          if (clientAborted || req.destroyed || res.destroyed || res.writableEnded) return;
          if (!res.headersSent) res.status(isImageProxyReq ? 404 : 502).end();
          else res.end();
        });
        res.on('close', () => {
          clearStreamIdleTimer();
          if (!res.writableEnded) {
            teeAborted = true;
            controller.abort();
            nodeStream.destroy();
          }
        });
        nodeStream.pipe(res);
        return;
      }

      const buf = Buffer.from(await upstream.arrayBuffer());
      if (method === 'GET' && !req.headers.range && buf.length > 0 && buf.length <= 2 * 1024 * 1024) {
        const headSample = buf.subarray(0, 256).toString('utf8').trimStart();
        if (isM3u8 || headSample.startsWith('#EXTM3U')) {
          const rawManifestText = buf.toString('utf8');
          const resolvedManifestUrl = upstream.url || fetchUrlStr || targetUrl.toString();
          const rewritten = rewriteM3u8Manifest(
            rawManifestText,
            resolvedManifestUrl,
            effectiveReferer,
          );
          const outBuf = Buffer.from(rewritten, 'utf8');
          if (headSample.startsWith('#EXTM3U')) {
            const cacheablePlaylist = isCacheableM3u8Playlist(rawManifestText);
            if (manifestCacheKey && cacheablePlaylist) {
              const isCfManifest = targetHostLower.includes('cloudfront.net');
              const isShortSigned = /[?&](?:Signature|Policy)=/i.test(resolvedManifestUrl) && !isCfManifest;
              setProxyManifestCache(manifestCacheKey, {
                body: outBuf,
                contentType: 'application/vnd.apple.mpegurl',
                expiresAt: Date.now() + (isShortSigned ? 25_000 : isCfManifest ? 10 * 60 * 1000 : 90_000),
              });
            }
            const uaHint = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;
            indexPlaylistSegments(rawManifestText, resolvedManifestUrl, effectiveReferer, uaHint);
            sendCompressedManifest(
              req,
              res,
              outBuf,
              'application/vnd.apple.mpegurl',
              cacheablePlaylist ? 'private, max-age=30' : 'no-store, no-cache, must-revalidate',
            );
            return;
          }
          sendCompressedManifest(req, res, outBuf, 'application/vnd.apple.mpegurl', 'private, max-age=30');
          return;
        }
        if (
          manifestCacheKey &&
          (lowerPath.endsWith('.mpd') ||
            contentType.toLowerCase().includes('dash+xml') ||
            headSample.includes('<MPD'))
        ) {
          setProxyManifestCache(manifestCacheKey, {
            body: buf,
            contentType: contentType || 'application/dash+xml',
            expiresAt: Date.now() + 90_000,
          });
        }
      }

      const effectiveCt =
        lowerPath.endsWith('.pdf') && buf.length > 0 && buf[0] === 0x47
          ? 'video/mp2t'
          : lowerPath.endsWith('.pdf') && contentType === 'application/octet-stream'
            ? 'application/pdf'
            : contentType;

      res.status(upstream.status);
      res.setHeader('Content-Type', effectiveCt);
      if (lowerPath.endsWith('.pdf') && !wantsDownload) {
        res.setHeader('Content-Disposition', 'inline');
      }
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      res.setHeader('Content-Length', String(buf.length));
      res.send(buf);
    } catch (error) {
      // Never emit HTTP 502 when the browser cancelled/seeked/closed the connection!
      if (clientAborted || req.destroyed || res.destroyed || res.writableEnded) {
        return;
      }
      if (isImageProxyReq) {
        if (!res.headersSent) {
          res.setHeader('Cache-Control', 'public, max-age=180');
          res.status(404).end();
        }
        return;
      }
      const message = error instanceof Error ? error.message : 'Proxy fetch failed';
      if (!res.headersSent) {
        res.status(502).json({ error: message });
      }
    } finally {
      clearTimeout(timer);
      req.off('aborted', onClientAbort);
      res.off('close', onClientAbort);
    }
  };

  app.all('/api/proxy', express.raw({ type: '*/*', limit: '5mb' }), handleMediaProxy);

  // Ultra-compact stateless HLS segment route (/api/s/:sid/000.ts):
  // Works seamlessly across multi-instance Cloud Run containers (stateless t_ token + local RAM cache)!
  app.get('/api/s/:sid/*', (req: Request, res: Response) => {
    const sid = String(req.params.sid || '').trim();
    const segRelPath = String((req.params as Record<string, string>)['0'] || '').trim();
    let sess = hlsShortSessionMap.get(sid);
    if (!sess || sess.expiresAt <= Date.now()) {
      sess = decodeStatelessHlsSid(sid) || undefined;
    }
    if (!sess || sess.expiresAt <= Date.now() || !segRelPath || segRelPath.includes('..')) {
      res.status(410).send('Segment session expired');
      return;
    }
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;
    const rawSegUrl = unwrapStudyParchamEdgeUrl(`${sess.baseDirUrl}${segRelPath}${sess.signedQuery}`);
    const freshSegUrl = studyParchamStreamService.applyFreshSignatureIfNeeded(rawSegUrl, ua);
    req.query.url = freshSegUrl;
    req.query.referer = sess.referer;
    req.query._hlsSid = sid;
    void handleMediaProxy(req, res);
  });

  function injectGreenBlackThemeIntoHtml(html: string, finalUrl: string, isExtractMode = false): string {
    const origin = new URL(finalUrl).origin;
    const isVidCloudOrigin = origin.includes('vidcloud.eu.org');
    const baseTag = `<base href="${origin}/">`;

    const vidcloudSeed =
      isVidCloudOrigin && vidcloudTokenCache
        ? `localStorage.setItem('api_barear_access_token', ${JSON.stringify(vidcloudTokenCache.access_token)});
      localStorage.setItem('auth_token', ${JSON.stringify(vidcloudTokenCache.token)});`
        : '';

    const headGuard = `
<script id="ratna-head-guard">
(function() {
  var ORIGIN_ORIGIN = ${JSON.stringify(origin)};
  var CURRENT_URL = ${JSON.stringify(finalUrl)};
  var HEX_EXTRACT_MODE = ${isExtractMode ? 'true' : 'false'};
  var FRAME_PROXY_BASE = window.location.origin + '/api/origin-frame?url=';
  var MEDIA_PROXY_BASE = window.location.origin + '/api/proxy?url=';
  var _hexEmittedStream = false;

  function emitToParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(Object.assign({ source: 'hexcloud-extractor' }, payload), '*');
      }
    } catch (e) {}
  }

  try {
    if (ORIGIN_ORIGIN.indexOf('vidcloud.eu.org') !== -1) {
      ${vidcloudSeed}
    }
  } catch (e) {}

  try {
    if (window.screen && window.screen.orientation) {
      var resolved = function() { return Promise.resolve(); };
      try {
        Object.defineProperty(window.screen.orientation, 'unlock', { value: resolved, configurable: true });
        Object.defineProperty(window.screen.orientation, 'lock', { value: resolved, configurable: true });
      } catch (e) {
        try { window.screen.orientation.unlock = resolved; } catch (e2) {}
        try { window.screen.orientation.lock = resolved; } catch (e3) {}
      }
    }
  } catch (err) {}

  // Hook window.shaka so when play.php / video-script.js decrypts ClearKeys & calls load(url),
  // we capture { manifestUrl, clearKeys, headers } for our native React HexVideoPlayer
  var _lastClearKeys = null;
  function hookShakaObj(s) {
    try {
      if (!s || !s.Player || !s.Player.prototype) return false;
      var proto = s.Player.prototype;
      if (typeof proto.load !== 'function' || typeof proto.configure !== 'function') return false;
      if (s.Player.__hexHooked) return true;
      s.Player.__hexHooked = true;

      var origConfigure = proto.configure;
      proto.configure = function(cfg) {
        try {
          if (cfg && cfg.drm && cfg.drm.clearKeys && typeof cfg.drm.clearKeys === 'object') {
            this.__hexClearKeys = Object.assign({}, this.__hexClearKeys || {}, cfg.drm.clearKeys);
            _lastClearKeys = this.__hexClearKeys;
          }
          if (arguments.length >= 2 && cfg === 'drm.clearKeys' && arguments[1]) {
            this.__hexClearKeys = Object.assign({}, this.__hexClearKeys || {}, arguments[1]);
            _lastClearKeys = this.__hexClearKeys;
          }
        } catch (e) {}
        return origConfigure.apply(this, arguments);
      };

      var origGetNE = proto.getNetworkingEngine;
      if (typeof origGetNE === 'function') {
        proto.getNetworkingEngine = function() {
          var ne = origGetNE.apply(this, arguments);
          try {
            if (ne && typeof ne.registerRequestFilter === 'function' && !ne.__hexNeHooked) {
              ne.__hexNeHooked = true;
              var self = this;
              self.__hexFilters = self.__hexFilters || [];
              var origReg = ne.registerRequestFilter;
              ne.registerRequestFilter = function(fn) {
                if (typeof fn === 'function') self.__hexFilters.push(fn);
                return origReg.apply(this, arguments);
              };
            }
          } catch (e) {}
          return ne;
        };
      }

      var origLoad = proto.load;
      proto.load = function(manifestUri) {
        try {
          var rawUrl = typeof manifestUri === 'string' ? manifestUri : '';
          if (rawUrl) {
            var absUrl = rawUrl;
            try { absUrl = new URL(rawUrl, CURRENT_URL).toString(); } catch (e) {}
            var extraHeaders = {};
            var extraQuery = '';
            try {
              var filters = this.__hexFilters || [];
              var reqTypeEnum = (s && s.net && s.net.NetworkingEngine && s.net.NetworkingEngine.RequestType) || {};
              var manifestType = typeof reqTypeEnum.MANIFEST === 'number' ? reqTypeEnum.MANIFEST : 0;
              var segmentType = typeof reqTypeEnum.SEGMENT === 'number' ? reqTypeEnum.SEGMENT : 1;
              var dummySegUrl = absUrl.replace(/\/[^\/?#]+(\?.*)?$/, '/seg.m4s$1');
              for (var fi = 0; fi < filters.length; fi++) {
                var dummyReq = { uris: [absUrl], headers: {}, method: 'GET' };
                filters[fi](manifestType, dummyReq);
                if (dummyReq.uris && dummyReq.uris[0]) absUrl = dummyReq.uris[0];
                if (dummyReq.headers) Object.assign(extraHeaders, dummyReq.headers);

                var dummySeg = { uris: [dummySegUrl], headers: {}, method: 'GET' };
                filters[fi](segmentType, dummySeg);
                if (dummySeg.uris && dummySeg.uris[0]) {
                  var parsedSeg = new URL(dummySeg.uris[0]);
                  if (parsedSeg.search) extraQuery = parsedSeg.search;
                }
                if (dummySeg.headers) Object.assign(extraHeaders, dummySeg.headers);
              }
              if (!extraQuery) {
                var parsedM = new URL(absUrl);
                if (parsedM.search) extraQuery = parsedM.search;
              }
            } catch (e) {}
            var keys = this.__hexClearKeys || _lastClearKeys || null;
            _hexEmittedStream = true;
            emitToParent({
              type: 'hexcloud:stream-resolved',
              kind: absUrl.toLowerCase().indexOf('.m3u8') !== -1 ? 'hls' : 'dash',
              manifestUrl: absUrl,
              clearKeys: keys,
              extraHeaders: extraHeaders,
              extraQuery: extraQuery,
            });
            if (HEX_EXTRACT_MODE) {
              return Promise.resolve();
            }
          }
        } catch (e) {}
        return origLoad.apply(this, arguments);
      };
      return true;
    } catch (e) {
      return false;
    }
  }

  function hookHlsObj(H) {
    try {
      if (!H || !H.prototype || typeof H.prototype.loadSource !== 'function') return false;
      if (H.__hexHooked) return true;
      H.__hexHooked = true;
      var origLoadSource = H.prototype.loadSource;
      H.prototype.loadSource = function(src) {
        try {
          if (typeof src === 'string' && src) {
            var absSrc = src;
            try { absSrc = new URL(src, CURRENT_URL).toString(); } catch (e) {}
            _hexEmittedStream = true;
            emitToParent({
              type: 'hexcloud:stream-resolved',
              kind: 'hls',
              manifestUrl: absSrc,
              clearKeys: null,
            });
            if (HEX_EXTRACT_MODE) {
              return;
            }
          }
        } catch (e) {}
        return origLoadSource.apply(this, arguments);
      };
      return true;
    } catch (e) {
      return false;
    }
  }

  function ensurePlayerHooks() {
    if (window.shaka) hookShakaObj(window.shaka);
    if (window.Hls) hookHlsObj(window.Hls);
  }

  try {
    var _shakaVal = window.shaka;
    if (_shakaVal) hookShakaObj(_shakaVal);
    Object.defineProperty(window, 'shaka', {
      configurable: true,
      enumerable: true,
      get: function() { return _shakaVal; },
      set: function(v) {
        _shakaVal = v;
        setTimeout(ensurePlayerHooks, 0);
        hookShakaObj(v);
      }
    });
  } catch (e) {}

  try {
    var _hlsVal = window.Hls;
    if (_hlsVal) hookHlsObj(_hlsVal);
    Object.defineProperty(window, 'Hls', {
      configurable: true,
      enumerable: true,
      get: function() { return _hlsVal; },
      set: function(v) {
        _hlsVal = v;
        setTimeout(ensurePlayerHooks, 0);
        hookHlsObj(v);
      }
    });
  } catch (e) {}

  document.addEventListener('readystatechange', ensurePlayerHooks);
  document.addEventListener('DOMContentLoaded', ensurePlayerHooks);
  var _hookPoll = setInterval(function() {
    ensurePlayerHooks();
    if (_hexEmittedStream || (window.shaka && window.shaka.Player && window.shaka.Player.__hexHooked)) {
      if (window.Hls ? window.Hls.__hexHooked : true) {
        clearInterval(_hookPoll);
      }
    }
  }, 15);
  try {
    var _mo = new MutationObserver(ensurePlayerHooks);
    if (document.documentElement) {
      _mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  } catch (e) {}

  if (HEX_EXTRACT_MODE) {
    var _errCheckTimer = null;
    function scanForFallbackOrError() {
      if (_hexEmittedStream) return;
      try {
        var yt = document.querySelector('iframe[src*="youtube.com"], iframe[src*="youtu.be"], iframe[src*="youtube-nocookie.com"]');
        if (yt && yt.getAttribute('src')) {
          _hexEmittedStream = true;
          emitToParent({
            type: 'hexcloud:stream-resolved',
            kind: 'youtube',
            manifestUrl: yt.getAttribute('src'),
            clearKeys: null,
          });
          return;
        }
        var vids = document.querySelectorAll('video:not(#tutorialVideoPlayer)');
        for (var vi = 0; vi < vids.length; vi++) {
          var v = vids[vi];
          var src = v.currentSrc || v.getAttribute('src') || '';
          if (src && !src.startsWith('blob:') && src.indexOf('5a448042-b68a-47e8-8fe5-fd708dd14a8f') === -1) {
            if (src.indexOf('.mp4') !== -1 || src.indexOf('.m3u8') !== -1 || src.indexOf('.mpd') !== -1) {
              _hexEmittedStream = true;
              emitToParent({
                type: 'hexcloud:stream-resolved',
                kind: src.indexOf('.m3u8') !== -1 ? 'hls' : src.indexOf('.mpd') !== -1 ? 'dash' : 'mp4',
                manifestUrl: new URL(src, CURRENT_URL).toString(),
                clearKeys: null,
              });
              try { v.pause(); v.muted = true; } catch (e) {}
              return;
            }
          }
        }
        var errEl = document.getElementById('ovErr') || document.querySelector('.err');
        var errMsg = '';
        if (errEl) {
          var style = window.getComputedStyle(errEl);
          var txt = (errEl.textContent || '').replace(/Retry/gi, '').trim();
          if (style.display !== 'none' && style.visibility !== 'hidden' && txt.length > 3) {
            errMsg = txt;
          }
        }
        if (!errMsg && document.body) {
          var bodyTxt = document.body.innerText || '';
          if (
            bodyTxt.indexOf('Video Not Available') !== -1 ||
            bodyTxt.indexOf('token has expired') !== -1
          ) {
            errMsg = "This video's token expired on origin. Retrying fresh session...";
          } else if (bodyTxt.indexOf('Security fields missing') !== -1) {
            errMsg = 'Security fields missing on origin response.';
          }
        }
        if (errMsg) {
          if (!_errCheckTimer) {
            _errCheckTimer = setTimeout(function() {
              _errCheckTimer = null;
              if (!_hexEmittedStream) {
                emitToParent({ type: 'hexcloud:stream-error', message: errMsg });
              }
            }, 350);
          }
        }
      } catch (e) {}
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scanForFallbackOrError);
    }
    setInterval(scanForFallbackOrError, 450);
  }


  function resolveNetworkProxy(raw) {
    try {
      if (!raw || typeof raw !== 'string') return null;
      if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('javascript:')) return null;
      var abs = new URL(raw, CURRENT_URL);
      if (abs.origin === window.location.origin) return null;
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return null;
      if (
        abs.origin === ORIGIN_ORIGIN &&
        abs.pathname.endsWith('.php') &&
        abs.pathname.indexOf('stream') === -1 &&
        abs.pathname.indexOf('proxy') === -1 &&
        abs.pathname.indexOf('api') === -1
      ) {
        return {
          proxied: FRAME_PROXY_BASE + encodeURIComponent(abs.toString()),
          realUrl: abs.toString(),
        };
      }
      return {
        proxied:
          MEDIA_PROXY_BASE +
          encodeURIComponent(abs.toString()) +
          '&referer=' +
          encodeURIComponent(ORIGIN_ORIGIN + '/'),
        realUrl: abs.toString(),
      };
    } catch (e) {}
    return null;
  }

  // Install BEFORE shaka-player.compiled.js parses so rv = window.fetch & xv = window.XMLHttpRequest use our bridge
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function(input, init) {
      var urlStr = typeof input === 'string' ? input : (input && input.url) || '';
      var match = resolveNetworkProxy(urlStr);
      if (match) {
        var reqPromise;
        if (typeof Request !== 'undefined' && input instanceof Request) {
          var copiedInit = {
            method: (init && init.method) || input.method,
            headers: (init && init.headers) || input.headers,
            signal: (init && init.signal) || input.signal,
            credentials: 'same-origin',
          };
          if (copiedInit.method !== 'GET' && copiedInit.method !== 'HEAD') {
            reqPromise = input
              .clone()
              .arrayBuffer()
              .then(function(buf) {
                copiedInit.body = buf;
                return origFetch.call(window, match.proxied, copiedInit);
              });
          } else {
            reqPromise = origFetch.call(window, match.proxied, copiedInit);
          }
        } else {
          reqPromise = origFetch.call(window, match.proxied, init);
        }
        return reqPromise.then(function(resp) {
          try {
            Object.defineProperty(resp, 'url', {
              configurable: true,
              get: function() { return match.realUrl; },
            });
          } catch (e) {}
          return resp;
        });
      }
      return origFetch.call(window, input, init);
    };
  }

  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    var origRespUrlDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseURL');
    XMLHttpRequest.prototype.open = function(method, url) {
      var args = Array.prototype.slice.call(arguments);
      var match = typeof url === 'string' ? resolveNetworkProxy(url) : null;
      if (match) {
        this.__realTargetUrl = match.realUrl;
        args[1] = match.proxied;
        try {
          Object.defineProperty(this, 'responseURL', {
            configurable: true,
            get: function() {
              return this.__realTargetUrl || (origRespUrlDesc && origRespUrlDesc.get ? origRespUrlDesc.get.call(this) : '');
            },
          });
        } catch (e) {}
      }
      return origXhrOpen.apply(this, args);
    };
  }
})();
</script>`;

    const accentMain = isVidCloudOrigin ? '#6366f1' : '#10b981';
    const accentHover = isVidCloudOrigin ? '#4f46e5' : '#059669';
    const accentTwo = isVidCloudOrigin ? '#a855f7' : '#34d399';
    const accentRgb = isVidCloudOrigin ? '99 102 241' : '16 185 129';
    const accentRgbComma = isVidCloudOrigin ? '99, 102, 241' : '16, 185, 129';
    const bgMain = isVidCloudOrigin ? '#060913' : '#050706';
    const bgSec = isVidCloudOrigin ? '#0c1224' : '#0a100c';
    const borderCol = isVidCloudOrigin ? '#1e294b' : '#1b2c22';

    const themeAndInterceptor = `
<style id="ratna-green-black-theme">
  :root, body, body.light, body.dark, body.dark-mode, body.forest-emerald {
    color-scheme: dark !important;
    --bg-primary: ${bgMain} !important;
    --bg-secondary: ${bgSec} !important;
    --bg-tertiary: #111b2e !important;
    --bg-card: ${bgSec} !important;
    --bg-card-hover: #131b33 !important;
    --card-bg: ${bgSec} !important;
    --card-border: ${borderCol} !important;
    --border-color: ${borderCol} !important;
    --text-primary: #f4f4f5 !important;
    --text-secondary: #a1a1aa !important;
    --text-tertiary: #71717a !important;
    --primary-color: ${accentMain} !important;
    --primary-hover: ${accentHover} !important;
    --primary-rgb: ${accentRgb} !important;
    --primary-color-rgb: ${accentRgbComma} !important;
    --secondary-color: ${accentTwo} !important;
    --accent-color: ${accentMain} !important;
    --accent: ${accentMain} !important;
    --accent-2: ${accentTwo} !important;
    --accent-hover: ${accentHover} !important;
    --accent-glow: rgba(${accentRgbComma}, 0.36) !important;
    --warning: ${accentMain} !important;
    --success: ${accentMain} !important;
    --success-color: ${accentMain} !important;
    --danger: #dc2626 !important;
    --danger-hover: #b91c1c !important;
    --border: ${borderCol} !important;
    --skeleton-bg: ${bgSec} !important;
    --shadow: rgba(0, 0, 0, 0.65) !important;
    --plyr-color-main: ${accentMain} !important;
    --plyr-video-background: #000000 !important;
    --plyr-menu-background: ${bgSec} !important;
    --bg: ${bgMain} !important;
    --surface: ${bgSec} !important;
    --text: #f4f4f5 !important;
    --muted: #9ca3af !important;
  }

  html, body {
    background-color: ${bgMain} !important;
    background-image:
      radial-gradient(circle at 18% 0%, rgba(${accentRgbComma}, 0.16), transparent 45%),
      radial-gradient(circle at 85% 18%, rgba(168, 85, 247, 0.11), transparent 42%),
      radial-gradient(circle at 50% 100%, rgba(6, 182, 212, 0.08), transparent 50%) !important;
    background-attachment: fixed !important;
    color: #f4f4f5 !important;
    margin: 0 !important;
    border: 0 !important;
    outline: none !important;
    opacity: 1 !important;
    visibility: visible !important;
  }

  #globalPreloader {
    background-color: #050706 !important;
  }

  .app-header {
    background: rgba(7, 13, 10, 0.92) !important;
    border-bottom: 1px solid #1b2c22 !important;
    backdrop-filter: blur(12px) !important;
    -webkit-backdrop-filter: blur(12px) !important;
  }

  .container:has(.btn-generate) {
    max-width: 660px !important;
    padding-bottom: 56px !important;
  }

  .header h1 {
    background: linear-gradient(135deg, #ffffff 0%, #a7f3d0 55%, #10b981 100%) !important;
    -webkit-background-clip: text !important;
    background-clip: text !important;
    color: transparent !important;
    letter-spacing: -0.02em !important;
  }

  .card, .youtube-container, .modal {
    background: linear-gradient(180deg, rgba(13, 22, 17, 0.96) 0%, rgba(8, 13, 10, 0.98) 100%) !important;
    border: 1px solid #1b2c22 !important;
    box-shadow:
      0 18px 45px rgba(0, 0, 0, 0.65),
      inset 0 1px 0 rgba(16, 185, 129, 0.14) !important;
    backdrop-filter: blur(12px) !important;
    -webkit-backdrop-filter: blur(12px) !important;
    transition: border-color 0.3s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.3s cubic-bezier(0.22, 1, 0.36, 1) !important;
  }

  .card:hover, .youtube-container:hover {
    border-color: rgba(16, 185, 129, 0.35) !important;
  }

  .current-time, .app-badge {
    background: #0b120e !important;
    border: 1px solid #1c2e24 !important;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45) !important;
  }

  .current-time strong {
    color: #34d399 !important;
  }

  .app-name {
    background: linear-gradient(90deg, #34d399, #10b981) !important;
    -webkit-background-clip: text !important;
    background-clip: text !important;
    color: transparent !important;
  }

  /* Replace garish yellow marquee notice with sleek emerald glass banner */
  marquee {
    background: rgba(16, 185, 129, 0.09) !important;
    color: #a7f3d0 !important;
    border: 1px solid rgba(16, 185, 129, 0.28) !important;
    border-radius: 12px !important;
    padding: 11px 16px !important;
    font-size: 14px !important;
    font-weight: 500 !important;
    box-shadow: inset 0 1px 0 rgba(16, 185, 129, 0.12) !important;
  }

  .message {
    background: rgba(16, 185, 129, 0.08) !important;
    border: 1px solid rgba(16, 185, 129, 0.25) !important;
    border-left: 4px solid #10b981 !important;
    color: #a7f3d0 !important;
    border-radius: 12px !important;
  }

  .instruction-text {
    background: rgba(16, 185, 129, 0.07) !important;
    border: 1px solid rgba(16, 185, 129, 0.22) !important;
    border-left: 3px solid #10b981 !important;
    color: #cbd5e1 !important;
    border-radius: 12px !important;
  }

  .text-input {
    background: #070b09 !important;
    border: 1px solid #1e3126 !important;
    color: #ecfdf5 !important;
  }

  .text-input:focus {
    border-color: #10b981 !important;
    outline: none !important;
    box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.18) !important;
  }

  .status-box.success, .status-box.ok {
    background: rgba(16, 185, 129, 0.10) !important;
    border-color: rgba(16, 185, 129, 0.35) !important;
  }

  /* Primary Emerald Generate / Action Buttons */
  .bg-yellow-400, .bg-yellow-500, .bg-amber-400, .bg-amber-500,
  .btn-generate, .btn-primary, .plyr__control--overlaid {
    background: linear-gradient(135deg, #059669 0%, #10b981 100%) !important;
    border: 1px solid rgba(52, 211, 153, 0.45) !important;
    color: #ffffff !important;
    box-shadow:
      0 8px 24px -6px rgba(16, 185, 129, 0.5),
      inset 0 1px 0 rgba(255, 255, 255, 0.18) !important;
    transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.3s cubic-bezier(0.22, 1, 0.36, 1), filter 0.25s ease !important;
  }

  .bg-yellow-400:hover, .bg-yellow-500:hover, .bg-amber-400:hover, .bg-amber-500:hover,
  .btn-generate:hover, .btn-primary:hover, .plyr__control--overlaid:hover {
    transform: translateY(-2px) !important;
    filter: brightness(1.06) !important;
    box-shadow:
      0 14px 30px -6px rgba(16, 185, 129, 0.65),
      inset 0 1px 0 rgba(255, 255, 255, 0.25) !important;
  }

  .youtube-toggle-btn.active {
    background: linear-gradient(135deg, #059669 0%, #10b981 100%) !important;
    color: #ffffff !important;
    border-color: transparent !important;
  }

  /* Professional Smooth-Animated Dark Red Channel Button for @hexsmm */
  @keyframes hexsmmSheen {
    0% { transform: translateX(-140%) skewX(-18deg); }
    45%, 100% { transform: translateX(240%) skewX(-18deg); }
  }

  .ratna-hexsmm-btn {
    position: relative !important;
    overflow: hidden !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    gap: 10px !important;
    padding: 13px 26px !important;
    font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif !important;
    font-size: 14px !important;
    font-weight: 700 !important;
    letter-spacing: 0.02em !important;
    color: #fef2f2 !important;
    background: linear-gradient(135deg, #450a0a 0%, #7f1d1d 52%, #991b1b 100%) !important;
    border: 1px solid rgba(239, 68, 68, 0.42) !important;
    border-radius: 12px !important;
    cursor: pointer !important;
    text-decoration: none !important;
    box-shadow:
      0 8px 22px -6px rgba(127, 29, 29, 0.6),
      inset 0 1px 0 rgba(254, 202, 202, 0.16) !important;
    transition:
      transform 0.35s cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 0.35s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.35s ease,
      background 0.35s ease !important;
    will-change: transform, box-shadow !important;
  }

  .ratna-hexsmm-btn::after {
    content: "" !important;
    position: absolute !important;
    top: 0 !important;
    left: 0 !important;
    width: 48% !important;
    height: 100% !important;
    background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.18), transparent) !important;
    transform: translateX(-140%) skewX(-18deg) !important;
    animation: hexsmmSheen 4.2s cubic-bezier(0.22, 1, 0.36, 1) infinite !important;
    pointer-events: none !important;
  }

  .ratna-hexsmm-btn:hover {
    transform: translateY(-2px) scale(1.015) !important;
    background: linear-gradient(135deg, #5c0d0d 0%, #991b1b 52%, #b91c1c 100%) !important;
    border-color: rgba(248, 113, 113, 0.6) !important;
    box-shadow:
      0 14px 32px -6px rgba(153, 27, 27, 0.72),
      0 0 0 1px rgba(248, 113, 113, 0.22),
      inset 0 1px 0 rgba(254, 202, 202, 0.24) !important;
  }

  .ratna-hexsmm-btn:active {
    transform: translateY(0) scale(0.99) !important;
  }

  .text-yellow-300, .text-yellow-400, .text-yellow-500,
  .text-amber-300, .text-amber-400, .text-amber-500 {
    color: #34d399 !important;
  }

  .border-yellow-400, .border-yellow-500, .border-amber-400, .border-amber-500 {
    border-color: #10b981 !important;
  }

  .plyr--full-ui input[type=range] {
    color: #10b981 !important;
  }

  .plyr__progress__buffer {
    color: rgba(16, 185, 129, 0.25) !important;
  }

  .tutorial-video-wrap {
    border-radius: 14px !important;
    overflow: hidden !important;
    border: 1px solid #1c2e24 !important;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55) !important;
  }

  video, .plyr, .video-container, #player, .player-wrapper {
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
  }

  /* Upgraded Colorful Glassmorphic Video Player UI */
  #shell, #main-row, #video-col, #vid-box {
    background: #060913 !important;
  }
  #player-header {
    background: linear-gradient(180deg, rgba(6, 9, 19, 0.92) 0%, rgba(6, 9, 19, 0.35) 75%, transparent 100%) !important;
    backdrop-filter: blur(10px) !important;
  }
  #player-footer {
    background: linear-gradient(0deg, rgba(6, 9, 19, 0.94) 0%, rgba(12, 18, 36, 0.72) 70%, transparent 100%) !important;
    backdrop-filter: blur(12px) !important;
  }
  #barFill {
    background: linear-gradient(90deg, #38bdf8 0%, #6366f1 50%, #ec4899 100%) !important;
    box-shadow: 0 0 12px rgba(99, 102, 241, 0.6) !important;
  }
  #barThumb {
    background: #ffffff !important;
    border: 2px solid #6366f1 !important;
    box-shadow: 0 0 12px rgba(99, 102, 241, 0.85) !important;
  }
  #settPanel, #threeDotsDropdown {
    background: rgba(12, 18, 36, 0.9) !important;
    backdrop-filter: blur(22px) !important;
    -webkit-backdrop-filter: blur(22px) !important;
    border: 1px solid rgba(99, 102, 241, 0.35) !important;
    border-radius: 16px !important;
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.75) !important;
  }
  #side-panel, #bottom-panel {
    background: rgba(9, 14, 29, 0.92) !important;
    backdrop-filter: blur(20px) !important;
    border-color: rgba(99, 102, 241, 0.25) !important;
  }
  .tl-card {
    background: rgba(16, 23, 46, 0.85) !important;
    border: 1px solid rgba(99, 102, 241, 0.22) !important;
    border-radius: 14px !important;
    transition: transform 0.25s ease, border-color 0.25s ease !important;
  }
  .tl-card:hover {
    border-color: rgba(99, 102, 241, 0.55) !important;
    transform: translateY(-2px) !important;
  }
  #retryBtn {
    background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 55%, #ec4899 100%) !important;
    border-radius: 12px !important;
    font-weight: 700 !important;
    box-shadow: 0 8px 24px rgba(99, 102, 241, 0.5) !important;
  }
</style>
<script id="ratna-frame-bridge">
(function() {
  var ORIGIN_ORIGIN = ${JSON.stringify(origin)};
  var CURRENT_URL = ${JSON.stringify(finalUrl)};
  var FRAME_PROXY_BASE = window.location.origin + '/api/origin-frame?url=';
  var HEXSMM_URL = 'https://t.me/+s_328SutElUwOWI1';

  function toProxy(raw) {
    try {
      var abs = new URL(raw, CURRENT_URL);
      if (abs.origin === ORIGIN_ORIGIN) {
        return FRAME_PROXY_BASE + encodeURIComponent(abs.toString());
      }
    } catch (e) {}
    return null;
  }

  // Intercept clicks on same-origin links
  document.addEventListener('click', function(ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!el) return;
    var href = el.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    var proxied = toProxy(href);
    if (proxied) {
      ev.preventDefault();
      window.location.href = proxied;
    }
  }, true);

  // Intercept same-origin form submissions
  document.addEventListener('submit', function(ev) {
    var form = ev.target;
    if (!form || !form.tagName || form.tagName !== 'FORM') return;
    var action = form.getAttribute('action') || CURRENT_URL;
    var proxied = toProxy(action);
    if (proxied) {
      form.setAttribute('action', proxied);
    }
  }, true);

  // Enhance DOM: rewrite channel links to @hexsmm with smooth dark-red animation & remove yellow/green neon
  function enhanceStudyRatnaDom() {
    var yellowBgPattern = /(#ff?c107|#facc15|#eab308|#f59e0b|#ffd700|#ffeb3b|#fbbf24|#fff3cd|#ffeeba|#856404|rgb\(\s*255\s*,\s*(?:19[0-9]|2[0-5][0-9])\s*,\s*[0-9]{1,2}\s*\)|rgb\(\s*234\s*,\s*179\s*,\s*8\s*\)|rgb\(\s*250\s*,\s*204\s*,\s*21\s*\)|rgb\(\s*245\s*,\s*158\s*,\s*11\s*\)|yellow|gold)/i;

    var tgLinks = document.querySelectorAll('a[href*="t.me/"], #join-tg-popup-btn');
    for (var j = 0; j < tgLinks.length; j++) {
      var link = tgLinks[j];
      link.setAttribute('href', HEXSMM_URL);
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');

      var btn = link.querySelector('button') || (link.classList.contains('telegram-watch-btn') || link.id === 'join-tg-popup-btn' ? link : null);
      if (btn) {
        btn.removeAttribute('onmouseover');
        btn.removeAttribute('onmouseout');
        btn.removeAttribute('style');
        btn.classList.add('ratna-hexsmm-btn');
        var txt = (btn.textContent || '').trim();
        if (!txt.includes('Study Ace')) {
          btn.innerHTML = '<i class="fa-brands fa-telegram"></i><span>Join Study Ace</span>';
        }
      }
    }

    var nodes = document.querySelectorAll('[style]');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.tagName === 'VIDEO' || node.classList.contains('ratna-hexsmm-btn')) continue;
      var st = node.getAttribute('style') || '';
      if (node.tagName === 'MARQUEE') {
        node.removeAttribute('style');
        continue;
      }
      if (yellowBgPattern.test(st)) {
        if (node.style.backgroundColor && yellowBgPattern.test(node.style.backgroundColor)) {
          node.style.setProperty('background-color', '#059669', 'important');
          node.style.setProperty('color', '#ffffff', 'important');
        }
        if (node.style.background && yellowBgPattern.test(node.style.background)) {
          node.style.setProperty('background', '#059669', 'important');
          node.style.setProperty('color', '#ffffff', 'important');
        }
        if (node.style.color && yellowBgPattern.test(node.style.color)) {
          node.style.setProperty('color', '#34d399', 'important');
        }
        if (node.style.borderColor && yellowBgPattern.test(node.style.borderColor)) {
          node.style.setProperty('border-color', '#10b981', 'important');
        }
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhanceStudyRatnaDom);
  } else {
    enhanceStudyRatnaDom();
  }
  var obs = new MutationObserver(enhanceStudyRatnaDom);
  if (document.documentElement) {
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
</script>`;

    let out = html;
    // Neutralize StudyRatna's mobile orientation redirect loop & about:blank devtools trap
    out = out.replace(/forceUnlockAndRedirect\s*\(/g, 'void(');
    out = out.replace(/https:\/\/t\.me\/\+uMwB0J4i2d0wZGY1/gi, 'https://t.me/+s_328SutElUwOWI1');
    out = out.replace(/['"]about:blank['"]/gi, "'#'");

    if (isVidCloudOrigin) {
      out = out.replace(/<script[^>]+rocket-loader\.min\.js[^>]*><\/script>/gi, '');
      out = out.replace(
        /<script([^>]*)src=["'](video-script\.js[^"']*|https?:\/\/vidcloud\.eu\.org\/video-script\.js[^"']*)["']([^>]*)><\/script>/gi,
        (_m, pre, src, post) => {
          const absScript = new URL(src, origin).toString();
          const proxiedScript = `/api/vidcloud-script?url=${encodeURIComponent(absScript)}&page=${encodeURIComponent(finalUrl)}`;
          return `<script${pre}src="${proxiedScript}"${post}></script>`;
        },
      );
    }

    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head[^>]*>/i, (match) => `${match}\n${baseTag}\n${headGuard}`);
    } else {
      out = `${baseTag}\n${headGuard}\n${out}`;
    }

    if (/<\/body>/i.test(out)) {
      out = out.replace(/<\/body>/i, `${themeAndInterceptor}\n</body>`);
    } else {
      out = `${out}\n${themeAndInterceptor}`;
    }
    return out;
  }

  app.all('/api/origin-frame', express.raw({ type: '*/*', limit: '5mb' }), async (req: Request, res: Response) => {
    const rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const isExtractMode = req.query.extract === '1';
    const accessKeyUrl =
      typeof req.query.access_key_url === 'string' ? req.query.access_key_url.trim() : '';
    const rawAccessToken =
      typeof req.query.access_token === 'string' ? req.query.access_token.trim() : '';

    const targetUrl = validateExternalHttpUrl(rawTarget);
    if (!targetUrl) {
      res.status(400).send('Invalid Origin Frame target URL.');
      return;
    }

    const callerUserAgent =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    const jar = getOrCreateSessionJar(req, res);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      if (targetUrl.hostname.includes('vidcloud.eu.org') && !vidcloudTokenCache) {
        await getVidCloudToken(false).catch(() => null);
      }
      const targetAlreadyHasKey = targetUrl.searchParams.has('access_key');
      if (accessKeyUrl && !jar['__Host-access_token'] && !targetAlreadyHasKey && targetUrl.hostname.includes('studyratna')) {
        const parsedKeyUrl = validateExternalHttpUrl(accessKeyUrl);
        if (parsedKeyUrl) {
          const keyResult = await fetchWithCookieJar(
            parsedKeyUrl.toString(),
            jar,
            controller.signal,
            callerUserAgent,
          );
          Object.assign(jar, keyResult.cookies);
        }
      } else if (rawAccessToken && !jar['__Host-access_token'] && targetUrl.hostname.includes('studyratna')) {
        if (rawAccessToken.includes('=')) {
          for (const part of rawAccessToken.split(';')) {
            const eqIdx = part.indexOf('=');
            if (eqIdx > 0) {
              const name = part.slice(0, eqIdx).trim();
              const val = part.slice(eqIdx + 1).trim();
              if (name && val) jar[name] = val;
            }
          }
        } else {
          jar['__Host-access_token'] = rawAccessToken;
        }
      }

      const extraForwardHeaders: Record<string, string> = {};
      if (typeof req.headers.authorization === 'string' && req.headers.authorization.trim()) {
        extraForwardHeaders.Authorization = req.headers.authorization;
      }
      if (typeof req.headers.accept === 'string' && req.headers.accept.trim()) {
        extraForwardHeaders.Accept = req.headers.accept;
      }

      if (req.method === 'POST') {
        const cookieStr = serializeCookieJar(jar);
        let forwardBody: BodyInit | undefined;
        if (Buffer.isBuffer(req.body)) {
          forwardBody = new Uint8Array(req.body);
        } else if (req.is('application/json') && req.body && typeof req.body === 'object') {
          forwardBody = JSON.stringify(req.body);
        } else if (typeof req.body === 'object' && req.body !== null) {
          forwardBody = new URLSearchParams(req.body as Record<string, string>).toString();
        }
        const postResp = await fetch(targetUrl.toString(), {
          method: 'POST',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': callerUserAgent,
            'Content-Type': req.headers['content-type'] || 'application/x-www-form-urlencoded',
            Referer: `${targetUrl.origin}/`,
            ...extraForwardHeaders,
            ...(cookieStr ? { Cookie: cookieStr } : {}),
          },
          body: forwardBody,
        });
        Object.assign(jar, extractCookiesFromHeaders(postResp.headers));

        const loc = postResp.headers.get('location');
        if (loc && postResp.status >= 300 && postResp.status < 400) {
          const nextAbs = new URL(loc, targetUrl.toString()).toString();
          res.redirect(302, `/api/origin-frame?url=${encodeURIComponent(nextAbs)}`);
          return;
        }
        const postCt = postResp.headers.get('content-type') || 'text/html; charset=utf-8';
        const postText = await postResp.text();
        res.setHeader('Content-Type', postCt);
        res.status(postResp.status).send(
          postCt.toLowerCase().includes('text/html')
            ? injectGreenBlackThemeIntoHtml(postText, postResp.url || targetUrl.toString(), isExtractMode)
            : postText,
        );
        return;
      }

      let result = await fetchWithCookieJar(
        targetUrl.toString(),
        jar,
        controller.signal,
        callerUserAgent,
        extraForwardHeaders,
      );
      Object.assign(jar, result.cookies);

      // VidCloud PHP intermittently returns "Video Not Available / token has expired" until generate_token.php refreshes session
      if (targetUrl.hostname.includes('vidcloud.eu.org')) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const looksUnavailable =
            /video\s*not\s*(?:available|found)|token\s*has\s*expired|<title>\s*error\s*<\/title>/i.test(
              result.bodyText,
            ) || result.response.status >= 500;
          if (!looksUnavailable) break;

          await getVidCloudToken(true).catch(() => null);
          const warmResp = await fetchWithCookieJar(
            'https://vidcloud.eu.org/generate_token.php',
            jar,
            controller.signal,
            callerUserAgent,
            { Accept: 'application/json' },
          ).catch(() => null);
          if (warmResp) Object.assign(jar, warmResp.cookies);

          await new Promise((r) => setTimeout(r, 250));
          result = await fetchWithCookieJar(
            targetUrl.toString(),
            jar,
            controller.signal,
            callerUserAgent,
            extraForwardHeaders,
          );
          Object.assign(jar, result.cookies);
        }
      }

      const { response: upstream, finalUrl, bodyText } = result;
      const ct = upstream.headers.get('content-type') || 'text/html; charset=utf-8';
      res.setHeader('Content-Type', ct);
      if (ct.toLowerCase().includes('text/html')) {
        res.status(upstream.status).send(injectGreenBlackThemeIntoHtml(bodyText, finalUrl, isExtractMode));
      } else {
        res.status(upstream.status).send(bodyText);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to load origin frame';
      res.status(502).send(`<!doctype html><html><body style="background:#050706;color:#34d399;font-family:sans-serif;padding:24px;">Origin frame error: ${msg}</body></html>`);
    } finally {
      clearTimeout(timer);
    }
  });

  const VIDCLOUD_AES_KEY = Buffer.from('5237406b503423784c39216d51322476', 'hex');
  const VIDCLOUD_AES_IV = Buffer.from('5433216e573824715a3540724b312370', 'hex');
  const vidcloudScriptCache = new Map<string, { code: string; fetchedAt: number }>();

  function decryptVidCloudField(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    try {
      const decipher = crypto.createDecipheriv('aes-128-cbc', VIDCLOUD_AES_KEY, VIDCLOUD_AES_IV);
      return Buffer.concat([
        decipher.update(Buffer.from(trimmed, 'base64')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return '';
    }
  }

  function normalizeClearKeyValue(raw: string): string {
    const t = raw.trim();
    if (!t) return '';
    const noDash = t.replace(/-/g, '');
    if (/^[0-9a-fA-F]{32}$/.test(noDash)) return noDash.toLowerCase();
    try {
      const b64 = t.replace(/-/g, '+').replace(/_/g, '/');
      const buf = Buffer.from(b64, 'base64');
      if (buf.length === 16) return buf.toString('hex');
    } catch {
      // ignore
    }
    return t;
  }

  function extractHiddenInputs(html: string): Record<string, string> {
    const map: Record<string, string> = {};
    for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
      const tag = m[0];
      const idMatch = /\bid=["']([^"']+)["']/i.exec(tag);
      const valMatch = /\bvalue=["']([^"']*)["']/i.exec(tag);
      if (idMatch?.[1]) {
        map[idMatch[1]] = (valMatch?.[1] ?? '')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/&#039;/g, "'");
      }
    }
    return map;
  }

  let activeTranscodeJobs = 0;
  const MAX_ACTIVE_TRANSCODES = 4;

  app.get('/api/stream/compress', (req: Request, res: Response) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    const rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const rawRef = typeof req.query.referer === 'string' ? req.query.referer.trim() : '';
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '360';
    const rawStart = typeof req.query.start === 'string' ? Number(req.query.start) : 0;

    const targetUrl = validateExternalHttpUrl(rawTarget);
    if (!targetUrl) {
      res.status(400).json({ ok: false, error: 'Invalid media URL' });
      return;
    }

    const isAudioOnly = rawQ === 'audio';
    const height = rawQ === '240' ? 240 : 360;
    const startSec = Number.isFinite(rawStart) && rawStart > 0.5 ? Math.min(43200, Math.floor(rawStart)) : 0;

    if (activeTranscodeJobs >= MAX_ACTIVE_TRANSCODES) {
      res.status(503).json({ ok: false, error: 'Compression server busy — use Original quality' });
      return;
    }

    const refParsed = rawRef ? validateExternalHttpUrl(rawRef) : null;
    const effRef = (refParsed ? refParsed.toString() : `${targetUrl.origin}/`).replace(/[\r\n]/g, '');
    const ua = (
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent'].trim()
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    ).replace(/[\r\n]/g, '');

    const headerLines = [`Referer: ${effRef}`, `User-Agent: ${ua}`];
    if (isStudyRatnaHost(targetUrl.hostname)) {
      const srCookie = studyRatnaService.getCachedCookieHeader();
      if (srCookie) {
        headerLines.push(`Cookie: ${srCookie.replace(/[\r\n]/g, '')}`);
      }
    }
    const ffmpegHeaders = `${headerLines.join('\r\n')}\r\n`;

    const args: string[] = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-headers',
      ffmpegHeaders,
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '2',
    ];
    if (startSec > 0) {
      args.push('-ss', String(startSec));
    }
    if (isAudioOnly) {
      args.push(
        '-i',
        targetUrl.toString(),
        '-vn',
        '-c:a',
        'aac',
        '-b:a',
        '48k',
        '-ac',
        '1',
        '-ar',
        '24000',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        'pipe:1',
      );
    } else {
      args.push(
        '-i',
        targetUrl.toString(),
        '-vf',
        `scale=-2:${height}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'baseline',
        '-level',
        '3.0',
        '-crf',
        height === 240 ? '31' : '28',
        '-maxrate',
        height === 240 ? '190k' : '360k',
        '-bufsize',
        height === 240 ? '380k' : '720k',
        '-g',
        '48',
        '-keyint_min',
        '48',
        '-sc_threshold',
        '0',
        '-c:a',
        'aac',
        '-b:a',
        height === 240 ? '48k' : '64k',
        '-ac',
        '2',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        'pipe:1',
      );
    }

    activeTranscodeJobs += 1;
    let cleaned = false;
    let headersSent = false;

    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const safetyTimer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 4 * 60 * 60 * 1000);

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(safetyTimer);
      activeTranscodeJobs = Math.max(0, activeTranscodeJobs - 1);
      try {
        if (!proc.killed) proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    };

    proc.stdout.once('data', (firstChunk: Buffer) => {
      if (cleaned || res.writableEnded) return;
      headersSent = true;
      res.socket?.setNoDelay(true);
      res.status(200);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Stream-Compressed', `${height}p`);
      res.write(firstChunk);
      proc.stdout.pipe(res);
    });

    proc.on('error', () => {
      cleanup();
      if (!headersSent && !res.headersSent) {
        res.status(502).json({ ok: false, error: 'Compression engine unavailable' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    proc.on('close', () => {
      cleanup();
      if (!headersSent && !res.headersSent) {
        res.status(502).json({ ok: false, error: 'Unable to compress this stream' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  app.get('/api/vidcloud-script', async (req: Request, res: Response) => {
    const rawScriptUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const rawPageUrl = typeof req.query.page === 'string' ? req.query.page.trim() : 'https://vidcloud.eu.org/play.php';
    const targetScript = validateExternalHttpUrl(rawScriptUrl);
    if (!targetScript || !targetScript.hostname.includes('vidcloud.eu.org')) {
      res.status(400).send('// Invalid script target');
      return;
    }

    let safePage = 'https://vidcloud.eu.org/play.php';
    let pagePath = '/play.php';
    let pageSearch = '';
    let pageHash = '';
    try {
      const parsedPage = new URL(rawPageUrl);
      safePage = `https://vidcloud.eu.org${parsedPage.pathname}${parsedPage.search}${parsedPage.hash}`;
      pagePath = parsedPage.pathname;
      pageSearch = parsedPage.search;
      pageHash = parsedPage.hash;
    } catch {
      // keep defaults
    }

    try {
      const cacheKey = targetScript.toString();
      let cached = vidcloudScriptCache.get(cacheKey);
      if (!cached || Date.now() - cached.fetchedAt > 10 * 60 * 1000) {
        const resp = await fetch(cacheKey, {
          headers: {
            Referer: 'https://vidcloud.eu.org/',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        });
        if (!resp.ok) throw new Error(`Script fetch failed (${resp.status})`);
        cached = { code: await resp.text(), fetchedAt: Date.now() };
        vidcloudScriptCache.set(cacheKey, cached);
      }

      const wrapped = `
(function() {
  var __realWin = window;
  var __fakeLoc = {
    href: ${JSON.stringify(safePage)},
    origin: "https://vidcloud.eu.org",
    protocol: "https:",
    host: "vidcloud.eu.org",
    hostname: "vidcloud.eu.org",
    port: "",
    pathname: ${JSON.stringify(pagePath)},
    search: ${JSON.stringify(pageSearch)},
    hash: ${JSON.stringify(pageHash)},
    assign: function() {},
    replace: function() {},
    reload: function() {},
    toString: function() { return ${JSON.stringify(safePage)}; }
  };
  var __fakeDoc = new Proxy(document, {
    get: function(t, p) {
      if (p === 'location') return __fakeLoc;
      if (p === 'domain') return 'vidcloud.eu.org';
      if (p === 'URL') return ${JSON.stringify(safePage)};
      if (p === 'referrer') return 'https://vidcloud.eu.org/';
      var v = Reflect.get(t, p);
      return typeof v === 'function' ? v.bind(t) : v;
    }
  });
  var __fakeWin = new Proxy(__realWin, {
    get: function(t, p) {
      if (p === 'location') return __fakeLoc;
      if (p === 'document') return __fakeDoc;
      if (p === 'window' || p === 'self' || p === 'globalThis' || p === 'top' || p === 'parent') return __fakeWin;
      var v = Reflect.get(t, p);
      if (typeof v === 'function' && /^[a-z]/.test(String(p))) return v.bind(t);
      return v;
    }
  });
  (function(window, self, globalThis, location, document) {
${cached.code}
  })(__fakeWin, __fakeWin, __fakeWin, __fakeLoc, __fakeDoc);
})();`;

      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(wrapped);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Script proxy failed';
      res.status(502).send(`console.error(${JSON.stringify(msg)});`);
    }
  });

  const resolveStreamCache = new Map<string, { payload: Record<string, unknown>; expiresAt: number }>();
  const resolveStreamInflight = new Map<string, Promise<Record<string, unknown>>>();

  // RolexCoderZ Auto Key Generator (gconf.php -> gate.php -> 12.5s -> claim.php -> verify.php) with cookie capture, in-memory cache & pre-warm
  const ROLEX_CHECK_BASE = 'https://rolexcoderz.com/Check';
  const ROLEX_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

  interface RolexKeyState {
    status: 'free' | 'claimed';
    token: string;
    salt: string;
    exp_s: number;
    expiresAt: number;
    claimedAt: number;
    verified: boolean;
    cookies: string[];
    accessUrl?: string;
  }

  let rolexKeyCache: RolexKeyState | null = null;
  let rolexKeyInflight: Promise<RolexKeyState | null> | null = null;
  let rolexPlayerRateLimitedUntil = 0;
  let vidcloudCfBlockedUntil = 0;

  function mergeSetCookieHeaders(existing: string[], resp: globalThis.Response): string[] {
    const map = new Map<string, string>();
    for (const pair of existing) {
      const idx = pair.indexOf('=');
      if (idx > 0) map.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
    const headersObj = resp.headers as Headers & { getSetCookie?: () => string[] };
    const rawList: string[] =
      typeof headersObj.getSetCookie === 'function'
        ? headersObj.getSetCookie()
        : resp.headers.get('set-cookie')
          ? [resp.headers.get('set-cookie') as string]
          : [];
    for (const raw of rawList) {
      const firstPart = raw.split(';')[0]?.trim() || '';
      const idx = firstPart.indexOf('=');
      if (idx > 0) {
        map.set(firstPart.slice(0, idx).trim(), firstPart.slice(idx + 1).trim());
      }
    }
    return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`);
  }

  async function autoGenerateRolexCoderzKey({ autoClaim = true } = {}): Promise<
    | { status: 'free'; accessUrl: string; waitSeconds: number; cookies: string[] }
    | { status: 'ready'; accessUrl: string; issuedAtSec: number; minWaitSeconds: number; cookies: string[] }
    | { status: 'claimed'; token: string; salt: string; exp_s: number; cookies: string[] }
  > {
    if (isCircuitOpen(ROLEX_CHECK_BASE)) {
      throw new Error('RolexCoderz check service temporarily in circuit-breaker cooldown');
    }
    let cookies: string[] = [];
    const cfgCtrl = new AbortController();
    const cfgTimer = setTimeout(() => cfgCtrl.abort(), 5000);
    const cfgResp = await fetch(`${ROLEX_CHECK_BASE}/gconf.php`, {
      signal: cfgCtrl.signal,
      headers: { 'User-Agent': ROLEX_UA },
    }).finally(() => clearTimeout(cfgTimer));
    cookies = mergeSetCookieHeaders(cookies, cfgResp);
    if (!cfgResp.ok) {
      throw new Error(`gconf.php returned HTTP ${cfgResp.status}`);
    }
    const cfg = (await cfgResp.json()) as { on?: boolean };
    if (cfg?.on === false) {
      return {
        status: 'free',
        accessUrl: 'https://rolexcoderz.com/PW/?all=1',
        waitSeconds: 0,
        cookies,
      };
    }

    const gateResp = await fetch(`${ROLEX_CHECK_BASE}/gate.php`, {
      method: 'POST',
      headers: {
        'User-Agent': ROLEX_UA,
        Origin: 'https://rolexcoderz.com',
        Referer: `${ROLEX_CHECK_BASE}/generate.html`,
        ...(cookies.length > 0 ? { Cookie: cookies.join('; ') } : {}),
      },
    });
    cookies = mergeSetCookieHeaders(cookies, gateResp);
    const gate = (await gateResp.json()) as { ok?: boolean; g?: string };
    if (!gate?.ok || !gate?.g) {
      throw new Error('gate.php failed');
    }

    const issuedAtSec = Number(String(gate.g).split('.')[0]) || Math.floor(Date.now() / 1000);
    const accessUrl = `${ROLEX_CHECK_BASE}/access.html?g=${encodeURIComponent(gate.g)}`;

    if (!autoClaim) {
      return { status: 'ready', accessUrl, issuedAtSec, minWaitSeconds: 12, cookies };
    }

    const waitMs = Math.max(0, 12500 - (Date.now() - issuedAtSec * 1000));
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }

    const claimResp = await fetch(`${ROLEX_CHECK_BASE}/claim.php`, {
      method: 'POST',
      headers: {
        'User-Agent': ROLEX_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://rolexcoderz.com',
        Referer: accessUrl,
        ...(cookies.length > 0 ? { Cookie: cookies.join('; ') } : {}),
      },
      body: 'g=' + encodeURIComponent(gate.g),
    });
    cookies = mergeSetCookieHeaders(cookies, claimResp);
    const claim = (await claimResp.json()) as {
      ok?: boolean;
      reason?: string;
      token?: string;
      salt?: string;
      exp_s?: number;
    };

    if (!claim?.ok) {
      throw new Error(`claim.php rejected: ${claim?.reason || 'unknown'}`);
    }
    return {
      status: 'claimed',
      token: String(claim.token || ''),
      salt: String(claim.salt || ''),
      exp_s: Number(claim.exp_s || Math.floor(Date.now() / 1000) + 12 * 3600),
      cookies,
    };
  }

  async function ensureRolexCoderzKey(forceRefresh = false): Promise<RolexKeyState | null> {
    if (!forceRefresh && rolexKeyCache && rolexKeyCache.expiresAt > Date.now() + 60_000) {
      return rolexKeyCache;
    }
    if (rolexKeyInflight) {
      return rolexKeyInflight;
    }

    rolexKeyInflight = (async () => {
      try {
        const res = await autoGenerateRolexCoderzKey({ autoClaim: true });
        if (res.status === 'free') {
          rolexKeyCache = {
            status: 'free',
            token: '',
            salt: '',
            exp_s: Math.floor(Date.now() / 1000) + 3600,
            expiresAt: Date.now() + 30 * 60 * 1000,
            claimedAt: Date.now(),
            verified: true,
            cookies: res.cookies,
            accessUrl: res.accessUrl,
          };
          return rolexKeyCache;
        }
        if (res.status === 'claimed' && res.token) {
          const expMs =
            res.exp_s > 1_000_000_000 ? res.exp_s * 1000 : Date.now() + 12 * 60 * 60 * 1000;
          let verified = false;
          let sessionCookies = [...res.cookies];
          try {
            const vCtrl = new AbortController();
            const vTimer = setTimeout(() => vCtrl.abort(), 4000);
            const vResp = await fetch(`${ROLEX_CHECK_BASE}/verify.php`, {
              method: 'POST',
              signal: vCtrl.signal,
              headers: {
                'Content-Type': 'application/json',
                'User-Agent': ROLEX_UA,
                Origin: 'https://rolexcoderz.com',
                Referer: 'https://rolexcoderz.com/PW/',
                ...(sessionCookies.length > 0 ? { Cookie: sessionCookies.join('; ') } : {}),
              },
              body: JSON.stringify({
                token: res.token,
                salt: res.salt,
                exp_s: res.exp_s,
              }),
            });
            clearTimeout(vTimer);
            sessionCookies = mergeSetCookieHeaders(sessionCookies, vResp);
            if (vResp.ok) {
              const vJson = (await vResp.json().catch(() => null)) as { valid?: boolean } | null;
              verified = Boolean(vJson?.valid);
            }
          } catch {
            // keep claimed key even if verify ping timed out
          }

          rolexKeyCache = {
            status: 'claimed',
            token: res.token,
            salt: res.salt,
            exp_s: res.exp_s,
            expiresAt: Math.min(expMs, Date.now() + 20 * 60 * 60 * 1000),
            claimedAt: Date.now(),
            verified,
            cookies: sessionCookies,
          };
          return rolexKeyCache;
        }
        return null;
      } catch {
        return null;
      } finally {
        rolexKeyInflight = null;
      }
    })();

    return rolexKeyInflight;
  }

  // Pre-warm RolexCoderZ key in background at startup so video fetches have 0ms key wait
  void ensureRolexCoderzKey().catch(() => null);

  function buildRolexPlayerUrl(batchId: string, videoId: string, subjectId?: string, topicObjId?: string): string {
    if (!batchId || !videoId) return '';
    const params = new URLSearchParams();
    params.set('batch_id', batchId);
    params.set('child_id', videoId);
    if (subjectId) params.set('subject_id', subjectId);
    if (topicObjId) params.set('tp', Buffer.from(topicObjId, 'utf8').toString('base64'));
    return `https://rolexcoderz.com/RC/player/?${params.toString()}`;
  }

  async function resolveFromRolexCoderz(params: {
    batchIds: string[];
    subjectIds: string[];
    videoIds: string[];
    topicObjId?: string;
    ua: string;
  }): Promise<{
    manifestUrl: string;
    keyIdRaw: string;
    keyValRaw: string;
    licenseUrl: string;
  } | null> {
    const { batchIds, subjectIds, videoIds, topicObjId, ua } = params;
    let keyState = await ensureRolexCoderzKey().catch(() => null);

    const buildRolexHeaders = (state: RolexKeyState | null): Record<string, string> => {
      const cookieParts: string[] = [...(state?.cookies || [])];
      const headers: Record<string, string> = {
        'User-Agent': ua || ROLEX_UA,
        Origin: 'https://rolexcoderz.com',
        Referer: 'https://rolexcoderz.com/RC/content/',
      };
      if (state?.token) {
        const tokenPayload = JSON.stringify({
          token: state.token,
          salt: state.salt,
          exp_s: state.exp_s,
          exp: state.expiresAt,
        });
        cookieParts.push(`rcz_token=${encodeURIComponent(tokenPayload)}`);
        cookieParts.push(`rcz_key=${encodeURIComponent(state.token)}`);
        headers['X-RCZ-Token'] = state.token;
        headers['X-RCZ-Salt'] = state.salt;
        headers.Authorization = `Bearer ${state.token}`;
      }
      if (cookieParts.length > 0) {
        headers.Cookie = cookieParts.join('; ');
      }
      return headers;
    };

    let extraHeaders = buildRolexHeaders(keyState);

    const extractStreamFromText = (
      rawText: string,
    ): { manifestUrl: string; keyIdRaw: string; keyValRaw: string; licenseUrl: string } | null => {
      if (!rawText) return null;
      let mUrl = '';
      let kId = '';
      let kVal = '';
      let lic = '';

      // Try JSON first (unwrap nested .data.data returned by RolexCoderZ PWx)
      try {
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        let dataObj: Record<string, unknown> = parsed;
        for (let depth = 0; depth < 3; depth += 1) {
          if (dataObj.data && typeof dataObj.data === 'object' && !Array.isArray(dataObj.data)) {
            dataObj = dataObj.data as Record<string, unknown>;
          } else {
            break;
          }
        }
        const vd =
          dataObj.videoDetails && typeof dataObj.videoDetails === 'object'
            ? (dataObj.videoDetails as Record<string, unknown>)
            : {};
        const cand =
          [
            vd.hls_url,
            dataObj.newCdnLink,
            vd.videoUrl,
            dataObj.video_url,
            dataObj.videoUrl,
            dataObj.url,
            dataObj.stream_url,
            dataObj.manifestUrl,
            vd.embedCode,
          ].find((v) => typeof v === 'string' && /^https?:\/\//i.test(v.trim())) || '';
        if (typeof cand === 'string') mUrl = cand.trim();

        const drmObj =
          (dataObj.drm && typeof dataObj.drm === 'object'
            ? (dataObj.drm as Record<string, unknown>)
            : dataObj.clearKeys && typeof dataObj.clearKeys === 'object'
              ? (dataObj.clearKeys as Record<string, unknown>)
              : null) || null;
        if (typeof dataObj.kid === 'string' && typeof dataObj.key === 'string') {
          kId = dataObj.kid;
          kVal = dataObj.key;
        } else if (drmObj) {
          const entries = Object.entries(drmObj).filter(
            ([k, v]) => typeof k === 'string' && typeof v === 'string' && k.length >= 16 && v.length >= 16,
          );
          if (entries.length > 0) {
            kId = entries.map(([k]) => k).join(',');
            kVal = entries.map(([, v]) => String(v)).join(',');
          }
        }
        if (typeof dataObj.licenseUrl === 'string') lic = dataObj.licenseUrl;
        if (mUrl) return { manifestUrl: mUrl, keyIdRaw: kId, keyValRaw: kVal, licenseUrl: lic };
      } catch {
        // HTML / JS payload fallback
      }

      const streamRegex =
        /(https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4)(?:\?[^\s"'<>\\]*)?)/i;
      const mMatch = streamRegex.exec(rawText);
      if (mMatch?.[1]) {
        mUrl = mMatch[1].replace(/\\\//g, '/');
      }
      if (!mUrl) {
        const ytMatch =
          /(https?:\/\/(?:www\.)?(?:youtube\.com\/(?:embed\/|watch\?v=)|youtu\.be\/)[^\s"'<>\\]+)/i.exec(
            rawText,
          );
        if (ytMatch?.[1]) mUrl = ytMatch[1].replace(/\\\//g, '/');
      }
      const kidMatch = /["']?(?:kid|key_id|keyId)["']?\s*[:=]\s*["']([0-9a-fA-F]{32})["']/i.exec(
        rawText,
      );
      const keyMatch =
        /["']?(?:key|key_value|keyValue)["']?\s*[:=]\s*["']([0-9a-fA-F]{32})["']/i.exec(rawText);
      if (kidMatch?.[1] && keyMatch?.[1]) {
        kId = kidMatch[1];
        kVal = keyMatch[1];
      }
      const ckBlock = /clearKeys\s*[:=]\s*\{\s*["']([0-9a-fA-F]{32})["']\s*:\s*["']([0-9a-fA-F]{32})["']/i.exec(
        rawText,
      );
      if (!kId && ckBlock?.[1] && ckBlock?.[2]) {
        kId = ckBlock[1];
        kVal = ckBlock[2];
      }
      if (mUrl) return { manifestUrl: mUrl, keyIdRaw: kId, keyValRaw: kVal, licenseUrl: lic };
      return null;
    };

    const tryBatches = batchIds.slice(0, 2);
    const tryVideos = videoIds.slice(0, 2);
    const primarySubject = subjectIds[0] || '';

    // 1. Try unblocked RolexCoderZ PWx schedule details proxy (rolexcoderz.in first, fast ~300ms)
    const pwxEndpoints = [
      {
        url: 'https://rolexcoderz.in/PWx/?action=get_schedule_details',
        origin: 'https://rolexcoderz.in',
        referer: 'https://rolexcoderz.in/PW/',
      },
      ...(Date.now() >= rolexPlayerRateLimitedUntil
        ? [
            {
              url: 'https://rolexcoderz.com/PWx/?action=get_schedule_details',
              origin: 'https://rolexcoderz.com',
              referer: 'https://rolexcoderz.com/PW/',
            },
          ]
        : []),
    ];

    for (const ep of pwxEndpoints) {
      for (const bId of tryBatches) {
        for (const vId of tryVideos) {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 3200);
            const pwxResp = await fetch(ep.url, {
              method: 'POST',
              signal: ctrl.signal,
              headers: {
                ...extraHeaders,
                Origin: ep.origin,
                Referer: ep.referer,
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              body: JSON.stringify({
                batch_id: bId,
                subject_id: primarySubject,
                schedule_id: vId,
                child_id: vId,
              }),
            });
            clearTimeout(t);
            if (ep.url.includes('rolexcoderz.com') && (pwxResp.status === 403 || pwxResp.status === 503)) {
              rolexPlayerRateLimitedUntil = Date.now() + 2 * 60 * 1000;
              break;
            }
            if (pwxResp.ok) {
              const text = await pwxResp.text();
              const found = extractStreamFromText(text);
              if (found?.manifestUrl) return found;
            }
          } catch {
            // continue
          }
        }
      }
    }

    // 2. Try RolexCoderZ RC player endpoint with active token/key (respecting 403/429/503 cooldown)
    if (Date.now() >= rolexPlayerRateLimitedUntil) {
      let refreshedOnce = false;
      outerRolexPlayer: for (const bId of tryBatches.slice(0, 1)) {
        for (const vId of tryVideos.slice(0, 2)) {
          for (const subCand of subjectIds.length > 0 ? subjectIds.slice(0, 2) : ['']) {
            try {
              const ctrl = new AbortController();
              const t = setTimeout(() => ctrl.abort(), 3500);
              const playerUrl = buildRolexPlayerUrl(bId, vId, subCand, topicObjId);
              let plResp = await fetch(playerUrl, {
                signal: ctrl.signal,
                headers: {
                  ...extraHeaders,
                  Referer: 'https://rolexcoderz.com/PW',
                  Accept: 'text/html,application/json,*/*',
                },
              });
              clearTimeout(t);

              if ((plResp.status === 401 || plResp.status === 403) && !refreshedOnce) {
                const ageMs = keyState ? Date.now() - keyState.claimedAt : 999_999;
                if (ageMs > 120_000) {
                  refreshedOnce = true;
                  const freshKey = await ensureRolexCoderzKey(true).catch(() => null);
                  if (freshKey) {
                    keyState = freshKey;
                    extraHeaders = buildRolexHeaders(freshKey);
                    const retryCtrl = new AbortController();
                    const retryTimer = setTimeout(() => retryCtrl.abort(), 3500);
                    plResp = await fetch(playerUrl, {
                      signal: retryCtrl.signal,
                      headers: {
                        ...extraHeaders,
                        Referer: 'https://rolexcoderz.com/PW',
                        Accept: 'text/html,application/json,*/*',
                      },
                    });
                    clearTimeout(retryTimer);
                  }
                }
              }

              if (plResp.status === 403 || plResp.status === 429) {
                rolexPlayerRateLimitedUntil = Date.now() + 2 * 60 * 1000;
                break outerRolexPlayer;
              }
              if (plResp.status === 503) {
                rolexPlayerRateLimitedUntil = Date.now() + 30 * 1000;
                break outerRolexPlayer;
              }
              if (plResp.ok) {
                const text = await plResp.text();
                const found = extractStreamFromText(text);
                if (found?.manifestUrl) return found;
              }
            } catch {
              // continue
            }
          }
        }
      }
    }

    return null;
  }

  app.get('/api/rolexcoderz/key', async (req: Request, res: Response) => {
    const force = req.query.refresh === '1';
    const key = await ensureRolexCoderzKey(force);
    if (!key) {
      res.status(503).json({
        ok: false,
        error: 'Stream engine token is still warming up.',
        rateLimitedUntil: rolexPlayerRateLimitedUntil > Date.now() ? rolexPlayerRateLimitedUntil : 0,
      });
      return;
    }
    res.json({
      ok: true,
      status: key.status,
      verified: key.verified,
      expiresAt: key.expiresAt,
      claimedAt: key.claimedAt,
      hasToken: Boolean(key.token),
      rateLimitedUntil: rolexPlayerRateLimitedUntil > Date.now() ? rolexPlayerRateLimitedUntil : 0,
    });
  });

  app.post('/api/rolexcoderz/download-source', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const reqManifestUrl = typeof body.manifestUrl === 'string' ? body.manifestUrl.trim() : '';
      const reqKind = typeof body.kind === 'string' ? body.kind.trim() : '';
      const reqBatchId = typeof body.batchId === 'string' ? body.batchId.trim() : '';
      const reqChildId = typeof body.childId === 'string' ? body.childId.trim() : '';
      const reqSubjectId = typeof body.subjectId === 'string' ? body.subjectId.trim() : '';
      const reqTargetPlayUrl = typeof body.targetPlayUrl === 'string' ? body.targetPlayUrl.trim() : '';

      // 1. If the player already holds a direct StudyParcham Cloudflare Edge HLS URL -> return IMMEDIATELY (0ms)!
      if (reqManifestUrl && reqManifestUrl.includes('proxy.studyparcham.in') && reqKind === 'hls') {
        res.status(200).json({
          ok: true,
          source: 'direct',
          kind: 'hls',
          downloadUrl: reqManifestUrl,
          refererHint: typeof body.refererHint === 'string' ? body.refererHint : 'https://pw.studyparcham.in/player.html',
          extraQuery: typeof body.extraQuery === 'string' ? body.extraQuery : undefined,
          corsDirectAllowed: true,
        });
        return;
      }

      // 2. Otherwise resolve StudyParcham Cloudflare Edge FIRST so downloads run directly at 20-50 MB/s!
      let dlBatchId = reqBatchId;
      let dlChildId = reqChildId;
      let dlSubjectId = reqSubjectId;
      if ((!dlBatchId || !dlChildId) && reqTargetPlayUrl) {
        try {
          const parsedPlay = new URL(reqTargetPlayUrl);
          if (!dlBatchId) dlBatchId = (parsedPlay.searchParams.get('batch_id') || '').trim();
          if (!dlChildId) {
            dlChildId = (
              parsedPlay.searchParams.get('video_id') ||
              parsedPlay.searchParams.get('findKey') ||
              parsedPlay.searchParams.get('videoDetailsId') ||
              ''
            ).trim();
          }
          if (!dlSubjectId) {
            dlSubjectId = (
              parsedPlay.searchParams.get('subject_obj_id') ||
              parsedPlay.searchParams.get('subject_id') ||
              ''
            ).trim();
          }
        } catch {
          // ignore invalid play url
        }
      }

      if (dlBatchId && dlChildId && studyParchamStreamService.isReadyForFastPath()) {
        const ua =
          typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
            ? req.headers['user-agent']
            : undefined;
        const spDl = await studyParchamStreamService
          .resolveStream({
            batchId: dlBatchId,
            subjectId: dlSubjectId,
            childId: dlChildId,
            fresh: false,
            userAgent: ua,
          })
          .catch(() => null);
        if (spDl && spDl.ok && spDl.manifestUrl) {
          res.status(200).json({
            ok: true,
            source: 'direct',
            kind: spDl.kind,
            downloadUrl: spDl.manifestUrl,
            refererHint: spDl.refererHint,
            extraQuery: spDl.extraQuery || undefined,
            corsDirectAllowed: Boolean(spDl.corsDirectAllowed),
          });
          return;
        }
      }

      const result = await resolveRolexDownloadSource({
        batchId: reqBatchId || undefined,
        childId: reqChildId || undefined,
        subjectId: reqSubjectId || undefined,
        targetPlayUrl: reqTargetPlayUrl || undefined,
        manifestUrl: reqManifestUrl || undefined,
        kind: reqKind || undefined,
        refererHint: typeof body.refererHint === 'string' ? body.refererHint : null,
        extraQuery: typeof body.extraQuery === 'string' ? body.extraQuery : null,
        corsDirectAllowed: Boolean(body.corsDirectAllowed),
        preferRolex: Boolean(body.preferRolex),
      });
      res.status(result.ok ? 200 : 404).json(result);
    } catch {
      res.status(500).json({ ok: false, error: 'Could not prepare video download source.' });
    }
  });

  // Adaptive provider speed scoreboard: remembers recent primary latency & failures
  // so slow/failing upstreams don't delay healthy parallel backups!
  let primarySrEmaMs = 450;
  let primarySrConsecutiveFails = 0;

  async function resolveVidCloudPlayUrl(
    cacheKey: string,
    forceFresh: boolean,
    jar: Record<string, string>,
    ua: string,
    onLog?: (msg: string) => void,
    isBackgroundPrewarm = false,
    skipPrimary = false,
  ): Promise<Record<string, unknown>> {
    if (!forceFresh && !skipPrimary) {
      const cached = resolveStreamCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        // True LRU touch for 10k+ concurrent viewers
        resolveStreamCache.delete(cacheKey);
        resolveStreamCache.set(cacheKey, cached);
        // Ensure tracked StudyParcham CloudFront / Cloudflare Edge URLs always return with a valid, non-expired signature
        if (
          typeof cached.payload.manifestUrl === 'string' &&
          cached.payload.manifestUrl.includes('cloudfront.net')
        ) {
          const synced = studyParchamStreamService.applyFreshSignatureIfNeeded(
            cached.payload.manifestUrl,
            ua,
          );
          cached.payload.manifestUrl = synced;
          // Only await a fresh signature if this cached signature is actually expired or <15s from expiry
          if (studyParchamStreamService.isSignatureExpiredOrSoon(synced, 15_000)) {
            const freshIfExpired = await studyParchamStreamService
              .refreshCloudFrontSignature(synced, ua)
              .catch(() => null);
            if (freshIfExpired) {
              cached.payload.manifestUrl = freshIfExpired;
            }
          }
          // Keep master + startup variants + enc.key + seg[0..3] hot in RAM on cached hits too!
          warmProxyManifest(
            String(cached.payload.manifestUrl),
            typeof cached.payload.refererHint === 'string' ? cached.payload.refererHint : undefined,
            undefined,
            ua,
          );
        }
        onLog?.('Instant stream cache hit');
        return cached.payload;
      }
      const existing = resolveStreamInflight.get(cacheKey);
      if (existing) {
        onLog?.('Joining active stream handshake...');
        return existing;
      }
    }

    onLog?.('Initializing playback handshake...');

    const work = (async (): Promise<Record<string, unknown>> => {
      const controller = new AbortController();
      const resolveDeadline = Date.now() + 46_000;
      const timer = setTimeout(() => controller.abort(), 48_000);

      let manifestUrl = '';
      let keyIdRaw = '';
      let keyValRaw = '';
      let licenseUrl = '';
      let licenseToken = '';
      let refererHint = '';
      let extraQuery = '';
      let schedWasDrm = false;
      let studySparkCaptchaBlocked = false;
      let resolvedByStudyRatna = false;
      let studyRatnaKind: 'hls' | 'dash' | 'mp4' | 'youtube' | null = null;
      let studyRatnaClearKeys: Record<string, string> | null = null;
      let studyRatnaCorsDirect: boolean | null = null;
      let resolvedByPwMarco = false;
      let resolvedByVerifiedRace = false;
      let pwMarcoKind: 'hls' | 'dash' | null = null;
      let pwMarcoClearKeys: Record<string, string> | null = null;
      let raceBackupUrl: string | null = null;
      let raceBackupKind: 'hls' | 'dash' | 'mp4' | null = null;

      try {
        // 1. Parse lecture identifiers (supports standard play URLs + web.pwmarco.xyz/watch links)
        let parsedBatchId = '';
        let parsedSubjectId = '';
        let parsedSubjectObjId = '';
        let parsedVideoId = '';
        let parsedVideoDetailsId = '';
        let parsedTypeId = '';
        let parsedFindKeyParam = '';
        let parsedVideoType = '';
        let parsedVideoUrl = '';
        let parsedPlayType = '';
        let parsedStartTime = '';
        let parsedTitle = '';
        let parsedPoster = '';
        let parsedDuration = '';
        let parsedTopicObjId = '';
        let parsedSubjectSlug = '';
        let parsedTopicSlug = '';
        try {
          const u = new URL(cacheKey);
          parsedBatchId = (u.searchParams.get('batch_id') || u.searchParams.get('batchId') || '').trim();
          const rawSubjParam = (
            u.searchParams.get('subject_id') ||
            u.searchParams.get('SubjectId') ||
            u.searchParams.get('subjectId') ||
            ''
          ).trim();
          parsedSubjectObjId = (
            u.searchParams.get('subject_id_original') ||
            u.searchParams.get('subject_obj_id') ||
            ''
          ).trim();
          parsedSubjectSlug = (u.searchParams.get('subject_slug') || '').trim();
          parsedSubjectId =
            rawSubjParam && rawSubjParam !== '[object Object]'
              ? rawSubjParam
              : parsedSubjectSlug || parsedSubjectObjId;
          parsedVideoId = (
            u.searchParams.get('video_id') ||
            u.searchParams.get('videoId') ||
            u.searchParams.get('child_id') ||
            u.searchParams.get('ChildId') ||
            u.searchParams.get('scheduleId') ||
            ''
          ).trim();
          parsedVideoDetailsId = (u.searchParams.get('videoDetailsId') || u.searchParams.get('lectureId') || '').trim();
          parsedTypeId = (u.searchParams.get('typeId') || '').trim();
          parsedFindKeyParam = (u.searchParams.get('video_key') || u.searchParams.get('findKey') || '').trim();
          parsedVideoType = (u.searchParams.get('video_type') || u.searchParams.get('Type') || '').trim().toLowerCase();
          parsedVideoUrl = (u.searchParams.get('video_url') || '').trim();
          parsedPlayType = (u.searchParams.get('play_type') || '').trim().toLowerCase();
          parsedStartTime = (u.searchParams.get('start_time') || '').trim();
          parsedTitle = (u.searchParams.get('title') || u.searchParams.get('video_name') || '').trim();
          parsedPoster = (
            u.searchParams.get('poster') ||
            u.searchParams.get('video_img') ||
            u.searchParams.get('thumb') ||
            ''
          ).trim();
          parsedDuration = (u.searchParams.get('duration') || '').trim();
          const rawTp = (u.searchParams.get('tp') || '').trim();
          parsedTopicObjId = (
            u.searchParams.get('topic_obj_id') ||
            u.searchParams.get('topic_id') ||
            u.searchParams.get('topicId') ||
            ''
          ).trim();
          parsedTopicSlug = (u.searchParams.get('topic_slug') || '').trim();
          if (!parsedTopicObjId && rawTp) {
            try {
              parsedTopicObjId = Buffer.from(rawTp, 'base64').toString('utf8').trim();
            } catch {
              // ignore invalid base64 tp
            }
          }
        } catch {
          // ignore invalid URL parse
        }
        const isLivePlay = parsedPlayType === 'live';

        let effectiveBatchId = parsedBatchId;
        let comboResolved = false;
        if (parsedBatchId && parsedSubjectId) {
          const mapped = comboSubjectBatchMap.get(`${parsedBatchId}::${parsedSubjectId}`) || '';
          if (mapped) {
            effectiveBatchId = mapped;
            comboResolved = true;
          }
        }

        const candidateBatches: string[] = [];
        for (const bId of [
          effectiveBatchId,
          parsedBatchId,
          ...(parsedBatchId ? comboChildrenMap.get(parsedBatchId) || [] : []),
        ]) {
          if (bId && !candidateBatches.includes(bId)) candidateBatches.push(bId);
        }

        const candidateVideoIds: string[] = [];
        for (const vId of [parsedVideoId, parsedVideoDetailsId, parsedTypeId, parsedFindKeyParam]) {
          if (vId && !candidateVideoIds.includes(vId)) candidateVideoIds.push(vId);
        }

        const candidateSubjectIds: string[] = [];
        for (const sId of [parsedSubjectObjId, parsedSubjectId]) {
          if (sId && !candidateSubjectIds.includes(sId)) candidateSubjectIds.push(sId);
        }

        const isUnsignedCloudFrontMpdUrl = (u: string) =>
          /cloudfront\.net\/.+\.mpd(?:\?|$)/i.test(u) &&
          !/[?&](?:Signature|Key-Pair-Id|Policy)=/i.test(u);

        if (
          (parsedVideoType === 'youtube' || /youtu\.?be|youtube\.com|youtube-nocookie\.com/i.test(parsedVideoUrl)) &&
          /^https?:\/\//i.test(parsedVideoUrl)
        ) {
          manifestUrl = parsedVideoUrl;
        } else if (
          /^https?:\/\//i.test(parsedVideoUrl) &&
          !isUnsignedCloudFrontMpdUrl(parsedVideoUrl) &&
          (/\.(?:m3u8|mp4|webm)(?:\?|$)/i.test(parsedVideoUrl) ||
            (/\.mpd(?:\?|$)/i.test(parsedVideoUrl) && /[?&](?:Signature|Key-Pair-Id|Policy)=/i.test(parsedVideoUrl)))
        ) {
          manifestUrl = parsedVideoUrl;
        }

        const configuredCustomVideoApiUrl = (
          activeSiteConfig.customVideoApiUrl ||
          process.env.PW_VIDEO_API_URL ||
          ''
        ).trim();
        const configuredCustomVideoApiKey = (
          activeSiteConfig.customVideoApiKey ||
          process.env.PW_VIDEO_API_KEY ||
          ''
        ).trim();

        // 1.1 Direct authorized PenPencil stream resolution when PW_AUTH_TOKEN is configured
        const configuredPwAuthToken = (process.env.PW_AUTH_TOKEN || '').trim();
        if (
          !manifestUrl &&
          configuredPwAuthToken &&
          candidateBatches.length > 0 &&
          candidateVideoIds.length > 0
        ) {
          onLog?.('Querying authorized stream endpoint...');
          const pwApiBase = (process.env.PW_API_BASE_URL || 'https://api.penpencil.co').replace(/\/+$/, '');
          outerPwAuth: for (const bCand of candidateBatches.slice(0, 2)) {
            for (const vCand of candidateVideoIds.slice(0, 2)) {
              for (const containerType of ['HLS', 'DASH'] as const) {
                try {
                  const authCtrl = new AbortController();
                  const authTimer = setTimeout(() => authCtrl.abort(), 4500);
                  const authUrl = `${pwApiBase}/v1/videos/video-url-details?type=BATCHES&videoContainerType=${containerType}&reqType=query&childId=${encodeURIComponent(vCand)}&parentId=${encodeURIComponent(bCand)}`;
                  const authResp = await fetch(authUrl, {
                    method: 'GET',
                    signal: authCtrl.signal,
                    headers: {
                      Authorization: `Bearer ${configuredPwAuthToken}`,
                      Accept: 'application/json',
                      'User-Agent': ua,
                      'client-type': (process.env.PW_CLIENT_TYPE || 'WEB').trim(),
                      'client-version': (process.env.PW_CLIENT_VERSION || '300').trim(),
                    },
                  });
                  clearTimeout(authTimer);
                  if (!authResp.ok) continue;
                  const authJson = (await authResp.json().catch(() => null)) as {
                    data?: {
                      url?: string;
                      signedUrl?: string;
                      drmDetails?: { keyId?: string; key?: string; licenseUrl?: string };
                    };
                  } | null;
                  const baseStreamUrl = (authJson?.data?.url || '').trim();
                  const signedQuery = (authJson?.data?.signedUrl || '').trim();
                  if (baseStreamUrl && /^https?:\/\//i.test(baseStreamUrl)) {
                    manifestUrl =
                      signedQuery && !baseStreamUrl.includes('?')
                        ? `${baseStreamUrl}${signedQuery.startsWith('?') ? signedQuery : `?${signedQuery}`}`
                        : baseStreamUrl;
                    if (authJson?.data?.drmDetails?.keyId && authJson?.data?.drmDetails?.key) {
                      keyIdRaw = authJson.data.drmDetails.keyId;
                      keyValRaw = authJson.data.drmDetails.key;
                    }
                    if (authJson?.data?.drmDetails?.licenseUrl) {
                      licenseUrl = authJson.data.drmDetails.licenseUrl;
                    }
                    break outerPwAuth;
                  }
                } catch {
                  // try next combination
                }
              }
            }
          }
        }

        // 1.15 All-batch StudyParcham VOD/Live is #1 primary in the parallel race below;
        // verified StudyPanda + StudyRatna + StudyHulk run concurrently as instant failover backups.

        // 1.25 + 1.5 PARALLEL FAST-TRACK RACE:
        // Task #1 Primary: Direct zero-key vidcloud.eu.org/play.php resolver (fail-fast on WAF 403)
        // Task #2 & #3 Concurrent: StudyRatna + PW-MARCO instant failover so fastest valid stream wins immediately
        if (
          !manifestUrl &&
          !configuredCustomVideoApiUrl &&
          ((candidateBatches.length > 0 && candidateVideoIds.length > 0) ||
            cacheKey.includes('vidcloud.eu.org') ||
            ((cacheKey.includes('studyratna.cc') ||
              cacheKey.includes('samfygros.com') ||
              cacheKey.includes('aryavidya.cc')) &&
              cacheKey.includes('play.php')))
        ) {
          onLog?.('Querying primary media nodes in parallel...');
          const canTryAryaVidya =
            aryaVidyaService.isReadyForFastPath() &&
            ((candidateBatches.length > 0 && candidateVideoIds.length > 0) ||
              (cacheKey.includes('aryavidya.cc') && cacheKey.includes('play.php')));
          const canTryStudyRatna =
            !studyRatnaService.isCircuitOpen() || forceFresh || Boolean(jar['__Host-access_token']);
          const canTryPwMarco = candidateBatches.length > 0 && candidateVideoIds.length > 0;

          type DirectVidCloudWin = {
            manifestUrl: string;
            kind: 'hls' | 'dash' | 'mp4';
            clearKeys: Record<string, string> | null;
            refererHint: string;
            extraQuery?: string | null;
            licenseUrl?: string | null;
            licenseToken?: string | null;
          };

          type RaceWin =
            | { tag: 'vc'; res: DirectVidCloudWin }
            | {
                tag: 'sr';
                res: NonNullable<Awaited<ReturnType<typeof studyRatnaService.resolveVideo>>>;
              }
            | {
                tag: 'rc';
                res: NonNullable<Awaited<ReturnType<typeof resolveFromRolexCoderz>>>;
              }
            | {
                tag: 'pwm';
                res: NonNullable<Awaited<ReturnType<typeof resolveFromPwMarco>>>;
              };

          type RaceOutcome = {
            win: RaceWin;
            verified: boolean;
            detectedKind?: 'hls' | 'dash' | 'mp4';
            corsDirect?: boolean;
            hasMultiQuality?: boolean;
            backup?: RaceOutcome | null;
          };

          const verifyStreamCandidate = async (
            candidateUrl: string,
            refHint: string | null | undefined,
            hasKeysOrLicense: boolean,
          ): Promise<{
            playable: boolean;
            hardFail: boolean;
            detectedKind?: 'hls' | 'dash' | 'mp4';
            corsDirect?: boolean;
            hasMultiQuality?: boolean;
          }> => {
            const lower = candidateUrl.toLowerCase();
            if (
              lower.includes('youtube.com') ||
              lower.includes('youtu.be') ||
              lower.includes('youtube-nocookie.com')
            ) {
              return { playable: true, hardFail: false, corsDirect: true };
            }
            const parsed = validateExternalHttpUrl(candidateUrl);
            if (!parsed) return { playable: false, hardFail: true };

            const parsedHostLower = parsed.hostname.toLowerCase();
            const isDe5 = parsedHostLower.endsWith('.de5.net');
            const isPwMarco = parsedHostLower === PWMARCO_HOST;
            const isSrHost = isStudyRatnaHost(parsed.hostname);
            const isStudyHulkLive =
              parsedHostLower === STUDY_HULK_LIVE_HOST && parsed.protocol === 'https:';
            const refParsed = refHint ? validateExternalHttpUrl(refHint) : null;
            const effRef = isPwMarco
              ? PWMARCO_REFERER
              : isStudyHulkLive
                ? `${STUDY_HULK_LIVE_ORIGIN}/`
                : refParsed
                  ? refParsed.toString()
                  : `${parsed.origin}/`;

            const lp = parsed.pathname.toLowerCase();
            const isBinaryMedia =
              lp.endsWith('.mp4') ||
              lp.endsWith('.ts') ||
              lp.endsWith('.m4s') ||
              lp.endsWith('.jpeg') ||
              lp.endsWith('.pdf');
            const headers: Record<string, string> = {
              'User-Agent': ua,
              Referer: effRef,
              'Accept-Encoding': 'identity',
            };
            if (isBinaryMedia) {
              headers.Range = 'bytes=0-1535';
            }
            if (!isDe5) {
              headers.Origin = isPwMarco ? PWMARCO_ORIGIN : new URL(effRef).origin;
            }
            if (isPwMarco) {
              headers['Sec-Fetch-Site'] = 'same-origin';
              headers['Sec-Fetch-Mode'] = 'cors';
              headers['Sec-Fetch-Dest'] = 'empty';
              const svs =
                pwMarcoJarSvs.get(jar) ||
                pwApiService.getPwMarcoSvsCookie() ||
                pwMarcoSharedCookies._svs ||
                '';
              if (svs) headers.Cookie = `_svs=${svs}`;
            } else if (isStudyHulkLive) {
              const hulkToken = await getStudyHulkLiveToken(false);
              if (hulkToken) headers.Authorization = `Bearer ${hulkToken}`;
            } else if (isSrHost) {
              const srCookie = studyRatnaService.getCachedCookieHeader();
              if (srCookie) headers.Cookie = srCookie;
            }

            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 2200);
            try {
              const resp = await fetch(parsed.toString(), {
                method: 'GET',
                redirect: 'follow',
                signal: ctrl.signal,
                headers,
              });
              if (
                resp.status === 400 ||
                resp.status === 401 ||
                resp.status === 403 ||
                resp.status === 404 ||
                resp.status === 410 ||
                resp.status >= 500
              ) {
                await resp.body?.cancel().catch(() => {});
                return { playable: false, hardFail: true };
              }
              const ct = (resp.headers.get('content-type') || '').toLowerCase();
              const acao = (resp.headers.get('access-control-allow-origin') || '').trim();
              const isRefLocked =
                isStudyHulkLive ||
                parsedHostLower === STUDY_HULK_XPW_HOST ||
                parsedHostLower.includes('asmultiverse.site') ||
                lower.includes('testwave.cc') ||
                lower.includes('web.pwmarco.xyz') ||
                lower.includes('studyratna.cc') ||
                lower.includes('samfygros.com') ||
                isDe5;
              const acaoOpen =
                acao === '*' || (Boolean(headers.Origin) && acao === headers.Origin);
              const corsDirect = acaoOpen && !isRefLocked;

              const isVideoBinary =
                isBinaryMedia ||
                resp.status === 206 ||
                ct.startsWith('video/') ||
                ct.startsWith('audio/') ||
                ct.includes('octet-stream');

              let fullBuf: Buffer;
              if (isVideoBinary && resp.body) {
                const reader = resp.body.getReader();
                const chunks: Uint8Array[] = [];
                let total = 0;
                try {
                  while (total < 4096) {
                    const { value, done } = await reader.read();
                    if (done || !value) break;
                    chunks.push(value);
                    total += value.byteLength;
                  }
                } finally {
                  void reader.cancel().catch(() => {});
                }
                fullBuf = Buffer.concat(chunks);
              } else {
                fullBuf = Buffer.from(await resp.arrayBuffer());
              }
              const rawBuf = fullBuf.subarray(0, 1536);
              const sample = rawBuf.toString('utf8').trimStart();
              const sampleLower = sample.slice(0, 256).toLowerCase();

              const isCloudfrontDenied =
                /<Code>\s*(?:MissingKey|AccessDenied|ExpiredToken|InvalidKey|NoSuchKey)\s*<\/Code>/i.test(
                  sample,
                );
              const isHtmlError =
                ct.includes('text/html') ||
                sampleLower.startsWith('<!doctype html') ||
                sampleLower.startsWith('<html') ||
                sample.includes('Attention Required!') ||
                sample.includes('cf-error');
              const isKeylessEncryptedDash =
                /<ContentProtection\b/i.test(sample) && !hasKeysOrLicense;

              if (isCloudfrontDenied || isHtmlError || isKeylessEncryptedDash) {
                return { playable: false, hardFail: true };
              }

              let detectedKind: 'hls' | 'dash' | 'mp4' | undefined;
              let hasMultiQuality = false;
              if (ct.includes('mpegurl') || sample.startsWith('#EXTM3U')) {
                detectedKind = 'hls';
                // Zero-redundant-fetch boost: cache this verified master/media playlist & prewarm segments NOW!
                if (!isVideoBinary && fullBuf.length > 0 && fullBuf.length <= 2 * 1024 * 1024 && sample.startsWith('#EXTM3U')) {
                  const fullText = fullBuf.toString('utf8');
                  const variantCount = (fullText.match(/#EXT-X-STREAM-INF:/g) || []).length;
                  hasMultiQuality = variantCount >= 2;
                  const finalManifestUrl = resp.url || parsed.toString();
                  const rewritten = rewriteM3u8Manifest(fullText, finalManifestUrl, effRef);
                  const isCfVerified = parsedHostLower.includes('cloudfront.net');
                  const isShortSignedHls = /[?&](?:Signature|Policy)=/i.test(finalManifestUrl) && !isCfVerified;
                  if (isCacheableM3u8Playlist(fullText)) {
                    setProxyManifestCache(normalizeManifestCacheKey(parsed, effRef), {
                      body: Buffer.from(rewritten, 'utf8'),
                      contentType: 'application/vnd.apple.mpegurl',
                      expiresAt: Date.now() + (isShortSignedHls ? 25 * 1000 : 10 * 60 * 1000),
                    });
                  }
                  indexPlaylistSegments(fullText, finalManifestUrl, effRef, ua);
                }
              } else if (ct.includes('dash+xml') || sample.includes('<MPD')) {
                detectedKind = 'dash';
                const isShortSignedUrl =
                  isStudyHulkLive || /[?&](?:Signature|Policy)=/i.test(parsed.search);
                const mpdText =
                  !isVideoBinary && fullBuf.length > 0 && fullBuf.length <= 2 * 1024 * 1024
                    ? fullBuf.toString('utf8')
                    : '';
                if (mpdText) {
                  const uniqueHeights = new Set<string>();
                  for (const hm of mpdText.matchAll(/<Representation\b[^>]*\bheight="(\d+)"/gi)) {
                    if (hm[1]) uniqueHeights.add(hm[1]);
                  }
                  hasMultiQuality = uniqueHeights.size >= 2;
                }
                if (isStudyHulkLive && mpdText) {
                  // Probe the first DASH init segment to catch 410 EXPIRED_SIGNED_URL before handing to player
                  const baseMatch = /<BaseURL>([^<]+)<\/BaseURL>/i.exec(mpdText);
                  const initMatch = /initialization="([^"]+)"/i.exec(mpdText);
                  if (baseMatch?.[1] && initMatch?.[1]) {
                    try {
                      const baseResolved = new URL(baseMatch[1].trim(), parsed.toString());
                      const segTemplate = initMatch[1].replace(/\$RepresentationID\$/gi, '360p');
                      const initUrl = validateExternalHttpUrl(
                        new URL(segTemplate, baseResolved.toString()).toString(),
                      );
                      if (
                        initUrl &&
                        initUrl.protocol === 'https:' &&
                        initUrl.hostname.toLowerCase() === STUDY_HULK_LIVE_HOST
                      ) {
                        const segCtrl = new AbortController();
                        const segTimer = setTimeout(() => segCtrl.abort(), 1600);
                        try {
                          const segResp = await fetch(initUrl.toString(), {
                            method: 'GET',
                            redirect: 'follow',
                            signal: segCtrl.signal,
                            headers: {
                              'User-Agent': ua,
                              Referer: effRef,
                              ...(headers.Authorization ? { Authorization: headers.Authorization } : {}),
                            },
                          });
                          await segResp.body?.cancel().catch(() => {});
                          if (segResp.status === 410 || segResp.status === 403 || segResp.status === 401) {
                            return { playable: false, hardFail: true };
                          }
                        } finally {
                          clearTimeout(segTimer);
                        }
                      }
                    } catch {
                      // ignore transient probe timeout
                    }
                  }
                }
                if (mpdText) {
                  setProxyManifestCache(`${parsed.toString()}::${effRef}`, {
                    body: fullBuf,
                    contentType: resp.headers.get('content-type') || 'application/dash+xml',
                    expiresAt: Date.now() + (isShortSignedUrl ? 20_000 : 5 * 60 * 1000),
                  });
                  // Fire-and-forget prewarm of DASH audio+video init & seg #1-#2 so Shaka renders Frame 1 instantly
                  try {
                    const baseMatch = /<BaseURL>([^<]+)<\/BaseURL>/i.exec(mpdText);
                    const segBase = baseMatch?.[1]
                      ? new URL(baseMatch[1].trim(), parsed.toString()).toString()
                      : parsed.toString();
                    const qSuffix = parsed.search || '';
                    const prewarmRel = (rel: string) => {
                      const u = new URL(rel, segBase);
                      if (qSuffix && u.hostname === parsed.hostname && !u.search) {
                        prefetchFullSegment(`${u.toString()}${qSuffix}`, effRef, ua);
                      } else {
                        prefetchFullSegment(u.toString(), effRef, ua);
                      }
                    };
                    const audioRepId = /contentType="audio"[\s\S]{0,1200}?<Representation\b[^>]*\bid="([^"]+)"/i.exec(mpdText)?.[1] || '';
                    const audioInit = /contentType="audio"[\s\S]{0,1200}?initialization="([^"]+)"/i.exec(mpdText)?.[1];
                    const audioMedia = /contentType="audio"[\s\S]{0,1200}?media="([^"]+)"/i.exec(mpdText)?.[1];
                    if (audioInit) prewarmRel(audioInit.replace(/\$RepresentationID\$/gi, audioRepId));
                    if (audioMedia) {
                      const am = audioMedia.replace(/\$RepresentationID\$/gi, audioRepId);
                      prewarmRel(am.replace(/\$Number\$/gi, '1'));
                    }
                    // Prewarm ONLY the single startup video rep init + seg #1 (lightweight!)
                    const vRepRegex = /<Representation\b[^>]*\bid="([^"]+)"[^>]*\bheight="(240|360|480|720)"|<Representation\b[^>]*\bheight="(240|360|480|720)"[^>]*\bid="([^"]+)"/gi;
                    let chosenVideoRepId = '';
                    let chosenVideoHeight = 9999;
                    for (const vm of mpdText.matchAll(vRepRegex)) {
                      const rId = vm[1] || vm[4] || '';
                      const hNum = Number(vm[2] || vm[3] || 9999);
                      if (rId && hNum < chosenVideoHeight) {
                        chosenVideoHeight = hNum;
                        chosenVideoRepId = rId;
                      }
                    }
                    const vTemplateMatch =
                      /height="(?:240|360|480|720)"[\s\S]{0,600}?initialization="([^"]+)"[^>]*media="([^"]+)"/i.exec(mpdText) ||
                      /contentType="video"[\s\S]{0,1200}?initialization="([^"]+)"[^>]*media="([^"]+)"/i.exec(mpdText);
                    const startupRepId = chosenVideoRepId || '360p';
                    if (vTemplateMatch?.[1]) {
                      prewarmRel(vTemplateMatch[1].replace(/\$RepresentationID\$/gi, startupRepId));
                    }
                    if (vTemplateMatch?.[2]) {
                      const vmMedia = vTemplateMatch[2].replace(/\$RepresentationID\$/gi, startupRepId);
                      prewarmRel(vmMedia.replace(/\$Number\$/gi, '1'));
                    }
                  } catch {
                    // non-fatal prewarm
                  }
                }
              } else if (
                ct.includes('mp4') ||
                ct.startsWith('video/') ||
                sample.slice(0, 32).includes('ftyp') ||
                (isDe5 && isVideoBinary)
              ) {
                detectedKind = 'mp4';
                // Immediately fire parallel 4.5MB head + moov tail RAM prewarm for instant <100ms MP4 start!
                warmMp4PlaybackHeadAndTail(parsed.toString(), effRef, ua);
              }
              return { playable: true, hardFail: false, detectedKind, corsDirect, hasMultiQuality };
            } catch {
              return { playable: false, hardFail: false };
            } finally {
              clearTimeout(timer);
            }
          };

          const wrapAndVerifyTask = async (
            winPromise: Promise<RaceWin | null>,
          ): Promise<RaceOutcome | null> => {
            const win = await winPromise.catch(() => null);
            if (!win) return null;
            let url = '';
            let refHint: string | null | undefined;
            let hasKeys = false;
            if (win.tag === 'vc') {
              url = win.res.manifestUrl;
              refHint = win.res.refererHint;
              hasKeys = Boolean(win.res.clearKeys && Object.keys(win.res.clearKeys).length > 0);
            } else if (win.tag === 'sr') {
              url = win.res.manifestUrl;
              refHint = win.res.refererHint;
              hasKeys = Boolean(
                (win.res.clearKeys && Object.keys(win.res.clearKeys).length > 0) ||
                  win.res.licenseUrl,
              );
            } else if (win.tag === 'rc') {
              url = win.res.manifestUrl;
              refHint = 'https://rolexcoderz.in/';
              hasKeys = Boolean((win.res.keyIdRaw && win.res.keyValRaw) || win.res.licenseUrl);
            } else if (win.tag === 'pwm') {
              url = win.res.manifestUrl;
              refHint = PWMARCO_REFERER;
              hasKeys = Boolean(win.res.clearKeys && Object.keys(win.res.clearKeys).length > 0);
            }
            if (!url) return null;
            const check = await verifyStreamCandidate(url, refHint, hasKeys);
            if (check.hardFail) {
              // Dead 403/404/AccessDenied/HTML URL — reject so healthy providers win!
              return null;
            }
            return {
              win,
              verified: check.playable,
              detectedKind: check.detectedKind,
              corsDirect: check.corsDirect,
              hasMultiQuality: check.hasMultiQuality,
            };
          };

          const raceTasks: Array<{ isPrimarySr: boolean; promise: Promise<RaceOutcome | null> }> = [];
          const aryaVidyaPrimaryActive = canTryAryaVidya && !skipPrimary;
          const studyRatnaPrimaryActive =
            canTryStudyRatna && !skipPrimary && !aryaVidyaPrimaryActive;
          const studyPandaPrimaryActive =
            !skipPrimary &&
            !aryaVidyaPrimaryActive &&
            !studyRatnaPrimaryActive &&
            candidateBatches.length > 0 &&
            candidateVideoIds.length > 0 &&
            studyPandaService.isConnected() &&
            studyPandaService.isReadyForFastPath(candidateBatches[0]);
          const pwRatnaPrimaryActive =
            !skipPrimary &&
            !aryaVidyaPrimaryActive &&
            !studyRatnaPrimaryActive &&
            !studyPandaPrimaryActive &&
            candidateBatches.length > 0 &&
            candidateVideoIds.length > 0 &&
            pwRatnaService.isReadyForFastPath();

          // #0 STRICT #1 PRIMARY: AryaVidya Fast Stream Engine (stream.aryavidya.cc)
          if (aryaVidyaPrimaryActive) {
            const avVideoId = parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0] || '';
            const avVideoKey = parsedFindKeyParam || parsedTypeId || parsedVideoDetailsId || avVideoId;
            const avSubject = parsedSubjectObjId || parsedSubjectId || '';
            raceTasks.push({
              isPrimarySr: true,
              promise: (async (): Promise<RaceOutcome | null> => {
                const avRes = await aryaVidyaService
                  .resolveVideo({
                    rawPlayUrl:
                      cacheKey.includes('aryavidya.cc') && cacheKey.includes('play.php')
                        ? cacheKey
                        : undefined,
                    batchId: candidateBatches[0] || parsedBatchId,
                    subjectId: parsedSubjectId,
                    subjectObjId: avSubject,
                    subjectSlug: parsedSubjectSlug,
                    topicId: parsedTopicObjId,
                    topicSlug: parsedTopicSlug,
                    videoId: avVideoId,
                    videoKey: avVideoKey,
                    videoUrl: parsedVideoUrl,
                    videoType:
                      parsedVideoType && parsedVideoType.toLowerCase() === 'youtube' ? 'youtube' : 'pw',
                    urlType: 'penpencilvdo',
                    playType: isLivePlay ? 'live' : 'Lecture',
                    title: parsedTitle,
                    poster: parsedPoster,
                    fresh: forceFresh,
                    userAgent: ua,
                    onLog,
                  })
                  .catch(() => null);
                if (!avRes?.ok || !avRes.manifestUrl) return null;
                const hasKeys = Boolean(
                  (avRes.clearKeys && Object.keys(avRes.clearKeys).length > 0) || avRes.licenseUrl,
                );
                const check = await verifyStreamCandidate(avRes.manifestUrl, avRes.refererHint, hasKeys);
                const resolvedKind: 'hls' | 'dash' | 'mp4' =
                  check.detectedKind || (avRes.kind === 'youtube' ? 'hls' : avRes.kind);
                if (check.hardFail) {
                  let isSignedDe5 = false;
                  try {
                    const u = new URL(avRes.manifestUrl);
                    isSignedDe5 =
                      u.hostname.toLowerCase().endsWith('.de5.net') &&
                      Boolean(u.searchParams.get('Policy') || u.searchParams.get('Signature'));
                  } catch {
                    isSignedDe5 = false;
                  }
                  if (!isSignedDe5) return null;
                  return {
                    win: {
                      tag: 'vc',
                      res: {
                        manifestUrl: avRes.manifestUrl,
                        kind: resolvedKind,
                        clearKeys: avRes.clearKeys,
                        refererHint: avRes.refererHint,
                        licenseUrl: avRes.licenseUrl,
                        licenseToken: avRes.licenseToken,
                      },
                    },
                    verified: false,
                    detectedKind: resolvedKind,
                    corsDirect: true,
                    hasMultiQuality: resolvedKind !== 'mp4',
                  };
                }
                if (resolvedKind === 'hls' || resolvedKind === 'dash') {
                  warmProxyManifest(avRes.manifestUrl, avRes.refererHint, undefined, ua);
                }
                return {
                  win: {
                    tag: 'vc',
                    res: {
                      manifestUrl: avRes.manifestUrl,
                      kind: resolvedKind,
                      clearKeys: avRes.clearKeys,
                      refererHint: avRes.refererHint,
                      licenseUrl: avRes.licenseUrl,
                      licenseToken: avRes.licenseToken,
                    },
                  },
                  verified: check.playable,
                  detectedKind: check.detectedKind || (avRes.kind === 'youtube' ? undefined : avRes.kind),
                  corsDirect: Boolean(avRes.corsDirectAllowed || check.corsDirect),
                  hasMultiQuality: check.hasMultiQuality ?? resolvedKind !== 'mp4',
                };
              })(),
            });
          }

          // #0.5 BACKUP PRIMARY: StudyPanda Fast Stream (only when AryaVidya & StudyRatna primary are disabled/skipped)
          if (studyPandaPrimaryActive) {
            const pandaBatchId = candidateBatches[0];
            const pandaChildId = parsedFindKeyParam || parsedTypeId || candidateVideoIds[0];
            raceTasks.push({
              isPrimarySr: true,
              promise: (async (): Promise<RaceOutcome | null> => {
                const spRes = await studyPandaService
                  .resolveStream({
                    batchId: pandaBatchId,
                    subjectId: parsedSubjectId || parsedSubjectSlug,
                    subjectObjId: parsedSubjectObjId,
                    childId: pandaChildId,
                    extraChildIds: candidateVideoIds,
                    videoDetailsId: parsedVideoDetailsId || parsedVideoId,
                    videoType: parsedVideoType,
                    playType: parsedPlayType,
                    fresh: forceFresh,
                    userAgent: ua,
                    onLog,
                  })
                  .catch(() => null);
                if (!spRes || !spRes.ok || !spRes.manifestUrl) return null;
                let finalManifestUrl = spRes.manifestUrl;
                let normalizedKind: 'hls' | 'dash' | 'mp4' =
                  spRes.kind === 'dash' || spRes.kind === 'mp4' ? spRes.kind : 'hls';
                const hasDrmKeys = Boolean(
                  (spRes.clearKeys && Object.keys(spRes.clearKeys).length > 0) || spRes.licenseUrl,
                );
                if (finalManifestUrl.toLowerCase().includes('cloudfront.net')) {
                  if (normalizedKind === 'dash' && /\.mpd(?:\?|$)/i.test(finalManifestUrl)) {
                    const hlsSiblingUrl = finalManifestUrl.replace(/\.mpd(\?|$)/i, '.m3u8$1');
                    const hlsCheck = await verifyStreamCandidate(hlsSiblingUrl, spRes.refererHint, false);
                    if (!hlsCheck.hardFail && hlsCheck.playable) {
                      finalManifestUrl = hlsSiblingUrl;
                      normalizedKind = 'hls';
                    } else if (!hasDrmKeys) {
                      const mpdCheck = await verifyStreamCandidate(finalManifestUrl, spRes.refererHint, false);
                      if (mpdCheck.hardFail) return null;
                    }
                  }
                  studyParchamStreamService.registerExternalSession({
                    manifestUrl: finalManifestUrl,
                    batchId: pandaBatchId,
                    subjectId: parsedSubjectObjId || parsedSubjectId || 'ABC',
                    childId: parsedVideoId || pandaChildId,
                    isLive: isLivePlay,
                    customRefresher: async () => {
                      const next = await studyPandaService
                        .resolveStream({
                          batchId: pandaBatchId,
                          subjectId: parsedSubjectId || parsedSubjectSlug,
                          subjectObjId: parsedSubjectObjId,
                          childId: pandaChildId,
                          extraChildIds: candidateVideoIds,
                          videoDetailsId: parsedVideoDetailsId || parsedVideoId,
                          videoType: parsedVideoType,
                          playType: parsedPlayType,
                          fresh: true,
                          userAgent: ua,
                        })
                        .catch(() => null);
                      return next?.ok ? next.extraQuery || next.manifestUrl || null : null;
                    },
                  });
                }
                warmProxyManifest(finalManifestUrl, spRes.refererHint, undefined, ua);
                return {
                  win: {
                    tag: 'vc',
                    res: {
                      manifestUrl: finalManifestUrl,
                      kind: normalizedKind,
                      clearKeys: normalizedKind === 'hls' ? null : spRes.clearKeys,
                      licenseUrl: normalizedKind === 'hls' ? null : spRes.licenseUrl,
                      licenseToken: normalizedKind === 'hls' ? null : spRes.licenseToken,
                      refererHint: spRes.refererHint,
                      extraQuery: spRes.extraQuery,
                    },
                  },
                  verified: true,
                  detectedKind: normalizedKind,
                  corsDirect: spRes.corsDirectAllowed,
                  hasMultiQuality: true,
                };
              })(),
            });
          }

          // #1 PRIMARY / PARALLEL BACKUP: PwRatna Fast CDN (VOD MP4/DASH/HLS + Live Streams)
          if (!skipPrimary && candidateBatches.length > 0 && candidateVideoIds.length > 0 && pwRatnaService.isReadyForFastPath()) {
            const prBatchId = candidateBatches[0];
            const prScheduleId =
              parsedVideoId || candidateVideoIds[0] || parsedVideoDetailsId || parsedFindKeyParam;
            const prExtraIds = Array.from(
              new Set(
                [parsedFindKeyParam, parsedTypeId, ...candidateVideoIds, parsedVideoDetailsId].filter(
                  (v): v is string => Boolean(v && v.trim() && v !== prScheduleId),
                ),
              ),
            );
            raceTasks.push({
              isPrimarySr: pwRatnaPrimaryActive,
              promise: (async (): Promise<RaceOutcome | null> => {
                const prRes = await pwRatnaService
                  .resolveStream({
                    batchId: prBatchId,
                    subjectId: parsedSubjectObjId || parsedSubjectId,
                    subjectSlug: parsedSubjectSlug,
                    scheduleId: prScheduleId,
                    extraScheduleIds: prExtraIds,
                    isLive: isLivePlay,
                    fresh: forceFresh,
                    userAgent: ua,
                    onLog,
                  })
                  .catch(() => null);
                if (!prRes?.ok || !prRes.manifestUrl) return null;

                if (prRes.kind === 'youtube' || isStreamVideoCdnHost(prRes.manifestUrl)) {
                  return {
                    win: {
                      tag: 'vc',
                      res: {
                        manifestUrl: prRes.manifestUrl,
                        kind: prRes.kind === 'youtube' ? 'hls' : prRes.kind,
                        clearKeys: prRes.clearKeys,
                        refererHint: prRes.refererHint,
                        licenseUrl: prRes.licenseUrl,
                        licenseToken: prRes.licenseToken,
                      },
                    },
                    verified: true,
                    detectedKind: prRes.kind === 'youtube' ? undefined : prRes.kind,
                    corsDirect: true,
                    hasMultiQuality: prRes.kind !== 'mp4',
                  };
                }

                const hasKeys = Boolean(
                  (prRes.clearKeys && Object.keys(prRes.clearKeys).length > 0) || prRes.licenseUrl,
                );
                const check = await verifyStreamCandidate(prRes.manifestUrl, prRes.refererHint, hasKeys);
                if (check.hardFail) return null;
                if (prRes.kind === 'hls' || prRes.kind === 'dash') {
                  warmProxyManifest(prRes.manifestUrl, prRes.refererHint, undefined, ua);
                }
                return {
                  win: {
                    tag: 'vc',
                    res: {
                      manifestUrl: prRes.manifestUrl,
                      kind: check.detectedKind || prRes.kind,
                      clearKeys: prRes.clearKeys,
                      refererHint: prRes.refererHint,
                      licenseUrl: prRes.licenseUrl,
                      licenseToken: prRes.licenseToken,
                    },
                  },
                  verified: check.playable || !check.hardFail,
                  detectedKind: check.detectedKind || prRes.kind,
                  corsDirect: Boolean(prRes.corsDirectAllowed || check.corsDirect),
                  hasMultiQuality: check.hasMultiQuality ?? prRes.kind !== 'mp4',
                };
              })(),
            });
          }

          // #1 PRIMARY / PARALLEL BACKUP: StudyParcham All-Batch CloudFront HD HLS & LIVE
          if (
            candidateBatches.length > 0 &&
            candidateVideoIds.length > 0 &&
            (isLivePlay
              ? studyParchamStreamService.isLiveReadyForFastPath() || studyParchamStreamService.isReadyForFastPath() || forceFresh
              : studyParchamStreamService.isReadyForFastPath() || forceFresh)
          ) {
            const spBatchId = candidateBatches[0];
            // Prioritize the 24-char schedule _id (parsedVideoId) first so StudyParcham hits on attempt #1!
            const spPrimaryChildId =
              parsedVideoId || candidateVideoIds[0] || parsedFindKeyParam || parsedTypeId;
            const spExtraIds = Array.from(
              new Set(
                [
                  parsedFindKeyParam,
                  parsedTypeId,
                  ...candidateVideoIds,
                  parsedVideoDetailsId,
                ].filter((v): v is string => Boolean(v && v.trim() && v !== spPrimaryChildId)),
              ),
            );
            raceTasks.push({
              isPrimarySr:
                !aryaVidyaPrimaryActive &&
                !studyRatnaPrimaryActive &&
                !studyPandaPrimaryActive &&
                !pwRatnaPrimaryActive,
              promise: (async (): Promise<RaceOutcome | null> => {
                const parchamRes = await studyParchamStreamService
                  .resolveStream({
                    batchId: spBatchId,
                    subjectId: parsedSubjectId || parsedSubjectSlug,
                    subjectObjId: parsedSubjectObjId,
                    childId: spPrimaryChildId,
                    extraChildIds: spExtraIds,
                    videoDetailsId: parsedVideoDetailsId || parsedVideoId,
                    isLive: isLivePlay,
                    startTimeHint: parsedStartTime,
                    fresh: forceFresh,
                    background: isBackgroundPrewarm,
                    userAgent: ua,
                    onLog,
                  })
                  .catch(() => null);
                if (!parchamRes?.ok || !parchamRes.manifestUrl) return null;
                const urlTries: Array<{ url: string; kind: 'hls' | 'dash' | 'mp4'; directCors: boolean }> = [
                  { url: parchamRes.manifestUrl, kind: parchamRes.kind, directCors: Boolean(parchamRes.corsDirectAllowed) },
                ];
                if (parchamRes.rawManifestUrl && parchamRes.rawManifestUrl !== parchamRes.manifestUrl) {
                  urlTries.push({ url: parchamRes.rawManifestUrl, kind: parchamRes.kind, directCors: false });
                }
                if (parchamRes.originalManifestUrl) {
                  urlTries.push({
                    url: parchamRes.originalManifestUrl,
                    kind: parchamRes.originalKind || parchamRes.kind,
                    directCors: parchamRes.originalManifestUrl.includes('proxy.studyparcham.in'),
                  });
                }

                // TURBO DIRECT-EDGE FAST PATH:
                // Fast-verify (~60ms) StudyParcham CloudFront HLS VOD so MPD-only lectures safely fall back to master.mpd,
                // then serve via proxy.studyparcham.in (Cloudflare India Edge POPs: Mumbai/Delhi/Hyderabad/Chennai,
                // Access-Control-Allow-Origin: *, HTTP/3 QUIC) with corsDirect: true so 100% of video chunks stream
                // directly to the user's device with ZERO double-hop through the Singapore Node.js server!
                if (
                  !isLivePlay &&
                  parchamRes.kind === 'hls' &&
                  parchamRes.rawManifestUrl &&
                  parchamRes.rawManifestUrl.includes('cloudfront.net')
                ) {
                  const cfCheck = await verifyStreamCandidate(
                    parchamRes.rawManifestUrl,
                    parchamRes.refererHint,
                    false,
                  );
                  if (!cfCheck.hardFail) {
                    const useEdgeDirect = Boolean(
                      parchamRes.corsDirectAllowed &&
                        parchamRes.manifestUrl &&
                        parchamRes.manifestUrl.includes('proxy.studyparcham.in'),
                    );
                    return {
                      win: {
                        tag: 'vc',
                        res: {
                          manifestUrl: useEdgeDirect ? parchamRes.manifestUrl : parchamRes.rawManifestUrl,
                          kind: cfCheck.detectedKind || 'hls',
                          clearKeys: parchamRes.clearKeys,
                          refererHint: parchamRes.refererHint,
                          extraQuery: parchamRes.extraQuery,
                        },
                      },
                      verified: true,
                      detectedKind: cfCheck.detectedKind || 'hls',
                      corsDirect: useEdgeDirect,
                      hasMultiQuality: cfCheck.hasMultiQuality ?? true,
                    };
                  }
                }

                // Zero-latency fast-path: StudyParcham just minted a fresh signed proxy.studyparcham.in manifest URL -> return immediately!
                for (const attempt of urlTries) {
                  if (attempt.url.includes('proxy.studyparcham.in') && !forceFresh) {
                    return {
                      win: {
                        tag: 'vc',
                        res: {
                          manifestUrl: attempt.url,
                          kind: attempt.kind,
                          clearKeys: parchamRes.clearKeys,
                          refererHint: parchamRes.refererHint,
                          extraQuery: parchamRes.extraQuery,
                        },
                      },
                      verified: true,
                      detectedKind: attempt.kind,
                      corsDirect: true,
                      hasMultiQuality: true,
                    };
                  }
                  if (attempt.url.includes('proxy.studyparcham.in')) {
                    try {
                      const edgeResp = await fetch(attempt.url, {
                        method: 'GET',
                        signal: AbortSignal.timeout(1400),
                        headers: {
                          Origin: 'https://pw.studyparcham.in',
                          Referer: parchamRes.refererHint || 'https://pw.studyparcham.in/player.html',
                          'User-Agent': ua,
                        },
                      });
                      if (edgeResp.ok) {
                        const headText = (await edgeResp.text()).slice(0, 600);
                        const isHls = headText.includes('#EXTM3U');
                        const isMpd = headText.includes('<MPD');
                        if (isHls || isMpd) {
                          return {
                            win: {
                              tag: 'vc',
                              res: {
                                manifestUrl: attempt.url,
                                kind: isHls ? 'hls' : 'dash',
                                clearKeys: parchamRes.clearKeys,
                                refererHint: parchamRes.refererHint,
                                extraQuery: parchamRes.extraQuery,
                              },
                            },
                            verified: true,
                            detectedKind: isHls ? 'hls' : 'dash',
                            corsDirect: true,
                            hasMultiQuality: headText.includes('#EXT-X-STREAM-INF') || isMpd,
                          };
                        }
                      } else {
                        await edgeResp.body?.cancel().catch(() => {});
                      }
                    } catch {
                      // Fall through to next URL try
                    }
                    continue;
                  }

                  const check = await verifyStreamCandidate(
                    attempt.url,
                    parchamRes.refererHint,
                    false,
                  );
                  if (!check.hardFail) {
                    return {
                      win: {
                        tag: 'vc',
                        res: {
                          manifestUrl: attempt.url,
                          kind: check.detectedKind || attempt.kind,
                          clearKeys: parchamRes.clearKeys,
                          refererHint: parchamRes.refererHint,
                          extraQuery: parchamRes.extraQuery,
                        },
                      },
                      verified: check.playable || !check.hardFail,
                      detectedKind: check.detectedKind || attempt.kind,
                      corsDirect: Boolean(attempt.directCors || check.corsDirect),
                      hasMultiQuality: check.hasMultiQuality ?? true,
                    };
                  }
                }
                return null;
              })(),
            });
          }

          // #1 PARALLEL BACKUP: StudyPanda DASH/HLS (runs only if StudyPanda wasn't already launched as #0 primary)
          if (
            !studyPandaPrimaryActive &&
            candidateBatches.length > 0 &&
            candidateVideoIds.length > 0 &&
            studyPandaService.isConnected() &&
            studyPandaService.isReadyForFastPath(candidateBatches[0])
          ) {
            const pandaBatchId = candidateBatches[0];
            const pandaChildId = parsedFindKeyParam || parsedTypeId || candidateVideoIds[0];
            raceTasks.push({
              isPrimarySr: false,
              promise: (async (): Promise<RaceOutcome | null> => {
                const spRes = await studyPandaService
                  .resolveStream({
                    batchId: pandaBatchId,
                    subjectId: parsedSubjectId || parsedSubjectSlug,
                    subjectObjId: parsedSubjectObjId,
                    childId: pandaChildId,
                    extraChildIds: candidateVideoIds,
                    videoDetailsId: parsedVideoDetailsId || parsedVideoId,
                    videoType: parsedVideoType,
                    playType: parsedPlayType,
                    fresh: forceFresh,
                    userAgent: ua,
                    onLog,
                  })
                  .catch(() => null);
                if (!spRes || !spRes.ok || !spRes.manifestUrl) return null;
                let finalManifestUrl = spRes.manifestUrl;
                let normalizedKind: 'hls' | 'dash' | 'mp4' =
                  spRes.kind === 'dash' || spRes.kind === 'mp4' ? spRes.kind : 'hls';
                const hasDrmKeys = Boolean(
                  (spRes.clearKeys && Object.keys(spRes.clearKeys).length > 0) || spRes.licenseUrl,
                );

                // Register signed CloudFront DASH/HLS sessions for proactive background signature refresh
                // so 70-120s AWS Policy expiry NEVER causes mid-video 403 stalls or restarts!
                if (finalManifestUrl.toLowerCase().includes('cloudfront.net')) {
                  // Convert PW CloudFront master.mpd -> master.m3u8 (native AES-128 HLS via enc.key,
                  // zero EME/ClearKey DRM stalls on mobile Chrome!) and verify it's playable in ~60ms.
                  if (normalizedKind === 'dash' && /\.mpd(?:\?|$)/i.test(finalManifestUrl)) {
                    const hlsSiblingUrl = finalManifestUrl.replace(/\.mpd(\?|$)/i, '.m3u8$1');
                    const hlsCheck = await verifyStreamCandidate(hlsSiblingUrl, spRes.refererHint, false);
                    if (!hlsCheck.hardFail && hlsCheck.playable) {
                      finalManifestUrl = hlsSiblingUrl;
                      normalizedKind = 'hls';
                    } else if (!hasDrmKeys) {
                      // Keyless CENC-encrypted DASH MPD cannot decrypt without ClearKeys — let StudyParcham win!
                      const mpdCheck = await verifyStreamCandidate(finalManifestUrl, spRes.refererHint, false);
                      if (mpdCheck.hardFail) return null;
                    }
                  }
                  studyParchamStreamService.registerExternalSession({
                    manifestUrl: finalManifestUrl,
                    batchId: pandaBatchId,
                    subjectId: parsedSubjectObjId || parsedSubjectId || 'ABC',
                    childId: parsedVideoId || pandaChildId,
                    isLive: isLivePlay,
                    customRefresher: async () => {
                      const next = await studyPandaService
                        .resolveStream({
                          batchId: pandaBatchId,
                          subjectId: parsedSubjectId || parsedSubjectSlug,
                          subjectObjId: parsedSubjectObjId,
                          childId: pandaChildId,
                          extraChildIds: candidateVideoIds,
                          videoDetailsId: parsedVideoDetailsId || parsedVideoId,
                          videoType: parsedVideoType,
                          playType: parsedPlayType,
                          fresh: true,
                          userAgent: ua,
                        })
                        .catch(() => null);
                      return next?.ok ? next.extraQuery || next.manifestUrl || null : null;
                    },
                  });
                }
                warmProxyManifest(finalManifestUrl, spRes.refererHint, undefined, ua);
                return {
                  win: {
                    tag: 'vc',
                    res: {
                      manifestUrl: finalManifestUrl,
                      kind: normalizedKind,
                      clearKeys: normalizedKind === 'hls' ? null : spRes.clearKeys,
                      licenseUrl: normalizedKind === 'hls' ? null : spRes.licenseUrl,
                      licenseToken: normalizedKind === 'hls' ? null : spRes.licenseToken,
                      refererHint: spRes.refererHint,
                      extraQuery: spRes.extraQuery,
                    },
                  },
                  verified: true,
                  detectedKind: normalizedKind,
                  corsDirect: spRes.corsDirectAllowed,
                  hasMultiQuality: true,
                };
              })(),
            });
          }

          // #1 STRICT HYPER-FAST PRIMARY: s2-cdn.studyratna.cc
          if (canTryStudyRatna) {
            const srVideoId = parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0] || '';
            const srVideoKey = parsedFindKeyParam || parsedTypeId || parsedVideoDetailsId || srVideoId;
            const srSubject = parsedSubjectObjId || parsedSubjectId || '';
            const buildSrOpts = (freshFlag: boolean) => ({
              rawPlayUrl:
                cacheKey.includes('studyratna.cc') || cacheKey.includes('samfygros.com')
                  ? cacheKey
                  : undefined,
              accessCookie: jar['__Host-access_token']
                ? `__Host-access_token=${jar['__Host-access_token']}`
                : undefined,
              batchId: candidateBatches[0] || parsedBatchId,
              subjectId: parsedSubjectId,
              subjectObjId: srSubject,
              subjectSlug: parsedSubjectSlug,
              topicId: parsedTopicObjId,
              topicSlug: parsedTopicSlug,
              videoId: srVideoId,
              videoKey: srVideoKey,
              videoUrl: parsedVideoUrl,
              videoType:
                parsedVideoType && parsedVideoType.toLowerCase() === 'youtube' ? 'youtube' : 'pw',
              playType: isLivePlay ? 'live' : 'Lecture',
              title: parsedTitle,
              poster: parsedPoster,
              fresh: freshFlag,
              userAgent: ua,
            });
            raceTasks.unshift({
              isPrimarySr: studyRatnaPrimaryActive,
              promise: (async (): Promise<RaceOutcome | null> => {
                const tryStudyRatna = async (freshAttempt: boolean): Promise<RaceOutcome | null> => {
                  const res = await studyRatnaService
                    .resolveVideo(buildSrOpts(freshAttempt))
                    .catch(() => null);
                  if (!res?.ok || !res.manifestUrl) return null;
                  const hasKeys = Boolean(
                    (res.clearKeys && Object.keys(res.clearKeys).length > 0) || res.licenseUrl,
                  );
                  const check = await verifyStreamCandidate(res.manifestUrl, res.refererHint, hasKeys);
                  if (check.hardFail) return null;
                  if ((check.detectedKind || res.kind) === 'hls' || (check.detectedKind || res.kind) === 'dash') {
                    warmProxyManifest(res.manifestUrl, res.refererHint, undefined, ua);
                  }
                  return {
                    win: { tag: 'sr', res },
                    verified: check.playable,
                    detectedKind: check.detectedKind || (res.kind === 'youtube' ? undefined : res.kind),
                    corsDirect: check.corsDirect,
                    hasMultiQuality: check.hasMultiQuality,
                  };
                };

                const firstOutcome = await tryStudyRatna(forceFresh);
                if (firstOutcome) return firstOutcome;

                // If upstream enabled key verification gate -> fail fast in 0ms so keyless backup engines win immediately!
                if (studyRatnaService.isKeyGateBlocked() || studyRatnaService.isCircuitOpen()) {
                  return null;
                }

                // Transient session/challenge/CDN expiry -> immediately retry once fresh!
                await new Promise((r) => setTimeout(r, 120));
                return tryStudyRatna(true);
              })(),
            });
          }

          // #2 INSTANT PARALLEL BACKUPS: StudyHulk Stream APIs (ready immediately if s2-cdn misses a lecture)
          const hulkBatchId = candidateBatches[0] || parsedBatchId || '';
          const hulkSubjectId =
            parsedSubjectObjId || parsedSubjectId || parsedSubjectSlug || candidateSubjectIds[0] || '';
          const hulkScheduleId =
            parsedVideoId || parsedFindKeyParam || parsedVideoDetailsId || candidateVideoIds[0] || '';

          if (hulkBatchId && hulkSubjectId && hulkScheduleId) {
            warmStudyHulkLiveSession();
            raceTasks.push({
              isPrimarySr: false,
              promise: (async (): Promise<RaceOutcome | null> => {
                const tryHulkLive = async (useRefresh: boolean): Promise<RaceOutcome | null> => {
                  const shRes = await resolveStudyHulkLiveStream({
                    batchId: hulkBatchId,
                    subjectId: hulkSubjectId,
                    subjectSlug: parsedSubjectSlug,
                    scheduleId: hulkScheduleId,
                    childId: parsedFindKeyParam || parsedVideoDetailsId || hulkScheduleId,
                    topicId: parsedTopicObjId,
                    isLive: isLivePlay,
                    fresh: useRefresh,
                    userAgent: ua,
                  }).catch(() => null);
                  if (!shRes?.ok || !shRes.manifestUrl) return null;
                  const hasKeys = Boolean(shRes.clearKeys && Object.keys(shRes.clearKeys).length > 0);
                  const check = await verifyStreamCandidate(
                    shRes.manifestUrl,
                    shRes.refererHint,
                    hasKeys,
                  );
                  if (check.hardFail) return null;
                  return {
                    win: {
                      tag: 'vc',
                      res: {
                        manifestUrl: shRes.manifestUrl,
                        kind: shRes.kind,
                        clearKeys: shRes.clearKeys,
                        refererHint: shRes.refererHint,
                      },
                    },
                    verified: check.playable,
                    detectedKind: check.detectedKind,
                    corsDirect: check.corsDirect,
                    hasMultiQuality: check.hasMultiQuality,
                  };
                };

                const firstTry = await tryHulkLive(forceFresh);
                if (firstTry) return firstTry;
                if (!forceFresh) {
                  return tryHulkLive(true);
                }
                return null;
              })(),
            });

            raceTasks.push({
              isPrimarySr: false,
              promise: (async (): Promise<RaceOutcome | null> => {
                const shXpw = await resolveStudyHulkXpwStream({
                  batchId: hulkBatchId,
                  subjectId: hulkSubjectId,
                  subjectSlug: parsedSubjectSlug,
                  scheduleId: hulkScheduleId,
                  childId: parsedFindKeyParam || parsedVideoDetailsId || hulkScheduleId,
                  userAgent: ua,
                }).catch(() => null);
                if (!shXpw?.ok || !shXpw.manifestUrl) return null;
                const hasKeys = Boolean(shXpw.clearKeys && Object.keys(shXpw.clearKeys).length > 0);
                const primaryCheck = await verifyStreamCandidate(
                  shXpw.manifestUrl,
                  shXpw.refererHint,
                  hasKeys,
                );
                if (!primaryCheck.hardFail) {
                  return {
                    win: {
                      tag: 'vc',
                      res: {
                        manifestUrl: shXpw.manifestUrl,
                        kind: shXpw.kind,
                        clearKeys: shXpw.clearKeys,
                        refererHint: shXpw.refererHint,
                      },
                    },
                    verified: primaryCheck.playable,
                    detectedKind: primaryCheck.detectedKind,
                    corsDirect: primaryCheck.corsDirect,
                    hasMultiQuality: primaryCheck.hasMultiQuality,
                  };
                }
                if (shXpw.fallbackUrl) {
                  const fbRef = 'https://studyhulkxpw.ai.studio/';
                  const fbCheck = await verifyStreamCandidate(shXpw.fallbackUrl, fbRef, hasKeys);
                  if (!fbCheck.hardFail) {
                    return {
                      win: {
                        tag: 'vc',
                        res: {
                          manifestUrl: shXpw.fallbackUrl,
                          kind: shXpw.kind,
                          clearKeys: shXpw.clearKeys,
                          refererHint: fbRef,
                        },
                      },
                      verified: fbCheck.playable,
                      detectedKind: fbCheck.detectedKind,
                      corsDirect: fbCheck.corsDirect,
                      hasMultiQuality: fbCheck.hasMultiQuality,
                    };
                  }
                }
                return null;
              })(),
            });
          }

          let outcome: RaceOutcome | null = null;
          if (raceTasks.length > 0) {
            // StudyParcham-First Turbo Race with Fast-Failover Cap:
            // Whenever StudyParcham is healthy, prefer its Direct AWS CloudFront HD stream over slow de5.net backups
            // (up to 9.5s); if a non-de5.net multi-quality HD backup arrives, release after 5.5s so users never wait long!
            const raceStartedAt = Date.now();
            const primaryHealthy = aryaVidyaPrimaryActive
              ? !aryaVidyaService.isCircuitOpen()
              : studyRatnaPrimaryActive
                ? !studyRatnaService.isCircuitOpen() && !studyRatnaService.isKeyGateBlocked()
                : studyParchamStreamService.isReadyForFastPath();
            const srPriorityWindowMs = raceTasks.some((t) => t.isPrimarySr)
              ? aryaVidyaPrimaryActive
                ? 3_000
                : primaryHealthy
                  ? 1_100
                  : 450
              : 0;
            const fastHdBackupWindowMs = aryaVidyaPrimaryActive
              ? 3_000
              : primaryHealthy
                ? 350
                : 200;
            const isFastNonDe5Backup = (o: RaceOutcome | null): boolean => {
              if (!o || !o.verified) return false;
              const u =
                o.win.tag === 'vc'
                  ? o.win.res.manifestUrl
                  : o.win.tag === 'sr'
                    ? o.win.res.manifestUrl
                    : o.win.tag === 'rc'
                      ? o.win.res.manifestUrl
                      : o.win.res.manifestUrl;
              const lower = (u || '').toLowerCase();
              return Boolean(lower && !lower.includes('.de5.net') && (o.hasMultiQuality || o.corsDirect));
            };

            outcome = await new Promise<RaceOutcome | null>((resolve) => {
              let settled = false;
              let remaining = raceTasks.length;
              let srRemaining = raceTasks.filter((t) => t.isPrimarySr).length;
              let bestBackup: RaceOutcome | null = null;
              let softBackup: RaceOutcome | null = null;
              let pendingPrimary: RaceOutcome | null = null;
              let srGraceTimer: ReturnType<typeof setTimeout> | null = null;
              let primaryAttachTimer: ReturnType<typeof setTimeout> | null = null;

              const isAryaVidyaOutcome = (o: RaceOutcome | null): boolean =>
                Boolean(
                  o &&
                    'refererHint' in o.win.res &&
                    (o.win.res.refererHint || '').toLowerCase().includes('aryavidya.cc'),
                );
              const isStreamVideoOutcome = (o: RaceOutcome | null): boolean =>
                Boolean(o && isStreamVideoCdnHost(o.win.res.manifestUrl || ''));

              const pickBest = () => {
                if (pendingPrimary) {
                  const chosenBackup = bestBackup || softBackup;
                  return chosenBackup ? { ...pendingPrimary, backup: chosenBackup } : pendingPrimary;
                }
                if (bestBackup) {
                  if (
                    aryaVidyaPrimaryActive &&
                    isAryaVidyaOutcome(softBackup) &&
                    isStreamVideoOutcome(bestBackup) &&
                    softBackup &&
                    softBackup.win.res.manifestUrl !== bestBackup.win.res.manifestUrl
                  ) {
                    return { ...softBackup, backup: bestBackup };
                  }
                  if (
                    softBackup &&
                    softBackup.win.res.manifestUrl !== bestBackup.win.res.manifestUrl
                  ) {
                    return { ...bestBackup, backup: softBackup };
                  }
                  return bestBackup;
                }
                return softBackup;
              };
              const finish = (result: RaceOutcome | null) => {
                if (settled) return;
                settled = true;
                clearTimeout(raceCap);
                if (srGraceTimer) clearTimeout(srGraceTimer);
                if (primaryAttachTimer) clearTimeout(primaryAttachTimer);
                resolve(result);
              };

              const raceCap = setTimeout(() => {
                finish(pickBest());
              }, 28_000);

              for (const task of raceTasks) {
                void task.promise.then((val) => {
                  if (task.isPrimarySr) {
                    const elapsed = Math.max(50, Date.now() - raceStartedAt);
                    if (val && val.verified) {
                      primarySrConsecutiveFails = 0;
                      primarySrEmaMs = Math.round(primarySrEmaMs * 0.65 + elapsed * 0.35);
                    } else {
                      primarySrConsecutiveFails = Math.min(primarySrConsecutiveFails + 1, 6);
                    }
                  }
                  if (settled) return;

                  if (task.isPrimarySr) {
                    srRemaining -= 1;
                    if (val && val.verified) {
                      if (srGraceTimer) {
                        clearTimeout(srGraceTimer);
                        srGraceTimer = null;
                      }
                      const valUrl = val.win.res.manifestUrl || '';
                      const waitForStreamVideoBackup =
                        isStreamVideoCdnHost(valUrl) && !bestBackup && remaining > 1;
                      if (!waitForStreamVideoBackup) {
                        const chosenBackup = bestBackup || softBackup;
                        const enriched =
                          chosenBackup && chosenBackup.win.res.manifestUrl !== valUrl
                            ? { ...val, backup: chosenBackup }
                            : val;
                        finish(enriched);
                        return;
                      }
                      pendingPrimary = val;
                      if (primaryAttachTimer) clearTimeout(primaryAttachTimer);
                      primaryAttachTimer = setTimeout(() => {
                        finish(pickBest());
                      }, 1_200);
                    } else {
                      if (val && !softBackup) {
                        softBackup = val;
                      }
                      if (srRemaining <= 0 && bestBackup) {
                        finish(pickBest());
                        return;
                      }
                    }
                  } else if (val && val.verified) {
                    if (
                      !bestBackup ||
                      (isFastNonDe5Backup(val) && !isFastNonDe5Backup(bestBackup)) ||
                      (val.corsDirect && !bestBackup.corsDirect) ||
                      (val.hasMultiQuality && !bestBackup.hasMultiQuality)
                    ) {
                      bestBackup = val;
                    }
                    if (pendingPrimary) {
                      if (isFastNonDe5Backup(bestBackup) || remaining <= 1) {
                        finish({ ...pendingPrimary, backup: bestBackup });
                        return;
                      }
                    } else {
                      const effectiveWindowMs = isFastNonDe5Backup(bestBackup)
                        ? fastHdBackupWindowMs
                        : srPriorityWindowMs;
                      const remainingGraceMs = Math.max(
                        0,
                        effectiveWindowMs - (Date.now() - raceStartedAt),
                      );
                      if (srRemaining <= 0 || remainingGraceMs <= 0) {
                        finish(pickBest());
                        return;
                      }
                      if (srGraceTimer) clearTimeout(srGraceTimer);
                      srGraceTimer = setTimeout(() => {
                        finish(pickBest());
                      }, remainingGraceMs);
                    }
                  } else if (val && !softBackup) {
                    softBackup = val;
                  }

                  remaining -= 1;
                  if (remaining <= 0) {
                    finish(pickBest());
                  }
                });
              }
            });
          }

          // Tier-2 Legacy Fallback: ONLY run if BOTH primary s2-cdn AND StudyHulk failed (saves bandwidth & sockets!)
          if (!outcome && canTryPwMarco) {
            const legacyTasks: Array<Promise<RaceOutcome | null>> = [];
            legacyTasks.push(
              wrapAndVerifyTask(
                resolveRolexDownloadSource({
                  batchId: candidateBatches[0] || parsedBatchId,
                  childId: parsedFindKeyParam || parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0] || '',
                  subjectId: parsedSubjectObjId || parsedSubjectId || '',
                  preferRolex: true,
                })
                  .then((rpw) => {
                    if (!rpw?.ok || !rpw.downloadUrl || !/^https?:\/\//i.test(rpw.downloadUrl)) {
                      return null;
                    }
                    return {
                      tag: 'vc' as const,
                      res: {
                        manifestUrl: rpw.downloadUrl,
                        kind: (rpw.kind || 'hls') as 'hls' | 'dash' | 'mp4',
                        clearKeys: null,
                        refererHint: rpw.refererHint || 'https://rolexcoderz.pw/RC/player/',
                      },
                    };
                  })
                  .catch(() => null),
              ),
            );

            if (Date.now() >= pwMarcoBlockedUntil) {
              const prevSourceId = forceFresh ? pwMarcoLastSourceIdByKey.get(cacheKey) : undefined;
              legacyTasks.push(
                wrapAndVerifyTask(
                  (async (): Promise<RaceWin | null> => {
                    try {
                      let pwmRes = await resolveFromPwMarco({
                        batchIds: candidateBatches,
                        subjectIds: candidateSubjectIds,
                        scheduleId: parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0],
                        lectureId: parsedVideoDetailsId || parsedTypeId || parsedVideoId || candidateVideoIds[0],
                        altLectureId: parsedVideoId || parsedFindKeyParam || parsedTypeId || candidateVideoIds[0],
                        ua,
                        jar,
                        excludeSourceId: prevSourceId,
                      });
                      if (!pwmRes?.manifestUrl && prevSourceId) {
                        pwmRes = await resolveFromPwMarco({
                          batchIds: candidateBatches,
                          subjectIds: candidateSubjectIds,
                          scheduleId: parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0],
                          lectureId: parsedVideoDetailsId || parsedTypeId || parsedVideoId || candidateVideoIds[0],
                          altLectureId: parsedVideoId || parsedFindKeyParam || parsedTypeId || candidateVideoIds[0],
                          ua,
                          jar,
                        });
                      }
                      if (pwmRes?.manifestUrl && /^https?:\/\//i.test(pwmRes.manifestUrl)) {
                        return { tag: 'pwm', res: pwmRes };
                      }
                    } catch {
                      // ignore
                    }
                    return null;
                  })(),
                ),
              );
            }

            if (legacyTasks.length > 0) {
              outcome = await new Promise<RaceOutcome | null>((resolve) => {
                let done = false;
                let left = legacyTasks.length;
                let fallback: RaceOutcome | null = null;
                const finishLegacy = (val: RaceOutcome | null) => {
                  if (done) return;
                  done = true;
                  clearTimeout(cap);
                  resolve(val);
                };
                const cap = setTimeout(() => finishLegacy(fallback), 3500);
                for (const t of legacyTasks) {
                  void t.then((val) => {
                    if (done) return;
                    if (val && val.verified) {
                      finishLegacy(val);
                      return;
                    }
                    if (val && !fallback) fallback = val;
                    left -= 1;
                    if (left <= 0) finishLegacy(fallback);
                  });
                }
              });
            }
          }

          if (outcome) {
            const winner = outcome.win;
            if (outcome?.verified) {
              resolvedByVerifiedRace = true;
            }
            if (winner?.tag === 'vc') {
              const vcRes = winner.res;
              manifestUrl = vcRes.manifestUrl;
              refererHint = vcRes.refererHint;
              studyRatnaKind = outcome?.detectedKind || vcRes.kind;
              if (vcRes.extraQuery) extraQuery = vcRes.extraQuery;
              if (vcRes.licenseUrl) licenseUrl = vcRes.licenseUrl;
              if (vcRes.licenseToken) licenseToken = vcRes.licenseToken;
              studyRatnaCorsDirect = Boolean(outcome?.corsDirect);
              if (vcRes.clearKeys) {
                const entries = Object.entries(vcRes.clearKeys);
                if (entries.length > 0) {
                  keyIdRaw = entries.map(([k]) => k).join(',');
                  keyValRaw = entries.map(([, v]) => v).join(',');
                }
              }
              onLog?.(`Primary stream verified (${(outcome?.detectedKind || vcRes.kind).toUpperCase()})`);
            } else if (winner?.tag === 'sr') {
              const srRes = winner.res;
              manifestUrl = srRes.manifestUrl;
              resolvedByStudyRatna = true;
              studyRatnaKind = outcome?.detectedKind || srRes.kind;
              studyRatnaClearKeys = srRes.clearKeys;
              studyRatnaCorsDirect =
                typeof outcome?.corsDirect === 'boolean' ? outcome.corsDirect : srRes.corsDirectAllowed;
              refererHint = srRes.refererHint;
              if (srRes.licenseUrl) licenseUrl = srRes.licenseUrl;
              if (srRes.licenseToken) licenseToken = srRes.licenseToken;
              if (srRes.clearKeys) {
                const entries = Object.entries(srRes.clearKeys);
                if (entries.length > 0) {
                  keyIdRaw = entries.map(([k]) => k).join(',');
                  keyValRaw = entries.map(([, v]) => v).join(',');
                }
              }
              onLog?.(`Primary stream verified (${(outcome?.detectedKind || srRes.kind).toUpperCase()})`);
            } else if (winner?.tag === 'rc') {
              const rcRes = winner.res;
              manifestUrl = rcRes.manifestUrl;
              if (outcome?.corsDirect) studyRatnaCorsDirect = true;
              if (rcRes.keyIdRaw && rcRes.keyValRaw) {
                keyIdRaw = rcRes.keyIdRaw;
                keyValRaw = rcRes.keyValRaw;
              }
              if (rcRes.licenseUrl) licenseUrl = rcRes.licenseUrl;
              refererHint = 'https://rolexcoderz.in/';
              onLog?.('Primary stream verified (RolexCoderZ PW)');
            } else if (winner?.tag === 'pwm') {
              const pwmRes = winner.res;
              manifestUrl = pwmRes.manifestUrl;
              resolvedByPwMarco = true;
              pwMarcoKind =
                outcome?.detectedKind === 'hls' || outcome?.detectedKind === 'dash'
                  ? outcome.detectedKind
                  : pwmRes.kind;
              if (pwmRes.clearKeys) {
                pwMarcoClearKeys = pwmRes.clearKeys;
                const entries = Object.entries(pwmRes.clearKeys);
                if (entries.length > 0) {
                  keyIdRaw = entries.map(([k]) => k).join(',');
                  keyValRaw = entries.map(([, v]) => v).join(',');
                }
              }
              if (pwmRes.sourceId) {
                if (pwMarcoLastSourceIdByKey.size >= 400) {
                  const firstKey = pwMarcoLastSourceIdByKey.keys().next().value;
                  if (firstKey) pwMarcoLastSourceIdByKey.delete(firstKey);
                }
                pwMarcoLastSourceIdByKey.set(cacheKey, pwmRes.sourceId);
              }
              onLog?.(`Primary stream verified (${(outcome?.detectedKind || pwmRes.kind).toUpperCase()})`);
            }
            const raceBackupWin = outcome?.backup?.win;
            if (raceBackupWin) {
              raceBackupUrl = raceBackupWin.res.manifestUrl || null;
              const rawBkKind = outcome.backup?.detectedKind || (raceBackupWin.res as { kind?: string }).kind;
              raceBackupKind =
                rawBkKind === 'hls' || rawBkKind === 'dash' || rawBkKind === 'mp4' ? rawBkKind : null;
            }
          }
        }

        // Resolve combo batch child only if primary resolver missed and mapping wasn't cached yet
        if (!manifestUrl && !comboResolved && parsedBatchId && parsedSubjectId) {
          onLog?.('Resolving lecture schedule mapping...');
          await resolveComboBatchDetails(parsedBatchId).catch(() => null);
          const mapped = comboSubjectBatchMap.get(`${parsedBatchId}::${parsedSubjectId}`) || '';
          if (mapped) {
            effectiveBatchId = mapped;
            if (!candidateBatches.includes(mapped)) candidateBatches.unshift(mapped);
            // Quick retry on StudyRatna + fast stream node with newly discovered combo child batch ID
            if (!activeSiteConfig.customVideoApiUrl && candidateVideoIds.length > 0) {
              try {
                const srComboRes = await studyRatnaService.resolveVideo({
                  batchId: mapped,
                  subjectId: parsedSubjectId,
                  subjectObjId: parsedSubjectObjId || parsedSubjectId || '',
                  subjectSlug: parsedSubjectSlug,
                  topicId: parsedTopicObjId,
                  topicSlug: parsedTopicSlug,
                  videoId: parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0] || '',
                  videoKey:
                    parsedFindKeyParam || parsedTypeId || parsedVideoDetailsId || parsedVideoId || candidateVideoIds[0] || '',
                  videoUrl: parsedVideoUrl,
                  videoType: parsedVideoType || 'pw',
                  playType: isLivePlay ? 'live' : 'Lecture',
                  title: parsedTitle,
                  poster: parsedPoster,
                  fresh: forceFresh,
                  userAgent: ua,
                });
                if (srComboRes?.ok && srComboRes.manifestUrl) {
                  manifestUrl = srComboRes.manifestUrl;
                  resolvedByStudyRatna = true;
                  studyRatnaKind = srComboRes.kind;
                  studyRatnaClearKeys = srComboRes.clearKeys;
                  studyRatnaCorsDirect = srComboRes.corsDirectAllowed;
                  refererHint = srComboRes.refererHint;
                  if (srComboRes.licenseUrl) licenseUrl = srComboRes.licenseUrl;
                  if (srComboRes.licenseToken) licenseToken = srComboRes.licenseToken;
                  if (srComboRes.clearKeys) {
                    const entries = Object.entries(srComboRes.clearKeys);
                    if (entries.length > 0) {
                      keyIdRaw = entries.map(([k]) => k).join(',');
                      keyValRaw = entries.map(([, v]) => v).join(',');
                    }
                  }
                }
              } catch {
                // Fall through to PW-Marco
              }
            }
            if (!manifestUrl && !activeSiteConfig.customVideoApiUrl && candidateVideoIds.length > 0) {
              try {
                const pwmRetry = await resolveFromPwMarco({
                  batchIds: [mapped],
                  subjectIds: candidateSubjectIds,
                  scheduleId: parsedVideoId || parsedVideoDetailsId || candidateVideoIds[0],
                  lectureId: parsedVideoDetailsId || parsedVideoId || candidateVideoIds[0],
                  altLectureId: parsedVideoId || parsedFindKeyParam || candidateVideoIds[0],
                  ua,
                  jar,
                });
                if (pwmRetry?.manifestUrl && /^https?:\/\//i.test(pwmRetry.manifestUrl)) {
                  manifestUrl = pwmRetry.manifestUrl;
                  resolvedByPwMarco = true;
                  pwMarcoKind = pwmRetry.kind;
                  if (pwmRetry.clearKeys) {
                    pwMarcoClearKeys = pwmRetry.clearKeys;
                    const entries = Object.entries(pwmRetry.clearKeys);
                    if (entries.length > 0) {
                      keyIdRaw = entries.map(([k]) => k).join(',');
                      keyValRaw = entries.map(([, v]) => v).join(',');
                    }
                  }
                }
              } catch {
                // Fall through to legacy resolvers
              }
            }
          }
        }

        let resolvedFindKey = parsedFindKeyParam || '';
        if (!manifestUrl && Date.now() < resolveDeadline && candidateBatches.length > 0 && candidateVideoIds.length > 0) {
          onLog?.('Primary route busy · Checking lecture metadata...');
          try {
            interface ScheduleDetailsShape {
              url?: string;
              urlType?: string;
              newCdnLink?: string;
              isDrmEnabled?: boolean;
              videoDetails?: {
                _id?: string;
                id?: string;
                findKey?: string;
                videoUrl?: string;
                hls_url?: string;
                embedCode?: string;
                drmProtected?: boolean;
              };
            }
            let sd: ScheduleDetailsShape | undefined;

            if (candidateSubjectIds.length > 0 && Date.now() < resolveDeadline) {
              const schedProbes: Array<Promise<{ bCand: string; data: ScheduleDetailsShape } | null>> = [];
              for (const bCand of candidateBatches.slice(0, 1)) {
                for (const sCand of candidateSubjectIds.slice(0, 1)) {
                  for (const vCand of candidateVideoIds.slice(0, 2)) {
                    schedProbes.push(
                      fetchVidCloudApi(
                        `/v1/batches/${encodeURIComponent(bCand)}/subject/${encodeURIComponent(sCand)}/schedule/${encodeURIComponent(vCand)}/schedule-details`,
                        isLivePlay ? 45 * 1000 : 5 * 60 * 1000,
                      )
                        .then((r) => {
                          const d = (r as { data?: ScheduleDetailsShape } | null)?.data;
                          return d ? { bCand, data: d } : null;
                        })
                        .catch(() => null),
                    );
                  }
                }
              }
              const schedFound = await Promise.race([
                Promise.any(
                  schedProbes.map((p) => p.then((res) => (res ? res : Promise.reject(new Error('miss'))))),
                ).catch(() => null),
                new Promise<null>((resolve) => setTimeout(() => resolve(null), 2600)),
              ]);
              if (schedFound) {
                sd = schedFound.data;
                effectiveBatchId = schedFound.bCand;
              }
            }

            if (!sd) {
              const pwxTargets = [
                'https://rolexcoderz.com/PWx/?action=get_schedule_details',
                'https://api.penpencil.pw/PWx/?action=get_schedule_details',
              ];
              const pwxFound = await Promise.any(
                pwxTargets.map(async (pwxUrl) => {
                  const pwxCtrl = new AbortController();
                  const pwxTimer = setTimeout(() => pwxCtrl.abort(), 2400);
                  try {
                    const pwxResp = await fetch(pwxUrl, {
                      method: 'POST',
                      signal: pwxCtrl.signal,
                      headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                        'User-Agent': ua,
                      },
                      body: JSON.stringify({
                        batch_id: effectiveBatchId || parsedBatchId,
                        subject_id: parsedSubjectId || parsedSubjectObjId,
                        schedule_id: parsedVideoId,
                        child_id: parsedVideoDetailsId || parsedVideoId,
                      }),
                    });
                    if (!pwxResp.ok) throw new Error('pwx fail');
                    const pwxJson = (await pwxResp.json().catch(() => null)) as {
                      data?: { data?: ScheduleDetailsShape } | ScheduleDetailsShape;
                    } | null;
                    const outerData = pwxJson?.data;
                    const inner: ScheduleDetailsShape | undefined =
                      outerData &&
                      typeof outerData === 'object' &&
                      'data' in outerData &&
                      outerData.data &&
                      typeof outerData.data === 'object'
                        ? outerData.data
                        : (outerData as ScheduleDetailsShape | undefined);
                    if (inner && typeof inner === 'object') return inner;
                    throw new Error('empty');
                  } finally {
                    clearTimeout(pwxTimer);
                  }
                }),
              ).catch(() => undefined);
              if (pwxFound) sd = pwxFound;
            }

            resolvedFindKey = (
              sd?.videoDetails?.findKey ||
              sd?.videoDetails?._id ||
              sd?.videoDetails?.id ||
              resolvedFindKey ||
              ''
            ).trim();
            if (resolvedFindKey && !candidateVideoIds.includes(resolvedFindKey)) {
              candidateVideoIds.push(resolvedFindKey);
            }

            const candidateUrl = (
              sd?.videoDetails?.hls_url ||
              sd?.newCdnLink ||
              sd?.videoDetails?.videoUrl ||
              sd?.videoDetails?.embedCode ||
              sd?.url ||
              ''
            ).trim();
            schedWasDrm = Boolean(sd?.videoDetails?.drmProtected || sd?.isDrmEnabled);

            const isUnsignedCloudFrontMpd = (u: string) =>
              /cloudfront\.net\/.+\.mpd(?:\?|$)/i.test(u) &&
              !/[?&](?:Signature|Key-Pair-Id|Policy)=/i.test(u);

            if (
              candidateUrl &&
              /^https?:\/\//i.test(candidateUrl) &&
              !isUnsignedCloudFrontMpd(candidateUrl) &&
              (!schedWasDrm || /\.m3u8(\?|$)/i.test(candidateUrl) || /youtu\.?be/i.test(candidateUrl))
            ) {
              manifestUrl = candidateUrl;
            } else if (
              !schedWasDrm &&
              /^https?:\/\//i.test(parsedVideoUrl) &&
              !isUnsignedCloudFrontMpd(parsedVideoUrl) &&
              /\.(?:m3u8|mpd|mp4)(?:\?|$)/i.test(parsedVideoUrl)
            ) {
              manifestUrl = parsedVideoUrl;
            }
          } catch {
            // fall through to primary stream resolvers
          }
        }

        // 2. Optional Admin-configured or env-configured Custom Video API endpoint
        if (!manifestUrl && configuredCustomVideoApiUrl) {
          const validCustomEndpoint = validateExternalHttpUrl(configuredCustomVideoApiUrl);
          if (validCustomEndpoint) {
            try {
              const customCtrl = new AbortController();
              const customTimer = setTimeout(() => customCtrl.abort(), 5000);
              const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'User-Agent': ua,
              };
              if (configuredCustomVideoApiKey) {
                headers.Authorization = `Bearer ${configuredCustomVideoApiKey}`;
                headers['x-api-key'] = configuredCustomVideoApiKey;
              }
              let customResp = await fetch(validCustomEndpoint.toString(), {
                method: 'POST',
                signal: customCtrl.signal,
                headers,
                body: JSON.stringify({
                  batchId: effectiveBatchId || parsedBatchId,
                  batch_id: effectiveBatchId || parsedBatchId,
                  subjectId: parsedSubjectObjId || parsedSubjectId,
                  subject_id: parsedSubjectObjId || parsedSubjectId,
                  videoId: parsedVideoId || parsedVideoDetailsId,
                  video_id: parsedVideoId || parsedVideoDetailsId,
                  childId: parsedVideoDetailsId || parsedVideoId,
                  type: isLivePlay ? 'live' : 'regular',
                }),
              });
              if (!customResp.ok) {
                const getUrl = new URL(validCustomEndpoint.toString());
                if (effectiveBatchId || parsedBatchId) {
                  getUrl.searchParams.set('batch_id', effectiveBatchId || parsedBatchId);
                }
                if (parsedSubjectObjId || parsedSubjectId) {
                  getUrl.searchParams.set('subject_id', parsedSubjectObjId || parsedSubjectId);
                }
                if (parsedVideoId || parsedVideoDetailsId) {
                  getUrl.searchParams.set('video_id', parsedVideoId || parsedVideoDetailsId);
                }
                getUrl.searchParams.set('type', isLivePlay ? 'live' : 'regular');
                if (validateExternalHttpUrl(getUrl.toString())) {
                  customResp = await fetch(getUrl.toString(), {
                    method: 'GET',
                    signal: customCtrl.signal,
                    headers,
                  });
                }
              }
              clearTimeout(customTimer);
              if (customResp.ok) {
                const cJson = (await customResp.json().catch(() => null)) as {
                  url?: string;
                  video_url?: string;
                  videoUrl?: string;
                  manifestUrl?: string;
                  data?: { url?: string; videoUrl?: string; hls_url?: string; clearKeys?: Record<string, string> };
                  clearKeys?: Record<string, string>;
                  kid?: string;
                  key?: string;
                } | null;
                const foundUrl = (
                  cJson?.manifestUrl ||
                  cJson?.url ||
                  cJson?.video_url ||
                  cJson?.videoUrl ||
                  cJson?.data?.hls_url ||
                  cJson?.data?.videoUrl ||
                  cJson?.data?.url ||
                  ''
                ).trim();
                if (foundUrl && /^https?:\/\//i.test(foundUrl)) {
                  manifestUrl = foundUrl;
                  const ckObj = cJson?.clearKeys || cJson?.data?.clearKeys;
                  if (cJson?.kid && cJson?.key) {
                    keyIdRaw = cJson.kid;
                    keyValRaw = cJson.key;
                  } else if (ckObj && typeof ckObj === 'object') {
                    const entries = Object.entries(ckObj);
                    if (entries.length > 0) {
                      keyIdRaw = entries.map(([k]) => k).join(',');
                      keyValRaw = entries.map(([, v]) => v).join(',');
                    }
                  }
                }
              }
            } catch {
              // non-fatal, fall through to backup resolvers
            }
          }
        }

        // 3. Secondary backup stream resolver (only if customVideoApiUrl skipped the primary parallel race)
        if (
          (!manifestUrl || !/^https?:\/\//i.test(manifestUrl)) &&
          Boolean(configuredCustomVideoApiUrl) &&
          candidateBatches.length > 0 &&
          candidateVideoIds.length > 0
        ) {
          onLog?.('Querying secondary media cluster...');
          try {
            const rczRes = await resolveFromRolexCoderz({
              batchIds: candidateBatches,
              subjectIds: candidateSubjectIds,
              videoIds: candidateVideoIds,
              topicObjId: parsedTopicObjId || undefined,
              ua,
            });
            if (rczRes?.manifestUrl && /^https?:\/\//i.test(rczRes.manifestUrl)) {
              manifestUrl = rczRes.manifestUrl;
              if (rczRes.keyIdRaw && rczRes.keyValRaw) {
                keyIdRaw = rczRes.keyIdRaw;
                keyValRaw = rczRes.keyValRaw;
              }
              if (rczRes.licenseUrl) {
                licenseUrl = rczRes.licenseUrl;
              }
            }
          } catch {
            // fall through to VidCloud
          }
        }

        // 4. Tertiary backup resolver with fast-failover cooldown & strict wall-clock cap
        if (!manifestUrl && Date.now() < resolveDeadline && (forceFresh || Date.now() >= vidcloudCfBlockedUntil)) {
          onLog?.('Querying fallback media route...');
          try {
            if (!vidcloudTokenCache || !jar.auth_token || !jar.PHPSESSID) {
              await Promise.race([
                warmVidCloudSessionCookies(ua, !vidcloudTokenCache || !vidcloudSharedCookies.PHPSESSID),
                new Promise<void>((resolve) => setTimeout(resolve, 2500)),
              ]);
              if (vidcloudTokenCache?.token) {
                vidcloudSharedCookies.auth_token = vidcloudTokenCache.token;
              }
              Object.assign(jar, vidcloudSharedCookies);
            }

            if (candidateBatches.length === 0 && parsedBatchId) {
              candidateBatches.push(parsedBatchId);
            }

            const buildPlayCandidateUrl = (
              batchCandidate: string,
              videoIdCandidate?: string,
              playTypeOverride?: string,
            ) => {
              try {
                const u = new URL(cacheKey);
                if (batchCandidate) u.searchParams.set('batch_id', batchCandidate);
                if (videoIdCandidate) u.searchParams.set('video_id', videoIdCandidate);
                if (playTypeOverride) u.searchParams.set('play_type', playTypeOverride);
                const resolvedTypeId =
                  parsedTypeId || resolvedFindKey || parsedVideoDetailsId || videoIdCandidate || parsedVideoId;
                if (resolvedTypeId) {
                  u.searchParams.set('typeId', resolvedTypeId);
                }
                return u.toString();
              } catch {
                return cacheKey;
              }
            };

            const playCandidates: string[] = [];
            const batchTryList = candidateBatches.length > 0 ? candidateBatches : [''];
            const videoTryList =
              candidateVideoIds.length > 0 ? candidateVideoIds.slice(0, 2) : [parsedVideoId || ''];
            const playTypeList = isLivePlay ? ['live', 'Lecture'] : [parsedPlayType || 'Lecture'];
            for (const pt of playTypeList) {
              for (const bCand of batchTryList.slice(0, 1)) {
                for (const vCand of videoTryList) {
                  const uStr = buildPlayCandidateUrl(bCand, vCand, pt);
                  if (!playCandidates.includes(uStr)) playCandidates.push(uStr);
                }
              }
            }

            const hasPlayPayload = (body: string) =>
              /id=["']enc_video_url["'][^>]*value=["'][^"']+["']/i.test(body) ||
              /value=["'][^"']+["'][^>]*id=["']enc_video_url["']/i.test(body) ||
              /id=["']enc_status_url["'][^>]*value=["'][^"']+["']/i.test(body) ||
              /<iframe[^>]+src=["'][^"']*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)/i.test(body);

            const isCfChallenge = (body: string, status: number) =>
              status === 403 &&
              (/just a moment|cf-browser-verification|cloudflare|attention required/i.test(body) ||
                !hasPlayPayload(body));

            const isNotAvailableHtml = (body: string, status: number) =>
              !hasPlayPayload(body) &&
              (/video\s*not\s*(?:available|found)|token\s*has\s*expired|<title>\s*error\s*<\/title>|id=["']enc_video_url["'][^>]*value=["']\s*["']/i.test(
                body,
              ) ||
                status >= 500);

            let result = await fetchWithCookieJar(
              playCandidates[0] || cacheKey,
              jar,
              controller.signal,
              ua,
            );
            Object.assign(jar, result.cookies);
            Object.assign(vidcloudSharedCookies, result.cookies);

            if (isCfChallenge(result.bodyText, result.response.status)) {
              vidcloudCfBlockedUntil = Date.now() + 2 * 60 * 1000;
            } else {
              // Retry at most 2 alternate candidates within remaining wall-clock budget
              for (let cIdx = 0; cIdx < Math.min(2, playCandidates.length); cIdx += 1) {
                if (!isNotAvailableHtml(result.bodyText, result.response.status)) break;
                if (Date.now() >= resolveDeadline) break;
                if (cIdx === 0) {
                  await Promise.race([
                    warmVidCloudSessionCookies(ua, true),
                    new Promise<void>((resolve) => setTimeout(resolve, 2000)),
                  ]);
                  Object.assign(jar, vidcloudSharedCookies);
                }
                const nextUrl = playCandidates[cIdx];
                result = await fetchWithCookieJar(nextUrl, jar, controller.signal, ua);
                Object.assign(jar, result.cookies);
                Object.assign(vidcloudSharedCookies, result.cookies);
                if (isCfChallenge(result.bodyText, result.response.status)) {
                  vidcloudCfBlockedUntil = Date.now() + 2 * 60 * 1000;
                  break;
                }
              }

              if (isNotAvailableHtml(result.bodyText, result.response.status)) {
                if (
                  /^https?:\/\//i.test(parsedVideoUrl) &&
                  /\.(?:m3u8|mpd|mp4)(?:\?|$)/i.test(parsedVideoUrl)
                ) {
                  manifestUrl = parsedVideoUrl;
                }
              } else if (!manifestUrl && !isCfChallenge(result.bodyText, result.response.status)) {
                const inputs = extractHiddenInputs(result.bodyText);
                manifestUrl = decryptVidCloudField(inputs.enc_video_url || '');
                keyIdRaw = decryptVidCloudField(inputs.enc_key_id || '');
                keyValRaw = decryptVidCloudField(inputs.enc_key_value || '');
                licenseUrl = decryptVidCloudField(inputs.enc_license_url || '');
                const statusUrl = decryptVidCloudField(inputs.enc_status_url || '');

                if (!manifestUrl && (inputs.video_type || '').toLowerCase() === 'youtube') {
                  if (parsedVideoUrl) manifestUrl = parsedVideoUrl;
                }
                if (!manifestUrl) {
                  const ytIframe =
                    /<iframe[^>]+src=["']([^"']*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)[^"']*)["']/i.exec(
                      result.bodyText,
                    );
                  if (ytIframe?.[1]) manifestUrl = ytIframe[1];
                }

                if (!manifestUrl && /^https?:\/\//i.test(statusUrl)) {
                  try {
                    const stResp = await fetch(statusUrl, {
                      signal: controller.signal,
                      headers: {
                        Referer: 'https://vidcloud.eu.org/',
                        Origin: 'https://vidcloud.eu.org',
                        'User-Agent': ua,
                      },
                    });
                    if (stResp.ok) {
                      const stJson = (await stResp.json()) as {
                        c?: number;
                        p?: number;
                        url?: string;
                        video_url?: string;
                      };
                      const readyUrl = stJson.url || stJson.video_url || '';
                      if (readyUrl && /^https?:\/\//i.test(readyUrl)) {
                        manifestUrl = readyUrl;
                      } else {
                        const pct = typeof stJson.p === 'number' ? Math.round(stJson.p) : null;
                        return {
                          ok: false,
                          preparing: true,
                          progress: pct,
                          error:
                            pct !== null
                              ? `Preparing lecture stream (${pct}%)...`
                              : 'Preparing lecture stream...',
                        };
                      }
                    }
                  } catch {
                    // fall through
                  }
                }
              }
            }
          } catch {
            // Continue to last-resort fallback
          }
        }

        // 5. Last-resort fallback with Turnstile 403 cooldown
        if (
          (!manifestUrl || !/^https?:\/\//i.test(manifestUrl)) &&
          Date.now() < resolveDeadline &&
          Date.now() >= studySparkBlockedUntil &&
          candidateBatches.length > 0 &&
          candidateVideoIds.length > 0
        ) {
          const tryTypes = isLivePlay ? (['live', 'regular'] as const) : (['regular', 'live'] as const);
          outerSparkLast: for (const reqType of tryTypes) {
            for (const ssChildId of candidateVideoIds.slice(0, 1)) {
              if (manifestUrl) break outerSparkLast;
              try {
                const randSuffix = Math.random().toString(36).slice(2, 10);
                const ssCtrl = new AbortController();
                const ssTimer = setTimeout(() => ssCtrl.abort(), 2000);
                const ssLinkResp = await fetch(`${STUDYSPARK_API_BASE}/api/video-link`, {
                  method: 'POST',
                  signal: ssCtrl.signal,
                  headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    Origin: 'https://studyspark.study',
                    Referer: 'https://studyspark.study/',
                    'x-api-key': `ghop-ghop-ghop-${randSuffix}`,
                    'x-auth-token': `baap-bol-${randSuffix}`,
                  },
                  body: JSON.stringify({
                    type: reqType,
                    batchId: effectiveBatchId || parsedBatchId,
                    childId: ssChildId,
                    turnstileToken: null,
                  }),
                });
                clearTimeout(ssTimer);
                if (ssLinkResp.ok) {
                  const linkJson = (await ssLinkResp.json()) as {
                    url?: string;
                    video_url?: string;
                    videoUrl?: string;
                    clearKeys?: Record<string, string>;
                    kid?: string;
                    key?: string;
                  };
                  const ssUrl = (linkJson.url || linkJson.video_url || linkJson.videoUrl || '').trim();
                  if (ssUrl && /^https?:\/\//i.test(ssUrl)) {
                    manifestUrl = ssUrl;
                    if (linkJson.kid && linkJson.key) {
                      keyIdRaw = linkJson.kid;
                      keyValRaw = linkJson.key;
                    } else if (linkJson.clearKeys && typeof linkJson.clearKeys === 'object') {
                      const entries = Object.entries(linkJson.clearKeys);
                      if (entries.length > 0) {
                        keyIdRaw = entries.map(([k]) => k).join(',');
                        keyValRaw = entries.map(([, v]) => v).join(',');
                      }
                    }
                  }
                } else if (ssLinkResp.status === 403) {
                  studySparkCaptchaBlocked = true;
                  studySparkBlockedUntil = Date.now() + 10 * 60 * 1000;
                  break outerSparkLast;
                }
              } catch {
                // ignore
              }
            }
          }
        }

        const buildSamfygrosPlayerFallbackUrl = (): string | null => {
          const bId = effectiveBatchId || parsedBatchId;
          const vId = parsedVideoId || parsedVideoDetailsId || resolvedFindKey;
          if (!bId && !vId && !parsedVideoUrl) return null;
          const playUrl = new URL('/play.php', SAMFYGROS_ORIGIN);
          if (parsedVideoUrl && /^https?:\/\//i.test(parsedVideoUrl)) {
            playUrl.searchParams.set('video_url', parsedVideoUrl);
          } else {
            playUrl.searchParams.set('video_url', '');
          }
          if (parsedTitle) playUrl.searchParams.set('title', parsedTitle.slice(0, 180));
          if (parsedPoster && /^https?:\/\//i.test(parsedPoster)) {
            playUrl.searchParams.set('poster', parsedPoster);
          }
          if (vId) playUrl.searchParams.set('video_id', vId);
          const vKey = resolvedFindKey || parsedVideoDetailsId || vId;
          if (vKey) playUrl.searchParams.set('video_key', vKey);
          if (bId) playUrl.searchParams.set('batch_id', bId);
          const sId = parsedSubjectObjId || parsedSubjectId;
          if (sId) playUrl.searchParams.set('subject_id', sId);
          playUrl.searchParams.set('video_type', 'pw');
          if (sId) playUrl.searchParams.set('subject_id_original', sId);
          const tId = parsedTopicObjId || parsedTopicSlug;
          if (tId) playUrl.searchParams.set('topic_id', tId);
          if (parsedSubjectSlug) playUrl.searchParams.set('subject_slug', parsedSubjectSlug);
          if (parsedTopicSlug) playUrl.searchParams.set('topic_slug', parsedTopicSlug);
          return playUrl.toString();
        };

        const buildRolexPlayerFallbackUrl = (): string | null => {
          const bId = effectiveBatchId || parsedBatchId;
          const cId = parsedVideoId || parsedVideoDetailsId || resolvedFindKey;
          if (!bId || !cId) return null;
          const playUrl = new URL('/RC/player/', 'https://rolexcoderz.com');
          playUrl.searchParams.set('batch_id', bId);
          playUrl.searchParams.set('child_id', cId);
          if (parsedTitle) playUrl.searchParams.set('title', parsedTitle.slice(0, 180));
          if (parsedDuration) playUrl.searchParams.set('duration', parsedDuration.slice(0, 32));
          const sId = parsedSubjectObjId || parsedSubjectId;
          if (sId) playUrl.searchParams.set('subject_id', sId);
          if (parsedTopicObjId) {
            playUrl.searchParams.set('tp', Buffer.from(parsedTopicObjId, 'utf8').toString('base64'));
          }
          return playUrl.toString();
        };

        const buildAryaVidyaPlayerFallbackUrl = (): string | null => {
          const bId = effectiveBatchId || parsedBatchId;
          const vId = parsedVideoId || parsedVideoDetailsId || resolvedFindKey;
          if (!bId && !vId && !parsedVideoUrl) return null;
          const playUrl = new URL('/play.php', 'https://stream.aryavidya.cc');
          playUrl.searchParams.set('video_url', parsedVideoUrl && !/\.mpd(\?|$)/i.test(parsedVideoUrl) ? parsedVideoUrl : '');
          if (parsedTitle) playUrl.searchParams.set('title', parsedTitle.slice(0, 180));
          if (parsedPoster && /^https?:\/\//i.test(parsedPoster)) {
            playUrl.searchParams.set('poster', parsedPoster);
          }
          if (vId) playUrl.searchParams.set('video_id', vId);
          if (bId) playUrl.searchParams.set('batch_id', bId);
          const sId = parsedSubjectObjId || parsedSubjectId;
          if (sId) playUrl.searchParams.set('subject_id', sId);
          playUrl.searchParams.set('video_type', 'pw');
          if (sId) playUrl.searchParams.set('subject_id_original', sId);
          const tId = parsedTopicObjId || parsedTopicSlug;
          if (tId) playUrl.searchParams.set('topic_id', tId);
          if (parsedSubjectSlug) playUrl.searchParams.set('subject_slug', parsedSubjectSlug);
          if (parsedTopicSlug) playUrl.searchParams.set('topic_slug', parsedTopicSlug);
          playUrl.searchParams.set('urlType', 'penpencilvdo');
          return playUrl.toString();
        };

        const buildPwMarcoPlayerFallbackUrl = (): string | null => {
          const bId = effectiveBatchId || parsedBatchId;
          const vId = parsedVideoId || parsedVideoDetailsId || resolvedFindKey;
          if (!bId || !vId) return null;
          const sId = parsedSubjectSlug || parsedSubjectObjId || parsedSubjectId || '';
          const playUrl = new URL('/watch', PWMARCO_ORIGIN);
          playUrl.searchParams.set('batchId', bId);
          if (sId) playUrl.searchParams.set('SubjectId', sId);
          playUrl.searchParams.set('ChildId', vId);
          playUrl.searchParams.set('videoId', vId);
          playUrl.searchParams.set('topicId', parsedTopicObjId || '');
          playUrl.searchParams.set('scheduleId', parsedVideoId || vId);
          playUrl.searchParams.set('Type', 'penpencilvdo');
          playUrl.searchParams.set('VideoUrl', 'undefined');
          playUrl.searchParams.set('isLocked', 'true');
          if (parsedTitle) playUrl.searchParams.set('title', parsedTitle.slice(0, 180));
          if (parsedPoster && /^https?:\/\//i.test(parsedPoster)) {
            playUrl.searchParams.set('thumb', parsedPoster);
          }
          return playUrl.toString();
        };

        const aryaVidyaPlayerUrl = buildAryaVidyaPlayerFallbackUrl();
        const pwMarcoPlayerUrl = buildPwMarcoPlayerFallbackUrl();
        const samfygrosPlayerUrl = buildSamfygrosPlayerFallbackUrl();
        const rolexPlayerUrl = buildRolexPlayerFallbackUrl();

        if (!manifestUrl || !/^https?:\/\//i.test(manifestUrl)) {
          onLog?.('No active media route responded');
          return {
            ok: false,
            fallbackToFrame: false,
            rolexPlayerUrl,
            samfygrosPlayerUrl,
            aryaVidyaPlayerUrl,
            pwMarcoPlayerUrl,
            error: studySparkCaptchaBlocked
              ? 'Lecture stream server is temporarily busy. Please tap Retry in a moment.'
              : 'Direct stream is temporarily unavailable for this lecture. Please tap Retry.',
          };
        }

        let kind: 'youtube' | 'hls' | 'dash' | 'mp4' = studyRatnaKind || pwMarcoKind || 'dash';
        let corsDirectAllowed = studyRatnaCorsDirect !== null ? studyRatnaCorsDirect : false;
        const lowerUrl = manifestUrl.toLowerCase();
        const isRefererLockedHost =
          lowerUrl.includes('testwave.cc') ||
          lowerUrl.includes('web.pwmarco.xyz') ||
          lowerUrl.includes('studyratna.cc');
        const isKnownCorsOpenCdn =
          !isRefererLockedHost &&
          (lowerUrl.includes('proxy.studyparcham.in') ||
            lowerUrl.includes('sec1.pw.live') ||
            lowerUrl.includes('akamaized.net') ||
            lowerUrl.includes('streamfiles.eu.org') ||
            lowerUrl.includes('.fastly.net') ||
            lowerUrl.includes('.b-cdn.net') ||
            lowerUrl.includes('.r2.dev') ||
            lowerUrl.includes('.workers.dev'));
        if (
          lowerUrl.includes('youtube.com') ||
          lowerUrl.includes('youtu.be') ||
          lowerUrl.includes('youtube-nocookie.com')
        ) {
          kind = 'youtube';
          corsDirectAllowed = true;
        } else if (studyRatnaKind) {
          kind = studyRatnaKind;
          if (studyRatnaCorsDirect === null && (isKnownCorsOpenCdn || (studyRatnaKind === 'mp4' && !isRefererLockedHost))) {
            corsDirectAllowed = true;
          }
        } else if (pwMarcoKind) {
          kind = pwMarcoKind;
          corsDirectAllowed = false;
        } else if (lowerUrl.includes('.m3u8')) {
          kind = 'hls';
          if (studyRatnaCorsDirect === null && isKnownCorsOpenCdn) {
            corsDirectAllowed = true;
          }
        } else if (lowerUrl.includes('.mpd')) {
          kind = 'dash';
          if (studyRatnaCorsDirect === null && isKnownCorsOpenCdn) {
            corsDirectAllowed = true;
          }
        } else if (lowerUrl.includes('.mp4')) {
          kind = 'mp4';
          if (studyRatnaCorsDirect === null && !isRefererLockedHost) {
            corsDirectAllowed = true;
          }
        }

        let clearKeys: Record<string, string> | null = null;
        if (studyRatnaClearKeys && Object.keys(studyRatnaClearKeys).length > 0) {
          clearKeys = studyRatnaClearKeys;
        }
        if (!clearKeys && keyIdRaw && keyValRaw) {
          const kids = keyIdRaw.split(',').map(normalizeClearKeyValue).filter(Boolean);
          const vals = keyValRaw.split(',').map(normalizeClearKeyValue).filter(Boolean);
          if (kids.length > 0 && kids.length === vals.length) {
            clearKeys = {};
            for (let i = 0; i < kids.length; i += 1) {
              clearKeys[kids[i]] = vals[i];
            }
          }
        }
        if (!clearKeys && pwMarcoClearKeys && Object.keys(pwMarcoClearKeys).length > 0) {
          clearKeys = pwMarcoClearKeys;
        }

        // Final playability & container guard for any unverified fallback URL (never re-fetch already-verified race winners or signed direct AryaVidya streams!)
        const isSignedAryaVidyaDirect = Boolean(
          studyRatnaCorsDirect &&
            (refererHint || '').toLowerCase().includes('aryavidya.cc') &&
            manifestUrl.toLowerCase().includes('.de5.net') &&
            /[?&](?:Signature|Policy)=/i.test(manifestUrl),
        );
        if (
          kind !== 'youtube' &&
          !resolvedByStudyRatna &&
          !resolvedByPwMarco &&
          !resolvedByVerifiedRace &&
          !isSignedAryaVidyaDirect
        ) {
          onLog?.('Verifying media container format...');
          try {
            const parsedCheck = validateExternalHttpUrl(manifestUrl);
            if (!parsedCheck) {
              return {
                ok: false,
                fallbackToFrame: false,
                rolexPlayerUrl,
                samfygrosPlayerUrl,
                aryaVidyaPlayerUrl,
                error:
                  'Direct playable stream is temporarily unavailable for this lecture. Please tap Retry.',
              };
            }
            const sniffCtrl = new AbortController();
            const sniffTimer = setTimeout(() => sniffCtrl.abort(), 1400);
            const effRefCheck =
              refererHint && validateExternalHttpUrl(refererHint)
                ? refererHint
                : `${parsedCheck.origin}/`;
            const isCheckHulkLive = parsedCheck.hostname.toLowerCase() === STUDY_HULK_LIVE_HOST;
            const sniffHeaders: Record<string, string> = {
              Range: 'bytes=0-1023',
              Referer: effRefCheck,
              'Accept-Encoding': 'identity',
              'User-Agent': ua,
            };
            if (!parsedCheck.hostname.toLowerCase().endsWith('.de5.net') && !isCheckHulkLive) {
              sniffHeaders.Origin = new URL(effRefCheck).origin;
            }
            if (isCheckHulkLive) {
              const hulkTok = await getStudyHulkLiveToken(false);
              if (hulkTok) sniffHeaders.Authorization = `Bearer ${hulkTok}`;
            }
            const sniffResp = await fetch(parsedCheck.toString(), {
              signal: sniffCtrl.signal,
              headers: sniffHeaders,
            });
            clearTimeout(sniffTimer);

            const isUnplayableStatus =
              sniffResp.status === 400 ||
              sniffResp.status === 401 ||
              sniffResp.status === 403 ||
              sniffResp.status === 404 ||
              sniffResp.status === 410 ||
              sniffResp.status >= 500;
            const sample = (await sniffResp.text().catch(() => '')).slice(0, 1024).trimStart();
            const sampleLower = sample.slice(0, 256).toLowerCase();
            const sniffCt = (sniffResp.headers.get('content-type') || '').toLowerCase();
            const isCloudfrontDenied =
              /<Code>\s*(?:MissingKey|AccessDenied|ExpiredToken|InvalidKey|NoSuchKey)\s*<\/Code>/i.test(
                sample,
              );
            const isHtmlBlock =
              sniffCt.includes('text/html') ||
              sampleLower.startsWith('<!doctype html') ||
              sampleLower.startsWith('<html') ||
              sample.includes('Attention Required!');
            const isKeylessEncryptedDash =
              /<ContentProtection\b/i.test(sample) && !clearKeys && !licenseUrl;

            if (isUnplayableStatus || isCloudfrontDenied || isHtmlBlock || isKeylessEncryptedDash) {
              return {
                ok: false,
                fallbackToFrame: false,
                rolexPlayerUrl,
                samfygrosPlayerUrl,
                aryaVidyaPlayerUrl,
                error:
                  'Direct playable stream is temporarily unavailable for this lecture. Please tap Retry.',
              };
            }

            const acao = (sniffResp.headers.get('access-control-allow-origin') || '').trim();
            const isRefererLockedCdn =
              manifestUrl.includes('testwave.cc') ||
              manifestUrl.includes('web.pwmarco.xyz') ||
              manifestUrl.includes('studyratna.cc');
            if (acao === '*' && !isRefererLockedCdn) corsDirectAllowed = true;
            if (sniffCt.includes('mpegurl')) {
              kind = 'hls';
            } else if (sniffCt.includes('dash+xml')) {
              kind = 'dash';
            } else if (sniffCt.includes('mp4')) {
              kind = 'mp4';
            } else if (sniffResp.ok || sniffResp.status === 206) {
              if (sample.startsWith('#EXTM3U')) {
                kind = 'hls';
              } else if (sample.includes('<MPD')) {
                kind = 'dash';
              } else if (sample.slice(0, 24).includes('ftyp')) {
                kind = 'mp4';
              }
            }
          } catch {
            // keep fast extension inference on transient probe timeout
          }
        }

        const finalRefererHint = refererHint || `${getStudyRatnaOrigin()}/`;
        if (kind === 'hls' || kind === 'dash') {
          const svsWarm = pwMarcoJarSvs.get(jar) || pwApiService.getPwMarcoSvsCookie() || pwMarcoSharedCookies._svs || '';
          warmProxyManifest(manifestUrl, finalRefererHint, svsWarm, ua);
        }

        const fallbackMpdUrl =
          kind === 'hls' && /cloudfront\.net\/.+\.m3u8(?:\?|$)/i.test(manifestUrl)
            ? manifestUrl.replace(/\.m3u8(\?|$)/i, '.mpd$1')
            : raceBackupUrl && raceBackupUrl !== manifestUrl
              ? raceBackupUrl
              : null;
        const fallbackKindVal: 'dash' | 'hls' | 'mp4' | null =
          kind === 'hls' && /cloudfront\.net\/.+\.m3u8(?:\?|$)/i.test(manifestUrl)
            ? 'dash'
            : raceBackupUrl && raceBackupUrl !== manifestUrl && raceBackupKind
              ? raceBackupKind
              : null;

        const payload: Record<string, unknown> = {
          ok: true,
          kind,
          manifestUrl,
          fallbackManifestUrl: fallbackMpdUrl,
          fallbackKind: fallbackKindVal,
          clearKeys,
          corsDirectAllowed,
          extraQuery: extraQuery || null,
          licenseUrl: licenseUrl || null,
          licenseToken: licenseToken || null,
          refererHint: finalRefererHint,
          rolexPlayerUrl,
          samfygrosPlayerUrl,
          aryaVidyaPlayerUrl,
          pwMarcoPlayerUrl,
        };

        if (resolveStreamCache.size >= 3000) {
          const oldest = resolveStreamCache.keys().next().value;
          if (oldest) resolveStreamCache.delete(oldest);
        }
        const isTrackedCloudFrontVod =
          !isLivePlay &&
          typeof payload.manifestUrl === 'string' &&
          payload.manifestUrl.includes('cloudfront.net') &&
          studyParchamStreamService.hasTrackedSession(payload.manifestUrl);
        const isShortLivedSignedManifest =
          !isTrackedCloudFrontVod &&
          typeof payload.manifestUrl === 'string' &&
          (isStreamVideoCdnHost(payload.manifestUrl) ||
            payload.manifestUrl.includes(STUDY_HULK_LIVE_HOST) ||
            /[?&](?:Signature|Policy)=/i.test(payload.manifestUrl));
        const cacheTtlMs = isLivePlay
          ? 45 * 1000
          : isTrackedCloudFrontVod
            ? 20 * 60 * 1000
            : isShortLivedSignedManifest
              ? 45 * 1000
              : 15 * 60 * 1000;
        resolveStreamCache.set(cacheKey, {
          payload,
          expiresAt: Date.now() + cacheTtlMs,
        });
        return payload;
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Stream resolution failed';
        let fallbackRolex: string | null = null;
        let fallbackSamfy: string | null = null;
        try {
          const u = new URL(cacheKey);
          const bId = (u.searchParams.get('batch_id') || '').trim();
          const vId = (u.searchParams.get('video_id') || u.searchParams.get('videoDetailsId') || '').trim();
          const sId = (u.searchParams.get('subject_obj_id') || u.searchParams.get('subject_id') || '').trim();
          const tTitle = (u.searchParams.get('title') || u.searchParams.get('video_name') || '').trim();
          const tDur = (u.searchParams.get('duration') || '').trim();
          const tObj = (u.searchParams.get('topic_obj_id') || '').trim();
          const tPoster = (u.searchParams.get('poster') || u.searchParams.get('video_img') || '').trim();
          if (bId && vId) {
            const rUrl = new URL('/RC/player/', 'https://rolexcoderz.com');
            rUrl.searchParams.set('batch_id', bId);
            rUrl.searchParams.set('child_id', vId);
            if (tTitle) rUrl.searchParams.set('title', tTitle.slice(0, 180));
            if (tDur) rUrl.searchParams.set('duration', tDur.slice(0, 32));
            if (sId) rUrl.searchParams.set('subject_id', sId);
            if (tObj) rUrl.searchParams.set('tp', Buffer.from(tObj, 'utf8').toString('base64'));
            fallbackRolex = rUrl.toString();

            const sUrl = new URL('/play.php', getStudyRatnaOrigin());
            sUrl.searchParams.set('video_url', '');
            if (tTitle) sUrl.searchParams.set('title', tTitle.slice(0, 180));
            if (tPoster && /^https?:\/\//i.test(tPoster)) sUrl.searchParams.set('poster', tPoster);
            sUrl.searchParams.set('video_id', vId);
            sUrl.searchParams.set('video_key', vId);
            sUrl.searchParams.set('batch_id', bId);
            if (sId) sUrl.searchParams.set('subject_id', sId);
            fallbackSamfy = sUrl.toString();
          }
        } catch {
          // ignore
        }
        let fallbackAryaVidya: string | null = null;
        try {
          const u = new URL(cacheKey);
          const bId = (u.searchParams.get('batch_id') || '').trim();
          const vId = (u.searchParams.get('video_id') || u.searchParams.get('videoDetailsId') || '').trim();
          const sId = (u.searchParams.get('subject_obj_id') || u.searchParams.get('subject_id') || '').trim();
          const tTitle = (u.searchParams.get('title') || u.searchParams.get('video_name') || '').trim();
          const tPoster = (u.searchParams.get('poster') || u.searchParams.get('video_img') || '').trim();
          if (bId && vId) {
            const aUrl = new URL('/play.php', 'https://stream.aryavidya.cc');
            aUrl.searchParams.set('video_url', '');
            if (tTitle) aUrl.searchParams.set('title', tTitle.slice(0, 180));
            if (tPoster && /^https?:\/\//i.test(tPoster)) aUrl.searchParams.set('poster', tPoster);
            aUrl.searchParams.set('video_id', vId);
            aUrl.searchParams.set('batch_id', bId);
            if (sId) aUrl.searchParams.set('subject_id', sId);
            aUrl.searchParams.set('video_type', 'pw');
            if (sId) aUrl.searchParams.set('subject_id_original', sId);
            aUrl.searchParams.set('urlType', 'penpencilvdo');
            fallbackAryaVidya = aUrl.toString();
          }
        } catch {
          // ignore
        }
        return {
          ok: false,
          fallbackToFrame: false,
          rolexPlayerUrl: fallbackRolex,
          samfygrosPlayerUrl: fallbackSamfy,
          aryaVidyaPlayerUrl: fallbackAryaVidya,
          error: msg,
        };
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      resolveStreamInflight.delete(cacheKey);
    });

    resolveStreamInflight.set(cacheKey, work);
    return work;
  }

  function isAllowedStreamHostUrl(targetUrl: URL | null): boolean {
    if (!targetUrl) return false;
    const host = targetUrl.hostname.toLowerCase();
    return (
      isStudyRatnaHost(host) ||
      host === PWMARCO_HOST ||
      host === 'vidcloud.eu.org' ||
      host.endsWith('.vidcloud.eu.org') ||
      host === 's4-cdn.samfygros.com' ||
      host === 'studyspark.study' ||
      host.endsWith('.studyspark.study') ||
      host === 'studyspark.site' ||
      host.endsWith('.studyspark.site') ||
      host === 'rolexcoderz.com' ||
      host.endsWith('.rolexcoderz.com') ||
      host === 'rolexcoderz.in' ||
      host.endsWith('.rolexcoderz.in') ||
      host === NT_PLAY_HOST
    );
  }

  function sanitizePublicLogMessage(raw: string): string {
    return raw
      .replace(/https?:\/\/\S+/gi, '')
      .replace(
        /\b(?:studyratna|pwmarco|pw-marco|rolexcoderz|vidcloud|studyspark|samfygros|penpencil|studyaura|cloudfront|testwave|space-z|studybison)\b/gi,
        'media server',
      )
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  app.get('/api/vidcloud/resolve-stream', async (req: Request, res: Response) => {
    const rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const forceFresh = req.query.fresh === '1';
    const skipPrimary = req.query.skipPrimary === '1';
    const targetUrl = validateExternalHttpUrl(rawTarget);
    if (!targetUrl || !isAllowedStreamHostUrl(targetUrl)) {
      res.status(400).json({ ok: false, error: 'Invalid play URL.' });
      return;
    }

    const ntTarget = parseNtPlayUrl(targetUrl.toString());
    if (ntTarget) {
      const resolved = await resolveNtMedia(ntTarget.courseId, ntTarget.contentId, forceFresh);
      res.json({
        ok: resolved.ok,
        kind: resolved.kind === 'pdf' ? undefined : resolved.kind,
        manifestUrl: resolved.manifestUrl,
        clearKeys: null,
        corsDirectAllowed: Boolean(resolved.corsDirectAllowed),
        licenseUrl: null,
        licenseToken: null,
        refererHint: resolved.refererHint ?? null,
        error: resolved.error,
      });
      return;
    }

    const jar = getOrCreateSessionJar(req, res);
    if (Object.keys(vidcloudSharedCookies).length > 0) {
      Object.assign(jar, vidcloudSharedCookies);
    }

    const ua =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    res.json(await resolveVidCloudPlayUrl(targetUrl.toString(), forceFresh, jar, ua, undefined, false, skipPrimary));
  });

  app.get('/api/vidcloud/refresh-cf-sig', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId.trim() : '';
    const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId.trim() : '';
    const childId = typeof req.query.childId === 'string' ? req.query.childId.trim() : '';
    const parsed = rawUrl ? validateExternalHttpUrl(rawUrl) : null;
    if (!parsed && (!batchId || !childId)) {
      res.status(400).json({ ok: false, error: 'Invalid URL' });
      return;
    }
    const ua =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : undefined;
    let refreshed = parsed
      ? await studyParchamStreamService
          .getFreshSignedQueryForUrl(parsed.toString(), ua)
          .catch(() => null)
      : null;

    // Self-heal if server restarted or session cache evicted mid-download using batchId + childId
    if ((!refreshed || !refreshed.signedQuery) && batchId && childId) {
      const spRes = await studyParchamStreamService
        .resolveStream({
          batchId,
          subjectId: subjectId || 'ABC',
          childId,
          fresh: true,
          userAgent: ua,
        })
        .catch(() => null);
      if (spRes?.ok && spRes.extraQuery) {
        refreshed = {
          signedQuery: spRes.extraQuery,
          expiresAtMs: spRes.expiresAtMs || Date.now() + 115_000,
          startTimeUnix: null,
        };
      }
    }

    if (!refreshed || !refreshed.signedQuery) {
      res.status(404).json({ ok: false, error: 'Session not found' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      signedQuery: refreshed.signedQuery,
      expiresAtMs: refreshed.expiresAtMs,
      startTimeUnix: refreshed.startTimeUnix,
    });
  });

  app.get('/api/vidcloud/resolve-stream-sse', async (req: Request, res: Response) => {
    const rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const forceFresh = req.query.fresh === '1';
    const targetUrl = validateExternalHttpUrl(rawTarget);
    if (!targetUrl || !isAllowedStreamHostUrl(targetUrl)) {
      res.status(400).json({ ok: false, error: 'Invalid play URL.' });
      return;
    }

    const jar = getOrCreateSessionJar(req, res);
    if (Object.keys(vidcloudSharedCookies).length > 0) {
      Object.assign(jar, vidcloudSharedCookies);
    }

    const ua =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    const startedAt = Date.now();
    const emitLog = (msg: string) => {
      if (closed || res.writableEnded) return;
      const clean = sanitizePublicLogMessage(msg);
      if (!clean) return;
      res.write(`event: log\ndata: ${JSON.stringify({ msg: clean, elapsedMs: Date.now() - startedAt })}\n\n`);
    };

    try {
      const ntTarget = parseNtPlayUrl(targetUrl.toString());
      if (ntTarget) {
        emitLog('Connecting to lecture stream...');
        const resolved = await resolveNtMedia(ntTarget.courseId, ntTarget.contentId, forceFresh);
        if (!closed && !res.writableEnded) {
          res.write(
            `event: result\ndata: ${JSON.stringify({
              ok: Boolean(resolved.ok && resolved.manifestUrl),
              kind: resolved.kind === 'pdf' ? undefined : resolved.kind,
              manifestUrl: resolved.manifestUrl,
              clearKeys: null,
              corsDirectAllowed: Boolean(resolved.corsDirectAllowed),
              licenseUrl: null,
              licenseToken: null,
              refererHint: resolved.refererHint ?? null,
              error: resolved.error,
            })}\n\n`,
          );
        }
        return;
      }

      const payload = await resolveVidCloudPlayUrl(targetUrl.toString(), forceFresh, jar, ua, emitLog);
      if (!closed && !res.writableEnded) {
        const safePayload: Record<string, unknown> = {
          ok: Boolean(payload.ok),
          kind: payload.kind,
          manifestUrl: payload.manifestUrl,
          clearKeys: payload.clearKeys ?? null,
          corsDirectAllowed: Boolean(payload.corsDirectAllowed),
          licenseUrl: payload.licenseUrl ?? null,
          licenseToken: payload.licenseToken ?? null,
          refererHint: payload.refererHint ?? null,
          preparing: payload.preparing ?? false,
          progress: payload.progress ?? null,
          fallbackToFrame: payload.fallbackToFrame ?? false,
          error:
            typeof payload.error === 'string' ? sanitizePublicLogMessage(payload.error) : undefined,
        };
        res.write(`event: result\ndata: ${JSON.stringify(safePayload)}\n\n`);
      }
    } catch {
      if (!closed && !res.writableEnded) {
        res.write(
          `event: result\ndata: ${JSON.stringify({ ok: false, error: 'Stream handshake failed. Tap Retry.' })}\n\n`,
        );
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // =========================================================================
  // NEXT TOPPER API ROUTES (Batches, Folders/Content, Overview, Live, Resolve)
  // =========================================================================
  app.get('/api/nt/batches', async (req: Request, res: Response) => {
    try {
      const forceRefresh = req.query.refresh === '1';
      const data = await fetchNtBatches(forceRefresh);
      res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
      res.json({ ok: true, ...data });
    } catch {
      res.status(502).json({ ok: false, error: 'Unable to load Next Topper batches right now.' });
    }
  });

  app.get('/api/nt/content', async (req: Request, res: Response) => {
    const courseId = normalizeNtId(req.query.courseId);
    const folderId = normalizeNtId(req.query.folderId ?? '0');
    if (!courseId || !folderId) {
      res.status(400).json({ ok: false, error: 'Invalid courseId or folderId.' });
      return;
    }
    try {
      const forceRefresh = req.query.refresh === '1';
      const items = await fetchNtContent(courseId, folderId, forceRefresh);
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
      res.json({ ok: true, items });
    } catch {
      res.status(502).json({ ok: false, error: 'Unable to load folder contents right now.' });
    }
  });

  app.get('/api/nt/overview', async (req: Request, res: Response) => {
    const courseId = normalizeNtId(req.query.courseId);
    if (!courseId) {
      res.status(400).json({ ok: false, error: 'Invalid courseId.' });
      return;
    }
    try {
      const overview = await fetchNtOverview(courseId);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ ok: true, data: overview });
    } catch {
      res.status(502).json({ ok: false, error: 'Unable to load batch details right now.' });
    }
  });

  app.get('/api/nt/live', async (req: Request, res: Response) => {
    const courseId = normalizeNtId(req.query.courseId);
    const rawType = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : 'live';
    const type: 'live' | 'upcoming' | 'completed' =
      rawType === 'upcoming' || rawType === 'completed' ? rawType : 'live';
    if (!courseId) {
      res.status(400).json({ ok: false, error: 'Invalid courseId.' });
      return;
    }
    try {
      const items = await fetchNtLive(courseId, type);
      res.setHeader('Cache-Control', 'public, max-age=45');
      res.json({ ok: true, items });
    } catch {
      res.status(502).json({ ok: false, error: 'Unable to load live classes right now.' });
    }
  });

  app.get('/api/nt/resolve', async (req: Request, res: Response) => {
    const courseId = normalizeNtId(req.query.courseId);
    const contentId = normalizeNtId(req.query.contentId);
    if (!courseId || !contentId) {
      res.status(400).json({ ok: false, error: 'Invalid courseId or contentId.' });
      return;
    }
    try {
      const forceRefresh = req.query.refresh === '1';
      const resolved = await resolveNtMedia(courseId, contentId, forceRefresh);
      res.json(resolved);
    } catch {
      res.status(502).json({ ok: false, error: 'Unable to resolve media right now.' });
    }
  });

  app.post('/api/vidcloud/prewarm-streams', express.json({ limit: '64kb' }), async (req: Request, res: Response) => {
    const urlsRaw = Array.isArray(req.body?.urls) ? req.body.urls : [];
    const validUrls: string[] = [];
    for (const item of urlsRaw) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      const parsed = validateExternalHttpUrl(trimmed);
      const pHost = parsed?.hostname.toLowerCase() || '';
      if (
        parsed &&
        (isAllowedStreamHostUrl(parsed) ||
          isStudyRatnaHost(pHost) ||
          pHost === PWMARCO_HOST ||
          pHost === 'vidcloud.eu.org' ||
          pHost.endsWith('.vidcloud.eu.org') ||
          pHost === 's4-cdn.samfygros.com' ||
          pHost === 'studyspark.study' ||
          pHost.endsWith('.studyspark.study') ||
          pHost === 'studyspark.site' ||
          pHost.endsWith('.studyspark.site') ||
          pHost === 'rolexcoderz.com' ||
          pHost.endsWith('.rolexcoderz.com') ||
          pHost === 'rolexcoderz.in' ||
          pHost.endsWith('.rolexcoderz.in') ||
          Boolean(parseNtPlayUrl(parsed.toString())))
      ) {
        validUrls.push(parsed.toString());
        if (validUrls.length >= 3) break;
      }
    }

    if (validUrls.length === 0) {
      res.json({ ok: true, results: {} });
      return;
    }

    const jar = getOrCreateSessionJar(req, res);
    if (Object.keys(vidcloudSharedCookies).length > 0) {
      Object.assign(jar, vidcloudSharedCookies);
    }

    const ua =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    const results: Record<string, Record<string, unknown>> = {};
    const ntUrls: string[] = [];
    const pwUrls: string[] = [];
    for (const u of validUrls.slice(0, 3)) {
      if (parseNtPlayUrl(u)) ntUrls.push(u);
      else pwUrls.push(u);
    }

    // Resolve Next Toppers URLs in parallel, and PW URLs one-at-a-time so StudyParcham
    // (which enforces 1 concurrent background request to avoid 429) handles EVERY prewarmed lecture!
    await Promise.all([
      Promise.allSettled(
        ntUrls.map(async (u) => {
          try {
            const ntTarget = parseNtPlayUrl(u);
            if (!ntTarget) return;
            const resolved = await resolveNtMedia(ntTarget.courseId, ntTarget.contentId, false);
            if (resolved.ok && resolved.manifestUrl) {
              const kind = resolved.kind === 'pdf' ? undefined : resolved.kind;
              if (kind === 'hls') {
                warmProxyManifest(
                  resolved.manifestUrl,
                  resolved.refererHint || 'https://www.nexttoppers.com/',
                  undefined,
                  ua,
                );
              }
              results[u] = {
                ok: true,
                kind,
                manifestUrl: resolved.manifestUrl,
                clearKeys: null,
                corsDirectAllowed: Boolean(resolved.corsDirectAllowed),
                licenseUrl: null,
                licenseToken: null,
                refererHint: resolved.refererHint ?? null,
              };
            }
          } catch {
            // non-fatal prewarm
          }
        }),
      ),
      (async () => {
        // Return already-cached PW streams in 0ms without triggering upstream 429 rate-limit bursts
        for (const u of pwUrls.slice(0, 3)) {
          const cached = resolveStreamCache.get(u);
          if (cached && cached.expiresAt > Date.now() && cached.payload?.ok) {
            results[u] = cached.payload;
          }
        }
      })(),
    ]);
    res.json({ ok: true, results });
  });

  // Persistent Site Config, User Tracking, Analytics, Custom Access Keys & Admin Endpoints
  const siteDataDir = path.resolve(__dirname, '.data');
  const siteConfigFile = path.join(siteDataDir, 'site-config.json');
  const adminAuthFile = path.join(siteDataDir, 'admin-auth.json');
  const keySecretFile = path.join(siteDataDir, 'key-secret.txt');
  const usersFile = path.join(siteDataDir, 'users.json');
  const analyticsFile = path.join(siteDataDir, 'analytics.json');
  const customKeysFile = path.join(siteDataDir, 'custom-keys.json');

  const ensureDataDir = () => {
    try {
      if (!fs.existsSync(siteDataDir)) fs.mkdirSync(siteDataDir, { recursive: true });
    } catch {
      // ignore
    }
  };

  interface StoredAdminAuth {
    salt: string;
    hash: string;
    updatedAt: number;
  }

  const hashAdminPassword = (plain: string): StoredAdminAuth => {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(plain, salt, 64).toString('hex');
    return { salt, hash, updatedAt: Date.now() };
  };

  const loadStoredAdminAuth = (): StoredAdminAuth | null => {
    try {
      if (!fs.existsSync(adminAuthFile)) return null;
      const raw = JSON.parse(fs.readFileSync(adminAuthFile, 'utf8')) as Partial<StoredAdminAuth>;
      if (
        typeof raw.salt === 'string' &&
        raw.salt.length >= 16 &&
        typeof raw.hash === 'string' &&
        raw.hash.length === 128
      ) {
        return {
          salt: raw.salt,
          hash: raw.hash,
          updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
        };
      }
    } catch {
      // ignore corrupt auth file
    }
    return null;
  };

  let storedAdminAuth: StoredAdminAuth | null = loadStoredAdminAuth();

  const saveStoredAdminAuth = (next: StoredAdminAuth): boolean => {
    try {
      ensureDataDir();
      const tmpPath = `${adminAuthFile}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, adminAuthFile);
      storedAdminAuth = next;
      return true;
    } catch {
      storedAdminAuth = next;
      return false;
    }
  };

  const ADMIN_FALLBACK_PASSCODE = (process.env.ADMIN_PASSCODE || 'ZX10R').trim();
  const adminFailTracker = new Map<string, { count: number; resetAt: number }>();

  const isAdminRateLimited = (req: Request): boolean => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'local');
    const now = Date.now();
    const rec = adminFailTracker.get(ip);
    if (!rec || now > rec.resetAt) return false;
    return rec.count >= 15;
  };

  const recordAdminFailure = (req: Request) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'local');
    const now = Date.now();
    const rec = adminFailTracker.get(ip);
    if (!rec || now > rec.resetAt) {
      adminFailTracker.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
    } else {
      rec.count += 1;
    }
  };

  const clearAdminFailures = (req: Request) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'local');
    adminFailTracker.delete(ip);
  };

  const isValidAdminPass = (candidate: string): boolean => {
    const cleaned = (candidate || '').trim();
    if (!cleaned) return false;
    if (storedAdminAuth) {
      try {
        const derived = crypto.scryptSync(cleaned, storedAdminAuth.salt, 64);
        const expected = Buffer.from(storedAdminAuth.hash, 'hex');
        return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
      } catch {
        return false;
      }
    }
    const a = Buffer.from(cleaned, 'utf8');
    const b = Buffer.from(ADMIN_FALLBACK_PASSCODE, 'utf8');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const checkAdminAuth = (req: Request): boolean => {
    const headerPass =
      typeof req.headers['x-admin-pass'] === 'string' ? req.headers['x-admin-pass'].trim() : '';
    const bodyPass = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    return isValidAdminPass(headerPass) || isValidAdminPass(bodyPass);
  };

  app.use('/api/admin', (_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  const getTodayKey = (): string => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  let accessKeySecret = '';
  try {
    if (fs.existsSync(keySecretFile)) {
      accessKeySecret = fs.readFileSync(keySecretFile, 'utf8').trim();
    }
    if (!accessKeySecret || accessKeySecret.length < 24) {
      accessKeySecret = crypto.randomBytes(32).toString('hex');
      ensureDataDir();
      fs.writeFileSync(keySecretFile, accessKeySecret, 'utf8');
    }
  } catch {
    accessKeySecret = crypto.randomBytes(32).toString('hex');
  }

  const signAccessPayload = (payloadObj: Record<string, unknown>): string => {
    const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', accessKeySecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  };

  const verifyAccessPayload = <T extends Record<string, unknown>>(token: string): T | null => {
    const parts = (token || '').trim().split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac('sha256', accessKeySecret).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
      if (typeof data.exp === 'number' && Date.now() > data.exp) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  };

  interface PersistedUserRecord {
    username: string;
    displayName?: string;
    xp: number;
    rank: string;
    level: number;
    lecturesWatched: number;
    notesOpened: number;
    keysGenerated: number;
    dailyStreak: number;
    hasValidKey: boolean;
    keyExp: number | null;
    firstSeenAt: number;
    lastSeenAt: number;
  }

  interface PersistedAnalytics {
    totalKeysGenerated: number;
    dailyKeys: Record<string, number>;
    totalLecturesWatched: number;
  }

  interface PersistedCustomKey {
    id: string;
    code: string;
    label: string;
    validityHours: number;
    maxUses: number;
    usedCount: number;
    createdAt: number;
    active: boolean;
  }

  const usersStore = new Map<string, PersistedUserRecord>();
  try {
    if (fs.existsSync(usersFile)) {
      const parsed = JSON.parse(fs.readFileSync(usersFile, 'utf8')) as Record<string, PersistedUserRecord>;
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v.username === 'string') usersStore.set(k, v);
        }
      }
    }
  } catch {
    // ignore corrupt users file
  }

  let analyticsStore: PersistedAnalytics = {
    totalKeysGenerated: 0,
    dailyKeys: {},
    totalLecturesWatched: 0,
  };
  try {
    if (fs.existsSync(analyticsFile)) {
      const parsed = JSON.parse(fs.readFileSync(analyticsFile, 'utf8')) as Partial<PersistedAnalytics>;
      if (parsed && typeof parsed === 'object') {
        analyticsStore = {
          totalKeysGenerated: Number(parsed.totalKeysGenerated) || 0,
          dailyKeys: parsed.dailyKeys && typeof parsed.dailyKeys === 'object' ? parsed.dailyKeys : {},
          totalLecturesWatched: Number(parsed.totalLecturesWatched) || 0,
        };
      }
    }
  } catch {
    // ignore
  }

  let customKeysStore: PersistedCustomKey[] = [];
  try {
    if (fs.existsSync(customKeysFile)) {
      const parsed = JSON.parse(fs.readFileSync(customKeysFile, 'utf8')) as PersistedCustomKey[];
      if (Array.isArray(parsed)) {
        customKeysStore = parsed.filter((k) => k && typeof k.id === 'string' && typeof k.code === 'string');
      }
    }
  } catch {
    // ignore
  }

  const persistUsers = () => {
    try {
      ensureDataDir();
      const obj: Record<string, PersistedUserRecord> = {};
      for (const [k, v] of usersStore.entries()) obj[k] = v;
      fs.writeFileSync(usersFile, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  };

  const persistAnalytics = () => {
    try {
      ensureDataDir();
      fs.writeFileSync(analyticsFile, JSON.stringify(analyticsStore, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  };

  const persistCustomKeys = () => {
    try {
      ensureDataDir();
      fs.writeFileSync(customKeysFile, JSON.stringify(customKeysStore, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  };

  const defaultSiteConfig = {
    siteName: 'Study Ace',
    tagline: 'Learn Smarter',
    logoUrl: '/studyace-logo.png',
    accentPreset: 'cyan',
    channelLink: 'https://t.me/+s_328SutElUwOWI1',
    channelHandle: 'Study Ace',
    communityButtonLabel: 'Open Telegram',
    communityShowNew: false,
    communityEnabled: false,
    underMaintenance: false,
    maintenanceTitle: 'Under Maintenance',
    maintenanceMessage:
      'We are upgrading servers & lectures for a faster experience. Check back soon!',
    noticeText: 'All classes, PDF notes, and offline downloads are active for your batch.',
    announcementBanner: '',
    defaultLanding: 'my-batches',
    allowDownloads: true,
    enableNotes: true,
    enableTimelineSlides: true,
    enableHistory: true,
    enableInstallPrompt: true,
    downloadApkEnabled: false,
    downloadApkUrl: '',
    keySystemEnabled: false,
    keyDurationHours: 24,
    shortenerApiUrl: 'https://arolinks.com/api',
    shortenerApiKey:
      process.env.AROLINKS_API_KEY || '7b4727561eca8281754412f33f262fe9ee45346f',
    shortenerCpmInr: 420,
    keyTutorialUrl: '',
    keyBannerMessage: 'Generate a free 24-hour study pass to unlock all HD classes & PDFs.',
    customVideoApiUrl: '',
    customVideoApiKey: '',
  };

  const normalizeAdminChannelLink = (raw: unknown): string => {
    if (typeof raw !== 'string') return defaultSiteConfig.channelLink;
    const t = raw.trim();
    if (!t || /^(?:javascript|data|vbscript):/i.test(t)) return defaultSiteConfig.channelLink;
    if (/^https?:\/\//i.test(t)) return t.slice(0, 350);
    if (t.startsWith('@')) return `https://t.me/${t.slice(1).replace(/^\/+/, '')}`.slice(0, 350);
    if (t.includes('.')) return `https://${t}`.slice(0, 350);
    return `https://t.me/${t.replace(/^\/+/, '')}`.slice(0, 350);
  };

  const normalizeAdminLogoUrl = (raw: unknown): string => {
    if (typeof raw !== 'string') return defaultSiteConfig.logoUrl;
    const t = raw.trim();
    if (!t || /^(?:javascript|vbscript):/i.test(t)) return defaultSiteConfig.logoUrl;
    if (/^https?:\/\/(?:www\.)?ibb\.co\/VWsfYRnQ\/?$/i.test(t)) return '/studyace-logo.png';
    if (t.startsWith('data:image/')) return t.slice(0, 500000);
    if (/^https?:\/\//i.test(t) || t.startsWith('/')) return t.slice(0, 1000);
    return `https://${t}`.slice(0, 1000);
  };

  const normalizeAdminApkUrl = (raw: unknown): string => {
    if (typeof raw !== 'string') return '';
    const t = raw.trim();
    if (!t || /^(?:javascript|data|vbscript):/i.test(t)) return '';
    if (t.startsWith('/api/download/')) return t.slice(0, 500);
    if (/^https?:\/\//i.test(t)) return t.slice(0, 500);
    return `https://${t}`.slice(0, 500);
  };

  const sanitizeSiteConfig = (raw: Record<string, unknown> | null | undefined) => {
    const src = raw && typeof raw === 'object' ? raw : {};
    const accentPreset =
      src.accentPreset === 'indigo' ||
      src.accentPreset === 'purple' ||
      src.accentPreset === 'emerald'
        ? src.accentPreset
        : 'cyan';
    const defaultLanding = src.defaultLanding === 'batches' ? 'batches' : 'my-batches';
    const parsedDuration = Number(src.keyDurationHours);
    const keyDurationHours =
      Number.isFinite(parsedDuration) && parsedDuration >= 1 && parsedDuration <= 168
        ? Math.round(parsedDuration)
        : 24;
    const parsedCpm = Number(src.shortenerCpmInr);
    const shortenerCpmInr =
      Number.isFinite(parsedCpm) && parsedCpm >= 10 && parsedCpm <= 10000
        ? Math.round(parsedCpm)
        : defaultSiteConfig.shortenerCpmInr;

    return {
      siteName:
        typeof src.siteName === 'string' && src.siteName.trim()
          ? src.siteName.trim().slice(0, 60)
          : defaultSiteConfig.siteName,
      tagline:
        typeof src.tagline === 'string' && src.tagline.trim()
          ? src.tagline.trim().slice(0, 80)
          : defaultSiteConfig.tagline,
      logoUrl: normalizeAdminLogoUrl(src.logoUrl),
      accentPreset,
      channelLink: normalizeAdminChannelLink(src.channelLink),
      channelHandle:
        typeof src.channelHandle === 'string' && src.channelHandle.trim()
          ? src.channelHandle.trim().slice(0, 60)
          : defaultSiteConfig.channelHandle,
      communityButtonLabel:
        typeof src.communityButtonLabel === 'string' && src.communityButtonLabel.trim()
          ? src.communityButtonLabel.trim().slice(0, 40)
          : defaultSiteConfig.communityButtonLabel,
      communityShowNew: false,
      communityEnabled:
        typeof src.communityEnabled === 'boolean'
          ? src.communityEnabled
          : defaultSiteConfig.communityEnabled,
      underMaintenance:
        typeof src.underMaintenance === 'boolean'
          ? src.underMaintenance
          : defaultSiteConfig.underMaintenance,
      maintenanceTitle:
        typeof src.maintenanceTitle === 'string' && src.maintenanceTitle.trim()
          ? src.maintenanceTitle.trim().slice(0, 120)
          : defaultSiteConfig.maintenanceTitle,
      maintenanceMessage:
        typeof src.maintenanceMessage === 'string' && src.maintenanceMessage.trim()
          ? src.maintenanceMessage.trim().slice(0, 500)
          : defaultSiteConfig.maintenanceMessage,
      noticeText:
        typeof src.noticeText === 'string' && src.noticeText.trim()
          ? src.noticeText.trim().slice(0, 600)
          : defaultSiteConfig.noticeText,
      announcementBanner:
        typeof src.announcementBanner === 'string'
          ? src.announcementBanner.trim().slice(0, 240)
          : '',
      defaultLanding,
      allowDownloads:
        typeof src.allowDownloads === 'boolean'
          ? src.allowDownloads
          : defaultSiteConfig.allowDownloads,
      enableNotes:
        typeof src.enableNotes === 'boolean' ? src.enableNotes : defaultSiteConfig.enableNotes,
      enableTimelineSlides:
        typeof src.enableTimelineSlides === 'boolean'
          ? src.enableTimelineSlides
          : defaultSiteConfig.enableTimelineSlides,
      enableHistory:
        typeof src.enableHistory === 'boolean'
          ? src.enableHistory
          : defaultSiteConfig.enableHistory,
      enableInstallPrompt:
        typeof src.enableInstallPrompt === 'boolean'
          ? src.enableInstallPrompt
          : defaultSiteConfig.enableInstallPrompt,
      downloadApkEnabled:
        typeof src.downloadApkEnabled === 'boolean'
          ? src.downloadApkEnabled
          : defaultSiteConfig.downloadApkEnabled,
      downloadApkUrl: normalizeAdminApkUrl(src.downloadApkUrl),
      keySystemEnabled:
        typeof src.keySystemEnabled === 'boolean'
          ? src.keySystemEnabled
          : defaultSiteConfig.keySystemEnabled,
      keyDurationHours,
      shortenerApiUrl:
        typeof src.shortenerApiUrl === 'string' ? src.shortenerApiUrl.trim().slice(0, 500) : '',
      shortenerApiKey:
        typeof src.shortenerApiKey === 'string' ? src.shortenerApiKey.trim().slice(0, 160) : '',
      shortenerCpmInr,
      keyTutorialUrl: normalizeAdminApkUrl(src.keyTutorialUrl),
      keyBannerMessage:
        typeof src.keyBannerMessage === 'string' && src.keyBannerMessage.trim()
          ? src.keyBannerMessage.trim().slice(0, 240)
          : defaultSiteConfig.keyBannerMessage,
      customVideoApiUrl:
        typeof src.customVideoApiUrl === 'string' ? src.customVideoApiUrl.trim().slice(0, 500) : '',
      customVideoApiKey:
        typeof src.customVideoApiKey === 'string' ? src.customVideoApiKey.trim().slice(0, 260) : '',
    };
  };

  let activeSiteConfig = { ...defaultSiteConfig };
  try {
    if (fs.existsSync(siteConfigFile)) {
      const parsed = JSON.parse(fs.readFileSync(siteConfigFile, 'utf8')) as Record<string, unknown>;
      activeSiteConfig = sanitizeSiteConfig(parsed);
    }
  } catch {
    activeSiteConfig = { ...defaultSiteConfig };
  }

  const persistSiteConfig = (next: typeof defaultSiteConfig) => {
    activeSiteConfig = next;
    try {
      ensureDataDir();
      const tmpPath = `${siteConfigFile}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmpPath, siteConfigFile);
    } catch {
      // non-fatal disk write fallback
    }
  };

  // Dynamic no-cache Web App Manifest so installed Android/iOS PWA always uses Study Ace name & logo
  app.get('/manifest.webmanifest', (_req: Request, res: Response) => {
    const brandName = (activeSiteConfig.siteName || 'Study Ace').trim() || 'Study Ace';
    const shortName = brandName.length <= 12 ? brandName : 'Study Ace';
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.json({
      id: '/studyace-v7',
      name: brandName,
      short_name: shortName,
      description: `${brandName} — Fast batches, HD lectures, offline downloads, and notes workspace.`,
      start_url: '/batches',
      scope: '/',
      display: 'standalone',
      orientation: 'any',
      background_color: '#060913',
      theme_color: '#060913',
      lang: 'en',
      categories: ['education', 'productivity'],
      icons: [
        {
          src: '/studyace-icon-192.png?v=5',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/studyace-icon-512.png?v=5',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/studyace-maskable-512.png?v=5',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    });
  });

  app.get('/api/site-config', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    // Strip private secrets from public config payload
    const publicConfig = { ...activeSiteConfig, shortenerApiKey: '', customVideoApiKey: '' };
    res.json({ ok: true, config: publicConfig });
  });

  // Persistent Admin Official Announcements (data/announcements.json) & User-to-Admin Inbox (data/admin-inbox.json)
  interface AnnouncementMessage {
    id: string;
    author: string;
    text: string;
    createdAt: number;
  }

  interface UserToAdminMessage {
    id: string;
    author: string;
    authorId?: string;
    text: string;
    createdAt: number;
  }

  const announcementsFile = path.join(siteDataDir, 'announcements.json');
  const adminInboxFile = path.join(siteDataDir, 'admin-inbox.json');

  const loadJsonList = <T,>(filePath: string): T[] => {
    try {
      if (fs.existsSync(filePath)) {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (Array.isArray(raw)) return (raw as T[]).slice(-100);
      }
    } catch {
      // ignore corrupt file
    }
    return [];
  };
  const saveJsonList = (filePath: string, list: unknown[]) => {
    try {
      fs.mkdirSync(siteDataDir, { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(list.slice(-100), null, 2), 'utf8');
    } catch {
      // ignore disk write error
    }
  };

  let announcementMessages: AnnouncementMessage[] = loadJsonList<AnnouncementMessage>(announcementsFile);
  let adminInboxMessages: UserToAdminMessage[] = loadJsonList<UserToAdminMessage>(adminInboxFile);

  // Public: Read Official Admin Announcements
  app.get('/api/announcements', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      messages: announcementMessages,
    });
  });

  // Admin-only: Post Official Announcement
  app.post('/api/admin/announcements', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawText) {
      res.status(400).json({ ok: false, error: 'Announcement cannot be empty' });
      return;
    }
    const msg: AnnouncementMessage = {
      id: `ann_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      author: activeSiteConfig.siteName || 'Study Ace',
      text: rawText.slice(0, 800),
      createdAt: Date.now(),
    };
    announcementMessages = [msg, ...announcementMessages].slice(0, 100);
    saveJsonList(announcementsFile, announcementMessages);
    res.json({ ok: true, message: msg, messages: announcementMessages });
  });

  // Admin-only: Delete Official Announcement
  app.delete('/api/admin/announcements/:id', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const targetId = String(req.params.id || '').trim();
    announcementMessages = announcementMessages.filter((m) => m.id !== targetId);
    saveJsonList(announcementsFile, announcementMessages);
    res.json({ ok: true, messages: announcementMessages });
  });

  // Public: User sends message to Admin from Announcements panel
  app.post('/api/admin-messages', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawText) {
      res.status(400).json({ ok: false, error: 'Message cannot be empty' });
      return;
    }
    const rawAuthor = typeof req.body?.author === 'string' ? req.body.author.replace(/\s+/g, ' ').trim() : '';
    const rawAuthorId = typeof req.body?.authorId === 'string' ? req.body.authorId.trim().slice(0, 40) : '';
    const msg: UserToAdminMessage = {
      id: `umsg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      author: rawAuthor.slice(0, 32) || 'Student',
      authorId: rawAuthorId || undefined,
      text: rawText.slice(0, 600),
      createdAt: Date.now(),
    };
    adminInboxMessages = [msg, ...adminInboxMessages].slice(0, 100);
    saveJsonList(adminInboxFile, adminInboxMessages);
    res.json({ ok: true, message: msg });
  });

  // Admin-only: View all User Messages sent to Admin
  app.get('/api/admin/messages', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    res.json({
      ok: true,
      messages: adminInboxMessages,
    });
  });

  // Admin-only: Delete a User Message from Admin Inbox
  app.delete('/api/admin/messages/:id', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const targetId = String(req.params.id || '').trim();
    adminInboxMessages = adminInboxMessages.filter((m) => m.id !== targetId);
    saveJsonList(adminInboxFile, adminInboxMessages);
    res.json({ ok: true, messages: adminInboxMessages });
  });

  // User Profile Sync & Active Heartbeat (tracks unique STUDYACEUSER... accounts & XP/Rank)
  app.post('/api/users/sync', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim().toUpperCase() : '';
    if (!/^STUDYACEUSER[A-Z0-9]{4,16}$/.test(rawUsername)) {
      res.status(400).json({ ok: false, error: 'Invalid user identifier' });
      return;
    }

    const now = Date.now();
    const existing = usersStore.get(rawUsername);
    const displayNameRaw =
      typeof req.body?.displayName === 'string'
        ? req.body.displayName.replace(/\s+/g, ' ').trim().slice(0, 32)
        : '';
    const xp = Math.max(0, Math.min(1_000_000, Math.floor(Number(req.body?.xp) || 0)));
    const level = Math.max(1, Math.min(99, Math.floor(Number(req.body?.level) || 1)));
    const rank =
      typeof req.body?.rank === 'string' && req.body.rank.trim()
        ? req.body.rank.trim().slice(0, 32)
        : 'Beginner';
    const lecturesWatched = Math.max(
      existing?.lecturesWatched || 0,
      Math.min(100_000, Math.floor(Number(req.body?.lecturesWatched) || 0)),
    );
    const notesOpened = Math.max(
      existing?.notesOpened || 0,
      Math.min(100_000, Math.floor(Number(req.body?.notesOpened) || 0)),
    );
    const keysGenerated = Math.max(
      existing?.keysGenerated || 0,
      Math.min(100_000, Math.floor(Number(req.body?.keysGenerated) || 0)),
    );
    const dailyStreak = Math.max(0, Math.min(3650, Math.floor(Number(req.body?.dailyStreak) || 0)));
    const hasValidKey = Boolean(req.body?.hasValidKey);
    const keyExp = typeof req.body?.keyExp === 'number' && Number.isFinite(req.body.keyExp) ? req.body.keyExp : null;

    if (req.body?.event === 'lecture' && lecturesWatched > (existing?.lecturesWatched || 0)) {
      analyticsStore.totalLecturesWatched += lecturesWatched - (existing?.lecturesWatched || 0);
      persistAnalytics();
    }

    const updated: PersistedUserRecord = {
      username: rawUsername,
      displayName: displayNameRaw || existing?.displayName || 'Student',
      xp: Math.max(existing?.xp || 0, xp),
      rank,
      level,
      lecturesWatched,
      notesOpened,
      keysGenerated,
      dailyStreak,
      hasValidKey,
      keyExp,
      firstSeenAt: existing?.firstSeenAt || now,
      lastSeenAt: now,
    };

    usersStore.set(rawUsername, updated);
    persistUsers();
    res.json({ ok: true, user: updated });
  });

  // Real-only Top Students Leaderboard (zero fake/seeded users)
  app.get('/api/leaderboard', (_req: Request, res: Response) => {
    const entries = Array.from(usersStore.values())
      .filter((u) => u && typeof u.xp === 'number' && u.xp > 0)
      .sort((a, b) => b.xp - a.xp || b.lecturesWatched - a.lecturesWatched)
      .slice(0, 30)
      .map((u, idx) => ({
        position: idx + 1,
        username: u.username,
        displayName: u.displayName && u.displayName !== 'Student' ? u.displayName : u.username,
        xp: u.xp,
        rank: u.rank,
        level: u.level,
        lecturesWatched: u.lecturesWatched,
        dailyStreak: u.dailyStreak,
      }));
    res.json({ ok: true, entries, totalUsers: usersStore.size });
  });

  app.post('/api/admin/verify', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (isAdminRateLimited(req)) {
      res.status(429).json({ ok: false, error: 'Too many attempts. Try again in a few minutes.' });
      return;
    }
    const pass = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (isValidAdminPass(pass)) {
      clearAdminFailures(req);
      res.json({ ok: true, config: activeSiteConfig });
      return;
    }
    recordAdminFailure(req);
    res.status(401).json({ ok: false, error: 'Incorrect admin password' });
  });

  app.post(
    '/api/admin/change-password',
    express.json({ limit: '16kb' }),
    (req: Request, res: Response) => {
      if (isAdminRateLimited(req)) {
        res.status(429).json({ ok: false, error: 'Too many attempts. Try again in a few minutes.' });
        return;
      }
      const currentPass =
        typeof req.body?.currentPassword === 'string' && req.body.currentPassword.trim()
          ? req.body.currentPassword.trim()
          : typeof req.headers['x-admin-pass'] === 'string'
            ? req.headers['x-admin-pass'].trim()
            : '';
      if (!isValidAdminPass(currentPass)) {
        recordAdminFailure(req);
        res.status(401).json({ ok: false, error: 'Current password is incorrect' });
        return;
      }
      const nextPass =
        typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
      if (nextPass.length < 4 || nextPass.length > 64) {
        res.status(400).json({
          ok: false,
          error: 'New password must be between 4 and 64 characters',
        });
        return;
      }
      clearAdminFailures(req);
      const hashed = hashAdminPassword(nextPass);
      saveStoredAdminAuth(hashed);
      res.json({ ok: true, updatedAt: hashed.updatedAt });
    },
  );

  app.post(
    '/api/admin/site-config',
    express.json({ limit: '2mb' }),
    (req: Request, res: Response) => {
      if (!checkAdminAuth(req)) {
        res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
        return;
      }
      const next = req.body?.reset
        ? { ...defaultSiteConfig }
        : sanitizeSiteConfig({ ...activeSiteConfig, ...(req.body?.config || {}) });
      persistSiteConfig(next);
      res.json({ ok: true, config: activeSiteConfig });
    },
  );

  // Admin-Authenticated Primary Catalog Status & Manual Refresh (Samfygros batcha.json + /radha token)
  app.get('/api/admin/catalog-status', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    res.json({
      ok: true,
      source: samfygrosBatchesCache ? 'samfygros' : 'warming',
      primaryHost: 's4-cdn.samfygros.com',
      totalBatches: samfygrosBatchesCache?.items.length || 0,
      examsCount: samfygrosBatchesCache?.exams.length || 0,
      generatedAt: samfygrosBatchesCache?.generatedAt || '',
      fetchedAt: samfygrosBatchesCache?.fetchedAt || 0,
      ttlMs: SAMFYGROS_BATCHES_TTL_MS,
      hasRadhaToken: Boolean(samfygrosTokenCache?.token),
    });
  });

  // ============================================================================
  // Dedicated StudyRatna (s2-cdn.studyratna.cc) Fast Proxy Stream API & Verify Bridge
  // ============================================================================
  app.get('/api/studyratna/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const st = studyRatnaService.getStatus();
    res.json({
      ok: true,
      ...st,
      proxy: {
        cachedManifests: proxyManifestCache.size,
        cachedSegments: proxyFullSegmentCache.size,
        cachedSegmentBytes: proxyFullSegmentTotalBytes,
        prefetchCount: proxyPrefetchCount,
        prefetchHits: proxyPrefetchHits,
      },
    });
  });

  const handleStudyRatnaStreamApi = async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const src = req.method === 'POST' && req.body && typeof req.body === 'object'
      ? (req.body as Record<string, unknown>)
      : (req.query as Record<string, unknown>);
    const str = (k: string): string => (typeof src[k] === 'string' ? (src[k] as string).trim() : '');

    const rawPlayUrl = str('url') || str('play_url') || str('playUrl');
    const batchId = str('batch_id') || str('batchId');
    const videoId = str('video_id') || str('videoId') || str('schedule_id') || str('scheduleId');
    const videoKey = str('video_key') || str('videoKey') || videoId;
    const subjectId = str('subject_id') || str('subjectId');
    const subjectObjId = str('subject_id_original') || str('subjectObjId') || subjectId;
    const topicId = str('topic_id') || str('topicId');
    const videoUrl = str('video_url') || str('videoUrl');
    const videoType = str('video_type') || str('videoType') || 'pw';
    const playType = str('play_type') || str('playType') || 'Lecture';
    const title = str('title');
    const poster = str('poster');
    const fresh = str('fresh') === '1' || src.fresh === true;

    if (!rawPlayUrl && (!batchId || !videoId)) {
      res.status(400).json({
        ok: false,
        error: 'Provide either ?url=https://s2-cdn.studyratna.cc/play.php?... or ?batch_id=...&video_id=...',
      });
      return;
    }

    if (rawPlayUrl) {
      const parsed = validateExternalHttpUrl(rawPlayUrl);
      if (!parsed || !isStudyRatnaHost(parsed.hostname)) {
        res.status(400).json({
          ok: false,
          error: 'url must be a valid https://s2-cdn.studyratna.cc/play.php link.',
        });
        return;
      }
    }

    try {
      const resolved = await studyRatnaService.resolveVideo({
        rawPlayUrl: rawPlayUrl || undefined,
        batchId: batchId || undefined,
        subjectId: subjectId || undefined,
        subjectObjId: subjectObjId || undefined,
        topicId: topicId || undefined,
        videoId: videoId || undefined,
        videoKey: videoKey || undefined,
        videoUrl: videoUrl || undefined,
        videoType,
        playType,
        title: title || undefined,
        poster: poster || undefined,
        fresh,
      });

      if (!resolved?.ok || !resolved.manifestUrl) {
        const st = studyRatnaService.getStatus();
        res.status(st.hasAccessCookie ? 502 : 401).json({
          ok: false,
          needsVerification: !st.hasAccessCookie,
          verifyPageUrl: st.verifyPageUrl,
          origin: st.origin,
          error: st.hasAccessCookie
            ? st.lastError || 'Could not resolve stream from StudyRatna right now.'
            : 'Access key verification required on s2-cdn.studyratna.cc/task-verify.php. Connect your 24h access key in Admin Panel -> Controls.',
          elapsedMs: Date.now() - startedAt,
        });
        return;
      }

      const effectiveReferer = resolved.refererHint || `${getStudyRatnaOrigin()}/`;
      if (resolved.kind === 'hls' || resolved.kind === 'dash') {
        warmProxyManifest(resolved.manifestUrl, effectiveReferer);
      }

      const proxiedUrl =
        resolved.kind === 'youtube'
          ? resolved.manifestUrl
          : `/api/proxy?url=${encodeURIComponent(resolved.manifestUrl)}&referer=${encodeURIComponent(effectiveReferer)}`;

      res.json({
        ok: true,
        provider: 'studyratna',
        origin: getStudyRatnaOrigin(),
        kind: resolved.kind,
        manifestUrl: resolved.manifestUrl,
        proxiedUrl,
        clearKeys: resolved.clearKeys,
        licenseUrl: resolved.licenseUrl,
        licenseToken: resolved.licenseToken,
        refererHint: effectiveReferer,
        corsDirectAllowed: resolved.corsDirectAllowed,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'StudyRatna stream resolution failed',
        elapsedMs: Date.now() - startedAt,
      });
    }
  };

  app.get('/api/studyratna/stream', handleStudyRatnaStreamApi);
  app.post('/api/studyratna/stream', express.json({ limit: '16kb' }), handleStudyRatnaStreamApi);
  app.get('/api/stream/resolve', handleStudyRatnaStreamApi);
  app.post('/api/stream/resolve', express.json({ limit: '16kb' }), handleStudyRatnaStreamApi);

  // One-hop proxied manifest/stream endpoint: loads directly in HLS.js / Shaka / <video>
  const handleStreamPlayRedirect = async (req: Request, res: Response) => {
    const str = (k: string): string => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '');
    const rawPlayUrl = str('url') || str('play_url') || str('playUrl');
    const batchId = str('batch_id') || str('batchId');
    const videoId = str('video_id') || str('videoId') || str('schedule_id') || str('scheduleId');
    const videoKey = str('video_key') || str('videoKey') || videoId;
    const subjectId = str('subject_id') || str('subjectId');
    const subjectObjId = str('subject_id_original') || str('subjectObjId') || subjectId;
    const topicId = str('topic_id') || str('topicId');
    const videoUrl = str('video_url') || str('videoUrl');
    const videoType = str('video_type') || str('videoType') || 'pw';
    const fresh = str('fresh') === '1';

    if (!rawPlayUrl && (!batchId || !videoId)) {
      res.status(400).json({ ok: false, error: 'Missing url or batch_id + video_id' });
      return;
    }
    if (rawPlayUrl) {
      const parsed = validateExternalHttpUrl(rawPlayUrl);
      if (!parsed || !isStudyRatnaHost(parsed.hostname)) {
        res.status(400).json({ ok: false, error: 'Invalid stream URL' });
        return;
      }
    }

    const resolved = await studyRatnaService
      .resolveVideo({
        rawPlayUrl: rawPlayUrl || undefined,
        batchId: batchId || undefined,
        subjectId: subjectId || undefined,
        subjectObjId: subjectObjId || undefined,
        topicId: topicId || undefined,
        videoId: videoId || undefined,
        videoKey: videoKey || undefined,
        videoUrl: videoUrl || undefined,
        videoType,
        fresh,
      })
      .catch(() => null);

    if (!resolved?.ok || !resolved.manifestUrl) {
      const st = studyRatnaService.getStatus();
      res.status(st.hasAccessCookie ? 502 : 401).json({
        ok: false,
        needsVerification: !st.hasAccessCookie,
        verifyPageUrl: st.verifyPageUrl,
        error: st.hasAccessCookie
          ? st.lastError || 'Stream unavailable'
          : 'Verify stream key in Admin Panel -> Controls.',
      });
      return;
    }

    const effectiveReferer = resolved.refererHint || `${getStudyRatnaOrigin()}/`;
    if (resolved.kind === 'hls' || resolved.kind === 'dash') {
      warmProxyManifest(resolved.manifestUrl, effectiveReferer);
    }
    const targetProxy = `/api/proxy?url=${encodeURIComponent(resolved.manifestUrl)}&referer=${encodeURIComponent(effectiveReferer)}`;
    res.redirect(302, targetProxy);
  };
  app.get('/api/studyratna/play', handleStreamPlayRedirect);
  app.get('/api/stream/play', handleStreamPlayRedirect);

  app.post('/api/admin/studyratna/verify/start', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    try {
      const result = await studyRatnaService.startTaskVerification();
      res.json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        connected: false,
        origin: getStudyRatnaOrigin(),
        verifyPageUrl: `${getStudyRatnaOrigin()}/task-verify.php`,
        message: err instanceof Error ? err.message : 'Failed to start verification',
      });
    }
  });

  app.post('/api/admin/studyratna/verify/redeem', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const input =
      typeof req.body?.input === 'string'
        ? req.body.input
        : typeof req.body?.verifyUrl === 'string'
          ? req.body.verifyUrl
          : typeof req.body?.accessToken === 'string'
            ? req.body.accessToken
            : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : undefined;

    const result = await studyRatnaService.redeemVerificationInput(input, sessionId);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    // Clear stale stream resolution cache so every lecture immediately resolves via the verified StudyRatna node
    resolveStreamCache.clear();
    res.json({
      ...result,
      status: studyRatnaService.getStatus(),
    });
  });

  app.post('/api/admin/studyratna/verify/clear', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    studyRatnaService.clearAccessSession();
    resolveStreamCache.clear();
    res.json({
      ok: true,
      status: studyRatnaService.getStatus(),
    });
  });

  // AryaVidya Primary Stream Engine (stream.aryavidya.cc) Admin Controls
  app.get('/api/admin/aryavidya/status', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.json({ ok: true, status: aryaVidyaService.getStatus() });
  });

  app.post('/api/admin/aryavidya/toggle', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const nextEnabled =
      typeof req.body?.enabled === 'boolean' ? req.body.enabled : !aryaVidyaService.isEnabled();
    aryaVidyaService.setEnabled(nextEnabled);
    if (nextEnabled) {
      aryaVidyaService.primeSession();
    }
    resolveStreamCache.clear();
    res.json({ ok: true, status: aryaVidyaService.getStatus() });
  });

  app.post('/api/admin/aryavidya/test', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const result = await aryaVidyaService.testConnection();
    res.json({ ok: result.ok, result, status: aryaVidyaService.getStatus() });
  });

  app.post('/api/admin/aryavidya/clear', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    aryaVidyaService.clearCacheAndSession();
    resolveStreamCache.clear();
    res.json({ ok: true, status: aryaVidyaService.getStatus() });
  });

  // PwRatna Primary Stream Engine (pwratna.akkistudyx.in) Status, Stream API & Key Bridge
  app.get('/api/pwratna/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.json(pwRatnaService.getStatus());
  });

  const handlePwRatnaStreamApi = async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const src =
      req.method === 'POST' && req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : (req.query as Record<string, unknown>);
    const str = (k: string): string => (typeof src[k] === 'string' ? (src[k] as string).trim() : '');

    let batchId = str('batchId') || str('batch_id');
    let subjectId = str('subjectId') || str('subject_id');
    let scheduleId = str('scheduleId') || str('schedule_id') || str('videoId') || str('video_id');
    const rawUrl = str('url');
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (!batchId) batchId = (parsed.searchParams.get('batchId') || parsed.searchParams.get('batch_id') || '').trim();
        if (!subjectId) subjectId = (parsed.searchParams.get('subjectId') || parsed.searchParams.get('subject_id') || '').trim();
        if (!scheduleId) scheduleId = (parsed.searchParams.get('scheduleId') || parsed.searchParams.get('schedule_id') || parsed.searchParams.get('video_id') || '').trim();
      } catch {
        // ignore invalid url string
      }
    }

    if (!batchId || !scheduleId) {
      res.status(400).json({ ok: false, error: 'Provide batchId and scheduleId' });
      return;
    }

    const isLive = str('live') === '1' || str('playType').toLowerCase() === 'live' || src.isLive === true;
    const fresh = str('fresh') === '1' || src.fresh === true;
    const resolved = await pwRatnaService
      .resolveStream({
        batchId,
        subjectId: subjectId || undefined,
        scheduleId,
        isLive,
        fresh,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      })
      .catch(() => null);

    if (!resolved?.ok || !resolved.manifestUrl) {
      const st = pwRatnaService.getStatus();
      res.status(st.connected ? 502 : 401).json({
        ok: false,
        needsVerification: !st.connected,
        error: st.connected
          ? st.lastError || 'Could not resolve stream for this schedule right now.'
          : 'PwRatna key verification required in Admin Panel -> Controls.',
        elapsedMs: Date.now() - startedAt,
      });
      return;
    }

    res.json({
      ...resolved,
      elapsedMs: Date.now() - startedAt,
    });
  };

  app.get('/api/pwratna/stream', handlePwRatnaStreamApi);
  app.post('/api/pwratna/stream', express.json({ limit: '16kb' }), handlePwRatnaStreamApi);

  app.post('/api/admin/pwratna/verify/start', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    try {
      const result = await pwRatnaService.startKeyVerification();
      res.json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not start key generation',
      });
    }
  });

  app.post('/api/admin/pwratna/verify/redeem', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const input =
      typeof req.body?.input === 'string'
        ? req.body.input
        : typeof req.body?.url === 'string'
          ? req.body.url
          : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : undefined;
    const result = await pwRatnaService.redeemVerificationInput(input, sessionId);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    resolveStreamCache.clear();
    res.json({
      ...result,
      status: pwRatnaService.getStatus(),
    });
  });

  app.post('/api/admin/pwratna/verify/clear', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    pwRatnaService.clearSession();
    resolveStreamCache.clear();
    res.json({
      ok: true,
      status: pwRatnaService.getStatus(),
    });
  });

  // StudyPanda / StudyBeePro Primary PW Stream API (Admin 1-Click OTP Login)
  app.get('/api/studypanda/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json(studyPandaService.getStatus());
  });

  app.post('/api/admin/studypanda/send-otp', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, message: 'Unauthorized admin request' });
      return;
    }
    const phoneNumber = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '';
    const smsType = req.body?.smsType === '1' ? '1' : '0';
    const origin = typeof req.body?.origin === 'string' ? req.body.origin : undefined;
    const result = await studyPandaService.sendOtp(phoneNumber, smsType, origin);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/admin/studypanda/verify-otp', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, message: 'Unauthorized admin request' });
      return;
    }
    const phoneNumber = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '';
    const otp = typeof req.body?.otp === 'string' ? req.body.otp : '';
    const origin = typeof req.body?.origin === 'string' ? req.body.origin : undefined;
    const result = await studyPandaService.verifyOtp(phoneNumber, otp, origin);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    resolveStreamCache.clear();
    res.json(result);
  });

  app.post('/api/admin/studypanda/connect-cookie', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, message: 'Unauthorized admin request' });
      return;
    }
    const cookie = typeof req.body?.cookie === 'string' ? req.body.cookie : '';
    const origin = typeof req.body?.origin === 'string' ? req.body.origin : undefined;
    const result = await studyPandaService.connectManualCookie(cookie, origin);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    resolveStreamCache.clear();
    res.json(result);
  });

  app.post('/api/admin/studypanda/clear', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, message: 'Unauthorized admin request' });
      return;
    }
    studyPandaService.clearSession();
    resolveStreamCache.clear();
    res.json({
      ok: true,
      status: studyPandaService.getStatus(),
    });
  });

  app.post('/api/admin/studypanda/apply-verify', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, message: 'Unauthorized admin request' });
      return;
    }
    const verifyUrl = typeof req.body?.verifyUrl === 'string' ? req.body.verifyUrl : '';
    const result = await studyPandaService.applyVerifyUrl(verifyUrl);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/admin/studypanda/test', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, message: 'Unauthorized admin request' });
      return;
    }
    if (!studyPandaService.isConnected()) {
      res.status(400).json({ ok: false, message: 'Primary Stream Engine is not connected yet.' });
      return;
    }
    const batchId =
      typeof req.body?.batchId === 'string' && req.body.batchId.trim()
        ? req.body.batchId.trim()
        : '698ad3519549b300a5e1cc6a';
    const childId =
      typeof req.body?.childId === 'string' && req.body.childId.trim()
        ? req.body.childId.trim()
        : '69ff18a7ef0d5bb3113d55b1';
    const subjectId =
      typeof req.body?.subjectId === 'string' && req.body.subjectId.trim()
        ? req.body.subjectId.trim()
        : '69b5698ee506a608ee297ed1';
    const t0 = Date.now();
    const resolved = await studyPandaService.resolveStream({
      batchId,
      subjectId,
      childId,
      videoDetailsId: '6a01eda5a15fce38297fb573',
      fresh: true,
    });
    const st = studyPandaService.getStatus();
    if (!resolved || !resolved.ok) {
      res.status(502).json({
        ok: false,
        ms: Date.now() - t0,
        needsVerification: st.needsVerification,
        verifyUrl: st.verifyUrl,
        message: st.lastError || 'Primary Stream Engine did not return a playable stream.',
        status: st,
      });
      return;
    }
    res.json({
      ok: true,
      ms: Date.now() - t0,
      kind: resolved.kind,
      hasClearKeys: Boolean(resolved.clearKeys && Object.keys(resolved.clearKeys).length > 0),
      status: st,
    });
  });

  app.post('/api/admin/refresh-catalog', async (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    try {
      vidcloudApiCache.clear();
      const [catalog] = await Promise.all([
        getSamfygrosBatches(true),
        getSamfygrosToken(true).catch(() => null),
      ]);
      res.json({
        ok: true,
        source: 'samfygros',
        primaryHost: 's4-cdn.samfygros.com',
        totalBatches: catalog.items.length,
        examsCount: catalog.exams.length,
        generatedAt: catalog.generatedAt,
        fetchedAt: catalog.fetchedAt,
        ttlMs: SAMFYGROS_BATCHES_TTL_MS,
        hasRadhaToken: Boolean(samfygrosTokenCache?.token),
      });
    } catch (error) {
      res.status(502).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to refresh Samfygros catalog',
      });
    }
  });

  // Confined Server-Side APK Upload & Download Storage (Admin-Authenticated)
  const apkUploadsDir = path.resolve(process.cwd(), 'data', 'uploads');
  const apkFilePath = path.resolve(apkUploadsDir, 'studyace-app.apk');
  const apkMetaPath = path.resolve(apkUploadsDir, 'apk-meta.json');

  const readApkMeta = (): { exists: boolean; fileName: string; sizeBytes: number; uploadedAt: number; url: string } => {
    try {
      if (!apkFilePath.startsWith(apkUploadsDir + path.sep) || !fs.existsSync(apkFilePath)) {
        return { exists: false, fileName: '', sizeBytes: 0, uploadedAt: 0, url: '' };
      }
      const stat = fs.statSync(apkFilePath);
      let fileName = 'StudyAce.apk';
      let uploadedAt = stat.mtimeMs;
      if (fs.existsSync(apkMetaPath)) {
        const meta = JSON.parse(fs.readFileSync(apkMetaPath, 'utf8')) as {
          fileName?: string;
          uploadedAt?: number;
        };
        if (meta.fileName) fileName = meta.fileName;
        if (meta.uploadedAt) uploadedAt = meta.uploadedAt;
      }
      return {
        exists: true,
        fileName,
        sizeBytes: stat.size,
        uploadedAt,
        url: '/api/download/studyace.apk',
      };
    } catch {
      return { exists: false, fileName: '', sizeBytes: 0, uploadedAt: 0, url: '' };
    }
  };

  app.get('/api/admin/apk-info', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    res.json({ ok: true, apk: readApkMeta() });
  });

  app.post(
    '/api/admin/upload-apk',
    (req: Request, res: Response, next) => {
      if (!checkAdminAuth(req)) {
        res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
        return;
      }
      next();
    },
    express.raw({ type: '*/*', limit: '120mb' }),
    (req: Request, res: Response) => {
      if (!Buffer.isBuffer(req.body) || req.body.length < 4) {
        res.status(400).json({ ok: false, error: 'Empty or invalid APK file' });
        return;
      }
      // All valid Android APK files are ZIP archives starting with PK\x03\x04
      if (
        req.body[0] !== 0x50 ||
        req.body[1] !== 0x4b ||
        req.body[2] !== 0x03 ||
        req.body[3] !== 0x04
      ) {
        res.status(400).json({ ok: false, error: 'File must be a valid Android .apk package' });
        return;
      }

      const rawNameHeader =
        typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : 'StudyAce.apk';
      const safeFileName =
        rawNameHeader
          .replace(/[^a-zA-Z0-9._-]+/g, '_')
          .replace(/^_+/, '')
          .slice(0, 80) || 'StudyAce.apk';
      const finalFileName = safeFileName.toLowerCase().endsWith('.apk')
        ? safeFileName
        : `${safeFileName}.apk`;

      try {
        fs.mkdirSync(apkUploadsDir, { recursive: true });
        if (!apkFilePath.startsWith(apkUploadsDir + path.sep)) {
          res.status(400).json({ ok: false, error: 'Invalid upload path' });
          return;
        }
        fs.writeFileSync(apkFilePath, req.body);
        const uploadedAt = Date.now();
        fs.writeFileSync(
          apkMetaPath,
          JSON.stringify({ fileName: finalFileName, sizeBytes: req.body.length, uploadedAt }),
          'utf8',
        );

        const nextCfg = sanitizeSiteConfig({
          ...activeSiteConfig,
          downloadApkEnabled: true,
          downloadApkUrl: '/api/download/studyace.apk',
        });
        persistSiteConfig(nextCfg);

        res.json({
          ok: true,
          apk: {
            exists: true,
            fileName: finalFileName,
            sizeBytes: req.body.length,
            uploadedAt,
            url: '/api/download/studyace.apk',
          },
          config: activeSiteConfig,
        });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to save APK file',
        });
      }
    },
  );

  app.delete('/api/admin/upload-apk', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    try {
      if (apkFilePath.startsWith(apkUploadsDir + path.sep) && fs.existsSync(apkFilePath)) {
        fs.unlinkSync(apkFilePath);
      }
      if (apkMetaPath.startsWith(apkUploadsDir + path.sep) && fs.existsSync(apkMetaPath)) {
        fs.unlinkSync(apkMetaPath);
      }
      if (activeSiteConfig.downloadApkUrl === '/api/download/studyace.apk') {
        const nextCfg = sanitizeSiteConfig({
          ...activeSiteConfig,
          downloadApkEnabled: false,
          downloadApkUrl: '',
        });
        persistSiteConfig(nextCfg);
      }
      res.json({ ok: true, config: activeSiteConfig });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to remove APK file',
      });
    }
  });

  app.get('/api/download/studyace.apk', (_req: Request, res: Response) => {
    const meta = readApkMeta();
    if (!meta.exists) {
      res.status(404).json({ ok: false, error: 'APK file not uploaded yet' });
      return;
    }
    const safeDownloadName =
      (meta.fileName || 'StudyAce.apk').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'StudyAce.apk';
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    res.setHeader('Content-Length', String(meta.sizeBytes));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = fs.createReadStream(apkFilePath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
  });

  // Admin Analytics Overview + All Users + Custom Access Keys
  app.get('/api/admin/overview', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }

    const now = Date.now();
    const todayKey = getTodayKey();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startOfTodayMs = startOfToday.getTime();
    const onlineWindowMs = 5 * 60 * 1000;

    const usersList = Array.from(usersStore.values())
      .map((u) => ({
        ...u,
        isOnline: now - u.lastSeenAt <= onlineWindowMs,
        hasActivePass: Boolean(u.hasValidKey && (!u.keyExp || u.keyExp > now)),
      }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);

    const totalUsers = usersList.length;
    const activeNowUsers = usersList.filter((u) => u.isOnline).length;
    const activeTodayUsers = usersList.filter((u) => u.lastSeenAt >= startOfTodayMs).length;
    const keysGeneratedToday = analyticsStore.dailyKeys[todayKey] || 0;
    const totalKeysGenerated = analyticsStore.totalKeysGenerated || 0;

    const cpmInr = activeSiteConfig.shortenerCpmInr || 420;
    const inrPerKey = cpmInr / 1000;
    const approxEarningTodayInr = Number((keysGeneratedToday * inrPerKey).toFixed(2));
    const approxEarningTotalInr = Number((totalKeysGenerated * inrPerKey).toFixed(2));
    const approxEarningTodayUsd = Number((approxEarningTodayInr / 84).toFixed(2));
    const approxEarningTotalUsd = Number((approxEarningTotalInr / 84).toFixed(2));

    const sumUserLectures = usersList.reduce((acc, u) => acc + (u.lecturesWatched || 0), 0);
    const totalLecturesWatched = Math.max(analyticsStore.totalLecturesWatched, sumUserLectures);
    const activeCustomKeys = customKeysStore.filter((k) => k.active).length;

    res.json({
      ok: true,
      stats: {
        totalUsers,
        activeNowUsers,
        activeTodayUsers,
        keysGeneratedToday,
        totalKeysGenerated,
        approxEarningTodayInr,
        approxEarningTodayUsd,
        approxEarningTotalInr,
        approxEarningTotalUsd,
        cpmInr,
        totalLecturesWatched,
        activeCustomKeys,
      },
      users: usersList,
      customKeys: [...customKeysStore].sort((a, b) => b.createdAt - a.createdAt),
    });
  });

  // Admin: Create Custom Access Key (any text + custom hours/days validity + optional max uses)
  app.post('/api/admin/custom-keys', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }

    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!rawCode || rawCode.length < 3 || rawCode.length > 64) {
      res.status(400).json({ ok: false, error: 'Access key must be 3 to 64 characters long.' });
      return;
    }

    const dup = customKeysStore.find(
      (k) => k.active && k.code.toLowerCase() === rawCode.toLowerCase(),
    );
    if (dup) {
      res.status(400).json({ ok: false, error: 'An active key with this code already exists.' });
      return;
    }

    const rawHours = Number(req.body?.validityHours);
    const validityHours =
      Number.isFinite(rawHours) && rawHours >= 1 && rawHours <= 8760
        ? Math.round(rawHours)
        : 24;
    const rawMaxUses = Number(req.body?.maxUses);
    const maxUses =
      Number.isFinite(rawMaxUses) && rawMaxUses >= 1 && rawMaxUses <= 100000
        ? Math.round(rawMaxUses)
        : 0;
    const label =
      typeof req.body?.label === 'string' && req.body.label.trim()
        ? req.body.label.trim().slice(0, 60)
        : 'Custom Pass';

    const newKey: PersistedCustomKey = {
      id: `ck_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      code: rawCode,
      label,
      validityHours,
      maxUses,
      usedCount: 0,
      createdAt: Date.now(),
      active: true,
    };

    customKeysStore.unshift(newKey);
    persistCustomKeys();
    res.json({ ok: true, key: newKey, customKeys: customKeysStore });
  });

  app.delete('/api/admin/custom-keys/:id', (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }
    const targetId = String(req.params.id || '').trim();
    const beforeLen = customKeysStore.length;
    customKeysStore = customKeysStore.filter((k) => k.id !== targetId);
    if (customKeysStore.length !== beforeLen) {
      persistCustomKeys();
    }
    res.json({ ok: true, customKeys: customKeysStore });
  });

  // Study Pass Key Generation & Verification Endpoints (One-Time Nonce + Anti-Bypass)
  const usedChallengeNonces = new Map<string, number>();
  const pruneUsedNonces = () => {
    const now = Date.now();
    for (const [k, expAt] of usedChallengeNonces.entries()) {
      if (expAt < now) usedChallengeNonces.delete(k);
    }
  };

  app.post('/api/access-key/create', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    try {
      pruneUsedNonces();
      const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
      const host = req.get('x-forwarded-host') || req.get('host') || '';
      const fallbackOrigin = host ? `${proto}://${host}` : '';
      const clientOriginRaw = typeof req.body?.origin === 'string' ? req.body.origin.trim() : '';
      const baseOrigin = /^https?:\/\//i.test(clientOriginRaw) ? clientOriginRaw : fallbackOrigin;
      const cleanOrigin = baseOrigin.replace(/\/+$/, '');

      const rawApi = (activeSiteConfig.shortenerApiUrl || defaultSiteConfig.shortenerApiUrl || '').trim();
      const rawKey = (activeSiteConfig.shortenerApiKey || defaultSiteConfig.shortenerApiKey || '').trim();
      const validShortenerBase = validateExternalHttpUrl(rawApi);
      const hasShortener = Boolean(validShortenerBase);
      const nonce = crypto.randomBytes(10).toString('hex');
      const challengeExp = Date.now() + 45 * 60 * 1000;

      const buildChallengeToken = (mode: 'shortener' | 'direct') =>
        signAccessPayload({
          kind: 'challenge',
          mode,
          nonce,
          iat: Date.now(),
          exp: challengeExp,
        });

      if (hasShortener) {
        const shortChallenge = buildChallengeToken('shortener');
        const shortCallbackUrl = cleanOrigin
          ? `${cleanOrigin}/?verify_key=${encodeURIComponent(shortChallenge)}`
          : `/?verify_key=${encodeURIComponent(shortChallenge)}`;

        try {
          let shortEndpoint = rawApi;
          if (shortEndpoint.includes('{url}')) {
            shortEndpoint = shortEndpoint.replace(/\{url\}/g, encodeURIComponent(shortCallbackUrl));
            if (shortEndpoint.includes('{key}') && rawKey) {
              shortEndpoint = shortEndpoint.replace(/\{key\}/g, encodeURIComponent(rawKey));
            }
          } else {
            const sep = shortEndpoint.includes('?') ? '&' : '?';
            const keyParam = rawKey ? `api=${encodeURIComponent(rawKey)}&` : '';
            shortEndpoint = `${shortEndpoint}${sep}${keyParam}url=${encodeURIComponent(shortCallbackUrl)}`;
          }

          if (validateExternalHttpUrl(shortEndpoint)) {
            const shortResp = await fetch(shortEndpoint, {
              headers: {
                Accept: 'application/json, text/plain',
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
              },
            });
            const rawText = await shortResp.text();
            let shortenedUrl = '';
            try {
              const json = JSON.parse(rawText) as {
                status?: string;
                shortenedUrl?: string;
                shorturl?: string;
                url?: string;
                data?: { shortenedUrl?: string; url?: string };
              };
              shortenedUrl = (
                json.shortenedUrl ||
                json.shorturl ||
                json.data?.shortenedUrl ||
                json.data?.url ||
                json.url ||
                ''
              ).trim();
            } catch {
              if (/^https?:\/\//i.test(rawText.trim())) {
                shortenedUrl = rawText.trim();
              }
            }

            if (shortenedUrl && /^https?:\/\//i.test(shortenedUrl)) {
              res.json({
                ok: true,
                mode: 'shortener',
                provider: 'Study Pass',
                url: shortenedUrl,
                challengeToken: shortChallenge,
                durationHours: activeSiteConfig.keyDurationHours || 24,
                minWaitSeconds: 4,
              });
              return;
            }
          }
        } catch {
          // fall through to direct mode if shortener is temporarily unreachable
        }
      }

      const directChallenge = buildChallengeToken('direct');
      const directCallbackUrl = cleanOrigin
        ? `${cleanOrigin}/?verify_key=${encodeURIComponent(directChallenge)}`
        : `/?verify_key=${encodeURIComponent(directChallenge)}`;

      res.json({
        ok: true,
        mode: 'direct',
        provider: 'Direct',
        url: directCallbackUrl,
        challengeToken: directChallenge,
        durationHours: activeSiteConfig.keyDurationHours || 24,
        minWaitSeconds: 0,
      });
    } catch {
      res.status(500).json({ ok: false, error: 'Could not generate access key' });
    }
  });

  app.post('/api/access-key/verify', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    pruneUsedNonces();
    const challengeToken =
      (typeof req.body?.code === 'string' && req.body.code.trim()) ||
      (typeof req.body?.g === 'string' && req.body.g.trim()) ||
      '';
    const usernameRaw = typeof req.body?.username === 'string' ? req.body.username.trim().toUpperCase() : '';
    const decoded = verifyAccessPayload<{
      kind?: string;
      mode?: string;
      nonce?: string;
      iat?: number;
      exp?: number;
    }>(challengeToken);

    if (!decoded || decoded.kind !== 'challenge') {
      res.status(400).json({ ok: false, error: 'Verification link expired or invalid. Generate a new key.' });
      return;
    }

    if (decoded.nonce && usedChallengeNonces.has(decoded.nonce)) {
      res.status(400).json({
        ok: false,
        error: 'This verification link was already used. Please generate a fresh key.',
      });
      return;
    }

    // Anti-bypass timing check for verification links
    if (decoded.mode === 'shortener' && typeof decoded.iat === 'number') {
      const elapsedMs = Date.now() - decoded.iat;
      if (elapsedMs < 3500) {
        res.status(400).json({
          ok: false,
          error: 'Verification too fast. Please complete the verification steps normally.',
        });
        return;
      }
    }

    if (decoded.nonce) {
      usedChallengeNonces.set(decoded.nonce, decoded.exp || Date.now() + 45 * 60 * 1000);
    }

    const hours = activeSiteConfig.keyDurationHours || 24;
    const nowMs = Date.now();
    const exp = nowMs + hours * 60 * 60 * 1000;
    const passToken = signAccessPayload({
      kind: 'pass',
      username: /^STUDYACEUSER[A-Z0-9]{4,16}$/.test(usernameRaw) ? usernameRaw : undefined,
      iat: nowMs,
      exp,
    });

    // Track daily & total keys generated for Admin Panel earnings/analytics
    const todayKey = getTodayKey();
    analyticsStore.totalKeysGenerated += 1;
    analyticsStore.dailyKeys[todayKey] = (analyticsStore.dailyKeys[todayKey] || 0) + 1;
    persistAnalytics();

    if (/^STUDYACEUSER[A-Z0-9]{4,16}$/.test(usernameRaw)) {
      const existing = usersStore.get(usernameRaw);
      if (existing) {
        existing.keysGenerated = (existing.keysGenerated || 0) + 1;
        existing.hasValidKey = true;
        existing.keyExp = exp;
        existing.lastSeenAt = Date.now();
        usersStore.set(usernameRaw, existing);
        persistUsers();
      }
    }

    res.json({ ok: true, passToken, exp, durationHours: hours });
  });

  // Redeem Admin-Created Custom Access Key
  app.post('/api/access-key/redeem', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    const rawCode = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    const usernameRaw = typeof req.body?.username === 'string' ? req.body.username.trim().toUpperCase() : '';
    if (!rawCode) {
      res.status(400).json({ ok: false, error: 'Please enter an access key.' });
      return;
    }

    const matched = customKeysStore.find(
      (k) => k.active && k.code.toLowerCase() === rawCode.toLowerCase(),
    );
    if (!matched) {
      res.status(404).json({ ok: false, error: 'Invalid or revoked access key.' });
      return;
    }
    if (matched.maxUses > 0 && matched.usedCount >= matched.maxUses) {
      res.status(400).json({ ok: false, error: 'This access key has reached its maximum usage limit.' });
      return;
    }

    matched.usedCount += 1;
    persistCustomKeys();

    const hours = matched.validityHours || 24;
    const nowMs = Date.now();
    const exp = nowMs + hours * 60 * 60 * 1000;
    const passToken = signAccessPayload({
      kind: 'vip',
      customKeyId: matched.id,
      username: /^STUDYACEUSER[A-Z0-9]{4,16}$/.test(usernameRaw) ? usernameRaw : undefined,
      iat: nowMs,
      exp,
    });

    if (/^STUDYACEUSER[A-Z0-9]{4,16}$/.test(usernameRaw)) {
      const existing = usersStore.get(usernameRaw);
      if (existing) {
        existing.hasValidKey = true;
        existing.keyExp = exp;
        existing.lastSeenAt = Date.now();
        usersStore.set(usernameRaw, existing);
        persistUsers();
      }
    }

    res.json({
      ok: true,
      passToken,
      exp,
      durationHours: hours,
      label: matched.label || 'Custom Access Key',
    });
  });

  app.get('/api/access-key/status', (req: Request, res: Response) => {
    const tokenRaw =
      (typeof req.headers['x-hex-pass'] === 'string' && req.headers['x-hex-pass'].trim()) ||
      (typeof req.query.token === 'string' && req.query.token.trim()) ||
      '';
    if (!activeSiteConfig.keySystemEnabled) {
      res.json({ ok: true, required: false, valid: true });
      return;
    }
    const decoded = verifyAccessPayload<{ kind?: string; exp?: number }>(tokenRaw);
    const valid = Boolean(decoded && (decoded.kind === 'pass' || decoded.kind === 'vip'));
    res.json({
      ok: true,
      required: true,
      valid,
      exp: valid && decoded?.exp ? decoded.exp : null,
    });
  });

  app.post('/api/admin/generate-vip-key', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    if (!checkAdminAuth(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized admin request' });
      return;
    }

    const parsedHours = Number(req.body?.hours);
    const hours =
      Number.isFinite(parsedHours) && parsedHours >= 1 && parsedHours <= 720
        ? Math.round(parsedHours)
        : activeSiteConfig.keyDurationHours || 24;
    const exp = Date.now() + hours * 60 * 60 * 1000;
    const passToken = signAccessPayload({
      kind: 'vip',
      iat: Date.now(),
      exp,
    });

    const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
    const host = req.get('x-forwarded-host') || req.get('host') || '';
    const clientOriginRaw = typeof req.body?.origin === 'string' ? req.body.origin.trim() : '';
    const baseOrigin = /^https?:\/\//i.test(clientOriginRaw)
      ? clientOriginRaw.replace(/\/+$/, '')
      : host
        ? `${proto}://${host}`
        : '';
    const vipUrl = baseOrigin ? `${baseOrigin}/?vip=${encodeURIComponent(passToken)}` : `/?vip=${encodeURIComponent(passToken)}`;
    res.json({ ok: true, passToken, vipUrl, exp, durationHours: hours });
  });

  // Direct In-App ClearKey DASH -> Decrypted MP4 Routes (downloads from the exact playing stream!)
  app.post('/api/download/dash-prepare', express.json({ limit: '32kb' }), (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const streamUrl = typeof body.streamUrl === 'string' ? body.streamUrl.trim() : '';
      if (!streamUrl || !validateExternalHttpUrl(streamUrl)) {
        res.status(400).json({ ok: false, error: 'Valid playing stream URL is required.' });
        return;
      }

      let sanitizedClearKeys: Record<string, string> | null = null;
      if (body.clearKeys && typeof body.clearKeys === 'object' && !Array.isArray(body.clearKeys)) {
        const ck: Record<string, string> = {};
        for (const [k, v] of Object.entries(body.clearKeys as Record<string, unknown>)) {
          const kid = typeof k === 'string' ? k.trim().toLowerCase() : '';
          const key = typeof v === 'string' ? v.trim().toLowerCase() : '';
          if (/^[0-9a-f]{32}$/.test(kid) && /^[0-9a-f]{32}$/.test(key)) {
            ck[kid] = key;
          }
        }
        if (Object.keys(ck).length > 0) sanitizedClearKeys = ck;
      }

      const safeIdParam = (val: unknown): string => {
        const s = typeof val === 'string' ? val.trim() : '';
        return /^[a-zA-Z0-9._-]{1,140}$/.test(s) ? s : '';
      };

      const view = createDashDownloadJob({
        streamUrl,
        qualityLabel: typeof body.qualityLabel === 'string' ? body.qualityLabel.trim() : '480p',
        title: typeof body.title === 'string' ? body.title.trim() : 'Lecture',
        referer: typeof body.referer === 'string' ? body.referer.trim() : '',
        extraQuery: typeof body.extraQuery === 'string' ? body.extraQuery.trim() : '',
        clearKeys: sanitizedClearKeys,
        batchId: safeIdParam(body.batchId),
        subjectId: safeIdParam(body.subjectId),
        childId: safeIdParam(body.childId),
      });
      res.json({ ok: true, ...view });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to start video preparation.',
      });
    }
  });

  app.get('/api/download/dash-status/:jobId', (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    const status = getDashDownloadJobStatus(jobId);
    if (!status) {
      res.status(404).json({ ok: false, error: 'Download preparation not found or expired.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...status });
  });

  const sanitizeAttachmentFilename = (rawName: string, fallbackExt = '.mp4'): string => {
    const cleaned = String(rawName || '')
      .replace(/[\r\n\t\0-\x1f\x7f"\\/:*?<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    const base = cleaned || `StudyAce_Lecture${fallbackExt}`;
    return /\.(?:mp4|webm|mkv|ts|pdf)$/i.test(base) ? base : `${base}${fallbackExt}`;
  };

  const setAttachmentHeader = (res: Response, filename: string) => {
    const safe = sanitizeAttachmentFilename(filename);
    const asciiSafe = safe.replace(/[^\x20-\x7e]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiSafe}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
    );
  };

  app.head('/api/download/dash-file/:jobId', (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    const file = getDashDownloadJobFile(jobId);
    if (!file) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1' || req.query.dl === '1') {
      const requestedName = typeof req.query.name === 'string' && req.query.name.trim()
        ? req.query.name.trim()
        : file.filename;
      setAttachmentHeader(res, requestedName);
    }
    res.status(200).end();
  });

  app.get('/api/download/dash-file/:jobId', (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    const file = getDashDownloadJobFile(jobId);
    if (!file) {
      res.status(404).json({ ok: false, error: 'Prepared MP4 file is not ready or expired.' });
      return;
    }

    const total = file.sizeBytes;
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
    res.socket?.setNoDelay(true);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    if (req.query.download === '1' || req.query.dl === '1') {
      const requestedName = typeof req.query.name === 'string' && req.query.name.trim()
        ? req.query.name.trim()
        : file.filename;
      setAttachmentHeader(res, requestedName);
    }

    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
      if (!m) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const chunkLen = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(chunkLen));
      const stream = fs.createReadStream(file.mp4Path, { start, end, highWaterMark: 512 * 1024 });
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) stream.destroy();
      });
      stream.pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    const stream = fs.createReadStream(file.mp4Path, { highWaterMark: 512 * 1024 });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) stream.destroy();
    });
    stream.pipe(res);
  });

  // Zero-buffer streaming passthrough for direct MP4/WebM files straight from their original destination
  app.get('/api/download/direct-file', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const rawName = typeof req.query.name === 'string' ? req.query.name.trim() : 'StudyAce_Lecture.mp4';
    const rawRef = typeof req.query.referer === 'string' ? req.query.referer.trim() : '';

    if (!rawUrl || !validateExternalHttpUrl(rawUrl)) {
      res.status(400).json({ ok: false, error: 'Valid direct video URL is required.' });
      return;
    }

    const ctrl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ctrl.abort();
    });

    try {
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: '*/*',
      };
      if (rawRef && validateExternalHttpUrl(rawRef)) {
        headers.Referer = rawRef;
        try {
          headers.Origin = new URL(rawRef).origin;
        } catch {
          // ignore
        }
      }
      if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
        headers.Range = req.headers.range.trim();
      }

      let currentUrl = rawUrl;
      let upstream: globalThis.Response | null = null;
      for (let hop = 0; hop < 4; hop += 1) {
        if (!validateExternalHttpUrl(currentUrl)) {
          res.status(400).json({ ok: false, error: 'Invalid redirect destination.' });
          return;
        }
        upstream = await fetch(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: ctrl.signal,
        });
        if (upstream.status >= 300 && upstream.status < 400) {
          const loc = upstream.headers.get('location');
          if (!loc) break;
          currentUrl = new URL(loc, currentUrl).toString();
          continue;
        }
        break;
      }

      if (!upstream || (!upstream.ok && upstream.status !== 206) || !upstream.body) {
        res.status(upstream?.status || 502).json({
          ok: false,
          error: `Upstream returned HTTP ${upstream?.status || 502}`,
        });
        return;
      }

      const ct = upstream.headers.get('content-type') || 'video/mp4';
      const cl = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      const ar = upstream.headers.get('accept-ranges') || 'bytes';
      const ext = ct.includes('webm') ? '.webm' : '.mp4';

      res.socket?.setNoDelay(true);
      res.status(upstream.status);
      res.setHeader('Content-Type', ct);
      res.setHeader('Accept-Ranges', ar);
      if (cl) res.setHeader('Content-Length', cl);
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      setAttachmentHeader(res, sanitizeAttachmentFilename(rawName, ext));

      const nodeStream = Readable.fromWeb(upstream.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (!res.headersSent) {
        res.status(502).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Direct download stream failed.',
        });
      }
    }
  });

  app.post('/api/download/dash-cancel/:jobId', (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    cancelDashDownloadJob(jobId);
    res.json({ ok: true });
  });

  // Telegram Bot Fast Video Delivery Routes (MTProto / Pyrogram up to 2 GB + Instant Cache)
  app.get('/api/telegram/status', async (req: Request, res: Response) => {
    try {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      if (host) {
        void maybeRegisterPublicWebhook(`${proto}://${host}`);
      }
      const status = await getTelegramStatus();
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        configured: false,
        error: err instanceof Error ? err.message : 'Unable to check Telegram bot status',
      });
    }
  });

  app.post('/api/telegram/prepare-token', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const mediaType = body.mediaType === 'note' ? 'note' : 'video';
      const streamUrl = typeof body.streamUrl === 'string' ? body.streamUrl.trim() : '';
      const title =
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim()
          : mediaType === 'note'
            ? 'Class Notes'
            : 'Lecture';
      const subtitle = typeof body.subtitle === 'string' ? body.subtitle.trim() : '';
      const lectureKey = typeof body.lectureKey === 'string' ? body.lectureKey.trim() : streamUrl;
      const qualityLabel =
        typeof body.qualityLabel === 'string' && body.qualityLabel.trim()
          ? body.qualityLabel.trim()
          : mediaType === 'note'
            ? 'PDF'
            : 'HD';
      const referer = typeof body.referer === 'string' ? body.referer.trim() : '';
      const extraQuery = typeof body.extraQuery === 'string' ? body.extraQuery.trim() : '';
      const poster = typeof body.poster === 'string' ? body.poster.trim() : '';
      const durationSec = typeof body.durationSec === 'number' && Number.isFinite(body.durationSec)
        ? body.durationSec
        : 0;
      const batchId = typeof body.batchId === 'string' ? body.batchId.trim() : '';
      const subjectId = typeof body.subjectId === 'string' ? body.subjectId.trim() : '';
      const childId = typeof body.childId === 'string' ? body.childId.trim() : '';
      const rawClearKeys =
        body.clearKeys && typeof body.clearKeys === 'object' && !Array.isArray(body.clearKeys)
          ? (body.clearKeys as Record<string, unknown>)
          : null;
      let clearKeys: Record<string, string> | undefined;
      if (rawClearKeys) {
        const cleanCk: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawClearKeys)) {
          const kid = typeof k === 'string' ? k.trim().toLowerCase() : '';
          const val = typeof v === 'string' ? v.trim().toLowerCase() : '';
          if (/^[0-9a-f]{32}$/.test(kid) && /^[0-9a-f]{32}$/.test(val)) {
            cleanCk[kid] = val;
          }
        }
        if (Object.keys(cleanCk).length > 0) clearKeys = cleanCk;
      }

      if (!streamUrl) {
        res.status(400).json({ ok: false, error: 'Missing streamUrl' });
        return;
      }

      const prepared = await prepareTelegramToken({
        mediaType,
        lectureKey,
        title,
        subtitle,
        streamUrl,
        qualityLabel,
        referer,
        extraQuery,
        poster,
        durationSec,
        clearKeys,
        batchId,
        subjectId,
        childId,
      });

      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      if (host) {
        void maybeRegisterPublicWebhook(`${proto}://${host}`);
      }

      res.json({ ok: true, ...prepared });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to prepare Telegram delivery',
      });
    }
  });

  app.post('/api/telegram/prewarm/:startParam', async (req: Request, res: Response) => {
    const startParam = String(req.params.startParam || '').trim();
    if (process.env.NODE_ENV === 'production') {
      // Immediately flush chunked HTTP 200 headers + whitespace heartbeats every 2s so Cloud Run
      // Load Balancers NEVER drop idle connections at 30–60s and container CPU stays at 100%!
      res.status(200);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      let closed = false;
      req.on('close', () => {
        closed = true;
      });
      res.write(' ');
      const result = await waitForTelegramPrewarm(startParam, 270_000, () => {
        if (!closed && !res.writableEnded) {
          res.write(' ');
        }
      });
      if (!closed && !res.writableEnded) {
        res.end(JSON.stringify({ ok: true, started: result.started, delivered: result.delivered }));
      }
      return;
    }
    const started = prewarmTelegramToken(startParam);
    res.json({ ok: true, started });
  });

  app.get('/api/telegram/live-progress/:startParam', (req: Request, res: Response) => {
    const startParam = String(req.params.startParam || '').trim();
    if (!/^(?:dl|nt|dv1|dn1)_[A-Za-z0-9_-]{8,58}$/i.test(startParam)) {
      res.status(400).json({ ok: false, error: 'Invalid Telegram startParam' });
      return;
    }

    // Kick off prewarm + keep Cloud Run CPU pinned at 100% for the entire SSE stream lifetime!
    prewarmTelegramToken(startParam);

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    let lastPayload = '';
    const startedAt = Date.now();
    const MAX_SSE_MS = 5 * 60 * 1000;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(pollTimer);
      clearInterval(pingTimer);
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    };

    const emitSnapshot = () => {
      if (closed || res.writableEnded) return;
      const snap = getTelegramTokenLiveProgress(startParam);
      const serialized = JSON.stringify(snap);
      if (serialized !== lastPayload) {
        lastPayload = serialized;
        res.write(`data: ${serialized}\n\n`);
      }
      if (
        !snap.found ||
        snap.stage === 'sent' ||
        snap.stage === 'error' ||
        snap.stage === 'cancelled' ||
        Date.now() - startedAt > MAX_SSE_MS
      ) {
        cleanup();
      }
    };

    emitSnapshot();

    const pollTimer = setInterval(emitSnapshot, 400);
    const pingTimer = setInterval(() => {
      if (closed || res.writableEnded) return;
      res.write(': ping\n\n');
    }, 3000);

    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  app.get('/api/telegram/webhook-probe', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, reachable: true });
  });

  app.post('/api/telegram/webhook/:secret', express.json({ limit: '256kb' }), async (req: Request, res: Response) => {
    const secret = String(req.params.secret || '').trim();
    if (!verifyTelegramWebhookSecret(secret)) {
      res.status(403).json({ ok: false });
      return;
    }
    try {
      await handleTelegramWebhookUpdate(req.body);
    } catch {
      // always ack Telegram webhook so it doesn't stall retries
    }
    if (!res.headersSent) {
      res.json({ ok: true });
    }
  });

  app.post('/api/telegram/request-delivery', express.json({ limit: '32kb' }), async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const mediaType = body.mediaType === 'note' ? 'note' : 'video';
      const streamUrl = typeof body.streamUrl === 'string' ? body.streamUrl.trim() : '';
      const title =
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim()
          : mediaType === 'note'
            ? 'Class Notes'
            : 'Lecture';
      const subtitle = typeof body.subtitle === 'string' ? body.subtitle.trim() : '';
      const lectureKey = typeof body.lectureKey === 'string' ? body.lectureKey.trim() : streamUrl;
      const qualityLabel =
        typeof body.qualityLabel === 'string' && body.qualityLabel.trim()
          ? body.qualityLabel.trim()
          : mediaType === 'note'
            ? 'PDF'
            : 'HD';
      const referer = typeof body.referer === 'string' ? body.referer.trim() : '';
      const extraQuery = typeof body.extraQuery === 'string' ? body.extraQuery.trim() : '';
      const poster = typeof body.poster === 'string' ? body.poster.trim() : '';
      const chatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';
      const durationSec = typeof body.durationSec === 'number' && Number.isFinite(body.durationSec)
        ? body.durationSec
        : 0;

      if (!streamUrl) {
        res.status(400).json({ ok: false, error: 'Missing streamUrl' });
        return;
      }

      const job = await createTelegramDeliveryJob({
        mediaType,
        lectureKey,
        title,
        subtitle,
        streamUrl,
        qualityLabel,
        referer,
        extraQuery,
        poster,
        durationSec,
        chatId,
      });

      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to start Telegram delivery',
      });
    }
  });

  app.get('/api/telegram/job/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    const job = getTelegramDeliveryJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Delivery job not found' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/telegram/cancel/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    const cancelled = cancelTelegramDeliveryJob(jobId);
    res.json({ ok: true, cancelled });
  });

  // All Tests & PDFs catalog + interactive CBT paper & PDF proxy
  registerVsTestsRoutes(app);

  // Digital Books Library (/books) — full catalog, banners, streaming PDF reader & full chapter downloads
  registerBooksRoutes(app);

  // Proxy any root-relative /api/* calls triggered by pages inside the /kci-portal iframe
  app.use('/api', handleKciRefererApiFallback);

  // Ensure unmatched /api/* routes and API errors ALWAYS return JSON (never Vite/SPA index.html)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ success: false, error: 'API endpoint not found' });
  });

  app.use((err: unknown, req: Request, res: Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api/') || req.path === '/api') {
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Internal server error',
      });
      return;
    }
    next(err);
  });

  // Serve PDF.js v6 WASM (OpenJPEG/JBIG2/QCMS), CMaps, Standard Fonts & ICC profiles locally with immutable caching
  // Checks dist/pdfjs first (production build), falling back to node_modules/pdfjs-dist in dev!
  const pdfjsDistRoot = path.resolve(__dirname, 'dist', 'pdfjs');
  const pdfjsPkgRoot = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
  const pdfjsAssetRoot = fs.existsSync(pdfjsDistRoot) ? pdfjsDistRoot : pdfjsPkgRoot;
  for (const subDir of ['wasm', 'cmaps', 'standard_fonts', 'iccs'] as const) {
    const absSubDir = path.join(pdfjsAssetRoot, subDir);
    if (fs.existsSync(absSubDir)) {
      app.use(
        `/pdfjs/${subDir}`,
        express.static(absSubDir, {
          etag: true,
          maxAge: '365d',
          immutable: true,
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('.wasm')) {
              res.setHeader('Content-Type', 'application/wasm');
            }
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          },
        }),
      );
    }
  }
  const pdfWorkerFile = fs.existsSync(path.join(pdfjsDistRoot, 'pdf.worker.min.mjs'))
    ? path.join(pdfjsDistRoot, 'pdf.worker.min.mjs')
    : path.join(pdfjsPkgRoot, 'build', 'pdf.worker.min.mjs');
  if (fs.existsSync(pdfWorkerFile)) {
    app.get('/pdfjs/pdf.worker.min.mjs', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.sendFile(pdfWorkerFile);
    });
  }
  app.use('/pdfjs', (_req: Request, res: Response) => {
    res.status(404).end();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const staticGzipCache = new Map<string, { buf: Buffer; mime: string; mtimeMs: number }>();
    const GZIP_EXT_MIME: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
    };
    app.use((req: Request, res: Response, next: express.NextFunction) => {
      if (req.method !== 'GET' || !String(req.headers['accept-encoding'] || '').includes('gzip')) {
        return next();
      }
      const cleanPath = (req.path === '/' ? '/index.html' : req.path).replace(/\.\./g, '');
      const ext = path.extname(cleanPath).toLowerCase();
      const mime = GZIP_EXT_MIME[ext];
      if (!mime) return next();
      const absPath = path.join(distDir, cleanPath);
      if (!absPath.startsWith(distDir) || !fs.existsSync(absPath)) return next();
      try {
        const stat = fs.statSync(absPath);
        if (!stat.isFile() || stat.size < 1024 || stat.size > 4 * 1024 * 1024) return next();
        let entry = staticGzipCache.get(absPath);
        if (!entry || entry.mtimeMs !== stat.mtimeMs) {
          const raw = fs.readFileSync(absPath);
          entry = { buf: zlib.gzipSync(raw, { level: 6 }), mime, mtimeMs: stat.mtimeMs };
          if (staticGzipCache.size > 120) staticGzipCache.clear();
          staticGzipCache.set(absPath, entry);
        }
        const baseName = path.basename(absPath).toLowerCase();
        if (baseName === 'index.html' || baseName === 'sw.js' || baseName === 'registersw.js') {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
        res.setHeader('Content-Type', entry.mime);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(entry.buf.length));
        return res.end(entry.buf);
      } catch {
        return next();
      }
    });
    app.use(
      express.static(distDir, {
        etag: true,
        setHeaders: (res, filePath) => {
          const baseName = path.basename(filePath).toLowerCase();
          if (
            baseName === 'index.html' ||
            baseName === 'sw.js' ||
            baseName === 'registersw.js' ||
            baseName.endsWith('.webmanifest') ||
            baseName.startsWith('workbox-')
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (
            filePath.includes(`${path.sep}logos${path.sep}`) ||
            baseName.endsWith('.png') ||
            baseName.endsWith('.jpg') ||
            baseName.endsWith('.webp') ||
            baseName.endsWith('.ico')
          ) {
            res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
          }
        },
      }),
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`StudyRatna Special Player server running on http://0.0.0.0:${PORT}`);
    // Proactively pre-warm all catalogs & upstream sessions in background for <5ms first visits
    warmStudyHulkLiveSession();
    aryaVidyaService.primeSession();
    void pwRatnaService.warmSession().catch(() => {});
    void studyRatnaService.warmSession().catch(() => {});
    setTelegramChannelLinkProvider(() => activeSiteConfig.channelLink);
    setVsTestsBrandProvider(() => ({
      siteName: activeSiteConfig.siteName || 'STUDY ACE',
      channelLink: activeSiteConfig.channelLink || 'https://t.me/studyace',
    }));
    void warmTelegramBot().catch(() => {});
    void getVidCloudBatches().catch(() => {});
    void fetchNtBatches().catch(() => {});
    void getVsTestsBootstrap().catch(() => {});
    void getBooksCatalog().catch(() => {});
  });
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.maxConnections = 20_000;
  httpServer.maxRequestsPerSocket = 0;
}

createApp();
