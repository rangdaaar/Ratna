import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Award,
  BarChart3,
  BookOpen,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Flame,
  Globe,
  History,
  Image as ImageIcon,
  IndianRupee,
  KeyRound,
  Layers,
  Lock,
  Megaphone,
  Palette,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Inbox,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { hapticBounce, hapticSuccess, hapticTap } from '../utils/haptics';
import {
  DEFAULT_SITE_CONFIG,
  normalizeChannelLink,
  normalizeLogoUrl,
  normalizeSiteConfig,
  type AccentPreset,
  type SiteConfig,
} from '../utils/siteConfig';
import { HexLogo } from './HexLogo';

interface AdminPanelModalProps {
  loginOpen: boolean;
  panelOpen: boolean;
  siteConfig: SiteConfig;
  onCloseLogin: () => void;
  onUnlockSuccess: (serverConfig: SiteConfig, passcode: string) => void;
  onClosePanel: () => void;
  onConfigUpdated: (nextConfig: SiteConfig) => void;
  onNotify: (kind: 'loading' | 'success' | 'error', msg: string) => void;
}

type AdminPage = 'overview' | 'users' | 'keys' | 'messages' | 'branding' | 'controls';

interface AdminUserRow {
  username: string;
  xp: number;
  rank: string;
  level: number;
  lecturesWatched: number;
  notesOpened: number;
  keysGenerated: number;
  dailyStreak: number;
  hasValidKey: boolean;
  hasActivePass: boolean;
  keyExp: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
  isOnline: boolean;
}

interface AdminCustomKeyRow {
  id: string;
  code: string;
  label: string;
  validityHours: number;
  maxUses: number;
  usedCount: number;
  createdAt: number;
  active: boolean;
}

interface AdminOverviewStats {
  totalUsers: number;
  activeNowUsers: number;
  activeTodayUsers: number;
  keysGeneratedToday: number;
  totalKeysGenerated: number;
  approxEarningTodayInr: number;
  approxEarningTodayUsd: number;
  approxEarningTotalInr: number;
  approxEarningTotalUsd: number;
  cpmInr: number;
  totalLecturesWatched: number;
  activeCustomKeys: number;
}

const ACCENT_PRESETS: Array<{ id: AccentPreset; label: string; swatch: string }> = [
  { id: 'cyan', label: 'Ocean Cyan', swatch: 'from-sky-400 to-blue-600' },
  { id: 'emerald', label: 'Emerald', swatch: 'from-emerald-500 to-teal-600' },
  { id: 'indigo', label: 'Sapphire', swatch: 'from-blue-500 to-indigo-600' },
  { id: 'purple', label: 'Violet', swatch: 'from-purple-500 to-fuchsia-600' },
];

function YouTubeLogoSmall({ className = 'w-5 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 20" fill="none" className={className} aria-hidden="true">
      <rect width="28" height="20" rx="5.5" fill="#FF0000" />
      <path d="M11.5 6.2L18.2 10L11.5 13.8V6.2Z" fill="#FFFFFF" />
    </svg>
  );
}

function formatRelativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const secs = Math.floor(diff / 1000);
  if (secs < 45) return 'Just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatValidityHours(hours: number): string {
  if (hours >= 24 && hours % 24 === 0) {
    const days = hours / 24;
    return `${days} ${days === 1 ? 'Day' : 'Days'}`;
  }
  return `${hours} ${hours === 1 ? 'Hour' : 'Hours'}`;
}

async function compressImageToDataUrl(file: File): Promise<{ dataUrl: string; kb: number }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 256;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const width = Math.max(1, Math.round((img.naturalWidth || 128) * scale));
        const height = Math.max(1, Math.round((img.naturalHeight || 128) * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Canvas unavailable'));
          return;
        }
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        let out = canvas.toDataURL('image/webp', 0.86);
        if (!out.startsWith('data:image/webp') || out.length > 260_000) {
          const jpg = canvas.toDataURL('image/jpeg', 0.84);
          if (jpg.length < out.length || !out.startsWith('data:image/webp')) {
            out = jpg;
          }
        }
        if (out.length > 350_000) {
          out = canvas.toDataURL('image/jpeg', 0.68);
        }

        URL.revokeObjectURL(objectUrl);
        resolve({ dataUrl: out, kb: Math.max(1, Math.round((out.length * 0.75) / 1024)) });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err instanceof Error ? err : new Error('Failed to process image'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string' && reader.result.length <= 450_000) {
          resolve({
            dataUrl: reader.result,
            kb: Math.max(1, Math.round((reader.result.length * 0.75) / 1024)),
          });
        } else {
          reject(new Error('Unsupported or oversized image format'));
        }
      };
      reader.onerror = () => reject(new Error('Could not read selected image'));
      reader.readAsDataURL(file);
    };
    img.src = objectUrl;
  });
}

export function AdminPanelModal({
  loginOpen,
  panelOpen,
  siteConfig,
  onCloseLogin,
  onUnlockSuccess,
  onClosePanel,
  onConfigUpdated,
  onNotify,
}: AdminPanelModalProps) {
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [verifiedPass, setVerifiedPass] = useState('');

  const [activePage, setActivePage] = useState<AdminPage>('overview');
  const [draft, setDraft] = useState<SiteConfig>(siteConfig);
  const [saving, setSaving] = useState(false);
  const [logoStatus, setLogoStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [inlineBanner, setInlineBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Live Overview, Users & Custom Keys State
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [stats, setStats] = useState<AdminOverviewStats>({
    totalUsers: 0,
    activeNowUsers: 0,
    activeTodayUsers: 0,
    keysGeneratedToday: 0,
    totalKeysGenerated: 0,
    approxEarningTodayInr: 0,
    approxEarningTodayUsd: 0,
    approxEarningTotalInr: 0,
    approxEarningTotalUsd: 0,
    cpmInr: siteConfig.shortenerCpmInr || 420,
    totalLecturesWatched: 0,
    activeCustomKeys: 0,
  });
  const [allUsers, setAllUsers] = useState<AdminUserRow[]>([]);
  const [customKeys, setCustomKeys] = useState<AdminCustomKeyRow[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [userFilter, setUserFilter] = useState<'all' | 'online' | 'active-key'>('all');

  // Create Custom Key Form State
  const [newKeyCode, setNewKeyCode] = useState('');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyValidityNum, setNewKeyValidityNum] = useState('24');
  const [newKeyValidityUnit, setNewKeyValidityUnit] = useState<'hours' | 'days'>('hours');
  const [newKeyMaxUses, setNewKeyMaxUses] = useState('0');
  const [creatingKey, setCreatingKey] = useState(false);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  // VIP Link generator
  const [generatingVip, setGeneratingVip] = useState(false);
  const [generatedVipLink, setGeneratedVipLink] = useState('');

  // Server-hosted APK Upload State
  const [apkMeta, setApkMeta] = useState<{
    exists: boolean;
    fileName: string;
    sizeBytes: number;
    uploadedAt: number;
    url: string;
  }>({ exists: false, fileName: '', sizeBytes: 0, uploadedAt: 0, url: '' });
  const [uploadingApk, setUploadingApk] = useState(false);
  const [apkUploadPct, setApkUploadPct] = useState(0);
  const [apkStatus, setApkStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Admin Official Announcements & User-to-Admin Inbox State
  const [adminAnnouncements, setAdminAnnouncements] = useState<
    Array<{ id: string; author: string; text: string; createdAt: number }>
  >([]);
  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [postingAnnouncement, setPostingAnnouncement] = useState(false);
  const [userInboxMessages, setUserInboxMessages] = useState<
    Array<{ id: string; author: string; authorId?: string; text: string; createdAt: number }>
  >([]);

  // Editable Private Admin Password Form State (never prefilled or stored in localStorage)
  const [curAdminPassInput, setCurAdminPassInput] = useState('');
  const [newAdminPassInput, setNewAdminPassInput] = useState('');
  const [confirmAdminPassInput, setConfirmAdminPassInput] = useState('');
  const [showChangePassFields, setShowChangePassFields] = useState(false);
  const [changingAdminPass, setChangingAdminPass] = useState(false);
  const [changePassStatus, setChangePassStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // AryaVidya Primary Stream Engine (stream.aryavidya.cc) State
  const [avStatus, setAvStatus] = useState<{
    origin: string;
    enabled: boolean;
    primaryActive: boolean;
    hasWarmSession: boolean;
    sessionExpiresAt: number;
    cachedStreams: number;
    circuitOpen: boolean;
    circuitFailures: number;
    lastLatencyMs: number | null;
    lastOkAt: number;
    lastError: string | null;
  } | null>(null);
  const [avToggling, setAvToggling] = useState(false);
  const [avTesting, setAvTesting] = useState(false);
  const [avClearing, setAvClearing] = useState(false);
  const [avFeedback, setAvFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // StudyRatna (s2-cdn.studyratna.cc) Fast Proxy Stream API & task-verify.php Bridge State
  const [srStatus, setSrStatus] = useState<{
    origin: string;
    verifyPageUrl: string;
    hasAccessCookie: boolean;
    hasWarmSession: boolean;
    accessExpiresAt: number;
    cachedStreams: number;
    lastError: string | null;
    proxy?: {
      cachedManifests: number;
      cachedSegments: number;
      prefetchHits: number;
    };
  } | null>(null);
  const [srStarting, setSrStarting] = useState(false);
  const [srPendingSessionId, setSrPendingSessionId] = useState('');
  const [srPendingVerifyUrl, setSrPendingVerifyUrl] = useState('');
  const [srRedeemInput, setSrRedeemInput] = useState('');
  const [srRedeeming, setSrRedeeming] = useState(false);
  const [srClearing, setSrClearing] = useState(false);
  const [srFeedback, setSrFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [srCopiedEndpoint, setSrCopiedEndpoint] = useState<string | null>(null);

  // PwRatna Primary Fast Stream API & Short-Link Key Bridge State
  const [prStatus, setPrStatus] = useState<{
    origin: string;
    keyGenerateUrl: string;
    connected: boolean;
    needsVerification: boolean;
    expiresAt: number;
    cachedStreams: number;
    lastError: string | null;
  } | null>(null);
  const [prStarting, setPrStarting] = useState(false);
  const [prPendingSessionId, setPrPendingSessionId] = useState('');
  const [prPendingVerifyUrl, setPrPendingVerifyUrl] = useState('');
  const [prRedeemInput, setPrRedeemInput] = useState('');
  const [prRedeeming, setPrRedeeming] = useState(false);
  const [prClearing, setPrClearing] = useState(false);
  const [prFeedback, setPrFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Study Ace Primary Stream Engine (1-Click OTP Login) State
  const [spStatus, setSpStatus] = useState<{
    connected: boolean;
    sessionExpired?: boolean;
    origin: string;
    userName: string | null;
    phoneMasked: string | null;
    cookieCount: number;
    savedAt: number;
    updatedAt: number;
    lastSuccessAt: number;
    cachedStreams: number;
    needsVerification: boolean;
    verifyUrl: string | null;
    lastError: string | null;
  } | null>(null);
  const [spOrigin, setSpOrigin] = useState<'https://streampw.studypanda.live' | 'https://physicswallah.studybeepro.in'>(
    'https://streampw.studypanda.live',
  );
  const [spPhone, setSpPhone] = useState('');
  const [spSmsType, setSpSmsType] = useState<'0' | '1'>('0');
  const [spOtp, setSpOtp] = useState('');
  const [spOtpSent, setSpOtpSent] = useState(false);
  const [spSendingOtp, setSpSendingOtp] = useState(false);
  const [spVerifyingOtp, setSpVerifyingOtp] = useState(false);
  const [spShowManualCookie, setSpShowManualCookie] = useState(false);
  const [spCookieInput, setSpCookieInput] = useState('');
  const [spConnectingCookie, setSpConnectingCookie] = useState(false);
  const [spTesting, setSpTesting] = useState(false);
  const [spClearing, setSpClearing] = useState(false);
  const [spVerifyUrlInput, setSpVerifyUrlInput] = useState('');
  const [spApplyingVerify, setSpApplyingVerify] = useState(false);
  const [spFeedback, setSpFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const prevPanelOpenRef = useRef(false);

  const handleChangeAdminPassword = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (changingAdminPass) return;
      const cur = curAdminPassInput.trim();
      const next = newAdminPassInput.trim();
      const confirm = confirmAdminPassInput.trim();
      if (!cur) {
        setChangePassStatus({ kind: 'err', text: 'Enter current admin password' });
        return;
      }
      if (next.length < 4 || next.length > 64) {
        setChangePassStatus({ kind: 'err', text: 'New password must be 4 to 64 characters' });
        return;
      }
      if (next !== confirm) {
        setChangePassStatus({ kind: 'err', text: 'New password and confirmation do not match' });
        return;
      }
      setChangingAdminPass(true);
      setChangePassStatus(null);
      hapticBounce();
      try {
        const resp = await fetch('/api/admin/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': verifiedPass || cur,
          },
          body: JSON.stringify({ currentPassword: cur, newPassword: next }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (!resp.ok || !json?.ok) {
          const msg = json?.error || 'Could not update password';
          setChangePassStatus({ kind: 'err', text: msg });
          onNotify('error', msg);
          return;
        }
        setVerifiedPass(next);
        setCurAdminPassInput('');
        setNewAdminPassInput('');
        setConfirmAdminPassInput('');
        setShowChangePassFields(false);
        hapticSuccess();
        setChangePassStatus({ kind: 'ok', text: 'Admin password updated securely' });
        onNotify('success', 'Admin password updated');
      } catch {
        setChangePassStatus({ kind: 'err', text: 'Network error while updating password' });
        onNotify('error', 'Network error');
      } finally {
        setChangingAdminPass(false);
      }
    },
    [changingAdminPass, confirmAdminPassInput, curAdminPassInput, newAdminPassInput, onNotify, verifiedPass],
  );

  const handlePostAdminAnnouncement = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const pass = verifiedPass.trim();
      const text = announcementDraft.trim();
      if (!pass || !text || postingAnnouncement) return;
      hapticTap();
      setPostingAnnouncement(true);
      try {
        const resp = await fetch('/api/admin/announcements', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({ text }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          messages?: Array<{ id: string; author: string; text: string; createdAt: number }>;
          error?: string;
        } | null;
        if (resp.ok && json?.ok && Array.isArray(json.messages)) {
          setAdminAnnouncements(json.messages);
          setAnnouncementDraft('');
          hapticSuccess();
          onNotify('success', 'Announcement published');
        } else {
          onNotify('error', json?.error || 'Could not post announcement');
        }
      } catch {
        onNotify('error', 'Network error while posting');
      } finally {
        setPostingAnnouncement(false);
      }
    },
    [announcementDraft, onNotify, postingAnnouncement, verifiedPass],
  );

  const handleDeleteAdminAnnouncement = useCallback(
    async (id: string) => {
      const pass = verifiedPass.trim();
      if (!pass) return;
      hapticTap();
      try {
        const resp = await fetch(`/api/admin/announcements/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { 'x-admin-pass': pass },
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          messages?: Array<{ id: string; author: string; text: string; createdAt: number }>;
        } | null;
        if (resp.ok && json?.ok && Array.isArray(json.messages)) {
          setAdminAnnouncements(json.messages);
          onNotify('success', 'Announcement removed');
        }
      } catch {
        onNotify('error', 'Failed to remove announcement');
      }
    },
    [onNotify, verifiedPass],
  );

  const handleDeleteUserInboxMessage = useCallback(
    async (id: string) => {
      const pass = verifiedPass.trim();
      if (!pass) return;
      hapticTap();
      try {
        const resp = await fetch(`/api/admin/messages/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { 'x-admin-pass': pass },
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          messages?: Array<{ id: string; author: string; authorId?: string; text: string; createdAt: number }>;
        } | null;
        if (resp.ok && json?.ok && Array.isArray(json.messages)) {
          setUserInboxMessages(json.messages);
          onNotify('success', 'Message deleted');
        }
      } catch {
        onNotify('error', 'Failed to delete message');
      }
    },
    [onNotify, verifiedPass],
  );

  const fetchAdminOverview = useCallback(
    async (passOverride?: string) => {
      const pass = (passOverride || verifiedPass).trim();
      if (!pass) return;
      setOverviewLoading(true);
      try {
        const resp = await fetch('/api/admin/overview', {
          headers: { 'x-admin-pass': pass },
        });
        const json = (await resp.json()) as {
          ok?: boolean;
          stats?: AdminOverviewStats;
          users?: AdminUserRow[];
          customKeys?: AdminCustomKeyRow[];
        };
        if (resp.ok && json.ok) {
          if (json.stats) setStats(json.stats);
          if (Array.isArray(json.users)) setAllUsers(json.users);
          if (Array.isArray(json.customKeys)) setCustomKeys(json.customKeys);
        }
        const apkResp = await fetch('/api/admin/apk-info', {
          headers: { 'x-admin-pass': pass },
        }).catch(() => null);
        if (apkResp && apkResp.ok) {
          const apkJson = (await apkResp.json().catch(() => null)) as {
            ok?: boolean;
            apk?: { exists: boolean; fileName: string; sizeBytes: number; uploadedAt: number; url: string };
          } | null;
          if (apkJson?.ok && apkJson.apk) {
            setApkMeta(apkJson.apk);
          }
        }
        const [annResp, inboxResp] = await Promise.all([
          fetch('/api/announcements').catch(() => null),
          fetch('/api/admin/messages', {
            headers: { 'x-admin-pass': pass },
          }).catch(() => null),
        ]);
        if (annResp && annResp.ok) {
          const annJson = (await annResp.json().catch(() => null)) as {
            ok?: boolean;
            messages?: Array<{ id: string; author: string; text: string; createdAt: number }>;
          } | null;
          if (annJson?.ok && Array.isArray(annJson.messages)) {
            setAdminAnnouncements(annJson.messages);
          }
        }
        if (inboxResp && inboxResp.ok) {
          const inboxJson = (await inboxResp.json().catch(() => null)) as {
            ok?: boolean;
            messages?: Array<{ id: string; author: string; authorId?: string; text: string; createdAt: number }>;
          } | null;
          if (inboxJson?.ok && Array.isArray(inboxJson.messages)) {
            setUserInboxMessages(inboxJson.messages);
          }
        }
        const avResp = await fetch('/api/admin/aryavidya/status', {
          headers: { 'x-admin-pass': verifiedPass.trim() },
        }).catch(() => null);
        if (avResp && avResp.ok) {
          const avJson = (await avResp.json().catch(() => null)) as {
            ok?: boolean;
            status?: {
              origin: string;
              enabled: boolean;
              primaryActive: boolean;
              hasWarmSession: boolean;
              sessionExpiresAt: number;
              cachedStreams: number;
              circuitOpen: boolean;
              circuitFailures: number;
              lastLatencyMs: number | null;
              lastOkAt: number;
              lastError: string | null;
            };
          } | null;
          if (avJson?.ok && avJson.status) {
            setAvStatus(avJson.status);
          }
        }
        const srResp = await fetch('/api/studyratna/status').catch(() => null);
        if (srResp && srResp.ok) {
          const srJson = (await srResp.json().catch(() => null)) as {
            ok?: boolean;
            origin?: string;
            verifyPageUrl?: string;
            hasAccessCookie?: boolean;
            hasWarmSession?: boolean;
            accessExpiresAt?: number;
            cachedStreams?: number;
            lastError?: string | null;
            proxy?: {
              cachedManifests: number;
              cachedSegments: number;
              prefetchHits: number;
            };
          } | null;
          if (srJson?.ok && srJson.origin) {
            setSrStatus({
              origin: srJson.origin,
              verifyPageUrl: srJson.verifyPageUrl || `${srJson.origin}/task-verify.php`,
              hasAccessCookie: Boolean(srJson.hasAccessCookie),
              hasWarmSession: Boolean(srJson.hasWarmSession),
              accessExpiresAt: Number(srJson.accessExpiresAt || 0),
              cachedStreams: Number(srJson.cachedStreams || 0),
              lastError: srJson.lastError ?? null,
              proxy: srJson.proxy,
            });
          }
        }
        const prResp = await fetch('/api/pwratna/status').catch(() => null);
        if (prResp && prResp.ok) {
          const prJson = (await prResp.json().catch(() => null)) as {
            ok?: boolean;
            origin?: string;
            keyGenerateUrl?: string;
            connected?: boolean;
            needsVerification?: boolean;
            expiresAt?: number;
            cachedStreams?: number;
            lastError?: string | null;
          } | null;
          if (prJson?.ok && prJson.origin) {
            setPrStatus({
              origin: prJson.origin,
              keyGenerateUrl: prJson.keyGenerateUrl || `${prJson.origin}/keygenerate`,
              connected: Boolean(prJson.connected),
              needsVerification: Boolean(prJson.needsVerification),
              expiresAt: Number(prJson.expiresAt || 0),
              cachedStreams: Number(prJson.cachedStreams || 0),
              lastError: prJson.lastError ?? null,
            });
          }
        }
        const spResp = await fetch('/api/studypanda/status').catch(() => null);
        if (spResp && spResp.ok) {
          const spJson = (await spResp.json().catch(() => null)) as {
            ok?: boolean;
            connected?: boolean;
            sessionExpired?: boolean;
            origin?: string;
            userName?: string | null;
            phoneMasked?: string | null;
            cookieCount?: number;
            savedAt?: number;
            updatedAt?: number;
            lastSuccessAt?: number;
            cachedStreams?: number;
            needsVerification?: boolean;
            verifyUrl?: string | null;
            lastError?: string | null;
          } | null;
          if (spJson?.ok) {
            const originVal =
              spJson.origin === 'https://physicswallah.studybeepro.in'
                ? 'https://physicswallah.studybeepro.in'
                : 'https://streampw.studypanda.live';
            setSpStatus({
              connected: Boolean(spJson.connected),
              sessionExpired: Boolean(spJson.sessionExpired),
              origin: originVal,
              userName: spJson.userName ?? null,
              phoneMasked: spJson.phoneMasked ?? null,
              cookieCount: Number(spJson.cookieCount || 0),
              savedAt: Number(spJson.savedAt || 0),
              updatedAt: Number(spJson.updatedAt || 0),
              lastSuccessAt: Number(spJson.lastSuccessAt || 0),
              cachedStreams: Number(spJson.cachedStreams || 0),
              needsVerification: Boolean(spJson.needsVerification),
              verifyUrl: spJson.verifyUrl ?? null,
              lastError: spJson.lastError ?? null,
            });
            if (spJson.connected) {
              setSpOrigin(originVal);
            }
          }
        }
      } catch {
        // silent fallback
      } finally {
        setOverviewLoading(false);
      }
    },
    [verifiedPass],
  );

  const handleToggleAryaVidya = useCallback(async () => {
    if (avToggling) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setAvToggling(true);
    setAvFeedback(null);
    try {
      const nextEnabled = !(avStatus?.enabled ?? true);
      const resp = await fetch('/api/admin/aryavidya/toggle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        status?: typeof avStatus;
        error?: string;
      } | null;
      if (!resp.ok || !json?.ok || !json.status) {
        setAvFeedback({ kind: 'err', text: json?.error || 'Could not update AryaVidya setting' });
        return;
      }
      setAvStatus(json.status);
      setAvFeedback({
        kind: 'ok',
        text: json.status.enabled
          ? 'AryaVidya set as Primary (#1) with 3s failover.'
          : 'AryaVidya paused. Backup stream engines are active.',
      });
      onNotify(
        'success',
        json.status.enabled ? 'AryaVidya set as Primary' : 'AryaVidya paused',
      );
    } catch {
      setAvFeedback({ kind: 'err', text: 'Network error updating AryaVidya' });
    } finally {
      setAvToggling(false);
    }
  }, [avStatus?.enabled, avToggling, onNotify, verifiedPass]);

  const handleTestAryaVidya = useCallback(async () => {
    if (avTesting) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setAvTesting(true);
    setAvFeedback(null);
    try {
      const resp = await fetch('/api/admin/aryavidya/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        result?: {
          ok: boolean;
          latencyMs: number;
          kind: string | null;
          host: string | null;
          error: string | null;
        };
        status?: typeof avStatus;
      } | null;
      if (json?.status) setAvStatus(json.status);
      if (json?.ok && json.result) {
        setAvFeedback({
          kind: 'ok',
          text: `Stream resolved in ${json.result.latencyMs}ms (${(json.result.kind || 'hls').toUpperCase()}${json.result.host ? ` · ${json.result.host}` : ''}).`,
        });
      } else {
        setAvFeedback({
          kind: 'err',
          text: json?.result?.error || 'Stream test failed — backups remain active.',
        });
      }
    } catch {
      setAvFeedback({ kind: 'err', text: 'Network error testing AryaVidya' });
    } finally {
      setAvTesting(false);
    }
  }, [avTesting, verifiedPass]);

  const handleClearAryaVidya = useCallback(async () => {
    if (avClearing) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setAvClearing(true);
    setAvFeedback(null);
    try {
      const resp = await fetch('/api/admin/aryavidya/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        status?: typeof avStatus;
      } | null;
      if (!resp.ok || !json?.ok) {
        setAvFeedback({ kind: 'err', text: 'Could not reset AryaVidya session' });
        return;
      }
      if (json.status) setAvStatus(json.status);
      setAvFeedback({ kind: 'ok', text: 'Session cookie and stream cache cleared.' });
    } catch {
      setAvFeedback({ kind: 'err', text: 'Network error resetting session' });
    } finally {
      setAvClearing(false);
    }
  }, [avClearing, verifiedPass]);

  const handleStartStudyRatnaVerify = useCallback(async () => {
    if (srStarting) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setSrStarting(true);
    setSrFeedback(null);
    try {
      const resp = await fetch('/api/admin/studyratna/verify/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        connected?: boolean;
        verifyUrl?: string;
        sessionId?: string;
        message?: string;
      } | null;
      if (!resp.ok || !json?.ok) {
        setSrFeedback({ kind: 'err', text: json?.message || 'Could not start verification' });
        return;
      }
      if (json.connected) {
        setSrPendingVerifyUrl('');
        setSrPendingSessionId('');
        setSrFeedback({ kind: 'ok', text: json.message || 'Primary Stream Engine verified automatically.' });
        void fetchAdminOverview();
        return;
      }
      setSrPendingSessionId(json.sessionId || '');
      setSrPendingVerifyUrl(json.verifyUrl || '');
      setSrFeedback({
        kind: 'ok',
        text: 'Step 1 ready. Open the generated verification link, complete verification, then paste the redirect URL or session token below.',
      });
    } catch {
      setSrFeedback({ kind: 'err', text: 'Network error starting stream key verification.' });
    } finally {
      setSrStarting(false);
    }
  }, [fetchAdminOverview, srStarting, verifiedPass]);

  const handleRedeemStudyRatna = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (srRedeeming) return;
      const pass = verifiedPass.trim();
      const input = srRedeemInput.trim();
      if (!pass || !input) {
        setSrFeedback({ kind: 'err', text: 'Paste the verification redirect URL or session token.' });
        return;
      }
      setSrRedeeming(true);
      setSrFeedback(null);
      try {
        const resp = await fetch('/api/admin/studyratna/verify/redeem', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({
            input,
            sessionId: srPendingSessionId || undefined,
          }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          connected?: boolean;
          error?: string;
        } | null;
        if (!resp.ok || !json?.ok) {
          setSrFeedback({ kind: 'err', text: json?.error || 'Could not verify token' });
          return;
        }
        setSrRedeemInput('');
        setSrPendingVerifyUrl('');
        setSrPendingSessionId('');
        setSrFeedback({
          kind: 'ok',
          text: 'Connected. All streams now route through Study Ace zero-buffer engine.',
        });
        onNotify('success', 'Primary Stream Engine connected');
        void fetchAdminOverview();
      } catch {
        setSrFeedback({ kind: 'err', text: 'Network error while verifying stream token.' });
      } finally {
        setSrRedeeming(false);
      }
    },
    [fetchAdminOverview, onNotify, srPendingSessionId, srRedeemInput, srRedeeming, verifiedPass],
  );

  const handleClearStudyRatna = useCallback(async () => {
    if (srClearing) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setSrClearing(true);
    setSrFeedback(null);
    try {
      const resp = await fetch('/api/admin/studyratna/verify/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      if (resp.ok) {
        setSrPendingVerifyUrl('');
        setSrPendingSessionId('');
        setSrFeedback({ kind: 'ok', text: 'Saved stream session cleared.' });
        void fetchAdminOverview();
      }
    } finally {
      setSrClearing(false);
    }
  }, [fetchAdminOverview, srClearing, verifiedPass]);

  const handleStartPwRatnaVerify = useCallback(async () => {
    if (prStarting) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setPrStarting(true);
    setPrFeedback(null);
    try {
      const resp = await fetch('/api/admin/pwratna/verify/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        verifyUrl?: string;
        sessionId?: string;
        message?: string;
      } | null;
      if (!resp.ok || !json?.ok || !json.verifyUrl) {
        setPrFeedback({ kind: 'err', text: json?.message || 'Could not start verification link.' });
        return;
      }
      setPrPendingSessionId(json.sessionId || '');
      setPrPendingVerifyUrl(json.verifyUrl);
      setPrFeedback({
        kind: 'ok',
        text: 'Open the short link, complete verification, and paste the keyloginsuccess?key=... destination URL below.',
      });
    } catch {
      setPrFeedback({ kind: 'err', text: 'Network error generating verification link.' });
    } finally {
      setPrStarting(false);
    }
  }, [prStarting, verifiedPass]);

  const handleRedeemPwRatna = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (prRedeeming) return;
      const pass = verifiedPass.trim();
      const input = prRedeemInput.trim();
      if (!pass || !input) {
        setPrFeedback({ kind: 'err', text: 'Paste the keyloginsuccess?key=... URL or session token.' });
        return;
      }
      setPrRedeeming(true);
      setPrFeedback(null);
      try {
        const resp = await fetch('/api/admin/pwratna/verify/redeem', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({
            input,
            sessionId: prPendingSessionId || undefined,
          }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (!resp.ok || !json?.ok) {
          setPrFeedback({ kind: 'err', text: json?.error || 'Could not verify destination URL.' });
          return;
        }
        setPrRedeemInput('');
        setPrPendingVerifyUrl('');
        setPrPendingSessionId('');
        setPrFeedback({
          kind: 'ok',
          text: 'Primary Stream Engine (PwRatna) connected for VOD & Live classes.',
        });
        onNotify('success', 'Primary Stream Engine (PwRatna) connected');
        void fetchAdminOverview();
      } catch {
        setPrFeedback({ kind: 'err', text: 'Network error verifying key.' });
      } finally {
        setPrRedeeming(false);
      }
    },
    [fetchAdminOverview, onNotify, prPendingSessionId, prRedeemInput, prRedeeming, verifiedPass],
  );

  const handleClearPwRatna = useCallback(async () => {
    if (prClearing) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setPrClearing(true);
    setPrFeedback(null);
    try {
      const resp = await fetch('/api/admin/pwratna/verify/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      if (resp.ok) {
        setPrPendingVerifyUrl('');
        setPrPendingSessionId('');
        setPrFeedback({ kind: 'ok', text: 'PwRatna primary stream key cleared.' });
        void fetchAdminOverview();
      }
    } finally {
      setPrClearing(false);
    }
  }, [fetchAdminOverview, prClearing, verifiedPass]);

  const handleSendStudyPandaOtp = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (spSendingOtp) return;
      const pass = verifiedPass.trim();
      const digits = spPhone.replace(/\D/g, '').slice(-10);
      if (!pass) return;
      if (!/^\d{10}$/.test(digits)) {
        setSpFeedback({ kind: 'err', text: 'Enter a valid 10-digit PW mobile number.' });
        return;
      }
      setSpSendingOtp(true);
      setSpFeedback(null);
      hapticTap();
      try {
        const resp = await fetch('/api/admin/studypanda/send-otp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({
            phoneNumber: digits,
            smsType: spSmsType,
            origin: spOrigin,
          }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
        } | null;
        if (!resp.ok || !json?.ok) {
          setSpFeedback({ kind: 'err', text: json?.message || 'Failed to send OTP.' });
          return;
        }
        setSpOtpSent(true);
        setSpOtp('');
        setSpFeedback({
          kind: 'ok',
          text:
            json.message ||
            `OTP sent via ${spSmsType === '1' ? 'WhatsApp' : 'SMS'} to +91 ${digits}. Enter the 6-digit OTP below.`,
        });
        onNotify('success', `OTP sent via ${spSmsType === '1' ? 'WhatsApp' : 'SMS'}`);
      } catch {
        setSpFeedback({ kind: 'err', text: 'Network error while requesting OTP.' });
      } finally {
        setSpSendingOtp(false);
      }
    },
    [onNotify, spOrigin, spPhone, spSendingOtp, spSmsType, verifiedPass],
  );

  const handleVerifyStudyPandaOtp = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (spVerifyingOtp) return;
      const pass = verifiedPass.trim();
      const digits = spPhone.replace(/\D/g, '').slice(-10);
      const code = spOtp.replace(/\D/g, '');
      if (!pass) return;
      if (!/^\d{10}$/.test(digits) || code.length < 4) {
        setSpFeedback({ kind: 'err', text: 'Enter the 10-digit mobile number and OTP code.' });
        return;
      }
      setSpVerifyingOtp(true);
      setSpFeedback(null);
      hapticBounce();
      try {
        const resp = await fetch('/api/admin/studypanda/verify-otp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({
            phoneNumber: digits,
            otp: code,
            origin: spOrigin,
          }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
          status?: typeof spStatus;
        } | null;
        if (!resp.ok || !json?.ok) {
          setSpFeedback({ kind: 'err', text: json?.message || 'OTP verification failed.' });
          return;
        }
        hapticSuccess();
        if (json.status) setSpStatus(json.status);
        setSpOtp('');
        setSpOtpSent(false);
        setSpFeedback({
          kind: 'ok',
          text: json.message || 'Connected! Study Ace Primary Stream Engine is now active.',
        });
        onNotify('success', 'Primary Stream Engine connected');
        void fetchAdminOverview();
      } catch {
        setSpFeedback({ kind: 'err', text: 'Network error while verifying OTP.' });
      } finally {
        setSpVerifyingOtp(false);
      }
    },
    [fetchAdminOverview, onNotify, spOrigin, spOtp, spPhone, spVerifyingOtp, verifiedPass],
  );

  const handleConnectStudyPandaCookie = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (spConnectingCookie) return;
      const pass = verifiedPass.trim();
      const cookie = spCookieInput.trim();
      if (!pass || !cookie) {
        setSpFeedback({ kind: 'err', text: 'Paste the full session Cookie header string.' });
        return;
      }
      setSpConnectingCookie(true);
      setSpFeedback(null);
      try {
        const resp = await fetch('/api/admin/studypanda/connect-cookie', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({ cookie, origin: spOrigin }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
        } | null;
        if (!resp.ok || !json?.ok) {
          setSpFeedback({ kind: 'err', text: json?.message || 'Cookie validation failed.' });
          return;
        }
        hapticSuccess();
        setSpCookieInput('');
        setSpShowManualCookie(false);
        setSpFeedback({
          kind: 'ok',
          text: json.message || 'Session cookies verified and activated as Primary Stream Engine.',
        });
        onNotify('success', 'Primary session cookies connected');
        void fetchAdminOverview();
      } catch {
        setSpFeedback({ kind: 'err', text: 'Network error while validating cookies.' });
      } finally {
        setSpConnectingCookie(false);
      }
    },
    [fetchAdminOverview, onNotify, spConnectingCookie, spCookieInput, spOrigin, verifiedPass],
  );

  const handleTestStudyPanda = useCallback(async () => {
    if (spTesting) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setSpTesting(true);
    setSpFeedback(null);
    try {
      const resp = await fetch('/api/admin/studypanda/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        kind?: string;
        hasClearKeys?: boolean;
        needsVerification?: boolean;
        message?: string;
      } | null;
      if (!resp.ok || !json?.ok) {
        setSpFeedback({
          kind: 'err',
          text: json?.needsVerification
            ? '24h batch access verification is required on this node. Complete verification using the link below, then tap Test Live Stream again.'
            : json?.message || 'Stream test failed. Re-login may be needed.',
        });
        void fetchAdminOverview();
        return;
      }
      hapticSuccess();
      setSpFeedback({
        kind: 'ok',
        text: `Live multi-quality stream ready (${(json.kind || 'HD').toUpperCase()}${json.hasClearKeys ? ' + DRM Keys' : ''}).`,
      });
      onNotify('success', 'Primary HD stream OK');
      void fetchAdminOverview();
    } catch {
      setSpFeedback({ kind: 'err', text: 'Network error during stream test.' });
    } finally {
      setSpTesting(false);
    }
  }, [fetchAdminOverview, onNotify, spTesting, verifiedPass]);

  const handleApplyStudyPandaVerify = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (spApplyingVerify) return;
      const pass = verifiedPass.trim();
      const verifyUrl = spVerifyUrlInput.trim();
      if (!pass) return;
      if (!verifyUrl || !verifyUrl.includes('/verify/')) {
        setSpFeedback({
          kind: 'err',
          text: 'Paste the full final /verify/... destination URL after completing verification.',
        });
        return;
      }
      setSpApplyingVerify(true);
      setSpFeedback(null);
      try {
        const resp = await fetch('/api/admin/studypanda/apply-verify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pass': pass,
          },
          body: JSON.stringify({ verifyUrl }),
        });
        const json = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
        } | null;
        if (!resp.ok || !json?.ok) {
          setSpFeedback({
            kind: 'err',
            text: json?.message || 'Could not apply verification link. Check that the link is fresh and unused.',
          });
          void fetchAdminOverview();
          return;
        }
        hapticSuccess();
        setSpVerifyUrlInput('');
        setSpFeedback({
          kind: 'ok',
          text: json.message || '24h verification applied! Live multi-quality streams are now active.',
        });
        onNotify('success', '24h verification applied');
        void fetchAdminOverview();
      } catch {
        setSpFeedback({ kind: 'err', text: 'Network error while applying verification link.' });
      } finally {
        setSpApplyingVerify(false);
      }
    },
    [fetchAdminOverview, onNotify, spApplyingVerify, spVerifyUrlInput, verifiedPass],
  );

  const handleClearStudyPanda = useCallback(async () => {
    if (spClearing) return;
    const pass = verifiedPass.trim();
    if (!pass) return;
    setSpClearing(true);
    setSpFeedback(null);
    try {
      const resp = await fetch('/api/admin/studypanda/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': pass,
        },
        body: JSON.stringify({}),
      });
      if (resp.ok) {
        setSpOtpSent(false);
        setSpOtp('');
        setSpFeedback({ kind: 'ok', text: 'Primary stream session disconnected. Backup engine remains active.' });
        void fetchAdminOverview();
      }
    } finally {
      setSpClearing(false);
    }
  }, [fetchAdminOverview, spClearing, verifiedPass]);

  useEffect(() => {
    const justOpened = panelOpen && !prevPanelOpenRef.current;
    prevPanelOpenRef.current = panelOpen;
    if (justOpened) {
      setDraft(siteConfig);
      setLogoStatus(null);
      setInlineBanner(null);
      setChangePassStatus(null);
      setCurAdminPassInput('');
      setNewAdminPassInput('');
      setConfirmAdminPassInput('');
      void fetchAdminOverview();
    }
  }, [panelOpen, siteConfig, fetchAdminOverview]);

  useEffect(() => {
    if (loginOpen) {
      setPasswordInput('');
      setLoginError('');
      setShowPassword(false);
    }
  }, [loginOpen]);

  const handleVerifySubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = passwordInput.trim();
    if (!cleaned) {
      setLoginError('Enter admin password');
      return;
    }
    setVerifying(true);
    setLoginError('');
    try {
      const resp = await fetch('/api/admin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: cleaned }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        config?: Partial<SiteConfig>;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        setLoginError(json.error || 'Incorrect password');
        hapticTap();
        return;
      }
      hapticSuccess();
      setVerifiedPass(cleaned);
      setActivePage('overview');
      onUnlockSuccess(normalizeSiteConfig(json.config), cleaned);
      void fetchAdminOverview(cleaned);
    } catch {
      setLoginError('Server verification failed. Please retry.');
    } finally {
      setVerifying(false);
    }
  };

  const handleSaveConfig = async (overrideDraft?: SiteConfig, isReset = false) => {
    const normalizedPayload = isReset
      ? { ...DEFAULT_SITE_CONFIG }
      : normalizeSiteConfig(overrideDraft || draft);

    setSaving(true);
    setInlineBanner(null);
    onNotify('loading', isReset ? 'Resetting defaults...' : 'Saving settings...');
    try {
      const resp = await fetch('/api/admin/site-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': verifiedPass,
        },
        body: JSON.stringify(
          isReset
            ? { password: verifiedPass, reset: true }
            : { password: verifiedPass, config: normalizedPayload },
        ),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        config?: Partial<SiteConfig>;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        const msg = json.error || 'Could not save settings';
        setInlineBanner({ kind: 'err', text: msg });
        onNotify('error', msg);
        return;
      }
      const next = normalizeSiteConfig(json.config);
      setDraft(next);
      onConfigUpdated(next);
      hapticSuccess();
      const okMsg = isReset ? 'Study Ace defaults restored' : 'All changes saved & live';
      setInlineBanner({ kind: 'ok', text: okMsg });
      setLogoStatus(null);
      onNotify('success', okMsg);
      void fetchAdminOverview();
    } catch {
      setInlineBanner({ kind: 'err', text: 'Network error while saving' });
      onNotify('error', 'Network error');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCustomKey = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedCode = newKeyCode.trim();
    if (!trimmedCode || creatingKey) return;
    hapticBounce();
    setCreatingKey(true);
    setInlineBanner(null);

    const parsedNum = Math.max(1, Math.floor(Number(newKeyValidityNum) || 24));
    const validityHours =
      newKeyValidityUnit === 'days' ? Math.min(8760, parsedNum * 24) : Math.min(8760, parsedNum);
    const maxUses = Math.max(0, Math.floor(Number(newKeyMaxUses) || 0));

    try {
      const resp = await fetch('/api/admin/custom-keys', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': verifiedPass,
        },
        body: JSON.stringify({
          code: trimmedCode,
          label: newKeyLabel.trim() || 'Custom Access Key',
          validityHours,
          maxUses,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        customKeys?: AdminCustomKeyRow[];
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        const msg = json.error || 'Could not create access key';
        setInlineBanner({ kind: 'err', text: msg });
        onNotify('error', msg);
        return;
      }
      if (Array.isArray(json.customKeys)) setCustomKeys(json.customKeys);
      setNewKeyCode('');
      setNewKeyLabel('');
      hapticSuccess();
      setInlineBanner({ kind: 'ok', text: `Access key "${trimmedCode}" created!` });
      onNotify('success', `Key "${trimmedCode}" live`);
      void fetchAdminOverview();
    } catch {
      onNotify('error', 'Failed to create key');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleDeleteCustomKey = async (id: string) => {
    hapticTap();
    try {
      const resp = await fetch(`/api/admin/custom-keys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'x-admin-pass': verifiedPass },
      });
      const json = (await resp.json()) as { ok?: boolean; customKeys?: AdminCustomKeyRow[] };
      if (resp.ok && json.ok && Array.isArray(json.customKeys)) {
        setCustomKeys(json.customKeys);
        hapticSuccess();
        onNotify('success', 'Access key removed');
        void fetchAdminOverview();
      }
    } catch {
      onNotify('error', 'Could not delete key');
    }
  };

  const handleGenerateVipKey = async () => {
    hapticTap();
    setGeneratingVip(true);
    try {
      const resp = await fetch('/api/admin/generate-vip-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pass': verifiedPass,
        },
        body: JSON.stringify({
          hours: draft.keyDurationHours || 24,
          origin: typeof window !== 'undefined' ? window.location.origin : '',
        }),
      });
      const json = (await resp.json()) as { ok?: boolean; vipUrl?: string; error?: string };
      if (!resp.ok || !json.ok || !json.vipUrl) {
        onNotify('error', json.error || 'Could not create VIP link');
        return;
      }
      setGeneratedVipLink(json.vipUrl);
      try {
        await navigator.clipboard.writeText(json.vipUrl);
        hapticSuccess();
        onNotify('success', 'VIP pass link copied');
      } catch {
        hapticSuccess();
        onNotify('success', 'VIP pass link generated');
      }
    } catch {
      onNotify('error', 'Failed to generate VIP link');
    } finally {
      setGeneratingVip(false);
    }
  };

  const handleLogoFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setLogoStatus({ kind: 'err', text: 'Select a valid image file (PNG, JPG, WebP)' });
      return;
    }

    setLogoStatus({ kind: 'ok', text: 'Optimizing logo...' });
    try {
      const { dataUrl, kb } = await compressImageToDataUrl(file);
      setDraft((prev) => ({ ...prev, logoUrl: dataUrl }));
      setLogoStatus({ kind: 'ok', text: `Logo ready (${kb} KB) — tap Save` });
      hapticSuccess();
    } catch (err) {
      setLogoStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to load image' });
    }
  };

  const handleApkFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.apk')) {
      setApkStatus({ kind: 'err', text: 'Please select a valid .apk file' });
      return;
    }
    if (file.size > 120 * 1024 * 1024) {
      setApkStatus({ kind: 'err', text: 'Max APK size is 120 MB' });
      return;
    }
    const pass = verifiedPass.trim();
    if (!pass) {
      setApkStatus({ kind: 'err', text: 'Admin session missing. Re-open panel.' });
      return;
    }

    setUploadingApk(true);
    setApkUploadPct(2);
    setApkStatus({ kind: 'ok', text: `Uploading ${file.name}...` });
    hapticBounce();

    try {
      const result = await new Promise<{
        ok?: boolean;
        apk?: { exists: boolean; fileName: string; sizeBytes: number; uploadedAt: number; url: string };
        config?: SiteConfig;
        error?: string;
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/admin/upload-apk', true);
        xhr.setRequestHeader('x-admin-pass', pass);
        xhr.setRequestHeader('x-file-name', file.name);
        xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            setApkUploadPct(Math.min(99, Math.max(3, Math.round((ev.loaded / ev.total) * 100))));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText) as {
              ok?: boolean;
              apk?: { exists: boolean; fileName: string; sizeBytes: number; uploadedAt: number; url: string };
              config?: SiteConfig;
              error?: string;
            };
            if (xhr.status >= 200 && xhr.status < 300 && parsed.ok) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
            }
          } catch {
            reject(new Error(`Upload failed (${xhr.status})`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error during APK upload'));
        xhr.send(file);
      });

      setApkUploadPct(100);
      if (result.apk) setApkMeta(result.apk);
      if (result.config) {
        const normalized = normalizeSiteConfig(result.config);
        setDraft(normalized);
        onConfigUpdated(normalized);
      }
      const mb = (file.size / (1024 * 1024)).toFixed(1);
      setApkStatus({ kind: 'ok', text: `APK uploaded (${mb} MB) & live now!` });
      hapticSuccess();
      onNotify('success', 'APK uploaded & enabled');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'APK upload failed';
      setApkStatus({ kind: 'err', text: msg });
      onNotify('error', msg);
    } finally {
      setUploadingApk(false);
    }
  };

  const handleRemoveUploadedApk = async () => {
    const pass = verifiedPass.trim();
    if (!pass) return;
    hapticTap();
    try {
      const resp = await fetch('/api/admin/upload-apk', {
        method: 'DELETE',
        headers: { 'x-admin-pass': pass },
      });
      const json = (await resp.json()) as { ok?: boolean; config?: SiteConfig; error?: string };
      if (!resp.ok || !json.ok) {
        onNotify('error', json.error || 'Could not remove APK');
        return;
      }
      setApkMeta({ exists: false, fileName: '', sizeBytes: 0, uploadedAt: 0, url: '' });
      if (json.config) {
        const normalized = normalizeSiteConfig(json.config);
        setDraft(normalized);
        onConfigUpdated(normalized);
      }
      setApkStatus({ kind: 'ok', text: 'Uploaded APK removed' });
      onNotify('success', 'APK removed');
    } catch {
      onNotify('error', 'Failed to remove APK');
    }
  };

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return allUsers.filter((u) => {
      if (userFilter === 'online' && !u.isOnline) return false;
      if (userFilter === 'active-key' && !u.hasActivePass) return false;
      if (!q) return true;
      return u.username.toLowerCase().includes(q) || u.rank.toLowerCase().includes(q);
    });
  }, [allUsers, userSearch, userFilter]);

  const previewChannelHref = normalizeChannelLink(draft.channelLink);

  const navTabs: Array<{ id: AdminPage; label: string; icon: typeof BarChart3; badge?: number }> = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'users', label: 'All Users', icon: Users, badge: stats.totalUsers },
    { id: 'keys', label: 'Access Keys', icon: KeyRound, badge: customKeys.length },
    { id: 'messages', label: 'Messages', icon: Megaphone, badge: userInboxMessages.length },
    { id: 'branding', label: 'Branding', icon: Globe },
    { id: 'controls', label: 'Controls', icon: Layers },
  ];

  return (
    <>
      {/* Admin Password Login Modal */}
      <AnimatePresence>
        {loginOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onCloseLogin}
            className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-black/75"
          >
            <motion.form
              onSubmit={handleVerifySubmit}
              initial={{ opacity: 0, scale: 0.92, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 28, mass: 0.65 }}
              style={{ willChange: 'transform, opacity' }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl hex-glass-popover p-5 shadow-2xl flex flex-col gap-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-[#0ea5e9] text-white flex items-center justify-center">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">
                      Admin Access
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Unlock {siteConfig.siteName} control center
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onCloseLogin}
                  aria-label="Close"
                  className="p-2 rounded-xl bg-slate-100/80 dark:bg-white/[0.06] text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoFocus
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    setLoginError('');
                  }}
                  placeholder="Enter admin password"
                  className="w-full pl-4 pr-11 py-3.5 rounded-2xl text-base bg-slate-100/80 dark:bg-white/[0.05] border border-slate-200/80 dark:border-white/[0.11] focus:border-[#0ea5e9] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>

              {loginError && <p className="text-xs font-bold text-rose-500 px-1">{loginError}</p>}

              <button
                type="submit"
                disabled={verifying}
                className="hex-btn-bounce w-full min-h-[46px] rounded-2xl text-sm font-extrabold text-white bg-[#0ea5e9] hover:bg-[#0284c7] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 transition-colors"
              >
                <ShieldCheck className="w-5 h-5" />
                <span>{verifying ? 'Unlocking...' : 'Unlock Admin Panel'}</span>
              </button>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Multi-Page Smooth Admin Panel */}
      <AnimatePresence>
        {panelOpen && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ type: 'spring', stiffness: 440, damping: 30, mass: 0.65 }}
            style={{ willChange: 'transform, opacity' }}
            className="fixed inset-0 z-[135] bg-[#edf4fb] dark:bg-[#050a14] text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden"
          >
            {/* Top Sticky Header */}
            <header className="sticky top-0 z-20 px-3 sm:px-5 pt-3 pb-3 flex flex-col gap-3 hex-glass-bar border-b border-slate-200/70 dark:border-white/[0.08] shrink-0">
              <div className="flex items-center justify-between gap-2 max-w-4xl w-full mx-auto">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      if (activePage !== 'overview') {
                        setActivePage('overview');
                      } else {
                        onClosePanel();
                      }
                    }}
                    aria-label="Back"
                    className="hex-btn-bounce w-10 h-10 rounded-xl bg-slate-100/80 dark:bg-white/[0.06] border border-slate-200/70 dark:border-white/[0.1] text-slate-800 dark:text-white flex items-center justify-center cursor-pointer shrink-0 transition-colors hover:bg-slate-200/70 dark:hover:bg-white/[0.1]"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <HexLogo size="sm" customSrc={draft.logoUrl} alt={draft.siteName} />
                  <div className="min-w-0">
                    <h1 className="font-display text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate leading-tight">
                      {draft.siteName} Admin
                    </h1>
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                      {activePage === 'overview'
                        ? 'Live Dashboard & Earnings'
                        : activePage === 'users'
                          ? `All Registered Users (${stats.totalUsers})`
                          : activePage === 'keys'
                            ? 'Custom Keys & Study Pass'
                            : activePage === 'branding'
                              ? 'Brand Identity & Links'
                              : 'App Switches & Broadcast'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      hapticTap();
                      void fetchAdminOverview();
                    }}
                    aria-label="Refresh analytics"
                    className="hex-btn-bounce w-10 h-10 rounded-xl bg-slate-100/80 dark:bg-white/[0.06] border border-slate-200/70 dark:border-white/[0.1] text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer transition-colors hover:bg-slate-200/70 dark:hover:bg-white/[0.1]"
                  >
                    <RefreshCw className={`w-4 h-4 ${overviewLoading ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveConfig()}
                    className="hex-btn-bounce inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs sm:text-sm font-extrabold text-white bg-[#0ea5e9] hover:bg-[#0284c7] cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving ? 'Saving...' : 'Save'}</span>
                  </button>
                </div>
              </div>

              {/* Clean Segmented Pill Navigation Bar */}
              <div className="max-w-4xl w-full mx-auto">
                <div className="inline-flex w-full sm:w-auto items-center gap-1 p-1 rounded-2xl bg-slate-200/75 dark:bg-[#141724] border border-slate-200 dark:border-white/[0.08] overflow-x-auto no-scrollbar">
                  {navTabs.map((tab) => {
                    const Icon = tab.icon;
                    const active = activePage === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          hapticTap();
                          setActivePage(tab.id);
                        }}
                        className={`relative shrink-0 px-3.5 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                          active
                            ? 'text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="adminNavPill"
                            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                            className="absolute inset-0 rounded-xl bg-[#0ea5e9]"
                          />
                        )}
                        <Icon className="relative z-10 w-3.5 h-3.5" />
                        <span className="relative z-10">{tab.label}</span>
                        {typeof tab.badge === 'number' && tab.badge > 0 && (
                          <span
                            className={`relative z-10 px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums ${
                              active
                                ? 'bg-white/20 text-white'
                                : 'bg-[#0ea5e9]/15 text-[#0ea5e9] dark:text-[#38bdf8]'
                            }`}
                          >
                            {tab.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </header>

            {/* Active Page Content */}
            <div className="relative z-10 flex-1 overflow-y-auto px-3 sm:px-5 py-4 pb-16">
              <div className="max-w-4xl mx-auto flex flex-col gap-4">
                {inlineBanner && (
                  <div
                    className={`flex items-center justify-between gap-3 px-4 py-3 rounded-2xl text-xs sm:text-sm font-bold ${
                      inlineBanner.kind === 'ok'
                        ? 'bg-emerald-500/14 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                        : 'bg-rose-500/14 text-rose-700 dark:text-rose-300 border border-rose-500/30'
                    }`}
                  >
                    <span>{inlineBanner.text}</span>
                    <button
                      type="button"
                      onClick={() => setInlineBanner(null)}
                      className="p-1 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                <AnimatePresence mode="wait">
                  {/* PAGE 1: OVERVIEW & LIVE ANALYTICS */}
                  {activePage === 'overview' && (
                    <motion.div
                      key="page-overview"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      className="flex flex-col gap-4"
                    >
                      {/* Primary Live Analytics Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setUserFilter('all');
                            setActivePage('users');
                          }}
                          className="hex-bouncy hex-glass-card text-left rounded-2xl p-4 flex flex-col gap-1.5 cursor-pointer"
                        >
                          <div className="flex items-center justify-between">
                            <span className="w-9 h-9 rounded-xl bg-[#0ea5e9]/15 text-[#0ea5e9] dark:text-[#38bdf8] flex items-center justify-center">
                              <Users className="w-4.5 h-4.5" />
                            </span>
                            <ArrowRight className="w-4 h-4 text-slate-400" />
                          </div>
                          <p className="text-2xl font-display font-extrabold text-slate-950 dark:text-white tabular-nums mt-1">
                            {stats.totalUsers}
                          </p>
                          <p className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400">
                            Total Users All-Time
                          </p>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setUserFilter('online');
                            setActivePage('users');
                          }}
                          className="hex-bouncy hex-glass-card text-left rounded-2xl p-4 flex flex-col gap-1.5 cursor-pointer"
                        >
                          <div className="flex items-center justify-between">
                            <span className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                              <Activity className="w-4.5 h-4.5" />
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px] font-extrabold">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              LIVE
                            </span>
                          </div>
                          <p className="text-2xl font-display font-extrabold text-slate-950 dark:text-white tabular-nums mt-1">
                            {stats.activeNowUsers}
                          </p>
                          <p className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400">
                            Active Now · {stats.activeTodayUsers} Today
                          </p>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticTap();
                            setActivePage('keys');
                          }}
                          className="hex-bouncy hex-glass-card text-left rounded-2xl p-4 flex flex-col gap-1.5 cursor-pointer"
                        >
                          <div className="flex items-center justify-between">
                            <span className="w-9 h-9 rounded-xl bg-[#0ea5e9]/15 text-[#0ea5e9] dark:text-[#38bdf8] flex items-center justify-center">
                              <KeyRound className="w-4.5 h-4.5" />
                            </span>
                            <span className="text-[10.5px] font-mono font-bold text-[#0ea5e9] dark:text-[#38bdf8]">
                              Total: {stats.totalKeysGenerated}
                            </span>
                          </div>
                          <p className="text-2xl font-display font-extrabold text-slate-950 dark:text-white tabular-nums mt-1">
                            {stats.keysGeneratedToday}
                          </p>
                          <p className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400">
                            Keys Generated Today
                          </p>
                        </button>

                        <div className="hex-glass-card rounded-2xl bg-gradient-to-br from-emerald-500/14 to-teal-500/6 border-emerald-500/25 p-4 flex flex-col gap-1">
                          <div className="flex items-center justify-between">
                            <span className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
                              <IndianRupee className="w-4.5 h-4.5" />
                            </span>
                            <span className="text-[10.5px] font-mono font-bold text-emerald-700 dark:text-emerald-300">
                              ${stats.approxEarningTodayUsd.toFixed(2)}
                            </span>
                          </div>
                          <p className="text-2xl font-display font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums mt-1">
                            ₹{stats.approxEarningTodayInr.toFixed(2)}
                          </p>
                          <p className="text-[11.5px] font-bold text-slate-600 dark:text-slate-300">
                            Approx Earning Today
                          </p>
                        </div>

                        <div className="hex-glass-card rounded-2xl bg-gradient-to-br from-[#0ea5e9]/18 to-sky-500/8 border-[#0ea5e9]/30 p-4 flex flex-col gap-1">
                          <div className="flex items-center justify-between">
                            <span className="w-9 h-9 rounded-xl bg-[#0ea5e9]/20 text-[#0ea5e9] dark:text-[#38bdf8] flex items-center justify-center">
                              <Sparkles className="w-4.5 h-4.5" />
                            </span>
                            <span className="text-[10.5px] font-mono font-bold text-[#0ea5e9] dark:text-[#38bdf8]">
                              ${stats.approxEarningTotalUsd.toFixed(2)}
                            </span>
                          </div>
                          <p className="text-2xl font-display font-extrabold text-[#0ea5e9] dark:text-[#38bdf8] tabular-nums mt-1">
                            ₹{stats.approxEarningTotalInr.toFixed(2)}
                          </p>
                          <p className="text-[11.5px] font-bold text-slate-600 dark:text-slate-300">
                            Approx Total Earning (CPM ₹{stats.cpmInr})
                          </p>
                        </div>

                        <div className="hex-glass-card rounded-2xl p-4 flex flex-col gap-1">
                          <div className="flex items-center justify-between">
                            <span className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                              <Video className="w-4.5 h-4.5" />
                            </span>
                            <span className="text-[10.5px] font-mono font-bold text-slate-500 dark:text-slate-400">
                              {stats.activeCustomKeys} Custom Keys
                            </span>
                          </div>
                          <p className="text-2xl font-display font-extrabold text-slate-950 dark:text-white tabular-nums mt-1">
                            {stats.totalLecturesWatched}
                          </p>
                          <p className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400">
                            Total Lectures Watched
                          </p>
                        </div>
                      </div>

                      {/* Quick Tap Page Jump Cards */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            hapticBounce();
                            setActivePage('users');
                          }}
                          className="hex-bouncy hex-glass-card flex items-center justify-between gap-3 p-4 rounded-2xl text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-11 h-11 rounded-2xl bg-[#0ea5e9]/18 border border-[#0ea5e9]/30 text-[#0ea5e9] dark:text-[#38bdf8] flex items-center justify-center shrink-0">
                              <Users className="w-5 h-5" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-extrabold text-slate-950 dark:text-white">
                                Open All Users Directory
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                View STUDYACEUSER IDs, XP, Ranks &amp; live status
                              </p>
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-[#0ea5e9] dark:text-[#38bdf8] shrink-0" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticBounce();
                            setActivePage('keys');
                          }}
                          className="hex-bouncy hex-glass-card flex items-center justify-between gap-3 p-4 rounded-2xl text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-11 h-11 rounded-2xl bg-emerald-500/18 border border-emerald-500/30 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
                              <KeyRound className="w-5 h-5" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-extrabold text-slate-950 dark:text-white">
                                Create Custom Access Key
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                Custom text key, validity &amp; YouTube video link
                              </p>
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-emerald-500 shrink-0" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticBounce();
                            setActivePage('branding');
                          }}
                          className="hex-bouncy hex-glass-card flex items-center justify-between gap-3 p-4 rounded-2xl text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-11 h-11 rounded-2xl bg-sky-500/18 border border-sky-500/30 text-sky-600 dark:text-sky-300 flex items-center justify-center shrink-0">
                              <Globe className="w-5 h-5" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-extrabold text-slate-950 dark:text-white">
                                Branding, Logo &amp; Telegram
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                Name, logo upload, accent theme &amp; app APK link
                              </p>
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-sky-500 shrink-0" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            hapticBounce();
                            setActivePage('controls');
                          }}
                          className="hex-bouncy hex-glass-card flex items-center justify-between gap-3 p-4 rounded-2xl text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-11 h-11 rounded-2xl bg-rose-500/18 border border-rose-500/30 text-rose-500 dark:text-rose-300 flex items-center justify-center shrink-0">
                              <Wrench className="w-5 h-5" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-extrabold text-slate-950 dark:text-white">
                                Maintenance &amp; Feature Controls
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                Broadcast banner, maintenance mode &amp; toggles
                              </p>
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-rose-500 shrink-0" />
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {/* PAGE 2: ALL USERS DIRECTORY (STUDYACEUSER...) */}
                  {activePage === 'users' && (
                    <motion.div
                      key="page-users"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      className="flex flex-col gap-3.5"
                    >
                      <div className="hex-glass-card rounded-2xl p-4 flex flex-col gap-3">
                        <div className="relative">
                          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={userSearch}
                            onChange={(e) => setUserSearch(e.target.value)}
                            placeholder="Search STUDYACEUSER... or rank"
                            className="w-full pl-10 pr-4 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {(
                            [
                              { id: 'all', label: `All (${allUsers.length})` },
                              { id: 'online', label: `Online Now (${stats.activeNowUsers})` },
                              {
                                id: 'active-key',
                                label: `Pass Active (${allUsers.filter((u) => u.hasActivePass).length})`,
                              },
                            ] as const
                          ).map((chip) => (
                            <button
                              key={chip.id}
                              type="button"
                              onClick={() => {
                                hapticTap();
                                setUserFilter(chip.id);
                              }}
                              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition-colors ${
                                userFilter === chip.id
                                  ? 'bg-[#0ea5e9] text-white'
                                  : 'bg-slate-100/80 dark:bg-[#141724] text-slate-600 dark:text-slate-300 border border-slate-200/70 dark:border-white/[0.08]'
                              }`}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {filteredUsers.length === 0 ? (
                        <div className="hex-glass-card rounded-2xl p-8 text-center">
                          <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                            No users match this filter yet.
                          </p>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2.5">
                          {filteredUsers.map((u) => (
                            <div
                              key={u.username}
                              className="hex-glass-card rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="relative w-11 h-11 rounded-2xl bg-[#0ea5e9]/18 border border-[#0ea5e9]/30 flex items-center justify-center text-[#0ea5e9] dark:text-[#38bdf8] font-display font-extrabold text-sm shrink-0">
                                  L{u.level}
                                  <span
                                    className={`absolute -top-1 -right-1 w-3 h-3 rounded-full border-2 border-white dark:border-[#090C12] ${
                                      u.isOnline ? 'bg-emerald-500' : 'bg-slate-400'
                                    }`}
                                  />
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <p className="font-mono text-[13.5px] font-extrabold text-slate-950 dark:text-white truncate">
                                      {u.username}
                                    </p>
                                    <span className="px-2 py-0.5 rounded-md bg-[#0ea5e9]/16 text-[#0ea5e9] dark:text-[#38bdf8] text-[10.5px] font-extrabold">
                                      {u.rank}
                                    </span>
                                    <span
                                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold ${
                                        u.hasActivePass
                                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                          : 'bg-slate-200/70 dark:bg-white/[0.07] text-slate-500 dark:text-slate-400'
                                      }`}
                                    >
                                      {u.hasActivePass ? 'Pass Active' : 'No Pass'}
                                    </span>
                                  </div>
                                  <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-slate-500 dark:text-slate-400 mt-1">
                                    <span className="inline-flex items-center gap-1 font-semibold text-[#0ea5e9] dark:text-[#38bdf8]">
                                      <Award className="w-3.5 h-3.5" />
                                      {u.xp} XP
                                    </span>
                                    <span className="inline-flex items-center gap-1">
                                      <Flame className="w-3.5 h-3.5 text-orange-500" />
                                      {u.dailyStreak}d streak
                                    </span>
                                    <span>{u.lecturesWatched} classes</span>
                                    <span>{u.keysGenerated} keys</span>
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center justify-between sm:justify-end gap-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3.5 h-3.5" />
                                  {u.isOnline ? 'Online now' : formatRelativeTime(u.lastSeenAt)}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </motion.div>
                  )}

                  {/* PAGE 3: CUSTOM ACCESS KEYS, YOUTUBE TUTORIAL & STUDY PASS SETTINGS */}
                  {activePage === 'keys' && (
                    <motion.div
                      key="page-keys"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      className="flex flex-col gap-4"
                    >
                      {/* Create Custom Access Key Card */}
                      <form
                        onSubmit={handleCreateCustomKey}
                        className="hex-glass-card rounded-2xl border-emerald-500/25 p-4 flex flex-col gap-3.5"
                      >
                        <div className="flex items-center gap-3">
                          <span className="w-10 h-10 rounded-2xl bg-emerald-500/18 border border-emerald-500/30 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
                            <Plus className="w-5 h-5" />
                          </span>
                          <div>
                            <h2 className="font-display text-base font-extrabold text-slate-950 dark:text-white">
                              Create Custom Access Key
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Type any custom key code &amp; choose validity (hours or days)
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Custom Access Key Code
                            </label>
                            <input
                              type="text"
                              value={newKeyCode}
                              onChange={(e) => setNewKeyCode(e.target.value)}
                              placeholder="e.g. STUDYACE-VIP-2026"
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-mono font-bold bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-emerald-400 text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Label (Optional)
                            </label>
                            <input
                              type="text"
                              value={newKeyLabel}
                              onChange={(e) => setNewKeyLabel(e.target.value)}
                              placeholder="e.g. 7 Days VIP Pass"
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-emerald-400 text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Validity Duration
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={365}
                              value={newKeyValidityNum}
                              onChange={(e) => setNewKeyValidityNum(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-bold bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-emerald-400 text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Unit
                            </label>
                            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/70 dark:border-white/[0.09] h-[42px]">
                              <button
                                type="button"
                                onClick={() => setNewKeyValidityUnit('hours')}
                                className={`rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${
                                  newKeyValidityUnit === 'hours'
                                    ? 'bg-emerald-500 text-white'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                Hours
                              </button>
                              <button
                                type="button"
                                onClick={() => setNewKeyValidityUnit('days')}
                                className={`rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${
                                  newKeyValidityUnit === 'days'
                                    ? 'bg-emerald-500 text-white'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                Days
                              </button>
                            </div>
                          </div>
                          <div className="col-span-2 sm:col-span-1 flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Max Uses (0 = Unlimited)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={100000}
                              value={newKeyMaxUses}
                              onChange={(e) => setNewKeyMaxUses(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-bold bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-emerald-400 text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={creatingKey || !newKeyCode.trim()}
                          className="hex-btn-bounce w-full h-11 rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-white text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55 transition-colors"
                        >
                          <Plus className="w-4 h-4" />
                          <span>{creatingKey ? 'Creating...' : 'Create Access Key'}</span>
                        </button>

                        {/* Existing Custom Keys List */}
                        {customKeys.length > 0 && (
                          <div className="pt-2 border-t border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-2">
                            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Active Custom Keys ({customKeys.length})
                            </p>
                            {customKeys.map((ck) => (
                              <div
                                key={ck.id}
                                className="flex items-center justify-between gap-2.5 p-3 rounded-xl bg-slate-100/70 dark:bg-white/[0.035] border border-slate-200/70 dark:border-white/[0.08]"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-mono text-sm font-extrabold text-emerald-700 dark:text-emerald-300">
                                      {ck.code}
                                    </span>
                                    <span className="px-2 py-0.5 rounded-md bg-[#0ea5e9]/16 text-[#0ea5e9] dark:text-[#38bdf8] text-[10.5px] font-bold">
                                      {formatValidityHours(ck.validityHours)}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    {ck.label} · Used {ck.usedCount}
                                    {ck.maxUses > 0 ? ` / ${ck.maxUses}` : ' (Unlimited)'}
                                  </p>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      hapticTap();
                                      try {
                                        await navigator.clipboard.writeText(ck.code);
                                        setCopiedKeyId(ck.id);
                                        onNotify('success', 'Key copied');
                                        setTimeout(() => setCopiedKeyId(null), 1500);
                                      } catch {
                                        // ignore
                                      }
                                    }}
                                    className="p-2 rounded-lg bg-slate-200/70 dark:bg-white/[0.08] text-slate-700 dark:text-slate-200 cursor-pointer"
                                    aria-label="Copy key"
                                  >
                                    {copiedKeyId === ck.id ? (
                                      <Check className="w-4 h-4 text-emerald-500" />
                                    ) : (
                                      <Copy className="w-4 h-4" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteCustomKey(ck.id)}
                                    className="p-2 rounded-lg bg-rose-500/14 text-rose-600 dark:text-rose-400 cursor-pointer"
                                    aria-label="Delete key"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </form>

                      {/* Study Pass & YouTube Tutorial Link Card */}
                      <section className="hex-glass-card rounded-2xl p-4 flex flex-col gap-3.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-10 h-10 rounded-2xl bg-[#0ea5e9]/18 border border-[#0ea5e9]/30 text-[#0ea5e9] dark:text-[#38bdf8] flex items-center justify-center shrink-0">
                              <KeyRound className="w-5 h-5" />
                            </span>
                            <div className="min-w-0">
                              <h2 className="font-display text-base font-extrabold text-slate-950 dark:text-white">
                                Study Pass &amp; Tutorial Video
                              </h2>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                Manage key gate, YouTube guide link &amp; CPM estimate
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              hapticBounce();
                              const nextCfg = { ...draft, keySystemEnabled: !draft.keySystemEnabled };
                              setDraft(nextCfg);
                              void handleSaveConfig(nextCfg);
                            }}
                            className={`px-3.5 py-2 rounded-xl text-xs font-extrabold uppercase cursor-pointer shrink-0 transition-colors ${
                              draft.keySystemEnabled
                                ? 'bg-emerald-500 text-white'
                                : 'bg-slate-200 dark:bg-white/[0.08] text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {draft.keySystemEnabled ? 'Gate ON' : 'Gate OFF'}
                          </button>
                        </div>

                        {/* YouTube Tutorial Link */}
                        <div className="flex flex-col gap-1.5">
                          <label className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            <YouTubeLogoSmall className="w-5 h-3.5" />
                            <span>YouTube Tutorial Video Link (Shown on User Key Screen)</span>
                          </label>
                          <input
                            type="url"
                            value={draft.keyTutorialUrl}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, keyTutorialUrl: e.target.value }))
                            }
                            placeholder="https://youtube.com/watch?v=... (Add your video link anytime)"
                            className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-red-500/25 focus:border-red-400 text-slate-900 dark:text-white focus:outline-none transition-colors"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Default Key Validity (Hours)
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={168}
                              value={draft.keyDurationHours}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  keyDurationHours: Math.max(1, Math.min(168, Number(e.target.value) || 24)),
                                }))
                              }
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-bold bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Est. CPM Rate (₹ per 1,000 Keys)
                            </label>
                            <input
                              type="number"
                              min={10}
                              max={10000}
                              value={draft.shortenerCpmInr || 420}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  shortenerCpmInr: Math.max(10, Number(e.target.value) || 420),
                                }))
                              }
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-bold bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Shortener API Endpoint (Private)
                            </label>
                            <input
                              type="text"
                              value={draft.shortenerApiUrl}
                              onChange={(e) =>
                                setDraft((prev) => ({ ...prev, shortenerApiUrl: e.target.value }))
                              }
                              placeholder="https://example.com/api"
                              className="w-full px-3.5 py-2.5 rounded-xl text-xs font-mono bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              API Token (Server Only)
                            </label>
                            <input
                              type="password"
                              value={draft.shortenerApiKey}
                              onChange={(e) =>
                                setDraft((prev) => ({ ...prev, shortenerApiKey: e.target.value }))
                              }
                              placeholder="Enter private shortener API token"
                              className="w-full px-3.5 py-2.5 rounded-xl text-xs font-mono bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            User Pass Banner Message
                          </label>
                          <input
                            type="text"
                            value={draft.keyBannerMessage}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, keyBannerMessage: e.target.value }))
                            }
                            className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                          />
                        </div>

                        {/* One-Tap VIP Instant Link */}
                        <div className="pt-2 border-t border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                              Instant VIP Unlock Link ({draft.keyDurationHours}h)
                            </span>
                            <button
                              type="button"
                              disabled={generatingVip}
                              onClick={() => void handleGenerateVipKey()}
                              className="hex-btn-bounce px-3.5 py-2 rounded-xl bg-[#0ea5e9] hover:bg-[#0284c7] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 transition-colors"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>{generatingVip ? 'Generating...' : 'Generate VIP Link'}</span>
                            </button>
                          </div>
                          {generatedVipLink && (
                            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-100/80 dark:bg-white/[0.04] border border-[#0ea5e9]/30">
                              <input
                                type="text"
                                readOnly
                                value={generatedVipLink}
                                className="flex-1 bg-transparent text-xs font-mono text-[#0ea5e9] dark:text-[#38bdf8] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  await navigator.clipboard.writeText(generatedVipLink).catch(() => {});
                                  onNotify('success', 'VIP link copied');
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-[#0ea5e9] text-white text-xs font-bold cursor-pointer"
                              >
                                Copy
                              </button>
                            </div>
                          )}
                        </div>
                      </section>
                    </motion.div>
                  )}

                  {/* PAGE 4: BRANDING, LOGO, TELEGRAM & APK LINK */}
                  {activePage === 'branding' && (
                    <motion.div
                      key="page-branding"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      className="flex flex-col gap-4"
                    >
                      <section className="hex-glass-card rounded-2xl p-4 flex flex-col gap-3.5">
                        <div className="flex items-center gap-3">
                          <span className="w-10 h-10 rounded-2xl bg-[#0ea5e9]/18 border border-[#0ea5e9]/30 text-[#0ea5e9] dark:text-[#38bdf8] flex items-center justify-center shrink-0">
                            <Globe className="w-5 h-5" />
                          </span>
                          <div>
                            <h2 className="font-display text-base font-extrabold text-slate-950 dark:text-white">
                              Website Name &amp; Logo
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Default: Study Ace with official Study Ace emblem
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Website Name
                            </label>
                            <input
                              type="text"
                              value={draft.siteName}
                              onChange={(e) => setDraft((prev) => ({ ...prev, siteName: e.target.value }))}
                              placeholder="Study Ace"
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-bold bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Tagline
                            </label>
                            <input
                              type="text"
                              value={draft.tagline}
                              onChange={(e) => setDraft((prev) => ({ ...prev, tagline: e.target.value }))}
                              placeholder="Learn Smarter"
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-3">
                          <HexLogo size="lg" shape="rounded" customSrc={draft.logoUrl} alt={draft.siteName} />
                          <div className="flex-1 min-w-0 flex flex-col gap-2">
                            <div className="relative">
                              <ImageIcon className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                              <input
                                type="text"
                                value={draft.logoUrl.startsWith('data:') ? '' : draft.logoUrl}
                                onChange={(e) =>
                                  setDraft((prev) => ({ ...prev, logoUrl: e.target.value }))
                                }
                                onBlur={() => {
                                  if (draft.logoUrl && !draft.logoUrl.startsWith('data:')) {
                                    setDraft((prev) => ({
                                      ...prev,
                                      logoUrl: normalizeLogoUrl(prev.logoUrl),
                                    }));
                                  }
                                }}
                                placeholder="/studyace-logo.png"
                                className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="hex-btn-bounce inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-[#0ea5e9]/15 text-[#0ea5e9] dark:text-[#38bdf8] border border-[#0ea5e9]/30 cursor-pointer">
                                <Upload className="w-3.5 h-3.5" />
                                <span>Upload Logo</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  onChange={handleLogoFileUpload}
                                  className="hidden"
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft((prev) => ({ ...prev, logoUrl: '/studyace-logo.png' }))
                                }
                                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100/80 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300 cursor-pointer"
                              >
                                Reset Study Ace Logo
                              </button>
                            </div>
                            {logoStatus && (
                              <p
                                className={`text-xs font-bold ${
                                  logoStatus.kind === 'ok' ? 'text-emerald-500' : 'text-rose-500'
                                }`}
                              >
                                {logoStatus.text}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Accent Color */}
                        <div className="flex flex-col gap-1.5 pt-1">
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            <Palette className="w-3.5 h-3.5" />
                            <span>Accent Theme</span>
                          </label>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {ACCENT_PRESETS.map((preset) => {
                              const active = draft.accentPreset === preset.id;
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  onClick={() =>
                                    setDraft((prev) => ({ ...prev, accentPreset: preset.id }))
                                  }
                                  className={`flex items-center gap-2 p-2.5 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                                    active
                                      ? 'bg-[#0ea5e9]/15 border-[#0ea5e9]/50 text-slate-900 dark:text-white'
                                      : 'bg-slate-100/80 dark:bg-white/[0.04] border-slate-200/70 dark:border-white/[0.08] text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  <span
                                    className={`w-5 h-5 rounded-lg bg-gradient-to-br ${preset.swatch} flex items-center justify-center text-white shrink-0`}
                                  >
                                    {active && <Check className="w-3 h-3 stroke-[3]" />}
                                  </span>
                                  <span>{preset.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </section>

                      {/* Telegram & App Download Link */}
                      <section className="hex-glass-card rounded-2xl p-4 flex flex-col gap-3.5">
                        <div className="flex items-center gap-3">
                          <span className="w-10 h-10 rounded-2xl bg-sky-500/18 border border-sky-500/30 text-sky-600 dark:text-sky-300 flex items-center justify-center shrink-0">
                            <Send className="w-5 h-5" />
                          </span>
                          <div>
                            <h2 className="font-display text-base font-extrabold text-slate-950 dark:text-white">
                              Telegram &amp; App Download Link
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Configure Telegram channel &amp; custom APK link
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Telegram URL
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={draft.channelLink}
                                onChange={(e) =>
                                  setDraft((prev) => ({ ...prev, channelLink: e.target.value }))
                                }
                                onBlur={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    channelLink: normalizeChannelLink(prev.channelLink),
                                  }))
                                }
                                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                              />
                              <a
                                href={previewChannelHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-3 py-2.5 rounded-xl bg-sky-500/14 text-sky-600 dark:text-sky-300 text-xs font-extrabold inline-flex items-center gap-1 shrink-0"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                Test
                              </a>
                            </div>
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Channel Handle
                            </label>
                            <input
                              type="text"
                              value={draft.channelHandle}
                              onChange={(e) =>
                                setDraft((prev) => ({ ...prev, channelHandle: e.target.value }))
                              }
                              className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>
                        </div>

                        {/* Direct APK File Upload + Custom APK Link */}
                        <div className="rounded-2xl bg-slate-100/70 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.08] p-3.5 flex flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                                <Smartphone className="w-4.5 h-4.5" />
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                                  Android APK Upload / Direct Link
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  Upload .apk file directly or paste an external APK URL
                                </p>
                              </div>
                            </div>

                            <label
                              className={`px-3.5 py-2 rounded-xl bg-[#0ea5e9] hover:bg-[#0284c7] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm cursor-pointer shrink-0 transition-colors ${
                                uploadingApk ? 'opacity-60 pointer-events-none' : ''
                              }`}
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>{uploadingApk ? `${apkUploadPct}%` : 'Upload .APK'}</span>
                              <input
                                type="file"
                                accept=".apk,application/vnd.android.package-archive"
                                onChange={(e) => void handleApkFileUpload(e)}
                                className="hidden"
                              />
                            </label>
                          </div>

                          {uploadingApk && (
                            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[#0ea5e9] transition-all duration-150"
                                style={{ width: `${Math.max(4, apkUploadPct)}%` }}
                              />
                            </div>
                          )}

                          {apkMeta.exists && (
                            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/12 border border-emerald-500/30 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <Download className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                <span className="font-bold text-emerald-800 dark:text-emerald-200 truncate">
                                  {apkMeta.fileName} ({(apkMeta.sizeBytes / (1024 * 1024)).toFixed(1)} MB)
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <a
                                  href={apkMeta.url}
                                  download={apkMeta.fileName}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold"
                                >
                                  Test
                                </a>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveUploadedApk()}
                                  className="p-1.5 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400 cursor-pointer"
                                  aria-label="Remove APK"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )}

                          {apkStatus && (
                            <p
                              className={`text-[11.5px] font-bold ${
                                apkStatus.kind === 'ok'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {apkStatus.text}
                            </p>
                          )}

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div className="flex flex-col gap-1">
                              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                APK Download URL
                              </label>
                              <input
                                type="text"
                                value={draft.downloadApkUrl}
                                onChange={(e) =>
                                  setDraft((prev) => ({ ...prev, downloadApkUrl: e.target.value }))
                                }
                                placeholder="https://... or /api/download/studyace.apk"
                                className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-white/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                              />
                            </div>
                            <div className="flex items-end">
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    downloadApkEnabled: !prev.downloadApkEnabled,
                                  }))
                                }
                                className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-white/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200">
                                  <Smartphone className="w-4 h-4 text-emerald-500" />
                                  Enable APK Link
                                </span>
                                <span
                                  className={`px-2.5 py-0.5 rounded-md text-[11px] font-extrabold ${
                                    draft.downloadApkEnabled
                                      ? 'bg-emerald-500 text-white'
                                      : 'bg-slate-300 dark:bg-white/10 text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  {draft.downloadApkEnabled ? 'ON' : 'OFF'}
                                </span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </section>
                    </motion.div>
                  )}

                  {/* PAGE 5: MAINTENANCE, BROADCAST & FEATURE SWITCHES */}
                  {activePage === 'controls' && (
                    <motion.div
                      key="page-controls"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      className="flex flex-col gap-4"
                    >
                      {/* AryaVidya #1 Primary Fast Stream Engine Card */}
                      <section className="bg-white dark:bg-[#0B0B0D] border border-slate-200 dark:border-[#26262C] rounded-[14px] p-4 flex flex-col gap-3.5 shadow-none">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-[10px] bg-sky-500/12 border border-sky-500/25 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                              <Activity className="w-4.5 h-4.5" />
                            </span>
                            <div className="min-w-0">
                              <h2 className="font-display text-[15px] font-extrabold text-slate-950 dark:text-white truncate">
                                AryaVidya Primary Stream Engine
                              </h2>
                              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 truncate">
                                stream.aryavidya.cc · Primary source with 3s hedged failover
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                            <span
                              className={
                                avStatus?.circuitOpen
                                  ? 'font-bold text-rose-600 dark:text-rose-400'
                                  : avStatus?.enabled
                                    ? 'font-bold text-emerald-600 dark:text-emerald-400'
                                    : 'font-bold text-amber-600 dark:text-amber-400'
                              }
                            >
                              {avStatus?.circuitOpen
                                ? 'Cooldown'
                                : avStatus?.enabled
                                  ? 'Primary Active'
                                  : 'Paused'}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-zinc-400 border-y border-slate-200/80 dark:border-[#1E1E24] py-2">
                          <span>Session: {avStatus?.hasWarmSession ? 'Warm' : 'Cold'}</span>
                          <span aria-hidden="true">·</span>
                          <span>Cached: {avStatus?.cachedStreams ?? 0}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Last latency:{' '}
                            {avStatus?.lastLatencyMs !== null && avStatus?.lastLatencyMs !== undefined
                              ? `${avStatus.lastLatencyMs}ms`
                              : '—'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleToggleAryaVidya()}
                            disabled={avToggling}
                            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[10px] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-50 ${
                              avStatus?.enabled
                                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-950 hover:opacity-90'
                                : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>
                              {avToggling
                                ? 'Updating...'
                                : avStatus?.enabled
                                  ? 'Pause Primary'
                                  : 'Set as Primary'}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleTestAryaVidya()}
                            disabled={avTesting}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[10px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-700 dark:text-zinc-200 hover:border-sky-500/50 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${avTesting ? 'animate-spin' : ''}`} />
                            <span>{avTesting ? 'Testing...' : 'Test Stream'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleClearAryaVidya()}
                            disabled={avClearing}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-[10px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-50"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{avClearing ? 'Clearing...' : 'Reset Session'}</span>
                          </button>
                        </div>

                        {(avFeedback || avStatus?.lastError) && (
                          <p
                            className={`text-xs ${
                              avFeedback?.kind === 'err' || (!avFeedback && avStatus?.lastError)
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            {avFeedback?.text || avStatus?.lastError}
                          </p>
                        )}
                      </section>

                      {/* Primary Fast Stream Engine Card (StudyRatna Fast API) */}
                      <section className="bg-white dark:bg-[#0B0B0D] border border-slate-200 dark:border-[#26262C] rounded-[14px] p-4 flex flex-col gap-3.5 shadow-none">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-[10px] bg-emerald-500/12 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                              <Video className="w-4.5 h-4.5" />
                            </span>
                            <div className="min-w-0">
                              <h2 className="font-display text-[15px] font-extrabold text-slate-950 dark:text-white truncate">
                                Study Ace Primary Stream Engine
                              </h2>
                              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 truncate">
                                Hyper-Fast Primary Stream API · Automatic Failover
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                            <span
                              className={
                                srStatus?.hasAccessCookie
                                  ? 'font-bold text-emerald-600 dark:text-emerald-400'
                                  : 'font-bold text-amber-600 dark:text-amber-400'
                              }
                            >
                              {srStatus?.hasAccessCookie ? 'Connected' : 'Verification Needed'}
                            </span>
                            {srStatus?.accessExpiresAt && srStatus.accessExpiresAt > Date.now() ? (
                              <span className="text-slate-400 dark:text-zinc-500">
                                · {Math.max(1, Math.round((srStatus.accessExpiresAt - Date.now()) / 3_600_000))}h left
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-zinc-400 border-y border-slate-200/80 dark:border-[#1E1E24] py-2">
                          <span>Streams cached: {srStatus?.cachedStreams ?? 0}</span>
                          <span aria-hidden="true">·</span>
                          <span>Manifests: {srStatus?.proxy?.cachedManifests ?? 0}</span>
                          <span aria-hidden="true">·</span>
                          <span>RAM prefetch hits: {srStatus?.proxy?.prefetchHits ?? 0}</span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleStartStudyRatnaVerify()}
                            disabled={srStarting}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[10px] bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>{srStarting ? 'Starting...' : 'Auto-Verify Stream Key'}</span>
                          </button>

                          {srStatus?.verifyPageUrl && (
                            <a
                              href={srStatus.verifyPageUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[10px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-700 dark:text-zinc-200 hover:border-emerald-500/50 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Open Verification Page</span>
                            </a>
                          )}

                          {srStatus?.hasAccessCookie && (
                            <button
                              type="button"
                              onClick={() => void handleClearStudyRatna()}
                              disabled={srClearing}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-[10px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>{srClearing ? 'Clearing...' : 'Reset Key'}</span>
                            </button>
                          )}
                        </div>

                        {srPendingVerifyUrl && (
                          <div className="p-2.5 rounded-[10px] bg-slate-100/80 dark:bg-[#071122] border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs text-slate-700 dark:text-zinc-300">
                              Session locked on server. Complete verification in Chrome, then paste the redirect URL below:
                            </span>
                            <a
                              href={srPendingVerifyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold whitespace-nowrap shrink-0 hover:bg-emerald-500 transition-colors"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Complete Verification</span>
                            </a>
                          </div>
                        )}

                        <form onSubmit={(e) => void handleRedeemStudyRatna(e)} className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            value={srRedeemInput}
                            onChange={(e) => setSrRedeemInput(e.target.value)}
                            placeholder="Paste verification redirect URL or session token"
                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-[10px] text-xs font-mono bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-emerald-500 text-slate-900 dark:text-white focus:outline-none transition-colors"
                          />
                          <button
                            type="submit"
                            disabled={srRedeeming || !srRedeemInput.trim()}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-[10px] bg-[#0ea5e9] hover:bg-[#0284c7] disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>{srRedeeming ? 'Verifying...' : 'Connect Key'}</span>
                          </button>
                        </form>

                        {srFeedback && (
                          <p
                            className={`text-xs font-semibold ${
                              srFeedback.kind === 'ok'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {srFeedback.text}
                          </p>
                        )}

                        <div className="pt-2 border-t border-slate-200/80 dark:border-[#1E1E24] flex flex-col gap-1.5">
                          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                            Stream API Endpoints
                          </span>
                          {(
                            [
                              { id: 'json', label: 'JSON API', path: '/api/stream/resolve?batch_id=BATCH_ID&video_id=VIDEO_ID' },
                              { id: 'play', label: 'Direct Stream', path: '/api/stream/play?batch_id=BATCH_ID&video_id=VIDEO_ID' },
                            ] as const
                          ).map((ep) => {
                            const full =
                              typeof window !== 'undefined' ? `${window.location.origin}${ep.path}` : ep.path;
                            return (
                              <div
                                key={ep.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-100/80 dark:bg-[#071122] border border-slate-200/70 dark:border-[#24242C]"
                              >
                                <span className="text-[11px] font-mono text-slate-700 dark:text-zinc-300 truncate">
                                  {ep.label}: {ep.path}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(full).catch(() => {});
                                    setSrCopiedEndpoint(ep.id);
                                    setTimeout(() => setSrCopiedEndpoint(null), 1600);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:text-emerald-500 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  {srCopiedEndpoint === ep.id ? (
                                    <Check className="w-3 h-3 text-emerald-500" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>{srCopiedEndpoint === ep.id ? 'Copied' : 'Copy'}</span>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </section>

                      {/* StudyPanda OTP Login Card */}
                      <section className="bg-white dark:bg-[#0B0B0D] border border-slate-200 dark:border-[#26262C] rounded-[14px] p-4 flex flex-col gap-3.5 shadow-none">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-[10px] bg-indigo-500/12 border border-indigo-500/25 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                              <ShieldCheck className="w-4.5 h-4.5" />
                            </span>
                            <div className="min-w-0">
                              <h2 className="font-display text-[15px] font-extrabold text-slate-950 dark:text-white truncate">
                                StudyPanda OTP Login
                              </h2>
                              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400 truncate">
                                {spStatus?.userName
                                  ? `${spStatus.userName.trim()} (${spStatus.phoneMasked || ''})`
                                  : 'Connect StudyPanda session via SMS or WhatsApp OTP'}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                            <span
                              className={
                                spStatus?.connected
                                  ? 'font-bold text-emerald-600 dark:text-emerald-400'
                                  : spStatus?.sessionExpired
                                    ? 'font-bold text-rose-600 dark:text-rose-400'
                                    : 'font-bold text-amber-600 dark:text-amber-400'
                              }
                            >
                              {spStatus?.connected
                                ? 'Connected'
                                : spStatus?.sessionExpired
                                  ? 'Session Expired'
                                  : 'Disconnected'}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-slate-500 dark:text-zinc-400 font-semibold">Origin:</span>
                          {(
                            [
                              { value: 'https://streampw.studypanda.live', label: 'StudyPanda' },
                              { value: 'https://physicswallah.studybeepro.in', label: 'StudyBeePro' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setSpOrigin(opt.value)}
                              className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                                spOrigin === opt.value
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-600 dark:text-zinc-300'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                          <span className="text-slate-400 dark:text-zinc-500 ml-auto font-mono tabular-nums">
                            Cookies: {spStatus?.cookieCount ?? 0}
                          </span>
                        </div>

                        <form onSubmit={(e) => void handleSendStudyPandaOtp(e)} className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="tel"
                            inputMode="numeric"
                            maxLength={10}
                            value={spPhone}
                            onChange={(e) => setSpPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                            placeholder="10-digit mobile number"
                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-[10px] text-xs font-mono bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-indigo-500 text-slate-900 dark:text-white focus:outline-none transition-colors"
                          />
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setSpSmsType('0')}
                              className={`px-2.5 py-2.5 rounded-[10px] text-xs font-semibold cursor-pointer transition-colors ${
                                spSmsType === '0'
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-600 dark:text-zinc-300'
                              }`}
                            >
                              SMS
                            </button>
                            <button
                              type="button"
                              onClick={() => setSpSmsType('1')}
                              className={`px-2.5 py-2.5 rounded-[10px] text-xs font-semibold cursor-pointer transition-colors ${
                                spSmsType === '1'
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-600 dark:text-zinc-300'
                              }`}
                            >
                              WhatsApp
                            </button>
                            <button
                              type="submit"
                              disabled={spSendingOtp || spPhone.replace(/\D/g, '').length < 10}
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-[10px] bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap cursor-pointer transition-colors"
                            >
                              <span>{spSendingOtp ? 'Sending...' : spOtpSent ? 'Resend OTP' : 'Send OTP'}</span>
                            </button>
                          </div>
                        </form>

                        {spOtpSent && (
                          <form onSubmit={(e) => void handleVerifyStudyPandaOtp(e)} className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={8}
                              value={spOtp}
                              onChange={(e) => setSpOtp(e.target.value.replace(/\D/g, '').slice(0, 8))}
                              placeholder="Enter OTP code"
                              className="flex-1 min-w-0 px-3.5 py-2.5 rounded-[10px] text-xs font-mono tracking-widest bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-emerald-500 text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                            <button
                              type="submit"
                              disabled={spVerifyingOtp || spOtp.replace(/\D/g, '').length < 4}
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-[10px] bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{spVerifyingOtp ? 'Verifying...' : 'Verify OTP'}</span>
                            </button>
                          </form>
                        )}

                        {(spStatus?.needsVerification || spStatus?.verifyUrl) && (
                          <div className="p-3 rounded-[10px] bg-amber-500/10 border border-amber-500/35 flex flex-col gap-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                                Complete 24h verification, then paste the final /verify/... URL below:
                              </span>
                              {spStatus?.verifyUrl && (
                                <a
                                  href={spStatus.verifyUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Complete 24h Verification</span>
                                </a>
                              )}
                            </div>
                            <form
                              onSubmit={(e) => void handleApplyStudyPandaVerify(e)}
                              className="flex flex-col sm:flex-row gap-2"
                            >
                              <input
                                type="text"
                                value={spVerifyUrlInput}
                                onChange={(e) => setSpVerifyUrlInput(e.target.value)}
                                placeholder="Paste final /verify/... destination URL"
                                className="flex-1 min-w-0 px-3.5 py-2 rounded-[10px] text-xs font-mono bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-amber-500 text-slate-900 dark:text-white focus:outline-none transition-colors"
                              />
                              <button
                                type="submit"
                                disabled={spApplyingVerify || !spVerifyUrlInput.trim()}
                                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-[10px] bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>{spApplyingVerify ? 'Applying...' : 'Apply Verify Link'}</span>
                              </button>
                            </form>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleTestStudyPanda()}
                            disabled={spTesting || !spStatus?.connected}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-700 dark:text-zinc-200 hover:border-indigo-500/50 disabled:opacity-50 text-xs font-semibold cursor-pointer transition-colors"
                          >
                            <span>{spTesting ? 'Testing...' : 'Test Session'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setSpShowManualCookie((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] text-slate-700 dark:text-zinc-200 text-xs font-semibold cursor-pointer transition-colors"
                          >
                            <span>{spShowManualCookie ? 'Hide Cookie Input' : 'Paste Cookie Manually'}</span>
                          </button>

                          {(spStatus?.connected || spStatus?.cookieCount) ? (
                            <button
                              type="button"
                              onClick={() => void handleClearStudyPanda()}
                              disabled={spClearing}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-semibold cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>{spClearing ? 'Clearing...' : 'Reset Session'}</span>
                            </button>
                          ) : null}
                        </div>

                        {spShowManualCookie && (
                          <form onSubmit={(e) => void handleConnectStudyPandaCookie(e)} className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              value={spCookieInput}
                              onChange={(e) => setSpCookieInput(e.target.value)}
                              placeholder="Paste StudyPanda session cookie header"
                              className="flex-1 min-w-0 px-3.5 py-2.5 rounded-[10px] text-xs font-mono bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-indigo-500 text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                            <button
                              type="submit"
                              disabled={spConnectingCookie || !spCookieInput.trim()}
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-[10px] bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                            >
                              <span>{spConnectingCookie ? 'Saving...' : 'Save Cookie'}</span>
                            </button>
                          </form>
                        )}

                        {spFeedback ? (
                          <p
                            className={`text-xs font-semibold ${
                              spFeedback.kind === 'ok'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {spFeedback.text}
                          </p>
                        ) : spStatus?.lastError ? (
                          <p className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                            {spStatus.lastError}
                          </p>
                        ) : null}
                      </section>

                      {/* Maintenance Card */}
                      <section className="hex-glass-card rounded-2xl border-rose-500/25 p-4 flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <span className="w-10 h-10 rounded-2xl bg-rose-500/18 border border-rose-500/30 text-rose-500 flex items-center justify-center shrink-0">
                              <Wrench className="w-5 h-5" />
                            </span>
                            <div>
                              <h2 className="font-display text-base font-extrabold text-slate-950 dark:text-white">
                                Maintenance Mode
                              </h2>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                Pause public access (4-tap profile stays active for admin)
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              hapticBounce();
                              const nextCfg = { ...draft, underMaintenance: !draft.underMaintenance };
                              setDraft(nextCfg);
                              void handleSaveConfig(nextCfg);
                            }}
                            className={`px-3.5 py-2 rounded-xl text-xs font-extrabold uppercase cursor-pointer transition-colors ${
                              draft.underMaintenance
                                ? 'bg-rose-500 text-white'
                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                            }`}
                          >
                            {draft.underMaintenance ? 'Maintenance ON' : 'Site Live'}
                          </button>
                        </div>

                        <input
                          type="text"
                          value={draft.maintenanceTitle}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, maintenanceTitle: e.target.value }))
                          }
                          placeholder="Maintenance Title"
                          className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                        />
                        <textarea
                          rows={2}
                          value={draft.maintenanceMessage}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, maintenanceMessage: e.target.value }))
                          }
                          placeholder="Maintenance Message"
                          className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none resize-none transition-colors"
                        />
                      </section>

                      {/* Broadcast & Notices */}
                      <section className="hex-glass-card rounded-2xl p-4 flex flex-col gap-3">
                        <div className="flex items-center gap-3">
                          <span className="w-10 h-10 rounded-2xl bg-teal-500/18 border border-teal-500/30 text-teal-500 flex items-center justify-center shrink-0">
                            <Megaphone className="w-5 h-5" />
                          </span>
                          <div>
                            <h2 className="font-display text-base font-extrabold text-slate-950 dark:text-white">
                              Top Banner &amp; Batch Notices
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Live alert banner across Study Hub
                            </p>
                          </div>
                        </div>
                        <input
                          type="text"
                          value={draft.announcementBanner}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, announcementBanner: e.target.value }))
                          }
                          placeholder="Top Announcement Banner (leave empty to hide)"
                          className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                        />
                        <textarea
                          rows={2}
                          value={draft.noticeText}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, noticeText: e.target.value }))
                          }
                          placeholder="Batch Notices text"
                          className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.1] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none resize-none transition-colors"
                        />
                      </section>

                      {/* Feature Switches + Reset */}
                      <section className="hex-glass-card rounded-2xl p-4 flex flex-col gap-3">
                        <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100/80 dark:bg-white/[0.045] border border-slate-200/70 dark:border-white/[0.08] gap-1">
                          <button
                            type="button"
                            onClick={() => setDraft((prev) => ({ ...prev, defaultLanding: 'my-batches' }))}
                            className={`py-2 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                              draft.defaultLanding === 'my-batches'
                                ? 'bg-[#0ea5e9] text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            Study Hub Default
                          </button>
                          <button
                            type="button"
                            onClick={() => setDraft((prev) => ({ ...prev, defaultLanding: 'batches' }))}
                            className={`py-2 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                              draft.defaultLanding === 'batches'
                                ? 'bg-[#0ea5e9] text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            <Layers className="w-3.5 h-3.5" />
                            Batches Default
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(
                            [
                              { key: 'allowDownloads', label: 'Offline Downloads', icon: Download },
                              { key: 'enableNotes', label: 'Notes & DPPs', icon: FileText },
                              { key: 'enableTimelineSlides', label: 'Timeline Slides', icon: PanelRight },
                              { key: 'enableHistory', label: 'Watch History', icon: History },
                              { key: 'enableInstallPrompt', label: 'Install App Prompt', icon: Smartphone },
                            ] as const
                          ).map((sw) => {
                            const Icon = sw.icon;
                            const val = Boolean(draft[sw.key]);
                            return (
                              <button
                                key={sw.key}
                                type="button"
                                onClick={() => {
                                  hapticTap();
                                  setDraft((prev) => ({ ...prev, [sw.key]: !prev[sw.key] }));
                                }}
                                className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-100/70 dark:bg-white/[0.035] border border-slate-200/70 dark:border-white/[0.08] cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200">
                                  <Icon className="w-4 h-4 text-[#0ea5e9] dark:text-[#38bdf8]" />
                                  {sw.label}
                                </span>
                                <span
                                  className={`px-2.5 py-0.5 rounded-md text-[10.5px] font-extrabold ${
                                    val ? 'bg-emerald-500 text-white' : 'bg-rose-500 text-white'
                                  }`}
                                >
                                  {val ? 'ON' : 'OFF'}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="pt-2 border-t border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between gap-2">
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            Restore default Study Ace branding &amp; settings
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleSaveConfig(undefined, true)}
                            className="hex-btn-bounce inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500/14 text-rose-600 dark:text-rose-400 border border-rose-500/25 text-xs font-extrabold cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Reset Defaults</span>
                          </button>
                        </div>
                      </section>

                      {/* Private Admin Password Change (Salted Hash Stored Server-Side Only) */}
                      <section className="bg-white dark:bg-[#0B0B0D] border border-slate-200 dark:border-[#26262C] rounded-[14px] p-4 flex flex-col gap-3 shadow-none">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <span className="w-9 h-9 rounded-[10px] bg-[#071122] border border-[#2C2C34] text-[#38bdf8] flex items-center justify-center shrink-0">
                              <Lock className="w-4.5 h-4.5" />
                            </span>
                            <div>
                              <h2 className="font-display text-[15px] font-extrabold text-slate-950 dark:text-white">
                                Admin Panel Password
                              </h2>
                              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400">
                                Stored privately as an encrypted hash on the server — never visible to users
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowChangePassFields((v) => !v)}
                            className="w-8 h-8 rounded-[8px] bg-slate-100 dark:bg-[#17171B] border border-slate-200 dark:border-[#2A2A32] text-slate-600 dark:text-zinc-300 flex items-center justify-center cursor-pointer"
                            aria-label={showChangePassFields ? 'Hide password fields' : 'Show password fields'}
                          >
                            {showChangePassFields ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>

                        <form onSubmit={(e) => void handleChangeAdminPassword(e)} className="flex flex-col gap-2.5">
                          <input
                            type={showChangePassFields ? 'text' : 'password'}
                            value={curAdminPassInput}
                            onChange={(e) => setCurAdminPassInput(e.target.value)}
                            autoComplete="current-password"
                            placeholder="Current Admin Password"
                            className="w-full px-3.5 py-2.5 rounded-[10px] text-[13.5px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                          />
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <input
                              type={showChangePassFields ? 'text' : 'password'}
                              value={newAdminPassInput}
                              onChange={(e) => setNewAdminPassInput(e.target.value)}
                              autoComplete="new-password"
                              placeholder="New Password (min 4 chars)"
                              className="w-full px-3.5 py-2.5 rounded-[10px] text-[13.5px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                            <input
                              type={showChangePassFields ? 'text' : 'password'}
                              value={confirmAdminPassInput}
                              onChange={(e) => setConfirmAdminPassInput(e.target.value)}
                              autoComplete="new-password"
                              placeholder="Confirm New Password"
                              className="w-full px-3.5 py-2.5 rounded-[10px] text-[13.5px] bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-[#0ea5e9] text-slate-900 dark:text-white focus:outline-none transition-colors"
                            />
                          </div>

                          {changePassStatus && (
                            <p
                              className={`text-xs font-bold ${
                                changePassStatus.kind === 'ok' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {changePassStatus.text}
                            </p>
                          )}

                          <button
                            type="submit"
                            disabled={changingAdminPass}
                            className="self-start inline-flex items-center gap-2 px-4 py-2.5 rounded-[10px] bg-[#0ea5e9] hover:bg-[#0284c7] disabled:opacity-50 text-white text-xs font-bold cursor-pointer transition-colors"
                          >
                            <ShieldCheck className="w-4 h-4" />
                            <span>{changingAdminPass ? 'Updating...' : 'Update Admin Password'}</span>
                          </button>
                        </form>
                      </section>
                    </motion.div>
                  )}

                  {activePage === 'messages' && (
                    <motion.div
                      key="page_messages"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.16 }}
                      className="flex flex-col gap-4"
                    >
                      {/* Post Official Announcement */}
                      <section className="bg-white dark:bg-[#0B0B0D] border border-slate-200 dark:border-[#26262C] rounded-[14px] p-4 flex flex-col gap-3 shadow-none">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <span className="w-9 h-9 rounded-[10px] bg-[#071122] border border-[#2C2C34] text-[#38bdf8] flex items-center justify-center shrink-0">
                              <Megaphone className="w-4.5 h-4.5" />
                            </span>
                            <div>
                              <h2 className="font-display text-[15px] font-extrabold text-slate-950 dark:text-white">
                                Official Announcements
                              </h2>
                              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400">
                                Messages posted here appear for all students in Announcements
                              </p>
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded-[6px] bg-[#071122] border border-[#26262C] text-[11px] font-mono font-bold text-zinc-300">
                            {adminAnnouncements.length}
                          </span>
                        </div>

                        <form onSubmit={handlePostAdminAnnouncement} className="flex flex-col gap-2.5">
                          <textarea
                            rows={3}
                            maxLength={800}
                            value={announcementDraft}
                            onChange={(e) => setAnnouncementDraft(e.target.value)}
                            placeholder="Write an official announcement for students..."
                            className="w-full px-3.5 py-2.5 rounded-[10px] text-sm bg-slate-100 dark:bg-[#071122] border border-slate-200 dark:border-[#2A2A32] focus:border-[#0ea5e9] text-slate-900 dark:text-white placeholder:text-zinc-500 focus:outline-none resize-none"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono text-zinc-500">
                              {announcementDraft.length}/800
                            </span>
                            <button
                              type="submit"
                              disabled={postingAnnouncement || !announcementDraft.trim()}
                              className="h-9 px-4 rounded-[9px] bg-[#0ea5e9] hover:bg-[#0284c7] disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>{postingAnnouncement ? 'Posting...' : 'Post Announcement'}</span>
                            </button>
                          </div>
                        </form>

                        {adminAnnouncements.length > 0 && (
                          <div className="flex flex-col gap-2 pt-2 border-t border-slate-200 dark:border-[#202026]">
                            {adminAnnouncements.map((item) => (
                              <div
                                key={item.id}
                                className="rounded-[10px] bg-slate-100/80 dark:bg-[#071122] border border-slate-200 dark:border-[#26262C] p-3 flex items-start justify-between gap-3"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 text-[11px] text-zinc-500 mb-1">
                                    <span className="font-bold text-[#38bdf8]">{item.author}</span>
                                    <span>·</span>
                                    <span>{formatRelativeTime(item.createdAt)}</span>
                                  </div>
                                  <p className="text-[13px] text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                                    {item.text}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteAdminAnnouncement(item.id)}
                                  aria-label="Delete announcement"
                                  className="w-8 h-8 rounded-[8px] bg-[#1C1C22] hover:bg-rose-500/20 border border-[#2C2C34] text-zinc-400 hover:text-rose-400 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>

                      {/* User Messages Inbox (Sent via "Send Message to Admin") */}
                      <section className="bg-white dark:bg-[#0B0B0D] border border-slate-200 dark:border-[#26262C] rounded-[14px] p-4 flex flex-col gap-3 shadow-none">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <span className="w-9 h-9 rounded-[10px] bg-[#071122] border border-[#2C2C34] text-emerald-400 flex items-center justify-center shrink-0">
                              <Inbox className="w-4.5 h-4.5" />
                            </span>
                            <div>
                              <h2 className="font-display text-[15px] font-extrabold text-slate-950 dark:text-white">
                                User Messages Inbox
                              </h2>
                              <p className="text-[11.5px] text-slate-500 dark:text-zinc-400">
                                Messages sent directly by users from Announcements
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              hapticTap();
                              void fetchAdminOverview();
                            }}
                            className="h-8 px-2.5 rounded-[8px] bg-[#071122] hover:bg-[#1E1E24] border border-[#2A2A32] text-zinc-300 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${overviewLoading ? 'animate-spin' : ''}`} />
                            <span>Refresh</span>
                          </button>
                        </div>

                        {userInboxMessages.length === 0 ? (
                          <div className="py-8 text-center rounded-[10px] bg-[#071122] border border-[#24242B]">
                            <p className="text-xs font-semibold text-zinc-500">
                              No messages from users yet.
                            </p>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-2">
                            {userInboxMessages.map((msg) => (
                              <div
                                key={msg.id}
                                className="rounded-[10px] bg-slate-100/80 dark:bg-[#071122] border border-slate-200 dark:border-[#26262C] p-3 flex items-start justify-between gap-3"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] mb-1">
                                    <span className="font-bold text-slate-900 dark:text-white">
                                      {msg.author}
                                    </span>
                                    {msg.authorId && (
                                      <span className="px-1.5 py-0.5 rounded bg-[#0B0B0D] border border-[#26262C] font-mono text-[10px] text-zinc-400">
                                        {msg.authorId}
                                      </span>
                                    )}
                                    <span className="text-zinc-500">· {formatRelativeTime(msg.createdAt)}</span>
                                  </div>
                                  <p className="text-[13px] text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                                    {msg.text}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteUserInboxMessage(msg.id)}
                                  aria-label="Delete user message"
                                  className="w-8 h-8 rounded-[8px] bg-[#1C1C22] hover:bg-rose-500/20 border border-[#2C2C34] text-zinc-400 hover:text-rose-400 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
