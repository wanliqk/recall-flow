export interface ExactItemResult {
  index: number;
  expected: string;
  actual: string | null;
  matched: boolean;
}

export interface ExactJudgeResult {
  passed: boolean;
  matchedCount: number;
  totalCount: number;
  ordered: boolean;
  itemResults: ExactItemResult[];
  extraItems: string[];
}

const LEADING_MARKER_REGEX =
  /^\s*(?:(?:\d{1,3}|[一二三四五六七八九十]+)\s*[.、)）:：]|[(（]\s*(?:\d{1,3}|[一二三四五六七八九十]+)\s*[)）]|[-*•·▪▸►]|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳])\s*/u;

/**
 * Normalizes text for exact recall comparison:
 * - NFKC normalization (e.g. fullwidth digits -> ASCII digits)
 * - Strips leading list numbering/bullets (only at the start)
 * - Removes whitespace and Chinese/English punctuation/symbols
 * - Strictly preserves all letters, CJK characters, and digits (ASCII case-insensitive)
 */
export function normalizeExactText(input: string): string {
  let text = input.trim();
  // Strip repeated leading markers (including circled numbers ①..⑳ before NFKC turns them into digits)
  while (LEADING_MARKER_REGEX.test(text)) {
    text = text.replace(LEADING_MARKER_REGEX, '');
  }
  text = text.normalize('NFKC').trim();
  while (LEADING_MARKER_REGEX.test(text)) {
    text = text.replace(LEADING_MARKER_REGEX, '');
  }
  return text
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

export function splitExactInput(input: string | string[]): string[] {
  const rawLines = Array.isArray(input) ? input : input.split(/\r?\n/);
  return rawLines.map((line) => line.trim()).filter((line) => line.length > 0);
}

export function judgeExactAnswer(
  expectedItems: string[],
  userInput: string | string[],
  ordered = true,
): ExactJudgeResult {
  const actualItems = splitExactInput(userInput);
  const expectedNorm = expectedItems.map(normalizeExactText);
  const actualNorm = actualItems.map(normalizeExactText);

  if (ordered) {
    const itemResults: ExactItemResult[] = expectedItems.map((expected, index) => {
      const actual = actualItems[index] ?? null;
      const matched = actual !== null && expectedNorm[index] === actualNorm[index];
      return { index, expected, actual, matched };
    });

    const extraItems = actualItems.slice(expectedItems.length);
    const matchedCount = itemResults.filter((r) => r.matched).length;
    const passed =
      expectedItems.length > 0 &&
      actualItems.length === expectedItems.length &&
      matchedCount === expectedItems.length;

    return {
      passed,
      matchedCount,
      totalCount: expectedItems.length,
      ordered: true,
      itemResults,
      extraItems,
    };
  }

  // Unordered multiset comparison
  const usedActualIndices = new Set<number>();
  const itemResults: ExactItemResult[] = expectedItems.map((expected, index) => {
    const norm = expectedNorm[index];
    let foundIdx = -1;
    for (let i = 0; i < actualNorm.length; i++) {
      if (!usedActualIndices.has(i) && actualNorm[i] === norm) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx !== -1) {
      usedActualIndices.add(foundIdx);
      return {
        index,
        expected,
        actual: actualItems[foundIdx] ?? null,
        matched: true,
      };
    }
    return {
      index,
      expected,
      actual: null,
      matched: false,
    };
  });

  const extraItems = actualItems.filter((_, idx) => !usedActualIndices.has(idx));
  const matchedCount = itemResults.filter((r) => r.matched).length;
  const passed =
    expectedItems.length > 0 &&
    actualItems.length === expectedItems.length &&
    matchedCount === expectedItems.length;

  return {
    passed,
    matchedCount,
    totalCount: expectedItems.length,
    ordered: false,
    itemResults,
    extraItems,
  };
}
