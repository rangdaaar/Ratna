import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface StudyRatnaResolvedStream {
  ok: boolean;
  provider: 'studyratna';
  kind: 'hls' | 'dash' | 'mp4' | 'youtube';
  manifestUrl: string;
  clearKeys: Record<string, string> | null;
  licenseUrl: string | null;
  licenseToken: string | null;
  corsDirectAllowed: boolean;
  refererHint: string;
  playUrl: string;
  error?: string;
}

export interface StudyRatnaResolveOptions {
  batchId?: string;
  subjectId?: string;
  subjectObjId?: string;
  subjectSlug?: string;
  topicId?: string;
  topicSlug?: string;
  videoId?: string;
  videoKey?: string;
  videoUrl?: string;
  videoType?: string;
  playType?: string;
  title?: string;
  poster?: string;
  rawPlayUrl?: string;
  accessCookie?: string;
  fresh?: boolean;
  userAgent?: string;
  onLog?: (msg: string) => void;
}

interface StudyRatnaSession {
  phpsessid: string;
  secChk: string;
  cookieHeader: string;
  fetchedAt: number;
  expiresAt: number;
}

interface CacheRecord {
  result: StudyRatnaResolvedStream;
  expiresAt: number;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SESSION_TTL_MS = 50 * 60 * 1000; // Cookie max-age is 3600s; refresh before expiry
const STREAM_CACHE_TTL_MS = 14 * 60 * 1000;
const CIRCUIT_COOLDOWN_MS = 8 * 1000;
const SESSION_PERSIST_PATH = path.resolve(process.cwd(), 'data', 'studyratna-session.json');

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

function sanitizeCookieHeaderValue(raw: string): string {
  // Strip CR/LF and non-printable control characters to prevent HTTP header injection
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
}

function validateHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getStudyRatnaOrigin(): string {
  const configured = (process.env.STUDYRATNA_ORIGIN || 'https://s2-cdn.studyratna.cc').trim();
  const parsed = validateHttpUrl(configured);
  return parsed ? parsed.origin : 'https://s2-cdn.studyratna.cc';
}

function getConfiguredAccessCookie(overrideCookie?: string): string {
  const raw = sanitizeCookieHeaderValue(overrideCookie || process.env.STUDYRATNA_ACCESS_TOKEN || '');
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return '';
  if (raw.includes('=')) return raw;
  return `__Host-access_token=${raw}`;
}

export function isStudyRatnaHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  return (
    lower === 'aryavidya.cc' ||
    lower.endsWith('.aryavidya.cc') ||
    lower === 'samfygros.com' ||
    lower.endsWith('.samfygros.com') ||
    lower === 'studyratna.cc' ||
    lower.endsWith('.studyratna.cc')
  );
}

function extractSetCookies(headers: Headers): Record<string, string> {
  const jar: Record<string, string> = {};
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of list) {
    const first = raw.split(';')[0]?.trim() || '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (val && val !== 'deleted') {
      jar[name] = val;
    }
  }
  return jar;
}

function storeCookiesInMap(jar: Map<string, string>, res: Response): void {
  const raw =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') || '').split(/,(?=\s*[^;=,\s]+=)/);

  for (const entry of raw) {
    const pair = entry.split(';')[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq > 0) {
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (v && v !== 'deleted') jar.set(k, v);
    }
  }
}

function serializeCookieMap(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function parseCookieMaxAgeMs(headers: Headers, cookieName: string, fallbackMs: number): number {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of list) {
    if (!raw.startsWith(`${cookieName}=`)) continue;
    const maxAgeMatch = /;\s*Max-Age=(\d+)/i.exec(raw);
    if (maxAgeMatch?.[1]) {
      const secs = Number(maxAgeMatch[1]);
      if (Number.isFinite(secs) && secs > 60) {
        return Math.max(60_000, (secs - 300) * 1000);
      }
    }
    const expMatch = /;\s*Expires=([^;]+)/i.exec(raw);
    if (expMatch?.[1]) {
      const ts = Date.parse(expMatch[1]);
      if (Number.isFinite(ts) && ts > Date.now() + 60_000) {
        return Math.max(60_000, ts - Date.now() - 300_000);
      }
    }
  }
  return fallbackMs;
}

async function advanceStepEndpoint(
  endpointPath: string,
  baseUrl: string,
  jar: Map<string, string>,
): Promise<{ finalUrl: string | null; steps: number }> {
  const parsedBase = validateHttpUrl(baseUrl);
  if (!parsedBase) return { finalUrl: null, steps: 0 };
  const endpointUrl = validateHttpUrl(new URL(endpointPath, parsedBase).toString());
  if (!endpointUrl) return { finalUrl: null, steps: 0 };

  const origin = parsedBase.origin;
  let steps = 0;

  for (let i = 1; i <= 12; i += 1) {
    const res = await fetch(endpointUrl.toString(), {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'application/json, text/plain, */*',
        Origin: origin,
        Referer: parsedBase.toString(),
        Cookie: serializeCookieMap(jar),
      },
    });
    storeCookiesInMap(jar, res);
    if (!res.ok) break;

    let json: { success?: boolean; final_url?: string; finalUrl?: string; is_last?: boolean } | null = null;
    try {
      json = (await res.json()) as {
        success?: boolean;
        final_url?: string;
        finalUrl?: string;
        is_last?: boolean;
      };
    } catch {
      break;
    }
    if (!json?.success) break;
    steps += 1;

    const finalUrl = json.final_url || json.finalUrl;
    if (typeof finalUrl === 'string' && validateHttpUrl(finalUrl)) {
      return { finalUrl, steps };
    }
    if (json.is_last) break;
  }

  return { finalUrl: null, steps };
}

export async function resolveMultiStepUrl(
  inputUrl: string,
): Promise<{ destinationUrl: string; stepsCompleted: number }> {
  const parsed = validateHttpUrl(inputUrl);
  if (!parsed) {
    throw new Error('Invalid multi-step input URL');
  }
  const jar = new Map<string, string>();

  // Step 1: Initialize session and capture cookies (follow up to 2 same-step redirects if any)
  let currentInitUrl = parsed;
  let initHtml = '';
  for (let initHop = 0; initHop < 2; initHop += 1) {
    const initRes = await fetch(currentInitUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    storeCookiesInMap(jar, initRes);
    const loc = initRes.headers.get('location');
    if (initRes.status >= 300 && initRes.status < 400 && loc) {
      const nextParsed = validateHttpUrl(new URL(loc, currentInitUrl).toString());
      if (nextParsed) {
        currentInitUrl = nextParsed;
        continue;
      }
    }
    if (initRes.status === 403 || initRes.status === 429 || initRes.status >= 500) {
      throw new Error(`BOT_CHALLENGE: Shortener returned HTTP ${initRes.status}`);
    }
    initHtml = await initRes.text();
    if (
      initHtml.includes('/.lsrecap/recaptcha') ||
      initHtml.includes('Bot Verification') ||
      initHtml.includes('Just a moment...') ||
      initHtml.includes('cf-error-details')
    ) {
      throw new Error('BOT_CHALLENGE: Verification shortener requires browser completion');
    }
    break;
  }

  // Extract intermediate target host from Google search link (handles site%3Adomain.com+query syntax safely)
  const extractIntermediateHost = (html: string, fallbackHost: string): string => {
    const refMatch = html.match(/https?:\/\/(?:www\.)?google\.com\/search\?[^"'<\s]*\bq=([^"'&\s<]+)/i);
    if (!refMatch?.[1]) return fallbackHost;
    let decoded = refMatch[1];
    try {
      decoded = decodeURIComponent(decoded.replace(/\+/g, ' ')).trim();
    } catch {
      decoded = decoded.replace(/\+/g, ' ').trim();
    }
    const siteMatch = /\bsite:([^\s/?#]+)/i.exec(decoded);
    const rawCandidate = (siteMatch?.[1] || decoded)
      .replace(/^(?:site|inurl|allinurl):/i, '')
      .replace(/^https?:\/\//i, '')
      .trim()
      .split(/[\s/?#]/)[0]
      ?.replace(/[^a-zA-Z0-9.-]/g, '');
    if (rawCandidate && rawCandidate.includes('.') && validateHttpUrl(`https://${rawCandidate}/`)) {
      return rawCandidate;
    }
    return fallbackHost;
  };

  const targetHost = extractIntermediateHost(initHtml, currentInitUrl.hostname);
  const candidateBase =
    validateHttpUrl(`https://${targetHost}/`) || validateHttpUrl(`${currentInitUrl.origin}/`);
  if (!candidateBase) {
    throw new Error('Invalid resolved intermediate host');
  }
  const baseUrl = candidateBase.toString();
  const originFallbackUrl = `${currentInitUrl.origin}/`;

  // Step 2: Try the standard JSON step endpoint directly (fallback to initial origin if host differed)
  let result = await advanceStepEndpoint('/api.php?action=wppro_add_post_cookie', baseUrl, jar);
  if (!result.finalUrl && baseUrl !== originFallbackUrl) {
    result = await advanceStepEndpoint('/api.php?action=wppro_add_post_cookie', originFallbackUrl, jar);
  }

  // Step 3: Fallback to page HTML inspection for direct finalUrl or custom ajaxUrl
  if (!result.finalUrl) {
    const pageRes = await fetch(baseUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: 'https://www.google.com/',
        Cookie: serializeCookieMap(jar),
      },
    });
    storeCookiesInMap(jar, pageRes);
    const html = await pageRes.text();

    const finalMatch = html.match(/"finalUrl"\s*:\s*"((?:\\.|[^"\\])+)"/);
    if (finalMatch?.[1]) {
      try {
        const direct = JSON.parse(`"${finalMatch[1]}"`) as string;
        if (validateHttpUrl(direct)) result = { finalUrl: direct, steps: 1 };
      } catch {
        // ignore malformed escape
      }
    }

    if (!result.finalUrl) {
      const ajaxMatch = html.match(/"ajaxUrl"\s*:\s*"((?:\\.|[^"\\])+)"/);
      if (ajaxMatch?.[1]) {
        try {
          const ajaxPath = JSON.parse(`"${ajaxMatch[1]}"`) as string;
          result = await advanceStepEndpoint(ajaxPath, baseUrl, jar);
        } catch {
          // ignore malformed escape
        }
      }
    }
  }

  if (!result.finalUrl || !validateHttpUrl(result.finalUrl)) {
    throw new Error('Could not resolve destination URL from multi-step flow');
  }

  return {
    destinationUrl: result.finalUrl,
    stepsCompleted: result.steps,
  };
}

function solveDomCookieChallenge(html: string): { cookieName: string; cookieValue: string } | null {
  if (!html.includes('_p') || !html.includes('getElementById')) return null;

  // Determine target cookie name from XOR-encoded loader script when present, default _pw_sec_chk
  let cookieName = '_pw_sec_chk';
  const xorMatch = /var\s+_x\s*=\s*\[([^\]]+)\][\s\S]{0,260}?_x\[i\]\s*\^\s*(\d+)/.exec(html);
  if (xorMatch) {
    try {
      const key = Number(xorMatch[2]);
      const decoded = xorMatch[1]
        .split(',')
        .map((n) => String.fromCharCode(Number(n.trim()) ^ key))
        .join('');
      const nameMatch = /document\.cookie\s*=\s*['"]([a-zA-Z0-9_-]+)=/.exec(decoded);
      if (nameMatch?.[1]) cookieName = nameMatch[1];
    } catch {
      // keep default cookie name
    }
  }

  // Parse hidden span lookup map: id -> { html, attrs }
  const spans = new Map<string, { html: string; attrs: Record<string, string> }>();
  const spanRegex = /<span\b([^>]*)>([^<]*)<\/span>/gi;
  for (const m of html.matchAll(spanRegex)) {
    const attrStr = m[1] || '';
    const inner = m[2] || '';
    const idMatch = /\bid=['"]([^'"]+)['"]/i.exec(attrStr);
    if (!idMatch?.[1]) continue;
    const attrs: Record<string, string> = {};
    for (const am of attrStr.matchAll(/\b(data-[a-z0-9_-]+)=['"]([^'"]*)['"]/gi)) {
      attrs[am[1].toLowerCase()] = am[2];
    }
    spans.set(idMatch[1], { html: inner, attrs });
  }

  if (spans.size === 0) return null;

  // Replay exact ordered DOM reads emitted by play.php without eval
  const parts: string[] = [];
  const readRegex =
    /getElementById\(\s*['"]([^'"]+)['"]\s*\)\.(innerHTML|textContent|getAttribute\(\s*['"]([^'"]+)['"]\s*\))/g;
  for (const m of html.matchAll(readRegex)) {
    const entry = spans.get(m[1]);
    if (!entry) continue;
    if (m[2] === 'innerHTML' || m[2] === 'textContent') {
      parts.push(entry.html);
    } else if (m[3]) {
      parts.push(entry.attrs[m[3].toLowerCase()] ?? '');
    }
  }

  const cookieValue = parts.join('').trim();
  if (!cookieValue || cookieValue.length < 8) return null;
  return { cookieName, cookieValue };
}

function extractHiddenInput(html: string, id: string): string {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const r1 = new RegExp(`<input[^>]+id=["']${escaped}["'][^>]*value=["']([^"']*)["']`, 'i');
  const m1 = r1.exec(html);
  if (m1?.[1] !== undefined) return m1[1].trim();
  const r2 = new RegExp(`<input[^>]+value=["']([^"']*)["'][^>]*id=["']${escaped}["']`, 'i');
  const m2 = r2.exec(html);
  return m2?.[1] !== undefined ? m2[1].trim() : '';
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

interface ParsedPowSpec {
  algo: 'sha1' | 'sha256' | 'md5' | 'sha512';
  doubleNonce: boolean;
  toHex: boolean;
  reverseNonce: boolean;
  base64Nonce: boolean;
  order: 'seed_first' | 'nonce_first';
  separator: string;
  doubleHash: boolean;
}

// Safely parses StudyRatna's sys-x-func source into deterministic Node crypto steps (zero eval)
function parseSysXFuncSpec(rawBase64: string): ParsedPowSpec {
  const fallback: ParsedPowSpec = {
    algo: 'sha1',
    doubleNonce: false,
    toHex: false,
    reverseNonce: false,
    base64Nonce: false,
    order: 'seed_first',
    separator: '',
    doubleHash: false,
  };
  if (!rawBase64) return fallback;

  let src = '';
  try {
    src = Buffer.from(rawBase64, 'base64').toString('utf8');
  } catch {
    return fallback;
  }

  let algo: ParsedPowSpec['algo'] = 'sha1';
  if (/CryptoJS\.SHA256\b/i.test(src)) algo = 'sha256';
  else if (/CryptoJS\.SHA512\b/i.test(src)) algo = 'sha512';
  else if (/CryptoJS\.MD5\b/i.test(src)) algo = 'md5';
  else if (/CryptoJS\.SHA1\b/i.test(src)) algo = 'sha1';

  const doubleNonce = /\*\s*2\b/.test(src);
  const toHex = /\.toString\(\s*16\s*\)/i.test(src);
  const reverseNonce = /\.reverse\(\)/i.test(src);
  const base64Nonce = /\bbtoa\(/i.test(src);

  let order: ParsedPowSpec['order'] = 'seed_first';
  let separator = '';
  const concatMatch =
    /(?:hashInput|input|str)\s*=\s*([a-zA-Z0-9_]+)\s*\+\s*(?:['"]([^'"]*)['"]\s*\+\s*)?([a-zA-Z0-9_]+)/.exec(
      src,
    );
  if (concatMatch) {
    const left = concatMatch[1].toLowerCase();
    const mid = concatMatch[2] || '';
    if (left.includes('nonce')) {
      order = 'nonce_first';
    }
    separator = mid;
  }

  const hashCalls = (src.match(/CryptoJS\.(?:SHA1|SHA256|SHA512|MD5)\b/gi) || []).length;
  const doubleHash = hashCalls >= 2;

  return { algo, doubleNonce, toHex, reverseNonce, base64Nonce, order, separator, doubleHash };
}

function solveProofOfWork(fullSeed: string, prefix: string, sysXFuncBase64: string): number {
  const targetPrefix = (prefix || '0000').toLowerCase();
  const spec = parseSysXFuncSpec(sysXFuncBase64);
  const maxIter = 500_000;

  for (let nonce = 0; nonce < maxIter; nonce += 1) {
    const numVal = spec.doubleNonce ? nonce * 2 : nonce;
    let mutated = spec.toHex ? numVal.toString(16) : String(numVal);
    if (spec.reverseNonce) {
      mutated = mutated.split('').reverse().join('');
    }
    if (spec.base64Nonce) {
      mutated = Buffer.from(mutated, 'utf8').toString('base64');
    }

    const input =
      spec.order === 'nonce_first'
        ? `${mutated}${spec.separator}${fullSeed}`
        : `${fullSeed}${spec.separator}${mutated}`;

    let digest = crypto.createHash(spec.algo).update(input, 'utf8').digest('hex');
    if (spec.doubleHash) {
      digest = crypto.createHash(spec.algo).update(digest, 'utf8').digest('hex');
    }

    if (digest.startsWith(targetPrefix)) {
      return nonce;
    }
  }

  return 0;
}

function decryptStudyRatnaPayload(
  encBase64: string,
  vStamp: number,
  secChkCookie: string,
): string | null {
  if (!encBase64 || !secChkCookie) return null;
  try {
    const key = crypto
      .createHash('sha256')
      .update(`${vStamp}${secChkCookie}pw_secure_resp`, 'utf8')
      .digest();
    const iv = crypto
      .createHash('md5')
      .update(`${secChkCookie}${vStamp}pw_secure_iv`, 'utf8')
      .digest();

    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const buf = Buffer.from(encBase64, 'base64');
    const plain = Buffer.concat([decipher.update(buf), decipher.final()]).toString('utf8');
    return plain;
  } catch {
    return null;
  }
}

function normalizeClearKeyHex(raw: string): string {
  const trimmed = raw.trim().replace(/-/g, '');
  if (!trimmed) return '';
  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  try {
    const normalizedB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const pad = '==='.slice((normalizedB64.length + 3) % 4);
    const bytes = Buffer.from(normalizedB64 + pad, 'base64');
    if (bytes.length === 16) {
      return bytes.toString('hex').toLowerCase();
    }
  } catch {
    // ignore invalid base64
  }
  return '';
}

function parseClearKeysFromPayload(data: Record<string, unknown>): Record<string, string> | null {
  const result: Record<string, string> = {};

  // 1. Direct clearKeys object
  if (data.clearKeys && typeof data.clearKeys === 'object' && !Array.isArray(data.clearKeys)) {
    for (const [k, v] of Object.entries(data.clearKeys as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const nk = normalizeClearKeyHex(k);
      const nv = normalizeClearKeyHex(v);
      if (nk && nv) result[nk] = nv;
    }
  }

  // 2. keys array ([{ kid, k }] or [{ key_id, key_value }])
  if (Array.isArray(data.keys)) {
    for (const item of data.keys) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawKid = String(rec.kid || rec.key_id || rec.keyId || rec.signed_key_id || '').trim();
      const rawVal = String(rec.k || rec.key || rec.key_value || rec.keyValue || rec.signed_key || '').trim();
      const nk = normalizeClearKeyHex(rawKid);
      const nv = normalizeClearKeyHex(rawVal);
      if (nk && nv) result[nk] = nv;
    }
  }

  // 3. Explicit signed_key_id / signed_key, key_id / key_value, keyId_value_hex / key_value_hex
  const idPairs: Array<[unknown, unknown]> = [
    [data.signed_key_id, data.signed_key],
    [data.key_id, data.key_value],
    [data.keyId_value_hex, data.key_value_hex],
    [data.kid, data.key],
  ];
  for (const [rawId, rawVal] of idPairs) {
    if (typeof rawId !== 'string' || typeof rawVal !== 'string') continue;
    const kids = rawId.split(',').map((s) => s.trim()).filter(Boolean);
    const vals = rawVal.split(',').map((s) => s.trim()).filter(Boolean);
    if (kids.length > 0 && kids.length === vals.length) {
      for (let i = 0; i < kids.length; i += 1) {
        const nk = normalizeClearKeyHex(kids[i]);
        const nv = normalizeClearKeyHex(vals[i]);
        if (nk && nv) result[nk] = nv;
      }
    }
  }

  return Object.keys(result).length > 0 ? result : null;
}

function detectStreamKind(url: string): 'hls' | 'dash' | 'mp4' | 'youtube' {
  const lower = url.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be') || lower.includes('youtube-nocookie.com')) {
    return 'youtube';
  }
  if (lower.includes('.m3u8')) return 'hls';
  if (lower.includes('.mpd')) return 'dash';
  if (lower.includes('.mp4') || lower.includes('.webm') || lower.includes('.mov')) return 'mp4';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const lp = parsed.pathname.toLowerCase();
    // StudyRatna obfuscates direct MP4 files on *.de5.net as .jpeg/.jpg/.png (and HLS playlists as .docx)
    if (
      host.endsWith('.de5.net') &&
      (lp.endsWith('.jpeg') || lp.endsWith('.jpg') || lp.endsWith('.png') || lp.endsWith('.webp'))
    ) {
      return 'mp4';
    }
  } catch {
    // ignore
  }
  return 'hls';
}

interface PendingVerifySession {
  id: string;
  origin: string;
  verifyUrl: string;
  jar: Map<string, string>;
  createdAt: number;
  expiresAt: number;
}

class StudyRatnaService {
  private session: StudyRatnaSession | null = null;
  private sessionInflight: Promise<StudyRatnaSession> | null = null;
  private autoAccessCookie = '';
  private autoAccessExpiresAt = 0;
  private autoAcquireBlockedUntil = 0;
  private accessInflight: Promise<string> | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private readonly streamCache = new Map<string, CacheRecord>();
  private readonly inflight = new Map<string, Promise<StudyRatnaResolvedStream | null>>();
  private readonly pendingVerifySessions = new Map<string, PendingVerifySession>();
  private circuitFailures = 0;
  private circuitOpenUntil = 0;
  private keyGateBlockedUntil = 0;
  private lastError: string | null = null;

  constructor() {
    this.loadPersistedAccessCookie();
  }

  private loadPersistedAccessCookie(): void {
    try {
      if (!fs.existsSync(SESSION_PERSIST_PATH)) return;
      const raw = fs.readFileSync(SESSION_PERSIST_PATH, 'utf8');
      const parsed = JSON.parse(raw) as {
        origin?: string;
        cookie?: string;
        expiresAt?: number;
        savedAt?: number;
      } | null;
      const maxCookieAgeMs = 6 * 60 * 60 * 1000;
      const isFreshEnough =
        typeof parsed?.savedAt === 'number' && Date.now() - parsed.savedAt < maxCookieAgeMs;
      if (
        parsed &&
        isFreshEnough &&
        parsed.origin === getStudyRatnaOrigin() &&
        typeof parsed.cookie === 'string' &&
        parsed.cookie.includes('__Host-access_token=') &&
        typeof parsed.expiresAt === 'number' &&
        parsed.expiresAt > Date.now() + 60_000
      ) {
        this.autoAccessCookie = parsed.cookie;
        this.autoAccessExpiresAt = parsed.expiresAt;
        this.scheduleAutoRefresh();
      }
    } catch {
      // ignore corrupted cache file
    }
  }

  private savePersistedAccessCookie(): void {
    try {
      if (!this.autoAccessCookie || !this.autoAccessCookie.includes('__Host-access_token=')) return;
      const dir = path.dirname(SESSION_PERSIST_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      const payload = JSON.stringify(
        {
          origin: getStudyRatnaOrigin(),
          cookie: this.autoAccessCookie,
          expiresAt: this.autoAccessExpiresAt,
          savedAt: Date.now(),
        },
        null,
        2,
      );
      fs.writeFileSync(SESSION_PERSIST_PATH, payload, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // non-fatal
    }
  }

  private clearPersistedAccessCookie(): void {
    try {
      if (fs.existsSync(SESSION_PERSIST_PATH)) {
        fs.unlinkSync(SESSION_PERSIST_PATH);
      }
    } catch {
      // non-fatal
    }
  }

  private scheduleAutoRefresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    const now = Date.now();
    // Renew 30 minutes before expiry (or retry in 2 minutes if missing)
    const leadMs = 30 * 60 * 1000;
    const delayMs =
      this.autoAccessExpiresAt > now + leadMs
        ? Math.min(this.autoAccessExpiresAt - now - leadMs, 6 * 60 * 60 * 1000)
        : 2 * 60 * 1000;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.acquireAccessCookie(true)
        .then((cookie) => {
          if (cookie) {
            void this.warmSession(true, cookie).catch(() => {});
          }
          this.scheduleAutoRefresh();
        })
        .catch(() => {
          this.scheduleAutoRefresh();
        });
    }, Math.max(30_000, delayMs));
    this.refreshTimer.unref?.();
  }

  public getCachedCookieHeader(): string {
    if (this.session && this.session.expiresAt > Date.now()) {
      return this.session.cookieHeader;
    }
    if (this.autoAccessCookie && this.autoAccessExpiresAt > Date.now()) {
      return this.autoAccessCookie;
    }
    return '';
  }

  public isCircuitOpen(): boolean {
    return this.circuitOpenUntil > Date.now() || this.keyGateBlockedUntil > Date.now();
  }

  public isKeyGateBlocked(): boolean {
    return this.keyGateBlockedUntil > Date.now();
  }

  private recordSuccess(): void {
    this.circuitFailures = 0;
    this.circuitOpenUntil = 0;
    this.keyGateBlockedUntil = 0;
    this.lastError = null;
  }

  private recordFailure(reason: string, immediateOpen = false): void {
    this.circuitFailures = immediateOpen ? 3 : this.circuitFailures + 1;
    this.lastError = reason;
    if (this.circuitFailures >= 3) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    }
  }

  private resolveActiveAccessCookie(overrideCookie?: string): string {
    const explicit = getConfiguredAccessCookie(overrideCookie);
    if (explicit) return explicit;
    if (this.autoAccessCookie && this.autoAccessExpiresAt > Date.now()) {
      return this.autoAccessCookie;
    }
    return '';
  }

  public async redeemAccessKeyUrl(
    verifyUrl: string,
    existingJar?: Map<string, string>,
    referer?: string,
  ): Promise<string> {
    const initialParsed = validateHttpUrl(verifyUrl);
    if (!initialParsed || !isStudyRatnaHost(initialParsed.hostname)) {
      throw new Error('Invalid access verification URL');
    }
    const jar = existingJar ? new Map(existingJar) : new Map<string, string>();
    let currentUrl = initialParsed.toString();
    let currentReferer = referer || '';
    let lastHeaders: Headers | null = null;

    for (let hop = 0; hop < 6; hop += 1) {
      const parsed = validateHttpUrl(currentUrl);
      if (!parsed || !isStudyRatnaHost(parsed.hostname)) break;

      const resp = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...(currentReferer ? { Referer: currentReferer } : {}),
          ...(jar.size > 0 ? { Cookie: serializeCookieMap(jar) } : {}),
        },
      });
      storeCookiesInMap(jar, resp);
      lastHeaders = resp.headers;

      if (jar.get('__Host-access_token')) {
        break;
      }

      // 1. Standard 3xx Location hop
      const loc = resp.headers.get('location');
      if (loc) {
        const nextUrl = validateHttpUrl(new URL(loc, parsed).toString());
        if (nextUrl && isStudyRatnaHost(nextUrl.hostname) && nextUrl.toString() !== currentUrl) {
          currentReferer = parsed.toString();
          currentUrl = nextUrl.toString();
          continue;
        }
      }

      // 2. Meta-refresh or JS location.replace hop (e.g., &rk_ref=1 finalizing step)
      const html = await resp.text();
      const metaMatch = /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'\s>]+)/i.exec(html);
      const jsMatch =
        /var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i.exec(html) ||
        /location\.replace\(\s*['"](https?:\/\/[^'"]+)['"]\s*\)/i.exec(html);
      const rawNext = decodeHtmlEntities((metaMatch?.[1] || jsMatch?.[1] || '').trim());
      if (rawNext) {
        const nextUrl = validateHttpUrl(new URL(rawNext, parsed).toString());
        if (nextUrl && isStudyRatnaHost(nextUrl.hostname) && nextUrl.toString() !== currentUrl) {
          currentReferer = parsed.toString();
          currentUrl = nextUrl.toString();
          continue;
        }
      }
      break;
    }

    const token = jar.get('__Host-access_token');
    if (!token || !lastHeaders) {
      return '';
    }

    const ttlMs = parseCookieMaxAgeMs(lastHeaders, '__Host-access_token', 22 * 60 * 60 * 1000);
    const cookieParts: string[] = [];
    const clientId = jar.get('__Host-client_id');
    const phpSess = jar.get('PHPSESSID');
    if (clientId) cookieParts.push(`__Host-client_id=${clientId}`);
    if (phpSess) cookieParts.push(`PHPSESSID=${phpSess}`);
    cookieParts.push(`__Host-access_token=${token}`);

    this.autoAccessCookie = cookieParts.join('; ');
    this.autoAccessExpiresAt = Date.now() + ttlMs;
    this.circuitFailures = 0;
    this.circuitOpenUntil = 0;
    this.keyGateBlockedUntil = 0;
    this.lastError = null;
    this.savePersistedAccessCookie();
    this.scheduleAutoRefresh();
    return this.autoAccessCookie;
  }

  public async acquireAccessCookie(force = false): Promise<string> {
    const now = Date.now();
    if (!force && this.autoAccessCookie && this.autoAccessExpiresAt > now) {
      return this.autoAccessCookie;
    }
    if (!force && this.autoAcquireBlockedUntil > now) {
      return '';
    }
    if (this.accessInflight) {
      return this.accessInflight;
    }

    const work = (async (): Promise<string> => {
      const origin = getStudyRatnaOrigin();
      try {
        // Optional env-configured verification URL
        const envRaw = sanitizeCookieHeaderValue(process.env.STUDYRATNA_ACCESS_TOKEN || '');
        if (envRaw && /^https?:\/\//i.test(envRaw) && envRaw.includes('task-verify')) {
          const redeemed = await this.redeemAccessKeyUrl(envRaw);
          if (redeemed) return redeemed;
        }

        const jar = new Map<string, string>();
        const verifyPageUrl = `${origin}/task-verify.php`;

        // Step 1: Prime session cookies from task-verify.php
        const initRes = await fetch(verifyPageUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(4500),
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: `${origin}/`,
          },
        });
        storeCookiesInMap(jar, initRes);

        // Step 2: Trigger POST action=generate to obtain shortener URL + __Host-client_id / __Host-gen_start
        const genRes = await fetch(verifyPageUrl, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(4500),
          headers: {
            'User-Agent': DEFAULT_UA,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Origin: origin,
            Referer: verifyPageUrl,
            ...(jar.size > 0 ? { Cookie: serializeCookieMap(jar) } : {}),
          },
          body: 'action=generate',
        });
        storeCookiesInMap(jar, genRes);

        const location = genRes.headers.get('location') || '';
        const redirectUrl = location ? validateHttpUrl(new URL(location, verifyPageUrl).toString()) : null;
        if (!redirectUrl) {
          this.autoAcquireBlockedUntil = Date.now() + 60_000;
          return '';
        }

        // Step 3: Direct same-network access_key redirect (s2-cdn.studyratna.cc / s4-cdn.samfygros.com)
        if (isStudyRatnaHost(redirectUrl.hostname)) {
          const redeemed = await this.redeemAccessKeyUrl(redirectUrl.toString(), jar, verifyPageUrl);
          if (redeemed) {
            this.autoAcquireBlockedUntil = 0;
            return redeemed;
          }
          this.autoAcquireBlockedUntil = Date.now() + 60_000;
          return '';
        }

        // Fallback Step 3b: Resolve external multi-step shortener URL (fails fast on CAPTCHA/520)
        const resolved = await resolveMultiStepUrl(redirectUrl.toString());
        const destUrl = validateHttpUrl(resolved.destinationUrl);
        if (!destUrl || !isStudyRatnaHost(destUrl.hostname)) {
          this.autoAcquireBlockedUntil = Date.now() + 3 * 60_000;
          return '';
        }

        // Step 4: Redeem destination URL with matching __Host-client_id, __Host-gen_start, and DEFAULT_UA
        const cookieStr = await this.redeemAccessKeyUrl(
          destUrl.toString(),
          jar,
          `${redirectUrl.origin}/`,
        );
        if (cookieStr) {
          this.autoAcquireBlockedUntil = 0;
          return cookieStr;
        }
        this.autoAcquireBlockedUntil = Date.now() + 3 * 60_000;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.startsWith('BOT_CHALLENGE:')) {
          // Back off for 3 minutes when external verification shortener requires browser reCAPTCHA
          this.autoAcquireBlockedUntil = Date.now() + 3 * 60_000;
          this.lastError = 'task-verify.php requires browser verification or access token';
        } else {
          this.autoAcquireBlockedUntil = Date.now() + 60_000;
        }
      }
      return '';
    })().finally(() => {
      if (this.accessInflight === work) {
        this.accessInflight = null;
      }
    });

    this.accessInflight = work;
    return work;
  }

  private prunePendingVerifySessions(): void {
    const now = Date.now();
    for (const [id, entry] of this.pendingVerifySessions.entries()) {
      if (entry.expiresAt <= now) {
        this.pendingVerifySessions.delete(id);
      }
    }
    while (this.pendingVerifySessions.size > 20) {
      const oldest = this.pendingVerifySessions.keys().next().value;
      if (!oldest) break;
      this.pendingVerifySessions.delete(oldest);
    }
  }

  public async startTaskVerification(): Promise<{
    ok: boolean;
    connected: boolean;
    origin: string;
    verifyPageUrl: string;
    verifyUrl?: string;
    sessionId?: string;
    expiresAt?: number;
    message: string;
  }> {
    const origin = getStudyRatnaOrigin();
    const verifyPageUrl = `${origin}/task-verify.php`;
    const jar = new Map<string, string>();

    const initRes = await fetch(verifyPageUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(7000),
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: `${origin}/`,
      },
    });
    storeCookiesInMap(jar, initRes);

    const genRes = await fetch(verifyPageUrl, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(7000),
      headers: {
        'User-Agent': DEFAULT_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Origin: origin,
        Referer: verifyPageUrl,
        ...(jar.size > 0 ? { Cookie: serializeCookieMap(jar) } : {}),
      },
      body: 'action=generate',
    });
    storeCookiesInMap(jar, genRes);

    const location = genRes.headers.get('location') || '';
    const redirectUrl = location ? validateHttpUrl(new URL(location, verifyPageUrl).toString()) : null;
    if (!redirectUrl) {
      return {
        ok: false,
        connected: false,
        origin,
        verifyPageUrl,
        message: 'Could not start task-verify.php generation right now. Open task-verify.php directly in Chrome.',
      };
    }

    // If task-verify.php directly issued a same-network access_key link, redeem it right away
    if (isStudyRatnaHost(redirectUrl.hostname)) {
      const redeemed = await this.redeemAccessKeyUrl(redirectUrl.toString(), jar, verifyPageUrl);
      if (redeemed) {
        this.autoAcquireBlockedUntil = 0;
        await this.warmSession(true, redeemed).catch(() => null);
        return {
          ok: true,
          connected: true,
          origin,
          verifyPageUrl,
          expiresAt: this.autoAccessExpiresAt,
          message: 'StudyRatna stream API connected and verified automatically.',
        };
      }
    }

    this.prunePendingVerifySessions();
    const sessionId = crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    this.pendingVerifySessions.set(sessionId, {
      id: sessionId,
      origin,
      verifyUrl: redirectUrl.toString(),
      jar,
      createdAt: now,
      expiresAt: now + 15 * 60_000,
    });

    return {
      ok: true,
      connected: false,
      origin,
      verifyPageUrl,
      verifyUrl: redirectUrl.toString(),
      sessionId,
      expiresAt: now + 15 * 60_000,
      message:
        'Open the verification link, complete the step, and paste either the final task-verify.php?access_key=... URL or your __Host-access_token cookie.',
    };
  }

  public async redeemVerificationInput(
    rawInput: string,
    sessionId?: string,
  ): Promise<{
    ok: boolean;
    connected: boolean;
    hasWarmSession: boolean;
    expiresAt: number;
    origin: string;
    error?: string;
  }> {
    const origin = getStudyRatnaOrigin();
    const cleaned = sanitizeCookieHeaderValue(rawInput || '');
    if (!cleaned) {
      return {
        ok: false,
        connected: false,
        hasWarmSession: false,
        expiresAt: 0,
        origin,
        error: 'Paste a task-verify.php?access_key=... link or __Host-access_token value.',
      };
    }

    this.prunePendingVerifySessions();
    const pending = sessionId ? this.pendingVerifySessions.get(sessionId) : undefined;

    let candidateCookie = '';
    if (/^https?:\/\//i.test(cleaned)) {
      const parsed = validateHttpUrl(cleaned);
      if (!parsed || !isStudyRatnaHost(parsed.hostname)) {
        return {
          ok: false,
          connected: false,
          hasWarmSession: false,
          expiresAt: 0,
          origin,
          error: 'URL must belong to studyratna.cc or samfygros.com.',
        };
      }
      // Try with matching pending server jar first (preserves __Host-client_id / __Host-gen_start), then fresh jar
      if (pending) {
        candidateCookie = await this.redeemAccessKeyUrl(parsed.toString(), pending.jar, `${origin}/`);
      }
      if (!candidateCookie) {
        candidateCookie = await this.redeemAccessKeyUrl(parsed.toString(), undefined, `${origin}/`);
      }
      if (!candidateCookie) {
        return {
          ok: false,
          connected: false,
          hasWarmSession: false,
          expiresAt: 0,
          origin,
          error:
            'That verification link expired or was bound to another browser session. Paste your __Host-access_token cookie from Chrome DevTools (Application -> Cookies -> s2-cdn.studyratna.cc).',
        };
      }
      if (pending) {
        this.pendingVerifySessions.delete(pending.id);
      }
    } else {
      // Accept either bare token, "__Host-access_token=...", or full Cookie header string
      const normalizedCookie = cleaned.includes('=')
        ? cleaned.includes('__Host-access_token=')
          ? cleaned
          : `__Host-access_token=${cleaned}`
        : `__Host-access_token=${cleaned}`;
      candidateCookie = normalizedCookie;
    }

    // Verify the cookie actually unlocks play.php and acquires _pw_sec_chk
    try {
      this.session = null;
      const warmed = await this.warmSession(true, candidateCookie);
      const ttlMs = 23 * 60 * 60 * 1000;
      this.autoAccessCookie = candidateCookie;
      this.autoAccessExpiresAt = Math.max(this.autoAccessExpiresAt, Date.now() + ttlMs);
      this.autoAcquireBlockedUntil = 0;
      this.circuitFailures = 0;
      this.circuitOpenUntil = 0;
      this.keyGateBlockedUntil = 0;
      this.lastError = null;
      this.savePersistedAccessCookie();
      this.scheduleAutoRefresh();
      return {
        ok: true,
        connected: true,
        hasWarmSession: Boolean(warmed?.secChk),
        expiresAt: this.autoAccessExpiresAt,
        origin,
      };
    } catch (err) {
      return {
        ok: false,
        connected: false,
        hasWarmSession: false,
        expiresAt: 0,
        origin,
        error:
          err instanceof Error
            ? `Token rejected by ${origin}: ${err.message}`
            : `Token rejected by ${origin}.`,
      };
    }
  }

  public clearAccessSession(): void {
    this.session = null;
    this.autoAccessCookie = '';
    this.autoAccessExpiresAt = 0;
    this.autoAcquireBlockedUntil = 0;
    this.circuitFailures = 0;
    this.circuitOpenUntil = 0;
    this.lastError = null;
    this.streamCache.clear();
    this.pendingVerifySessions.clear();
    this.clearPersistedAccessCookie();
  }

  public primeAccessToken(): void {
    const existing = this.resolveActiveAccessCookie();
    if (existing) {
      this.scheduleAutoRefresh();
      void this.warmSession(false, existing).catch(() => {});
      return;
    }
    void this.acquireAccessCookie(false)
      .then((cookie) => {
        if (cookie) {
          void this.warmSession(true, cookie).catch(() => {});
        } else {
          this.scheduleAutoRefresh();
        }
      })
      .catch(() => {
        this.scheduleAutoRefresh();
      });
  }

  public getStatus() {
    const origin = getStudyRatnaOrigin();
    const hasAccessCookie = Boolean(this.resolveActiveAccessCookie());
    const now = Date.now();
    return {
      origin,
      verifyPageUrl: `${origin}/task-verify.php`,
      hasWarmSession: Boolean(this.session && this.session.expiresAt > now),
      hasAccessCookie,
      accessExpiresAt: this.autoAccessExpiresAt > now ? this.autoAccessExpiresAt : 0,
      sessionExpiresAt: this.session?.expiresAt || 0,
      cachedStreams: this.streamCache.size,
      circuitOpen: this.isCircuitOpen(),
      circuitFailures: this.circuitFailures,
      autoAcquireBlocked: this.autoAcquireBlockedUntil > now,
      needsManualVerify: !hasAccessCookie && this.autoAcquireBlockedUntil > now,
      lastError: this.lastError,
    };
  }

  public async warmSession(force = false, accessCookie?: string): Promise<StudyRatnaSession> {
    const now = Date.now();
    if (!force && this.session && this.session.expiresAt > now) {
      return this.session;
    }
    if (!force && this.sessionInflight) {
      return this.sessionInflight;
    }

    const work = (async (): Promise<StudyRatnaSession> => {
      const origin = getStudyRatnaOrigin();
      let authCookie = this.resolveActiveAccessCookie(accessCookie);
      if (!authCookie) {
        authCookie = await this.acquireAccessCookie(false);
      }

      for (let retry = 0; retry < 2; retry += 1) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8500);
        try {
          const resp = await fetch(
            `${origin}/play.php?video_url=&video_id=69f04b6c7820b5ef4f04c9fd&batch_id=698c77d05def5e0977aa2d70&video_type=pw`,
            {
              method: 'GET',
              signal: ctrl.signal,
              headers: {
                'User-Agent': DEFAULT_UA,
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                Referer: `${origin}/`,
                ...(authCookie ? { Cookie: authCookie } : {}),
              },
            },
          );
          if (resp.url && resp.url.includes('task-verify')) {
            if (retry === 0 && !accessCookie) {
              this.autoAccessCookie = '';
              this.autoAccessExpiresAt = 0;
              this.clearPersistedAccessCookie();
              authCookie = await this.acquireAccessCookie(true);
              if (authCookie) continue;
            }
            this.recordFailure('Primary node access gate active');
            throw new Error('Primary node access gate active');
          }
          if (resp.status === 403) {
            throw new Error(`StudyRatna origin blocked request (HTTP 403)`);
          }
          const cookies = extractSetCookies(resp.headers);
          const html = await resp.text();
          const solved = solveDomCookieChallenge(html);

          const phpsessid = cookies.PHPSESSID || this.session?.phpsessid || '';
          const secChk = solved?.cookieValue || cookies._pw_sec_chk || this.session?.secChk || '';
          const cookieName = solved?.cookieName || '_pw_sec_chk';

          if (!secChk) {
            throw new Error('StudyRatna session token not found');
          }

          const parts: string[] = [];
          if (authCookie) parts.push(authCookie);
          if (phpsessid && !authCookie.includes('PHPSESSID=')) parts.push(`PHPSESSID=${phpsessid}`);
          parts.push(`${cookieName}=${secChk}`);

          const nextSession: StudyRatnaSession = {
            phpsessid,
            secChk,
            cookieHeader: parts.join('; '),
            fetchedAt: Date.now(),
            expiresAt: Date.now() + SESSION_TTL_MS,
          };
          this.session = nextSession;
          return nextSession;
        } finally {
          clearTimeout(timer);
        }
      }
      throw new Error('Primary node access gate active');
    })().finally(() => {
      if (this.sessionInflight === work) {
        this.sessionInflight = null;
      }
    });

    this.sessionInflight = work;
    return work;
  }

  public buildPlayUrl(opts: StudyRatnaResolveOptions): string {
    const origin = getStudyRatnaOrigin();
    if (opts.rawPlayUrl) {
      const parsed = validateHttpUrl(opts.rawPlayUrl);
      if (parsed && isStudyRatnaHost(parsed.hostname) && parsed.pathname.toLowerCase().includes('play.php')) {
        // Normalize both studyratna.cc and samfygros.com play.php URLs onto the active working origin
        // so __Host-access_token cookies and /api/video-url-details.php always match the same host
        const normalized = new URL('/play.php', origin);
        normalized.search = parsed.search;
        const rawSubj = (normalized.searchParams.get('subject_id') || '').trim();
        if (!rawSubj || rawSubj === '[object Object]') {
          const fallbackSubj = (
            normalized.searchParams.get('subject_id_original') ||
            opts.subjectObjId ||
            opts.subjectSlug ||
            ''
          ).trim();
          if (fallbackSubj && fallbackSubj !== '[object Object]') {
            normalized.searchParams.set('subject_id', fallbackSubj);
          } else {
            normalized.searchParams.delete('subject_id');
          }
        }
        return normalized.toString();
      }
    }

    const u = new URL('/play.php', origin);
    u.searchParams.set('video_url', opts.videoUrl && validateHttpUrl(opts.videoUrl) ? opts.videoUrl : '');
    if (opts.title) u.searchParams.set('title', opts.title.slice(0, 160));
    if (opts.poster && validateHttpUrl(opts.poster)) u.searchParams.set('poster', opts.poster);
    if (opts.videoId) u.searchParams.set('video_id', opts.videoId);
    if (opts.videoKey || opts.videoId) u.searchParams.set('video_key', opts.videoKey || opts.videoId || '');
    if (opts.batchId) u.searchParams.set('batch_id', opts.batchId);
    const cleanSubj =
      opts.subjectObjId && opts.subjectObjId !== '[object Object]'
        ? opts.subjectObjId
        : opts.subjectId && opts.subjectId !== '[object Object]'
          ? opts.subjectId
          : '';
    if (cleanSubj) {
      u.searchParams.set('subject_id', cleanSubj);
      u.searchParams.set('subject_id_original', cleanSubj);
    }
    if (opts.topicId) u.searchParams.set('topic_id', opts.topicId);
    if (opts.subjectSlug) u.searchParams.set('subject_slug', opts.subjectSlug);
    if (opts.topicSlug) u.searchParams.set('topic_slug', opts.topicSlug);
    const normalizedVideoType =
      opts.videoType && opts.videoType.toLowerCase() === 'youtube' ? 'youtube' : 'pw';
    u.searchParams.set('video_type', normalizedVideoType);
    if (opts.playType) {
      u.searchParams.set('play_type', opts.playType);
    }
    return u.toString();
  }

  private async fetchPlayPageWithSession(
    playUrl: string,
    forceSessionRefresh = false,
    accessCookie?: string,
  ): Promise<{ html: string; session: StudyRatnaSession } | null> {
    const origin = getStudyRatnaOrigin();
    let session = await this.warmSession(forceSessionRefresh, accessCookie);
    let authCookie = this.resolveActiveAccessCookie(accessCookie);

    const buildCookieStr = (sess: StudyRatnaSession): string => {
      if (authCookie && !sess.cookieHeader.includes('__Host-access_token=')) {
        return `${authCookie}; ${sess.cookieHeader}`;
      }
      return sess.cookieHeader;
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const resp = await fetch(playUrl, {
          method: 'GET',
          signal: ctrl.signal,
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: `${origin}/`,
            Cookie: buildCookieStr(session),
          },
        });

        const finalRespUrl = (resp.url || '').toLowerCase();
        const isRedirectedToKeyGate =
          finalRespUrl.includes('task-verify') ||
          finalRespUrl.includes('/task.php') ||
          finalRespUrl.includes('verify.php') ||
          finalRespUrl.includes('access_key') ||
          finalRespUrl.includes('t.me/');

        if (isRedirectedToKeyGate) {
          if (attempt === 0 && !accessCookie) {
            this.autoAccessCookie = '';
            this.autoAccessExpiresAt = 0;
            this.clearPersistedAccessCookie();
            this.session = null;
            authCookie = await this.acquireAccessCookie(true);
            if (authCookie) {
              this.keyGateBlockedUntil = 0;
              session = await this.warmSession(true, authCookie);
              continue;
            }
          }
          // Upstream enabled human/CAPTCHA key verification -> immediately open circuit (90s)
          // so keyless parallel engines (StudyHulk/Rolex/Direct) serve streams with 0ms delay!
          this.keyGateBlockedUntil = Date.now() + 90_000;
          this.recordFailure('Primary node access gate active', true);
          return null;
        }

        const newCookies = extractSetCookies(resp.headers);
        if (newCookies.PHPSESSID && newCookies.PHPSESSID !== session.phpsessid) {
          const parts = [
            authCookie,
            !authCookie.includes('PHPSESSID=') ? `PHPSESSID=${newCookies.PHPSESSID}` : '',
            `_pw_sec_chk=${session.secChk}`,
          ].filter(Boolean);
          session = {
            ...session,
            phpsessid: newCookies.PHPSESSID,
            cookieHeader: parts.join('; '),
          };
          this.session = session;
        }

        const html = await resp.text();
        if (html.includes('data-jwt-token')) {
          return { html, session };
        }

        // Inline HTML key-verification prompt (without HTTP redirect)
        const lowerHtml = html.toLowerCase();
        if (
          lowerHtml.includes('task-verify.php') ||
          lowerHtml.includes('generate key') ||
          lowerHtml.includes('verify access key') ||
          lowerHtml.includes('action=generate')
        ) {
          if (attempt === 0 && !accessCookie) {
            this.autoAccessCookie = '';
            this.autoAccessExpiresAt = 0;
            this.clearPersistedAccessCookie();
            this.session = null;
            authCookie = await this.acquireAccessCookie(true);
            if (authCookie) {
              this.keyGateBlockedUntil = 0;
              session = await this.warmSession(true, authCookie);
              continue;
            }
          }
          this.keyGateBlockedUntil = Date.now() + 90_000;
          this.recordFailure('Primary node access gate active', true);
          return null;
        }

        // Challenge page returned -> solve inline immediately and retry once
        const solved = solveDomCookieChallenge(html);
        if (solved?.cookieValue && attempt < 2) {
          const phpsessid = newCookies.PHPSESSID || session.phpsessid;
          const parts: string[] = [];
          if (authCookie) parts.push(authCookie);
          if (phpsessid && !authCookie.includes('PHPSESSID=')) parts.push(`PHPSESSID=${phpsessid}`);
          parts.push(`${solved.cookieName}=${solved.cookieValue}`);
          session = {
            phpsessid,
            secChk: solved.cookieValue,
            cookieHeader: parts.join('; '),
            fetchedAt: Date.now(),
            expiresAt: Date.now() + SESSION_TTL_MS,
          };
          this.session = session;
          continue;
        }
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    return null;
  }

  private async pollFallbackJob(
    jobId: string,
    vStamp: number,
    secChk: string,
    session: StudyRatnaSession,
    ua: string,
  ): Promise<string | null> {
    const origin = getStudyRatnaOrigin();
    const maxPolls = 3;
    for (let i = 0; i < maxPolls; i += 1) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 1100));
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2800);
      try {
        const resp = await fetch(
          `${origin}/api/e2e-status-proxy.php?job_id=${encodeURIComponent(jobId)}`,
          {
            method: 'GET',
            signal: ctrl.signal,
            headers: {
              'User-Agent': ua,
              Accept: 'application/json',
              Origin: origin,
              Referer: `${origin}/play.php`,
              Cookie: session.cookieHeader,
            },
          },
        );
        clearTimeout(timer);
        if (!resp.ok) continue;
        const json = (await resp.json().catch(() => null)) as {
          c?: number;
          e?: number;
          s?: string;
          video_url?: string;
        } | null;
        if (!json) continue;
        if (json.video_url && validateHttpUrl(json.video_url)) {
          return json.video_url.trim();
        }
        if (json.c === 1 && typeof json.s === 'string' && json.s.trim()) {
          const decrypted = decryptStudyRatnaPayload(json.s.trim(), vStamp, secChk);
          if (decrypted && decrypted.startsWith('http') && validateHttpUrl(decrypted)) {
            return decrypted.trim();
          }
          try {
            const b64Decoded = Buffer.from(json.s.trim(), 'base64').toString('utf8').trim();
            if (b64Decoded.startsWith('http') && validateHttpUrl(b64Decoded)) {
              return b64Decoded;
            }
          } catch {
            // ignore
          }
        }
        if (json.e === 1) return null;
      } catch {
        clearTimeout(timer);
      }
    }
    return null;
  }

  private inferFastCorsAndKind(
    manifestUrl: string,
    initialKind: 'hls' | 'dash' | 'mp4' | 'youtube',
  ): { corsDirectAllowed: boolean; kind: 'hls' | 'dash' | 'mp4' | 'youtube'; playable: boolean } {
    if (initialKind === 'youtube') {
      return { corsDirectAllowed: true, kind: 'youtube', playable: true };
    }

    const parsed = validateHttpUrl(manifestUrl);
    if (!parsed) {
      return { corsDirectAllowed: false, kind: initialKind, playable: false };
    }

    const host = parsed.hostname.toLowerCase();
    const isRefererLocked =
      host.includes('testwave.cc') ||
      host.includes('pwmarco.xyz') ||
      host.endsWith('.de5.net') ||
      host.endsWith('.cloudfront.net') ||
      host.includes('samfygros.com') ||
      host.includes('studyratna.cc');
    const knownDirectCdn =
      !isRefererLocked &&
      (initialKind === 'mp4' ||
        host.endsWith('.streamfiles.eu.org') ||
        host === 'streamfiles.eu.org' ||
        host.endsWith('.fastly.net') ||
        host.endsWith('.akamaized.net') ||
        host.endsWith('.b-cdn.net') ||
        host.endsWith('.r2.dev') ||
        host.endsWith('.workers.dev') ||
        host === 'sec1.pw.live');

    return { corsDirectAllowed: knownDirectCdn, kind: initialKind, playable: true };
  }

  public async resolveVideo(opts: StudyRatnaResolveOptions): Promise<StudyRatnaResolvedStream | null> {
    if (this.isCircuitOpen() && !opts.accessCookie && !opts.fresh) return null;

    const playUrl = this.buildPlayUrl(opts);
    const cacheKey = `${opts.batchId || ''}:${opts.subjectObjId || opts.subjectId || ''}:${opts.videoId || opts.videoKey || ''}:${opts.rawPlayUrl ? playUrl : ''}`;

    if (!opts.fresh) {
      const hit = this.streamCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.result;
      }
      const existing = this.inflight.get(cacheKey);
      if (existing) {
        return existing;
      }
    }

    const work = (async (): Promise<StudyRatnaResolvedStream | null> => {
      const origin = getStudyRatnaOrigin();
      const ua = DEFAULT_UA;

      try {
        let payload: Record<string, unknown> | null = null;
        let vStamp = 0;
        let activeSecChk = '';
        let activeSession: StudyRatnaSession | null = null;

        for (let attempt = 0; attempt < 2; attempt += 1) {
          // Reuse already-warm session on attempt 0 even when opts.fresh bypasses streamCache
          const forceRefreshPage = attempt > 0;
          const page = await this.fetchPlayPageWithSession(
            playUrl,
            forceRefreshPage,
            opts.accessCookie,
          );
          if (!page) {
            if (attempt === 0) {
              this.session = null;
              continue;
            }
            this.recordFailure('play.php missing jwt token');
            return null;
          }

          const { html, session } = page;
          activeSession = session;
          activeSecChk = session.secChk;
          const jwtToken = decodeHtmlEntities(extractHiddenInput(html, 'data-jwt-token'));
          const trcId = decodeHtmlEntities(extractHiddenInput(html, 'sys-trc-id'));
          const authLvl = decodeHtmlEntities(extractHiddenInput(html, 'sys-auth-lvl')) || '0000';
          const sysXFunc = decodeHtmlEntities(extractHiddenInput(html, 'sys-x-func'));

          if (!jwtToken || !trcId) {
            if (attempt === 0) {
              this.session = null;
              continue;
            }
            this.lastError = 'play.php missing challenge inputs';
            return null;
          }

          const envSig = 'env_1_ok';
          const fullSeed = `${trcId}_${envSig}`;
          opts.onLog?.('Solving stream security challenge...');
          vStamp = solveProofOfWork(fullSeed, authLvl, sysXFunc);

          const apiStart = Date.now();
          const apiCtrl = new AbortController();
          const apiTimer = setTimeout(() => apiCtrl.abort(), 6800);
          let apiJson: Record<string, unknown> | null = null;
          try {
            const apiResp = await fetch(`${origin}/api/video-url-details.php`, {
              method: 'POST',
              signal: apiCtrl.signal,
              headers: {
                'User-Agent': ua,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                Origin: origin,
                Referer: playUrl,
                Cookie: session.cookieHeader,
              },
              body: JSON.stringify({
                token: jwtToken,
                v_stamp: vStamp,
                env_sig: envSig,
              }),
            });
            clearTimeout(apiTimer);
            if ((apiResp.status === 403 || apiResp.status === 429 || apiResp.status >= 500) && attempt === 0) {
              if (apiResp.status === 403) {
                this.session = null;
              } else {
                await new Promise((r) => setTimeout(r, 220));
              }
              continue;
            }
            if (!apiResp.ok) {
              // Per-lecture HTTP 400/404/500 must NOT trip the global circuit breaker for other lectures
              this.lastError = `video-url-details HTTP ${apiResp.status}`;
              if (apiResp.status === 403 || apiResp.status === 503) {
                this.recordFailure(this.lastError);
              }
              return null;
            }
            apiJson = (await apiResp.json().catch(() => null)) as Record<string, unknown> | null;
          } catch (err) {
            clearTimeout(apiTimer);
            const elapsed = Date.now() - apiStart;
            if (attempt === 0 && elapsed < 5000) {
              this.session = null;
              continue;
            }
            this.lastError = err instanceof Error ? err.message : 'video-url-details network error';
            return null;
          }

          if (!apiJson || apiJson.success === false) {
            if (attempt === 0) {
              this.session = null;
              await new Promise((r) => setTimeout(r, 200));
              continue;
            }
            this.lastError = String(apiJson?.error || 'video-url-details returned error');
            return null;
          }

          if (typeof apiJson.enc_payload === 'string' && apiJson.enc_payload.trim()) {
            opts.onLog?.('Decrypting stream metadata...');
            const plain = decryptStudyRatnaPayload(apiJson.enc_payload.trim(), vStamp, activeSecChk);
            if (!plain) {
              if (attempt === 0) {
                this.session = null;
                continue;
              }
              this.lastError = 'enc_payload decryption failed';
              return null;
            }
            const parsed = JSON.parse(plain) as unknown;
            if (!parsed || typeof parsed !== 'object') {
              if (attempt === 0) {
                this.session = null;
                continue;
              }
              this.lastError = 'enc_payload invalid JSON';
              return null;
            }
            payload = parsed as Record<string, unknown>;
          } else {
            payload = apiJson;
          }
          break;
        }

        const session = activeSession;
        if (!session || !payload) {
          this.lastError = this.lastError || 'video-url-details returned empty payload';
          return null;
        }

        let manifestUrl = String(
          payload.video_url || payload.signed_url || payload.original_url || payload.url || '',
        ).trim();

        // Handle optional async E2E fallback pipeline
        if ((!manifestUrl || payload.fallback_polling) && typeof payload.job_id === 'string' && payload.job_id.trim()) {
          opts.onLog?.('Waiting for media transcode job...');
          const polledUrl = await this.pollFallbackJob(
            payload.job_id.trim(),
            vStamp,
            session.secChk,
            session,
            ua,
          );
          if (polledUrl) manifestUrl = polledUrl;
        }

        if (!manifestUrl || !validateHttpUrl(manifestUrl)) {
          this.lastError = 'video_url missing in payload';
          return null;
        }

        const clearKeys = parseClearKeysFromPayload(payload);
        const rawLicenseUrl = typeof payload.license_url === 'string' ? payload.license_url.trim() : '';
        const licenseUrl = rawLicenseUrl && validateHttpUrl(rawLicenseUrl) ? rawLicenseUrl : null;
        const licenseToken =
          typeof payload.license_token === 'string' && payload.license_token.trim()
            ? payload.license_token.trim()
            : null;

        const initialKind = detectStreamKind(manifestUrl);
        const refererHint = `${origin}/`;
        const probe = this.inferFastCorsAndKind(manifestUrl, initialKind);

        if (!probe.playable) {
          this.recordFailure('resolved manifest invalid');
          return null;
        }

        // If stream is DRM DASH without keys/license, allow fallback resolvers to try instead
        const result: StudyRatnaResolvedStream = {
          ok: true,
          provider: 'studyratna',
          kind: probe.kind,
          manifestUrl,
          clearKeys,
          licenseUrl,
          licenseToken,
          corsDirectAllowed: probe.corsDirectAllowed,
          refererHint,
          playUrl,
        };

        this.recordSuccess();
        if (this.streamCache.size >= 150) {
          const oldest = this.streamCache.keys().next().value;
          if (oldest) this.streamCache.delete(oldest);
        }
        const isLiveStream = (opts.playType || '').toLowerCase() === 'live';
        this.streamCache.set(cacheKey, {
          result,
          expiresAt: Date.now() + (isLiveStream ? 45 * 1000 : STREAM_CACHE_TTL_MS),
        });

        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'StudyRatna resolve error';
        const isTransientAbort =
          (err instanceof Error && err.name === 'AbortError') ||
          /aborted|timeout|network|fetch failed|econnreset/i.test(msg);
        // Never trip the global circuit breaker on a single-request timeout/abort
        if (isTransientAbort) {
          this.lastError = msg;
        } else {
          this.recordFailure(msg);
        }
        return null;
      }
    })().finally(() => {
      if (this.inflight.get(cacheKey) === work) {
        this.inflight.delete(cacheKey);
      }
    });

    this.inflight.set(cacheKey, work);
    return work;
  }
}

export const studyRatnaService = new StudyRatnaService();
