import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { Express, Request, Response } from 'express';

const gzipAsync = promisify(zlib.gzip);

const VSTEST_ORIGIN = 'https://vstest.ai.studio';
const VSTEST_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,160}$/;
const SAFE_QIDX_RE = /^\d{1,5}$/;
const SAFE_LANG_RE = /^[A-Za-z0-9_-]{1,24}$/;

const BOOTSTRAP_FRESH_MS = 2 * 60 * 1000;
const BOOTSTRAP_DISK_FILE = path.join(process.cwd(), 'data', 'vstests-bootstrap-cache.json');
const PAPER_DISK_DIR = path.join(process.cwd(), 'data', 'vstests-papers');
const PAPER_CACHE_VERSION = 'v4-sa-theme';

let brandProvider: () => { siteName: string; channelLink: string } = () => ({
  siteName: 'STUDY ACE',
  channelLink: 'https://t.me/studyace',
});

export function setVsTestsBrandProvider(
  provider: () => { siteName: string; channelLink: string },
): void {
  brandProvider = provider;
}

export interface VsTestFolder {
  id: string;
  name: string;
  description: string;
  subject: string;
  parentId: string | null;
  order: number;
  attachmentPdfId: string | null;
  attachmentPdfName: string | null;
  driveFolderId: string | null;
  createdAt: number;
  updatedAt: number;
  lastTestUploadedAt: number;
  directTestCount: number;
  totalTestCount: number;
}

export interface VsTestItem {
  id: string;
  title: string;
  subTitle: string;
  subject: string;
  chapter: string;
  difficulty: string;
  folderId: string | null;
  folderName: string;
  totalQuestions: number;
  durationMinutes: number;
  maxMarks: number;
  correctMarks: number;
  negativeMarks: number;
  isPdfOnly: boolean;
  hasPlayablePaper: boolean;
  isPinned: boolean;
  pinnedAt: number;
  attachmentPdfId: string | null;
  attachmentPdfName: string | null;
  hasSyllabusPdf: boolean;
  driveFileId: string | null;
  driveFileName: string | null;
  driveFileSize: number;
  playCount: number;
  openCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface VsTestPdfDoc {
  pdfId: string;
  name: string;
  folderId: string | null;
  folderName: string;
  subject: string;
  testCount: number;
  source: 'folder' | 'test' | 'global';
  testId?: string;
}

export interface VsTestsBootstrapPayload {
  version: number;
  syncedAt: number;
  totalTests: number;
  totalFolders: number;
  totalPdfs: number;
  folders: VsTestFolder[];
  tests: VsTestItem[];
  pdfs: VsTestPdfDoc[];
}

interface RawBootstrapResponse {
  version?: number;
  globalAttachmentPdf?: { id?: string; pdfId?: string; name?: string } | null;
  folders?: Array<Record<string, unknown>>;
  tests?: Array<Record<string, unknown>>;
  deletedTestIds?: string[];
  deletedFolderIds?: string[];
}

let bootstrapCache: {
  payload: VsTestsBootstrapPayload;
  jsonBuf: Buffer;
  gzipBuf: Buffer | null;
  fetchedAt: number;
} | null = null;
let bootstrapInflight: Promise<VsTestsBootstrapPayload> | null = null;

// Small RAM cache for recently opened test metadata JSON
const testDetailCache = new Map<string, { data: unknown; expiresAt: number }>();
const TEST_DETAIL_TTL_MS = 10 * 60 * 1000;
const TEST_DETAIL_MAX_ITEMS = 60;

// Fast RAM + Disk cache for transformed CBT papers (20 papers in RAM + persistent disk cache)
interface CachedPaperEntry {
  rawBuf: Buffer;
  gzipBuf: Buffer;
  expiresAt: number;
}
const paperHtmlCache = new Map<string, CachedPaperEntry>();
const paperHtmlInflight = new Map<string, Promise<CachedPaperEntry>>();
const PAPER_HTML_TTL_MS = 60 * 60 * 1000;
const PAPER_HTML_MAX_ITEMS = 20;

function sanitizeDownloadFilename(rawName: string, fallbackExt: string): string {
  const cleaned = String(rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const base = cleaned || `StudyAce_Test${fallbackExt}`;
  if (fallbackExt && !base.toLowerCase().endsWith(fallbackExt.toLowerCase())) {
    return `${base}${fallbackExt}`;
  }
  return base;
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildStudyAcePaperThemeHead(siteName: string): string {
  const safeBrand = escapeHtmlText(siteName || 'STUDY ACE');
  return `<script>
(function(){
  try {
    var qs = new URLSearchParams(location.search);
    var t = qs.get('theme') === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-sa-theme', t);
    if (qs.get('invert') === '1') document.documentElement.setAttribute('data-sa-invert', '1');
  } catch(e) {
    document.documentElement.setAttribute('data-sa-theme', 'dark');
  }
  window.addEventListener('message', function(ev) {
    if (!ev || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'studyace-theme') {
      document.documentElement.setAttribute('data-sa-theme', ev.data.theme === 'light' ? 'light' : 'dark');
    } else if (ev.data.type === 'studyace-paper-invert') {
      if (ev.data.invert) document.documentElement.setAttribute('data-sa-invert', '1');
      else document.documentElement.removeAttribute('data-sa-invert');
    }
  });
})();
</script>
<style id="studyace-cbt-theme">
/* Hide all foreign VS badges & watermarks */
.kit-brand, .opt-hdr-tg { display: none !important; }
.vs-wm { opacity: 0.45 !important; }

/* Shared Study Ace Typography & Smooth Transitions */
html, body {
  font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Devanagari", sans-serif !important;
  -webkit-font-smoothing: antialiased;
}
.timer-pill, .q-counter-badge, .ans-count, .q-num-pill, .kpi-val, .p-btn {
  font-variant-numeric: tabular-nums !important;
}

/* ================================================================ */
/* STUDY ACE DARK THEME (Obsidian Black + Warm Gold #F5BA45)        */
/* ================================================================ */
html[data-sa-theme="dark"] {
  color-scheme: dark;
  --ink-main: #f8fafc !important;
  --ink-secondary: #cbd5e1 !important;
  --ink-muted: #94a3b8 !important;
  --ice-primary: #f5ba45 !important;
  --ice-primary-dark: #e5a324 !important;
  --ok: #29d389 !important;
  --ok-bg: rgba(16, 185, 129, 0.16) !important;
  --ok-border: rgba(41, 211, 137, 0.45) !important;
  --bad: #fb7185 !important;
  --bad-bg: rgba(244, 63, 94, 0.15) !important;
  --bad-border: rgba(251, 113, 133, 0.45) !important;
  --warn: #f5ba45 !important;
  --warn-bg: rgba(245, 186, 69, 0.14) !important;
  --warn-border: rgba(245, 186, 69, 0.45) !important;
  --tray-glass-bg: linear-gradient(180deg, #0c0c10 0%, #060608 100%) !important;
  --bar-glass-bg: rgba(7, 7, 10, 0.94) !important;
  --glass-border: 1px solid rgba(255, 255, 255, 0.085) !important;
  --glass-shadow: 0 18px 38px -10px rgba(0, 0, 0, 0.88), inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
  --btn-glass-bg: linear-gradient(180deg, #1a1b22 0%, #0e0f14 100%) !important;
  --btn-glass-shadow: 0 8px 18px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.12) !important;
}

html[data-sa-theme="dark"] body {
  background:
    radial-gradient(ellipse 85% 320px at 50% 0%, rgba(245, 186, 69, 0.07) 0%, transparent 72%),
    #000000 !important;
  color: #f8fafc !important;
}

html[data-sa-theme="dark"] .topbar {
  background: rgba(6, 6, 9, 0.94) !important;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08) !important;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.72) !important;
  backdrop-filter: blur(16px) !important;
}

html[data-sa-theme="dark"] .test-title {
  color: #ffffff !important;
}
html[data-sa-theme="dark"] .test-subtitle {
  color: #a1a1aa !important;
}
html[data-sa-theme="dark"] .topic-chip {
  background: rgba(245, 186, 69, 0.14) !important;
  color: #f5ba45 !important;
  border: 1px solid rgba(245, 186, 69, 0.28) !important;
}

html[data-sa-theme="dark"] .timer-pill,
html[data-sa-theme="dark"] .palette-btn,
html[data-sa-theme="dark"] .syllabus-btn,
html[data-sa-theme="dark"] .top-analysis-btn,
html[data-sa-theme="dark"] .tg-link {
  background: linear-gradient(180deg, #1b1c22 0%, #0d0e12 100%) !important;
  color: #f5ba45 !important;
  border: 1px solid rgba(255, 255, 255, 0.1) !important;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.14) !important;
}

html[data-sa-theme="dark"] .mode-switch,
html[data-sa-theme="dark"] .lang-switch {
  background: #040406 !important;
  border: 1px solid rgba(255, 255, 255, 0.08) !important;
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.85) !important;
}
html[data-sa-theme="dark"] .mode-btn,
html[data-sa-theme="dark"] .lang-btn {
  color: #a1a1aa !important;
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
}
html[data-sa-theme="dark"] .mode-btn.active,
html[data-sa-theme="dark"] .lang-btn.active,
html[data-sa-theme="dark"] .mode-btn.practice-active {
  background: linear-gradient(180deg, #f9c963 0%, #e5a324 100%) !important;
  color: #050507 !important;
  font-weight: 800 !important;
  box-shadow: 0 6px 16px rgba(245, 186, 69, 0.3) !important;
}

html[data-sa-theme="dark"] .progress-track {
  background: rgba(255, 255, 255, 0.08) !important;
}
html[data-sa-theme="dark"] .progress-fill {
  background: linear-gradient(90deg, #e5a324 0%, #f5ba45 100%) !important;
}
html[data-sa-theme="dark"] .q-counter-badge,
html[data-sa-theme="dark"] .ans-count {
  color: #e4e4e7 !important;
}

html[data-sa-theme="dark"] .q-card,
html[data-sa-theme="dark"] .sol-tray,
html[data-sa-theme="dark"] .options-section,
html[data-sa-theme="dark"] .opt-tray,
html[data-sa-theme="dark"] .drawer-panel,
html[data-sa-theme="dark"] .modal-card,
html[data-sa-theme="dark"] .syl-modal-card,
html[data-sa-theme="dark"] .kpi-card,
html[data-sa-theme="dark"] .subj-card,
html[data-sa-theme="dark"] .rev-item,
html[data-sa-theme="dark"] .dash-section,
html[data-sa-theme="dark"] .thank-card,
html[data-sa-theme="dark"] .key-card,
html[data-sa-theme="dark"] .concepts-box,
html[data-sa-theme="dark"] .hand-result {
  background: linear-gradient(180deg, #0c0c10 0%, #060608 100%) !important;
  border: 1px solid rgba(255, 255, 255, 0.085) !important;
  color: #f8fafc !important;
  box-shadow: 0 18px 40px -10px rgba(0, 0, 0, 0.9), inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
}

html[data-sa-theme="dark"] .q-num-pill {
  background: rgba(245, 186, 69, 0.16) !important;
  color: #f5ba45 !important;
  border: 1px solid rgba(245, 186, 69, 0.34) !important;
}
html[data-sa-theme="dark"] .q-subject-tag {
  background: rgba(255, 255, 255, 0.06) !important;
  color: #e2e8f0 !important;
  border: 1px solid rgba(255, 255, 255, 0.1) !important;
}

/* Keep scanned question diagrams crisp white for 100% readability unless night-invert is toggled */
html[data-sa-theme="dark"] .q-img-stage,
html[data-sa-theme="dark"] .q-img-frame,
html[data-sa-theme="dark"] .rev-img-wrap,
html[data-sa-theme="dark"] .rev-sol-card {
  background: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.12) !important;
  border-radius: 14px !important;
}

html[data-sa-invert="1"] .q-img-frame img,
html[data-sa-invert="1"] .q-img-el,
html[data-sa-invert="1"] .rev-img-wrap img,
html[data-sa-invert="1"] .rev-sol-card img {
  filter: invert(0.92) hue-rotate(180deg) contrast(0.96) !important;
}
html[data-sa-invert="1"] .q-img-stage,
html[data-sa-invert="1"] .q-img-frame,
html[data-sa-invert="1"] .rev-img-wrap,
html[data-sa-invert="1"] .rev-sol-card {
  background: #141418 !important;
}

html[data-sa-theme="dark"] .opt-btn {
  background: linear-gradient(180deg, #17181f 0%, #0d0e13 100%) !important;
  color: #f4f4f5 !important;
  border: 1px solid rgba(255, 255, 255, 0.1) !important;
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.1) !important;
}
html[data-sa-theme="dark"] .opt-btn:hover {
  border-color: rgba(245, 186, 69, 0.45) !important;
}
html[data-sa-theme="dark"] .opt-btn.selected {
  background: linear-gradient(180deg, #f9c963 0%, #e5a324 100%) !important;
  color: #050507 !important;
  border-color: #f5ba45 !important;
  font-weight: 800 !important;
  box-shadow: 0 8px 22px rgba(245, 186, 69, 0.34) !important;
}
html[data-sa-theme="dark"] .opt-btn.ans-correct,
html[data-sa-theme="dark"] .opt-btn.locked-correct {
  background: rgba(16, 185, 129, 0.22) !important;
  color: #6ee7b7 !important;
  border-color: #10b981 !important;
}
html[data-sa-theme="dark"] .opt-btn.ans-wrong,
html[data-sa-theme="dark"] .opt-btn.locked-wrong {
  background: rgba(244, 63, 94, 0.22) !important;
  color: #fda4af !important;
  border-color: #f43f5e !important;
}

html[data-sa-theme="dark"] .btn-soft,
html[data-sa-theme="dark"] .btn-review,
html[data-sa-theme="dark"] .btn-sol-peek,
html[data-sa-theme="dark"] .btn-nav-prev,
html[data-sa-theme="dark"] .btn-modal-cancel,
html[data-sa-theme="dark"] .btn-close-analysis,
html[data-sa-theme="dark"] .btn-retake,
html[data-sa-theme="dark"] .pal-tab,
html[data-sa-theme="dark"] .f-tab,
html[data-sa-theme="dark"] .s-tab,
html[data-sa-theme="dark"] .p-btn {
  background: linear-gradient(180deg, #1b1c22 0%, #0e0f14 100%) !important;
  color: #e4e4e7 !important;
  border: 1px solid rgba(255, 255, 255, 0.1) !important;
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.11) !important;
}

html[data-sa-theme="dark"] .btn-nav-next,
html[data-sa-theme="dark"] .btn-nav-submit,
html[data-sa-theme="dark"] .drawer-submit-btn,
html[data-sa-theme="dark"] .btn-modal-confirm,
html[data-sa-theme="dark"] .btn-dl,
html[data-sa-theme="dark"] .pal-tab.active,
html[data-sa-theme="dark"] .f-tab.active,
html[data-sa-theme="dark"] .s-tab.active {
  background: linear-gradient(180deg, #f9c963 0%, #e5a324 100%) !important;
  color: #050507 !important;
  border: 1px solid rgba(249, 201, 99, 0.6) !important;
  font-weight: 800 !important;
  box-shadow: 0 8px 20px rgba(245, 186, 69, 0.28) !important;
}

html[data-sa-theme="dark"] .p-btn.ans {
  background: rgba(16, 185, 129, 0.25) !important;
  border-color: rgba(41, 211, 137, 0.65) !important;
  color: #6ee7b7 !important;
}
html[data-sa-theme="dark"] .p-btn.current {
  border-color: #f5ba45 !important;
  box-shadow: 0 0 0 2px rgba(245, 186, 69, 0.45) !important;
  color: #f5ba45 !important;
}
html[data-sa-theme="dark"] .p-btn.rev,
html[data-sa-theme="dark"] .p-btn.ans-rev {
  background: rgba(245, 186, 69, 0.22) !important;
  border-color: #f5ba45 !important;
  color: #fde68a !important;
}

html[data-sa-theme="dark"] .bottom-nav {
  background: rgba(6, 6, 9, 0.96) !important;
  border-top: 1px solid rgba(255, 255, 255, 0.08) !important;
  backdrop-filter: blur(16px) !important;
}
html[data-sa-theme="dark"] .scheme-box,
html[data-sa-theme="dark"] .stat-mini,
html[data-sa-theme="dark"] .syl-item,
html[data-sa-theme="dark"] .info-note,
html[data-sa-theme="dark"] .atomic-note-bar,
html[data-sa-theme="dark"] .rev-sol-box {
  background: #0d0e13 !important;
  border: 1px solid rgba(255, 255, 255, 0.08) !important;
  color: #e4e4e7 !important;
}
html[data-sa-theme="dark"] .drawer-head,
html[data-sa-theme="dark"] .drawer-foot,
html[data-sa-theme="dark"] .syl-head {
  background: #09090d !important;
  border-color: rgba(255, 255, 255, 0.08) !important;
  color: #ffffff !important;
}
html[data-sa-theme="dark"] .drawer-title,
html[data-sa-theme="dark"] .modal-title,
html[data-sa-theme="dark"] .sec-heading,
html[data-sa-theme="dark"] .subj-name,
html[data-sa-theme="dark"] .syl-ch-en,
html[data-sa-theme="dark"] .thank-title {
  color: #ffffff !important;
}
html[data-sa-theme="dark"] .modal-sub,
html[data-sa-theme="dark"] .stat-mini-lbl,
html[data-sa-theme="dark"] .kpi-label,
html[data-sa-theme="dark"] .kpi-sub,
html[data-sa-theme="dark"] .syl-topics,
html[data-sa-theme="dark"] .syl-topics-hi,
html[data-sa-theme="dark"] .thank-sub {
  color: #a1a1aa !important;
}
html[data-sa-theme="dark"] .key-input {
  background: #050507 !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.14) !important;
}

/* ================================================================ */
/* STUDY ACE LIGHT THEME (Clean Ivory #F6F7F9 + Warm Gold #E5A324)  */
/* ================================================================ */
html[data-sa-theme="light"] {
  color-scheme: light;
  --ink-main: #0f172a !important;
  --ink-secondary: #334155 !important;
  --ink-muted: #64748b !important;
  --ice-primary: #d99116 !important;
  --ice-primary-dark: #b8770c !important;
  --tray-glass-bg: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%) !important;
  --bar-glass-bg: rgba(255, 255, 255, 0.94) !important;
  --glass-border: 1px solid rgba(218, 224, 234, 0.95) !important;
  --glass-shadow: 0 8px 22px -6px rgba(15, 23, 42, 0.08) !important;
}
html[data-sa-theme="light"] body {
  background: #f6f7f9 !important;
  color: #0f172a !important;
}
html[data-sa-theme="light"] .topbar,
html[data-sa-theme="light"] .bottom-nav {
  background: rgba(255, 255, 255, 0.95) !important;
  border-color: #e2e6ee !important;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06) !important;
}
html[data-sa-theme="light"] .q-card,
html[data-sa-theme="light"] .options-section,
html[data-sa-theme="light"] .opt-tray,
html[data-sa-theme="light"] .drawer-panel,
html[data-sa-theme="light"] .modal-card,
html[data-sa-theme="light"] .syl-modal-card,
html[data-sa-theme="light"] .kpi-card,
html[data-sa-theme="light"] .subj-card,
html[data-sa-theme="light"] .rev-item {
  background: #ffffff !important;
  border: 1px solid #e2e6ee !important;
  box-shadow: 0 6px 20px -4px rgba(15, 23, 42, 0.07) !important;
}
html[data-sa-theme="light"] .mode-btn.active,
html[data-sa-theme="light"] .lang-btn.active,
html[data-sa-theme="light"] .opt-btn.selected,
html[data-sa-theme="light"] .btn-nav-next,
html[data-sa-theme="light"] .btn-nav-submit,
html[data-sa-theme="light"] .drawer-submit-btn,
html[data-sa-theme="light"] .btn-modal-confirm,
html[data-sa-theme="light"] .btn-dl {
  background: linear-gradient(180deg, #f9c963 0%, #e5a324 100%) !important;
  color: #050507 !important;
  border-color: #e5a324 !important;
  font-weight: 800 !important;
}
html[data-sa-theme="light"] .progress-fill {
  background: linear-gradient(90deg, #e5a324 0%, #f5ba45 100%) !important;
}
html[data-sa-theme="light"] .q-num-pill,
html[data-sa-theme="light"] .topic-chip {
  background: rgba(229, 163, 36, 0.14) !important;
  color: #b8770c !important;
  border-color: rgba(229, 163, 36, 0.32) !important;
}
</style>
<!-- Branded for ${safeBrand} -->`;
}

function transformPaperHtmlForStudyAce(rawHtml: string): string {
  const { siteName, channelLink } = brandProvider();
  const brandLabel = (siteName || 'STUDY ACE').trim().toUpperCase();
  const safeChannel =
    channelLink && /^https?:\/\//i.test(channelLink) ? channelLink : 'https://t.me/studyace';

  let out = rawHtml
    // Rewrite any relative upstream API URLs to our proxy
    .replace(
      /\/api\/store\/test\/([A-Za-z0-9._-]+)\/qimg\/(\d+)\/([A-Za-z0-9_-]+)/g,
      '/api/vstests/qimg/$1/$2/$3',
    )
    .replace(/\/api\/store\/pdf\/([A-Za-z0-9._-]+)/g, '/api/vstests/pdf/$1')
    .replace(
      /\/api\/store\/test\/([A-Za-z0-9._-]+)\/syllabus\.pdf/g,
      '/api/vstests/syllabus/$1',
    )
    // Remove VS badge in topbar completely
    .replace(/<span[^>]*class=["'][^"']*kit-brand[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '')
    // Rebrand SVG watermark from VS to Study Ace subtle gold
    .replace(
      /(<symbol[^>]*id=["']vs-wm-sym["'][^>]*>[\s\S]*?)fill=["'][^"']+["']([^>]*>)VS(<\/text>)/gi,
      `$1fill="#f5ba45"$2${escapeHtmlText(brandLabel)}$3`,
    )
    .replace(/>VS<\/text>/g, `>${escapeHtmlText(brandLabel)}</text>`)
    // Rebrand PDF watermark & domain strings inside paper scripts
    .replace(/PDF_WM_TEXT\s*=\s*['"]VSTEST['"]/gi, `PDF_WM_TEXT = '${brandLabel.replace(/'/g, '')}'`)
    .replace(/https?:\/\/(?:www\.)?vstest\.ai\.studio/gi, '')
    .replace(/vstest\.ai\.studio/gi, brandLabel)
    .replace(/vstests\.in/gi, brandLabel)
    // Replace third-party Telegram channel URLs & visible handles with Study Ace's own Telegram channel
    .replace(/https?:\/\/t\.me\/(?:neettest2027h|vsneetcbt|vstest[a-z0-9_]*)/gi, safeChannel)
    .replace(/t\.me\/(?:neettest2027h|vsneetcbt|vstest[a-z0-9_]*)/gi, safeChannel.replace(/^https?:\/\//i, ''))
    .replace(/@(?:neettest2027h|vsneetcbt|vstest[a-z0-9_]*)/gi, `@${safeChannel.split('/').pop() || 'studyace'}`);

  const themeInjection = buildStudyAcePaperThemeHead(brandLabel);
  if (out.includes('</head>')) {
    out = out.replace('</head>', `${themeInjection}\n</head>`);
  } else {
    out = `${themeInjection}\n${out}`;
  }
  return out;
}

function normalizeBootstrap(raw: RawBootstrapResponse): VsTestsBootstrapPayload {
  const deletedTests = new Set(Array.isArray(raw.deletedTestIds) ? raw.deletedTestIds : []);
  const deletedFolders = new Set(Array.isArray(raw.deletedFolderIds) ? raw.deletedFolderIds : []);

  const rawFolders = Array.isArray(raw.folders) ? raw.folders : [];
  const rawTests = Array.isArray(raw.tests) ? raw.tests : [];

  const folderById = new Map<string, VsTestFolder>();
  const folders: VsTestFolder[] = [];

  for (const rf of rawFolders) {
    if (!rf || typeof rf !== 'object') continue;
    const id = typeof rf.id === 'string' ? rf.id.trim() : '';
    if (!id || deletedFolders.has(id)) continue;
    const parentRaw = typeof rf.parentId === 'string' ? rf.parentId.trim() : '';
    const parentId = parentRaw && !deletedFolders.has(parentRaw) ? parentRaw : null;
    const folder: VsTestFolder = {
      id,
      name: String(rf.name || 'Untitled Folder').trim(),
      description: String(rf.description || '').trim(),
      subject: String(rf.subject || '').trim(),
      parentId,
      order: typeof rf.order === 'number' && Number.isFinite(rf.order) ? rf.order : 9999,
      attachmentPdfId:
        typeof rf.attachmentPdfId === 'string' && rf.attachmentPdfId.trim()
          ? rf.attachmentPdfId.trim()
          : null,
      attachmentPdfName:
        typeof rf.attachmentPdfName === 'string' && rf.attachmentPdfName.trim()
          ? rf.attachmentPdfName.trim()
          : null,
      driveFolderId:
        typeof rf.driveFolderId === 'string' && rf.driveFolderId.trim()
          ? rf.driveFolderId.trim()
          : null,
      createdAt: typeof rf.createdAt === 'number' ? rf.createdAt : 0,
      updatedAt: typeof rf.updatedAt === 'number' ? rf.updatedAt : 0,
      lastTestUploadedAt: typeof rf.lastTestUploadedAt === 'number' ? rf.lastTestUploadedAt : 0,
      directTestCount: 0,
      totalTestCount: 0,
    };
    folderById.set(id, folder);
    folders.push(folder);
  }

  for (const f of folders) {
    if (f.parentId && !folderById.has(f.parentId)) {
      f.parentId = null;
    }
  }

  const tests: VsTestItem[] = [];
  for (const rt of rawTests) {
    if (!rt || typeof rt !== 'object') continue;
    const id = typeof rt.id === 'string' ? rt.id.trim() : '';
    if (!id || deletedTests.has(id)) continue;
    const folderIdRaw = typeof rt.folderId === 'string' ? rt.folderId.trim() : '';
    const folder = folderIdRaw ? folderById.get(folderIdRaw) : undefined;
    const attachmentPdfId =
      (typeof rt.attachmentPdfId === 'string' && rt.attachmentPdfId.trim()) ||
      folder?.attachmentPdfId ||
      null;
    const attachmentPdfName =
      (typeof rt.attachmentPdfName === 'string' && rt.attachmentPdfName.trim()) ||
      folder?.attachmentPdfName ||
      null;

    const item: VsTestItem = {
      id,
      title: String(rt.title || rt.driveFileName || 'Untitled Test')
        .replace(/\s+/g, ' ')
        .trim(),
      subTitle: String(rt.subTitle || '').trim(),
      subject: String(rt.subject || folder?.subject || 'NEET Full Syllabus').trim(),
      chapter: String(rt.chapter || 'Complete Syllabus').trim(),
      difficulty: String(rt.difficulty || 'Medium').trim(),
      folderId: folder ? folder.id : folderIdRaw || null,
      folderName: String(rt.folderName || folder?.name || 'General Tests').trim(),
      totalQuestions:
        typeof rt.totalQuestions === 'number' && Number.isFinite(rt.totalQuestions)
          ? rt.totalQuestions
          : 0,
      durationMinutes:
        typeof rt.durationMinutes === 'number' && Number.isFinite(rt.durationMinutes)
          ? rt.durationMinutes
          : 180,
      maxMarks:
        typeof rt.maxMarks === 'number' && Number.isFinite(rt.maxMarks) ? rt.maxMarks : 720,
      correctMarks:
        typeof rt.correctMarks === 'number' && Number.isFinite(rt.correctMarks)
          ? rt.correctMarks
          : 4,
      negativeMarks:
        typeof rt.negativeMarks === 'number' && Number.isFinite(rt.negativeMarks)
          ? rt.negativeMarks
          : 1,
      isPdfOnly: Boolean(rt.isPdfOnly),
      hasPlayablePaper: rt.hasPlayablePaper !== false,
      isPinned: Boolean(rt.isPinned),
      pinnedAt: typeof rt.pinnedAt === 'number' ? rt.pinnedAt : 0,
      attachmentPdfId,
      attachmentPdfName,
      hasSyllabusPdf: Boolean(rt.hasSyllabus || rt.syllabusPdfId || rt.syllabusName),
      driveFileId:
        typeof rt.driveFileId === 'string' && rt.driveFileId.trim() ? rt.driveFileId.trim() : null,
      driveFileName:
        typeof rt.driveFileName === 'string' && rt.driveFileName.trim()
          ? rt.driveFileName.trim()
          : null,
      driveFileSize:
        typeof rt.driveFileSize === 'number' && Number.isFinite(rt.driveFileSize)
          ? rt.driveFileSize
          : 0,
      playCount: typeof rt.playCount === 'number' ? rt.playCount : 0,
      openCount: typeof rt.openCount === 'number' ? rt.openCount : 0,
      createdAt: typeof rt.createdAt === 'number' ? rt.createdAt : 0,
      updatedAt: typeof rt.updatedAt === 'number' ? rt.updatedAt : 0,
    };

    if (folder) {
      folder.directTestCount += 1;
    }
    tests.push(item);
  }

  const childrenByParent = new Map<string, string[]>();
  for (const f of folders) {
    if (f.parentId) {
      const arr = childrenByParent.get(f.parentId) || [];
      arr.push(f.id);
      childrenByParent.set(f.parentId, arr);
    }
  }
  const computeTotal = (folderId: string, visited = new Set<string>()): number => {
    if (visited.has(folderId)) return 0;
    visited.add(folderId);
    const f = folderById.get(folderId);
    if (!f) return 0;
    let sum = f.directTestCount;
    for (const childId of childrenByParent.get(folderId) || []) {
      sum += computeTotal(childId, visited);
    }
    return sum;
  };
  for (const f of folders) {
    f.totalTestCount = computeTotal(f.id);
  }

  folders.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.name.localeCompare(b.name);
  });

  tests.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.pinnedAt !== b.pinnedAt) return b.pinnedAt - a.pinnedAt;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.title.localeCompare(b.title);
  });

  const pdfById = new Map<string, VsTestPdfDoc>();
  if (raw.globalAttachmentPdf && typeof raw.globalAttachmentPdf === 'object') {
    const gid = String(raw.globalAttachmentPdf.pdfId || raw.globalAttachmentPdf.id || '').trim();
    if (gid) {
      pdfById.set(gid, {
        pdfId: gid,
        name: String(raw.globalAttachmentPdf.name || 'Portal Syllabus & Schedule.pdf').trim(),
        folderId: null,
        folderName: 'All Test Series',
        subject: 'General',
        testCount: tests.length,
        source: 'global',
      });
    }
  }
  for (const f of folders) {
    if (f.attachmentPdfId && !pdfById.has(f.attachmentPdfId)) {
      pdfById.set(f.attachmentPdfId, {
        pdfId: f.attachmentPdfId,
        name: f.attachmentPdfName || `${f.name} Syllabus.pdf`,
        folderId: f.id,
        folderName: f.name,
        subject: f.subject || 'NEET Full Syllabus',
        testCount: f.totalTestCount,
        source: 'folder',
      });
    }
  }
  for (const t of tests) {
    if (t.attachmentPdfId && !pdfById.has(t.attachmentPdfId)) {
      pdfById.set(t.attachmentPdfId, {
        pdfId: t.attachmentPdfId,
        name: t.attachmentPdfName || `${t.title}.pdf`,
        folderId: t.folderId,
        folderName: t.folderName,
        subject: t.subject,
        testCount: 1,
        source: 'test',
        testId: t.id,
      });
    }
  }

  const pdfs = Array.from(pdfById.values());

  return {
    version: typeof raw.version === 'number' ? raw.version : Date.now(),
    syncedAt: Date.now(),
    totalTests: tests.length,
    totalFolders: folders.length,
    totalPdfs: pdfs.length,
    folders,
    tests,
    pdfs,
  };
}

function setBootstrapCacheEntry(payload: VsTestsBootstrapPayload, fetchedAt: number): void {
  const jsonBuf = Buffer.from(JSON.stringify({ success: true, ...payload }), 'utf8');
  let gzipBuf: Buffer | null = null;
  try {
    gzipBuf = zlib.gzipSync(jsonBuf, { level: 4 });
  } catch {
    gzipBuf = null;
  }
  bootstrapCache = { payload, jsonBuf, gzipBuf, fetchedAt };
}

function loadBootstrapDiskCache(): void {
  try {
    if (!fs.existsSync(BOOTSTRAP_DISK_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(BOOTSTRAP_DISK_FILE, 'utf8')) as {
      payload?: VsTestsBootstrapPayload;
      fetchedAt?: number;
    };
    if (parsed?.payload && Array.isArray(parsed.payload.tests) && parsed.payload.tests.length > 0) {
      setBootstrapCacheEntry(
        parsed.payload,
        typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0,
      );
    }
  } catch {
    // ignore corrupt disk cache
  }
}

function saveBootstrapDiskCache(payload: VsTestsBootstrapPayload, fetchedAt: number): void {
  try {
    fs.mkdirSync(path.dirname(BOOTSTRAP_DISK_FILE), { recursive: true });
    void fs.promises
      .writeFile(BOOTSTRAP_DISK_FILE, JSON.stringify({ payload, fetchedAt }), 'utf8')
      .catch(() => {});
  } catch {
    // ignore
  }
}

loadBootstrapDiskCache();

async function fetchBootstrapFromUpstream(): Promise<VsTestsBootstrapPayload> {
  const endpoints = [
    `${VSTEST_ORIGIN}/api/store/bootstrap?live=1`,
    `${VSTEST_ORIGIN}/static-store/bootstrap.json`,
  ];
  let lastError: Error | null = null;
  for (const url of endpoints) {
    try {
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
        headers: {
          'User-Agent': VSTEST_UA,
          Accept: 'application/json',
          Referer: `${VSTEST_ORIGIN}/`,
        },
      });
      if (!resp.ok) {
        lastError = new Error(`Upstream HTTP ${resp.status}`);
        continue;
      }
      const json = (await resp.json()) as RawBootstrapResponse;
      if (!json || (!Array.isArray(json.tests) && !Array.isArray(json.folders))) {
        lastError = new Error('Invalid bootstrap JSON from upstream');
        continue;
      }
      const normalized = normalizeBootstrap(json);
      const now = Date.now();
      setBootstrapCacheEntry(normalized, now);
      saveBootstrapDiskCache(normalized, now);
      return normalized;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (bootstrapCache) return bootstrapCache.payload;
  throw lastError || new Error('Unable to sync tests catalog');
}

export async function getVsTestsBootstrap(forceRefresh = false): Promise<VsTestsBootstrapPayload> {
  const now = Date.now();
  if (!forceRefresh && bootstrapCache && now - bootstrapCache.fetchedAt < BOOTSTRAP_FRESH_MS) {
    return bootstrapCache.payload;
  }
  if (!forceRefresh && bootstrapCache && !bootstrapInflight) {
    bootstrapInflight = fetchBootstrapFromUpstream().finally(() => {
      bootstrapInflight = null;
    });
    return bootstrapCache.payload;
  }
  if (bootstrapInflight) {
    return bootstrapInflight;
  }
  bootstrapInflight = fetchBootstrapFromUpstream().finally(() => {
    bootstrapInflight = null;
  });
  return bootstrapInflight;
}

function getPaperDiskPath(id: string): string {
  return path.join(PAPER_DISK_DIR, `${PAPER_CACHE_VERSION}_${id}.html.gz`);
}

async function getOrFetchPaperEntry(id: string): Promise<CachedPaperEntry> {
  const mem = paperHtmlCache.get(id);
  if (mem && mem.expiresAt > Date.now()) {
    return mem;
  }

  const inflight = paperHtmlInflight.get(id);
  if (inflight) {
    return inflight;
  }

  const work = (async (): Promise<CachedPaperEntry> => {
    // 1. Check persistent disk cache first (<5ms!)
    const diskPath = getPaperDiskPath(id);
    try {
      const stat = await fs.promises.stat(diskPath);
      if (stat.isFile() && stat.size > 500 && Date.now() - stat.mtimeMs < 24 * 60 * 60 * 1000) {
        const gzipBuf = await fs.promises.readFile(diskPath);
        const rawBuf = await promisify(zlib.gunzip)(gzipBuf);
        const entry: CachedPaperEntry = {
          rawBuf,
          gzipBuf,
          expiresAt: Date.now() + PAPER_HTML_TTL_MS,
        };
        if (paperHtmlCache.size >= PAPER_HTML_MAX_ITEMS) {
          const oldest = paperHtmlCache.keys().next().value;
          if (oldest) paperHtmlCache.delete(oldest);
        }
        paperHtmlCache.set(id, entry);
        return entry;
      }
    } catch {
      // cache miss on disk
    }

    // 2. Fetch upstream with fast keep-alive fetch
    const upstreamUrls = [
      `${VSTEST_ORIGIN}/api/store/test/${encodeURIComponent(id)}/paper.html`,
      `${VSTEST_ORIGIN}/api/paper?testId=${encodeURIComponent(id)}`,
    ];
    let htmlText = '';
    let lastStatus = 502;
    for (const upstream of upstreamUrls) {
      const resp = await fetch(upstream, {
        signal: AbortSignal.timeout(45_000),
        headers: {
          'User-Agent': VSTEST_UA,
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
          Referer: `${VSTEST_ORIGIN}/`,
        },
      });
      lastStatus = resp.status;
      if (resp.ok) {
        const text = await resp.text();
        if (text.length > 200) {
          htmlText = text;
          break;
        }
      }
    }
    if (!htmlText) {
      const err = new Error(`Paper upstream returned ${lastStatus}`) as Error & { status?: number };
      err.status = lastStatus >= 400 ? lastStatus : 502;
      throw err;
    }

    // 3. Transform branding + inject Study Ace Dual Theme, compress fast at level 1 (non-blocking!)
    const transformed = transformPaperHtmlForStudyAce(htmlText);
    const rawBuf = Buffer.from(transformed, 'utf8');
    const gzipBuf = await gzipAsync(rawBuf, { level: 1 });

    const entry: CachedPaperEntry = {
      rawBuf,
      gzipBuf,
      expiresAt: Date.now() + PAPER_HTML_TTL_MS,
    };

    if (paperHtmlCache.size >= PAPER_HTML_MAX_ITEMS) {
      const oldest = paperHtmlCache.keys().next().value;
      if (oldest) paperHtmlCache.delete(oldest);
    }
    paperHtmlCache.set(id, entry);

    // Persist to disk cache asynchronously in background
    void (async () => {
      try {
        await fs.promises.mkdir(PAPER_DISK_DIR, { recursive: true });
        await fs.promises.writeFile(diskPath, gzipBuf);
      } catch {
        // ignore disk write errors
      }
    })();

    return entry;
  })().finally(() => {
    paperHtmlInflight.delete(id);
  });

  paperHtmlInflight.set(id, work);
  return work;
}

function rewriteTestDetailUrls(detail: Record<string, unknown>): Record<string, unknown> {
  const rewriteVal = (val: unknown): unknown => {
    if (typeof val !== 'string') return val;
    return val
      .replace(
        /^\/api\/store\/test\/([A-Za-z0-9._-]+)\/qimg\/(\d+)\/([A-Za-z0-9_-]+)/,
        '/api/vstests/qimg/$1/$2/$3',
      )
      .replace(/^\/api\/store\/pdf\/([A-Za-z0-9._-]+)/, '/api/vstests/pdf/$1');
  };
  if (Array.isArray(detail.questions)) {
    detail.questions = detail.questions.map((q) => {
      if (!q || typeof q !== 'object') return q;
      const rec = { ...(q as Record<string, unknown>) };
      for (const field of ['imageHi', 'imageEn', 'imageUrl', 'solutionImage', 'explanationImage']) {
        if (typeof rec[field] === 'string') {
          rec[field] = rewriteVal(rec[field]);
        }
      }
      if (Array.isArray(rec.imageUrls)) {
        rec.imageUrls = rec.imageUrls.map(rewriteVal);
      }
      return rec;
    });
  }
  return detail;
}

export function registerVsTestsRoutes(app: Express): void {
  // 1. Full catalog (pre-gzipped JSON ~18KB for instant mobile loading!)
  app.get('/api/vstests/bootstrap', async (req: Request, res: Response) => {
    try {
      const force = req.query.refresh === '1' || req.query.live === '1';
      await getVsTestsBootstrap(force);
      const entry = bootstrapCache;
      if (!entry) {
        res.status(502).json({ success: false, error: 'Catalog unavailable' });
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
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
        error: err instanceof Error ? err.message : 'Failed to load test catalog',
      });
    }
  });

  // 2. Background prefetch endpoint to warm popular/hovered papers before click
  app.get('/api/vstests/prefetch/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!SAFE_ID_RE.test(id)) {
      res.status(400).json({ ok: false });
      return;
    }
    const alreadyHot = Boolean(paperHtmlCache.get(id));
    if (!alreadyHot) {
      void getOrFetchPaperEntry(id).catch(() => {});
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, warm: alreadyHot });
  });

  // 3. Single test structured JSON metadata + questions
  app.get('/api/vstests/test/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!SAFE_ID_RE.test(id)) {
      res.status(400).json({ success: false, error: 'Invalid test id' });
      return;
    }

    const cached = testDetailCache.get(id);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ success: true, data: cached.data });
      return;
    }

    try {
      const upstream = `${VSTEST_ORIGIN}/api/store/test/${encodeURIComponent(id)}?skipHtml=1`;
      const resp = await fetch(upstream, {
        signal: AbortSignal.timeout(20_000),
        headers: {
          'User-Agent': VSTEST_UA,
          Accept: 'application/json',
          Referer: `${VSTEST_ORIGIN}/`,
        },
      });
      if (!resp.ok) {
        res.status(resp.status).json({ success: false, error: `Test fetch failed (${resp.status})` });
        return;
      }
      const rawJson = (await resp.json()) as Record<string, unknown>;
      const rewritten = rewriteTestDetailUrls(rawJson);

      if (testDetailCache.size >= TEST_DETAIL_MAX_ITEMS) {
        const oldest = testDetailCache.keys().next().value;
        if (oldest) testDetailCache.delete(oldest);
      }
      testDetailCache.set(id, { data: rewritten, expiresAt: Date.now() + TEST_DETAIL_TTL_MS });

      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ success: true, data: rewritten });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Unable to load test details',
      });
    }
  });

  // 4. Full Interactive Study Ace-Themed Bilingual CBT Paper HTML (zero VS branding, instant RAM+disk cache!)
  app.get('/api/vstests/paper/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!SAFE_ID_RE.test(id)) {
      res.status(400).send('Invalid test id');
      return;
    }

    const wantsDownload = req.query.download === '1';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title : id;
    const downloadName = sanitizeDownloadFilename(rawTitle, '.html');
    const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');

    try {
      const entry = await getOrFetchPaperEntry(id);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
      res.setHeader('Vary', 'Accept-Encoding');
      if (wantsDownload) {
        res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      }
      if (acceptsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(entry.gzipBuf.length));
        res.end(entry.gzipBuf);
      } else {
        res.setHeader('Content-Length', String(entry.rawBuf.length));
        res.end(entry.rawBuf);
      }
    } catch (err) {
      const status = (err as { status?: number })?.status || 502;
      res
        .status(status)
        .send(err instanceof Error ? `Failed to load paper: ${err.message}` : 'Paper load failed');
    }
  });

  // 5. PDF streaming proxy (folder syllabus/schedule PDFs & test attachment PDFs)
  app.get('/api/vstests/pdf/:pdfId', async (req: Request, res: Response) => {
    const pdfId = String(req.params.pdfId || '').trim();
    if (!SAFE_ID_RE.test(pdfId)) {
      res.status(400).json({ success: false, error: 'Invalid PDF id' });
      return;
    }

    const wantsDownload = req.query.download === '1';
    const rawName = typeof req.query.name === 'string' ? req.query.name : pdfId;
    const filename = sanitizeDownloadFilename(rawName, '.pdf');

    try {
      const upstream = `${VSTEST_ORIGIN}/api/store/pdf/${encodeURIComponent(pdfId)}`;
      const resp = await fetch(upstream, {
        signal: AbortSignal.timeout(30_000),
        headers: {
          'User-Agent': VSTEST_UA,
          Accept: 'application/pdf,*/*;q=0.8',
          Referer: `${VSTEST_ORIGIN}/`,
        },
      });
      if (!resp.ok || !resp.body) {
        res.status(resp.status || 502).json({ success: false, error: `PDF fetch failed (${resp.status})` });
        return;
      }

      res.setHeader('Content-Type', resp.headers.get('content-type') || 'application/pdf');
      const contentLength = resp.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader(
        'Content-Disposition',
        `${wantsDownload ? 'attachment' : 'inline'}; filename="${filename}"`,
      );

      Readable.fromWeb(resp.body as unknown as NodeWebReadableStream).pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          success: false,
          error: err instanceof Error ? err.message : 'Unable to stream PDF',
        });
      }
    }
  });

  // 6. Per-test Syllabus PDF proxy
  app.get('/api/vstests/syllabus/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!SAFE_ID_RE.test(id)) {
      res.status(400).json({ success: false, error: 'Invalid test id' });
      return;
    }

    const wantsDownload = req.query.download === '1';
    const rawName = typeof req.query.name === 'string' ? req.query.name : `${id}_syllabus`;
    const filename = sanitizeDownloadFilename(rawName, '.pdf');

    try {
      const upstream = `${VSTEST_ORIGIN}/api/store/test/${encodeURIComponent(id)}/syllabus.pdf`;
      const resp = await fetch(upstream, {
        signal: AbortSignal.timeout(25_000),
        headers: {
          'User-Agent': VSTEST_UA,
          Accept: 'application/pdf,*/*;q=0.8',
          Referer: `${VSTEST_ORIGIN}/`,
        },
      });
      if (!resp.ok || !resp.body) {
        res.status(resp.status || 404).json({ success: false, error: 'Syllabus PDF not found' });
        return;
      }
      res.setHeader('Content-Type', resp.headers.get('content-type') || 'application/pdf');
      const contentLength = resp.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader(
        'Content-Disposition',
        `${wantsDownload ? 'attachment' : 'inline'}; filename="${filename}"`,
      );
      Readable.fromWeb(resp.body as unknown as NodeWebReadableStream).pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          success: false,
          error: err instanceof Error ? err.message : 'Unable to stream syllabus PDF',
        });
      }
    }
  });

  // 7. Question / solution image proxy (qimg)
  app.get('/api/vstests/qimg/:id/:idx/:lang', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const idx = String(req.params.idx || '').trim();
    const lang = String(req.params.lang || '').trim();
    if (!SAFE_ID_RE.test(id) || !SAFE_QIDX_RE.test(idx) || !SAFE_LANG_RE.test(lang)) {
      res.status(400).end();
      return;
    }

    const qs = new URLSearchParams();
    if (typeof req.query.v === 'string' && /^[A-Za-z0-9._-]{1,20}$/.test(req.query.v)) {
      qs.set('v', req.query.v);
    }
    if (typeof req.query.driveFileId === 'string' && SAFE_ID_RE.test(req.query.driveFileId)) {
      qs.set('driveFileId', req.query.driveFileId);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';

    try {
      const upstream = `${VSTEST_ORIGIN}/api/store/test/${encodeURIComponent(id)}/qimg/${idx}/${encodeURIComponent(lang)}${suffix}`;
      const resp = await fetch(upstream, {
        signal: AbortSignal.timeout(20_000),
        headers: {
          'User-Agent': VSTEST_UA,
          Accept: 'image/svg+xml,image/*,*/*;q=0.8',
          Referer: `${VSTEST_ORIGIN}/`,
        },
      });
      if (!resp.ok || !resp.body) {
        res.status(resp.status || 404).end();
        return;
      }
      res.setHeader('Content-Type', resp.headers.get('content-type') || 'image/svg+xml');
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      Readable.fromWeb(resp.body as unknown as NodeWebReadableStream).pipe(res);
    } catch {
      if (!res.headersSent) res.status(502).end();
    }
  });
}
