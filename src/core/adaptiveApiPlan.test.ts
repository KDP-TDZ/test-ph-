import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD,
  dedupeByNormalizedKey,
  mergeCoverageItemsFromParts,
  resolveAdaptiveApiPlan,
  splitItemsIntoBalancedParts,
  splitPagesIntoBalancedParts,
} from './adaptiveApiPlan.js';
import type { ExtractedPage } from './types.js';

test('resolveAdaptiveApiPlan returns 1 API for short text and 2 APIs for long text across scan, grade, and verify', () => {
  const shortText = 'Chuyển động thẳng đều có tốc độ không đổi. Công thức: s = v.t.';
  const shortPlan = resolveAdaptiveApiPlan(shortText);
  assert.equal(shortPlan.isLongText, false);
  assert.equal(shortPlan.scanApiCount, 1);
  assert.equal(shortPlan.gradeApiCount, 1);
  assert.equal(shortPlan.verifyApiCount, 1);

  const justBelow = 'a'.repeat(ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD - 1);
  const belowPlan = resolveAdaptiveApiPlan(justBelow);
  assert.equal(belowPlan.isLongText, false);
  assert.equal(belowPlan.scanApiCount, 1);
  assert.equal(belowPlan.gradeApiCount, 1);
  assert.equal(belowPlan.verifyApiCount, 1);

  const exactThreshold = 'a'.repeat(ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD);
  const longPlan = resolveAdaptiveApiPlan(exactThreshold);
  assert.equal(longPlan.isLongText, true);
  assert.equal(longPlan.scanApiCount, 2);
  assert.equal(longPlan.gradeApiCount, 2);
  assert.equal(longPlan.verifyApiCount, 2);
});

test('splitPagesIntoBalancedParts keeps 1 part for short text and splits into 2 balanced parts for long text', () => {
  const pages: ExtractedPage[] = [
    {
      pageNumber: 1,
      rawText: 'Block 1\nBlock 2',
      ocrAverageConfidence: 0.95,
      blocks: [
        {
          blockId: 'p1_b1',
          pageNumber: 1,
          extractedText: 'Định nghĩa chuyển động thẳng đều. '.repeat(25),
          textType: 'paragraph',
          confidence: 0.95,
        },
        {
          blockId: 'p1_b2',
          pageNumber: 1,
          extractedText: 'Công thức tính quãng đường s = v.t. '.repeat(25),
          textType: 'formula',
          confidence: 0.95,
        },
      ],
    },
    {
      pageNumber: 2,
      rawText: 'Block 3',
      ocrAverageConfidence: 0.95,
      blocks: [
        {
          blockId: 'p2_b1',
          pageNumber: 2,
          extractedText: 'Phương trình chuyển động x = x0 + v.t. '.repeat(35),
          textType: 'paragraph',
          confidence: 0.95,
        },
      ],
    },
  ];

  const single = splitPagesIntoBalancedParts(pages, 1, true);
  assert.equal(single.length, 1);
  assert.ok(single[0].formattedBlocks.includes('p1_b1'));
  assert.ok(single[0].formattedBlocks.includes('p2_b1'));

  const split = splitPagesIntoBalancedParts(pages, 2, true);
  assert.equal(split.length, 2);
  assert.equal(split[0].partIndex, 1);
  assert.equal(split[1].partIndex, 2);
  assert.ok(split[0].formattedBlocks.includes('p1_b1'));
  assert.ok(split[1].formattedBlocks.includes('p2_b1'));
});

test('splitPagesIntoBalancedParts splits a single long block cleanly into 2 parts', () => {
  const longBlockText = Array.from(
    { length: 20 },
    (_, idx) => `Câu ${idx + 1}: Kiến thức trọng tâm môn Vật lý lớp 10 về động học chất điểm.`
  ).join('\n');

  const pages: ExtractedPage[] = [
    {
      pageNumber: 1,
      rawText: longBlockText,
      ocrAverageConfidence: 0.96,
      blocks: [
        {
          blockId: 'p1_b1',
          pageNumber: 1,
          extractedText: longBlockText,
          textType: 'paragraph',
          confidence: 0.96,
        },
      ],
    },
  ];

  const parts = splitPagesIntoBalancedParts(pages, 2, true);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].formattedBlocks.includes('Câu 1:'));
  assert.ok(parts[1].formattedBlocks.includes('Câu 20:'));
  assert.ok(parts[0].formattedBlocks.includes('[blockId=p1_b1'));
  assert.ok(parts[1].formattedBlocks.includes('[blockId=p1_b1'));
});

test('splitItemsIntoBalancedParts splits claims cleanly for 1 or 2 verification APIs', () => {
  const claims = ['c1', 'c2', 'c3', 'c4', 'c5'];
  assert.deepEqual(splitItemsIntoBalancedParts(claims, 1), [claims]);

  const twoParts = splitItemsIntoBalancedParts(claims, 2);
  assert.equal(twoParts.length, 2);
  assert.deepEqual([...twoParts[0], ...twoParts[1]], claims);
  assert.ok(twoParts[0].length > 0 && twoParts[1].length > 0);

  // Single item cannot be split into 2 non-empty batches
  assert.deepEqual(splitItemsIntoBalancedParts(['only_one'], 2), [['only_one']]);
  assert.deepEqual(splitItemsIntoBalancedParts([], 2), []);
});

test('mergeCoverageItemsFromParts prefers stronger coverage status across 2 grading halves', () => {
  const part1 = [
    {
      criterionId: 'KT01',
      concept: 'Carbohydrate',
      chapter: 'Chương 2',
      importanceWeight: 3,
      status: 'COVERED',
      suggestedAddition: '',
      referenceExcerpt: 'SGK Tr.28',
      matchedChunkId: 'c1',
    },
    {
      criterionId: 'KT02',
      concept: 'Protein',
      chapter: 'Chương 2',
      importanceWeight: 3,
      status: 'MISSING',
      suggestedAddition: 'Cần bổ sung cấu tạo protein',
      referenceExcerpt: 'SGK Tr.32',
    },
  ];
  const part2 = [
    {
      criterionId: 'KT01',
      concept: 'Carbohydrate',
      chapter: 'Chương 2',
      importanceWeight: 3,
      status: 'MISSING',
      suggestedAddition: 'Thiếu ở phần 2',
      referenceExcerpt: 'SGK Tr.28',
    },
    {
      criterionId: 'KT02',
      concept: 'Protein',
      chapter: 'Chương 2',
      importanceWeight: 3,
      status: 'PARTIALLY_COVERED',
      suggestedAddition: 'Thiếu 4 bậc cấu trúc',
      referenceExcerpt: 'SGK Tr.32',
      matchedChunkId: 'c2',
    },
  ];

  const merged = mergeCoverageItemsFromParts([part1, part2]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].criterionId, 'KT01');
  assert.equal(merged[0].status, 'COVERED');
  assert.equal(merged[1].criterionId, 'KT02');
  assert.equal(merged[1].status, 'PARTIALLY_COVERED');
  assert.equal(merged[1].matchedChunkId, 'c2');
});

test('dedupeByNormalizedKey deduplicates merged strengths/weaknesses/suggestions', () => {
  const deduped = dedupeByNormalizedKey(
    [
      { title: 'Công thức chuẩn', detail: 'a' },
      { title: '  công thức   chuẩn ', detail: 'b' },
      { title: 'Trình bày rõ', detail: 'c' },
    ],
    (x) => x.title,
    5
  );
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].detail, 'a');
  assert.equal(deduped[1].title, 'Trình bày rõ');
});
