import type { CoverageStatus, ExtractedPage, ExtractedTextBlock } from './types.js';

/**
 * Character-length threshold (normalized NFC text) separating relatively short documents
 * from long documents for adaptive 1-API vs 2-API execution across:
 * 1. Scanning (OCR / extraction)
 * 2. Grading (knowledge analysis)
 * 3. Double-checking (claim validation / verification)
 */
export const ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD = 1500;

export interface AdaptiveApiPlan {
  textLength: number;
  thresholdChars: number;
  isLongText: boolean;
  scanApiCount: 1 | 2;
  gradeApiCount: 1 | 2;
  verifyApiCount: 1 | 2;
}

export function measureNormalizedTextLength(text: string): number {
  return (text || '').normalize('NFC').replace(/\s+/g, ' ').trim().length;
}

/**
 * Resolves the adaptive API count (1 for short text, 2 for long text) consistently
 * across all three stages: scanning, grading, and double-check verification.
 */
export function resolveAdaptiveApiPlan(
  textOrLength: string | number,
  thresholdChars = ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD
): AdaptiveApiPlan {
  const safeThreshold = Math.max(1, Math.floor(Number(thresholdChars) || ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD));
  const textLength =
    typeof textOrLength === 'number'
      ? Math.max(0, Math.floor(Number.isFinite(textOrLength) ? textOrLength : 0))
      : measureNormalizedTextLength(textOrLength);

  const isLongText = textLength >= safeThreshold;
  const apiCount: 1 | 2 = isLongText ? 2 : 1;

  return {
    textLength,
    thresholdChars: safeThreshold,
    isLongText,
    scanApiCount: apiCount,
    gradeApiCount: apiCount,
    verifyApiCount: apiCount,
  };
}

export interface FormattedStudentPart {
  partIndex: number;
  totalParts: number;
  formattedBlocks: string;
  pageNumbers: number[];
  charCount: number;
}

function formatBlockLine(
  pageNumber: number,
  block: ExtractedTextBlock,
  ocrConfirmed: boolean,
  textOverride?: string
): string {
  const conf = ocrConfirmed ? Math.max(block.confidence, 0.95) : block.confidence;
  const body = textOverride !== undefined ? textOverride : block.extractedText;
  return `[blockId=${block.blockId} | page=${pageNumber} | ocrConf=${conf}] ${body}`;
}

function splitLongTextNearMidpoint(text: string): [string, string] {
  const trimmed = (text || '').trim();
  if (trimmed.length < 2) {
    return [trimmed, ''];
  }
  const mid = Math.floor(trimmed.length / 2);
  const windowRadius = Math.max(80, Math.floor(trimmed.length * 0.25));
  const minIdx = Math.max(1, mid - windowRadius);
  const maxIdx = Math.min(trimmed.length - 1, mid + windowRadius);

  // Prefer splitting on newline, then sentence boundary, then whitespace
  let bestSplit = -1;
  let bestDist = Infinity;

  for (let i = minIdx; i <= maxIdx; i += 1) {
    const ch = trimmed[i];
    if (ch === '\n') {
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestSplit = i;
      }
    }
  }

  if (bestSplit < 0) {
    for (let i = minIdx; i <= maxIdx; i += 1) {
      const ch = trimmed[i];
      const next = trimmed[i + 1] || '';
      if ((ch === '.' || ch === ';' || ch === '!' || ch === '?') && /\s/.test(next)) {
        const dist = Math.abs(i - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestSplit = i + 1;
        }
      }
    }
  }

  if (bestSplit < 0) {
    for (let i = minIdx; i <= maxIdx; i += 1) {
      if (/\s/.test(trimmed[i])) {
        const dist = Math.abs(i - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestSplit = i;
        }
      }
    }
  }

  const cut = bestSplit > 0 ? bestSplit : mid;
  const first = trimmed.slice(0, cut).trim();
  const second = trimmed.slice(cut).trim();
  if (!first || !second) {
    return [trimmed.slice(0, mid).trim(), trimmed.slice(mid).trim()];
  }
  return [first, second];
}

function buildFormattedBlocksFromEntries(
  entries: Array<{ pageNumber: number; line: string }>,
  partIndex: number,
  totalParts: number
): FormattedStudentPart {
  const byPage = new Map<number, string[]>();
  const pageOrder: number[] = [];

  for (const entry of entries) {
    if (!byPage.has(entry.pageNumber)) {
      byPage.set(entry.pageNumber, []);
      pageOrder.push(entry.pageNumber);
    }
    byPage.get(entry.pageNumber)!.push(entry.line);
  }

  const formattedBlocks = pageOrder
    .map((pageNumber) => `--- TRANG ${pageNumber} ---\n${byPage.get(pageNumber)!.join('\n')}`)
    .join('\n\n');

  return {
    partIndex,
    totalParts,
    formattedBlocks,
    pageNumbers: pageOrder,
    charCount: formattedBlocks.length,
  };
}

/**
 * Splits formatted student blocks into 1 part (short text) or 2 balanced parts (long text)
 * while preserving page headers, blockIds, and reading order.
 */
export function splitPagesIntoBalancedParts(
  pages: ExtractedPage[],
  partCount: 1 | 2,
  ocrConfirmed = false
): FormattedStudentPart[] {
  const allEntries: Array<{ pageNumber: number; block: ExtractedTextBlock; line: string }> = [];
  for (const p of pages) {
    for (const b of p.blocks) {
      allEntries.push({
        pageNumber: p.pageNumber,
        block: b,
        line: formatBlockLine(p.pageNumber, b, ocrConfirmed),
      });
    }
  }

  if (allEntries.length === 0) {
    const fallbackFormatted = pages
      .map((p) => `--- TRANG ${p.pageNumber} ---\n${(p.rawText || '').trim()}`)
      .join('\n\n');
    return [
      {
        partIndex: 1,
        totalParts: 1,
        formattedBlocks: fallbackFormatted,
        pageNumbers: pages.map((p) => p.pageNumber),
        charCount: fallbackFormatted.length,
      },
    ];
  }

  if (partCount === 1) {
    return [buildFormattedBlocksFromEntries(allEntries, 1, 1)];
  }

  if (allEntries.length === 1) {
    const only = allEntries[0];
    const [firstText, secondText] = splitLongTextNearMidpoint(only.block.extractedText);
    if (!secondText) {
      return [buildFormattedBlocksFromEntries(allEntries, 1, 1)];
    }
    return [
      buildFormattedBlocksFromEntries(
        [
          {
            pageNumber: only.pageNumber,
            line: formatBlockLine(only.pageNumber, only.block, ocrConfirmed, firstText),
          },
        ],
        1,
        2
      ),
      buildFormattedBlocksFromEntries(
        [
          {
            pageNumber: only.pageNumber,
            line: formatBlockLine(only.pageNumber, only.block, ocrConfirmed, secondText),
          },
        ],
        2,
        2
      ),
    ];
  }

  const totalChars = allEntries.reduce((sum, e) => sum + e.line.length, 0);
  const targetHalf = totalChars / 2;
  let running = 0;
  let splitIdx = 1;
  let bestDiff = Infinity;

  for (let i = 0; i < allEntries.length - 1; i += 1) {
    running += allEntries[i].line.length;
    const diff = Math.abs(running - targetHalf);
    if (diff < bestDiff) {
      bestDiff = diff;
      splitIdx = i + 1;
    }
  }

  const firstHalf = allEntries.slice(0, splitIdx);
  const secondHalf = allEntries.slice(splitIdx);

  return [
    buildFormattedBlocksFromEntries(firstHalf, 1, 2),
    buildFormattedBlocksFromEntries(secondHalf, 2, 2),
  ];
}

/**
 * Splits a list of items (e.g. graded claims for verification) into 1 or 2 balanced
 * contiguous parts without creating empty batches.
 */
export function splitItemsIntoBalancedParts<T>(
  items: T[],
  partCount: 1 | 2,
  getWeight: (item: T) => number = () => 1
): T[][] {
  if (items.length === 0) return [];
  if (partCount === 1 || items.length === 1) {
    return [items];
  }

  const weights = items.map((item) => Math.max(1, Number(getWeight(item)) || 1));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const targetHalf = totalWeight / 2;

  let running = 0;
  let splitIdx = 1;
  let bestDiff = Infinity;

  for (let i = 0; i < items.length - 1; i += 1) {
    running += weights[i];
    const diff = Math.abs(running - targetHalf);
    if (diff < bestDiff) {
      bestDiff = diff;
      splitIdx = i + 1;
    }
  }

  return [items.slice(0, splitIdx), items.slice(splitIdx)];
}

export interface MergeableCoverageItem {
  criterionId?: string;
  concept: string;
  chapter: string;
  importanceWeight?: number;
  status: string;
  suggestedAddition?: string;
  referenceExcerpt?: string;
  referencePage?: number;
  matchedChunkId?: string;
}

const COVERAGE_STATUS_RANK: Record<CoverageStatus, number> = {
  COVERED: 4,
  PARTIALLY_COVERED: 3,
  MISSING: 2,
  OUT_OF_SCOPE: 1,
};

function getCoverageStatusRank(status: string): number {
  return COVERAGE_STATUS_RANK[status as CoverageStatus] || 0;
}

function normalizeMergeKey(raw: string): string {
  return (raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Merges coverageItems produced by 2 parallel grading halves.
 * Because a concept covered in EITHER half is covered in the full document,
 * stronger coverage status wins: COVERED > PARTIALLY_COVERED > MISSING > OUT_OF_SCOPE.
 */
export function mergeCoverageItemsFromParts<T extends MergeableCoverageItem>(parts: T[][]): T[] {
  const mergedMap = new Map<string, T>();
  const keyOrder: string[] = [];

  for (const part of parts) {
    for (const item of part || []) {
      const criterionKey = item.criterionId?.trim()
        ? `cid:${normalizeMergeKey(item.criterionId)}`
        : `cc:${normalizeMergeKey(item.chapter)}::${normalizeMergeKey(item.concept)}`;

      const existing = mergedMap.get(criterionKey);
      if (!existing) {
        mergedMap.set(criterionKey, { ...item });
        keyOrder.push(criterionKey);
        continue;
      }

      const existingRank = getCoverageStatusRank(existing.status);
      const nextRank = getCoverageStatusRank(item.status);

      if (nextRank > existingRank) {
        mergedMap.set(criterionKey, {
          ...existing,
          ...item,
          matchedChunkId: item.matchedChunkId || existing.matchedChunkId,
          referenceExcerpt: item.referenceExcerpt || existing.referenceExcerpt,
          referencePage: item.referencePage || existing.referencePage,
          importanceWeight: Math.max(
            Number(existing.importanceWeight) || 0,
            Number(item.importanceWeight) || 0
          ) || existing.importanceWeight,
        });
      } else {
        mergedMap.set(criterionKey, {
          ...existing,
          matchedChunkId: existing.matchedChunkId || item.matchedChunkId,
          referenceExcerpt: existing.referenceExcerpt || item.referenceExcerpt,
          referencePage: existing.referencePage || item.referencePage,
          suggestedAddition: existing.suggestedAddition || item.suggestedAddition,
        });
      }
    }
  }

  return keyOrder.map((k) => mergedMap.get(k)!);
}

export function dedupeByNormalizedKey<T>(
  items: T[],
  getKey: (item: T) => string,
  maxItems: number
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = normalizeMergeKey(getKey(item));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}
