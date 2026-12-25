import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import { Api, TelegramClient, sessions } from 'telegram';
import { CustomFile } from 'telegram/client/uploads.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import { Logger, LogLevel } from 'telegram/extensions/Logger.js';
import { MTProtoSender } from 'telegram/network/MTProtoSender.js';
import {
  getStudyHulkLiveToken,
  resolveStudyHulkLiveStream,
  resolveStudyHulkXpwStream,
  STUDY_HULK_LIVE_HOST,
} from './studyHulkStreamService.ts';
import { isStudyRatnaHost, studyRatnaService } from './studyRatnaService.ts';
import { studyParchamStreamService, unwrapStudyParchamEdgeUrl } from './studyParchamStreamService.ts';

const { StringSession } = sessions;

const HEX_32_KEY_RE = /^[0-9a-fA-F]{32}$/;
const SAFE_STUDY_HULK_ID_RE = /^[a-zA-Z0-9._-]{1,140}$/;

function sanitizeClearKeysRecord(raw?: Record<string, string> | null): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const kid = typeof k === 'string' ? k.trim().toLowerCase() : '';
    const key = typeof v === 'string' ? v.trim().toLowerCase() : '';
    if (HEX_32_KEY_RE.test(kid) && HEX_32_KEY_RE.test(key)) {
      out[kid] = key;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeStudyHulkParam(raw?: string | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed && SAFE_STUDY_HULK_ID_RE.test(trimmed) ? trimmed : '';
}

let cachedFfmpegBinaries: string[] | null = null;

function isWorkingFfmpegBinary(bin: string): boolean {
  try {
    const res = spawnSync(bin, ['-version'], {
      shell: false,
      timeout: 3000,
      stdio: 'ignore',
    });
    return res.status === 0 && !res.error && !res.signal;
  } catch {
    return false;
  }
}

/**
 * Returns ordered verified ffmpeg binaries.
 * Prefers system `ffmpeg` FIRST because `ffmpeg-static` 7.0.2-static segfaults (SIGSEGV)
 * on MPEG-TS/HLS remuxing in this Linux container, while system `ffmpeg` works reliably
 * for HLS, MPEG-TS, and ClearKey `-decryption_key` DASH muxing.
 */
function getFfmpegBinaries(): string[] {
  if (cachedFfmpegBinaries && cachedFfmpegBinaries.length > 0) {
    return cachedFfmpegBinaries;
  }
  const found: string[] = [];
  if (isWorkingFfmpegBinary('ffmpeg')) {
    found.push('ffmpeg');
  }
  if (typeof ffmpegStatic === 'string' && ffmpegStatic.trim() && fs.existsSync(ffmpegStatic)) {
    try {
      fs.chmodSync(ffmpegStatic, 0o755);
    } catch {
      // ignore read-only fs chmod errors if already executable
    }
    if (isWorkingFfmpegBinary(ffmpegStatic)) {
      found.push(ffmpegStatic);
    }
  }
  cachedFfmpegBinaries = found.length > 0 ? found : ['ffmpeg'];
  return cachedFfmpegBinaries;
}

function getFfmpegBinary(): string {
  return getFfmpegBinaries()[0];
}

const TMP_ROOT = (() => {
  try {
    if (fs.existsSync('/dev/shm')) {
      fs.accessSync('/dev/shm', fs.constants.W_OK);
      return path.resolve('/dev/shm', 'studyace-tg');
    }
  } catch {
    // Fallback to OS temp dir if /dev/shm is unavailable
  }
  return path.resolve(os.tmpdir(), 'studyace-tg');
})();
const DB_DIR = path.resolve(process.cwd(), 'data');
const TOKEN_DB_FILE = path.resolve(DB_DIR, 'telegram-delivery-db.json');
const CACHE_DB_FILE = path.resolve(DB_DIR, 'telegram-cache-db.json');
const BOT_ADMIN_DB_FILE = path.resolve(DB_DIR, 'telegram-bot-admin-db.json');
const DEFAULT_BOT_ADMIN_PASSWORD_HASH =
  '4384d72e3d8ff7033e776230f1d7d0e0245b3bc7ff24cac0ad91a1a53623715e';
const DEFAULT_NORMAL_DAILY_LIMIT = 2;
const DEFAULT_NORMAL_NOTES_DAILY_LIMIT = 2;
const DEFAULT_TELEGRAM_CHANNEL_URL = 'https://t.me/+s_328SutElUwOWI1';
const BOT_FOOTER = 'By Study Ace';
const IS_PRODUCTION_ENV = process.env.NODE_ENV === 'production';
// 4-hex instance owner prefix embedded in every startParam (dl_<4hex><10hex> / nt_<4hex><10hex>):
// Production uses first nibble 0-7, Dev uses first nibble 8-f so Dev and Deployed Cloud Run NEVER clash!
const INSTANCE_ID = (() => {
  const bytes = crypto.randomBytes(2);
  bytes[0] = IS_PRODUCTION_ENV ? bytes[0] & 0x7f : bytes[0] | 0x80;
  return bytes.toString('hex').toLowerCase();
})();
const processedIncomingKeys = new Map<string, number>();
let registeredWebhookUrl = '';

const STATELESS_PDF_HOSTS = [
  'd2bps9p1kiy4ka.cloudfront.net',
  'static.pw.live',
  'd1d34p8vz63oiq.cloudfront.net',
  'd26g5bnklkwsh4.cloudfront.net',
  'penpencil-prod.s3.ap-south-1.amazonaws.com',
] as const;
const DEFAULT_PW_ORG_HEX = '5eb393ee95fab7468a79d189';
const QUALITY_CODE_TO_LABEL: Record<number, string> = {
  0: 'HD',
  1: '240p',
  2: '360p',
  3: '480p',
  4: '720p',
  5: '1080p',
};

function qualityLabelToCode(label?: string): number {
  const lower = (label || '').toLowerCase();
  if (lower.includes('240')) return 1;
  if (lower.includes('360')) return 2;
  if (lower.includes('480')) return 3;
  if (lower.includes('720')) return 4;
  if (lower.includes('1080')) return 5;
  return 0;
}

function extractHex24(raw?: string | null): string {
  const s = (raw || '').trim();
  return /^[0-9a-f]{24}$/i.test(s) ? s.toLowerCase() : '';
}

function tryEncodeStatelessVideoParam(req: TelegramDeliveryRequest): string | null {
  let batchId = extractHex24(req.batchId);
  let videoId = extractHex24(req.childId);
  const sources = [req.lectureKey || '', req.streamUrl || ''];
  for (const src of sources) {
    if (!src) continue;
    if (!batchId) {
      const bm = /[?&]batch_id=([0-9a-f]{24})/i.exec(src);
      if (bm?.[1]) batchId = bm[1].toLowerCase();
    }
    if (!videoId) {
      const vm = /[?&](?:video_id|child_id|findKey|videoDetailsId)=([0-9a-f]{24})/i.exec(src);
      if (vm?.[1]) videoId = vm[1].toLowerCase();
    }
  }
  if (!batchId || !videoId) return null;
  const buf = Buffer.alloc(25);
  Buffer.from(batchId, 'hex').copy(buf, 0);
  Buffer.from(videoId, 'hex').copy(buf, 12);
  buf[24] = qualityLabelToCode(req.qualityLabel);
  return `dv1_${buf.toString('base64url')}`;
}

function tryEncodeStatelessPdfParam(cleanUrl: string): string | null {
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.protocol !== 'https:') return null;
    const hostIdx = STATELESS_PDF_HOSTS.indexOf(
      parsed.hostname.toLowerCase() as (typeof STATELESS_PDF_HOSTS)[number],
    );
    if (hostIdx < 0) return null;
    const m = /^\/([0-9a-f]{24})\/([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.pdf$/i.exec(
      parsed.pathname,
    );
    if (!m) return null;
    const orgHex = m[1].toLowerCase();
    const uuidHex = `${m[2]}${m[3]}${m[4]}${m[5]}${m[6]}`.toLowerCase();
    if (orgHex === DEFAULT_PW_ORG_HEX) {
      const buf = Buffer.alloc(17);
      buf[0] = hostIdx;
      Buffer.from(uuidHex, 'hex').copy(buf, 1);
      return `dn1_${buf.toString('base64url')}`;
    }
    const buf = Buffer.alloc(29);
    buf[0] = hostIdx | 0x80;
    Buffer.from(orgHex, 'hex').copy(buf, 1);
    Buffer.from(uuidHex, 'hex').copy(buf, 13);
    return `dn1_${buf.toString('base64url')}`;
  } catch {
    return null;
  }
}

async function reconstructStatelessTokenRecord(
  startParam: string,
): Promise<StoredTokenRecord | null> {
  if (startParam.startsWith('dn1_')) {
    try {
      const buf = Buffer.from(startParam.slice(4), 'base64url');
      if (buf.length !== 17 && buf.length !== 29) return null;
      const hasCustomOrg = (buf[0] & 0x80) !== 0;
      const hostIdx = buf[0] & 0x7f;
      const host = STATELESS_PDF_HOSTS[hostIdx];
      if (!host) return null;
      if (!hasCustomOrg && buf.length !== 17) return null;
      if (hasCustomOrg && buf.length !== 29) return null;
      const orgHex = hasCustomOrg ? buf.subarray(1, 13).toString('hex') : DEFAULT_PW_ORG_HEX;
      const uHex = buf.subarray(hasCustomOrg ? 13 : 1).toString('hex');
      if (uHex.length !== 32) return null;
      const uuid = `${uHex.slice(0, 8)}-${uHex.slice(8, 12)}-${uHex.slice(12, 16)}-${uHex.slice(16, 20)}-${uHex.slice(20)}`;
      const pdfUrl = `https://${host}/${orgHex}/${uuid}.pdf`;
      return {
        mediaType: 'note',
        startParam,
        lectureKey: pdfUrl,
        cacheKey: `note1::${pdfUrl}`,
        title: 'Class Notes',
        subtitle: '',
        streamUrl: pdfUrl,
        extraQuery: '',
        qualityLabel: 'PDF',
        referer: 'https://www.pw.live/',
        poster: '',
        durationHintSec: 0,
        clearKeys: null,
        batchId: '',
        subjectId: '',
        childId: '',
        createdAt: Date.now(),
      };
    } catch {
      return null;
    }
  }

  if (startParam.startsWith('dv1_')) {
    try {
      const buf = Buffer.from(startParam.slice(4), 'base64url');
      if (buf.length !== 25) return null;
      const batchId = buf.subarray(0, 12).toString('hex');
      const videoId = buf.subarray(12, 24).toString('hex');
      const qualityLabel = QUALITY_CODE_TO_LABEL[buf[24]] || 'HD';
      let streamUrl = '';
      let referer = 'https://s2-cdn.studyratna.cc/';
      let clearKeys: Record<string, string> | null = null;

      const sr = await studyRatnaService
        .resolveVideo({ batchId, videoId, videoKey: videoId, videoType: 'pw' })
        .catch(() => null);
      if (sr?.ok && sr.manifestUrl) {
        streamUrl = sr.manifestUrl;
        referer = sr.refererHint || referer;
        clearKeys = sr.clearKeys || null;
      }

      if (!streamUrl) {
        const sh = await resolveStudyHulkXpwStream({
          batchId,
          subjectId: '',
          childId: videoId,
        }).catch(() => null);
        if (sh?.ok && sh.manifestUrl) {
          streamUrl = sh.manifestUrl;
          referer = sh.refererHint || 'https://studyhulkxpw.ai.studio/';
          clearKeys = sh.clearKeys || null;
        }
      }

      if (!streamUrl) return null;
      const lectureKey = `pw:${batchId}:${videoId}`;
      return {
        mediaType: 'video',
        startParam,
        lectureKey,
        cacheKey: `v2::${lectureKey}::${qualityLabel.toLowerCase()}`,
        title: `Lecture (${qualityLabel})`,
        subtitle: '',
        streamUrl,
        extraQuery: '',
        qualityLabel,
        referer,
        poster: '',
        durationHintSec: 0,
        clearKeys,
        batchId,
        subjectId: '',
        childId: videoId,
        createdAt: Date.now(),
      };
    } catch {
      return null;
    }
  }

  return null;
}

const MAX_BOT_API_BYTES = Math.floor(48.5 * 1024 * 1024); // 48.5 MB safe Bot API threshold (below 50 MB cap -> 2s direct HTTPS fast path)
const MAX_MTPROTO_BYTES = 2000 * 1024 * 1024; // 2 GB MTProto threshold
const MAX_CONCURRENT_JOBS = 16;
const HLS_PARALLEL_CONCURRENCY = 32;
const MTPROTO_UPLOAD_POOL_SIZE = 8;
const MTPROTO_UPLOAD_WORKERS = 32;
const MTPROTO_LAYER = 198;
const FFMPEG_TIMEOUT_MS = 12 * 60 * 1000;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours in DB
const JOB_TTL_MS = 35 * 60 * 1000;
const TELEGRAM_API_BASE = 'https://api.telegram.org';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type TelegramDeliveryStage =
  | 'queued'
  | 'preparing'
  | 'awaiting_start'
  | 'uploading'
  | 'sent'
  | 'error'
  | 'cancelled';

export interface TelegramBotStatus {
  configured: boolean;
  mtprotoEnabled: boolean;
  mtprotoConnected: boolean;
  mtprotoError?: string | null;
  pyrogramAvailable: boolean;
  engine: 'pyrogram' | 'mtproto' | 'bot-api' | 'unconfigured';
  maxSizeMb: number;
  botUsername: string | null;
  botName: string | null;
  setupHint: string | null;
}

export type TelegramMediaType = 'video' | 'note';

export interface TelegramDeliveryRequest {
  mediaType?: TelegramMediaType;
  lectureKey: string;
  title: string;
  subtitle?: string;
  streamUrl: string;
  qualityLabel?: string;
  referer?: string;
  extraQuery?: string;
  poster?: string;
  durationSec?: number;
  chatId?: string;
  clearKeys?: Record<string, string> | null;
  batchId?: string;
  subjectId?: string;
  childId?: string;
}

export interface TelegramPreparedToken {
  startParam: string;
  deepLink: string;
  botUsername: string;
  cachedHit: boolean;
  mtprotoEnabled: boolean;
  maxSizeMb: number;
}

export interface TelegramDeliveryJobView {
  jobId: string;
  startParam: string;
  deepLink: string | null;
  botUsername: string | null;
  stage: TelegramDeliveryStage;
  progress: number;
  phaseLabel: string;
  chatId: string | null;
  sizeBytes: number | null;
  cachedHit: boolean;
  engineUsed: 'cache' | 'pyrogram' | 'mtproto' | 'bot-api' | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

interface StoredTokenRecord {
  mediaType?: TelegramMediaType;
  startParam: string;
  lectureKey: string;
  cacheKey: string;
  title: string;
  subtitle: string;
  streamUrl: string;
  extraQuery: string;
  qualityLabel: string;
  referer: string;
  poster: string;
  durationHintSec: number;
  clearKeys?: Record<string, string> | null;
  batchId?: string;
  subjectId?: string;
  childId?: string;
  createdAt: number;
}

interface CachedTelegramVideo {
  mediaType?: TelegramMediaType;
  botFileId?: string;
  mtprotoDoc?: {
    id: string;
    accessHash: string;
    fileReferenceBase64: string;
  };
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  updatedAt: number;
}

interface PreparedMediaAsset {
  mediaType: TelegramMediaType;
  mp4Path: string;
  thumbPath: string | null;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  createdAt: number;
}

interface InternalJob extends TelegramDeliveryJobView {
  mediaType: TelegramMediaType;
  lectureKey: string;
  cacheKey: string;
  title: string;
  subtitle: string;
  streamUrl: string;
  extraQuery: string;
  qualityLabel: string;
  referer: string;
  poster: string;
  durationHintSec: number;
  clearKeys: Record<string, string> | null;
  batchId: string;
  subjectId: string;
  childId: string;
  workDir: string | null;
  mp4Path: string | null;
  thumbPath: string | null;
  mediaWidth: number;
  mediaHeight: number;
  mediaDurationSec: number;
  readyForUpload: boolean;
  uploadStarted: boolean;
  cancelled: boolean;
  inputPeer: Api.TypeInputPeer | null;
  statusMessageId: number | null;
  lastTelegramEditAt: number;
  rateLimitUntil?: number;
  speedMbps?: number;
  totalBytesEst?: number;
  etaSec?: number | null;
  animTick?: number;
  ffmpegProc: ChildProcess | null;
  pyrogramProc: ChildProcess | null;
  abortController: AbortController;
}

interface BotUserRecord {
  chatId: string;
  username?: string;
  firstName?: string;
  dailyUsed: number;
  dailyNotesUsed: number;
  lastUsageDate: string;
  customLimit: number | null;
  customNotesLimit: number | null;
  unlimited: boolean;
  totalDownloads: number;
  totalNotesDownloads: number;
  lastSeenAt: number;
}

interface BotAdminDbState {
  defaultDailyLimit: number;
  defaultNotesDailyLimit: number;
  adminChatIds: string[];
  users: Record<string, BotUserRecord>;
}

const tokenDb = new Map<string, StoredTokenRecord>();
const fileCache = new Map<string, CachedTelegramVideo>();
const jobs = new Map<string, InternalJob>();
const startParamToJobId = new Map<string, string>();
const peerCache = new Map<string, Api.TypeInputPeer>();
const prewarmPromises = new Map<string, Promise<PreparedMediaAsset>>();
const prewarmJobs = new Map<string, InternalJob>();
const prewarmedAssets = new Map<string, PreparedMediaAsset>();
const awaitingAdminPasswordUntil = new Map<string, number>();
const adminAuthAttempts = new Map<string, { count: number; resetAt: number }>();

const botAdminDb: BotAdminDbState = {
  defaultDailyLimit: DEFAULT_NORMAL_DAILY_LIMIT,
  defaultNotesDailyLimit: DEFAULT_NORMAL_NOTES_DAILY_LIMIT,
  adminChatIds: [],
  users: {},
};

let channelLinkProvider: (() => string) | null = null;

export function setTelegramChannelLinkProvider(provider: () => string): void {
  channelLinkProvider = provider;
}

function getTelegramChannelUrl(): string {
  const fromProvider = channelLinkProvider?.()?.trim() || '';
  const fromEnv = (process.env.TELEGRAM_CHANNEL_URL || '').trim();
  const candidate = fromProvider || fromEnv || DEFAULT_TELEGRAM_CHANNEL_URL;
  if (/^https?:\/\/(?:t\.me|telegram\.me)\//i.test(candidate)) {
    return candidate;
  }
  return DEFAULT_TELEGRAM_CHANNEL_URL;
}

let dbLoaded = false;
let botMenuConfiguredTokenHash = '';

let cachedBotIdentity: {
  tokenHash: string;
  username: string;
  firstName: string;
  fetchedAt: number;
} | null = null;

let mtprotoClient: TelegramClient | null = null;
let mtprotoConnectPromise: Promise<TelegramClient> | null = null;
let mtprotoTokenHash = '';
let mtprotoListenerAttached = false;
let mtprotoLastError: string | null = null;
let warmUploadPool: { dcId: number; tokenHash: string; senders: MTProtoSender[] } | null = null;
let warmUploadPoolPromise: Promise<MTProtoSender[]> | null = null;

let pyrogramChecked = false;
let pyrogramInstalled = false;

let botApiPollerRunning = false;
let lastUpdateOffset = 0;
let webhookVerifiedPublic = false;
let webhookClearedTokenHash = '';

function unwrapProxyMediaUrl(raw: string): string {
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
    if (/^\/api\/(?:proxy|pw-pdf|notes-doc)\b/i.test(current) || /^https?:\/\/[^/]+\/api\/(?:proxy|pw-pdf|notes-doc)\b/i.test(current)) {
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

async function ensureBrokenWebhookCleared(token: string, force = false): Promise<void> {
  const th = hashToken(token);
  if (!force && (webhookVerifiedPublic || webhookClearedTokenHash === th)) return;
  try {
    let shouldDelete = force;
    if (!shouldDelete) {
      const infoResp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/getWebhookInfo`, {
        signal: AbortSignal.timeout(7000),
      });
      const infoJson = (await infoResp.json().catch(() => null)) as {
        ok?: boolean;
        result?: { url?: string; last_error_message?: string };
      } | null;
      const activeUrl = (infoJson?.result?.url || '').trim();
      if (!activeUrl) {
        webhookClearedTokenHash = th;
        return;
      }
      const lowerUrl = activeUrl.toLowerCase();
      if (
        lowerUrl.includes('ais-pre-') ||
        lowerUrl.includes('ais-dev-') ||
        lowerUrl.includes('localhost') ||
        lowerUrl.includes('127.0.0.1') ||
        Boolean(infoJson?.result?.last_error_message)
      ) {
        shouldDelete = true;
      }
    }
    if (shouldDelete) {
      const delResp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/deleteWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drop_pending_updates: false }),
        signal: AbortSignal.timeout(7000),
      });
      if (delResp.ok) {
        registeredWebhookUrl = '';
        webhookVerifiedPublic = false;
        webhookClearedTokenHash = th;
      }
    }
  } catch {
    // Retry on next cycle
  }
}

function ensureTmpDir(): void {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
}

function cleanupStaleTmpFiles(): void {
  try {
    if (!fs.existsSync(TMP_ROOT)) return;
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const name of fs.readdirSync(TMP_ROOT)) {
      if (name.startsWith('session_')) continue;
      const full = assertConfinedTmpPath(path.join(TMP_ROOT, name));
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoff) {
          if (st.isDirectory()) {
            fs.rmSync(full, { recursive: true, force: true });
          } else {
            fs.unlinkSync(full);
          }
        }
      } catch {
        // ignore individual entry errors
      }
    }
  } catch {
    // non-fatal
  }
}

function ensureDbDir(): void {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

function assertConfinedTmpPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (resolved !== TMP_ROOT && !resolved.startsWith(TMP_ROOT + path.sep)) {
    throw new Error('Invalid temporary file path');
  }
  return resolved;
}

function getIstDateKey(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function loadDatabasesOnce(): void {
  if (dbLoaded) return;
  dbLoaded = true;
  const now = Date.now();
  try {
    if (fs.existsSync(TOKEN_DB_FILE)) {
      const raw = JSON.parse(fs.readFileSync(TOKEN_DB_FILE, 'utf8')) as Record<string, StoredTokenRecord>;
      for (const [k, rec] of Object.entries(raw || {})) {
        if (rec && typeof rec.streamUrl === 'string' && now - (rec.createdAt || 0) < TOKEN_TTL_MS) {
          tokenDb.set(k, rec);
        }
      }
    }
  } catch {
    // start fresh if corrupted
  }
  try {
    if (fs.existsSync(CACHE_DB_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CACHE_DB_FILE, 'utf8')) as Record<string, CachedTelegramVideo>;
      for (const [k, rec] of Object.entries(raw || {})) {
        if (rec && (rec.botFileId || rec.mtprotoDoc)) {
          fileCache.set(k, rec);
        }
      }
    }
  } catch {
    // start fresh
  }
  try {
    if (fs.existsSync(BOT_ADMIN_DB_FILE)) {
      const raw = JSON.parse(fs.readFileSync(BOT_ADMIN_DB_FILE, 'utf8')) as Partial<BotAdminDbState>;
      if (
        typeof raw.defaultDailyLimit === 'number' &&
        Number.isFinite(raw.defaultDailyLimit) &&
        raw.defaultDailyLimit >= 0 &&
        raw.defaultDailyLimit <= 10000
      ) {
        botAdminDb.defaultDailyLimit = Math.floor(raw.defaultDailyLimit);
      }
      if (
        typeof raw.defaultNotesDailyLimit === 'number' &&
        Number.isFinite(raw.defaultNotesDailyLimit) &&
        raw.defaultNotesDailyLimit >= 0 &&
        raw.defaultNotesDailyLimit <= 10000
      ) {
        botAdminDb.defaultNotesDailyLimit = Math.floor(raw.defaultNotesDailyLimit);
      }
      if (Array.isArray(raw.adminChatIds)) {
        botAdminDb.adminChatIds = raw.adminChatIds
          .map((id) => String(id).trim())
          .filter((id) => /^-?\d+$/.test(id));
      }
      if (raw.users && typeof raw.users === 'object') {
        for (const [cid, u] of Object.entries(raw.users)) {
          if (!u || typeof u !== 'object') continue;
          botAdminDb.users[cid] = {
            chatId: cid,
            username: typeof u.username === 'string' ? u.username : undefined,
            firstName: typeof u.firstName === 'string' ? u.firstName : undefined,
            dailyUsed: typeof u.dailyUsed === 'number' && u.dailyUsed >= 0 ? Math.floor(u.dailyUsed) : 0,
            dailyNotesUsed:
              typeof u.dailyNotesUsed === 'number' && u.dailyNotesUsed >= 0
                ? Math.floor(u.dailyNotesUsed)
                : 0,
            lastUsageDate: typeof u.lastUsageDate === 'string' ? u.lastUsageDate : getIstDateKey(),
            customLimit:
              typeof u.customLimit === 'number' && Number.isFinite(u.customLimit) && u.customLimit >= 0
                ? Math.floor(u.customLimit)
                : null,
            customNotesLimit:
              typeof u.customNotesLimit === 'number' &&
              Number.isFinite(u.customNotesLimit) &&
              u.customNotesLimit >= 0
                ? Math.floor(u.customNotesLimit)
                : null,
            unlimited: Boolean(u.unlimited),
            totalDownloads:
              typeof u.totalDownloads === 'number' && u.totalDownloads >= 0
                ? Math.floor(u.totalDownloads)
                : 0,
            totalNotesDownloads:
              typeof u.totalNotesDownloads === 'number' && u.totalNotesDownloads >= 0
                ? Math.floor(u.totalNotesDownloads)
                : 0,
            lastSeenAt: typeof u.lastSeenAt === 'number' ? u.lastSeenAt : now,
          };
        }
      }
    }
  } catch {
    // start fresh
  }
}

let tokenDbFlushTimer: ReturnType<typeof setTimeout> | null = null;
let cacheDbFlushTimer: ReturnType<typeof setTimeout> | null = null;
let botAdminDbFlushTimer: ReturnType<typeof setTimeout> | null = null;

function atomicWriteJsonAsync(targetFile: string, payload: string): void {
  const tmpFile = `${targetFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  void fs.promises
    .writeFile(tmpFile, payload, 'utf8')
    .then(() => fs.promises.rename(tmpFile, targetFile))
    .catch(() => {
      void fs.promises.unlink(tmpFile).catch(() => {});
    });
}

function reloadTokenDbFromDisk(): void {
  try {
    if (!fs.existsSync(TOKEN_DB_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(TOKEN_DB_FILE, 'utf8')) as Record<string, StoredTokenRecord>;
    const now = Date.now();
    for (const [k, v] of Object.entries(raw || {})) {
      if (v && typeof v.createdAt === 'number' && now - v.createdAt < TOKEN_TTL_MS && !tokenDb.has(k)) {
        tokenDb.set(k, v);
      }
    }
  } catch {
    // non-fatal
  }
}

function persistTokenDb(): void {
  if (tokenDbFlushTimer) return;
  tokenDbFlushTimer = setTimeout(() => {
    tokenDbFlushTimer = null;
    try {
      ensureDbDir();
      const now = Date.now();
      const obj: Record<string, StoredTokenRecord> = {};
      for (const [k, v] of tokenDb.entries()) {
        if (now - v.createdAt < TOKEN_TTL_MS) {
          obj[k] = v;
        } else {
          tokenDb.delete(k);
        }
      }
      // Cap to latest 4000 tokens for 10k+ concurrent user burst headroom
      const entries = Object.entries(obj);
      const trimmed =
        entries.length > 4000
          ? Object.fromEntries(entries.sort((a, b) => b[1].createdAt - a[1].createdAt).slice(0, 4000))
          : obj;
      atomicWriteJsonAsync(TOKEN_DB_FILE, JSON.stringify(trimmed));
    } catch {
      // non-fatal
    }
  }, 250);
}

function persistCacheDb(): void {
  if (cacheDbFlushTimer) return;
  cacheDbFlushTimer = setTimeout(() => {
    cacheDbFlushTimer = null;
    try {
      ensureDbDir();
      const obj: Record<string, CachedTelegramVideo> = {};
      for (const [k, v] of fileCache.entries()) {
        obj[k] = v;
      }
      atomicWriteJsonAsync(CACHE_DB_FILE, JSON.stringify(obj));
    } catch {
      // non-fatal
    }
  }, 300);
}

function persistBotAdminDb(): void {
  if (botAdminDbFlushTimer) return;
  botAdminDbFlushTimer = setTimeout(() => {
    botAdminDbFlushTimer = null;
    try {
      ensureDbDir();
      atomicWriteJsonAsync(BOT_ADMIN_DB_FILE, JSON.stringify(botAdminDb));
    } catch {
      // non-fatal
    }
  }, 300);
}

function verifyBotAdminPassword(candidate: string): boolean {
  const input = candidate.trim();
  if (!input) return false;
  const envPass = (process.env.TELEGRAM_ADMIN_PASSWORD || '').trim();
  const expectedHashHex = envPass
    ? crypto.createHash('sha256').update(envPass).digest('hex')
    : DEFAULT_BOT_ADMIN_PASSWORD_HASH;
  const actualHash = crypto.createHash('sha256').update(input).digest();
  const expectedHash = Buffer.from(expectedHashHex, 'hex');
  if (actualHash.length !== expectedHash.length) return false;
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

function isBotAdmin(chatId: string): boolean {
  return botAdminDb.adminChatIds.includes(chatId);
}

function getOrCreateBotUser(
  chatId: string,
  meta?: { username?: string; firstName?: string },
): BotUserRecord {
  loadDatabasesOnce();
  const today = getIstDateKey();
  let rec = botAdminDb.users[chatId];
  let dirty = false;
  if (!rec) {
    rec = {
      chatId,
      username: meta?.username?.trim() || undefined,
      firstName: meta?.firstName?.trim() || undefined,
      dailyUsed: 0,
      dailyNotesUsed: 0,
      lastUsageDate: today,
      customLimit: null,
      customNotesLimit: null,
      unlimited: false,
      totalDownloads: 0,
      totalNotesDownloads: 0,
      lastSeenAt: Date.now(),
    };
    botAdminDb.users[chatId] = rec;
    dirty = true;
  } else {
    if (rec.lastUsageDate !== today) {
      rec.dailyUsed = 0;
      rec.dailyNotesUsed = 0;
      rec.lastUsageDate = today;
      dirty = true;
    }
    if (typeof rec.dailyNotesUsed !== 'number') {
      rec.dailyNotesUsed = 0;
      dirty = true;
    }
    if (rec.customNotesLimit === undefined) {
      rec.customNotesLimit = null;
      dirty = true;
    }
    if (typeof rec.totalNotesDownloads !== 'number') {
      rec.totalNotesDownloads = 0;
      dirty = true;
    }
    if (meta?.username && rec.username !== meta.username.trim()) {
      rec.username = meta.username.trim();
      dirty = true;
    }
    if (meta?.firstName && rec.firstName !== meta.firstName.trim()) {
      rec.firstName = meta.firstName.trim();
      dirty = true;
    }
    rec.lastSeenAt = Date.now();
  }
  if (dirty) persistBotAdminDb();
  return rec;
}

function getUserQuotaStatus(
  chatId: string,
  mediaType: TelegramMediaType = 'video',
): {
  allowed: boolean;
  isUnlimited: boolean;
  used: number;
  limit: number;
  remaining: number;
} {
  const rec = getOrCreateBotUser(chatId);
  const isUnlimited = isBotAdmin(chatId) || rec.unlimited;
  const isNote = mediaType === 'note';
  const limit = isNote
    ? rec.customNotesLimit !== null
      ? rec.customNotesLimit
      : botAdminDb.defaultNotesDailyLimit
    : rec.customLimit !== null
      ? rec.customLimit
      : botAdminDb.defaultDailyLimit;
  const used = isNote ? rec.dailyNotesUsed : rec.dailyUsed;
  const remaining = isUnlimited ? Number.POSITIVE_INFINITY : Math.max(0, limit - used);
  return {
    allowed: isUnlimited || used < limit,
    isUnlimited,
    used,
    limit,
    remaining,
  };
}

function recordSuccessfulBotDownload(chatId: string, mediaType: TelegramMediaType = 'video'): void {
  const rec = getOrCreateBotUser(chatId);
  if (mediaType === 'note') {
    rec.dailyNotesUsed += 1;
    rec.totalNotesDownloads += 1;
  } else {
    rec.dailyUsed += 1;
    rec.totalDownloads += 1;
  }
  rec.lastUsageDate = getIstDateKey();
  rec.lastSeenAt = Date.now();
  persistBotAdminDb();
}

function resolveUserByIdentifier(identifier: string): BotUserRecord | null {
  loadDatabasesOnce();
  const cleaned = identifier.trim();
  if (!cleaned) return null;
  if (/^\d{4,20}$/.test(cleaned)) {
    return getOrCreateBotUser(cleaned);
  }
  const needle = cleaned.replace(/^@/, '').toLowerCase();
  if (!needle) return null;
  for (const rec of Object.values(botAdminDb.users)) {
    if (rec.username && rec.username.toLowerCase() === needle) {
      return getOrCreateBotUser(rec.chatId);
    }
  }
  return null;
}

function formatBotAdminPanelText(): string {
  const allUsers = Object.values(botAdminDb.users);
  const unlimitedCount = allUsers.filter((u) => u.unlimited).length;
  return [
    '🛡️ Study Ace Bot Admin Panel',
    '',
    `🎬 Normal Video Limit: ${botAdminDb.defaultDailyLimit} videos/day`,
    `📄 Normal Notes Limit: ${botAdminDb.defaultNotesDailyLimit} notes/day`,
    `👥 Total Users: ${allUsers.length} | ♾️ Unlimited: ${unlimitedCount}`,
    '',
    'Commands:',
    '• /setlimit <number> — Normal users ki daily video limit badlein (e.g. /setlimit 5)',
    '• /setnotelimit <number> — Normal users ki daily notes limit badlein (e.g. /setnotelimit 5)',
    '• /userlimit <user_id ya @username> <number> — User ki custom video limit set karein',
    '• /usernotelimit <user_id ya @username> <number> — User ki custom notes limit set karein',
    '• /addlimit <user_id ya @username> <+number> — User ki video + notes limit badhayein',
    '• /unlimited <user_id ya @username> — User ko Unlimited karein (Videos + Notes)',
    '• /removeunlimited <user_id ya @username> — User ka Unlimited hatayein',
    '• /resetuser <user_id ya @username> — User ka aaj ka video & notes count 0 karein',
    '• /users — Recent users & unke User ID / limit dekhein',
    '• /adminlogout — Admin panel logout karein',
    '',
    BOT_FOOTER,
  ].join('\n');
}

const clearedMenuChats = new Set<string>();

async function configureBotMenuAndCommands(token: string): Promise<void> {
  const th = hashToken(token);
  if (botMenuConfiguredTokenHash === th) return;
  try {
    // Remove old custom Web App buttons (e.g. "🚀 Booster App") and show native Telegram Menu
    await fetch(`${TELEGRAM_API_BASE}/bot${token}/setChatMenuButton`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        menu_button: { type: 'commands' },
      }),
      signal: AbortSignal.timeout(8000),
    });
    await fetch(`${TELEGRAM_API_BASE}/bot${token}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        commands: [
          { command: 'start', description: 'Start bot & view your status' },
          { command: 'limit', description: 'Check your daily download limit' },
          { command: 'admin', description: 'Admin panel (password required)' },
          { command: 'help', description: 'How to download videos' },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });
    botMenuConfiguredTokenHash = th;
  } catch {
    // retry on next startup/call
  }
}

function clearPerChatMenuButtonOnce(token: string, chatId: string): void {
  if (clearedMenuChats.has(chatId)) return;
  clearedMenuChats.add(chatId);
  void fetch(`${TELEGRAM_API_BASE}/bot${token}/setChatMenuButton`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      menu_button: { type: 'commands' },
    }),
    signal: AbortSignal.timeout(6000),
  }).catch(() => {});
}

function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    const confined = assertConfinedTmpPath(filePath);
    if (fs.existsSync(confined)) {
      fs.unlinkSync(confined);
    }
  } catch {
    // ignore
  }
}

function safeRmDir(dirPath: string | null | undefined): void {
  if (!dirPath) return;
  try {
    const confined = assertConfinedTmpPath(dirPath);
    if (confined !== TMP_ROOT && fs.existsSync(confined)) {
      fs.rmSync(confined, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }
}

function cleanupJobArtifacts(job: InternalJob): void {
  safeUnlink(job.mp4Path);
  safeUnlink(job.thumbPath);
  safeRmDir(job.workDir);
  job.mp4Path = null;
  job.thumbPath = null;
  job.workDir = null;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function validateExternalHttpUrl(rawUrl: string): URL {
  let trimmed = rawUrl.trim();
  if (trimmed.startsWith('/api/proxy?')) {
    try {
      const inner = new URL(`https://placeholder.local${trimmed}`).searchParams.get('url');
      if (inner) trimmed = inner.trim();
    } catch {
      // let URL validation throw below
    }
  }
  if (!trimmed || trimmed.length > 4096) {
    throw new Error('Invalid stream URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Malformed stream URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported URL protocol');
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('Blocked private stream host');
  }
  return parsed;
}

function mergeExtraQuery(rawUrl: string, extraQuery: string): string {
  const eq = extraQuery.replace(/^\?/, '').trim();
  if (!eq) return rawUrl;
  try {
    const u = new URL(rawUrl);
    // Never mutate already-signed CDN URLs (e.g. CloudFront/de5.net Policy+Signature)
    if (
      u.searchParams.has('Signature') ||
      u.searchParams.has('Policy') ||
      u.searchParams.has('X-Amz-Signature')
    ) {
      return rawUrl;
    }
    const params = new URLSearchParams(eq);
    params.forEach((v, k) => {
      if (!u.searchParams.has(k)) u.searchParams.set(k, v);
    });
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, '').trim().slice(0, 512);
}

function sanitizeTelegramError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  // Preserve intentional Hinglish user-facing limit/config messages (strip any accidental URLs)
  const stripped = raw
    .replace(/(?:https?|ttps?):\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!stripped) {
    return 'Video send nahi ho paya. Player mein dubara Get on Telegram tap karein.';
  }
  if (/49 MB|2 GB|TELEGRAM_API_ID|expire ho gayi|chhoti quality|lower quality/i.test(stripped)) {
    return stripped.slice(0, 320);
  }
  if (/403|Forbidden|AccessDenied|Access Denied/i.test(raw)) {
    return 'Video server ne access deny kiya (link expire ya blocked). Player mein video dubara play karke Get on Telegram tap karein.';
  }
  if (/404|410|Not Found|Gone/i.test(raw)) {
    return 'Ye video link expire ho gaya hai. Player mein lecture dubara open karke try karein.';
  }
  if (/timeout|timed out|AbortError/i.test(raw)) {
    return 'Video download mein zyada time lag gaya. Chhoti quality select karke dubara try karein.';
  }
  if (/ENOSPC|ENOMEM|out of memory|No space left/i.test(raw)) {
    return 'Video size bahut bada hai. Chhoti quality (360p/480p) select karke dubara try karein.';
  }
  if (/PEER_ID_INVALID|Could not find the input entity/i.test(raw)) {
    return 'Telegram bot ko ek baar /start bhejein aur phir player mein dubara Get on Telegram tap karein.';
  }
  if (/Invalid|Malformed|Blocked|Cancelled/i.test(stripped)) {
    return 'Video prepare nahi ho paya. Dubara try karein.';
  }
  return 'Video send karne mein dikkat aayi. Player mein dubara Get on Telegram tap karein.';
}

function sanitizeFileBaseName(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9._ -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  return cleaned || 'Lecture';
}

function cleanEnvSecret(raw: string | undefined): string {
  return (raw || '').trim().replace(/^['"]+|['"]+$/g, '').trim();
}

function getBotToken(): string {
  return cleanEnvSecret(process.env.TELEGRAM_BOT_TOKEN);
}

function getMtprotoCredentials(): { apiId: number; apiHash: string } | null {
  const rawId = cleanEnvSecret(process.env.TELEGRAM_API_ID);
  const apiHash = cleanEnvSecret(process.env.TELEGRAM_API_HASH);
  if (!rawId || !apiHash) return null;
  const apiId = Number.parseInt(rawId, 10);
  if (!Number.isFinite(apiId) || apiId <= 0 || apiId > 2147483647) return null;
  if (!/^[a-f0-9]{32}$/i.test(apiHash)) return null;
  return { apiId, apiHash };
}

function getMtprotoConfigIssue(): string | null {
  const rawId = (process.env.TELEGRAM_API_ID || '').trim();
  const apiHash = (process.env.TELEGRAM_API_HASH || '').trim();
  if (!rawId && !apiHash) return null;
  if (!rawId || !apiHash) {
    return 'Both TELEGRAM_API_ID and TELEGRAM_API_HASH are required for 2 GB MTProto uploads.';
  }
  const apiId = Number.parseInt(rawId, 10);
  if (!Number.isFinite(apiId) || apiId <= 0 || apiId > 2147483647) {
    return 'TELEGRAM_API_ID must be a valid 7–8 digit App api_id from my.telegram.org (not a 10-digit User ID). Bot works up to 49 MB until updated.';
  }
  if (!/^[a-f0-9]{32}$/i.test(apiHash)) {
    return 'TELEGRAM_API_HASH must be the 32-character App api_hash from my.telegram.org.';
  }
  return null;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

async function checkPyrogramAvailable(): Promise<boolean> {
  if (pyrogramChecked) return pyrogramInstalled;
  pyrogramChecked = true;
  pyrogramInstalled = await new Promise<boolean>((resolve) => {
    const proc = spawn('python3', ['-c', 'import pyrogram'], {
      shell: false,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve(false);
    }, 3000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
  return pyrogramInstalled;
}

async function fetchBotIdentity(token: string): Promise<{ username: string; firstName: string }> {
  const th = hashToken(token);
  if (
    cachedBotIdentity &&
    cachedBotIdentity.tokenHash === th &&
    Date.now() - cachedBotIdentity.fetchedAt < 10 * 60 * 1000
  ) {
    return {
      username: cachedBotIdentity.username,
      firstName: cachedBotIdentity.firstName,
    };
  }
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/getMe`, {
        signal: AbortSignal.timeout(12000),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        result?: { username?: string; first_name?: string };
        description?: string;
      };
      if (!resp.ok || !json.ok || !json.result?.username) {
        const desc = (json.description || `HTTP ${resp.status}`).replace(/bot[^\s/]+/gi, 'bot***');
        throw new Error(desc);
      }
      cachedBotIdentity = {
        tokenHash: th,
        username: json.result.username,
        firstName: json.result.first_name || json.result.username,
        fetchedAt: Date.now(),
      };
      return {
        username: cachedBotIdentity.username,
        firstName: cachedBotIdentity.firstName,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('Telegram check failed');
      if (/Unauthorized|Not Found|401|404/i.test(lastErr.message)) break;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw lastErr || new Error('Invalid Telegram Bot Token');
}

async function sendBotTextMessage(
  token: string,
  chatId: string,
  text: string,
  replyMarkup?: Record<string, unknown>,
): Promise<number | null> {
  try {
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await resp.json()) as { ok?: boolean; result?: { message_id?: number } };
    return json.ok && json.result?.message_id ? json.result.message_id : null;
  } catch {
    return null;
  }
}

async function editBotTextMessage(
  token: string,
  chatId: string,
  messageId: number,
  text: string,
): Promise<{ ok: boolean; retryAfterSec?: number }> {
  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (resp.status === 429) {
      const json = (await resp.json().catch(() => null)) as {
        parameters?: { retry_after?: number };
      } | null;
      return { ok: false, retryAfterSec: json?.parameters?.retry_after || 3 };
    }
    return { ok: resp.ok };
  } catch {
    return { ok: false };
  }
}

async function deleteBotMessage(token: string, chatId: string, messageId: number): Promise<void> {
  try {
    await fetch(`${TELEGRAM_API_BASE}/bot${token}/deleteMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
      }),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    // non-fatal
  }
}

async function sendBotChatAction(token: string, chatId: string, action: string): Promise<void> {
  try {
    await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendChatAction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, action }),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    // non-fatal
  }
}

const TELEGRAM_ANIM_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function formatEtaShort(etaSec?: number | null): string {
  if (typeof etaSec !== 'number' || !Number.isFinite(etaSec) || etaSec <= 0) return '';
  if (etaSec < 60) return `ETA ${Math.ceil(etaSec)}s`;
  const m = Math.floor(etaSec / 60);
  const s = Math.ceil(etaSec % 60);
  return `ETA ${m}m ${s}s`;
}

function formatTelegramProgressBlock(opts: {
  phase: 'downloading' | 'packaging' | 'uploading' | 'instant';
  title: string;
  qualityLabel?: string;
  isNote?: boolean;
  percent: number;
  speedMbps?: number;
  doneBytes?: number;
  totalBytes?: number;
  etaSec?: number | null;
  tick?: number;
}): string {
  const pct = Math.max(0, Math.min(100, Math.round(opts.percent)));
  const totalBlocks = 12;
  const filledExact = (pct / 100) * totalBlocks;
  const fullBlocks = Math.min(totalBlocks, Math.floor(filledExact));
  const hasLeading = fullBlocks < totalBlocks && pct > 0;
  const emptyBlocks = Math.max(0, totalBlocks - fullBlocks - (hasLeading ? 1 : 0));
  const spinner = TELEGRAM_ANIM_FRAMES[(opts.tick || 0) % TELEGRAM_ANIM_FRAMES.length];
  const leadingChar = (opts.tick || 0) % 2 === 0 ? '▓' : '▒';
  const bar = `[${'█'.repeat(fullBlocks)}${hasLeading ? leadingChar : ''}${'░'.repeat(emptyBlocks)}] ${pct}% ${spinner}`;

  const cleanTitle = opts.title.length > 54 ? `${opts.title.slice(0, 51)}...` : opts.title;
  const qualTag = !opts.isNote && opts.qualityLabel ? ` (${opts.qualityLabel})` : '';
  const heading =
    opts.phase === 'instant'
      ? `⚡ Instant Sending${opts.isNote ? ' PDF' : ''}: ${cleanTitle}${qualTag}`
      : opts.phase === 'packaging'
        ? `📦 Packaging MP4: ${cleanTitle}${qualTag}`
        : opts.phase === 'uploading'
          ? `🚀 Uploading${opts.isNote ? ' PDF' : ' to Telegram'}: ${cleanTitle}${qualTag}`
          : `⚡ Downloading${opts.isNote ? ' PDF' : ''}: ${cleanTitle}${qualTag}`;

  const stats: string[] = [];
  if (typeof opts.speedMbps === 'number' && Number.isFinite(opts.speedMbps) && opts.speedMbps > 0.05) {
    stats.push(`${opts.speedMbps.toFixed(1)} MB/s`);
  }
  if (typeof opts.doneBytes === 'number' && opts.doneBytes > 0) {
    const doneMb = (opts.doneBytes / (1024 * 1024)).toFixed(1);
    if (typeof opts.totalBytes === 'number' && opts.totalBytes >= opts.doneBytes) {
      const totalMb = (opts.totalBytes / (1024 * 1024)).toFixed(1);
      stats.push(`${doneMb} / ${totalMb} MB`);
    } else {
      stats.push(`${doneMb} MB`);
    }
  }
  const etaStr = formatEtaShort(opts.etaSec);
  if (etaStr) stats.push(etaStr);

  if (opts.phase === 'packaging' && stats.length === 0) {
    stats.push('Fast-muxing in RAM...');
  }
  return stats.length > 0 ? `${heading}\n${bar}\n⚡ ${stats.join(' · ')}` : `${heading}\n${bar}`;
}

function updateTelegramProgressNotice(job: InternalJob, text: string, force = false): void {
  const token = getBotToken();
  if (!token || !job.chatId || !job.statusMessageId) return;
  const now = Date.now();
  if (job.rateLimitUntil && now < job.rateLimitUntil) return;
  if (!force && now - job.lastTelegramEditAt < 1150) return;
  job.lastTelegramEditAt = now;
  job.animTick = (job.animTick || 0) + 1;
  void editBotTextMessage(token, job.chatId, job.statusMessageId, text).then((res) => {
    if (res.retryAfterSec && res.retryAfterSec > 0) {
      job.rateLimitUntil = Date.now() + Math.ceil((res.retryAfterSec + 0.5) * 1000);
    }
  });
}

interface IncomingMessageMeta {
  messageId?: number;
  username?: string;
  firstName?: string;
}

async function handleBotAdminAuthAttempt(
  token: string,
  chatId: string,
  candidatePassword: string,
  messageId?: number,
): Promise<void> {
  if (messageId) {
    void deleteBotMessage(token, chatId, messageId);
  }
  const now = Date.now();
  const attempt = adminAuthAttempts.get(chatId);
  if (attempt && now < attempt.resetAt && attempt.count >= 5) {
    await sendBotTextMessage(
      token,
      chatId,
      `⏳ Bahut zyada galat password attempts. 15 minute baad dubara try karein.\n\n${BOT_FOOTER}`,
    );
    return;
  }

  if (verifyBotAdminPassword(candidatePassword)) {
    adminAuthAttempts.delete(chatId);
    awaitingAdminPasswordUntil.delete(chatId);
    if (!botAdminDb.adminChatIds.includes(chatId)) {
      botAdminDb.adminChatIds.push(chatId);
      persistBotAdminDb();
    }
    await sendBotTextMessage(token, chatId, formatBotAdminPanelText());
    return;
  }

  const nextCount = attempt && now < attempt.resetAt ? attempt.count + 1 : 1;
  adminAuthAttempts.set(chatId, {
    count: nextCount,
    resetAt: attempt && now < attempt.resetAt ? attempt.resetAt : now + 15 * 60 * 1000,
  });
  await sendBotTextMessage(
    token,
    chatId,
    `❌ Galat admin password. Dubara try karein (${Math.max(0, 5 - nextCount)} attempts bache hain).\n\n${BOT_FOOTER}`,
  );
}

async function handleBotAdminCommand(
  token: string,
  chatId: string,
  trimmed: string,
  messageId?: number,
): Promise<boolean> {
  // Handle password entry when user previously sent `/admin`
  const waitUntil = awaitingAdminPasswordUntil.get(chatId);
  if (waitUntil && Date.now() < waitUntil && !trimmed.startsWith('/')) {
    await handleBotAdminAuthAttempt(token, chatId, trimmed, messageId);
    return true;
  }
  if (waitUntil && Date.now() >= waitUntil) {
    awaitingAdminPasswordUntil.delete(chatId);
  }

  if (/^\/cancel(?:@\w+)?$/i.test(trimmed)) {
    awaitingAdminPasswordUntil.delete(chatId);
    await sendBotTextMessage(token, chatId, `Cancelled.\n\n${BOT_FOOTER}`);
    return true;
  }

  const adminMatch = /^\/admin(?:@\w+)?(?:\s+(.+))?$/i.exec(trimmed);
  if (adminMatch) {
    const inlinePass = (adminMatch[1] || '').trim();
    if (inlinePass) {
      await handleBotAdminAuthAttempt(token, chatId, inlinePass, messageId);
      return true;
    }
    if (isBotAdmin(chatId)) {
      await sendBotTextMessage(token, chatId, formatBotAdminPanelText());
      return true;
    }
    awaitingAdminPasswordUntil.set(chatId, Date.now() + 5 * 60 * 1000);
    await sendBotTextMessage(
      token,
      chatId,
      `🔐 Admin Panel kholne ke liye password bhejein (ya /cancel karein):\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const isAdminCmd =
    /^\/(setlimit|setnotelimit|userlimit|usernotelimit|addlimit|unlimited|removeunlimited|resetuser|users|adminlogout)(?:@\w+)?(?:\s|$)/i.test(
      trimmed,
    );
  if (!isAdminCmd) return false;

  if (!isBotAdmin(chatId)) {
    await sendBotTextMessage(
      token,
      chatId,
      `🔒 Ye command sirf Admin ke liye hai. Pehle /admin par login karein.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  if (/^\/adminlogout(?:@\w+)?$/i.test(trimmed)) {
    botAdminDb.adminChatIds = botAdminDb.adminChatIds.filter((id) => id !== chatId);
    persistBotAdminDb();
    await sendBotTextMessage(token, chatId, `✅ Admin session logout ho gaya.\n\n${BOT_FOOTER}`);
    return true;
  }

  const setLimitMatch = /^\/setlimit(?:@\w+)?(?:\s+(\d+))?$/i.exec(trimmed);
  if (setLimitMatch) {
    const rawNum = setLimitMatch[1];
    if (!rawNum) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /setlimit <number>\nExample: /setlimit 5\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const nextLimit = Math.min(10000, Math.max(0, Number.parseInt(rawNum, 10)));
    botAdminDb.defaultDailyLimit = nextLimit;
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ Normal users ki daily video limit ab ${nextLimit} videos/day set ho gayi hai.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const setNoteLimitMatch = /^\/setnotelimit(?:@\w+)?(?:\s+(\d+))?$/i.exec(trimmed);
  if (setNoteLimitMatch) {
    const rawNum = setNoteLimitMatch[1];
    if (!rawNum) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /setnotelimit <number>\nExample: /setnotelimit 5\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const nextLimit = Math.min(10000, Math.max(0, Number.parseInt(rawNum, 10)));
    botAdminDb.defaultNotesDailyLimit = nextLimit;
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ Normal users ki daily notes limit ab ${nextLimit} notes/day set ho gayi hai.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const userLimitMatch = /^\/userlimit(?:@\w+)?(?:\s+(\S+)\s+(\d+))?$/i.exec(trimmed);
  if (userLimitMatch && /^\/userlimit/i.test(trimmed)) {
    const [, targetRaw, rawNum] = userLimitMatch;
    if (!targetRaw || !rawNum) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /userlimit <user_id ya @username> <number>\nExample: /userlimit 123456789 10\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const target = resolveUserByIdentifier(targetRaw);
    if (!target) {
      await sendBotTextMessage(
        token,
        chatId,
        `❌ User nahi mila. Numeric User ID ya bot use kar chuke user ka @username dein.\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const nextLimit = Math.min(10000, Math.max(0, Number.parseInt(rawNum, 10)));
    target.customLimit = nextLimit;
    target.unlimited = false;
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ User ${target.chatId}${target.username ? ` (@${target.username})` : ''} ki daily video limit ${nextLimit} videos/day set ho gayi.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const userNoteLimitMatch = /^\/usernotelimit(?:@\w+)?(?:\s+(\S+)\s+(\d+))?$/i.exec(trimmed);
  if (userNoteLimitMatch && /^\/usernotelimit/i.test(trimmed)) {
    const [, targetRaw, rawNum] = userNoteLimitMatch;
    if (!targetRaw || !rawNum) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /usernotelimit <user_id ya @username> <number>\nExample: /usernotelimit 123456789 10\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const target = resolveUserByIdentifier(targetRaw);
    if (!target) {
      await sendBotTextMessage(
        token,
        chatId,
        `❌ User nahi mila. Numeric User ID ya bot use kar chuke user ka @username dein.\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const nextLimit = Math.min(10000, Math.max(0, Number.parseInt(rawNum, 10)));
    target.customNotesLimit = nextLimit;
    target.unlimited = false;
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ User ${target.chatId}${target.username ? ` (@${target.username})` : ''} ki daily notes limit ${nextLimit} notes/day set ho gayi.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const addLimitMatch = /^\/addlimit(?:@\w+)?(?:\s+(\S+)\s+\+?(\d+))?$/i.exec(trimmed);
  if (addLimitMatch && /^\/addlimit/i.test(trimmed)) {
    const [, targetRaw, rawAdd] = addLimitMatch;
    if (!targetRaw || !rawAdd) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /addlimit <user_id ya @username> <+number>\nExample: /addlimit 123456789 3\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const target = resolveUserByIdentifier(targetRaw);
    if (!target) {
      await sendBotTextMessage(
        token,
        chatId,
        `❌ User nahi mila. Numeric User ID ya bot use kar chuke user ka @username dein.\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const delta = Math.min(10000, Math.max(1, Number.parseInt(rawAdd, 10)));
    const baseVid = target.customLimit !== null ? target.customLimit : botAdminDb.defaultDailyLimit;
    const baseNotes =
      target.customNotesLimit !== null ? target.customNotesLimit : botAdminDb.defaultNotesDailyLimit;
    target.customLimit = Math.min(10000, baseVid + delta);
    target.customNotesLimit = Math.min(10000, baseNotes + delta);
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ User ${target.chatId}${target.username ? ` (@${target.username})` : ''} ki daily limit +${delta} badh kar ab ${target.customLimit} videos/day aur ${target.customNotesLimit} notes/day ho gayi.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const unlimitedMatch = /^\/unlimited(?:@\w+)?(?:\s+(\S+))?$/i.exec(trimmed);
  if (unlimitedMatch && /^\/unlimited/i.test(trimmed)) {
    const targetRaw = unlimitedMatch[1];
    if (!targetRaw) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /unlimited <user_id ya @username>\nExample: /unlimited 123456789\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const target = resolveUserByIdentifier(targetRaw);
    if (!target) {
      await sendBotTextMessage(
        token,
        chatId,
        `❌ User nahi mila. Numeric User ID ya @username dein.\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    target.unlimited = true;
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `♾️ User ${target.chatId}${target.username ? ` (@${target.username})` : ''} ko Unlimited Videos + Notes downloads mil gaye hain!\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const remUnlimitedMatch = /^\/removeunlimited(?:@\w+)?(?:\s+(\S+))?$/i.exec(trimmed);
  if (remUnlimitedMatch && /^\/removeunlimited/i.test(trimmed)) {
    const targetRaw = remUnlimitedMatch[1];
    if (!targetRaw) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /removeunlimited <user_id ya @username>\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const target = resolveUserByIdentifier(targetRaw);
    if (!target) {
      await sendBotTextMessage(token, chatId, `❌ User nahi mila.\n\n${BOT_FOOTER}`);
      return true;
    }
    target.unlimited = false;
    target.customLimit = null;
    target.customNotesLimit = null;
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ User ${target.chatId}${target.username ? ` (@${target.username})` : ''} ab normal limit (${botAdminDb.defaultDailyLimit} videos / ${botAdminDb.defaultNotesDailyLimit} notes per day) par wapas aa gaya.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  const resetUserMatch = /^\/resetuser(?:@\w+)?(?:\s+(\S+))?$/i.exec(trimmed);
  if (resetUserMatch && /^\/resetuser/i.test(trimmed)) {
    const targetRaw = resetUserMatch[1];
    if (!targetRaw) {
      await sendBotTextMessage(
        token,
        chatId,
        `Usage: /resetuser <user_id ya @username>\n\n${BOT_FOOTER}`,
      );
      return true;
    }
    const target = resolveUserByIdentifier(targetRaw);
    if (!target) {
      await sendBotTextMessage(token, chatId, `❌ User nahi mila.\n\n${BOT_FOOTER}`);
      return true;
    }
    target.dailyUsed = 0;
    target.dailyNotesUsed = 0;
    target.lastUsageDate = getIstDateKey();
    persistBotAdminDb();
    await sendBotTextMessage(
      token,
      chatId,
      `✅ User ${target.chatId}${target.username ? ` (@${target.username})` : ''} ka aaj ka video & notes download count 0 kar diya gaya.\n\n${BOT_FOOTER}`,
    );
    return true;
  }

  if (/^\/users(?:@\w+)?$/i.test(trimmed)) {
    const today = getIstDateKey();
    const list = Object.values(botAdminDb.users)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, 25);
    if (list.length === 0) {
      await sendBotTextMessage(token, chatId, `Abhi tak koi user record nahi hai.\n\n${BOT_FOOTER}`);
      return true;
    }
    const lines = ['👥 Recent Users (Latest 25):', ''];
    for (const u of list) {
      const vidUsedToday = u.lastUsageDate === today ? u.dailyUsed : 0;
      const noteUsedToday = u.lastUsageDate === today ? u.dailyNotesUsed || 0 : 0;
      const limitLabel =
        isBotAdmin(u.chatId) || u.unlimited
          ? '♾️ Unlimited'
          : `🎬 ${vidUsedToday}/${u.customLimit !== null ? u.customLimit : botAdminDb.defaultDailyLimit} · 📄 ${noteUsedToday}/${u.customNotesLimit !== null ? u.customNotesLimit : botAdminDb.defaultNotesDailyLimit}`;
      const label = [u.firstName, u.username ? `@${u.username}` : ''].filter(Boolean).join(' ');
      lines.push(
        `• ID: ${u.chatId}${label ? ` (${label})` : ''} — ${limitLabel} | Total: ${u.totalDownloads}v / ${u.totalNotesDownloads || 0}n`,
      );
    }
    lines.push('', BOT_FOOTER);
    await sendBotTextMessage(token, chatId, lines.join('\n'));
    return true;
  }

  return false;
}

/**
 * Handles all incoming Telegram bot messages (via MTProto push OR Bot API long-poll):
 * - `/start dl_<token>`: verifies bot daily limit, looks up lecture in server DB, sends MP4 video directly.
 * - `/start`, `/limit`, `/help`, `/admin` and admin limit-management commands.
 */
async function handleIncomingStartCommand(
  chatId: string,
  text: string,
  inputPeer: Api.TypeInputPeer | null,
  meta?: IncomingMessageMeta,
): Promise<void> {
  loadDatabasesOnce();
  if (inputPeer) {
    peerCache.set(chatId, inputPeer);
  }
  const token = getBotToken();
  const trimmed = text.trim();
  if (!trimmed) return;

  // Deduplicate identical incoming updates (e.g. Webhook + MTProto push or reconnect replay)
  const dedupKey = `${chatId}:${meta?.messageId ?? trimmed}`;
  const nowTs = Date.now();
  const prevSeen = processedIncomingKeys.get(dedupKey);
  if (prevSeen && nowTs - prevSeen < 60_000) {
    // Even if Webhook already processed this message, attach freshly arrived MTProto inputPeer
    // to any active/waiting job so 2 GB MTProto upload succeeds immediately!
    if (inputPeer) {
      const m = /^\/start(?:@\w+)?\s+((?:dl|nt|dv1|dn1)_[A-Za-z0-9_-]+)/i.exec(trimmed);
      const sp = m?.[1];
      const existingId = sp ? startParamToJobId.get(sp) : undefined;
      const existingJob = existingId ? jobs.get(existingId) : undefined;
      if (existingJob && !existingJob.cancelled && existingJob.stage !== 'sent' && existingJob.stage !== 'error') {
        existingJob.chatId = chatId;
        existingJob.inputPeer = inputPeer;
        if (existingJob.stage === 'awaiting_start' && existingJob.readyForUpload && !existingJob.uploadStarted) {
          void dispatchUpload(existingJob);
        }
      }
    }
    return;
  }
  processedIncomingKeys.set(dedupKey, nowTs);
  if (processedIncomingKeys.size > 5000) {
    for (const [k, ts] of processedIncomingKeys.entries()) {
      if (nowTs - ts >= 60_000) processedIncomingKeys.delete(k);
    }
  }

  getOrCreateBotUser(chatId, meta);

  // 1. Ensure legacy per-chat WebApp menu button is replaced with native Menu & handle admin commands
  if (token) {
    clearPerChatMenuButtonOnce(token, chatId);
    const handledAdmin = await handleBotAdminCommand(token, chatId, trimmed, meta?.messageId);
    if (handledAdmin) return;
  }

  // 2. User `/limit` or `/help` commands
  if (/^\/limit(?:@\w+)?$/i.test(trimmed) && token) {
    const qv = getUserQuotaStatus(chatId, 'video');
    const qn = getUserQuotaStatus(chatId, 'note');
    const statusLines = qv.isUnlimited
      ? ['♾️ Plan: Unlimited Downloads (Videos + Notes)']
      : [
          `🎬 Videos Today: ${qv.used} / ${qv.limit} (${qv.remaining} left)`,
          `📄 Notes Today: ${qn.used} / ${qn.limit} (${qn.remaining} left)`,
        ];
    await sendBotTextMessage(
      token,
      chatId,
      [`🆔 Your User ID: ${chatId}`, ...statusLines, '', BOT_FOOTER].join('\n'),
    );
    return;
  }

  if (/^\/help(?:@\w+)?$/i.test(trimmed) && token) {
    const qv = getUserQuotaStatus(chatId, 'video');
    const qn = getUserQuotaStatus(chatId, 'note');
    const channelUrl = getTelegramChannelUrl();
    await sendBotTextMessage(
      token,
      chatId,
      [
        '📥 Videos & Notes kaise download karein:',
        '1. Study Ace mein koi bhi lecture ya PDF note open karein.',
        '2. Get on Telegram par tap karein.',
        '3. Telegram khulte hi Start dabayein — video ya PDF direct yahan aa jayega.',
        '',
        qv.isUnlimited
          ? '♾️ Aapka account Unlimited hai.'
          : `📊 Daily Limit: 🎬 ${qv.used}/${qv.limit} Videos · 📄 ${qn.used}/${qn.limit} Notes (har raat 12 AM IST par reset hota hai).`,
        `🆔 Your User ID: ${chatId}`,
        '',
        BOT_FOOTER,
      ].join('\n'),
      {
        inline_keyboard: [[{ text: '📢 Join Study Ace Channel', url: channelUrl }]],
      },
    );
    return;
  }

  const startMatch = /^\/start(?:@\w+)?\s+((?:dl|nt|dv1|dn1)_[A-Za-z0-9_-]+)/i.exec(trimmed);
  if (!startMatch) {
    if ((/^\/start(?:@\w+)?(?:\s+.*)?$/i.test(trimmed) || !trimmed.startsWith('/')) && token) {
      const qv = getUserQuotaStatus(chatId, 'video');
      const qn = getUserQuotaStatus(chatId, 'note');
      const channelUrl = getTelegramChannelUrl();
      const limitBlock = qv.isUnlimited
        ? '♾️ Daily Limit: Unlimited (Videos + Notes)'
        : `📊 Daily Limit:\n🎬 Videos: ${qv.used} / ${qv.limit} used today\n📄 Notes: ${qn.used} / ${qn.limit} used today`;
      await sendBotTextMessage(
        token,
        chatId,
        [
          '👋 Welcome to Study Ace Bot!',
          'Website par kisi bhi Video ya Notes ke "Get on Telegram" button par tap karein — file turant high speed mein yahan mil jayegi.',
          '',
          limitBlock,
          `🆔 Your User ID: ${chatId}`,
          '',
          '📢 Updates & Free Batches ke liye hamara official Telegram Channel join karein:',
          '',
          BOT_FOOTER,
        ].join('\n'),
        {
          inline_keyboard: [[{ text: '📢 Join Official Telegram Channel', url: channelUrl }]],
        },
      );
    }
    return;
  }

  const startParam = startMatch[1];
  const isStatelessToken = startParam.startsWith('dv1_') || startParam.startsWith('dn1_');
  const tokenOwner =
    !isStatelessToken && startParam.length === 17 ? startParam.slice(3, 7).toLowerCase() : null;

  // 3. Look up existing job or server delivery DB record first so we know whether it's a video or note!
  const existingJobId = startParamToJobId.get(startParam);
  const existingJob = existingJobId ? jobs.get(existingJobId) : undefined;
  let record = tokenDb.get(startParam);
  if (!record && !existingJob) {
    reloadTokenDbFromDisk();
    record = tokenDb.get(startParam);
  }
  const mediaType: TelegramMediaType =
    existingJob?.mediaType ||
    record?.mediaType ||
    (startParam.toLowerCase().startsWith('nt_') || startParam.toLowerCase().startsWith('dn1_')
      ? 'note'
      : 'video');

  // Reconstruct stateless dv1_/dn1_ tokens automatically on ANY Cloud Run replica or after container restart!
  if (!existingJob && !record && isStatelessToken) {
    const rebuilt = await reconstructStatelessTokenRecord(startParam);
    if (rebuilt) {
      record = rebuilt;
      tokenDb.set(startParam, rebuilt);
      persistTokenDb();
    }
  }

  // Only ignore legacy tokens created by the OTHER environment (Dev vs Production) when not present locally:
  // first nibble 0-7 = Production, 8-f = Dev. Never silently drop same-environment requests!
  if (!existingJob && !record) {
    if (tokenOwner) {
      const firstNibble = Number.parseInt(tokenOwner[0], 16);
      const isProdToken = Number.isFinite(firstNibble) && firstNibble < 8;
      if (IS_PRODUCTION_ENV && !isProdToken) return;
      if (!IS_PRODUCTION_ENV && isProdToken) return;
    }
    // Brief wait + disk reload in case token write just completed
    await new Promise((r) => setTimeout(r, 600));
    reloadTokenDbFromDisk();
    record = tokenDb.get(startParam);
  }

  // 4. Enforce bot-side daily download limit (2/day videos + 2/day notes for normal users) BEFORE fetching!
  const quota = getUserQuotaStatus(chatId, mediaType);
  if (!quota.allowed) {
    if (token) {
      const kindLabel = mediaType === 'note' ? 'notes' : 'video';
      await sendBotTextMessage(
        token,
        chatId,
        [
          `⚠️ Aaj ki daily ${kindLabel} download limit (${quota.used}/${quota.limit}) poori ho gayi hai.`,
          'Kal 12:00 AM IST par limit automatically reset ho jayegi.',
          '',
          `🆔 Your User ID: ${chatId}`,
          '',
          BOT_FOOTER,
        ].join('\n'),
      );
    }
    return;
  }

  if (existingJob && !existingJob.cancelled && existingJob.stage !== 'error' && existingJob.stage !== 'sent') {
    existingJob.chatId = chatId;
    if (inputPeer) existingJob.inputPeer = inputPeer;
    existingJob.updatedAt = Date.now();
    if (token && !existingJob.statusMessageId) {
      existingJob.statusMessageId = await sendBotTextMessage(
        token,
        chatId,
        existingJob.mediaType === 'note'
          ? `📄 Sending PDF: ${existingJob.title}...`
          : `⚡ Sending: ${existingJob.title} (${existingJob.qualityLabel})...`,
      );
    }
    if (existingJob.readyForUpload && !existingJob.uploadStarted) {
      void dispatchUpload(existingJob);
    }
    return;
  }

  if (!record) {
    if (token) {
      await sendBotTextMessage(
        token,
        chatId,
        `Ye ${mediaType === 'note' ? 'notes' : 'video'} request expire ho gayi hai. Website par dubara Get on Telegram tap karein.\n\n${BOT_FOOTER}`,
      );
    }
    return;
  }

  const bot = token ? await fetchBotIdentity(token).catch(() => null) : null;
  const cached = fileCache.get(record.cacheKey);
  const now = Date.now();
  const jobId = crypto.randomBytes(10).toString('hex');

  const statusMsgId = token
    ? await sendBotTextMessage(
        token,
        chatId,
        formatTelegramProgressBlock({
          phase: cached ? 'instant' : 'downloading',
          title: record.title,
          qualityLabel: record.qualityLabel,
          isNote: mediaType === 'note',
          percent: cached ? 85 : 4,
          tick: 0,
        }),
      )
    : null;

  const job: InternalJob = {
    mediaType,
    jobId,
    startParam,
    deepLink: bot ? `https://t.me/${bot.username}?start=${startParam}` : null,
    botUsername: bot?.username || null,
    stage: cached ? 'uploading' : 'preparing',
    progress: cached ? 75 : 5,
    phaseLabel: cached ? 'Sending instantly...' : mediaType === 'note' ? 'Fetching PDF...' : 'Downloading video...',
    chatId,
    sizeBytes: cached?.sizeBytes ?? null,
    cachedHit: Boolean(cached),
    engineUsed: cached ? 'cache' : null,
    error: null,
    createdAt: now,
    updatedAt: now,
    lectureKey: record.lectureKey,
    cacheKey: record.cacheKey,
    title: record.title,
    subtitle: record.subtitle,
    streamUrl: record.streamUrl,
    extraQuery: record.extraQuery,
    qualityLabel: record.qualityLabel,
    referer: record.referer,
    poster: record.poster,
    durationHintSec: record.durationHintSec,
    clearKeys: sanitizeClearKeysRecord(record.clearKeys),
    batchId: sanitizeStudyHulkParam(record.batchId),
    subjectId: sanitizeStudyHulkParam(record.subjectId),
    childId: sanitizeStudyHulkParam(record.childId),
    workDir: null,
    mp4Path: null,
    thumbPath: null,
    mediaWidth: cached?.width || 1280,
    mediaHeight: cached?.height || 720,
    mediaDurationSec: cached?.durationSec || 0,
    readyForUpload: Boolean(cached),
    uploadStarted: false,
    cancelled: false,
    inputPeer,
    statusMessageId: statusMsgId,
    lastTelegramEditAt: now,
    ffmpegProc: null,
    pyrogramProc: null,
    abortController: new AbortController(),
  };

  jobs.set(jobId, job);
  startParamToJobId.set(startParam, jobId);

  // Run ultra-fast delivery directly to Telegram!
  void (async () => {
    try {
      if (cached) {
        await dispatchUpload(job);
        return;
      }

      // Check if prewarm ALREADY downloaded/started this token when user tapped Get on Telegram!
      const existingAsset = prewarmedAssets.get(startParam);
      if (existingAsset && fs.existsSync(existingAsset.mp4Path)) {
        prewarmedAssets.delete(startParam);
        job.mp4Path = existingAsset.mp4Path;
        job.thumbPath = existingAsset.thumbPath;
        job.sizeBytes = existingAsset.sizeBytes;
        job.mediaDurationSec = existingAsset.durationSec;
        job.mediaWidth = existingAsset.width;
        job.mediaHeight = existingAsset.height;
        job.readyForUpload = true;
        await dispatchUpload(job);
        return;
      }

      const inFlightPrewarm = prewarmPromises.get(startParam);
      if (inFlightPrewarm) {
        // Attach the user's live Telegram status message to the active prewarm job so progress updates immediately!
        const livePrewarmJob = prewarmJobs.get(startParam);
        if (livePrewarmJob) {
          livePrewarmJob.chatId = chatId;
          livePrewarmJob.statusMessageId = statusMsgId;
          livePrewarmJob.lastTelegramEditAt = 0;
          if (livePrewarmJob.progress > 0) {
            job.progress = livePrewarmJob.progress;
            job.speedMbps = livePrewarmJob.speedMbps;
            job.sizeBytes = livePrewarmJob.sizeBytes;
            job.totalBytesEst = livePrewarmJob.totalBytesEst;
            job.etaSec = livePrewarmJob.etaSec;
            job.phaseLabel = livePrewarmJob.phaseLabel;
            updateTelegramProgressNotice(
              livePrewarmJob,
              formatTelegramProgressBlock({
                phase: livePrewarmJob.progress >= 94 ? 'packaging' : 'downloading',
                title: job.title,
                qualityLabel: job.qualityLabel,
                isNote: job.mediaType === 'note',
                percent: livePrewarmJob.progress,
                speedMbps: livePrewarmJob.speedMbps,
                doneBytes: livePrewarmJob.sizeBytes || undefined,
                totalBytes: livePrewarmJob.totalBytesEst || undefined,
                etaSec: livePrewarmJob.etaSec,
                tick: livePrewarmJob.animTick || 1,
              }),
              true,
            );
          }
        }
        try {
          const asset = await inFlightPrewarm;
          prewarmedAssets.delete(startParam);
          if (fs.existsSync(asset.mp4Path)) {
            job.mp4Path = asset.mp4Path;
            job.thumbPath = asset.thumbPath;
            job.sizeBytes = asset.sizeBytes;
            job.mediaDurationSec = asset.durationSec;
            job.mediaWidth = asset.width;
            job.mediaHeight = asset.height;
            job.readyForUpload = true;
            await dispatchUpload(job);
            return;
          }
        } catch {
          // Fall through to fresh download below
        }
      }

      if (job.mediaType === 'note') {
        await downloadNoteToFile(job);
      } else {
        await remuxStreamToMp4(job);
      }
      if (job.cancelled) {
        cleanupJobArtifacts(job);
        return;
      }
      job.readyForUpload = true;
      await dispatchUpload(job);
    } catch (err) {
      console.error('[Telegram Delivery Error - startHandler]', err);
      cleanupJobArtifacts(job);
      const errMsg = sanitizeTelegramError(err);
      job.stage = 'error';
      job.error = errMsg;
      job.updatedAt = Date.now();
      if (token && job.chatId) {
        if (job.statusMessageId) {
          await editBotTextMessage(token, job.chatId, job.statusMessageId, `❌ ${errMsg}`);
        } else {
          await sendBotTextMessage(token, job.chatId, `❌ ${errMsg}`);
        }
      }
    }
  })();
}

async function getWarmMtprotoClient(
  token: string,
  apiId: number,
  apiHash: string,
): Promise<TelegramClient> {
  const th = hashToken(`${token}:${apiId}`);
  if (mtprotoClient && mtprotoClient.connected && mtprotoTokenHash === th) {
    return mtprotoClient;
  }
  if (mtprotoConnectPromise && mtprotoTokenHash === th) {
    return mtprotoConnectPromise;
  }

  mtprotoTokenHash = th;
  mtprotoListenerAttached = false;
  mtprotoConnectPromise = (async () => {
    if (mtprotoClient) {
      try {
        await mtprotoClient.disconnect();
      } catch {
        // ignore
      }
      mtprotoClient = null;
    }

    ensureTmpDir();
    const sessionFile = assertConfinedTmpPath(path.join(TMP_ROOT, `session_${th}.txt`));
    let savedSession = '';
    try {
      if (fs.existsSync(sessionFile)) {
        savedSession = fs.readFileSync(sessionFile, 'utf8').trim();
      }
    } catch {
      savedSession = '';
    }

    let client: TelegramClient | null = null;
    let connectErr: unknown = null;
    // Prefer native raw TCP first in both dev and Cloud Run (3x-5x faster than WebSockets);
    // automatically falls back to WSS only if raw TCP is blocked by the host network.
    const transportOrder = [false, true];
    let sessionToUse = savedSession;
    for (let attempt = 0; attempt < 2 && !client; attempt += 1) {
      for (const useWSS of transportOrder) {
        const candidate = new TelegramClient(new StringSession(sessionToUse), apiId, apiHash, {
          connectionRetries: 3,
          useWSS,
          autoReconnect: true,
          baseLogger: new Logger(LogLevel.ERROR),
        });
        try {
          await candidate.start({
            botAuthToken: token,
          });
          client = candidate;
          mtprotoLastError = null;
          break;
        } catch (err) {
          connectErr = err;
          try {
            await candidate.disconnect();
          } catch {
            // ignore
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (/AUTH_KEY_DUPLICATED|AUTH_KEY_UNREGISTERED|SESSION_REVOKED/i.test(msg)) {
            // Stale session file shared across containers — wipe and retry with fresh session
            sessionToUse = '';
            safeUnlink(sessionFile);
            break;
          }
          if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD|ACCESS_TOKEN_INVALID|PHONE_NUMBER_INVALID/i.test(msg)) {
            attempt = 2;
            break;
          }
        }
      }
      if (!sessionToUse && savedSession) {
        savedSession = '';
      } else {
        break;
      }
    }

    if (!client) {
      const rawMsg =
        connectErr instanceof Error ? connectErr.message : String(connectErr || 'MTProto connect failed');
      mtprotoLastError = rawMsg.slice(0, 220);
      throw new Error(mtprotoLastError);
    }

    try {
      const exportedRaw = client.session.save() as unknown;
      const exported = typeof exportedRaw === 'string' ? exportedRaw.trim() : '';
      if (exported) {
        fs.writeFileSync(sessionFile, exported, { mode: 0o600 });
      }
    } catch {
      // non-fatal
    }

    if (!mtprotoListenerAttached) {
      mtprotoListenerAttached = true;
      client.addEventHandler(
        async (event: NewMessageEvent) => {
          try {
            const msg = event.message;
            if (!msg || !msg.message) return;
            const text = msg.message.trim();
            if (!text) return;
            const chatIdRaw = msg.chatId?.toString() || msg.senderId?.toString() || '';
            if (!chatIdRaw) return;
            let resolvedPeer: Api.TypeInputPeer | null = null;
            let username: string | undefined;
            let firstName: string | undefined;
            try {
              resolvedPeer = await client.getInputEntity(msg.peerId);
            } catch {
              try {
                const inputChat = await msg.getInputChat();
                resolvedPeer = inputChat ? await client.getInputEntity(inputChat) : null;
              } catch {
                resolvedPeer = null;
              }
            }
            try {
              const sender = await msg.getSender();
              if (sender && 'username' in sender && typeof sender.username === 'string') {
                username = sender.username;
              }
              if (sender && 'firstName' in sender && typeof sender.firstName === 'string') {
                firstName = sender.firstName;
              }
            } catch {
              // optional metadata
            }
            await handleIncomingStartCommand(chatIdRaw, text, resolvedPeer, {
              messageId: typeof msg.id === 'number' ? msg.id : undefined,
              username,
              firstName,
            });
          } catch {
            // keep listener alive
          }
        },
        new NewMessage({ incoming: true }),
      );
    }

    mtprotoClient = client;
    // Immediately pre-warm 8 parallel TCP upload sockets in the background so uploads start in 0ms!
    void ensureWarmUploadPool(client, MTPROTO_UPLOAD_POOL_SIZE).catch(() => {});
    return client;
  })().catch((err) => {
    mtprotoConnectPromise = null;
    mtprotoLastError = err instanceof Error ? err.message.slice(0, 220) : 'MTProto connection failed';
    throw err;
  });

  return mtprotoConnectPromise;
}

async function clearWarmUploadPool(): Promise<void> {
  const existing = warmUploadPool;
  warmUploadPool = null;
  warmUploadPoolPromise = null;
  if (existing && existing.senders.length > 0) {
    await Promise.allSettled(existing.senders.map((s) => s.disconnect().catch(() => {})));
  }
}

/**
 * Maintains a persistent, pre-warmed pool of parallel TCP MTProtoSender sockets to Telegram's media DC.
 * Each socket runs InvokeWithLayer(InitConnection(help.GetConfig)) once on connect so Telegram DC
 * accepts SaveBigFilePart immediately at 0ms cold-start with zero CONNECTION_NOT_INITED stalls!
 */
async function ensureWarmUploadPool(
  targetClient: TelegramClient,
  desiredSockets = MTPROTO_UPLOAD_POOL_SIZE,
): Promise<MTProtoSender[]> {
  const dcId = targetClient.session.dcId;
  const authKey = targetClient.session.getAuthKey(dcId);
  if (!authKey || !authKey.getKey()) return [];

  if (warmUploadPool && (warmUploadPool.dcId !== dcId || warmUploadPool.tokenHash !== mtprotoTokenHash)) {
    await clearWarmUploadPool();
  }

  const healthy = warmUploadPool
    ? warmUploadPool.senders.filter((s) => s && s.isConnected())
    : [];
  if (warmUploadPool) {
    warmUploadPool.senders = healthy;
  }
  if (healthy.length >= desiredSockets) {
    return healthy.slice(0, desiredSockets);
  }
  if (warmUploadPoolPromise) {
    const waited = await warmUploadPoolPromise.catch(() => healthy);
    return waited.filter((s) => s && s.isConnected()).slice(0, desiredSockets);
  }

  const internalClient = targetClient as unknown as {
    _connection: new (args: Record<string, unknown>) => unknown;
    _proxy?: unknown;
    testServers?: boolean;
    networkSocket?: unknown;
    _timeout?: number;
    apiId?: number;
  };
  if (typeof internalClient._connection !== 'function') return healthy;

  const missingCount = Math.max(0, desiredSockets - healthy.length);
  if (missingCount === 0) return healthy;

  warmUploadPoolPromise = (async () => {
    let dc: { ipAddress: string; port: number };
    try {
      dc = await targetClient.getDC(dcId, true);
    } catch {
      return healthy;
    }

    const creds = getMtprotoCredentials();
    const apiIdForInit = internalClient.apiId || creds?.apiId || 0;

    const results = await Promise.allSettled(
      Array.from({ length: missingCount }, async () => {
        const sender = new MTProtoSender(authKey, {
          logger: new Logger(LogLevel.ERROR),
          dcId,
          retries: 2,
          delay: 250,
          autoReconnect: true,
          connectTimeout: Math.min(8, internalClient._timeout || 8),
          authKeyCallback: () => {},
          isMainSender: false,
          client: targetClient,
          securityChecks: false,
          reconnectRetries: 2,
          _exportedSenderPromises: new Map(),
        });
        const conn = new internalClient._connection({
          ip: dc.ipAddress,
          port: dc.port,
          dcId,
          loggers: new Logger(LogLevel.ERROR),
          proxy: internalClient._proxy,
          testServers: internalClient.testServers,
          socket: internalClient.networkSocket,
        });
        await Promise.race([
          sender.connect(conn as Parameters<MTProtoSender['connect']>[0], false),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('Upload socket connect timeout')), 5500),
          ),
        ]);
        sender.dcId = dcId;
        sender.userDisconnected = false;

        // Initialize the new TCP session once with InvokeWithLayer + InitConnection so SaveBigFilePart works immediately
        if (apiIdForInit > 0) {
          try {
            await Promise.race([
              sender.send(
                new Api.InvokeWithLayer({
                  layer: MTPROTO_LAYER,
                  query: new Api.InitConnection({
                    apiId: apiIdForInit,
                    deviceModel: 'StudyAce Engine',
                    systemVersion: 'Linux',
                    appVersion: '2.0',
                    systemLangCode: 'en',
                    langPack: '',
                    langCode: 'en',
                    query: new Api.help.GetConfig(),
                  }),
                }),
              ),
              new Promise<void>((resolve) => setTimeout(resolve, 3500)),
            ]);
          } catch {
            // Non-fatal: DC may already have authKey initialized
          }
        }
        return sender;
      }),
    );

    const fresh: MTProtoSender[] = [...healthy];
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value && r.value.isConnected()) {
        fresh.push(r.value);
      }
    }
    warmUploadPool = { dcId, tokenHash: mtprotoTokenHash, senders: fresh };
    return fresh;
  })().finally(() => {
    warmUploadPoolPromise = null;
  });

  const all = await warmUploadPoolPromise;
  return all.filter((s) => s && s.isConnected()).slice(0, desiredSockets);
}

function ensureAlwaysOnBotApiPoller(): void {
  if (webhookVerifiedPublic) return;
  if (botApiPollerRunning) return;
  const token = getBotToken();
  if (!token) return;
  botApiPollerRunning = true;

  const loop = async () => {
    try {
      await ensureBrokenWebhookCleared(token);
      while (botApiPollerRunning) {
        if (webhookVerifiedPublic) break;
        const currentToken = getBotToken();
        if (!currentToken) break;

        try {
          const pollSec = IS_PRODUCTION_ENV ? 20 : 12;
          const url = `${TELEGRAM_API_BASE}/bot${currentToken}/getUpdates?timeout=${pollSec}&offset=${lastUpdateOffset}&allowed_updates=${encodeURIComponent(
            JSON.stringify(['message']),
          )}`;
          const resp = await fetch(url, { signal: AbortSignal.timeout((pollSec + 8) * 1000) });
          const json = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            error_code?: number;
            description?: string;
            result?: Array<{
              update_id: number;
              message?: {
                message_id?: number;
                chat?: { id?: number | string; username?: string; first_name?: string };
                from?: { username?: string; first_name?: string };
                text?: string;
              };
            }>;
          };
          if (json.ok && Array.isArray(json.result)) {
            for (const upd of json.result) {
              if (upd.update_id >= lastUpdateOffset) {
                lastUpdateOffset = upd.update_id + 1;
              }
              const text = (upd.message?.text || '').trim();
              const chatIdRaw = upd.message?.chat?.id;
              if (!text || chatIdRaw === undefined || chatIdRaw === null) continue;
              void handleIncomingStartCommand(String(chatIdRaw), text, null, {
                messageId: upd.message?.message_id,
                username: upd.message?.from?.username || upd.message?.chat?.username,
                firstName: upd.message?.from?.first_name || upd.message?.chat?.first_name,
              });
            }
          } else if (resp.status === 409 || json.error_code === 409) {
            const desc = String(json.description || '').toLowerCase();
            if (desc.includes('webhook')) {
              // Only delete BROKEN webhooks (ais-dev/ais-pre/localhost/error); NEVER delete a healthy custom production webhook!
              await ensureBrokenWebhookCleared(currentToken, false);
              await new Promise((r) => setTimeout(r, IS_PRODUCTION_ENV ? 8000 : 30000));
            } else {
              // Another active server instance is currently polling — back off gently while MTProto also listens
              await new Promise((r) => setTimeout(r, IS_PRODUCTION_ENV ? 2500 : 12000));
            }
          } else {
            await new Promise((r) => setTimeout(r, 2000));
          }
        } catch {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    } finally {
      botApiPollerRunning = false;
    }
  };

  void loop();
}

export async function warmTelegramBot(): Promise<void> {
  loadDatabasesOnce();
  const token = getBotToken();
  if (!token) return;
  try {
    await fetchBotIdentity(token);
  } catch {
    return;
  }
  void configureBotMenuAndCommands(token);
  // Always clear broken webhooks & run Bot API getUpdates in parallel with MTProto so /start NEVER stays silent!
  await ensureBrokenWebhookCleared(token);
  ensureAlwaysOnBotApiPoller();
  const mtproto = getMtprotoCredentials();
  if (mtproto) {
    void getWarmMtprotoClient(token, mtproto.apiId, mtproto.apiHash).catch(() => {});
  }
}

export async function getTelegramStatus(): Promise<TelegramBotStatus> {
  loadDatabasesOnce();
  const token = getBotToken();
  const mtproto = getMtprotoCredentials();
  const pyroAvail = await checkPyrogramAvailable();
  const preferredEngine = (process.env.TELEGRAM_ENGINE || 'mtproto').trim().toLowerCase();

  if (!token) {
    return {
      configured: false,
      mtprotoEnabled: false,
      mtprotoConnected: false,
      pyrogramAvailable: pyroAvail,
      engine: 'unconfigured',
      maxSizeMb: 0,
      botUsername: null,
      botName: null,
      setupHint:
        'Add TELEGRAM_BOT_TOKEN (plus TELEGRAM_API_ID and TELEGRAM_API_HASH for 2 GB uploads) in Settings → Secrets.',
    };
  }

  let botUsername: string | null = null;
  let botName: string | null = null;
  try {
    const id = await fetchBotIdentity(token);
    botUsername = id.username;
    botName = id.firstName;
    void configureBotMenuAndCommands(token);
  } catch (err) {
    const safeReason = (err instanceof Error ? err.message : '')
      .replace(/bot[^\s/]+/gi, 'bot***')
      .replace(/https?:\/\/\S+/gi, '')
      .trim()
      .slice(0, 80);
    return {
      configured: false,
      mtprotoEnabled: Boolean(mtproto),
      mtprotoConnected: false,
      pyrogramAvailable: pyroAvail,
      engine: 'unconfigured',
      maxSizeMb: 0,
      botUsername: null,
      botName: null,
      setupHint: safeReason
        ? `TELEGRAM_BOT_TOKEN could not be verified (${safeReason}). Please check the token in Secrets.`
        : 'TELEGRAM_BOT_TOKEN could not be verified with Telegram. Please check the token in Secrets.',
    };
  }

  ensureAlwaysOnBotApiPoller();
  if (mtproto && (!mtprotoClient || !mtprotoClient.connected)) {
    void getWarmMtprotoClient(token, mtproto.apiId, mtproto.apiHash).catch(() => {});
  }

  const usePyrogram = Boolean(mtproto) && pyroAvail && preferredEngine === 'pyrogram';
  const mtprotoEnabled = Boolean(mtproto);
  const configIssue = getMtprotoConfigIssue();
  const engine: TelegramBotStatus['engine'] = usePyrogram
    ? 'pyrogram'
    : mtprotoEnabled
      ? 'mtproto'
      : 'bot-api';

  return {
    configured: true,
    mtprotoEnabled,
    mtprotoConnected: Boolean(mtprotoClient && mtprotoClient.connected),
    mtprotoError: mtprotoClient?.connected ? null : mtprotoLastError || configIssue,
    pyrogramAvailable: pyroAvail,
    engine,
    maxSizeMb: mtprotoEnabled ? 2000 : 49,
    botUsername,
    botName,
    setupHint: mtprotoEnabled
      ? null
      : configIssue ||
        'Add TELEGRAM_API_ID and TELEGRAM_API_HASH from my.telegram.org in Secrets for 2 GB uploads.',
  };
}

/**
 * Registers a video request in the server delivery database and returns a ready 1-tap Telegram bot deep link.
 * Called silently when the Download modal opens or quality changes so tapping "Get on Telegram" opens Telegram immediately!
 */
export async function prepareTelegramToken(
  req: TelegramDeliveryRequest,
): Promise<TelegramPreparedToken> {
  loadDatabasesOnce();
  const token = getBotToken();
  if (!token) {
    throw new Error('Telegram bot is not configured yet.');
  }
  const cleanStreamUrl = unwrapProxyMediaUrl(req.streamUrl);
  validateExternalHttpUrl(cleanStreamUrl);

  const bot = await fetchBotIdentity(token);
  const mtproto = getMtprotoCredentials();
  // Always ensure Bot API poller is awake immediately so /start responds in <200ms!
  ensureAlwaysOnBotApiPoller();
  if (mtproto && (!mtprotoClient || !mtprotoClient.connected)) {
    // Race MTProto warm-up briefly (1.8s) so deep link opens fast while MTProto finishes connecting
    await Promise.race([
      getWarmMtprotoClient(token, mtproto.apiId, mtproto.apiHash).catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 1800)),
    ]);
  } else if (mtproto && mtprotoClient && mtprotoClient.connected) {
    // Keep the 8-socket parallel TCP upload pool hot before the user even taps Start
    void ensureWarmUploadPool(mtprotoClient, MTPROTO_UPLOAD_POOL_SIZE).catch(() => {});
  }

  const mediaType: TelegramMediaType = req.mediaType === 'note' ? 'note' : 'video';
  const qualityLabel = (req.qualityLabel || (mediaType === 'note' ? 'PDF' : 'HD')).trim().slice(0, 24);
  const lectureKey = (req.lectureKey || cleanStreamUrl).trim().slice(0, 256);
  const cacheKey =
    mediaType === 'note'
      ? `note1::${lectureKey}`
      : `v2::${lectureKey}::${qualityLabel.toLowerCase()}`;
  const statelessParam =
    mediaType === 'note'
      ? tryEncodeStatelessPdfParam(cleanStreamUrl)
      : tryEncodeStatelessVideoParam(req);
  const startParam =
    statelessParam ||
    `${mediaType === 'note' ? 'nt_' : 'dl_'}${INSTANCE_ID}${crypto.randomBytes(5).toString('hex')}`;

  const record: StoredTokenRecord = {
    mediaType,
    startParam,
    lectureKey,
    cacheKey,
    title: (req.title || (mediaType === 'note' ? 'Class Notes' : 'Lecture')).trim().slice(0, 180),
    subtitle: (req.subtitle || '').trim().slice(0, 140),
    streamUrl: cleanStreamUrl,
    extraQuery: (req.extraQuery || '').trim().slice(0, 2048),
    qualityLabel,
    referer: (req.referer || '').trim(),
    poster: (req.poster || '').trim(),
    durationHintSec:
      Number.isFinite(req.durationSec) && (req.durationSec || 0) > 0 ? Number(req.durationSec) : 0,
    clearKeys: sanitizeClearKeysRecord(req.clearKeys),
    batchId: sanitizeStudyHulkParam(req.batchId),
    subjectId: sanitizeStudyHulkParam(req.subjectId),
    childId: sanitizeStudyHulkParam(req.childId),
    createdAt: Date.now(),
  };

  tokenDb.set(startParam, record);
  persistTokenDb();

  return {
    startParam,
    deepLink: `https://t.me/${bot.username}?start=${startParam}`,
    botUsername: bot.username,
    cachedHit: fileCache.has(cacheKey),
    mtprotoEnabled: Boolean(mtproto),
    maxSizeMb: mtproto ? 2000 : 49,
  };
}

/**
 * Starts high-speed parallel downloading & packaging the exact millisecond the user taps "Get on Telegram",
 * so the video or PDF note is already ready or halfway done by the time Telegram finishes opening!
 */
export function prewarmTelegramToken(startParam: string): boolean {
  loadDatabasesOnce();
  if (!/^(?:dl|nt|dv1|dn1)_[A-Za-z0-9_-]{8,58}$/i.test(startParam)) return false;
  const record = tokenDb.get(startParam);
  if (!record) return false;
  if (fileCache.has(record.cacheKey)) return true; // already cached in Telegram!
  if (prewarmPromises.has(startParam) || prewarmedAssets.has(startParam)) return true;
  if (prewarmPromises.size >= MAX_CONCURRENT_JOBS) return false;

  const mediaType: TelegramMediaType =
    record.mediaType ||
    (startParam.toLowerCase().startsWith('nt_') || startParam.toLowerCase().startsWith('dn1_')
      ? 'note'
      : 'video');

  const dummyJob: InternalJob = {
    mediaType,
    jobId: `pw_${startParam}`,
    startParam,
    deepLink: null,
    botUsername: null,
    stage: 'preparing',
    progress: 0,
    phaseLabel: 'Prewarming...',
    chatId: null,
    sizeBytes: null,
    cachedHit: false,
    engineUsed: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lectureKey: record.lectureKey,
    cacheKey: record.cacheKey,
    title: record.title,
    subtitle: record.subtitle,
    streamUrl: record.streamUrl,
    extraQuery: record.extraQuery,
    qualityLabel: record.qualityLabel,
    referer: record.referer,
    poster: record.poster,
    durationHintSec: record.durationHintSec,
    clearKeys: sanitizeClearKeysRecord(record.clearKeys),
    batchId: sanitizeStudyHulkParam(record.batchId),
    subjectId: sanitizeStudyHulkParam(record.subjectId),
    childId: sanitizeStudyHulkParam(record.childId),
    workDir: null,
    mp4Path: null,
    thumbPath: null,
    mediaWidth: 1280,
    mediaHeight: 720,
    mediaDurationSec: 0,
    readyForUpload: false,
    uploadStarted: false,
    cancelled: false,
    inputPeer: null,
    statusMessageId: null,
    lastTelegramEditAt: 0,
    ffmpegProc: null,
    pyrogramProc: null,
    abortController: new AbortController(),
  };

  prewarmJobs.set(startParam, dummyJob);
  const promise = (async (): Promise<PreparedMediaAsset> => {
    try {
      const filePath =
        mediaType === 'note' ? await downloadNoteToFile(dummyJob) : await remuxStreamToMp4(dummyJob);
      const asset: PreparedMediaAsset = {
        mediaType,
        mp4Path: filePath,
        thumbPath: dummyJob.thumbPath,
        sizeBytes: dummyJob.sizeBytes || fs.statSync(filePath).size,
        durationSec: dummyJob.mediaDurationSec,
        width: dummyJob.mediaWidth,
        height: dummyJob.mediaHeight,
        createdAt: Date.now(),
      };
      prewarmedAssets.set(startParam, asset);
      // Auto-clean unclaimed prewarmed asset after 8 minutes
      setTimeout(() => {
        const cur = prewarmedAssets.get(startParam);
        if (cur && cur.mp4Path === asset.mp4Path) {
          prewarmedAssets.delete(startParam);
          safeUnlink(asset.mp4Path);
          safeUnlink(asset.thumbPath);
        }
      }, 8 * 60 * 1000);
      return asset;
    } catch (err) {
      cleanupJobArtifacts(dummyJob);
      throw err;
    } finally {
      prewarmPromises.delete(startParam);
      prewarmJobs.delete(startParam);
    }
  })();

  promise.catch(() => {});
  prewarmPromises.set(startParam, promise);
  return true;
}

export interface TelegramLiveProgressSnapshot {
  found: boolean;
  startParam: string;
  stage: TelegramDeliveryStage;
  percent: number;
  speedMbps: number;
  downloadedBytes: number;
  totalBytes: number;
  etaSec: number | null;
  phaseLabel: string;
  engineUsed: 'cache' | 'pyrogram' | 'mtproto' | 'bot-api' | null;
  error: string | null;
  cachedHit: boolean;
  title: string;
  qualityLabel: string;
  mediaType: TelegramMediaType;
  animTick: number;
}

/**
 * Returns real-time live progress for a startParam (checking active delivery job, active prewarm job,
 * completed prewarmed asset, or instant cache hit) to power the animated block progress bar in the UI.
 */
export function getTelegramTokenLiveProgress(startParam: string): TelegramLiveProgressSnapshot {
  loadDatabasesOnce();
  const cleanParam = String(startParam || '').trim();
  const record = tokenDb.get(cleanParam);
  const jobId = startParamToJobId.get(cleanParam);
  const activeJob = jobId ? jobs.get(jobId) : undefined;
  const activePrewarm = prewarmJobs.get(cleanParam);

  if (activeJob) {
    // If activeJob is waiting on an in-flight prewarm, mirror the live prewarm telemetry
    const telemetrySrc =
      activeJob.stage === 'preparing' && activePrewarm && activePrewarm.progress > activeJob.progress
        ? activePrewarm
        : activeJob;
    return {
      found: true,
      startParam: cleanParam,
      stage: activeJob.stage,
      percent: Math.max(0, Math.min(100, Math.round(telemetrySrc.progress || 0))),
      speedMbps: Number((telemetrySrc.speedMbps || 0).toFixed(1)),
      downloadedBytes: telemetrySrc.sizeBytes || 0,
      totalBytes: telemetrySrc.totalBytesEst || telemetrySrc.sizeBytes || 0,
      etaSec: telemetrySrc.etaSec ?? null,
      phaseLabel: telemetrySrc.phaseLabel || activeJob.phaseLabel,
      engineUsed: activeJob.engineUsed,
      error: activeJob.error,
      cachedHit: activeJob.cachedHit,
      title: activeJob.title,
      qualityLabel: activeJob.qualityLabel,
      mediaType: activeJob.mediaType,
      animTick: telemetrySrc.animTick || 0,
    };
  }

  if (activePrewarm) {
    return {
      found: true,
      startParam: cleanParam,
      stage: 'preparing',
      percent: Math.max(2, Math.min(99, Math.round(activePrewarm.progress || 2))),
      speedMbps: Number((activePrewarm.speedMbps || 0).toFixed(1)),
      downloadedBytes: activePrewarm.sizeBytes || 0,
      totalBytes: activePrewarm.totalBytesEst || activePrewarm.sizeBytes || 0,
      etaSec: activePrewarm.etaSec ?? null,
      phaseLabel: activePrewarm.phaseLabel || 'Downloading...',
      engineUsed: null,
      error: activePrewarm.error,
      cachedHit: false,
      title: activePrewarm.title,
      qualityLabel: activePrewarm.qualityLabel,
      mediaType: activePrewarm.mediaType,
      animTick: activePrewarm.animTick || 0,
    };
  }

  const readyAsset = prewarmedAssets.get(cleanParam);
  if (readyAsset) {
    return {
      found: true,
      startParam: cleanParam,
      stage: 'awaiting_start',
      percent: 100,
      speedMbps: 0,
      downloadedBytes: readyAsset.sizeBytes,
      totalBytes: readyAsset.sizeBytes,
      etaSec: 0,
      phaseLabel: 'Ready! Tap Start in Telegram',
      engineUsed: null,
      error: null,
      cachedHit: false,
      title: record?.title || 'Lecture',
      qualityLabel: record?.qualityLabel || 'HD',
      mediaType: readyAsset.mediaType,
      animTick: 0,
    };
  }

  if (record) {
    const cached = fileCache.get(record.cacheKey);
    const mediaType: TelegramMediaType =
      record.mediaType || (cleanParam.toLowerCase().startsWith('nt_') ? 'note' : 'video');
    return {
      found: true,
      startParam: cleanParam,
      stage: cached ? 'awaiting_start' : 'queued',
      percent: cached ? 100 : 4,
      speedMbps: 0,
      downloadedBytes: cached?.sizeBytes || 0,
      totalBytes: cached?.sizeBytes || 0,
      etaSec: cached ? 0 : null,
      phaseLabel: cached ? 'Instant Cache Ready! Tap Start in Telegram' : 'Starting fast download...',
      engineUsed: cached ? 'cache' : null,
      error: null,
      cachedHit: Boolean(cached),
      title: record.title,
      qualityLabel: record.qualityLabel,
      mediaType,
      animTick: 0,
    };
  }

  return {
    found: false,
    startParam: cleanParam,
    stage: 'error',
    percent: 0,
    speedMbps: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    etaSec: null,
    phaseLabel: 'Token expired',
    engineUsed: null,
    error: 'Request expired. Please tap Get on Telegram again.',
    cachedHit: false,
    title: 'Lecture',
    qualityLabel: 'HD',
    mediaType: 'video',
    animTick: 0,
  };
}

/**
 * Keeps the Cloud Run HTTP request alive while prewarm downloads AND while the user switches to
 * Telegram and taps Start — preventing Cloud Run from throttling container CPU to 0% mid-delivery!
 * Calls `onHeartbeat` every 2s so chunked HTTP responses never get dropped by Cloud Load Balancers.
 */
export async function waitForTelegramPrewarm(
  startParam: string,
  maxWaitMs = 260_000,
  onHeartbeat?: () => void,
): Promise<{ started: boolean; delivered: boolean }> {
  const started = prewarmTelegramToken(startParam);
  const token = getBotToken();
  const mtproto = getMtprotoCredentials();
  if (token) {
    void ensureBrokenWebhookCleared(token);
    ensureAlwaysOnBotApiPoller();
  }
  if (token && mtproto && (!mtprotoClient || !mtprotoClient.connected)) {
    await Promise.race([
      getWarmMtprotoClient(token, mtproto.apiId, mtproto.apiHash).catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  } else if (mtproto && mtprotoClient && mtprotoClient.connected) {
    void ensureWarmUploadPool(mtprotoClient, MTPROTO_UPLOAD_POOL_SIZE).catch(() => {});
  }
  if (!started || !IS_PRODUCTION_ENV) {
    return { started, delivered: false };
  }

  const deadline = Date.now() + Math.max(5_000, Math.min(maxWaitMs, 280_000));
  let lastBeatAt = Date.now();
  while (Date.now() < deadline) {
    const jobId = startParamToJobId.get(startParam);
    const job = jobId ? jobs.get(jobId) : undefined;
    if (job && (job.stage === 'sent' || job.stage === 'error' || job.stage === 'cancelled')) {
      return { started, delivered: job.stage === 'sent' };
    }
    const now = Date.now();
    if (onHeartbeat && now - lastBeatAt >= 2000) {
      lastBeatAt = now;
      try {
        onHeartbeat();
      } catch {
        // client disconnected
      }
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return { started, delivered: false };
}

export function getTelegramWebhookSecret(): string {
  const token = getBotToken();
  if (!token) return '';
  return crypto.createHash('sha256').update(`${token}:studyace-wh-v1`).digest('hex').slice(0, 24);
}

export function verifyTelegramWebhookSecret(candidate: string): boolean {
  const expected = getTelegramWebhookSecret();
  const provided = String(candidate || '').trim();
  if (!expected || !provided || expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(provided, 'utf8'));
}

export async function maybeRegisterPublicWebhook(origin: string): Promise<void> {
  const token = getBotToken();
  const secret = getTelegramWebhookSecret();
  if (!token || !secret) return;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return;
  }
  if (parsed.protocol !== 'https:') return;
  const host = parsed.hostname.toLowerCase();
  // AI Studio's ais-dev-* and ais-pre-* proxies put /__cookie_check.html (HTTP 302) in front of
  // unauthenticated requests, which blocks Telegram webhook POSTs and breaks getUpdates with 409!
  // Never register webhooks on ais-dev-*, ais-pre-*, or localhost; clear stale webhooks instead.
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.startsWith('ais-dev-') ||
    host.startsWith('ais-pre-')
  ) {
    await ensureBrokenWebhookCleared(token);
    ensureAlwaysOnBotApiPoller();
    return;
  }
  const webhookUrl = `${parsed.origin}/api/telegram/webhook/${secret}`;
  if (registeredWebhookUrl === webhookUrl && webhookVerifiedPublic) return;

  // Verify the origin is genuinely reachable without an auth/cookie interstitial before setting webhook
  try {
    const probeResp = await fetch(`${parsed.origin}/api/telegram/webhook-probe`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (probeResp.status !== 200) {
      await ensureBrokenWebhookCleared(token);
      ensureAlwaysOnBotApiPoller();
      return;
    }
    const probeJson = (await probeResp.json().catch(() => null)) as { ok?: boolean; reachable?: boolean } | null;
    if (!probeJson?.ok || !probeJson?.reachable) {
      await ensureBrokenWebhookCleared(token);
      ensureAlwaysOnBotApiPoller();
      return;
    }
  } catch {
    await ensureBrokenWebhookCleared(token);
    ensureAlwaysOnBotApiPoller();
    return;
  }

  registeredWebhookUrl = webhookUrl;
  try {
    const setResp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        max_connections: 100,
        allowed_updates: ['message'],
        drop_pending_updates: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const setJson = (await setResp.json().catch(() => null)) as { ok?: boolean } | null;
    webhookVerifiedPublic = Boolean(setResp.ok && setJson?.ok);
  } catch {
    registeredWebhookUrl = '';
    webhookVerifiedPublic = false;
  }
}

export async function handleTelegramWebhookUpdate(update: unknown): Promise<void> {
  if (!update || typeof update !== 'object') return;
  const msg = (update as {
    message?: {
      message_id?: number;
      chat?: { id?: number | string; username?: string; first_name?: string };
      from?: { username?: string; first_name?: string };
      text?: string;
    };
  }).message;
  const text = (msg?.text || '').trim();
  const chatIdRaw = msg?.chat?.id;
  if (!text || chatIdRaw === undefined || chatIdRaw === null) return;

  await handleIncomingStartCommand(String(chatIdRaw), text, null, {
    messageId: msg?.message_id,
    username: msg?.from?.username || msg?.chat?.username,
    firstName: msg?.from?.first_name || msg?.chat?.first_name,
  });

  // Hold Cloud Run webhook briefly (max 18s — safely under Telegram's 60s webhook timeout so Telegram
  // NEVER stalls or backs up the bot update queue under 10k+ concurrent users!).
  const startMatch = /^\/start(?:@\w+)?\s+((?:dl|nt|dv1|dn1)_[A-Za-z0-9_-]+)/i.exec(text);
  if (startMatch?.[1]) {
    const deadline = Date.now() + 18_000;
    while (Date.now() < deadline) {
      const jobId = startParamToJobId.get(startMatch[1]);
      const job = jobId ? jobs.get(jobId) : undefined;
      if (!job || job.stage === 'sent' || job.stage === 'error' || job.stage === 'cancelled') {
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

interface FetchHeaderProfile {
  referer: string | null;
  origin: string | null;
}

function buildHeaderProfiles(parsedUrl: URL, hintReferer: string): FetchHeaderProfile[] {
  const profiles: FetchHeaderProfile[] = [];
  const seen = new Set<string>();
  const add = (referer: string | null, origin: string | null) => {
    const r = referer ? sanitizeHeaderValue(referer) : null;
    const o = origin ? sanitizeHeaderValue(origin) : null;
    const key = `${r || ''}|${o || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    profiles.push({ referer: r, origin: o });
  };

  const host = parsedUrl.hostname.toLowerCase();
  const isDe5 = host.endsWith('.de5.net');

  if (hintReferer) {
    try {
      const refUrl = new URL(hintReferer);
      add(refUrl.toString(), refUrl.origin);
    } catch {
      // ignore invalid hint
    }
  }

  // Obfuscated .de5.net CDNs require StudyRatna / Samfygros Referer+Origin (reject self-origin & bare)
  if (isDe5) {
    add('https://s2-cdn.studyratna.cc/', 'https://s2-cdn.studyratna.cc');
    add('https://s4-cdn.samfygros.com/', 'https://s4-cdn.samfygros.com');
  }

  add(`${parsedUrl.origin}/`, parsedUrl.origin);

  if (!isDe5) {
    add('https://s2-cdn.studyratna.cc/', 'https://s2-cdn.studyratna.cc');
    add('https://s4-cdn.samfygros.com/', 'https://s4-cdn.samfygros.com');
  }
  add('https://www.pw.live/', 'https://www.pw.live');

  // Some CloudFront / PenPencil CDNs reject Origin or both Origin+Referer
  if (hintReferer) {
    add(hintReferer, null);
  }
  add(null, null);
  return profiles;
}

function profileToHeaders(profile: FetchHeaderProfile): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    Accept: '*/*',
  };
  if (profile.referer) headers.Referer = profile.referer;
  if (profile.origin) headers.Origin = profile.origin;
  return headers;
}

function combineAbortWithTimeout(signal: AbortSignal, timeoutMs: number): AbortSignal {
  try {
    return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  } catch {
    return signal;
  }
}

function isStudyHulkLiveHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === STUDY_HULK_LIVE_HOST;
  } catch {
    return false;
  }
}

async function getStudyHulkAuthHeaderForUrl(
  url: string,
  forceRefresh = false,
): Promise<Record<string, string>> {
  if (!isStudyHulkLiveHttpsUrl(url)) return {};
  const token = await getStudyHulkLiveToken(forceRefresh);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function getUpstreamCookieHeaderForUrl(url: string): Record<string, string> {
  try {
    const parsed = new URL(url);
    if (isStudyRatnaHost(parsed.hostname)) {
      const cookie = studyRatnaService.getCachedCookieHeader();
      if (cookie) return { Cookie: cookie };
    }
  } catch {
    // ignore
  }
  return {};
}

async function fetchWithSmartHeaders(
  url: string,
  profiles: FetchHeaderProfile[],
  signal: AbortSignal,
  extraHeaders?: Record<string, string>,
  timeoutMs = 25_000,
): Promise<{ resp: Response; profile: FetchHeaderProfile }> {
  validateExternalHttpUrl(url);
  const needsStudyHulkAuth = isStudyHulkLiveHttpsUrl(url);
  let authHeaders = needsStudyHulkAuth ? await getStudyHulkAuthHeaderForUrl(url, false) : {};
  const cookieHeaders = getUpstreamCookieHeaderForUrl(url);
  let refreshedStudyHulk = false;
  let lastResp: Response | null = null;
  let lastProfile = profiles[0] || { referer: null, origin: null };

  for (const profile of profiles) {
    if (signal.aborted) throw new Error('Cancelled');
    let resp = await fetch(url, {
      headers: { ...profileToHeaders(profile), ...cookieHeaders, ...authHeaders, ...(extraHeaders || {}) },
      redirect: 'follow',
      signal: combineAbortWithTimeout(signal, timeoutMs),
    });
    if (needsStudyHulkAuth && !refreshedStudyHulk && (resp.status === 401 || resp.status === 403)) {
      refreshedStudyHulk = true;
      await resp.arrayBuffer().catch(() => {});
      authHeaders = await getStudyHulkAuthHeaderForUrl(url, true);
      resp = await fetch(url, {
        headers: { ...profileToHeaders(profile), ...cookieHeaders, ...authHeaders, ...(extraHeaders || {}) },
        redirect: 'follow',
        signal: combineAbortWithTimeout(signal, timeoutMs),
      });
    }
    lastResp = resp;
    lastProfile = profile;
    if (resp.ok || resp.status === 206) {
      return { resp, profile };
    }
    if (resp.status !== 403 && resp.status !== 401) {
      return { resp, profile };
    }
    // Drain error body so connection can be reused cleanly
    await resp.arrayBuffer().catch(() => {});
  }

  return { resp: lastResp!, profile: lastProfile };
}

async function fetchBufferWithRetry(
  url: string,
  profile: FetchHeaderProfile,
  fallbackProfiles: FetchHeaderProfile[],
  signal: AbortSignal,
  attempts = 5,
  onProgress?: (deltaBytes: number, segmentContentLength?: number) => void,
): Promise<Buffer> {
  let lastErr: unknown = null;
  const needsStudyHulkAuth = isStudyHulkLiveHttpsUrl(url);
  const cookieHeaders = getUpstreamCookieHeaderForUrl(url);
  // High-water mark across retries ensures progress is strictly monotonic (never drops backwards or double-counts)
  let maxReportedBytes = 0;
  let segLenReported = false;

  for (let i = 0; i < attempts; i += 1) {
    if (signal.aborted) throw new Error('Cancelled');
    let attemptBytes = 0;
    try {
      const cleanAttemptUrl = studyParchamStreamService.applyFreshSignatureIfNeeded(
        unwrapStudyParchamEdgeUrl(url),
      );
      validateExternalHttpUrl(cleanAttemptUrl);
      let authHeaders = needsStudyHulkAuth ? await getStudyHulkAuthHeaderForUrl(cleanAttemptUrl, i > 0) : {};
      // Crisp 18s/24s attempt ceiling + 8s per-read idle watchdog: kills hung sockets fast so downloads never stall!
      const attemptTimeoutMs = i === 0 ? 18_000 : 24_000;
      let resp = await fetch(cleanAttemptUrl, {
        headers: { ...profileToHeaders(profile), ...cookieHeaders, ...authHeaders },
        redirect: 'follow',
        signal: combineAbortWithTimeout(signal, attemptTimeoutMs),
      });
      if (needsStudyHulkAuth && (resp.status === 401 || resp.status === 403)) {
        await resp.arrayBuffer().catch(() => {});
        authHeaders = await getStudyHulkAuthHeaderForUrl(cleanAttemptUrl, true);
        resp = await fetch(cleanAttemptUrl, {
          headers: { ...profileToHeaders(profile), ...cookieHeaders, ...authHeaders },
          redirect: 'follow',
          signal: combineAbortWithTimeout(signal, attemptTimeoutMs),
        });
      }
      if ((resp.status === 403 || resp.status === 401) && fallbackProfiles.length > 1) {
        await resp.arrayBuffer().catch(() => {});
        const recovered = await fetchWithSmartHeaders(cleanAttemptUrl, fallbackProfiles, signal, undefined, attemptTimeoutMs);
        resp = recovered.resp;
      }
      if (!resp.ok) {
        await resp.arrayBuffer().catch(() => {});
        throw new Error(`HTTP ${resp.status}`);
      }
      if (onProgress && resp.body) {
        const cl = Number(resp.headers.get('content-length') || '0');
        if (!segLenReported && Number.isFinite(cl) && cl > 0) {
          segLenReported = true;
          onProgress(0, cl);
        }
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        try {
          while (true) {
            if (signal.aborted) throw new Error('Cancelled');
            let idleTimer: ReturnType<typeof setTimeout> | null = null;
            const readResult = await Promise.race([
              reader.read(),
              new Promise<never>((_, reject) => {
                idleTimer = setTimeout(() => {
                  void reader.cancel().catch(() => {});
                  reject(new Error('Segment read stalled'));
                }, 8_000);
              }),
            ]).finally(() => {
              if (idleTimer) clearTimeout(idleTimer);
            });
            const { done, value } = readResult;
            if (done) break;
            if (value && value.byteLength > 0) {
              chunks.push(value);
              attemptBytes += value.byteLength;
              if (attemptBytes > maxReportedBytes) {
                const delta = attemptBytes - maxReportedBytes;
                maxReportedBytes = attemptBytes;
                onProgress(delta);
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
        if (cl > 0 && attemptBytes < cl) {
          throw new Error(`Truncated segment (${attemptBytes}/${cl})`);
        }
        return Buffer.concat(chunks, attemptBytes);
      }
      const cl = Number(resp.headers.get('content-length') || '0');
      const buf = Buffer.from(await resp.arrayBuffer());
      if (cl > 0 && buf.length < cl) {
        throw new Error(`Truncated segment (${buf.length}/${cl})`);
      }
      if (onProgress) {
        const delta = Math.max(0, buf.length - maxReportedBytes);
        maxReportedBytes = Math.max(maxReportedBytes, buf.length);
        const lenToReport = !segLenReported ? buf.length : undefined;
        segLenReported = true;
        if (delta > 0 || lenToReport) onProgress(delta, lenToReport);
      }
      return buf;
    } catch (err) {
      lastErr = err;
      if (signal.aborted) throw new Error('Cancelled');
      await new Promise((r) => setTimeout(r, 140 * (i + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Segment fetch failed');
}

function pickBestAudioFromMaster(masterText: string, masterUrl: string, extraQuery: string): string | null {
  const lines = masterText.split(/\r?\n/).map((l) => l.trim());
  let fallbackUrl: string | null = null;
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:') || !/TYPE=AUDIO/i.test(line)) continue;
    const uriMatch = /URI="([^"]+)"/i.exec(line);
    if (!uriMatch?.[1]) continue;
    const resolved = mergeExtraQuery(new URL(uriMatch[1], masterUrl).toString(), extraQuery);
    if (/DEFAULT=YES/i.test(line)) return resolved;
    if (!fallbackUrl) fallbackUrl = resolved;
  }
  return fallbackUrl;
}

/**
 * Ultra-fast direct MP4/video downloader (also handles StudyRatna .de5.net .jpeg/.jpg/.png obfuscated MP4s!).
 * Uses 8-way parallel HTTP Range chunks when supported (up to 10x faster than ffmpeg HTTP) with live Telegram progress.
 */
async function downloadDirectMp4Fast(
  job: InternalJob,
  outMp4: string,
  profiles: FetchHeaderProfile[],
  maxBytesOverride?: number,
): Promise<{ downloaded: boolean; winningProfile: FetchHeaderProfile }> {
  const signal = job.abortController.signal;
  const initialUrl = mergeExtraQuery(job.streamUrl, job.extraQuery);
  const hasMtproto = Boolean(getMtprotoCredentials());
  const hasOverride = typeof maxBytesOverride === 'number' && maxBytesOverride > 0;
  const effectiveMaxBytes = hasOverride
    ? maxBytesOverride
    : hasMtproto
      ? MAX_MTPROTO_BYTES
      : MAX_BOT_API_BYTES;

  // Probe with Range: bytes=0-1023 to inspect size, Range support, and magic header quickly
  let probe = await fetchWithSmartHeaders(initialUrl, profiles, signal, { Range: 'bytes=0-1023' }, 15_000);
  const winningProfile = probe.profile;
  const resp = probe.resp;
  if (!resp.ok && resp.status !== 206) {
    if (resp.status === 403 || resp.status === 404 || resp.status === 410) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return { downloaded: false, winningProfile };
  }

  const firstChunk = Buffer.from(await resp.arrayBuffer());
  const headText = firstChunk.subarray(0, 64).toString('utf8').trimStart();
  if (headText.startsWith('#EXTM3U')) {
    return { downloaded: false, winningProfile };
  }

  const contentRange = resp.headers.get('content-range') || '';
  const rangeTotalMatch = /\/(\d+)$/.exec(contentRange);
  const totalBytes = rangeTotalMatch
    ? Number(rangeTotalMatch[1])
    : Number(resp.headers.get('content-length') || '0');
  const supportsRanges = resp.status === 206 && Boolean(rangeTotalMatch) && totalBytes > 0;
  const finalUrl = resp.url || initialUrl;

  if (totalBytes > effectiveMaxBytes) {
    if (!hasMtproto && !hasOverride) {
      const estMb = Math.max(50, Math.round(totalBytes / (1024 * 1024)));
      throw new Error(
        `Ye video lagbhag ${estMb} MB ka hai (standard Bot API limit 49 MB hai). Lower quality select karein.`,
      );
    }
    throw new Error('Video 2 GB limit se bada hai. Please lower quality select karein.');
  }

  // Case 1: Parallel HTTP Range chunk download for files > 2 MB (max-speed 16x4MB parallel pipes with strict byte verification!)
  if (supportsRanges && totalBytes > 2 * 1024 * 1024) {
    const chunkSize = totalBytes > 32 * 1024 * 1024 ? 4 * 1024 * 1024 : 2 * 1024 * 1024;
    const chunks: Array<{ start: number; end: number }> = [];
    for (let start = 0; start < totalBytes; start += chunkSize) {
      chunks.push({ start, end: Math.min(totalBytes - 1, start + chunkSize - 1) });
    }

    const fh = await fs.promises.open(outMp4, 'w');
    const dlStartedAt = Date.now();
    try {
      await fh.truncate(totalBytes);
      let nextIdx = 0;
      let downloadedBytes = 0;
      let verifiedChunks = 0;
      const concurrency = Math.min(16, chunks.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (nextIdx < chunks.length) {
          if (job.cancelled || signal.aborted) throw new Error('Cancelled');
          const idx = nextIdx;
          nextIdx += 1;
          const { start, end } = chunks[idx];
          const expectedChunkLen = end - start + 1;
          let buf: Buffer | null = null;
          let lastErr: unknown = null;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            if (signal.aborted) throw new Error('Cancelled');
            try {
              const r = await fetch(finalUrl, {
                headers: {
                  ...profileToHeaders(winningProfile),
                  ...getUpstreamCookieHeaderForUrl(finalUrl),
                  Range: `bytes=${start}-${end}`,
                },
                redirect: 'follow',
                signal: combineAbortWithTimeout(signal, 20_000),
              });
              if (!r.ok && r.status !== 206) throw new Error(`HTTP ${r.status}`);
              if (r.status !== 206 && chunks.length > 1) {
                await r.body?.cancel().catch(() => {});
                throw new Error('Server did not honor byte Range');
              }
              const candidate = Buffer.from(await r.arrayBuffer());
              if (candidate.length !== expectedChunkLen) {
                throw new Error(`Incomplete chunk (${candidate.length}/${expectedChunkLen})`);
              }
              buf = candidate;
              break;
            } catch (e) {
              lastErr = e;
              await new Promise((r) => setTimeout(r, 180 * (attempt + 1)));
            }
          }
          if (!buf) throw lastErr instanceof Error ? lastErr : new Error('Chunk download failed');
          await fh.write(buf, 0, buf.length, start);
          downloadedBytes += buf.length;
          verifiedChunks += 1;
          const pct = Math.min(96, Math.max(4, Math.round((downloadedBytes / totalBytes) * 96)));
          const elapsedSec = Math.max(0.2, (Date.now() - dlStartedAt) / 1000);
          const speedVal = downloadedBytes / (1024 * 1024) / elapsedSec;
          const mbps = speedVal.toFixed(1);
          const bytesPerSec = downloadedBytes / elapsedSec;
          const etaSec = bytesPerSec > 0 ? Math.max(0, Math.ceil((totalBytes - downloadedBytes) / bytesPerSec)) : null;
          job.progress = Math.max(job.progress || 1, pct);
          job.sizeBytes = Math.max(job.sizeBytes || 0, downloadedBytes);
          job.totalBytesEst = totalBytes;
          job.speedMbps = speedVal;
          job.etaSec = etaSec;
          job.phaseLabel = `Downloading · ${job.progress}% (${mbps} MB/s)`;
          job.updatedAt = Date.now();
          updateTelegramProgressNotice(
            job,
            formatTelegramProgressBlock({
              phase: 'downloading',
              title: job.title,
              qualityLabel: job.qualityLabel,
              isNote: job.mediaType === 'note',
              percent: pct,
              speedMbps: speedVal,
              doneBytes: downloadedBytes,
              totalBytes,
              etaSec,
              tick: (job.animTick || 0) + 1,
            }),
          );
        }
      });
      await Promise.all(workers);
      if (verifiedChunks !== chunks.length || downloadedBytes !== totalBytes) {
        throw new Error(`Incomplete video transfer (${downloadedBytes}/${totalBytes})`);
      }
    } finally {
      await fh.close();
    }
    return {
      downloaded: fs.existsSync(outMp4) && fs.statSync(outMp4).size === totalBytes,
      winningProfile,
    };
  }

  // Case 2: Small MP4 (<= 2 MB) or non-range server -> fast direct streaming fetch
  if (resp.status === 200 && firstChunk.length > 10_000 && (!totalBytes || firstChunk.length >= totalBytes)) {
    await fs.promises.writeFile(outMp4, firstChunk);
    job.progress = 96;
    job.sizeBytes = firstChunk.length;
    job.totalBytesEst = firstChunk.length;
    job.updatedAt = Date.now();
    return { downloaded: true, winningProfile };
  }

  const fullResp = await fetch(finalUrl, {
    headers: profileToHeaders(winningProfile),
    redirect: 'follow',
    signal: combineAbortWithTimeout(signal, 180_000),
  });
  if (!fullResp.ok || !fullResp.body) {
    return { downloaded: false, winningProfile };
  }
  const fullTotal = Number(fullResp.headers.get('content-length') || '0') || totalBytes;
  const ws = fs.createWriteStream(outMp4);
  const streamStartedAt = Date.now();
  let downloadedBytes = 0;
  try {
    const reader = fullResp.body.getReader();
    while (true) {
      if (job.cancelled || signal.aborted) throw new Error('Cancelled');
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const readRes = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          idleTimer = setTimeout(() => {
            void reader.cancel().catch(() => {});
            reject(new Error('MP4 stream read stalled'));
          }, 12_000);
        }),
      ]).finally(() => {
        if (idleTimer) clearTimeout(idleTimer);
      });
      const { done, value } = readRes;
      if (done) break;
      if (value && value.byteLength > 0) {
        downloadedBytes += value.byteLength;
        if (downloadedBytes > effectiveMaxBytes) {
          throw new Error('Video size limit exceeded. Please select a lower quality.');
        }
        if (!ws.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => ws.once('drain', resolve));
        }
        const pct =
          fullTotal > 0 ? Math.min(96, Math.max(4, Math.round((downloadedBytes / fullTotal) * 96))) : 50;
        const elapsedSec = Math.max(0.2, (Date.now() - streamStartedAt) / 1000);
        const speedVal = downloadedBytes / (1024 * 1024) / elapsedSec;
        const bytesPerSec = downloadedBytes / elapsedSec;
        const etaSec =
          fullTotal > downloadedBytes && bytesPerSec > 0
            ? Math.ceil((fullTotal - downloadedBytes) / bytesPerSec)
            : null;
        job.progress = pct;
        job.sizeBytes = downloadedBytes;
        job.totalBytesEst = fullTotal || downloadedBytes;
        job.speedMbps = speedVal;
        job.etaSec = etaSec;
        job.phaseLabel = `Downloading · ${pct}% (${speedVal.toFixed(1)} MB/s)`;
        job.updatedAt = Date.now();
        updateTelegramProgressNotice(
          job,
          formatTelegramProgressBlock({
            phase: 'downloading',
            title: job.title,
            qualityLabel: job.qualityLabel,
            isNote: job.mediaType === 'note',
            percent: pct,
            speedMbps: speedVal,
            doneBytes: downloadedBytes,
            totalBytes: fullTotal || undefined,
            etaSec,
            tick: (job.animTick || 0) + 1,
          }),
        );
      }
    }
    await new Promise<void>((resolve, reject) => {
      ws.end(() => resolve());
      ws.on('error', reject);
    });
    if (fullTotal > 0 && downloadedBytes < fullTotal) {
      throw new Error(`Stream cut off early (${downloadedBytes}/${fullTotal})`);
    }
  } catch (err) {
    ws.destroy();
    safeUnlink(outMp4);
    throw err;
  }

  return { downloaded: fs.existsSync(outMp4) && fs.statSync(outMp4).size > 10_000, winningProfile };
}

function pickBestVariantFromMaster(
  masterText: string,
  masterUrl: string,
  extraQuery: string,
  qualityLabel = '',
): string | null {
  const lines = masterText.split(/\r?\n/).map((l) => l.trim());
  const variants: Array<{ url: string; height: number; bw: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
    const resMatch = /RESOLUTION=\d+x(\d+)/i.exec(line);
    const bw = bwMatch ? Number(bwMatch[1]) : 0;
    const height = resMatch ? Number(resMatch[1]) : 0;
    let next = '';
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j] && !lines[j].startsWith('#')) {
        next = lines[j];
        break;
      }
    }
    if (next) {
      variants.push({
        url: mergeExtraQuery(new URL(next, masterUrl).toString(), extraQuery),
        height,
        bw,
      });
    }
  }
  if (variants.length === 0) return null;
  variants.sort((a, b) => b.height - a.height || b.bw - a.bw);

  const reqMatch = /(\d{3,4})\s*p/i.exec(qualityLabel || '');
  const reqHeight = reqMatch ? Number(reqMatch[1]) : 0;
  if (reqHeight > 0) {
    const exact = variants.find((v) => v.height === reqHeight);
    if (exact) return exact.url;
    const withHeight = variants.filter((v) => v.height > 0);
    if (withHeight.length > 0) {
      return withHeight.reduce((best, cur) =>
        Math.abs(cur.height - reqHeight) < Math.abs(best.height - reqHeight) ? cur : best,
      ).url;
    }
  }
  return variants[0].url;
}

const VALID_MEDIA_SEG_EXTS = new Set(['.ts', '.m4s', '.mp4', '.aac', '.m4a', '.fmp4']);

async function tryFastParallelHlsToMp4(
  job: InternalJob,
  outMp4: string,
  profiles: FetchHeaderProfile[],
  maxBytesOverride?: number,
): Promise<{ packaged: boolean; winningProfile: FetchHeaderProfile }> {
  const signal = job.abortController.signal;
  let initialUrl = studyParchamStreamService.applyFreshSignatureIfNeeded(
    unwrapStudyParchamEdgeUrl(mergeExtraQuery(job.streamUrl, job.extraQuery)),
  );
  const refreshPlaylistUrl = async (targetUrl: string): Promise<{ url: string; signedQuery: string } | null> => {
    try {
      const direct = await studyParchamStreamService.getFreshSignedQueryForUrl(targetUrl).catch(() => null);
      let sq = direct?.signedQuery || '';
      if (!sq && job.batchId && job.childId) {
        const sp = await studyParchamStreamService
          .resolveStream({
            batchId: job.batchId,
            subjectId: job.subjectId || 'ABC',
            childId: job.childId,
            fresh: true,
          })
          .catch(() => null);
        if (sp?.ok && sp.extraQuery) sq = sp.extraQuery;
      }
      if (!sq) return null;
      const u = new URL(targetUrl);
      const next = new URLSearchParams(sq.replace(/^[?&]+/, ''));
      for (const k of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) u.searchParams.delete(k);
      for (const [k, v] of next.entries()) u.searchParams.set(k, v);
      return { url: u.toString(), signedQuery: sq };
    } catch {
      return null;
    }
  };

  let firstFetch = await fetchWithSmartHeaders(initialUrl, profiles, signal);
  if (!firstFetch.resp.ok && (firstFetch.resp.status === 401 || firstFetch.resp.status === 403)) {
    const refreshed = await refreshPlaylistUrl(initialUrl);
    if (refreshed) {
      initialUrl = refreshed.url;
      job.extraQuery = refreshed.signedQuery;
      firstFetch = await fetchWithSmartHeaders(initialUrl, profiles, signal);
    }
  }
  const winningProfile = firstFetch.profile;
  const resp = firstFetch.resp;
  if (!resp.ok) {
    if (resp.status === 403 || resp.status === 404 || resp.status === 410) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return { packaged: false, winningProfile };
  }

  // Peek content-type: don't buffer a massive MP4 file as UTF-8 text!
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  const contentLen = Number(resp.headers.get('content-length') || '0');
  if (
    (ct.includes('video/mp4') || ct.includes('video/webm') || ct.includes('video/x-matroska')) ||
    (Number.isFinite(contentLen) && contentLen > 8 * 1024 * 1024)
  ) {
    await resp.body?.cancel().catch(() => {});
    return { packaged: false, winningProfile };
  }

  let playlistText = await resp.text();
  let mediaUrl = resp.url || initialUrl;

  if (!playlistText.trimStart().startsWith('#EXTM3U')) {
    return { packaged: false, winningProfile };
  }

  // Put winning profile first for variant + segment fetches
  const orderedProfiles = [
    winningProfile,
    ...profiles.filter((p) => p !== winningProfile),
  ];

  let effectiveExtraQuery = job.extraQuery;
  if (!effectiveExtraQuery) {
    try {
      const mSearch = new URL(mediaUrl).search;
      if (mSearch && /(?:policy|signature|key-pair-id|expires|token|hdnts)=/i.test(mSearch)) {
        effectiveExtraQuery = mSearch;
      }
    } catch {
      // ignore
    }
  }

  let audioPlaylistText: string | null = null;
  let audioMediaUrl: string | null = null;
  if (playlistText.includes('#EXT-X-MEDIA:TYPE=AUDIO') && playlistText.includes('URI=')) {
    const pickedAudio = pickBestAudioFromMaster(playlistText, mediaUrl, effectiveExtraQuery);
    if (pickedAudio) {
      let audioFetch = await fetchWithSmartHeaders(pickedAudio, orderedProfiles, signal);
      if (!audioFetch.resp.ok && (audioFetch.resp.status === 401 || audioFetch.resp.status === 403)) {
        const refreshed = await refreshPlaylistUrl(pickedAudio);
        if (refreshed) {
          effectiveExtraQuery = refreshed.signedQuery;
          audioFetch = await fetchWithSmartHeaders(refreshed.url, orderedProfiles, signal);
        }
      }
      if (audioFetch.resp.ok) {
        const aTxt = await audioFetch.resp.text();
        if (aTxt.includes('#EXTINF') && !aTxt.includes('#EXT-X-BYTERANGE')) {
          audioPlaylistText = aTxt;
          audioMediaUrl = audioFetch.resp.url || pickedAudio;
        }
      }
    }
    if (!audioPlaylistText) {
      return { packaged: false, winningProfile };
    }
  }

  if (playlistText.includes('#EXT-X-STREAM-INF')) {
    let picked = pickBestVariantFromMaster(playlistText, mediaUrl, effectiveExtraQuery, job.qualityLabel);
    if (!picked) return { packaged: false, winningProfile };
    let varFetch = await fetchWithSmartHeaders(picked, orderedProfiles, signal);
    if (!varFetch.resp.ok && (varFetch.resp.status === 401 || varFetch.resp.status === 403)) {
      const refreshed = await refreshPlaylistUrl(picked);
      if (refreshed) {
        picked = refreshed.url;
        effectiveExtraQuery = refreshed.signedQuery;
        varFetch = await fetchWithSmartHeaders(picked, orderedProfiles, signal);
      }
    }
    if (!varFetch.resp.ok) {
      if (varFetch.resp.status === 403 || varFetch.resp.status === 404) {
        throw new Error(`HTTP ${varFetch.resp.status}`);
      }
      return { packaged: false, winningProfile: varFetch.profile };
    }
    playlistText = await varFetch.resp.text();
    mediaUrl = varFetch.resp.url || picked;
    if (!effectiveExtraQuery) {
      try {
        const vSearch = new URL(mediaUrl).search;
        if (vSearch && /(?:policy|signature|key-pair-id|expires|token|hdnts)=/i.test(vSearch)) {
          effectiveExtraQuery = vSearch;
        }
      } catch {
        // ignore
      }
    }
    if (!playlistText.includes('#EXTINF')) {
      return { packaged: false, winningProfile: varFetch.profile };
    }
  }

  if (!playlistText.includes('#EXTINF') || playlistText.includes('#EXT-X-BYTERANGE')) {
    return { packaged: false, winningProfile };
  }

  const workDir = assertConfinedTmpPath(
    path.join(TMP_ROOT, `hls_${crypto.randomBytes(8).toString('hex')}`),
  );
  fs.mkdirSync(workDir, { recursive: true });
  job.workDir = workDir;

  const rawLines = playlistText.split(/\r?\n/);
  interface DownloadTask {
    url: string;
    localName: string;
  }
  const tasks: DownloadTask[] = [];
  const taskByUrl = new Map<string, string>();
  const rewrittenLines: string[] = [];

  const registerAsset = (rawUri: string, prefix: string, defaultExt: string, isSegment: boolean): string => {
    const absUrl = mergeExtraQuery(new URL(rawUri, mediaUrl).toString(), effectiveExtraQuery);
    validateExternalHttpUrl(absUrl);
    const existing = taskByUrl.get(absUrl);
    if (existing) return existing;
    const idx = tasks.length;
    const extMatch = /\.([a-zA-Z0-9]{2,5})(?:$|\?)/.exec(new URL(absUrl).pathname);
    const rawExt = extMatch ? `.${extMatch[1].toLowerCase()}` : defaultExt;
    // Normalize obfuscated segment extensions (.pdf, .docx, .png, etc.) to .ts so ffmpeg remuxes seamlessly
    const ext = isSegment && !VALID_MEDIA_SEG_EXTS.has(rawExt) ? '.ts' : rawExt;
    const localName = `${prefix}_${String(idx).padStart(5, '0')}${ext}`;
    tasks.push({ url: absUrl, localName });
    taskByUrl.set(absUrl, localName);
    return localName;
  };

  const parsePlaylistLines = (rawTxt: string, baseMediaUrl: string, segPrefix: string): string[] => {
    const out: string[] = [];
    for (const rawLine of rawTxt.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;

      if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-MAP:')) {
        const uriMatch = /URI="([^"]+)"/i.exec(line);
        if (uriMatch) {
          let abs = mergeExtraQuery(new URL(uriMatch[1], baseMediaUrl).toString(), effectiveExtraQuery);
          if (line.startsWith('#EXT-X-KEY:')) {
            abs = studyParchamStreamService.resolveCloudFrontHlsKeyUrl(abs, baseMediaUrl) || abs;
            abs = mergeExtraQuery(abs, effectiveExtraQuery);
          }
          const localName = registerAsset(
            abs,
            line.startsWith('#EXT-X-KEY:') ? `${segPrefix}_key` : `${segPrefix}_init`,
            line.startsWith('#EXT-X-KEY:') ? '.key' : '.mp4',
            false,
          );
          out.push(line.replace(uriMatch[0], `URI="${localName}"`));
        } else {
          out.push(line);
        }
        continue;
      }

      if (line.startsWith('#')) {
        out.push(line);
        continue;
      }

      const absSeg = mergeExtraQuery(new URL(line, baseMediaUrl).toString(), effectiveExtraQuery);
      const localSeg = registerAsset(absSeg, segPrefix, '.ts', true);
      out.push(localSeg);
    }
    return out;
  };

  rewrittenLines.push(...parsePlaylistLines(playlistText, mediaUrl, 'seg'));
  const rewrittenAudioLines =
    audioPlaylistText && audioMediaUrl ? parsePlaylistLines(audioPlaylistText, audioMediaUrl, 'aud') : null;

  if (tasks.length === 0) return { packaged: false, winningProfile };

  const hasMtproto = Boolean(getMtprotoCredentials());
  const hasOverride = typeof maxBytesOverride === 'number' && maxBytesOverride > 0;
  const effectiveMaxBytes = hasOverride
    ? maxBytesOverride
    : hasMtproto
      ? MAX_MTPROTO_BYTES
      : MAX_BOT_API_BYTES;

  let completed = 0;
  let downloadedBytes = 0;
  let knownLengthSum = 0;
  let knownLengthCount = 0;
  let lastUiEmitAt = 0;
  let nextIdx = 0;
  const total = tasks.length;
  const dlStartedAt = Date.now();

  let smoothedEstTotal = 0;

  const emitHlsProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastUiEmitAt < 220) return;
    lastUiEmitAt = now;
    const elapsedSec = Math.max(0.2, (now - dlStartedAt) / 1000);
    const speedVal = downloadedBytes / (1024 * 1024) / elapsedSec;
    const rawEstTotal =
      knownLengthCount > 0
        ? Math.max(downloadedBytes, Math.round((knownLengthSum / knownLengthCount) * total))
        : completed > 0
          ? Math.max(downloadedBytes, Math.round((downloadedBytes / completed) * total))
          : 0;
    if (rawEstTotal > 0) {
      smoothedEstTotal =
        smoothedEstTotal > 0
          ? Math.max(downloadedBytes, Math.round(smoothedEstTotal * 0.72 + rawEstTotal * 0.28))
          : rawEstTotal;
    }
    const estTotalBytes = Math.max(downloadedBytes, smoothedEstTotal);
    const segPct = Math.min(93, Math.max(2, Math.round((completed / total) * 93)));
    const bytePct =
      estTotalBytes > 0
        ? Math.min(93, Math.max(2, Math.round((downloadedBytes / estTotalBytes) * 93)))
        : segPct;
    const pct = Math.max(job.progress || 1, Math.min(93, Math.round(segPct * 0.5 + bytePct * 0.5)));
    const bytesPerSec = downloadedBytes / elapsedSec;
    const etaSec =
      estTotalBytes > downloadedBytes && bytesPerSec > 0
        ? Math.ceil((estTotalBytes - downloadedBytes) / bytesPerSec)
        : null;

    job.progress = pct;
    job.sizeBytes = Math.max(job.sizeBytes || 0, downloadedBytes);
    if (estTotalBytes > 0) job.totalBytesEst = estTotalBytes;
    job.speedMbps = speedVal;
    job.etaSec = etaSec;
    job.phaseLabel = `Downloading · ${pct}% (${speedVal.toFixed(1)} MB/s)`;
    job.updatedAt = now;
    updateTelegramProgressNotice(
      job,
      formatTelegramProgressBlock({
        phase: 'downloading',
        title: job.title,
        qualityLabel: job.qualityLabel,
        isNote: false,
        percent: pct,
        speedMbps: speedVal,
        doneBytes: downloadedBytes,
        totalBytes: estTotalBytes > 0 ? estTotalBytes : undefined,
        etaSec,
        tick: (job.animTick || 0) + 1,
      }),
    );
  };

  let liveCfSignedQuery = '';
  let cfRefreshLock: Promise<string | null> | null = null;
  let lastCfRefreshAt = 0;

  const applyLiveSignedQuery = (rawTargetUrl: string): string => {
    const base = studyParchamStreamService.applyFreshSignatureIfNeeded(
      unwrapStudyParchamEdgeUrl(rawTargetUrl),
    );
    if (!liveCfSignedQuery) return base;
    try {
      const u = new URL(base);
      const next = new URLSearchParams(liveCfSignedQuery.replace(/^[?&]+/, ''));
      for (const k of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) {
        u.searchParams.delete(k);
      }
      for (const [k, v] of next.entries()) {
        u.searchParams.set(k, v);
      }
      return u.toString();
    } catch {
      return base;
    }
  };

  const refreshHlsCfSignature = async (sampleUrl: string): Promise<string | null> => {
    if (cfRefreshLock) return cfRefreshLock;
    if (Date.now() - lastCfRefreshAt < 3_500 && liveCfSignedQuery) return liveCfSignedQuery;
    cfRefreshLock = (async () => {
      try {
        const direct = await studyParchamStreamService
          .getFreshSignedQueryForUrl(sampleUrl)
          .catch(() => null);
        if (direct?.signedQuery) {
          liveCfSignedQuery = direct.signedQuery;
          lastCfRefreshAt = Date.now();
          return liveCfSignedQuery;
        }
        if (job.batchId && job.childId) {
          const sp = await studyParchamStreamService
            .resolveStream({
              batchId: job.batchId,
              subjectId: job.subjectId || 'ABC',
              childId: job.childId,
              fresh: true,
            })
            .catch(() => null);
          if (sp?.ok && sp.extraQuery) {
            liveCfSignedQuery = sp.extraQuery;
            lastCfRefreshAt = Date.now();
            return liveCfSignedQuery;
          }
        }
      } catch {
        // non-fatal
      }
      return null;
    })().finally(() => {
      cfRefreshLock = null;
    });
    return cfRefreshLock;
  };

  let lastHlsByteAt = Date.now();
  const hlsStallWatchdog = setInterval(() => {
    if (job.cancelled || signal.aborted) return;
    if (Date.now() - lastHlsByteAt > 40_000) {
      job.abortController.abort();
    }
  }, 5_000);

  const failedIndices: number[] = [];
  const fetchTaskWithRecovery = async (idx: number): Promise<Buffer> => {
    const task = tasks[idx];
    let lastErr: unknown = null;
    for (let round = 0; round < 3; round += 1) {
      if (job.cancelled || signal.aborted) throw new Error('Cancelled');
      const targetUrl = applyLiveSignedQuery(task.url);
      try {
        const buf = await fetchBufferWithRetry(
          targetUrl,
          winningProfile,
          orderedProfiles,
          signal,
          2,
          (deltaBytes, segLen) => {
            if (typeof segLen === 'number' && segLen !== 0) {
              knownLengthSum = Math.max(0, knownLengthSum + segLen);
              knownLengthCount = Math.max(0, knownLengthCount + (segLen > 0 ? 1 : -1));
            }
            if (deltaBytes !== 0) {
              lastHlsByteAt = Date.now();
              downloadedBytes = Math.max(0, downloadedBytes + deltaBytes);
              if (downloadedBytes > effectiveMaxBytes) {
                job.abortController.abort();
              } else {
                emitHlsProgress(false);
              }
            }
          },
        );
        if (!buf || buf.length === 0) {
          throw new Error(`Empty segment received (#${idx + 1})`);
        }
        return buf;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (/HTTP (?:401|403|410)/i.test(msg)) {
          await refreshHlsCfSignature(task.url);
        }
        if (round < 2) {
          await new Promise((r) => setTimeout(r, 150 * (round + 1)));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(`Segment #${idx + 1} failed`);
  };

  try {
    const workers = Array.from({ length: Math.min(HLS_PARALLEL_CONCURRENCY, total) }, async () => {
      while (nextIdx < total) {
        if (job.cancelled || signal.aborted) throw new Error('Cancelled');
        const idx = nextIdx;
        nextIdx += 1;
        const task = tasks[idx];
        try {
          const buf = await fetchTaskWithRecovery(idx);
          const dest = assertConfinedTmpPath(path.join(workDir, task.localName));
          await fs.promises.writeFile(dest, buf);
          completed += 1;
          lastHlsByteAt = Date.now();

          if (downloadedBytes > effectiveMaxBytes) {
            job.abortController.abort();
            if (!hasMtproto && !hasOverride) {
              const estMb = Math.max(50, Math.round((downloadedBytes / Math.max(1, completed)) * total / (1024 * 1024)));
              throw new Error(
                `Ye video lagbhag ${estMb} MB ka hai (standard Bot API limit 49 MB hai). 2 GB fast delivery ke liye valid 7–8 digit TELEGRAM_API_ID aur TELEGRAM_API_HASH Secrets mein update karein, ya chhoti quality select karein.`,
              );
            }
            throw new Error('Video 2 GB limit se bada hai. Please lower quality select karein.');
          }

          emitHlsProgress(true);
        } catch (err) {
          if (job.cancelled || signal.aborted || (err instanceof Error && /limit|Cancelled/i.test(err.message))) {
            throw err;
          }
          failedIndices.push(idx);
        }
      }
    });

    await Promise.all(workers);

    // Clean recovery pass for any straggler segments after refreshing signature
    if (failedIndices.length > 0 && !job.cancelled && !signal.aborted) {
      await refreshHlsCfSignature(tasks[failedIndices[0]]?.url || mediaUrl);
      const retryQueue = failedIndices.splice(0, failedIndices.length);
      let rPos = 0;
      const retryWorkers = Array.from({ length: Math.min(8, retryQueue.length) }, async () => {
        while (rPos < retryQueue.length) {
          if (job.cancelled || signal.aborted) throw new Error('Cancelled');
          const idx = retryQueue[rPos];
          rPos += 1;
          const task = tasks[idx];
          const buf = await fetchTaskWithRecovery(idx);
          const dest = assertConfinedTmpPath(path.join(workDir, task.localName));
          await fs.promises.writeFile(dest, buf);
          completed += 1;
          lastHlsByteAt = Date.now();
          emitHlsProgress(true);
        }
      });
      await Promise.all(retryWorkers);
    }
  } finally {
    clearInterval(hlsStallWatchdog);
  }
  if (completed !== total) {
    throw new Error(`Incomplete video segments (${completed}/${total}). Please retry.`);
  }

  const localPlaylist = assertConfinedTmpPath(path.join(workDir, 'index.m3u8'));
  fs.writeFileSync(localPlaylist, rewrittenLines.join('\n') + '\n', 'utf8');
  let localAudioPlaylist: string | null = null;
  if (rewrittenAudioLines && rewrittenAudioLines.length > 0) {
    localAudioPlaylist = assertConfinedTmpPath(path.join(workDir, 'audio.m3u8'));
    fs.writeFileSync(localAudioPlaylist, rewrittenAudioLines.join('\n') + '\n', 'utf8');
  }

  job.progress = 96;
  job.totalBytesEst = downloadedBytes;
  job.etaSec = 1;
  job.phaseLabel = 'Packaging MP4 in RAM...';
  job.updatedAt = Date.now();
  updateTelegramProgressNotice(
    job,
    formatTelegramProgressBlock({
      phase: 'packaging',
      title: job.title,
      qualityLabel: job.qualityLabel,
      isNote: false,
      percent: 96,
      doneBytes: downloadedBytes,
      totalBytes: downloadedBytes,
      tick: (job.animTick || 0) + 1,
    }),
    true,
  );

  const isFmp4Playlist = Boolean(
    playlistText.includes('#EXT-X-MAP:') ||
      rewrittenLines.some((l) => l.endsWith('.m4s') || l.endsWith('.mp4')) ||
      audioPlaylistText?.includes('#EXT-X-MAP:') ||
      rewrittenAudioLines?.some((l) => l.endsWith('.m4s') || l.endsWith('.mp4')),
  );

  const buildMuxArgs = (useAdtsBsf: boolean, transcodeAudio: boolean): string[] => {
    const args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-allowed_extensions',
      'ALL',
      '-protocol_whitelist',
      'file,crypto,data',
      '-i',
      localPlaylist,
    ];
    if (localAudioPlaylist) {
      args.push(
        '-allowed_extensions',
        'ALL',
        '-protocol_whitelist',
        'file,crypto,data',
        '-i',
        localAudioPlaylist,
        '-map',
        '0:v:0?',
        '-map',
        '1:a:0?',
      );
    } else {
      args.push('-map', '0:v:0?', '-map', '0:a:0?');
    }
    if (transcodeAudio) {
      args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k');
    } else {
      args.push('-c', 'copy');
      if (useAdtsBsf) {
        args.push('-bsf:a', 'aac_adtstoasc');
      }
    }
    args.push('-movflags', '+faststart', outMp4);
    return args;
  };

  const runMuxPass = (ffmpegBin: string, ffmpegMuxArgs: string[]) =>
    new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegBin, ffmpegMuxArgs, { shell: false, cwd: workDir });
      job.ffmpegProc = proc;
      let stderrBuf = '';
      const timeout = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        reject(new Error('MP4 packaging timed out.'));
      }, 3 * 60 * 1000);

      proc.stderr?.on('data', (c: Buffer) => {
        stderrBuf = (stderrBuf + c.toString('utf8')).slice(-800);
      });
      proc.on('error', (err) => {
        clearTimeout(timeout);
        job.ffmpegProc = null;
        reject(err);
      });
      proc.on('close', (code, termSignal) => {
        clearTimeout(timeout);
        job.ffmpegProc = null;
        if (job.cancelled) {
          reject(new Error('Cancelled'));
          return;
        }
        if (code !== 0 || !fs.existsSync(outMp4) || fs.statSync(outMp4).size < 10_000) {
          reject(
            new Error(
              stderrBuf.trim() ||
                `Packaging failed (${ffmpegBin} exit=${code ?? 'null'} signal=${termSignal ?? 'none'})`,
            ),
          );
          return;
        }
        resolve();
      });
    });

  const muxAttempts: Array<() => string[]> = isFmp4Playlist
    ? [() => buildMuxArgs(false, false), () => buildMuxArgs(false, true)]
    : [() => buildMuxArgs(true, false), () => buildMuxArgs(false, false), () => buildMuxArgs(false, true)];

  let lastMuxErr: unknown = null;
  let muxed = false;
  try {
    const ffmpegBins = getFfmpegBinaries();
    outerMux: for (const ffmpegBin of ffmpegBins) {
      for (const makeArgs of muxAttempts) {
        if (job.cancelled) throw new Error('Cancelled');
        safeUnlink(outMp4);
        try {
          await runMuxPass(ffmpegBin, makeArgs());
          muxed = true;
          break outerMux;
        } catch (e) {
          lastMuxErr = e;
          if (job.cancelled) throw e;
        }
      }
    }
    if (!muxed) {
      throw lastMuxErr instanceof Error ? lastMuxErr : new Error('Packaging failed');
    }
    return { packaged: true, winningProfile };
  } finally {
    safeRmDir(workDir);
    if (job.workDir === workDir) job.workDir = null;
  }
}

async function probeMediaMetaViaFfmpeg(
  filePath: string,
): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const proc = spawn(getFfmpegBinary(), ['-hide_banner', '-i', filePath], {
      shell: false,
    });
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 16384) stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve({ duration: 0, width: 0, height: 0 });
    }, 8000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ duration: 0, width: 0, height: 0 });
    });
    proc.on('close', () => {
      clearTimeout(timer);
      let duration = 0;
      let width = 0;
      let height = 0;
      const durMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i.exec(stderr);
      if (durMatch) {
        const hrs = Number(durMatch[1]) || 0;
        const mins = Number(durMatch[2]) || 0;
        const secs = Number(durMatch[3]) || 0;
        const total = hrs * 3600 + mins * 60 + secs;
        if (Number.isFinite(total) && total > 0) duration = Math.round(total);
      }
      const videoLine = stderr
        .split(/\r?\n/)
        .find((l) => /Stream\s+#\d+:\d+.*Video:/i.test(l));
      if (videoLine) {
        const resMatch = /\b(\d{3,4})x(\d{3,4})\b/.exec(videoLine);
        if (resMatch) {
          width = Number(resMatch[1]) || 0;
          height = Number(resMatch[2]) || 0;
        }
      }
      resolve({ duration, width, height });
    });
  });
}

async function probeMediaMeta(filePath: string): Promise<{ duration: number; width: number; height: number }> {
  const ffprobeResult = await new Promise<{ duration: number; width: number; height: number }>((resolve) => {
    const proc = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration',
        '-of',
        'json',
        filePath,
      ],
      { shell: false },
    );
    let out = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve({ duration: 0, width: 0, height: 0 });
    }, 10000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ duration: 0, width: 0, height: 0 });
    });
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out) as {
          streams?: Array<{ width?: number; height?: number }>;
          format?: { duration?: string | number };
        };
        const st = parsed.streams?.[0];
        const dur = Number(parsed.format?.duration || 0);
        resolve({
          duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0,
          width: Number(st?.width) || 0,
          height: Number(st?.height) || 0,
        });
      } catch {
        resolve({ duration: 0, width: 0, height: 0 });
      }
    });
  });
  if (ffprobeResult.duration > 0 || ffprobeResult.width > 0) {
    return ffprobeResult;
  }
  return probeMediaMetaViaFfmpeg(filePath);
}

function unwrapPosterUrl(rawPoster: string): string | null {
  const trimmed = rawPoster.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/proxy?')) {
    try {
      const u = new URL(`https://placeholder.local${trimmed}`);
      const inner = u.searchParams.get('url');
      return inner ? inner.trim() : null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

async function transcodeToTelegramJpegThumb(inputPath: string, outJpegPath: string): Promise<boolean> {
  const confinedOut = assertConfinedTmpPath(outJpegPath);
  for (const quality of ['4', '8', '14']) {
    const ok = await new Promise<boolean>((resolve) => {
      const proc = spawn(
        getFfmpegBinary(),
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-vframes',
          '1',
          '-vf',
          "scale='min(320,iw)':'min(320,ih)':force_original_aspect_ratio=decrease",
          '-q:v',
          quality,
          '-f',
          'image2',
          confinedOut,
        ],
        { shell: false, stdio: 'ignore' },
      );
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve(false);
      }, 8000);
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 || !fs.existsSync(confinedOut)) {
          resolve(false);
          return;
        }
        const sz = fs.statSync(confinedOut).size;
        resolve(sz > 400 && sz <= 195 * 1024);
      });
    });
    if (ok) return true;
  }
  return false;
}

async function prepareThumbnail(
  posterUrl: string,
  mp4Path: string,
  outThumbPath: string,
): Promise<string | null> {
  const confinedThumb = assertConfinedTmpPath(outThumbPath);

  // 1. FIRST prefer the lecture's actual poster image (converted to valid Telegram <=320px <200KB JPEG!)
  const unwrappedPoster = unwrapPosterUrl(posterUrl);
  if (unwrappedPoster) {
    const rawTmp = assertConfinedTmpPath(
      path.join(TMP_ROOT, `rawposter_${crypto.randomBytes(6).toString('hex')}`),
    );
    try {
      const parsed = validateExternalHttpUrl(unwrappedPoster);
      const candidates = [parsed.toString()];
      if (parsed.hostname.toLowerCase().includes('static.pw.live')) {
        const cf = new URL(parsed.toString());
        cf.hostname = 'd2bps9p1kiy4ka.cloudfront.net';
        candidates.push(cf.toString());
      }
      for (const urlCandidate of candidates) {
        try {
          const resp = await fetch(urlCandidate, {
            headers: { 'User-Agent': BROWSER_UA, Accept: 'image/*,*/*;q=0.8' },
            redirect: 'follow',
            signal: AbortSignal.timeout(7000),
          });
          if (!resp.ok) continue;
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length < 400 || buf.length > 8 * 1024 * 1024) continue;
          fs.writeFileSync(rawTmp, buf);
          const converted = await transcodeToTelegramJpegThumb(rawTmp, confinedThumb);
          if (converted) {
            safeUnlink(rawTmp);
            return confinedThumb;
          }
        } catch {
          // try next candidate
        }
      }
    } catch {
      // fall through to MP4 frame extraction
    } finally {
      safeUnlink(rawTmp);
    }
  }

  // 2. Fallback: extract a crisp <=320px JPEG frame from the video itself
  for (const ts of ['00:00:05', '00:00:01']) {
    const extracted = await new Promise<boolean>((resolve) => {
      const proc = spawn(
        getFfmpegBinary(),
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          ts,
          '-i',
          mp4Path,
          '-vframes',
          '1',
          '-vf',
          "scale='min(320,iw)':'min(320,ih)':force_original_aspect_ratio=decrease",
          '-q:v',
          '5',
          '-f',
          'image2',
          confinedThumb,
        ],
        { shell: false, stdio: 'ignore' },
      );
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve(false);
      }, 8000);
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 || !fs.existsSync(confinedThumb)) {
          resolve(false);
          return;
        }
        const sz = fs.statSync(confinedThumb).size;
        resolve(sz > 400 && sz <= 195 * 1024);
      });
    });
    if (extracted) return confinedThumb;
  }

  return null;
}

interface DashTrackPlan {
  id: string;
  height: number;
  bandwidth: number;
  initTemplate: string | null;
  mediaTemplate: string | null;
  singleFileUri: string | null;
  segmentTokens: Array<{ num: number; time: number }>;
  baseUrl: string;
}

interface ParsedDashPlan {
  mpdUrl: string;
  mpdSearch: string;
  extraQuery: string;
  durationSec: number;
  defaultKid: string | null;
  isEncrypted: boolean;
  video: DashTrackPlan | null;
  audio: DashTrackPlan | null;
}

function parseIsoDurationSec(raw?: string | null): number {
  if (!raw) return 0;
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/i.exec(raw.trim());
  if (!m) return 0;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const mins = Number(m[3] || 0);
  const secs = Number(m[4] || 0);
  const total = days * 86400 + hours * 3600 + mins * 60 + secs;
  return Number.isFinite(total) && total > 0 ? total : 0;
}

function readXmlAttr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i');
  const m = re.exec(tag);
  return m?.[1] ? m[1].replace(/&amp;/g, '&').trim() : '';
}

function resolveDashSegmentUrl(
  uri: string,
  baseUrl: string,
  mpdUrl: string,
  extraQuery: string,
): string {
  const cleanUri = uri.replace(/&amp;/g, '&').trim();
  const abs = new URL(cleanUri, baseUrl).toString();
  const absObj = new URL(abs);
  if (!absObj.search) {
    try {
      const mpdObj = new URL(mpdUrl);
      if (mpdObj.search && absObj.hostname === mpdObj.hostname) {
        absObj.search = mpdObj.search;
      }
    } catch {
      // ignore
    }
  }
  return mergeExtraQuery(absObj.toString(), extraQuery);
}

function expandDashTemplate(
  template: string,
  repId: string,
  bandwidth: number,
  token?: { num: number; time: number },
): string {
  let out = template
    .replace(/\$RepresentationID\$/g, repId)
    .replace(/\$Bandwidth\$/g, String(bandwidth || 0));
  if (token) {
    out = out
      .replace(/\$Number(?:%0(\d+)d)?\$/g, (_m, pad) => {
        const s = String(token.num);
        return pad ? s.padStart(Number(pad), '0') : s;
      })
      .replace(/\$Time(?:%0(\d+)d)?\$/g, (_m, pad) => {
        const s = String(token.time);
        return pad ? s.padStart(Number(pad), '0') : s;
      });
  }
  return out;
}

function parseSegmentTimelineTokens(
  xmlFragment: string,
  startNumber: number,
): Array<{ num: number; time: number }> {
  const tlMatch = /<SegmentTimeline\b[^>]*>([\s\S]*?)<\/SegmentTimeline>/i.exec(xmlFragment);
  if (!tlMatch?.[1]) return [];
  const tokens: Array<{ num: number; time: number }> = [];
  let seq = startNumber;
  let currentTime = 0;
  const sRe = /<S\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = sRe.exec(tlMatch[1])) !== null) {
    const attrs = m[1] || '';
    const tStr = readXmlAttr(attrs, 't');
    const dStr = readXmlAttr(attrs, 'd');
    const rStr = readXmlAttr(attrs, 'r');
    if (tStr) {
      const parsedT = Number(tStr);
      if (Number.isFinite(parsedT)) currentTime = parsedT;
    }
    const d = Number(dStr || 0);
    if (!Number.isFinite(d) || d <= 0) continue;
    const r = rStr ? Number(rStr) : 0;
    const repeatCount = Number.isFinite(r) && r >= 0 ? Math.min(r, 10000) : 0;
    for (let i = 0; i <= repeatCount; i += 1) {
      tokens.push({ num: seq, time: currentTime });
      seq += 1;
      currentTime += d;
    }
  }
  return tokens;
}

function parseDashMpd(
  xmlText: string,
  mpdUrl: string,
  extraQuery: string,
  qualityLabel: string,
): ParsedDashPlan | null {
  const trimmed = xmlText.trimStart();
  if (!/<MPD\b/i.test(trimmed.slice(0, 600))) return null;

  const mpdOpenTag = /<MPD\b[^>]*>/i.exec(xmlText)?.[0] || '';
  const durationSec = parseIsoDurationSec(readXmlAttr(mpdOpenTag, 'mediaPresentationDuration'));

  let mpdSearch = '';
  try {
    mpdSearch = new URL(mpdUrl).search || '';
  } catch {
    mpdSearch = '';
  }

  // Root <BaseURL> if present before the first <AdaptationSet>
  const preAdapt = xmlText.split(/<AdaptationSet\b/i)[0] || '';
  const rootBaseMatch = /<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i.exec(preAdapt);
  let rootBaseUrl = mpdUrl;
  if (rootBaseMatch?.[1]) {
    try {
      rootBaseUrl = new URL(rootBaseMatch[1].replace(/&amp;/g, '&').trim(), mpdUrl).toString();
    } catch {
      rootBaseUrl = mpdUrl;
    }
  }

  const kidMatch = /default_KID\s*=\s*["']([0-9a-fA-F-]+)["']/i.exec(xmlText);
  const defaultKid = kidMatch?.[1] ? kidMatch[1].replace(/-/g, '').toLowerCase() : null;
  const isEncrypted =
    Boolean(defaultKid) ||
    /<ContentProtection\b/i.test(xmlText) ||
    /mp4protection|cenc/i.test(xmlText);

  const videoTracks: DashTrackPlan[] = [];
  const audioTracks: DashTrackPlan[] = [];

  const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let adaptMatch: RegExpExecArray | null;
  while ((adaptMatch = adaptRe.exec(xmlText)) !== null) {
    const adaptAttrs = adaptMatch[1] || '';
    const adaptBody = adaptMatch[2] || '';
    const adaptMime = (readXmlAttr(adaptAttrs, 'mimeType') || '').toLowerCase();
    const adaptType = (readXmlAttr(adaptAttrs, 'contentType') || '').toLowerCase();

    const adaptBaseMatch = /<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i.exec(
      adaptBody.split(/<Representation\b/i)[0] || '',
    );
    let adaptBaseUrl = rootBaseUrl;
    if (adaptBaseMatch?.[1]) {
      try {
        adaptBaseUrl = new URL(adaptBaseMatch[1].replace(/&amp;/g, '&').trim(), rootBaseUrl).toString();
      } catch {
        adaptBaseUrl = rootBaseUrl;
      }
    }

    // AdaptationSet-level SegmentTemplate (outside <Representation>)
    const adaptBodyWithoutReps = adaptBody.replace(/<Representation\b[\s\S]*?<\/Representation>/gi, '');
    const adaptSegTplMatch = /<SegmentTemplate\b([^>]*)(?:\/>|>([\s\S]*?)<\/SegmentTemplate>)/i.exec(
      adaptBodyWithoutReps,
    );
    const adaptTplAttrs = adaptSegTplMatch?.[1] || '';
    const adaptTplInner = adaptSegTplMatch?.[2] || '';

    const repRe = /<Representation\b([^>]*)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
    let repMatch: RegExpExecArray | null;
    while ((repMatch = repRe.exec(adaptBody)) !== null) {
      const repAttrs = repMatch[1] || '';
      const repBody = repMatch[2] || '';
      const repMime = (readXmlAttr(repAttrs, 'mimeType') || adaptMime).toLowerCase();
      const repId = readXmlAttr(repAttrs, 'id') || '0';
      const height = Number(readXmlAttr(repAttrs, 'height') || readXmlAttr(adaptAttrs, 'height') || 0);
      const bandwidth = Number(readXmlAttr(repAttrs, 'bandwidth') || 0);

      const isAudio =
        adaptType === 'audio' ||
        repMime.startsWith('audio/') ||
        (!repMime.startsWith('video/') && height === 0 && /audio/i.test(repId + adaptBody));
      const isVideo =
        !isAudio && (adaptType === 'video' || repMime.startsWith('video/') || height > 0);
      if (!isAudio && !isVideo) continue;

      const repBaseMatch = /<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i.exec(repBody);
      let trackBaseUrl = adaptBaseUrl;
      let singleFileUri: string | null = null;
      if (repBaseMatch?.[1]) {
        const rawBase = repBaseMatch[1].replace(/&amp;/g, '&').trim();
        try {
          trackBaseUrl = new URL(rawBase, adaptBaseUrl).toString();
        } catch {
          trackBaseUrl = adaptBaseUrl;
        }
        singleFileUri = rawBase;
      }

      const repSegTplMatch = /<SegmentTemplate\b([^>]*)(?:\/>|>([\s\S]*?)<\/SegmentTemplate>)/i.exec(
        repBody,
      );
      const repTplAttrs = repSegTplMatch?.[1] || '';
      const repTplInner = repSegTplMatch?.[2] || '';

      const initTemplate =
        readXmlAttr(repTplAttrs, 'initialization') || readXmlAttr(adaptTplAttrs, 'initialization') || null;
      const mediaTemplate =
        readXmlAttr(repTplAttrs, 'media') || readXmlAttr(adaptTplAttrs, 'media') || null;
      const startNumber =
        Number(readXmlAttr(repTplAttrs, 'startNumber') || readXmlAttr(adaptTplAttrs, 'startNumber') || 1) || 1;
      const timescale =
        Number(readXmlAttr(repTplAttrs, 'timescale') || readXmlAttr(adaptTplAttrs, 'timescale') || 1) || 1;
      const segDur =
        Number(readXmlAttr(repTplAttrs, 'duration') || readXmlAttr(adaptTplAttrs, 'duration') || 0) || 0;

      let segmentTokens = parseSegmentTimelineTokens(repTplInner || adaptTplInner, startNumber);
      if (segmentTokens.length === 0 && mediaTemplate && segDur > 0 && durationSec > 0) {
        const count = Math.min(20000, Math.max(1, Math.ceil((durationSec * timescale) / segDur)));
        segmentTokens = Array.from({ length: count }, (_, idx) => ({
          num: startNumber + idx,
          time: idx * segDur,
        }));
      }

      if (!mediaTemplate && !singleFileUri) continue;

      const track: DashTrackPlan = {
        id: repId,
        height,
        bandwidth,
        initTemplate,
        mediaTemplate,
        singleFileUri: mediaTemplate ? null : singleFileUri,
        segmentTokens,
        baseUrl: trackBaseUrl,
      };
      if (isVideo) videoTracks.push(track);
      else audioTracks.push(track);
    }
  }

  if (videoTracks.length === 0 && audioTracks.length === 0) return null;

  // Choose video representation matching requested qualityLabel (e.g. 720p, 480p, 360p, 240p)
  let chosenVideo: DashTrackPlan | null = null;
  if (videoTracks.length > 0) {
    const reqHeightMatch = /(\d{3,4})\s*p/i.exec(qualityLabel || '');
    const reqHeight = reqHeightMatch ? Number(reqHeightMatch[1]) : 0;
    const sorted = [...videoTracks].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    if (reqHeight > 0) {
      chosenVideo =
        sorted.find((t) => t.height === reqHeight) ||
        sorted.reduce((best, cur) =>
          Math.abs((cur.height || 0) - reqHeight) < Math.abs((best.height || 0) - reqHeight) ? cur : best,
        );
    } else {
      // Default for generic "HD" / "Auto": prefer 480p (crisp + super fast Telegram delivery), else 360p, else highest <= 720p
      chosenVideo =
        sorted.find((t) => t.height === 480) ||
        sorted.find((t) => t.height === 360) ||
        sorted.find((t) => t.height > 0 && t.height <= 720) ||
        sorted[0];
    }
  }

  // Choose highest-bitrate audio representation
  const chosenAudio =
    audioTracks.length > 0
      ? [...audioTracks].sort((a, b) => b.bandwidth - a.bandwidth)[0]
      : null;

  return {
    mpdUrl,
    mpdSearch,
    extraQuery,
    durationSec,
    defaultKid,
    isEncrypted,
    video: chosenVideo,
    audio: chosenAudio,
  };
}

/**
 * High-speed 48-64-way parallel streaming DASH (including ClearKey CENC encrypted CloudFront & StudyHulk Live MPD)
 * downloader + local ffmpeg `-decryption_key` lossless remuxer with automatic mid-download signed URL refresh!
 */
async function tryFastParallelDashToMp4(
  job: InternalJob,
  outMp4: string,
  initialProfiles: FetchHeaderProfile[],
  maxBytesOverride?: number,
): Promise<{ packaged: boolean; winningProfile: FetchHeaderProfile }> {
  const signal = job.abortController.signal;
  const hasMtproto = Boolean(getMtprotoCredentials());
  const effectiveMaxBytes =
    typeof maxBytesOverride === 'number' && maxBytesOverride > 0
      ? maxBytesOverride
      : hasMtproto
        ? MAX_MTPROTO_BYTES
        : MAX_BOT_API_BYTES;

  let activeProfiles = initialProfiles;
  let activeProfile: FetchHeaderProfile = initialProfiles[0] || { referer: null, origin: null };
  let activeMpdUrl = mergeExtraQuery(job.streamUrl, job.extraQuery);
  let activeClearKeys: Record<string, string> | null = sanitizeClearKeysRecord(job.clearKeys);

  let refreshLock: Promise<ParsedDashPlan | null> | null = null;
  let refreshCount = 0;

  const fetchAndParseMpd = async (targetUrl: string): Promise<ParsedDashPlan | null> => {
    const parsedTarget = validateExternalHttpUrl(targetUrl);
    activeProfiles = buildHeaderProfiles(parsedTarget, job.referer);
    const fetched = await fetchWithSmartHeaders(targetUrl, activeProfiles, signal, undefined, 20_000);
    activeProfile = fetched.profile;
    if (!fetched.resp.ok) {
      const code = fetched.resp.status;
      await fetched.resp.arrayBuffer().catch(() => {});
      throw new Error(`HTTP ${code}`);
    }
    const text = await fetched.resp.text();
    return parseDashMpd(text, fetched.resp.url || targetUrl, job.extraQuery, job.qualityLabel);
  };

  const refreshSignedDashPlan = async (): Promise<ParsedDashPlan | null> => {
    if (refreshLock) return refreshLock;
    if (!job.batchId || !job.subjectId || !job.childId || refreshCount >= 4) {
      return null;
    }
    refreshLock = (async () => {
      refreshCount += 1;
      const candidates = [
        async () => {
          const sr = await studyRatnaService.resolveVideo({
            batchId: job.batchId,
            subjectId: job.subjectId,
            subjectSlug: job.subjectId,
            videoId: job.childId,
            fresh: true,
          });
          return sr?.ok && sr.manifestUrl
            ? {
                ok: true,
                kind: sr.kind,
                manifestUrl: sr.manifestUrl,
                refererHint: sr.refererHint,
                clearKeys: sr.clearKeys,
              }
            : null;
        },
        () =>
          resolveStudyHulkXpwStream({
            batchId: job.batchId,
            subjectId: job.subjectId,
            childId: job.childId,
            scheduleId: job.childId,
          }),
        () =>
          resolveStudyHulkLiveStream({
            batchId: job.batchId,
            subjectId: job.subjectId,
            childId: job.childId,
            scheduleId: job.childId,
            fresh: true,
          }),
      ];
      for (const resolver of candidates) {
        try {
          const fresh = await resolver();
          if (!fresh?.ok || !fresh.manifestUrl || fresh.kind !== 'dash') continue;
          activeMpdUrl = fresh.manifestUrl;
          job.streamUrl = fresh.manifestUrl;
          job.extraQuery = '';
          if (fresh.refererHint) job.referer = fresh.refererHint;
          if (fresh.clearKeys) {
            activeClearKeys = sanitizeClearKeysRecord(fresh.clearKeys) || activeClearKeys;
            job.clearKeys = activeClearKeys;
          }
          const parsed = await fetchAndParseMpd(activeMpdUrl);
          if (parsed && (parsed.video || parsed.audio)) {
            return parsed;
          }
        } catch {
          // try next resolver
        }
      }
      return null;
    })().finally(() => {
      refreshLock = null;
    });
    return refreshLock;
  };

  let plan: ParsedDashPlan | null = null;
  try {
    plan = await fetchAndParseMpd(activeMpdUrl);
  } catch (err) {
    if (job.cancelled) throw new Error('Cancelled');
    if (err instanceof Error && /HTTP (?:401|403|410)/i.test(err.message)) {
      plan = await refreshSignedDashPlan();
    }
    if (!plan) throw err;
  }

  if (!plan) {
    return { packaged: false, winningProfile: activeProfile };
  }

  if (plan.durationSec > 0 && job.durationHintSec <= 0) {
    job.durationHintSec = Math.round(plan.durationSec);
  }
  if (plan.video?.height && (!job.qualityLabel || /^(?:hd|auto)$/i.test(job.qualityLabel))) {
    job.qualityLabel = `${plan.video.height}p`;
  }

  const pickDecryptionKey = (): string | null => {
    if (!activeClearKeys) return null;
    if (plan?.defaultKid && activeClearKeys[plan.defaultKid]) {
      return activeClearKeys[plan.defaultKid];
    }
    const firstKey = Object.values(activeClearKeys).find((v) => HEX_32_KEY_RE.test(v));
    return firstKey || null;
  };

  let decryptionKeyHex = pickDecryptionKey();
  if (plan.isEncrypted && !decryptionKeyHex) {
    const refreshed = await refreshSignedDashPlan();
    if (refreshed) {
      plan = refreshed;
      decryptionKeyHex = pickDecryptionKey();
    }
    if (!decryptionKeyHex) {
      throw new Error('Encrypted DASH decryption key is missing.');
    }
  }

  const workDir = assertConfinedTmpPath(
    path.join(TMP_ROOT, `dash_${crypto.randomBytes(8).toString('hex')}`),
  );
  fs.mkdirSync(workDir, { recursive: true });
  job.workDir = workDir;

  interface DashSegTask {
    track: 'video' | 'audio';
    order: number;
    isInit: boolean;
    outPath: string;
    token?: { num: number; time: number };
  }

  const buildTasks = (curPlan: ParsedDashPlan): {
    tasks: DashSegTask[];
    videoFiles: string[];
    audioFiles: string[];
  } => {
    const tasks: DashSegTask[] = [];
    const videoFiles: string[] = [];
    const audioFiles: string[] = [];

    const addTrack = (kind: 'video' | 'audio', track: DashTrackPlan | null) => {
      if (!track) return;
      const prefix = kind === 'video' ? 'v' : 'a';
      const filesArr = kind === 'video' ? videoFiles : audioFiles;
      if (track.singleFileUri && !track.mediaTemplate) {
        const p = assertConfinedTmpPath(path.join(workDir, `${prefix}_single.mp4`));
        filesArr.push(p);
        tasks.push({ track: kind, order: 0, isInit: true, outPath: p });
        return;
      }
      const baseOrder = track.initTemplate ? 1 : 0;
      if (track.initTemplate) {
        const p = assertConfinedTmpPath(path.join(workDir, `${prefix}_init.mp4`));
        filesArr.push(p);
        tasks.push({ track: kind, order: 0, isInit: true, outPath: p });
      }
      track.segmentTokens.forEach((tok, idx) => {
        const p = assertConfinedTmpPath(
          path.join(workDir, `${prefix}_${String(idx + 1).padStart(6, '0')}.m4s`),
        );
        filesArr.push(p);
        tasks.push({ track: kind, order: idx + baseOrder, isInit: false, outPath: p, token: tok });
      });
    };

    addTrack('video', curPlan.video);
    addTrack('audio', curPlan.audio);
    return { tasks, videoFiles, audioFiles };
  };

  const resolveTaskUrl = (curPlan: ParsedDashPlan, task: DashSegTask): string => {
    const track = task.track === 'video' ? curPlan.video : curPlan.audio;
    if (!track) throw new Error(`Missing DASH ${task.track} track`);
    if (track.singleFileUri && !track.mediaTemplate) {
      return resolveDashSegmentUrl(track.singleFileUri, track.baseUrl, curPlan.mpdUrl, curPlan.extraQuery);
    }
    const rawTpl = task.isInit ? track.initTemplate : track.mediaTemplate;
    if (!rawTpl) throw new Error(`Missing DASH ${task.track} template`);
    const expanded = expandDashTemplate(rawTpl, track.id, track.bandwidth, task.token);
    return resolveDashSegmentUrl(expanded, track.baseUrl, curPlan.mpdUrl, curPlan.extraQuery);
  };

  try {
    let activePlan = plan;
    const { tasks, videoFiles, audioFiles } = buildTasks(activePlan);
    if (tasks.length === 0) {
      return { packaged: false, winningProfile: activeProfile };
    }

    const totalTasks = tasks.length;
    let completed = 0;
    let downloadedBytes = 0;
    let cursor = 0;
    let fatalError: unknown = null;

    const encVideoPath = videoFiles.length
      ? assertConfinedTmpPath(path.join(workDir, 'enc_video.mp4'))
      : null;
    const encAudioPath = audioFiles.length
      ? assertConfinedTmpPath(path.join(workDir, 'enc_audio.mp4'))
      : null;

    // Ordered streaming track writer: streams completed segments sequentially directly into
    // enc_video.mp4 / enc_audio.mp4 — eliminates ~3,600 temp file writes + full concat pass!
    const createOrderedWriter = (targetPath: string) => {
      const ws = fs.createWriteStream(targetPath, { highWaterMark: 1024 * 1024 });
      const pending = new Map<number, Buffer>();
      let nextOrder = 0;
      let streamErr: unknown = null;
      ws.on('error', (e) => {
        streamErr = e;
      });
      const flushChain = { current: Promise.resolve() };
      const push = (order: number, buf: Buffer): Promise<void> => {
        pending.set(order, buf);
        flushChain.current = flushChain.current.then(async () => {
          while (pending.has(nextOrder)) {
            if (streamErr) throw streamErr;
            const chunk = pending.get(nextOrder)!;
            pending.delete(nextOrder);
            nextOrder += 1;
            if (!ws.write(chunk)) {
              await new Promise<void>((resolve, reject) => {
                const onDrain = () => {
                  ws.off('error', onErr);
                  resolve();
                };
                const onErr = (e: Error) => {
                  ws.off('drain', onDrain);
                  reject(e);
                };
                ws.once('drain', onDrain);
                ws.once('error', onErr);
              });
            }
          }
        });
        return flushChain.current;
      };
      const finish = async (expectedCount: number): Promise<void> => {
        await flushChain.current;
        if (streamErr) throw streamErr;
        if (nextOrder !== expectedCount || pending.size > 0) {
          throw new Error(`Incomplete track write (${nextOrder}/${expectedCount} segments)`);
        }
        await new Promise<void>((resolve, reject) => {
          ws.end(() => resolve());
          ws.once('error', reject);
        });
      };
      const abort = () => {
        pending.clear();
        ws.destroy();
      };
      return { push, finish, abort };
    };

    const videoWriter = encVideoPath ? createOrderedWriter(encVideoPath) : null;
    const audioWriter = encAudioPath ? createOrderedWriter(encAudioPath) : null;

    const dlStartedAt = Date.now();
    let lastDashByteAt = Date.now();
    let lastDashEmitAt = 0;
    let knownDashLenSum = 0;
    let knownDashLenCount = 0;
    const emitDashProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastDashEmitAt < 200) return;
      lastDashEmitAt = now;
      const elapsedSec = Math.max(0.2, (now - dlStartedAt) / 1000);
      const speedVal = downloadedBytes / (1024 * 1024) / elapsedSec;
      const rawEstTotal =
        knownDashLenCount > 0
          ? Math.max(downloadedBytes, Math.round((knownDashLenSum / knownDashLenCount) * totalTasks))
          : completed > 0
            ? Math.max(downloadedBytes, Math.round((downloadedBytes / completed) * totalTasks))
            : downloadedBytes;
      const prevEst = job.totalBytesEst || 0;
      const estTotalBytes =
        prevEst > 0
          ? Math.max(downloadedBytes, Math.round(prevEst * 0.72 + rawEstTotal * 0.28))
          : rawEstTotal;
      const segPct = Math.min(93, Math.max(2, Math.round((completed / totalTasks) * 93)));
      const bytePct =
        estTotalBytes > 0
          ? Math.min(93, Math.max(2, Math.round((downloadedBytes / estTotalBytes) * 93)))
          : segPct;
      const pct = Math.max(job.progress || 1, Math.min(93, Math.max(segPct, Math.round(segPct * 0.5 + bytePct * 0.5))));
      const bytesPerSec = downloadedBytes / elapsedSec;
      const etaSec =
        bytesPerSec > 0 && estTotalBytes > downloadedBytes
          ? Math.max(0, Math.ceil((estTotalBytes - downloadedBytes) / bytesPerSec))
          : null;
      job.progress = pct;
      job.sizeBytes = Math.max(job.sizeBytes || 0, downloadedBytes);
      if (estTotalBytes > 0) job.totalBytesEst = estTotalBytes;
      job.speedMbps = speedVal;
      job.etaSec = etaSec;
      job.phaseLabel = `Downloading ${job.qualityLabel} · ${pct}% (${speedVal.toFixed(1)} MB/s)`;
      job.updatedAt = now;
      updateTelegramProgressNotice(
        job,
        formatTelegramProgressBlock({
          phase: 'downloading',
          title: job.title,
          qualityLabel: job.qualityLabel,
          isNote: false,
          percent: pct,
          speedMbps: speedVal,
          doneBytes: downloadedBytes,
          totalBytes: estTotalBytes > 0 ? estTotalBytes : undefined,
          etaSec,
          tick: (job.animTick || 0) + 1,
        }),
      );
    };

    const dashStallWatchdog = setInterval(() => {
      if (job.cancelled || signal.aborted || fatalError) return;
      if (Date.now() - lastDashByteAt > 40_000) {
        fatalError = new Error('DASH stream stalled. Retrying with fresh link...');
        job.abortController.abort();
      }
    }, 5_000);

    const concurrency = Math.min(IS_PRODUCTION_ENV ? 32 : 36, totalTasks);
    const worker = async () => {
      while (true) {
        if (fatalError || job.cancelled || signal.aborted) return;
        const idx = cursor;
        cursor += 1;
        if (idx >= totalTasks) return;
        const task = tasks[idx];

        let segBuf: Buffer | null = null;
        let lastSegErr: unknown = null;
        let segReportedBytes = 0;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (fatalError || job.cancelled || signal.aborted) return;
          try {
            const segUrl = resolveTaskUrl(activePlan, task);
            segBuf = await fetchBufferWithRetry(
              segUrl,
              activeProfile,
              activeProfiles,
              signal,
              2,
              (deltaBytes, segLen) => {
                if (typeof segLen === 'number' && segLen > 0) {
                  knownDashLenSum += segLen;
                  knownDashLenCount += 1;
                }
                if (deltaBytes > 0) {
                  lastDashByteAt = Date.now();
                  segReportedBytes += deltaBytes;
                  downloadedBytes += deltaBytes;
                  if (downloadedBytes > effectiveMaxBytes) {
                    fatalError = new Error(
                      hasMtproto || (typeof maxBytesOverride === 'number' && maxBytesOverride > 0)
                        ? 'Video 2 GB limit se bada hai. Please lower quality select karein.'
                        : 'Video 49 MB limit se bada hai. TELEGRAM_API_ID set karein ya lower quality chunein.',
                    );
                    job.abortController.abort();
                  } else {
                    emitDashProgress(false);
                  }
                }
              },
            );
            break;
          } catch (err) {
            lastSegErr = err;
            const msg = err instanceof Error ? err.message : String(err);
            if (/HTTP (?:401|403|410)/i.test(msg)) {
              const refreshed = await refreshSignedDashPlan();
              if (refreshed) {
                activePlan = refreshed;
                continue;
              }
            }
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 140 * (attempt + 1)));
            }
          }
        }

        if (!segBuf) {
          fatalError = lastSegErr instanceof Error ? lastSegErr : new Error('DASH segment download failed');
          return;
        }

        if (segBuf.length > segReportedBytes) {
          downloadedBytes += segBuf.length - segReportedBytes;
        }
        lastDashByteAt = Date.now();
        if (downloadedBytes > effectiveMaxBytes) {
          fatalError = new Error(
            hasMtproto || (typeof maxBytesOverride === 'number' && maxBytesOverride > 0)
              ? 'Video 2 GB limit se bada hai. Please lower quality select karein.'
              : 'Video 49 MB limit se bada hai. TELEGRAM_API_ID set karein ya lower quality chunein.',
          );
          return;
        }

        const writer = task.track === 'video' ? videoWriter : audioWriter;
        if (writer) {
          await writer.push(task.order, segBuf);
        }
        completed += 1;
        emitDashProgress(completed === totalTasks || completed <= 3);
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (job.cancelled || signal.aborted) {
        if (fatalError) throw fatalError;
        throw new Error('Cancelled');
      }
      if (fatalError) throw fatalError;
      if (completed !== totalTasks) {
        throw new Error(`Incomplete segments (${completed}/${totalTasks})`);
      }
      if (videoWriter) await videoWriter.finish(videoFiles.length);
      if (audioWriter) await audioWriter.finish(audioFiles.length);
    } catch (streamCatchErr) {
      videoWriter?.abort();
      audioWriter?.abort();
      throw streamCatchErr;
    } finally {
      clearInterval(dashStallWatchdog);
    }

    job.progress = 96;
    job.totalBytesEst = downloadedBytes;
    job.etaSec = 1;
    job.phaseLabel = 'Decrypting & packaging MP4...';
    job.updatedAt = Date.now();
    updateTelegramProgressNotice(
      job,
      formatTelegramProgressBlock({
        phase: 'packaging',
        title: job.title,
        qualityLabel: job.qualityLabel,
        isNote: false,
        percent: 96,
        doneBytes: downloadedBytes,
        totalBytes: downloadedBytes,
        tick: (job.animTick || 0) + 1,
      }),
      true,
    );

    const ffArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
    if (encVideoPath) {
      if (decryptionKeyHex) ffArgs.push('-decryption_key', decryptionKeyHex);
      ffArgs.push('-i', encVideoPath);
    }
    if (encAudioPath) {
      if (decryptionKeyHex) ffArgs.push('-decryption_key', decryptionKeyHex);
      ffArgs.push('-i', encAudioPath);
    }

    if (encVideoPath && encAudioPath) {
      ffArgs.push('-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', outMp4);
    } else {
      ffArgs.push('-c', 'copy', '-movflags', '+faststart', outMp4);
    }

    const runDashMux = (ffmpegBin: string) =>
      new Promise<void>((resolve, reject) => {
        const proc = spawn(ffmpegBin, ffArgs, { shell: false });
        job.ffmpegProc = proc;
        let stderrBuf = '';
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          reject(new Error('DASH decryption mux timed out.'));
        }, FFMPEG_TIMEOUT_MS);

        proc.stderr?.on('data', (chunk: Buffer) => {
          stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-800);
        });
        proc.on('error', (err) => {
          clearTimeout(timer);
          job.ffmpegProc = null;
          reject(err);
        });
        proc.on('close', (code, termSignal) => {
          clearTimeout(timer);
          job.ffmpegProc = null;
          if (job.cancelled) {
            reject(new Error('Cancelled'));
            return;
          }
          if (code !== 0 || !fs.existsSync(outMp4) || fs.statSync(outMp4).size < 10_000) {
            reject(
              new Error(
                stderrBuf.trim() ||
                  `Could not decrypt and package DASH video (${ffmpegBin} exit=${code ?? 'null'} signal=${termSignal ?? 'none'}).`,
              ),
            );
            return;
          }
          resolve();
        });
      });

    let lastDashMuxErr: unknown = null;
    let dashMuxed = false;
    for (const ffmpegBin of getFfmpegBinaries()) {
      if (job.cancelled) throw new Error('Cancelled');
      safeUnlink(outMp4);
      try {
        await runDashMux(ffmpegBin);
        dashMuxed = true;
        break;
      } catch (e) {
        lastDashMuxErr = e;
        if (job.cancelled) throw e;
      }
    }
    if (!dashMuxed) {
      throw lastDashMuxErr instanceof Error
        ? lastDashMuxErr
        : new Error('Could not decrypt and package DASH video.');
    }

    job.progress = 99;
    job.phaseLabel = 'Ready to send...';
    job.updatedAt = Date.now();
    return { packaged: true, winningProfile: activeProfile };
  } finally {
    safeRmDir(workDir);
    if (job.workDir === workDir) job.workDir = null;
  }
}

async function refreshLectureStreamForJob(job: InternalJob): Promise<boolean> {
  if (!job.batchId || !job.subjectId || !job.childId) return false;
  const previousUrl = job.streamUrl;

  const resolvers: Array<() => Promise<{
    manifestUrl?: string;
    refererHint?: string;
    extraQuery?: string;
    clearKeys?: Record<string, string> | null;
  } | null>> = [
    async () => {
      const sp = await studyParchamStreamService.resolveStream({
        batchId: job.batchId,
        subjectId: job.subjectId || 'ABC',
        childId: job.childId,
        fresh: true,
      });
      return sp?.ok && sp.manifestUrl
        ? {
            manifestUrl: sp.manifestUrl,
            refererHint: sp.refererHint,
            extraQuery: sp.extraQuery || '',
            clearKeys: sp.clearKeys || null,
          }
        : null;
    },
    async () => {
      const sr = await studyRatnaService.resolveVideo({
        batchId: job.batchId,
        subjectId: job.subjectId,
        subjectSlug: job.subjectId,
        videoId: job.childId,
        fresh: true,
      });
      return sr?.ok && sr.manifestUrl
        ? { manifestUrl: sr.manifestUrl, refererHint: sr.refererHint, clearKeys: sr.clearKeys }
        : null;
    },
    async () => {
      const sh = await resolveStudyHulkXpwStream({
        batchId: job.batchId,
        subjectId: job.subjectId,
        childId: job.childId,
        scheduleId: job.childId,
      });
      return sh?.ok && sh.manifestUrl
        ? { manifestUrl: sh.manifestUrl, refererHint: sh.refererHint, clearKeys: sh.clearKeys }
        : null;
    },
    async () => {
      const live = await resolveStudyHulkLiveStream({
        batchId: job.batchId,
        subjectId: job.subjectId,
        childId: job.childId,
        scheduleId: job.childId,
        fresh: true,
      });
      return live?.ok && live.manifestUrl
        ? { manifestUrl: live.manifestUrl, refererHint: live.refererHint, clearKeys: live.clearKeys }
        : null;
    },
  ];

  for (const resolver of resolvers) {
    if (job.cancelled) return false;
    try {
      const fresh = await resolver();
      if (!fresh?.manifestUrl || fresh.manifestUrl === previousUrl) continue;
      validateExternalHttpUrl(fresh.manifestUrl);
      job.streamUrl = fresh.manifestUrl;
      job.extraQuery = fresh.extraQuery || '';
      if (fresh.refererHint) job.referer = fresh.refererHint;
      job.clearKeys = sanitizeClearKeysRecord(fresh.clearKeys);
      return true;
    } catch {
      // try next stream source
    }
  }
  return false;
}

async function remuxStreamToMp4(job: InternalJob, maxBytesOverride?: number): Promise<string> {
  try {
    return await remuxStreamToMp4Once(job, maxBytesOverride);
  } catch (firstErr) {
    if (job.cancelled) throw firstErr;
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    // Do not retry size-limit or explicit user-cancellation errors
    if (/2 GB|49 MB|46 MB|TELEGRAM_API_ID|Cancelled/i.test(msg)) {
      throw firstErr;
    }
    const refreshed = await refreshLectureStreamForJob(job);
    if (!refreshed) {
      throw firstErr;
    }
    cleanupJobArtifacts(job);
    console.warn('[Telegram Delivery] Primary stream failed, auto-retrying with fresh lecture stream:', msg);
    return remuxStreamToMp4Once(job, maxBytesOverride);
  }
}

async function remuxStreamToMp4Once(job: InternalJob, maxBytesOverride?: number): Promise<string> {
  ensureTmpDir();
  cleanupStaleTmpFiles();
  const safeId = crypto.randomBytes(10).toString('hex');
  const outMp4 = assertConfinedTmpPath(path.join(TMP_ROOT, `lec_${safeId}.mp4`));
  job.mp4Path = outMp4;

  const mergedUrl = mergeExtraQuery(job.streamUrl, job.extraQuery);
  const parsedUrl = validateExternalHttpUrl(mergedUrl);
  const profiles = buildHeaderProfiles(parsedUrl, job.referer);
  let activeProfile: FetchHeaderProfile = profiles[0] || { referer: null, origin: null };

  const lowerPath = parsedUrl.pathname.toLowerCase();
  const lowerHref = parsedUrl.href.toLowerCase();
  const lowerHost = parsedUrl.hostname.toLowerCase();
  const isDe5Host = lowerHost.endsWith('.de5.net');
  const isObfuscatedDirectMp4 =
    isDe5Host &&
    (lowerPath.endsWith('.jpeg') ||
      lowerPath.endsWith('.jpg') ||
      lowerPath.endsWith('.png') ||
      lowerPath.endsWith('.webp'));
  const isDirectVideoFile = /\.(mp4|webm|mkv|mov)$/i.test(lowerPath) || isObfuscatedDirectMp4;
  const isKnownDash =
    lowerPath.includes('.mpd') ||
    lowerHref.includes('.mpd') ||
    (lowerHost === STUDY_HULK_LIVE_HOST && lowerPath.includes('/manifest')) ||
    Boolean(job.clearKeys && Object.keys(job.clearKeys).length > 0);
  const isKnownHls =
    !isKnownDash &&
    (lowerPath.includes('.m3u8') ||
      lowerHref.includes('m3u8') ||
      (lowerPath.endsWith('.docx') && isDe5Host));

  let packagedFast = false;
  // 1. Direct MP4 / obfuscated .de5.net .jpeg MP4 -> 16-way parallel Range downloader (fast, byte-verified)
  if (isDirectVideoFile) {
    try {
      const mp4Res = await downloadDirectMp4Fast(job, outMp4, profiles, maxBytesOverride);
      packagedFast = mp4Res.downloaded;
      activeProfile = mp4Res.winningProfile;
    } catch (err) {
      if (job.cancelled) throw new Error('Cancelled');
      if (err instanceof Error && /2 GB|49 MB|TELEGRAM_API_ID|HTTP 403|HTTP 404|HTTP 410/i.test(err.message)) {
        safeUnlink(outMp4);
        throw err;
      }
      safeUnlink(outMp4);
      packagedFast = false;
    }
  }

  // 1B. ClearKey / Signed DASH MPD (.mpd, studyhulkpwlive manifest) -> 32-way parallel downloader + local ffmpeg -decryption_key mux!
  if (!packagedFast && isKnownDash) {
    try {
      const dashRes = await tryFastParallelDashToMp4(job, outMp4, profiles, maxBytesOverride);
      packagedFast = dashRes.packaged;
      activeProfile = dashRes.winningProfile;
    } catch (err) {
      if (job.cancelled) throw new Error('Cancelled');
      safeRmDir(job.workDir);
      job.workDir = null;
      safeUnlink(outMp4);
      throw err;
    }
  }

  // 2. HLS playlist (.m3u8, obfuscated .de5.net .docx, or unknown stream) -> 32-way parallel downloader!
  if (!packagedFast && !isDirectVideoFile && !isKnownDash) {
    try {
      const res = await tryFastParallelHlsToMp4(job, outMp4, profiles, maxBytesOverride);
      packagedFast = res.packaged;
      activeProfile = res.winningProfile;
    } catch (err) {
      if (job.cancelled) throw new Error('Cancelled');
      if (err instanceof Error && /2 GB|49 MB|TELEGRAM_API_ID|HTTP 403|HTTP 404|HTTP 410/i.test(err.message)) {
        safeRmDir(job.workDir);
        job.workDir = null;
        safeUnlink(outMp4);
        throw err;
      }
      safeRmDir(job.workDir);
      job.workDir = null;
      safeUnlink(outMp4);
      packagedFast = false;
    }
  }

  // 2B. If an unknown URL wasn't HLS, check if it's an MPD DASH manifest before direct MP4 / ffmpeg fallback
  if (!packagedFast && !isDirectVideoFile && !isKnownDash) {
    try {
      const dashRes = await tryFastParallelDashToMp4(job, outMp4, profiles, maxBytesOverride);
      packagedFast = dashRes.packaged;
      activeProfile = dashRes.winningProfile;
    } catch (err) {
      if (job.cancelled) throw new Error('Cancelled');
      safeRmDir(job.workDir);
      job.workDir = null;
      safeUnlink(outMp4);
      packagedFast = false;
    }
  }

  // 3. If tryFastParallelHlsToMp4 discovered a non-HLS direct binary MP4, download it via fast parallel Range downloader before falling back to ffmpeg!
  if (!packagedFast && !isDirectVideoFile) {
    try {
      const mp4Res = await downloadDirectMp4Fast(job, outMp4, profiles, maxBytesOverride);
      packagedFast = mp4Res.downloaded;
      activeProfile = mp4Res.winningProfile;
    } catch (err) {
      if (job.cancelled) throw new Error('Cancelled');
      safeUnlink(outMp4);
      packagedFast = false;
    }
  }

  if (!packagedFast) {
    const headerArr = [`User-Agent: ${BROWSER_UA}`];
    if (activeProfile.referer) headerArr.push(`Referer: ${activeProfile.referer}`);
    if (activeProfile.origin) headerArr.push(`Origin: ${activeProfile.origin}`);
    const headerLines = headerArr.join('\r\n');

    const buildFallbackArgs = (useAdtsBsf: boolean, transcodeAudio: boolean): string[] => {
      const args: string[] = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-headers',
        `${headerLines}\r\n`,
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '5',
        '-rw_timeout',
        '20000000',
      ];
      if (isKnownHls || !isDirectVideoFile) {
        args.push('-allowed_extensions', 'ALL', '-protocol_whitelist', 'file,http,https,tcp,tls,crypto');
      }
      args.push('-i', parsedUrl.toString(), '-map', '0:v:0?', '-map', '0:a:0?');
      if (transcodeAudio) {
        args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k');
      } else {
        args.push('-c', 'copy');
        if (useAdtsBsf) {
          args.push('-bsf:a', 'aac_adtstoasc');
        }
      }
      args.push('-movflags', '+faststart', '-progress', 'pipe:1', outMp4);
      return args;
    };

    const runFallbackFfmpeg = (args: string[]) =>
      new Promise<void>((resolve, reject) => {
        const proc = spawn(getFfmpegBinary(), args, { shell: false });
        job.ffmpegProc = proc;

        let stderrBuf = '';
        const timeout = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          reject(new Error('Stream preparation timed out. Try a lower quality.'));
        }, FFMPEG_TIMEOUT_MS);

        proc.stdout?.on('data', (chunk: Buffer) => {
          if (job.cancelled) return;
          const lines = chunk.toString('utf8').split(/\r?\n/);
          for (const line of lines) {
            if (line.startsWith('out_time_us=')) {
              const us = Number(line.slice('out_time_us='.length));
              if (Number.isFinite(us) && us > 0 && job.durationHintSec > 10) {
                const secDone = us / 1_000_000;
                const pct = Math.min(97, Math.max(3, Math.round((secDone / job.durationHintSec) * 100)));
                job.progress = pct;
                job.phaseLabel = `Preparing MP4 · ${pct}%`;
                job.updatedAt = Date.now();
                updateTelegramProgressNotice(
                  job,
                  formatTelegramProgressBlock({
                    phase: 'downloading',
                    title: job.title,
                    qualityLabel: job.qualityLabel,
                    isNote: false,
                    percent: pct,
                    doneBytes: job.sizeBytes || undefined,
                    tick: (job.animTick || 0) + 1,
                  }),
                );
              }
            } else if (line.startsWith('total_size=')) {
              const bytes = Number(line.slice('total_size='.length));
              if (Number.isFinite(bytes) && bytes > 0) {
                job.sizeBytes = bytes;
                job.updatedAt = Date.now();
                if (job.durationHintSec <= 10) {
                  updateTelegramProgressNotice(
                    job,
                    formatTelegramProgressBlock({
                      phase: 'downloading',
                      title: job.title,
                      qualityLabel: job.qualityLabel,
                      isNote: false,
                      percent: Math.min(90, Math.max(10, job.progress || 25)),
                      doneBytes: bytes,
                      tick: (job.animTick || 0) + 1,
                    }),
                  );
                }
              }
            }
          }
        });

        proc.stderr?.on('data', (chunk: Buffer) => {
          stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-800);
        });

        proc.on('error', (err) => {
          clearTimeout(timeout);
          job.ffmpegProc = null;
          reject(err);
        });

        proc.on('close', (code) => {
          clearTimeout(timeout);
          job.ffmpegProc = null;
          if (job.cancelled) {
            reject(new Error('Cancelled'));
            return;
          }
          if (code !== 0 || !fs.existsSync(outMp4) || fs.statSync(outMp4).size < 10_000) {
            reject(new Error(stderrBuf.trim() || 'Could not package stream into MP4.'));
            return;
          }
          resolve();
        });
      });

    const fallbackPasses = isKnownHls
      ? [() => buildFallbackArgs(true, false), () => buildFallbackArgs(false, false), () => buildFallbackArgs(false, true)]
      : [() => buildFallbackArgs(false, false), () => buildFallbackArgs(false, true)];
    let lastFallbackErr: unknown = null;
    let fallbackDone = false;
    for (const makeArgs of fallbackPasses) {
      if (job.cancelled) throw new Error('Cancelled');
      safeUnlink(outMp4);
      try {
        await runFallbackFfmpeg(makeArgs());
        fallbackDone = true;
        break;
      } catch (e) {
        lastFallbackErr = e;
        if (job.cancelled) throw e;
      }
    }
    if (!fallbackDone) {
      throw lastFallbackErr instanceof Error ? lastFallbackErr : new Error('Could not package stream into MP4.');
    }
  }

  const stat = fs.statSync(outMp4);
  job.sizeBytes = stat.size;
  if (!(typeof maxBytesOverride === 'number' && maxBytesOverride > 0)) {
    const thumbCandidate = assertConfinedTmpPath(path.join(TMP_ROOT, `thumb_${safeId}.jpg`));
    // Run ffprobe metadata inspection and thumbnail generation in parallel for faster delivery
    const [meta, thumbPath] = await Promise.all([
      probeMediaMeta(outMp4),
      prepareThumbnail(job.poster, outMp4, thumbCandidate),
    ]);
    job.mediaDurationSec = meta.duration || Math.round(job.durationHintSec || 0);
    job.mediaWidth = meta.width || 1280;
    job.mediaHeight = meta.height || 720;
    job.thumbPath = thumbPath;
  }

  return outMp4;
}

async function downloadNoteToFile(job: InternalJob): Promise<string> {
  ensureTmpDir();
  const safeId = crypto.randomBytes(10).toString('hex');
  const outPdf = assertConfinedTmpPath(path.join(TMP_ROOT, `note_${safeId}.pdf`));
  job.mp4Path = outPdf;

  const cleanSource = unwrapProxyMediaUrl(job.streamUrl);
  const parsedUrl = validateExternalHttpUrl(cleanSource);
  const candidates: string[] = [parsedUrl.toString()];
  const lowerHost = parsedUrl.hostname.toLowerCase();
  if (lowerHost.includes('static.pw.live')) {
    const cf = new URL(parsedUrl.toString());
    cf.hostname = 'd2bps9p1kiy4ka.cloudfront.net';
    candidates.push(cf.toString());
  } else if (lowerHost === 'd2bps9p1kiy4ka.cloudfront.net') {
    const pw = new URL(parsedUrl.toString());
    pw.hostname = 'static.pw.live';
    candidates.push(pw.toString());
  }

  let lastErr: Error | null = null;
  for (const candidateUrl of candidates) {
    if (job.cancelled || job.abortController.signal.aborted) throw new Error('Cancelled');
    try {
      const candidateParsed = validateExternalHttpUrl(candidateUrl);
      const profiles = buildHeaderProfiles(candidateParsed, job.referer);
      let buf: Buffer | null = null;

      try {
        const { resp } = await fetchWithSmartHeaders(
          candidateParsed.toString(),
          profiles,
          job.abortController.signal,
        );
        if (resp.ok) {
          buf = Buffer.from(await resp.arrayBuffer());
        } else {
          lastErr = new Error(`HTTP ${resp.status}`);
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error('PDF download failed');
      }

      // Direct clean fallback without Referer/Origin (some CloudFront distributions prefer bare GET)
      if (!buf || buf.length < 256) {
        try {
          const directResp = await fetch(candidateParsed.toString(), {
            headers: {
              'User-Agent': BROWSER_UA,
              Accept: 'application/pdf,*/*;q=0.8',
            },
            redirect: 'follow',
            signal: combineAbortWithTimeout(job.abortController.signal, 25_000),
          });
          if (directResp.ok) {
            buf = Buffer.from(await directResp.arrayBuffer());
          } else {
            lastErr = new Error(`HTTP ${directResp.status}`);
          }
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error('PDF download failed');
        }
      }

      if (!buf || buf.length < 256) {
        lastErr = lastErr || new Error('Downloaded PDF is empty');
        continue;
      }

      // Reject HTML error/login pages masquerading as HTTP 200 PDF responses
      const headAscii = buf.subarray(0, 64).toString('utf8').trimStart();
      if (headAscii.startsWith('<!') || headAscii.startsWith('<html') || headAscii.startsWith('<HTML')) {
        lastErr = new Error('PDF link returned HTML instead of a PDF file');
        continue;
      }

      const hasMtproto = Boolean(getMtprotoCredentials());
      const maxAllowed = hasMtproto ? MAX_MTPROTO_BYTES : MAX_BOT_API_BYTES;
      if (buf.length > maxAllowed) {
        throw new Error('PDF file limit se badi hai.');
      }
      await fs.promises.writeFile(outPdf, buf);
      job.sizeBytes = buf.length;
      job.progress = 90;
      job.phaseLabel = 'PDF ready for Telegram...';
      job.updatedAt = Date.now();
      return outPdf;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('PDF download failed');
    }
  }
  throw lastErr || new Error('PDF download nahi ho paya');
}

async function resolveMtprotoPeer(
  client: TelegramClient,
  job: InternalJob,
): Promise<Api.TypeInputPeer | null> {
  if (job.inputPeer) return job.inputPeer;
  if (!job.chatId) return null;

  const cached = peerCache.get(job.chatId);
  if (cached) {
    job.inputPeer = cached;
    return cached;
  }

  // When Cloud Run HTTP Webhook arrives slightly ahead of parallel MTProto NewMessage,
  // wait briefly for peerCache to be populated by the live MTProto push event!
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    const arrived = job.inputPeer || peerCache.get(job.chatId);
    if (arrived) {
      job.inputPeer = arrived;
      return arrived;
    }
  }

  try {
    const rawTarget: string | number = /^-?\d+$/.test(job.chatId) ? Number(job.chatId) : job.chatId;
    const entity = await client.getInputEntity(rawTarget);
    peerCache.set(job.chatId, entity);
    job.inputPeer = entity;
    return entity;
  } catch {
    // Fallback: try resolving by username stored from Webhook metadata
    const knownUser = botAdminDb.users[job.chatId];
    if (knownUser?.username) {
      try {
        const byUser = await client.getInputEntity(knownUser.username);
        peerCache.set(job.chatId, byUser);
        job.inputPeer = byUser;
        return byUser;
      } catch {
        // ignore
      }
    }
    return null;
  }
}

async function uploadViaCachedBotFileId(
  token: string,
  chatId: string,
  botFileId: string,
  caption: string,
  mediaType: TelegramMediaType = 'video',
): Promise<boolean> {
  const endpoint = mediaType === 'note' ? 'sendDocument' : 'sendVideo';
  const payload =
    mediaType === 'note'
      ? {
          chat_id: chatId,
          document: botFileId,
          caption: caption.slice(0, 1020),
        }
      : {
          chat_id: chatId,
          video: botFileId,
          caption: caption.slice(0, 1020),
          supports_streaming: true,
        };
  const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const json = (await resp.json()) as { ok?: boolean };
  return Boolean(resp.ok && json.ok);
}

async function uploadNoteViaBotApi(
  token: string,
  job: InternalJob,
  caption: string,
): Promise<{ fileId: string }> {
  if (!job.mp4Path || !job.chatId) throw new Error('Missing PDF file or chat target');
  const fileBuf = await fs.promises.readFile(job.mp4Path);
  const form = new FormData();
  form.append('chat_id', job.chatId);
  form.append('caption', caption.slice(0, 1020));
  const cleanName = sanitizeFileBaseName(job.title).replace(/\.pdf$/i, '');
  const displayName = `${cleanName}.pdf`;
  form.append('document', new Blob([fileBuf], { type: 'application/pdf' }), displayName);

  const uploadStartedAt = Date.now();
  const totalBytes = fileBuf.length;
  const estUploadSec = Math.max(1.8, totalBytes / (12 * 1024 * 1024));
  job.progress = 25;
  job.totalBytesEst = totalBytes;
  job.phaseLabel = 'Uploading PDF to Telegram...';
  job.updatedAt = Date.now();
  updateTelegramProgressNotice(
    job,
    formatTelegramProgressBlock({
      phase: 'uploading',
      title: job.title,
      isNote: true,
      percent: 25,
      doneBytes: Math.round(totalBytes * 0.25),
      totalBytes,
      etaSec: Math.ceil(estUploadSec),
      tick: (job.animTick || 0) + 1,
    }),
    true,
  );

  const pulseTimer = setInterval(() => {
    if (job.cancelled || job.stage !== 'uploading') return;
    const elapsedSec = (Date.now() - uploadStartedAt) / 1000;
    const simPct = Math.min(94, Math.max(25, Math.round(25 + (elapsedSec / estUploadSec) * 69)));
    const simBytes = Math.round((simPct / 100) * totalBytes);
    const speedVal = Math.max(1.2, simBytes / (1024 * 1024) / Math.max(0.3, elapsedSec));
    const etaSec = Math.max(1, Math.ceil(estUploadSec - elapsedSec));
    job.progress = simPct;
    job.speedMbps = speedVal;
    job.etaSec = etaSec;
    job.phaseLabel = `Uploading PDF · ${simPct}%`;
    job.updatedAt = Date.now();
    updateTelegramProgressNotice(
      job,
      formatTelegramProgressBlock({
        phase: 'uploading',
        title: job.title,
        isNote: true,
        percent: simPct,
        speedMbps: speedVal,
        doneBytes: simBytes,
        totalBytes,
        etaSec,
        tick: (job.animTick || 0) + 1,
      }),
    );
  }, 1150);

  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendDocument`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(2 * 60 * 1000),
    });
    const json = (await resp.json()) as {
      ok?: boolean;
      description?: string;
      result?: { document?: { file_id?: string } };
    };
    if (!resp.ok || !json.ok) {
      throw new Error(json.description || 'Telegram PDF upload failed');
    }
    return { fileId: json.result?.document?.file_id || '' };
  } finally {
    clearInterval(pulseTimer);
  }
}

async function uploadViaBotApi(
  token: string,
  job: InternalJob,
  caption: string,
): Promise<{ fileId: string }> {
  if (!job.mp4Path || !job.chatId) throw new Error('Missing video file or chat target');
  const fileBuf = await fs.promises.readFile(job.mp4Path);
  const form = new FormData();
  form.append('chat_id', job.chatId);
  form.append('caption', caption.slice(0, 1020));
  form.append('supports_streaming', 'true');
  if (job.mediaDurationSec > 0) form.append('duration', String(job.mediaDurationSec));
  if (job.mediaWidth > 0) form.append('width', String(job.mediaWidth));
  if (job.mediaHeight > 0) form.append('height', String(job.mediaHeight));

  const displayName = `${sanitizeFileBaseName(job.title)} (${job.qualityLabel}).mp4`;
  form.append('video', new Blob([fileBuf], { type: 'video/mp4' }), displayName);

  if (job.thumbPath && fs.existsSync(job.thumbPath)) {
    const thumbBuf = await fs.promises.readFile(job.thumbPath);
    form.append('thumbnail', new Blob([thumbBuf], { type: 'image/jpeg' }), 'thumb.jpg');
  }

  const uploadStartedAt = Date.now();
  const totalBytes = fileBuf.length;
  const estUploadSec = Math.max(2.2, totalBytes / (14 * 1024 * 1024));
  job.progress = 18;
  job.totalBytesEst = totalBytes;
  job.speedMbps = 14;
  job.etaSec = Math.ceil(estUploadSec);
  job.phaseLabel = 'Uploading to Telegram · 18%';
  job.updatedAt = Date.now();
  updateTelegramProgressNotice(
    job,
    formatTelegramProgressBlock({
      phase: 'uploading',
      title: job.title,
      qualityLabel: job.qualityLabel,
      isNote: false,
      percent: 18,
      speedMbps: 14,
      doneBytes: Math.round(totalBytes * 0.18),
      totalBytes,
      etaSec: Math.ceil(estUploadSec),
      tick: (job.animTick || 0) + 1,
    }),
    true,
  );

  const pulseTimer = setInterval(() => {
    if (job.cancelled || job.stage !== 'uploading') return;
    const elapsedSec = (Date.now() - uploadStartedAt) / 1000;
    const simPct = Math.min(95, Math.max(18, Math.round(18 + (1 - Math.exp(-elapsedSec / Math.max(1.2, estUploadSec * 0.65))) * 77)));
    const simBytes = Math.round((simPct / 100) * totalBytes);
    const speedVal = Math.max(2.5, simBytes / (1024 * 1024) / Math.max(0.3, elapsedSec));
    const etaSec = Math.max(1, Math.ceil(((100 - simPct) / Math.max(1, simPct)) * elapsedSec));
    job.progress = simPct;
    job.speedMbps = speedVal;
    job.etaSec = etaSec;
    job.phaseLabel = `Uploading · ${simPct}% (${speedVal.toFixed(1)} MB/s)`;
    job.updatedAt = Date.now();
    updateTelegramProgressNotice(
      job,
      formatTelegramProgressBlock({
        phase: 'uploading',
        title: job.title,
        qualityLabel: job.qualityLabel,
        isNote: false,
        percent: simPct,
        speedMbps: speedVal,
        doneBytes: simBytes,
        totalBytes,
        etaSec,
        tick: (job.animTick || 0) + 1,
      }),
    );
  }, 1150);

  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendVideo`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(4 * 60 * 1000),
    });
    const json = (await resp.json()) as {
      ok?: boolean;
      description?: string;
      result?: { video?: { file_id?: string } };
    };
    if (!resp.ok || !json.ok) {
      throw new Error(json.description || 'Telegram upload failed');
    }
    return { fileId: json.result?.video?.file_id || '' };
  } finally {
    clearInterval(pulseTimer);
  }
}

async function uploadViaPyrogram(job: InternalJob, caption: string): Promise<{ fileId: string }> {
  if (!job.mp4Path || !job.chatId) throw new Error('Missing file or chat target');
  const scriptPath = path.resolve(process.cwd(), 'scripts', 'pyrogram_uploader.py');
  const displayName = `${sanitizeFileBaseName(job.title)} (${job.qualityLabel}).mp4`;

  const args = [
    scriptPath,
    '--chat-id',
    job.chatId,
    '--file',
    job.mp4Path,
    '--caption',
    caption.slice(0, 1020),
    '--duration',
    String(job.mediaDurationSec || 0),
    '--width',
    String(job.mediaWidth || 0),
    '--height',
    String(job.mediaHeight || 0),
    '--file-name',
    displayName,
  ];
  if (job.thumbPath) {
    args.push('--thumb', job.thumbPath);
  }

  return new Promise((resolve, reject) => {
    const proc = spawn('python3', args, { shell: false, env: process.env });
    job.pyrogramProc = proc;
    let fileId = '';
    let lastError = '';

    proc.stdout?.on('data', (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line) as {
            type?: string;
            percent?: number;
            file_id?: string;
            error?: string;
          };
          if (ev.type === 'progress' && typeof ev.percent === 'number') {
            job.progress = ev.percent;
            job.phaseLabel = `Uploading · ${ev.percent}%`;
            job.updatedAt = Date.now();
            updateTelegramProgressNotice(
              job,
              `🚀 Uploading: ${job.title} (${job.qualityLabel}) · ${ev.percent}%`,
            );
          } else if (ev.type === 'done') {
            fileId = ev.file_id || '';
          } else if (ev.type === 'error' && ev.error) {
            lastError = ev.error;
          }
        } catch {
          // ignore
        }
      }
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      lastError = (lastError + ' ' + chunk.toString('utf8')).trim().slice(-500);
    });

    proc.on('error', (err) => {
      job.pyrogramProc = null;
      reject(err);
    });

    proc.on('close', (code) => {
      job.pyrogramProc = null;
      if (job.cancelled) {
        reject(new Error('Cancelled'));
        return;
      }
      if (code !== 0) {
        reject(new Error(lastError || 'Pyrogram upload failed'));
        return;
      }
      resolve({ fileId });
    });
  });
}

async function uploadViaMtproto(
  token: string,
  apiId: number,
  apiHash: string,
  job: InternalJob,
  caption: string,
): Promise<{
  needsFreshStart?: boolean;
  mtprotoDoc?: CachedTelegramVideo['mtprotoDoc'];
}> {
  if (!job.mp4Path || !job.chatId) throw new Error('Missing file or chat target');
  const client = await getWarmMtprotoClient(token, apiId, apiHash);
  const peer = await resolveMtprotoPeer(client, job);

  if (!peer) {
    return { needsFreshStart: true };
  }

  const stat = fs.statSync(job.mp4Path);
  const isNote = job.mediaType === 'note';
  const displayName = isNote
    ? `${sanitizeFileBaseName(job.title).replace(/\.pdf$/i, '')}.pdf`
    : `${sanitizeFileBaseName(job.title)} (${job.qualityLabel}).mp4`;
  const customFile = new CustomFile(displayName, stat.size, job.mp4Path);
  const validThumb =
    !isNote && job.thumbPath && fs.existsSync(job.thumbPath) && fs.statSync(job.thumbPath).size > 400
      ? job.thumbPath
      : undefined;

  let lastPct = -1;

  // Ultra-fast Persistent Multi-Socket Parallel MTProto Uploader:
  // Reuses up to 8 pre-warmed, InitConnection-initialized TCP MTProtoSender pipes to Telegram's media DC
  // (0ms cold-start!) and pipelines 4 x 512 KB parts per socket (32 parts / 16 MB in flight simultaneously).
  const fastUploadInputFile = async (
    targetClient: TelegramClient,
    workersCount: number,
  ): Promise<Api.InputFileBig | Api.InputFile> => {
    const bigIntMod = await import('big-integer');
    const bigInt = bigIntMod.default;
    const isLarge = stat.size > 10 * 1024 * 1024;
    const partSize = 512 * 1024; // Max Telegram part size (512 KB) minimizes RPC round-trips
    const partCount = Math.ceil(stat.size / partSize);
    const idBuf = crypto.randomBytes(8);
    const fileId = bigInt(idBuf.readBigInt64LE(0).toString());

    const desiredSockets =
      stat.size > 40 * 1024 * 1024
        ? MTPROTO_UPLOAD_POOL_SIZE
        : stat.size > 12 * 1024 * 1024
          ? 6
          : Math.min(4, Math.max(2, partCount));

    // Pull immediately from our persistent warm TCP socket pool (0ms startup when already warm!)
    const [poolSenders] = await Promise.all([
      ensureWarmUploadPool(targetClient, desiredSockets).catch(() => [] as MTProtoSender[]),
      targetClient.getSender(targetClient.session.dcId).catch(() => null),
    ]);

    const fh = await fs.promises.open(job.mp4Path!, 'r');
    const uploadStartedAt = Date.now();
    let nextPart = 0;
    let doneParts = 0;
    let uploadErr: unknown = null;

    job.totalBytesEst = stat.size;
    updateTelegramProgressNotice(
      job,
      formatTelegramProgressBlock({
        phase: 'uploading',
        title: job.title,
        qualityLabel: job.qualityLabel,
        isNote,
        percent: 4,
        doneBytes: 0,
        totalBytes: stat.size,
        tick: (job.animTick || 0) + 1,
      }),
      true,
    );

    const pickSenderForAttempt = async (
      workerIdx: number,
      attempt: number,
    ): Promise<MTProtoSender> => {
      if (poolSenders.length > 0 && attempt < 3) {
        for (let probe = 0; probe < poolSenders.length; probe += 1) {
          const cand = poolSenders[(workerIdx + attempt + probe) % poolSenders.length];
          if (cand && cand.isConnected()) {
            return cand;
          }
        }
      }
      return targetClient.getSender(targetClient.session.dcId);
    };

    const uploadWorker = async (workerIdx: number) => {
      while (true) {
        if (uploadErr || job.cancelled) return;
        const partIdx = nextPart;
        nextPart += 1;
        if (partIdx >= partCount) return;

        const offset = partIdx * partSize;
        const len = Math.min(partSize, stat.size - offset);
        const buf = Buffer.allocUnsafe(len);
        let bytesRead = 0;
        while (bytesRead < len) {
          const res = await fh.read(buf, bytesRead, len - bytesRead, offset + bytesRead);
          if (res.bytesRead <= 0) break;
          bytesRead += res.bytesRead;
        }
        const payload = bytesRead === len ? buf : buf.subarray(0, bytesRead);

        let sentPart = false;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          if (uploadErr || job.cancelled) return;
          let sender: MTProtoSender | undefined;
          try {
            sender = await pickSenderForAttempt(workerIdx, attempt);
            const rpc = isLarge
              ? new Api.upload.SaveBigFilePart({
                  fileId,
                  filePart: partIdx,
                  fileTotalParts: partCount,
                  bytes: payload,
                })
              : new Api.upload.SaveFilePart({
                  fileId,
                  filePart: partIdx,
                  bytes: payload,
                });
            await Promise.race([
              sender.send(rpc),
              new Promise<never>((_, rej) =>
                setTimeout(() => rej(new Error('PART_UPLOAD_TIMEOUT')), 18_000),
              ),
            ]);
            sentPart = true;
            break;
          } catch (err) {
            const floodSec = (err as { seconds?: number })?.seconds;
            if (typeof floodSec === 'number' && floodSec > 0 && floodSec <= 30) {
              await new Promise((r) => setTimeout(r, floodSec * 1000));
              continue;
            }
            if (attempt >= 4) {
              uploadErr = err;
              return;
            }
            await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
          }
        }
        if (!sentPart) return;

        doneParts += 1;
        const pct = Math.min(99, Math.max(1, Math.round((doneParts / partCount) * 100)));
        if (pct !== lastPct) {
          lastPct = pct;
          const elapsedSec = Math.max(0.2, (Date.now() - uploadStartedAt) / 1000);
          const uploadedBytes = Math.min(stat.size, doneParts * partSize);
          const speedVal = Math.min(999, uploadedBytes / (1024 * 1024) / elapsedSec);
          const bytesPerSec = uploadedBytes / elapsedSec;
          const etaSec =
            bytesPerSec > 0 ? Math.max(0, Math.ceil((stat.size - uploadedBytes) / bytesPerSec)) : null;
          job.progress = pct;
          job.sizeBytes = uploadedBytes;
          job.totalBytesEst = stat.size;
          job.speedMbps = speedVal;
          job.etaSec = etaSec;
          job.phaseLabel = `Uploading · ${pct}% (${speedVal.toFixed(1)} MB/s)`;
          job.updatedAt = Date.now();
          updateTelegramProgressNotice(
            job,
            formatTelegramProgressBlock({
              phase: 'uploading',
              title: job.title,
              qualityLabel: job.qualityLabel,
              isNote,
              percent: pct,
              speedMbps: speedVal,
              doneBytes: uploadedBytes,
              totalBytes: stat.size,
              etaSec,
              tick: (job.animTick || 0) + 1,
            }),
          );
        }
      }
    };

    try {
      const targetParallel =
        poolSenders.length > 0
          ? Math.min(workersCount, poolSenders.length * 4)
          : Math.min(12, workersCount);
      const effectiveWorkers = Math.max(1, Math.min(targetParallel, partCount));
      await Promise.all(
        Array.from({ length: effectiveWorkers }, (_, idx) => uploadWorker(idx)),
      );
      if (job.cancelled) throw new Error('Cancelled');
      if (uploadErr) throw uploadErr;
    } finally {
      await fh.close().catch(() => {});
      // Keep warmUploadPool sockets open & hot for instant 0ms startup on the next lecture!
    }

    return isLarge
      ? new Api.InputFileBig({ id: fileId, parts: partCount, name: displayName })
      : new Api.InputFile({ id: fileId, parts: partCount, name: displayName, md5Checksum: '' });
  };

  let activeClient = client;
  let activePeer = peer;
  const doSend = async (
    targetClient: TelegramClient,
    targetPeer: Api.TypeInputPeer,
    workersCount: number,
    withThumb: boolean,
    useSlidingWindow = true,
  ) => {
    const fileToSend: Api.InputFileBig | Api.InputFile | CustomFile = useSlidingWindow
      ? await fastUploadInputFile(targetClient, workersCount)
      : customFile;
    return targetClient.sendFile(targetPeer, {
      file: fileToSend,
      fileSize: stat.size,
      forceDocument: isNote,
      thumb: withThumb ? validThumb : undefined,
      supportsStreaming: !isNote,
      caption: caption.slice(0, 1020),
      workers: workersCount,
      attributes: isNote
        ? [new Api.DocumentAttributeFilename({ fileName: displayName })]
        : [
            new Api.DocumentAttributeVideo({
              duration: job.mediaDurationSec || 0,
              w: job.mediaWidth || 1280,
              h: job.mediaHeight || 720,
              supportsStreaming: true,
            }),
            new Api.DocumentAttributeFilename({
              fileName: displayName,
            }),
          ],
      progressCallback: (progress: number) => {
        if (job.cancelled) return;
        const pct = Math.min(99, Math.max(1, Math.round(progress * 100)));
        if (pct !== lastPct) {
          lastPct = pct;
          job.progress = pct;
          job.phaseLabel = `Uploading · ${pct}%`;
          job.updatedAt = Date.now();
          updateTelegramProgressNotice(
            job,
            formatTelegramProgressBlock({
              phase: 'uploading',
              title: job.title,
              qualityLabel: job.qualityLabel,
              isNote,
              percent: pct,
              doneBytes: Math.round(stat.size * progress),
              totalBytes: stat.size,
              tick: (job.animTick || 0) + 1,
            }),
          );
        }
      },
    });
  };

  let sent: Api.Message;
  try {
    sent = await doSend(activeClient, activePeer, MTPROTO_UPLOAD_WORKERS, Boolean(validThumb), true);
  } catch (firstErr) {
    if (job.cancelled) throw firstErr;
    const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (
      /CONNECTION_NOT_INITED|Not connected|AUTH_KEY|TIMEOUT|CLOSED|Broken pipe|ECONNRESET|ETIMEDOUT/i.test(
        errMsg,
      )
    ) {
      console.warn('[Telegram MTProto] Connection stale on Cloud Run, reconnecting once:', errMsg);
      await clearWarmUploadPool();
      try {
        await mtprotoClient?.disconnect();
      } catch {
        // ignore
      }
      mtprotoClient = null;
      mtprotoConnectPromise = null;
      activeClient = await getWarmMtprotoClient(token, apiId, apiHash);
      const refreshedPeer = await resolveMtprotoPeer(activeClient, job);
      if (refreshedPeer) activePeer = refreshedPeer;
    } else {
      console.warn('[Telegram MTProto] Primary upload retry with 8 workers:', firstErr);
    }
    sent = await doSend(activeClient, activePeer, 8, false, false);
  }

  let mtprotoDoc: CachedTelegramVideo['mtprotoDoc'];
  const media = sent?.media;
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    mtprotoDoc = {
      id: media.document.id.toString(),
      accessHash: media.document.accessHash.toString(),
      fileReferenceBase64: Buffer.from(media.document.fileReference).toString('base64'),
    };
  }
  return { mtprotoDoc };
}

async function dispatchUpload(job: InternalJob): Promise<void> {
  if (job.uploadStarted || job.cancelled || !job.chatId) return;
  job.uploadStarted = true;
  const token = getBotToken();
  if (!token) {
    job.stage = 'error';
    job.error = 'TELEGRAM_BOT_TOKEN is not configured.';
    job.updatedAt = Date.now();
    cleanupJobArtifacts(job);
    return;
  }

  const isNote = job.mediaType === 'note';
  const captionLines = [isNote ? `📄 ${job.title}` : job.title];
  if (job.subtitle) captionLines.push(job.subtitle);
  if (!isNote) captionLines.push(`Quality: ${job.qualityLabel}`);
  captionLines.push('', BOT_FOOTER);
  const caption = captionLines.join('\n');

  let waitingForFreshStart = false;

  try {
    const mtproto = getMtprotoCredentials();

    // 1. Instant DB cache hit? Deliver actual video or PDF in <0.5s!
    const cached = fileCache.get(job.cacheKey);
    if (cached) {
      job.stage = 'uploading';
      job.progress = 85;
      job.phaseLabel = 'Sending instantly from cache...';
      job.updatedAt = Date.now();

      if (cached.botFileId) {
        const ok = await uploadViaCachedBotFileId(token, job.chatId, cached.botFileId, caption, job.mediaType);
        if (ok) {
          recordSuccessfulBotDownload(job.chatId, job.mediaType);
          job.stage = 'sent';
          job.progress = 100;
          job.cachedHit = true;
          job.engineUsed = 'cache';
          job.sizeBytes = cached.sizeBytes;
          job.phaseLabel = 'Delivered to Telegram!';
          job.updatedAt = Date.now();
          if (job.statusMessageId) {
            void deleteBotMessage(token, job.chatId, job.statusMessageId);
          }
          return;
        }
      }

      if (cached.mtprotoDoc && mtproto) {
        const client = await getWarmMtprotoClient(token, mtproto.apiId, mtproto.apiHash);
        const peer = await resolveMtprotoPeer(client, job);
        if (peer) {
          try {
            const bigIntMod = await import('big-integer');
            const bigInt = bigIntMod.default;
            await client.sendFile(peer, {
              file: new Api.InputMediaDocument({
                id: new Api.InputDocument({
                  id: bigInt(cached.mtprotoDoc.id),
                  accessHash: bigInt(cached.mtprotoDoc.accessHash),
                  fileReference: Buffer.from(cached.mtprotoDoc.fileReferenceBase64, 'base64'),
                }),
              }),
              caption: caption.slice(0, 1020),
            });
            recordSuccessfulBotDownload(job.chatId, job.mediaType);
            job.stage = 'sent';
            job.progress = 100;
            job.cachedHit = true;
            job.engineUsed = 'cache';
            job.sizeBytes = cached.sizeBytes;
            job.phaseLabel = 'Delivered to Telegram!';
            job.updatedAt = Date.now();
            if (job.statusMessageId) {
              void deleteBotMessage(token, job.chatId, job.statusMessageId);
            }
            return;
          } catch {
            fileCache.delete(job.cacheKey);
            persistCacheDb();
          }
        }
      }
    }

    if (!job.mp4Path || !fs.existsSync(job.mp4Path)) {
      job.stage = 'preparing';
      job.progress = 5;
      job.phaseLabel = isNote ? 'Downloading PDF...' : 'Downloading stream...';
      job.updatedAt = Date.now();
      if (isNote) {
        await downloadNoteToFile(job);
      } else {
        await remuxStreamToMp4(job);
      }
    }

    if (!job.mp4Path || !fs.existsSync(job.mp4Path)) {
      throw new Error(isNote ? 'Prepared PDF file is unavailable.' : 'Prepared MP4 file is unavailable.');
    }

    const sizeBytes = fs.statSync(job.mp4Path).size;
    job.sizeBytes = sizeBytes;

    if (sizeBytes > MAX_MTPROTO_BYTES) {
      throw new Error(
        isNote
          ? 'PDF 2 GB limit se badi hai.'
          : 'Video 2 GB limit se bada hai. Please lower quality select karein.',
      );
    }

    job.stage = 'uploading';
    job.progress = 4;
    job.phaseLabel = 'Uploading to Telegram...';
    job.updatedAt = Date.now();
    void sendBotChatAction(token, job.chatId, isNote ? 'upload_document' : 'upload_video');

    const preferredEngine = (process.env.TELEGRAM_ENGINE || 'mtproto').trim().toLowerCase();
    const pyroAvail = !isNote ? await checkPyrogramAvailable() : false;

    // ULTRA-FAST PATH for ALL media (PDF notes AND videos) <= 46 MB:
    // Native C++ HTTPS Bot API uploads 10x-20x faster than JS MTProto (~2-3s for 45 MB)
    // AND caches a permanent botFileId for <0.3s instant future deliveries!
    // Automatically falls back to MTProto if Bot API rejects or times out.
    let deliveredViaBotApiFastPath = false;
    if (sizeBytes <= MAX_BOT_API_BYTES) {
      try {
        job.engineUsed = 'bot-api';
        const { fileId } = isNote
          ? await uploadNoteViaBotApi(token, job, caption)
          : await uploadViaBotApi(token, job, caption);
        if (fileId) {
          fileCache.set(job.cacheKey, {
            mediaType: isNote ? 'note' : 'video',
            botFileId: fileId,
            sizeBytes,
            durationSec: isNote ? 0 : job.mediaDurationSec,
            width: isNote ? 0 : job.mediaWidth,
            height: isNote ? 0 : job.mediaHeight,
            updatedAt: Date.now(),
          });
          persistCacheDb();
        }
        deliveredViaBotApiFastPath = true;
      } catch (botFastErr) {
        if (job.cancelled || !mtproto) throw botFastErr;
        console.warn('[Telegram] Bot API fast path failed, falling back to MTProto:', botFastErr);
      }
    }

    if (deliveredViaBotApiFastPath) {
      // Already uploaded and cached above
    } else if (!isNote && mtproto && pyroAvail && preferredEngine === 'pyrogram') {
      job.engineUsed = 'pyrogram';
      const { fileId } = await uploadViaPyrogram(job, caption);
      if (fileId) {
        fileCache.set(job.cacheKey, {
          mediaType: 'video',
          botFileId: fileId,
          sizeBytes,
          durationSec: job.mediaDurationSec,
          width: job.mediaWidth,
          height: job.mediaHeight,
          updatedAt: Date.now(),
        });
        persistCacheDb();
      }
    } else if (mtproto) {
      job.engineUsed = 'mtproto';
      try {
        const res = await uploadViaMtproto(token, mtproto.apiId, mtproto.apiHash, job, caption);
        if (res.needsFreshStart) {
          if (sizeBytes <= MAX_BOT_API_BYTES) {
            job.engineUsed = 'bot-api';
            const { fileId } = isNote
              ? await uploadNoteViaBotApi(token, job, caption)
              : await uploadViaBotApi(token, job, caption);
            if (fileId) {
              fileCache.set(job.cacheKey, {
                mediaType: job.mediaType,
                botFileId: fileId,
                sizeBytes,
                durationSec: job.mediaDurationSec,
                width: job.mediaWidth,
                height: job.mediaHeight,
                updatedAt: Date.now(),
              });
              persistCacheDb();
            }
          } else {
            const origChatId = job.chatId;
            if (origChatId) {
              const notice = `⚡ Video ready hai! Send karne ke liye website par dubara Get on Telegram tap karein aur Start dabayein.\n\n${BOT_FOOTER}`;
              if (job.statusMessageId) {
                void editBotTextMessage(token, origChatId, job.statusMessageId, notice);
              } else {
                void sendBotTextMessage(token, origChatId, notice);
              }
            }
            waitingForFreshStart = true;
            job.uploadStarted = false;
            job.chatId = null;
            job.stage = 'awaiting_start';
            job.progress = 100;
            job.phaseLabel = 'Ready! Tap Start in Telegram';
            job.updatedAt = Date.now();
            return;
          }
        }
        if (res.mtprotoDoc) {
          fileCache.set(job.cacheKey, {
            mediaType: job.mediaType,
            mtprotoDoc: res.mtprotoDoc,
            sizeBytes,
            durationSec: job.mediaDurationSec,
            width: job.mediaWidth,
            height: job.mediaHeight,
            updatedAt: Date.now(),
          });
          persistCacheDb();
        }
      } catch (mtErr) {
        if (job.cancelled) throw mtErr;
        if (sizeBytes <= MAX_BOT_API_BYTES) {
          console.warn('[Telegram] MTProto failed, falling back to Bot API:', mtErr);
          job.engineUsed = 'bot-api';
          const { fileId } = isNote
            ? await uploadNoteViaBotApi(token, job, caption)
            : await uploadViaBotApi(token, job, caption);
          if (fileId) {
            fileCache.set(job.cacheKey, {
              mediaType: job.mediaType,
              botFileId: fileId,
              sizeBytes,
              durationSec: job.mediaDurationSec,
              width: job.mediaWidth,
              height: job.mediaHeight,
              updatedAt: Date.now(),
            });
            persistCacheDb();
          }
        } else {
          throw mtErr;
        }
      }
    } else {
      if (sizeBytes > MAX_BOT_API_BYTES) {
        const mb = Math.round(sizeBytes / (1024 * 1024));
        throw new Error(
          `${isNote ? 'PDF' : 'Video'} ${mb} MB ka hai (standard Bot API limit 49 MB hai). 2 GB fast delivery ke liye valid 7–8 digit TELEGRAM_API_ID aur TELEGRAM_API_HASH Secrets mein update karein.`,
        );
      }
      job.engineUsed = 'bot-api';
      const { fileId } = isNote
        ? await uploadNoteViaBotApi(token, job, caption)
        : await uploadViaBotApi(token, job, caption);
      if (fileId) {
        fileCache.set(job.cacheKey, {
          mediaType: job.mediaType,
          botFileId: fileId,
          sizeBytes,
          durationSec: job.mediaDurationSec,
          width: job.mediaWidth,
          height: job.mediaHeight,
          updatedAt: Date.now(),
        });
        persistCacheDb();
      }
    }

    if (job.chatId) {
      recordSuccessfulBotDownload(job.chatId, job.mediaType);
    }
    job.stage = 'sent';
    job.progress = 100;
    job.phaseLabel = 'Delivered to Telegram!';
    job.updatedAt = Date.now();

    if (job.statusMessageId && job.chatId) {
      void deleteBotMessage(token, job.chatId, job.statusMessageId);
    }
  } catch (err) {
    if (job.cancelled) {
      job.stage = 'cancelled';
      job.phaseLabel = 'Cancelled';
    } else {
      console.error('[Telegram Delivery Error - dispatchUpload]', err);
      const errMsg = sanitizeTelegramError(err);
      job.stage = 'error';
      job.error = errMsg;
      job.phaseLabel = 'Delivery failed';
      if (job.chatId) {
        if (job.statusMessageId) {
          void editBotTextMessage(token, job.chatId, job.statusMessageId, `❌ ${errMsg}`);
        } else {
          void sendBotTextMessage(token, job.chatId, `❌ ${errMsg}`);
        }
      }
    }
    job.updatedAt = Date.now();
  } finally {
    if (!waitingForFreshStart) {
      cleanupJobArtifacts(job);
    }
  }
}

function pruneOldJobs(): void {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs.entries()) {
    if (job.updatedAt < cutoff) {
      cleanupJobArtifacts(job);
      startParamToJobId.delete(job.startParam);
      jobs.delete(id);
    }
  }
}

function countActiveJobs(): number {
  let active = 0;
  for (const job of jobs.values()) {
    if (job.stage === 'queued' || job.stage === 'preparing' || job.stage === 'uploading') {
      active += 1;
    }
  }
  return active;
}

function toView(job: InternalJob): TelegramDeliveryJobView {
  return {
    jobId: job.jobId,
    startParam: job.startParam,
    deepLink: job.deepLink,
    botUsername: job.botUsername,
    stage: job.stage,
    progress: job.progress,
    phaseLabel: job.phaseLabel,
    chatId: job.chatId,
    sizeBytes: job.sizeBytes,
    cachedHit: job.cachedHit,
    engineUsed: job.engineUsed,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export async function createTelegramDeliveryJob(
  req: TelegramDeliveryRequest,
): Promise<TelegramDeliveryJobView> {
  loadDatabasesOnce();
  pruneOldJobs();

  const prepared = await prepareTelegramToken(req);

  if (countActiveJobs() >= MAX_CONCURRENT_JOBS) {
    throw new Error('Another Telegram delivery is currently running. Please wait a moment.');
  }

  prewarmTelegramToken(prepared.startParam);

  const now = Date.now();
  const jobId = crypto.randomBytes(10).toString('hex');
  const record = tokenDb.get(prepared.startParam)!;

  const job: InternalJob = {
    mediaType: record.mediaType || 'video',
    jobId,
    startParam: prepared.startParam,
    deepLink: prepared.deepLink,
    botUsername: prepared.botUsername,
    stage: 'awaiting_start',
    progress: prepared.cachedHit ? 100 : 10,
    phaseLabel: 'Opening Telegram...',
    chatId: null,
    sizeBytes: null,
    cachedHit: prepared.cachedHit,
    engineUsed: prepared.cachedHit ? 'cache' : null,
    error: null,
    createdAt: now,
    updatedAt: now,
    lectureKey: record.lectureKey,
    cacheKey: record.cacheKey,
    title: record.title,
    subtitle: record.subtitle,
    streamUrl: record.streamUrl,
    extraQuery: record.extraQuery,
    qualityLabel: record.qualityLabel,
    referer: record.referer,
    poster: record.poster,
    durationHintSec: record.durationHintSec,
    clearKeys: sanitizeClearKeysRecord(record.clearKeys),
    batchId: sanitizeStudyHulkParam(record.batchId),
    subjectId: sanitizeStudyHulkParam(record.subjectId),
    childId: sanitizeStudyHulkParam(record.childId),
    workDir: null,
    mp4Path: null,
    thumbPath: null,
    mediaWidth: 1280,
    mediaHeight: 720,
    mediaDurationSec: 0,
    readyForUpload: prepared.cachedHit,
    uploadStarted: false,
    cancelled: false,
    inputPeer: null,
    statusMessageId: null,
    lastTelegramEditAt: 0,
    ffmpegProc: null,
    pyrogramProc: null,
    abortController: new AbortController(),
  };

  jobs.set(jobId, job);
  return toView(job);
}

export function getTelegramDeliveryJob(jobId: string): TelegramDeliveryJobView | null {
  if (!/^[a-f0-9]{16,32}$/.test(jobId)) return null;
  const job = jobs.get(jobId);
  return job ? toView(job) : null;
}

export function cancelTelegramDeliveryJob(jobId: string): boolean {
  if (!/^[a-f0-9]{16,32}$/.test(jobId)) return false;
  const job = jobs.get(jobId);
  if (!job) return false;
  job.cancelled = true;
  job.stage = 'cancelled';
  job.phaseLabel = 'Cancelled';
  job.updatedAt = Date.now();
  try {
    job.abortController.abort();
  } catch {
    // ignore
  }
  try {
    job.ffmpegProc?.kill('SIGKILL');
  } catch {
    // ignore
  }
  try {
    job.pyrogramProc?.kill('SIGKILL');
  } catch {
    // ignore
  }
  cleanupJobArtifacts(job);
  return true;
}

// ---------------------------------------------------------------------------
// Direct In-App ClearKey DASH -> Decrypted MP4 Job Pipeline
// Allows saving the EXACT playing DASH lecture inside App Downloads (Offline Vault)
// ---------------------------------------------------------------------------

export interface DashDownloadJobView {
  jobId: string;
  stage: 'preparing' | 'ready' | 'error' | 'cancelled';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  qualityLabel: string;
  phaseLabel: string;
  error: string | null;
}

interface DashDownloadEntry {
  jobId: string;
  stage: 'preparing' | 'ready' | 'error' | 'cancelled';
  mp4Path: string;
  sizeBytes: number;
  filename: string;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  innerJob: InternalJob;
}

const dashDownloadJobs = new Map<string, DashDownloadEntry>();
const DASH_DOWNLOAD_JOB_TTL_MS = 15 * 60 * 1000;
const MAX_CONCURRENT_DASH_DOWNLOADS = 8;

function pruneDashDownloadJobs(): void {
  const cutoff = Date.now() - DASH_DOWNLOAD_JOB_TTL_MS;
  for (const [id, entry] of dashDownloadJobs.entries()) {
    if (entry.updatedAt < cutoff) {
      try {
        entry.innerJob.cancelled = true;
        entry.innerJob.abortController.abort();
        entry.innerJob.ffmpegProc?.kill('SIGKILL');
      } catch {
        // ignore
      }
      cleanupJobArtifacts(entry.innerJob);
      safeUnlink(entry.mp4Path);
      dashDownloadJobs.delete(id);
    }
  }
}

export function createDashDownloadJob(req: {
  streamUrl: string;
  qualityLabel?: string;
  title?: string;
  referer?: string;
  extraQuery?: string;
  clearKeys?: Record<string, string> | null;
  batchId?: string;
  subjectId?: string;
  childId?: string;
}): DashDownloadJobView {
  pruneDashDownloadJobs();
  validateExternalHttpUrl(req.streamUrl);

  let activeCount = 0;
  const nowTs = Date.now();
  for (const [id, entry] of dashDownloadJobs.entries()) {
    if (entry.stage === 'preparing') {
      // Auto-evict stale preparing jobs that haven't updated in 45s so zombie slots never block downloads
      if (nowTs - Math.max(entry.updatedAt, entry.innerJob.updatedAt || 0) > 45_000) {
        entry.innerJob.cancelled = true;
        entry.innerJob.abortController.abort();
        cleanupJobArtifacts(entry.innerJob);
        dashDownloadJobs.delete(id);
        continue;
      }
      activeCount += 1;
    }
  }
  if (activeCount >= Math.max(12, MAX_CONCURRENT_DASH_DOWNLOADS)) {
    throw new Error('Too many active video preparations. Please wait a moment.');
  }

  ensureTmpDir();
  const jobId = crypto.randomBytes(12).toString('hex');
  const outMp4 = assertConfinedTmpPath(path.join(TMP_ROOT, `appdash_${jobId}.mp4`));
  const now = Date.now();
  const qualityLabel = (req.qualityLabel || '480p').trim().slice(0, 24);
  const title = (req.title || 'Lecture').trim().slice(0, 180);
  const filename = `${sanitizeFileBaseName(title)} (${qualityLabel}).mp4`;

  const innerJob: InternalJob = {
    mediaType: 'video',
    jobId,
    startParam: `app_${jobId}`,
    deepLink: null,
    botUsername: null,
    stage: 'preparing',
    progress: 1,
    phaseLabel: `Preparing ${qualityLabel}...`,
    chatId: null,
    sizeBytes: 0,
    cachedHit: false,
    engineUsed: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    lectureKey: `appdash_${jobId}`,
    cacheKey: `appdash_${jobId}`,
    title,
    subtitle: '',
    streamUrl: req.streamUrl.trim(),
    extraQuery: (req.extraQuery || '').trim().slice(0, 2048),
    qualityLabel,
    referer: (req.referer || '').trim(),
    poster: '',
    durationHintSec: 0,
    clearKeys: sanitizeClearKeysRecord(req.clearKeys),
    batchId: sanitizeStudyHulkParam(req.batchId),
    subjectId: sanitizeStudyHulkParam(req.subjectId),
    childId: sanitizeStudyHulkParam(req.childId),
    workDir: null,
    mp4Path: outMp4,
    thumbPath: null,
    mediaWidth: 1280,
    mediaHeight: 720,
    mediaDurationSec: 0,
    readyForUpload: false,
    uploadStarted: false,
    cancelled: false,
    inputPeer: null,
    statusMessageId: null,
    lastTelegramEditAt: 0,
    ffmpegProc: null,
    pyrogramProc: null,
    abortController: new AbortController(),
  };

  const entry: DashDownloadEntry = {
    jobId,
    stage: 'preparing',
    mp4Path: outMp4,
    sizeBytes: 0,
    filename,
    error: null,
    createdAt: now,
    updatedAt: now,
    innerJob,
  };
  dashDownloadJobs.set(jobId, entry);

  void (async () => {
    try {
      const preparedMp4Path = await remuxStreamToMp4(innerJob, MAX_MTPROTO_BYTES);
      if (innerJob.cancelled) {
        safeUnlink(preparedMp4Path);
        safeUnlink(outMp4);
        entry.stage = 'cancelled';
        entry.updatedAt = Date.now();
        return;
      }
      if (!preparedMp4Path || !fs.existsSync(preparedMp4Path)) {
        throw new Error('Could not prepare MP4 from this stream.');
      }
      entry.mp4Path = preparedMp4Path;
      innerJob.mp4Path = preparedMp4Path;
      const stat = fs.statSync(preparedMp4Path);
      if (stat.size < 10_000) {
        throw new Error('Prepared video file was incomplete.');
      }
      entry.sizeBytes = stat.size;
      innerJob.sizeBytes = Math.max(innerJob.sizeBytes || 0, stat.size);
      innerJob.progress = 100;
      innerJob.phaseLabel = 'Ready to save in App';
      entry.stage = 'ready';
      entry.updatedAt = Date.now();
    } catch (err) {
      cleanupJobArtifacts(innerJob);
      safeUnlink(entry.mp4Path);
      safeUnlink(outMp4);
      if (innerJob.cancelled) {
        entry.stage = 'cancelled';
        entry.updatedAt = Date.now();
        return;
      }
      const rawMsg = err instanceof Error ? err.message : 'Could not prepare video.';
      console.warn('[DashDownloadJob] Failed:', jobId, rawMsg);
      entry.stage = 'error';
      entry.error = /Cancelled/i.test(rawMsg)
        ? 'Download stopped.'
        : /limit|Incomplete|stalled/i.test(rawMsg)
          ? rawMsg
          : 'Could not prepare MP4 from playing stream. Please retry.';
      entry.updatedAt = Date.now();
    }
  })();

  return {
    jobId,
    stage: entry.stage,
    progress: innerJob.progress,
    downloadedBytes: innerJob.sizeBytes || 0,
    totalBytes: entry.sizeBytes,
    qualityLabel: innerJob.qualityLabel,
    phaseLabel: innerJob.phaseLabel,
    error: entry.error,
  };
}

export function getDashDownloadJobStatus(jobId: string): DashDownloadJobView | null {
  if (!/^[a-f0-9]{24}$/.test(jobId)) return null;
  const entry = dashDownloadJobs.get(jobId);
  if (!entry) return null;
  entry.updatedAt = Date.now();
  return {
    jobId: entry.jobId,
    stage: entry.stage,
    progress: entry.stage === 'ready' ? 100 : entry.innerJob.progress,
    downloadedBytes: entry.innerJob.sizeBytes || 0,
    totalBytes: entry.sizeBytes || entry.innerJob.totalBytesEst || 0,
    qualityLabel: entry.innerJob.qualityLabel,
    phaseLabel: entry.innerJob.phaseLabel,
    error: entry.error,
  };
}

export function getDashDownloadJobFile(
  jobId: string,
): { mp4Path: string; sizeBytes: number; filename: string } | null {
  if (!/^[a-f0-9]{24}$/.test(jobId)) return null;
  const entry = dashDownloadJobs.get(jobId);
  if (!entry || entry.stage !== 'ready') return null;
  const confined = assertConfinedTmpPath(entry.mp4Path);
  if (!fs.existsSync(confined)) return null;
  const sizeBytes = fs.statSync(confined).size;
  entry.updatedAt = Date.now();
  return { mp4Path: confined, sizeBytes, filename: entry.filename };
}

export function cancelDashDownloadJob(jobId: string): boolean {
  if (!/^[a-f0-9]{24}$/.test(jobId)) return false;
  const entry = dashDownloadJobs.get(jobId);
  if (!entry) return false;
  entry.innerJob.cancelled = true;
  entry.stage = 'cancelled';
  entry.updatedAt = Date.now();
  try {
    entry.innerJob.abortController.abort();
  } catch {
    // ignore
  }
  try {
    entry.innerJob.ffmpegProc?.kill('SIGKILL');
  } catch {
    // ignore
  }
  cleanupJobArtifacts(entry.innerJob);
  safeUnlink(entry.mp4Path);
  dashDownloadJobs.delete(jobId);
  return true;
}

