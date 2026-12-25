export type AccentPreset = 'indigo' | 'cyan' | 'purple' | 'emerald';
export type DefaultLanding = 'my-batches' | 'batches';

export interface SiteConfig {
  siteName: string;
  tagline: string;
  logoUrl: string;
  accentPreset: AccentPreset;
  channelLink: string;
  channelHandle: string;
  communityEnabled: boolean;
  communityButtonLabel: string;
  communityShowNew: boolean;
  underMaintenance: boolean;
  maintenanceTitle: string;
  maintenanceMessage: string;
  noticeText: string;
  announcementBanner: string;
  defaultLanding: DefaultLanding;
  allowDownloads: boolean;
  enableNotes: boolean;
  enableTimelineSlides: boolean;
  enableHistory: boolean;
  enableInstallPrompt: boolean;
  downloadApkEnabled: boolean;
  downloadApkUrl: string;
  keySystemEnabled: boolean;
  keyDurationHours: number;
  shortenerApiUrl: string;
  shortenerApiKey: string;
  keyTutorialUrl: string;
  keyBannerMessage: string;
  shortenerCpmInr: number;
  customVideoApiUrl: string;
  customVideoApiKey: string;
}

export const SITE_CONFIG_STORAGE_KEY = 'hexstudy_site_config_v2';

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  siteName: 'Study Ace',
  tagline: 'Learn Smarter',
  logoUrl: '/studyace-logo.png',
  accentPreset: 'cyan',
  channelLink: 'https://t.me/+s_328SutElUwOWI1',
  channelHandle: 'Study Ace',
  communityEnabled: false,
  communityButtonLabel: 'Open Telegram',
  communityShowNew: false,
  underMaintenance: false,
  maintenanceTitle: 'Under Maintenance',
  maintenanceMessage: 'We are upgrading servers & lectures for a faster experience. Check back soon!',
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
  shortenerApiUrl: '',
  shortenerApiKey: '',
  keyTutorialUrl: '',
  keyBannerMessage: 'Generate a free 24-hour study pass to unlock all HD classes & PDF notes.',
  shortenerCpmInr: 420,
  customVideoApiUrl: '',
  customVideoApiKey: '',
};

export function normalizeChannelLink(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SITE_CONFIG.channelLink;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_SITE_CONFIG.channelLink;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.slice(0, 350);
  if (trimmed.startsWith('@')) {
    return `https://t.me/${trimmed.slice(1).replace(/^\/+/, '')}`.slice(0, 350);
  }
  if (/^(?:t\.me|telegram\.me|youtube\.com|youtu\.be|instagram\.com|whatsapp\.com|wa\.me)\//i.test(trimmed)) {
    return `https://${trimmed}`.slice(0, 350);
  }
  if (trimmed.includes('.')) {
    return `https://${trimmed}`.slice(0, 350);
  }
  return `https://t.me/${trimmed.replace(/^\/+/, '')}`.slice(0, 350);
}

export function normalizeLogoUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SITE_CONFIG.logoUrl;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_SITE_CONFIG.logoUrl;
  if (/^https?:\/\/ibb\.co\/VWsfYRnQ\/?$/i.test(trimmed)) return '/studyace-logo.png';
  if (trimmed.startsWith('data:image/')) return trimmed.slice(0, 500000);
  if (/^https?:\/\//i.test(trimmed)) return trimmed.slice(0, 1000);
  if (trimmed.startsWith('/')) return trimmed.slice(0, 1000);
  return `https://${trimmed}`.slice(0, 1000);
}

export function normalizeApkUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/download/')) return trimmed.slice(0, 500);
  if (/^https?:\/\//i.test(trimmed)) return trimmed.slice(0, 500);
  return `https://${trimmed}`.slice(0, 500);
}

export function normalizeSiteConfig(raw: Partial<SiteConfig> | null | undefined): SiteConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SITE_CONFIG };
  const preset: AccentPreset =
    raw.accentPreset === 'indigo' ||
    raw.accentPreset === 'purple' ||
    raw.accentPreset === 'emerald'
      ? raw.accentPreset
      : 'cyan';
  const landing: DefaultLanding =
    raw.defaultLanding === 'batches' ? 'batches' : 'my-batches';
  const parsedHours = Number(raw.keyDurationHours);
  const keyDurationHours =
    Number.isFinite(parsedHours) && parsedHours >= 1 && parsedHours <= 720
      ? Math.round(parsedHours)
      : DEFAULT_SITE_CONFIG.keyDurationHours;
  const parsedCpm = Number(raw.shortenerCpmInr);
  const shortenerCpmInr =
    Number.isFinite(parsedCpm) && parsedCpm >= 10 && parsedCpm <= 10000
      ? Math.round(parsedCpm)
      : DEFAULT_SITE_CONFIG.shortenerCpmInr;

  return {
    siteName:
      typeof raw.siteName === 'string' && raw.siteName.trim()
        ? raw.siteName.trim().slice(0, 60)
        : DEFAULT_SITE_CONFIG.siteName,
    tagline:
      typeof raw.tagline === 'string' && raw.tagline.trim()
        ? raw.tagline.trim().slice(0, 80)
        : DEFAULT_SITE_CONFIG.tagline,
    logoUrl: normalizeLogoUrl(raw.logoUrl),
    accentPreset: preset,
    channelLink: normalizeChannelLink(raw.channelLink),
    channelHandle:
      typeof raw.channelHandle === 'string' && raw.channelHandle.trim()
        ? raw.channelHandle.trim().slice(0, 60)
        : DEFAULT_SITE_CONFIG.channelHandle,
    communityEnabled:
      typeof raw.communityEnabled === 'boolean'
        ? raw.communityEnabled
        : DEFAULT_SITE_CONFIG.communityEnabled,
    communityButtonLabel:
      typeof raw.communityButtonLabel === 'string' && raw.communityButtonLabel.trim()
        ? raw.communityButtonLabel.trim().slice(0, 40)
        : DEFAULT_SITE_CONFIG.communityButtonLabel,
    communityShowNew:
      typeof raw.communityShowNew === 'boolean'
        ? raw.communityShowNew
        : DEFAULT_SITE_CONFIG.communityShowNew,
    underMaintenance:
      typeof raw.underMaintenance === 'boolean'
        ? raw.underMaintenance
        : DEFAULT_SITE_CONFIG.underMaintenance,
    maintenanceTitle:
      typeof raw.maintenanceTitle === 'string' && raw.maintenanceTitle.trim()
        ? raw.maintenanceTitle.trim().slice(0, 120)
        : DEFAULT_SITE_CONFIG.maintenanceTitle,
    maintenanceMessage:
      typeof raw.maintenanceMessage === 'string' && raw.maintenanceMessage.trim()
        ? raw.maintenanceMessage.trim().slice(0, 500)
        : DEFAULT_SITE_CONFIG.maintenanceMessage,
    noticeText:
      typeof raw.noticeText === 'string' && raw.noticeText.trim()
        ? raw.noticeText.trim().slice(0, 600)
        : DEFAULT_SITE_CONFIG.noticeText,
    announcementBanner:
      typeof raw.announcementBanner === 'string' ? raw.announcementBanner.trim().slice(0, 240) : '',
    defaultLanding: landing,
    allowDownloads:
      typeof raw.allowDownloads === 'boolean'
        ? raw.allowDownloads
        : DEFAULT_SITE_CONFIG.allowDownloads,
    enableNotes:
      typeof raw.enableNotes === 'boolean'
        ? raw.enableNotes
        : DEFAULT_SITE_CONFIG.enableNotes,
    enableTimelineSlides:
      typeof raw.enableTimelineSlides === 'boolean'
        ? raw.enableTimelineSlides
        : DEFAULT_SITE_CONFIG.enableTimelineSlides,
    enableHistory:
      typeof raw.enableHistory === 'boolean'
        ? raw.enableHistory
        : DEFAULT_SITE_CONFIG.enableHistory,
    enableInstallPrompt:
      typeof raw.enableInstallPrompt === 'boolean'
        ? raw.enableInstallPrompt
        : DEFAULT_SITE_CONFIG.enableInstallPrompt,
    downloadApkEnabled:
      typeof raw.downloadApkEnabled === 'boolean'
        ? raw.downloadApkEnabled
        : DEFAULT_SITE_CONFIG.downloadApkEnabled,
    downloadApkUrl: normalizeApkUrl(raw.downloadApkUrl),
    keySystemEnabled:
      typeof raw.keySystemEnabled === 'boolean'
        ? raw.keySystemEnabled
        : DEFAULT_SITE_CONFIG.keySystemEnabled,
    keyDurationHours,
    shortenerApiUrl:
      typeof raw.shortenerApiUrl === 'string' ? raw.shortenerApiUrl.trim().slice(0, 500) : '',
    shortenerApiKey:
      typeof raw.shortenerApiKey === 'string' ? raw.shortenerApiKey.trim().slice(0, 160) : '',
    keyTutorialUrl: normalizeApkUrl(raw.keyTutorialUrl),
    keyBannerMessage:
      typeof raw.keyBannerMessage === 'string' && raw.keyBannerMessage.trim()
        ? raw.keyBannerMessage.trim().slice(0, 220)
        : DEFAULT_SITE_CONFIG.keyBannerMessage,
    shortenerCpmInr,
    customVideoApiUrl:
      typeof raw.customVideoApiUrl === 'string' ? raw.customVideoApiUrl.trim().slice(0, 500) : '',
    customVideoApiKey:
      typeof raw.customVideoApiKey === 'string' ? raw.customVideoApiKey.trim().slice(0, 260) : '',
  };
}

export function loadCachedSiteConfig(): SiteConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_SITE_CONFIG };
  try {
    const raw = window.localStorage.getItem(SITE_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SITE_CONFIG };
    return normalizeSiteConfig(JSON.parse(raw) as Partial<SiteConfig>);
  } catch {
    return { ...DEFAULT_SITE_CONFIG };
  }
}

export function saveCachedSiteConfig(cfg: SiteConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SITE_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
}
