import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { buildNotesDocUrl } from './streamDownloader';

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;
let cachedWorkerBlobUrl: string | null = null;
const loadedDocCache = new Map<string, Promise<PDFDocumentProxy>>();
const renderedPageCache = new Map<string, string>();
const renderedQuestionCropCache = new Map<string, QuestionCropResult>();
const pageLayoutCache = new Map<string, Promise<ParsedPageLayout>>();

const MAX_LOADED_DOCS = 6;
const MAX_RENDERED_PAGES = 160;
const MAX_RENDERED_CROPS = 240;
const MAX_LAYOUT_CACHE = 240;

export interface QuestionCropBox {
  questionNumber: number;
  pageNumber: number;
  column: 'left' | 'right' | 'full';
  x: number;
  y: number;
  width: number;
  height: number;
  minTextBottomY: number;
  hasNextInColumn: boolean;
}

export interface QuestionCropResult {
  dataUrl: string;
  pageNumber: number;
  totalPages: number;
  width: number;
  height: number;
  cropped: boolean;
}

interface TextItemBox {
  str: string;
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  baselineY: number;
  fontHeight: number;
}

interface LineRun {
  text: string;
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  baselineY: number;
  fontHeight: number;
}

interface QuestionAnchor {
  questionNumber: number;
  strong: boolean;
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  baselineY: number;
  column: 'left' | 'right' | 'full';
}

interface ParsedPageLayout {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  isAnswerPage: boolean;
  hasAnswerStop: boolean;
  answerStopY: number | null;
  isTwoColumn: boolean;
  splitX: number | null;
  boxes: Map<number, QuestionCropBox>;
}

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?raw').catch(() => null),
    ]).then(([lib, workerRawMod]) => {
      try {
        if (!cachedWorkerBlobUrl && workerRawMod?.default) {
          const workerBlob = new Blob([workerRawMod.default], { type: 'text/javascript' });
          cachedWorkerBlobUrl = URL.createObjectURL(workerBlob);
        }
        if (cachedWorkerBlobUrl) {
          lib.GlobalWorkerOptions.workerSrc = cachedWorkerBlobUrl;
        } else if (
          !lib.GlobalWorkerOptions.workerSrc ||
          lib.GlobalWorkerOptions.workerSrc.startsWith('/pdfjs/')
        ) {
          lib.GlobalWorkerOptions.workerSrc = `${window.location.origin}/pdfjs/pdf.worker.min.mjs`;
        }
      } catch {
        lib.GlobalWorkerOptions.workerSrc = `${window.location.origin}/pdfjs/pdf.worker.min.mjs`;
      }
      return lib;
    });
  }
  return pdfjsPromise;
}

export function normalizePdfProxyUrl(rawUrl: string): string {
  const cleaned = rawUrl
    .trim()
    .replace(/^https?:\/\/cors\.testfile\.eu\.org\/static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/')
    .replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
  if (cleaned.startsWith('/api/')) return cleaned;
  return buildNotesDocUrl(cleaned, 'document.pdf', false);
}

async function fetchPdfBytes(rawUrl: string): Promise<Uint8Array> {
  const primaryUrl = normalizePdfProxyUrl(rawUrl);
  let resp = await fetch(primaryUrl, { credentials: 'same-origin' });
  if (!resp.ok && !rawUrl.startsWith('/api/')) {
    const cleaned = rawUrl
      .trim()
      .replace(/^https?:\/\/cors\.testfile\.eu\.org\/static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/')
      .replace(/^https?:\/\/(?:www\.)?static\.pw\.live\//i, 'https://d2bps9p1kiy4ka.cloudfront.net/');
    resp = await fetch(`/api/proxy?url=${encodeURIComponent(cleaned)}`, {
      credentials: 'same-origin',
    });
  }
  if (!resp.ok) {
    throw new Error(`Could not fetch PDF (HTTP ${resp.status})`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (bytes.byteLength < 100) {
    throw new Error('Empty PDF document');
  }
  const headAscii = String.fromCharCode(...bytes.subarray(0, Math.min(1024, bytes.length)));
  if (!headAscii.includes('%PDF-')) {
    throw new Error('Link did not return a valid PDF document');
  }
  return bytes;
}

export async function loadPdfDocument(rawUrl: string): Promise<PDFDocumentProxy> {
  const key = rawUrl.trim();
  const existing = loadedDocCache.get(key);
  if (existing) return existing;

  const taskPromise = (async () => {
    const [pdfjs, bytes] = await Promise.all([getPdfJs(), fetchPdfBytes(key)]);
    const assetOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const baseOpts = {
      cMapUrl: `${assetOrigin}/pdfjs/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${assetOrigin}/pdfjs/standard_fonts/`,
      wasmUrl: `${assetOrigin}/pdfjs/wasm/`,
      iccUrl: `${assetOrigin}/pdfjs/iccs/`,
      useSystemFonts: true,
      disableFontFace: false,
    };

    try {
      const loadingTask = pdfjs.getDocument({
        ...baseOpts,
        data: bytes.slice(),
        useWasm: true,
      });
      return await loadingTask.promise;
    } catch {
      const fallbackTask = pdfjs.getDocument({
        ...baseOpts,
        data: bytes.slice(),
        useWasm: false,
      });
      return await fallbackTask.promise;
    }
  })();

  taskPromise.catch(() => {
    if (loadedDocCache.get(key) === taskPromise) {
      loadedDocCache.delete(key);
    }
  });

  if (loadedDocCache.size >= MAX_LOADED_DOCS) {
    const oldestKey = loadedDocCache.keys().next().value;
    if (oldestKey) loadedDocCache.delete(oldestKey);
  }
  loadedDocCache.set(key, taskPromise);
  return taskPromise;
}

function multiplyTransform(
  m1: number[],
  m2: number[],
): [number, number, number, number, number, number] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function isAnswerSectionHeading(rawText: string): boolean {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 52) return false;
  if (
    /^(?:answer\s*keys?|answers?|hints?\s*(?:&|and)\s*solutions?|solutions?|detailed\s*solutions?|explanations?)\s*[:\-]?\s*$/i.test(
      text,
    )
  ) {
    return true;
  }
  return /\b(?:answer\s*key|hints?\s*(?:&|and)\s*solutions?)\b/i.test(text) && text.length <= 40;
}

function isFooterText(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return false;
  return /(?:android\s*app|ios\s*app|pw\s*website|pw\s*books|master\s*ncert|pw\s*app|physics\s*wallah|www\.pw\.live|page\s*\d+\s*(?:of\s*\d+)?)/i.test(
    t,
  );
}

function extractAnchorFromRun(
  runText: string,
): { questionNumber: number; strong: boolean } | null {
  const cleaned = runText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;

  // Reject answer-key shorthand rows like "Q1 (A)" or "1. (B)"
  if (/^(?:Q(?:uestion)?\s*\.?\s*)?\d{1,3}\s*[.):\-]?\s*\(?[A-D]\)?\s*$/i.test(cleaned)) {
    return null;
  }

  // Strong explicit question marker: Q1, Q.1, Q 1, Q-1, Q1., Question 1
  const strongMatch = cleaned.match(
    /^Q(?:uestion)?\s*\.?\s*[-:]?\s*(\d{1,3})(?:\s*[.):\-]|\s|$)/i,
  );
  if (strongMatch) {
    const qNum = Number.parseInt(strongMatch[1], 10);
    if (qNum >= 1 && qNum <= 250) {
      return { questionNumber: qNum, strong: true };
    }
  }

  // Hindi question marker: प्र. 1 / प्रश्न 1
  const hindiMatch = cleaned.match(/^(?:प्र\.?|प्रश्न)\s*[-:.]?\s*(\d{1,3})(?:\s*[.):\-]|\s|$)/);
  if (hindiMatch) {
    const qNum = Number.parseInt(hindiMatch[1], 10);
    if (qNum >= 1 && qNum <= 250) {
      return { questionNumber: qNum, strong: true };
    }
  }

  // Weak numeric question marker: "1.", "2.", "1)"
  const weakMatch = cleaned.match(/^(\d{1,3})\s*[.)](?:\s|$)/);
  if (weakMatch) {
    const qNum = Number.parseInt(weakMatch[1], 10);
    if (qNum >= 1 && qNum <= 250) {
      return { questionNumber: qNum, strong: false };
    }
  }

  return null;
}

function buildLineRuns(items: TextItemBox[], maxHorizontalGap = 11): LineRun[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.baselineY - b.baselineY) <= 3.5) {
      return a.leftX - b.leftX;
    }
    return a.baselineY - b.baselineY;
  });

  // Cluster items into visual lines by baselineY, then split each visual line into tight horizontal runs
  const visualLines: TextItemBox[][] = [];
  for (const item of sorted) {
    let targetLine: TextItemBox[] | null = null;
    for (let i = visualLines.length - 1; i >= Math.max(0, visualLines.length - 5); i--) {
      const ref = visualLines[i][0];
      if (Math.abs(item.baselineY - ref.baselineY) <= 4.2) {
        targetLine = visualLines[i];
        break;
      }
    }
    if (targetLine) {
      targetLine.push(item);
    } else {
      visualLines.push([item]);
    }
  }

  const runs: LineRun[] = [];
  for (const line of visualLines) {
    line.sort((a, b) => a.leftX - b.leftX);
    let current: LineRun | null = null;
    for (const item of line) {
      if (!current) {
        current = {
          text: item.str,
          leftX: item.leftX,
          rightX: item.rightX,
          topY: item.topY,
          bottomY: item.bottomY,
          baselineY: item.baselineY,
          fontHeight: item.fontHeight,
        };
        continue;
      }
      const gap = item.leftX - current.rightX;
      if (gap >= -4 && gap <= maxHorizontalGap) {
        const needsSpace =
          gap > 2.2 && !current.text.endsWith(' ') && !item.str.startsWith(' ');
        current.text += (needsSpace ? ' ' : '') + item.str;
        current.rightX = Math.max(current.rightX, item.rightX);
        current.topY = Math.min(current.topY, item.topY);
        current.bottomY = Math.max(current.bottomY, item.bottomY);
        current.fontHeight = Math.max(current.fontHeight, item.fontHeight);
      } else {
        runs.push(current);
        current = {
          text: item.str,
          leftX: item.leftX,
          rightX: item.rightX,
          topY: item.topY,
          bottomY: item.bottomY,
          baselineY: item.baselineY,
          fontHeight: item.fontHeight,
        };
      }
    }
    if (current) runs.push(current);
  }

  return runs;
}

export async function analyzePdfPageQuestions(
  page: PDFPageProxy,
  pageNumber: number,
  docHintSplitX?: number | null,
): Promise<ParsedPageLayout> {
  const baseViewport = page.getViewport({ scale: 1 });
  const pageWidth = baseViewport.width;
  const pageHeight = baseViewport.height;
  const textContent = await page.getTextContent();

  const items: TextItemBox[] = [];
  for (const rawItem of textContent.items as Array<Record<string, unknown>>) {
    if (typeof rawItem.str !== 'string') continue;
    const trimmed = rawItem.str.trim();
    if (!trimmed) continue;
    const transform = rawItem.transform as number[] | undefined;
    if (!Array.isArray(transform) || transform.length < 6) continue;

    const tx = multiplyTransform(baseViewport.transform as number[], transform);
    const fontHeight =
      Math.hypot(tx[2], tx[3]) ||
      Math.hypot(tx[0], tx[1]) ||
      (typeof rawItem.height === 'number' && rawItem.height > 0 ? rawItem.height : 11);
    const width =
      typeof rawItem.width === 'number' && rawItem.width > 0
        ? rawItem.width
        : trimmed.length * fontHeight * 0.5;
    const leftX = tx[4];
    const baselineY = tx[5];
    const topY = baselineY - fontHeight * 0.92;
    const bottomY = baselineY + fontHeight * 0.28;

    // Ignore rotated watermark text (e.g. diagonal watermark)
    if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.35) continue;
    // Ignore giant background watermark letters
    if (fontHeight > 46) continue;

    items.push({
      str: rawItem.str,
      leftX,
      rightX: leftX + width,
      topY,
      bottomY,
      baselineY,
      fontHeight,
    });
  }

  const runs = buildLineRuns(items, 11);
  const wideRuns = buildLineRuns(items, 38);

  // Detect Answer Key / Hints & Solutions heading
  let answerStopY: number | null = null;
  for (const r of wideRuns) {
    if (isAnswerSectionHeading(r.text)) {
      if (answerStopY === null || r.topY < answerStopY) {
        answerStopY = r.topY;
      }
    }
  }

  // Also detect dense Answer Key tables (many short lines like "1. (A)", "Q1 (B)")
  let answerKeyRowCount = 0;
  for (const r of runs) {
    const t = r.text.replace(/\s+/g, ' ').trim();
    if (/^(?:Q\.?\s*)?\d{1,3}\s*[.):\-]?\s*\(?[A-D]\)?$/i.test(t)) {
      answerKeyRowCount += 1;
    }
  }

  const isAnswerPage =
    (answerStopY !== null && answerStopY < pageHeight * 0.24) || answerKeyRowCount >= 6;

  if (isAnswerPage) {
    return {
      pageNumber,
      pageWidth,
      pageHeight,
      isAnswerPage: true,
      hasAnswerStop: true,
      answerStopY,
      isTwoColumn: false,
      splitX: null,
      boxes: new Map(),
    };
  }

  // Detect bottom footer (e.g. "Android App | iOS App | PW Website", page number)
  let footerTopY = pageHeight - 14;
  for (const r of wideRuns) {
    if (r.topY > pageHeight * 0.85) {
      const t = r.text.replace(/\s+/g, ' ').trim();
      if (isFooterText(t) || /^\d{1,3}$/.test(t)) {
        footerTopY = Math.min(footerTopY, r.topY - 12);
      }
    }
  }

  // Detect candidate question anchors
  const rawAnchors: Array<Omit<QuestionAnchor, 'column'>> = [];
  for (const run of runs) {
    if (run.topY >= footerTopY) continue;
    if (answerStopY !== null && run.topY >= answerStopY - 6) continue;

    const match = extractAnchorFromRun(run.text);
    if (!match) continue;

    // Must not have another text run immediately to its left on the same line in the same half
    const isRightHalf = run.leftX >= pageWidth * 0.44;
    const halfMinX = isRightHalf ? pageWidth * 0.44 : 0;
    const hasLeftSiblingInSameHalf = runs.some(
      (other) =>
        other !== run &&
        other.leftX >= halfMinX &&
        other.rightX < run.leftX - 2 &&
        Math.abs(other.baselineY - run.baselineY) <= 5.5,
    );
    if (hasLeftSiblingInSameHalf) continue;

    rawAnchors.push({
      questionNumber: match.questionNumber,
      strong: match.strong,
      leftX: run.leftX,
      rightX: run.rightX,
      topY: run.topY,
      bottomY: run.bottomY,
      baselineY: run.baselineY,
    });
  }

  const hasStrongAnchors = rawAnchors.some((a) => a.strong);
  let filteredAnchors = hasStrongAnchors
    ? rawAnchors.filter((a) => a.strong)
    : rawAnchors;

  // For weak numeric anchors ("1.", "2."), keep only those aligned to a column left margin
  if (!hasStrongAnchors && filteredAnchors.length > 0) {
    const leftCandidates = filteredAnchors.filter((a) => a.leftX < pageWidth * 0.44);
    const rightCandidates = filteredAnchors.filter((a) => a.leftX >= pageWidth * 0.44);
    const leftMargin =
      leftCandidates.length > 0 ? Math.min(...leftCandidates.map((a) => a.leftX)) : Infinity;
    const rightMargin =
      rightCandidates.length > 0 ? Math.min(...rightCandidates.map((a) => a.leftX)) : Infinity;

    filteredAnchors = filteredAnchors.filter((a) => {
      if (a.leftX < pageWidth * 0.44) {
        return a.leftX <= leftMargin + 22;
      }
      return a.leftX <= rightMargin + 22;
    });
  }

  // Deduplicate same questionNumber on the same page (keep earliest top-most occurrence)
  const seenQ = new Set<number>();
  const uniqueAnchors: Array<Omit<QuestionAnchor, 'column'>> = [];
  for (const a of [...filteredAnchors].sort((x, y) => x.topY - y.topY)) {
    if (seenQ.has(a.questionNumber)) continue;
    seenQ.add(a.questionNumber);
    uniqueAnchors.push(a);
  }

  if (uniqueAnchors.length === 0) {
    return {
      pageNumber,
      pageWidth,
      pageHeight,
      isAnswerPage: false,
      hasAnswerStop: answerStopY !== null,
      answerStopY,
      isTwoColumn: false,
      splitX: null,
      boxes: new Map(),
    };
  }

  const firstAnchorY = Math.min(...uniqueAnchors.map((a) => a.topY));
  const bodyItems = items.filter(
    (it) =>
      it.topY >= firstAnchorY - 8 &&
      it.bottomY <= footerTopY + 4 &&
      (answerStopY === null || it.topY < answerStopY - 6),
  );

  const leftSideAnchors = uniqueAnchors.filter((a) => a.leftX < pageWidth * 0.44);
  const rightSideAnchors = uniqueAnchors.filter((a) => a.leftX >= pageWidth * 0.44);

  let isTwoColumn = false;
  let splitX: number | null = null;

  if (leftSideAnchors.length > 0 && rightSideAnchors.length > 0) {
    isTwoColumn = true;
    const minRightAnchorX = Math.min(...rightSideAnchors.map((a) => a.leftX));
    const leftBodyRightXs = bodyItems
      .filter((it) => it.leftX < minRightAnchorX - 8 && it.rightX < minRightAnchorX + 2)
      .map((it) => it.rightX);
    const maxLeftBodyRightX = leftBodyRightXs.length > 0 ? Math.max(...leftBodyRightXs) : 0;
    const computedSplit =
      maxLeftBodyRightX > 0 && maxLeftBodyRightX < minRightAnchorX
        ? (maxLeftBodyRightX + minRightAnchorX) / 2
        : minRightAnchorX - 8;
    splitX = Math.max(pageWidth * 0.44, Math.min(pageWidth * 0.56, computedSplit));
  } else if (leftSideAnchors.length > 0 && rightSideAnchors.length === 0) {
    // Handle last page of a 2-column DPP where only the left column has questions
    const nonFooterBodyItems = bodyItems.filter((it) => it.topY < pageHeight * 0.87);
    const sampleItems = nonFooterBodyItems.length > 0 ? nonFooterBodyItems : bodyItems;
    const maxBodyRightX = sampleItems.length > 0 ? Math.max(...sampleItems.map((it) => it.rightX)) : pageWidth;
    if (maxBodyRightX <= pageWidth * 0.535) {
      isTwoColumn = true;
      splitX = docHintSplitX
        ? Math.max(maxBodyRightX + 8, Math.min(pageWidth * 0.54, docHintSplitX))
        : Math.max(maxBodyRightX + 12, pageWidth * 0.5);
    }
  } else if (rightSideAnchors.length > 0 && leftSideAnchors.length === 0) {
    const minBodyLeftX = bodyItems.length > 0 ? Math.min(...bodyItems.map((it) => it.leftX)) : 0;
    if (minBodyLeftX >= pageWidth * 0.43) {
      isTwoColumn = true;
      splitX = Math.max(pageWidth * 0.44, Math.min(minBodyLeftX - 8, pageWidth * 0.52));
    }
  }

  const anchors: QuestionAnchor[] = uniqueAnchors.map((a) => ({
    ...a,
    column: isTwoColumn
      ? a.leftX < (splitX ?? pageWidth * 0.5)
        ? 'left'
        : 'right'
      : 'full',
  }));

  const leftColAnchors = anchors.filter((a) => a.column === 'left').sort((a, b) => a.topY - b.topY);
  const rightColAnchors = anchors.filter((a) => a.column === 'right').sort((a, b) => a.topY - b.topY);
  const fullColAnchors = anchors.filter((a) => a.column === 'full').sort((a, b) => a.topY - b.topY);

  const minLeftX =
    bodyItems.length > 0 ? Math.min(...bodyItems.map((it) => it.leftX)) : 24;
  const maxRightX =
    bodyItems.length > 0 ? Math.max(...bodyItems.map((it) => it.rightX)) : pageWidth - 24;

  const leftColX0 = Math.max(6, Math.min(minLeftX, ...(leftColAnchors.map((a) => a.leftX))) - 14);
  const leftColX1 = isTwoColumn ? Math.max(leftColX0 + 80, (splitX ?? pageWidth * 0.5) - 4) : Math.min(pageWidth - 6, maxRightX + 16);

  const rightColX0 = isTwoColumn ? Math.min(pageWidth - 80, (splitX ?? pageWidth * 0.5) + 4) : leftColX0;
  const rightColX1 = Math.min(pageWidth - 6, Math.max(maxRightX + 16, pageWidth - 20));

  const fullColX0 = Math.max(6, Math.min(minLeftX, ...(fullColAnchors.map((a) => a.leftX))) - 14);
  const fullColX1 = Math.min(pageWidth - 6, Math.max(maxRightX + 16, pageWidth - 20));

  const boxes = new Map<number, QuestionCropBox>();

  const buildBoxesForColumn = (
    colAnchors: QuestionAnchor[],
    colX0: number,
    colX1: number,
  ) => {
    for (let i = 0; i < colAnchors.length; i++) {
      const anchor = colAnchors[i];
      const next = colAnchors[i + 1] || null;
      const topY = Math.max(0, anchor.topY - 10);
      let bottomY = next ? Math.max(topY + 46, next.topY - 10) : footerTopY;
      if (answerStopY !== null && answerStopY > anchor.topY + 20) {
        bottomY = Math.min(bottomY, answerStopY - 10);
      }
      bottomY = Math.max(topY + 46, Math.min(pageHeight - 6, bottomY));

      // Lowest text baseline belonging to this question inside this column box
      const colTextItems = bodyItems.filter(
        (it) =>
          it.leftX >= colX0 - 8 &&
          it.leftX <= colX1 + 4 &&
          it.topY >= topY - 2 &&
          it.bottomY <= bottomY + 4,
      );
      const minTextBottomY =
        colTextItems.length > 0
          ? Math.max(...colTextItems.map((it) => it.bottomY))
          : anchor.bottomY + 30;

      boxes.set(anchor.questionNumber, {
        questionNumber: anchor.questionNumber,
        pageNumber,
        column: anchor.column,
        x: colX0,
        y: topY,
        width: Math.max(60, colX1 - colX0),
        height: Math.max(46, bottomY - topY),
        minTextBottomY,
        hasNextInColumn: Boolean(next),
      });
    }
  };

  if (isTwoColumn) {
    buildBoxesForColumn(leftColAnchors, leftColX0, leftColX1);
    buildBoxesForColumn(rightColAnchors, rightColX0, rightColX1);
  } else {
    buildBoxesForColumn(fullColAnchors, fullColX0, fullColX1);
  }

  return {
    pageNumber,
    pageWidth,
    pageHeight,
    isAnswerPage: false,
    hasAnswerStop: answerStopY !== null,
    answerStopY,
    isTwoColumn,
    splitX,
    boxes,
  };
}

function getCachedPageLayout(
  rawUrl: string,
  doc: PDFDocumentProxy,
  pageNumber: number,
  docHintSplitX?: number | null,
): Promise<ParsedPageLayout> {
  const key = `${rawUrl.trim()}::layout::p${pageNumber}`;
  const existing = pageLayoutCache.get(key);
  if (existing) return existing;

  const p = doc
    .getPage(pageNumber)
    .then((page) => analyzePdfPageQuestions(page, pageNumber, docHintSplitX));

  p.catch(() => {
    if (pageLayoutCache.get(key) === p) pageLayoutCache.delete(key);
  });

  if (pageLayoutCache.size >= MAX_LAYOUT_CACHE) {
    const oldest = pageLayoutCache.keys().next().value;
    if (oldest) pageLayoutCache.delete(oldest);
  }
  pageLayoutCache.set(key, p);
  return p;
}

async function locateQuestionBox(
  rawUrl: string,
  doc: PDFDocumentProxy,
  questionNumber: number,
  preferredPageNumber: number,
): Promise<QuestionCropBox | null> {
  const safePref = Math.max(1, Math.min(doc.numPages, Math.floor(preferredPageNumber || 1)));
  let hintSplitX: number | null = null;

  // Fast path: check preferred page first (plus page 1 hint if preferred > 1)
  const prefLayout = await getCachedPageLayout(rawUrl, doc, safePref);
  if (prefLayout.splitX) hintSplitX = prefLayout.splitX;
  const directHit = prefLayout.boxes.get(questionNumber);
  if (directHit) return directHit;

  // Scan document pages in order up to the Answer Key / Hints & Solutions boundary
  const maxScanPages = Math.min(doc.numPages, 24);
  for (let p = 1; p <= maxScanPages; p++) {
    const layout =
      p === safePref
        ? prefLayout
        : await getCachedPageLayout(rawUrl, doc, p, hintSplitX);
    if (layout.splitX && !hintSplitX) hintSplitX = layout.splitX;
    if (layout.isAnswerPage) {
      // Stop once we reach Answer Key / Hints & Solutions pages
      break;
    }
    const found = layout.boxes.get(questionNumber);
    if (found) return found;
    if (layout.hasAnswerStop) {
      // Answer Key started halfway down this page, so later pages are solutions
      break;
    }
  }

  return null;
}

function trimCanvasBottomWhitespace(
  canvas: HTMLCanvasElement,
  minKeepHeightPx: number,
): HTMLCanvasElement {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 20 || h < 60) return canvas;

  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(0, 0, w, h);
  } catch {
    return canvas;
  }

  const data = imgData.data;
  const xStart = Math.min(10, Math.floor(w * 0.03));
  const xEnd = Math.max(xStart + 1, w - xStart);

  // Scan bottom-up for actual dark ink (r, g, or b < 195 ignores light-gray PW watermark ~225+)
  let lastInkRow = Math.min(h - 1, Math.max(0, Math.ceil(minKeepHeightPx)));
  for (let y = h - 1; y >= lastInkRow; y--) {
    let inkPixels = 0;
    const rowOffset = y * w * 4;
    for (let x = xStart; x < xEnd; x += 2) {
      const idx = rowOffset + x * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (r < 195 || g < 195 || b < 195) {
        inkPixels += 1;
        if (inkPixels >= 2) break;
      }
    }
    if (inkPixels >= 2) {
      lastInkRow = y;
      break;
    }
  }

  const paddedHeight = Math.min(h, Math.max(lastInkRow + 24, Math.ceil(minKeepHeightPx) + 18, 72));
  if (paddedHeight >= h - 18) {
    return canvas;
  }

  const trimmed = document.createElement('canvas');
  trimmed.width = w;
  trimmed.height = paddedHeight;
  const tCtx = trimmed.getContext('2d', { alpha: false });
  if (!tCtx) return canvas;
  tCtx.fillStyle = '#ffffff';
  tCtx.fillRect(0, 0, w, paddedHeight);
  tCtx.drawImage(canvas, 0, 0, w, paddedHeight, 0, 0, w, paddedHeight);
  return trimmed;
}

export async function renderPdfQuestionCropToDataUrl(
  rawUrl: string,
  questionNumber: number,
  preferredPageNumber = 1,
  targetWidth = 920,
): Promise<QuestionCropResult> {
  const safeQ = Math.max(1, Math.floor(questionNumber || 1));
  const safePrefPage = Math.max(1, Math.floor(preferredPageNumber || 1));
  const cacheKey = `${rawUrl.trim()}::q${safeQ}::w${targetWidth}`;
  const cached = renderedQuestionCropCache.get(cacheKey);
  if (cached) return cached;

  const doc = await loadPdfDocument(rawUrl);
  const box = await locateQuestionBox(rawUrl, doc, safeQ, safePrefPage);

  if (!box) {
    // Graceful fallback: render full preferred page if question label could not be detected
    const full = await renderPdfPageToDataUrl(rawUrl, safePrefPage, targetWidth);
    const fallbackResult: QuestionCropResult = {
      dataUrl: full.dataUrl,
      pageNumber: Math.max(1, Math.min(doc.numPages, safePrefPage)),
      totalPages: full.totalPages,
      width: full.width,
      height: full.height,
      cropped: false,
    };
    return fallbackResult;
  }

  const page = await doc.getPage(box.pageNumber);
  let scale = Math.max(1.2, Math.min(2.8, targetWidth / Math.max(1, box.width)));
  // Guard mobile GPU canvas memory ceiling (~2.4MP max)
  const estArea = box.width * scale * (box.height * scale);
  if (estArea > 2_400_000) {
    scale *= Math.sqrt(2_400_000 / estArea);
  }

  const cropXPx = Math.floor(box.x * scale);
  const cropYPx = Math.floor(box.y * scale);
  const cropWPx = Math.max(60, Math.ceil(box.width * scale));
  const cropHPx = Math.max(60, Math.ceil(box.height * scale));

  const viewport = page.getViewport({
    scale,
    offsetX: -cropXPx,
    offsetY: -cropYPx,
  });

  const canvas = document.createElement('canvas');
  canvas.width = cropWPx;
  canvas.height = cropHPx;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Canvas context unavailable');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
  }).promise;

  const minKeepHeightPx = Math.max(40, (box.minTextBottomY - box.y) * scale);
  const finalCanvas = trimCanvasBottomWhitespace(canvas, minKeepHeightPx);
  const dataUrl = finalCanvas.toDataURL('image/jpeg', 0.9);

  const result: QuestionCropResult = {
    dataUrl,
    pageNumber: box.pageNumber,
    totalPages: doc.numPages,
    width: finalCanvas.width,
    height: finalCanvas.height,
    cropped: true,
  };

  if (renderedQuestionCropCache.size >= MAX_RENDERED_CROPS) {
    const oldest = renderedQuestionCropCache.keys().next().value;
    if (oldest) renderedQuestionCropCache.delete(oldest);
  }
  renderedQuestionCropCache.set(cacheKey, result);
  return result;
}

export async function renderPdfPageToDataUrl(
  rawUrl: string,
  pageNumber: number,
  targetWidth = 900,
): Promise<{ dataUrl: string; totalPages: number; width: number; height: number }> {
  const doc = await loadPdfDocument(rawUrl);
  const safePage = Math.max(1, Math.min(doc.numPages, Math.floor(pageNumber || 1)));
  const cacheKey = `${rawUrl}::p${safePage}::w${targetWidth}`;
  const cached = renderedPageCache.get(cacheKey);
  if (cached) {
    return { dataUrl: cached, totalPages: doc.numPages, width: targetWidth, height: 0 };
  }

  const page = await doc.getPage(safePage);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.max(0.5, Math.min(2.4, targetWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Canvas context unavailable');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
  }).promise;

  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
  if (renderedPageCache.size >= MAX_RENDERED_PAGES) {
    const oldest = renderedPageCache.keys().next().value;
    if (oldest) renderedPageCache.delete(oldest);
  }
  renderedPageCache.set(cacheKey, dataUrl);

  return {
    dataUrl,
    totalPages: doc.numPages,
    width: canvas.width,
    height: canvas.height,
  };
}
