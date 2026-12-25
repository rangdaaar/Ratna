import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import express from 'express';

const KCI_ORIGIN = 'https://kciindia.com';
const KCI_ALLOWED_HOSTS = new Set(['kciindia.com', 'www.kciindia.com']);
const PROXY_PREFIX = '/kci-portal';
const UPSTREAM_TIMEOUT_MS = 18_000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const KCI_SID_COOKIE = 'kci_portal_sid';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface KciSessionEntry {
  cookies: Map<string, string>;
  createdAt: number;
  lastUsedAt: number;
}

const kciSessions = new Map<string, KciSessionEntry>();

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [sid, entry] of kciSessions.entries()) {
    if (now - entry.lastUsedAt > SESSION_TTL_MS) {
      kciSessions.delete(sid);
    }
  }
}

function isValidSid(sid: string | undefined | null): sid is string {
  return typeof sid === 'string' && /^[a-f0-9]{48}$/.test(sid);
}

function createKciSession(): { sid: string; entry: KciSessionEntry } {
  if (kciSessions.size > 200) {
    pruneExpiredSessions();
  }
  const sid = crypto.randomBytes(24).toString('hex');
  const entry: KciSessionEntry = {
    cookies: new Map<string, string>(),
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
  };
  kciSessions.set(sid, entry);
  return { sid, entry };
}

function getOrCreateKciSession(preferredSid?: string | null): { sid: string; entry: KciSessionEntry } {
  if (isValidSid(preferredSid)) {
    const existing = kciSessions.get(preferredSid);
    if (existing && Date.now() - existing.lastUsedAt <= SESSION_TTL_MS) {
      existing.lastUsedAt = Date.now();
      return { sid: preferredSid, entry: existing };
    }
  }
  return createKciSession();
}

function parseCookiesHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function getSetCookiesFromHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') {
    return withGetSetCookie.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function storeUpstreamCookies(entry: KciSessionEntry, headers: Headers): void {
  const list = getSetCookiesFromHeaders(headers);
  for (const raw of list) {
    const firstSegment = raw.split(';')[0]?.trim();
    if (!firstSegment) continue;
    const eqIdx = firstSegment.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstSegment.slice(0, eqIdx).trim();
    const value = firstSegment.slice(eqIdx + 1).trim();
    if (!name) continue;
    if (!value || value.toLowerCase() === 'deleted') {
      entry.cookies.delete(name);
    } else {
      entry.cookies.set(name, value);
    }
  }
}

function serializeJarCookieHeader(entry: KciSessionEntry): string {
  const parts: string[] = [];
  for (const [k, v] of entry.cookies.entries()) {
    parts.push(`${k}=${v}`);
  }
  return parts.join('; ');
}

function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return xfProto === 'https';
}

function buildSidSetCookie(sid: string, httpsClient: boolean): string {
  if (httpsClient) {
    return `${KCI_SID_COOKIE}=${sid}; Path=${PROXY_PREFIX}; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=7200`;
  }
  return `${KCI_SID_COOKIE}=${sid}; Path=${PROXY_PREFIX}; HttpOnly; SameSite=Lax; Max-Age=7200`;
}

function isPrivateOrUnsafeHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }
  return false;
}

function normalizeBrokenKciPath(pathname: string): string {
  const clean = pathname.replace(/\/{2,}/g, '/') || '/';
  // kciindia.com/login/auth/login bounces invalid logins to /login/login (404 upstream).
  // Route /login/login cleanly back to /login/welcome?auth_error=1 so no user hits 404.
  if (/^\/login\/login\/?$/i.test(clean)) {
    return '/login/welcome?auth_error=1';
  }
  return clean;
}

function buildSafeKciUpstreamUrl(subPathInput: string): URL {
  let subPath = subPathInput || '/';
  if (!subPath.startsWith('/')) {
    subPath = `/${subPath}`;
  }
  if (/[\r\n\0]/.test(subPath) || subPath.startsWith('//') || subPath.includes('@')) {
    throw new Error('Blocked unsafe KCI path');
  }

  const qIdx = subPath.indexOf('?');
  const rawPathname = qIdx >= 0 ? subPath.slice(0, qIdx) : subPath;
  const rawQuery = qIdx >= 0 ? subPath.slice(qIdx) : '';

  const decoded = decodeURIComponent(rawPathname);
  if (decoded.includes('..') || decoded.includes('\\')) {
    throw new Error('Blocked path traversal');
  }

  const cleanPathname = normalizeBrokenKciPath(rawPathname);
  const effectiveUrl = cleanPathname.includes('?') ? cleanPathname : `${cleanPathname}${rawQuery}`;

  const target = new URL(effectiveUrl, KCI_ORIGIN);
  if (target.protocol !== 'https:' || !KCI_ALLOWED_HOSTS.has(target.hostname.toLowerCase())) {
    throw new Error('Target host not allowlisted');
  }
  return target;
}

function rewriteKciUrlInText(input: string, mountPrefix: string): string {
  let out = input.replace(
    /(?:https?:)?\/\/(?:www\.)?kciindia\.com(\/[^\s"'<>`)]*)?/gi,
    (_m, pathPart: string | undefined) => {
      if (!pathPart) return `${mountPrefix}/`;
      const normalizedPath = normalizeBrokenKciPath(pathPart);
      return `${mountPrefix}${normalizedPath}`;
    },
  );
  out = out.replace(
    /(?:https?:)?\\\/\\\/(?:www\.)?kciindia\.com((?:\\\/[^\s"'<>`)]*)?)/gi,
    (_m, escapedPath: string | undefined) => {
      const normalized = (escapedPath || '\\/').replace(/\\\//g, '/').replace(/\/{2,}/g, '/');
      const reEscapedMount = mountPrefix.replace(/\//g, '\\/');
      const reEscapedPath = normalizeBrokenKciPath(normalized).replace(/\//g, '\\/');
      return `${reEscapedMount}${reEscapedPath}`;
    },
  );
  return out;
}

const KCI_PORTAL_POLISH_STYLE = `<style id="kci-modern-polish">
#kci-loader-screen { display: none !important; opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }
html { scroll-behavior: smooth; }
::-webkit-scrollbar { width: 7px; height: 7px; }
::-webkit-scrollbar-track { background: #0b1322; }
::-webkit-scrollbar-thumb { background: rgba(14, 165, 233, 0.45); border-radius: 999px; }
body.login {
  background: radial-gradient(circle at top left, rgba(14,165,233,0.18), transparent 45%),
              radial-gradient(circle at bottom right, rgba(16,185,129,0.16), transparent 45%),
              #060b14 !important;
  color: #e2e8f0 !important;
  min-height: 100vh;
}
body.login .login_form {
  background: rgba(13, 23, 42, 0.88) !important;
  border: 1px solid rgba(255, 255, 255, 0.14) !important;
  border-radius: 16px !important;
  backdrop-filter: blur(18px);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}
body.login .login_wrapper h1 {
  background: linear-gradient(90deg, #0284c7, #10b981) !important;
  border-radius: 14px 14px 0 0 !important;
  color: #ffffff !important;
  font-weight: 700 !important;
  letter-spacing: -0.01em;
}
body.login .login-button {
  background: linear-gradient(90deg, #0284c7, #10b981) !important;
  color: #ffffff !important;
  border: 0 !important;
  border-radius: 10px !important;
  font-weight: 600 !important;
  padding: 9px 16px !important;
}
body.login .form-control.has-feedback-left {
  background: rgba(255, 255, 255, 0.08) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.18) !important;
  border-radius: 10px !important;
  height: 44px;
}
body.login .form-control.has-feedback-left::placeholder {
  color: #94a3b8 !important;
}
</style>`;

function rewriteKciHtml(html: string, mountPrefix: string, isAuthError = false): string {
  let out = rewriteKciUrlInText(html, mountPrefix);

  out = out.replace(
    /\b(href|src|action|poster|data-src|data-href|formaction)\s*=\s*(["'])\/(?!\/|kci-portal(?:\/|$))([^"']*)\2/gi,
    (_m, attr: string, quote: string, rest: string) => {
      const normalized = normalizeBrokenKciPath(`/${rest.replace(/^\/+/, '')}`);
      return `${attr}=${quote}${mountPrefix}${normalized}${quote}`;
    },
  );

  out = out.replace(
    /(["'])\/(?!(?:\/|kci-portal(?:\/|$)))((?:login|assets|inv|inv_pay\.php|ajaxData\.php|api|ajax|dashboard|auth|student|invoice|fee|fees|admin|teacher|exam|attendance|administrator|accounting|message|setting|report|payroll|transport|library|hostel|certificate|frontend|user|parent|guardian|role|permission|mark|promotion|hrm|leave|visitor|complain|gallery|career|franchise|admission|view_result|registration)[^"']*)\1/gi,
    (_m, quote: string, rest: string) => {
      const normalized = normalizeBrokenKciPath(`/${rest}`);
      return `${quote}${mountPrefix}${normalized}${quote}`;
    },
  );

  if (isAuthError) {
    out = out.replace(
      /<p class="red"><\/p>/i,
      '<p class="red" style="color:#fda4af;background:rgba(244,63,94,0.14);border:1px solid rgba(244,63,94,0.35);border-radius:10px;padding:10px 12px;margin-bottom:12px;">Invalid email or password on kciindia.com. Please try again.</p>',
    );
  }

  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `${KCI_PORTAL_POLISH_STYLE}</head>`);
  } else {
    out = `${KCI_PORTAL_POLISH_STYLE}${out}`;
  }

  return out;
}

function rewriteKciCss(css: string, mountPrefix: string): string {
  let out = rewriteKciUrlInText(css, mountPrefix);
  out = out.replace(
    /url\(\s*(['"]?)\/(?!\/|kci-portal(?:\/|$))([^)"']*)\1\s*\)/gi,
    (_m, quote: string, rest: string) =>
      `url(${quote}${mountPrefix}/${rest.replace(/^\/+/, '')}${quote})`,
  );
  return out;
}

function extractKciPathAndMount(originalUrl: string, req: Request): {
  sid: string | null;
  mountPrefix: string;
  upstreamSubPath: string;
} {
  const afterProxy = originalUrl.startsWith(PROXY_PREFIX)
    ? originalUrl.slice(PROXY_PREFIX.length)
    : originalUrl;

  const sidMatch = /^\/s\/([a-f0-9]{48})(\/.*|\?.*)?$/i.exec(afterProxy);
  if (sidMatch) {
    const sid = sidMatch[1].toLowerCase();
    const rest = sidMatch[2] || '/';
    return {
      sid,
      mountPrefix: `${PROXY_PREFIX}/s/${sid}`,
      upstreamSubPath: rest.startsWith('?') ? `/${rest}` : rest,
    };
  }

  const parsedCookies = parseCookiesHeader(req.headers.cookie);
  const cookieSid = parsedCookies[KCI_SID_COOKIE];
  return {
    sid: isValidSid(cookieSid) ? cookieSid : null,
    mountPrefix: PROXY_PREFIX,
    upstreamSubPath: afterProxy || '/',
  };
}

async function proxyKciRequest(
  req: Request,
  res: Response,
  requestedSid: string | null,
  mountPrefix: string,
  upstreamSubPath: string,
): Promise<void> {
  let targetUrl: URL;
  try {
    targetUrl = buildSafeKciUpstreamUrl(upstreamSubPath);
  } catch (err) {
    res.status(400).json({
      success: false,
      error: err instanceof Error ? err.message : 'Invalid KCI portal URL',
    });
    return;
  }

  const { sid, entry } = getOrCreateKciSession(requestedSid);
  const effectiveMountPrefix =
    mountPrefix.startsWith(`${PROXY_PREFIX}/s/`) ? mountPrefix : `${PROXY_PREFIX}/s/${sid}`;

  const method = (req.method || 'GET').toUpperCase();
  const isStaticAsset = /\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|map|mp4|webm|pdf)$/i.test(
    targetUrl.pathname,
  );
  if (
    method === 'GET' &&
    !mountPrefix.startsWith(`${PROXY_PREFIX}/s/`) &&
    !req.headers['x-requested-with'] &&
    !isStaticAsset
  ) {
    res.setHeader('Set-Cookie', buildSidSetCookie(sid, isRequestHttps(req)));
    res.redirect(302, `${effectiveMountPrefix}${targetUrl.pathname}${targetUrl.search}`);
    return;
  }

  if (method === 'POST' && /^\/login\/auth\/login\/?$/i.test(targetUrl.pathname) && !entry.cookies.has('gsms')) {
    try {
      const warmResp = await fetch(`${KCI_ORIGIN}/login/welcome`, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': DEFAULT_UA },
        signal: AbortSignal.timeout(8_000),
      });
      storeUpstreamCookies(entry, warmResp.headers);
    } catch {
      // continue cleanly
    }
  }

  const forwardHeaders = new Headers();
  const passthroughHeaderNames = [
    'accept',
    'accept-language',
    'content-type',
    'x-requested-with',
    'user-agent',
  ];
  for (const name of passthroughHeaderNames) {
    const val = req.headers[name];
    if (typeof val === 'string' && val.trim()) {
      forwardHeaders.set(name, val);
    }
  }
  if (!forwardHeaders.has('user-agent')) {
    forwardHeaders.set('user-agent', DEFAULT_UA);
  }

  const jarCookieHeader = serializeJarCookieHeader(entry);
  if (jarCookieHeader) {
    forwardHeaders.set('cookie', jarCookieHeader);
  }

  forwardHeaders.set('origin', KCI_ORIGIN);
  const rawReferer = typeof req.headers.referer === 'string' ? req.headers.referer : '';
  if (rawReferer) {
    try {
      const refUrl = new URL(rawReferer);
      const { upstreamSubPath: refSubPath } = extractKciPathAndMount(
        `${refUrl.pathname}${refUrl.search}`,
        req,
      );
      forwardHeaders.set('referer', `${KCI_ORIGIN}${refSubPath}`);
    } catch {
      forwardHeaders.set('referer', `${KCI_ORIGIN}${targetUrl.pathname}`);
    }
  } else {
    forwardHeaders.set('referer', `${KCI_ORIGIN}${targetUrl.pathname}`);
  }
  forwardHeaders.set('accept-encoding', 'identity');

  let requestBody: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (Buffer.isBuffer(req.body)) {
      requestBody = req.body;
    } else if (typeof req.body === 'string') {
      requestBody = Buffer.from(req.body);
    } else if (req.body && typeof req.body === 'object' && Object.keys(req.body as object).length > 0) {
      const ct = (forwardHeaders.get('content-type') || '').toLowerCase();
      if (ct.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
          if (Array.isArray(v)) {
            for (const item of v) params.append(k, String(item ?? ''));
          } else if (v !== undefined && v !== null) {
            params.append(k, String(v));
          }
        }
        requestBody = Buffer.from(params.toString(), 'utf8');
      } else {
        requestBody = Buffer.from(JSON.stringify(req.body), 'utf8');
        if (!ct) {
          forwardHeaders.set('content-type', 'application/json');
        }
      }
    }
  }

  try {
    const upstreamResp = await fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body: requestBody && requestBody.length > 0 ? new Uint8Array(requestBody) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    storeUpstreamCookies(entry, upstreamResp.headers);
    res.setHeader('Set-Cookie', buildSidSetCookie(sid, isRequestHttps(req)));

    const locationHeader = upstreamResp.headers.get('location');
    if (locationHeader && upstreamResp.status >= 300 && upstreamResp.status < 400) {
      try {
        const locUrl = new URL(locationHeader, targetUrl);
        const locHost = locUrl.hostname.toLowerCase();
        if (KCI_ALLOWED_HOSTS.has(locHost)) {
          const normalizedLocPath = normalizeBrokenKciPath(locUrl.pathname);
          const joined = normalizedLocPath.includes('?')
            ? `${effectiveMountPrefix}${normalizedLocPath}${locUrl.hash}`
            : `${effectiveMountPrefix}${normalizedLocPath}${locUrl.search}${locUrl.hash}`;
          res.redirect(upstreamResp.status, joined);
          return;
        }
        if (locUrl.protocol === 'https:' && !isPrivateOrUnsafeHostname(locHost)) {
          res.redirect(upstreamResp.status, locUrl.toString());
          return;
        }
      } catch {
        // Fall through to error
      }
      res.status(502).send('Blocked unsafe upstream redirect');
      return;
    }

    const contentType = upstreamResp.headers.get('content-type') || '';
    const lowerCt = contentType.toLowerCase();
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');

    const isHtml = lowerCt.includes('text/html');
    const isCss = lowerCt.includes('text/css');
    const isJs = lowerCt.includes('javascript') || lowerCt.includes('ecmascript');

    if (isHtml || isCss || isJs) {
      res.setHeader(
        'Cache-Control',
        isHtml ? 'no-store, no-cache, must-revalidate' : 'public, max-age=3600',
      );
      const rawText = await upstreamResp.text();
      const isAuthError = targetUrl.searchParams.get('auth_error') === '1';
      const rewritten = isHtml
        ? rewriteKciHtml(rawText, effectiveMountPrefix, isAuthError)
        : isCss
          ? rewriteKciCss(rawText, effectiveMountPrefix)
          : rewriteKciUrlInText(rawText, effectiveMountPrefix);
      res.status(upstreamResp.status).send(rewritten);
      return;
    }

    const cacheControl = upstreamResp.headers.get('cache-control');
    if (cacheControl) {
      res.setHeader('Cache-Control', cacheControl);
    }
    const contentDisp = upstreamResp.headers.get('content-disposition');
    if (contentDisp) {
      res.setHeader('Content-Disposition', contentDisp);
    }

    const buf = Buffer.from(await upstreamResp.arrayBuffer());
    res.status(upstreamResp.status).send(buf);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach KCI server';
    res
      .status(502)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .send(
        `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#080e1a;color:#e2e8f0;padding:32px;display:flex;align-items:center;justify-content:center;min-height:90vh;margin:0;"><div style="max-width:420px;text-align:center;"><h2 style="margin:0 0 8px;">KCI Portal Connection Error</h2><p style="color:#94a3b8;font-size:14px;margin:0 0 18px;">${message.replace(/[<>&"']/g, '')}</p><button onclick="location.reload()" style="background:#0284c7;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:600;cursor:pointer;">Retry</button></div></body></html>`,
      );
  }
}

export async function handleKciRefererApiFallback(
  req: Request,
  res: Response,
  next: express.NextFunction,
): Promise<void> {
  const ref = typeof req.headers.referer === 'string' ? req.headers.referer : '';
  if (!ref) {
    next();
    return;
  }

  let refUrl: URL;
  try {
    refUrl = new URL(ref);
  } catch {
    next();
    return;
  }

  if (!refUrl.pathname.startsWith(`${PROXY_PREFIX}/`) && refUrl.pathname !== PROXY_PREFIX) {
    next();
    return;
  }

  let refSid: string | null = null;
  const match = /^\/kci-portal\/s\/([a-f0-9]{48})(?:\/|$)/i.exec(refUrl.pathname);
  if (match?.[1]) {
    refSid = match[1].toLowerCase();
  }

  const parsedCookies = parseCookiesHeader(req.headers.cookie);
  const sid = refSid || (isValidSid(parsedCookies[KCI_SID_COOKIE]) ? parsedCookies[KCI_SID_COOKIE] : null);
  const mountPrefix = sid ? `${PROXY_PREFIX}/s/${sid}` : PROXY_PREFIX;
  await proxyKciRequest(req, res, sid, mountPrefix, req.originalUrl || req.url || '/');
}

export function registerKciPortalRoutes(app: Express): void {
  // Direct reverse proxy for https://kciindia.com (/login, /login/dashboard, /inv, /inv_pay.php, assets)
  app.all(
    [PROXY_PREFIX, `${PROXY_PREFIX}/*`],
    express.raw({ type: '*/*', limit: '25mb' }),
    async (req: Request, res: Response) => {
      const { sid: requestedSid, mountPrefix, upstreamSubPath } = extractKciPathAndMount(
        req.originalUrl || req.url || `${PROXY_PREFIX}/inv`,
        req,
      );
      await proxyKciRequest(req, res, requestedSid, mountPrefix, upstreamSubPath);
    },
  );
}
