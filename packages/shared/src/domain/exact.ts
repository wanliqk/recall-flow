export interface ExactDiffToken {
  type: 'equal' | 'missing' | 'extra';
  text: string;
}

export interface ExactItemResult {
  index: number;
  expected: string;
  actual: string | null;
  matched: boolean;
  diff?: ExactDiffToken[];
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
 * - Strips leading list numbering/bullets (only at the start)
 * - NFKC normalization (e.g. fullwidth digits -> ASCII digits)
 * - Removes whitespace and Chinese/English punctuation/symbols
 * - Strictly preserves all letters, CJK characters, and digits (ASCII case-insensitive)
 */
export function normalizeExactText(input: string): string {
  let text = input.trim();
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

/**
 * Computes a character-level LCS diff between normalized expected & actual lines.
 * - 'equal': matched characters
 * - 'missing': characters present in expected but missed by user
 * - 'extra': extra/wrong characters typed by user
 */
export function computeExactLineDiff(expected: string, actual: string): ExactDiffToken[] {
  const a = Array.from(normalizeExactText(expected));
  const b = Array.from(normalizeExactText(actual));

  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return [{ type: 'extra', text: b.join('') }];
  if (b.length === 0) return [{ type: 'missing', text: a.join('') }];

  // Guard against extreme lengths (> 600 chars per line) to keep DP fast
  if (a.length > 600 || b.length > 600) {
    return [
      { type: 'missing', text: a.join('') },
      { type: 'extra', text: b.join('') },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const tokens: ExactDiffToken[] = [];
  const pushToken = (type: ExactDiffToken['type'], ch: string) => {
    const last = tokens[tokens.length - 1];
    if (last && last.type === type) {
      last.text += ch;
    } else {
      tokens.push({ type, text: ch });
    }
  };

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pushToken('equal', a[i]!);
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      pushToken('missing', a[i]!);
      i++;
    } else {
      pushToken('extra', b[j]!);
      j++;
    }
  }
  while (i < m) {
    pushToken('missing', a[i]!);
    i++;
  }
  while (j < n) {
    pushToken('extra', b[j]!);
    j++;
  }

  return tokens;
}

export function splitExactInput(input: string | string[]): string[] {
  const rawLines = Array.isArray(input) ? input : input.split(/\r?\n/);
  return rawLines.map((line) => line.trim()).filter((line) => line.length > 0);
}

/**
 * Splits long prose/paragraphs into working-memory-friendly semantic clauses (~12-30 chars each):
 * - Preserves existing line breaks
 * - Splits long lines by sentence terminators (。！？!?；;) first, then pause punctuation (，,：:)
 * - Greedily merges overly short fragments (e.g. "另外" / "谢谢") so clauses stay natural
 */
export function splitTextIntoSemanticClauses(
  input: string,
  options?: { targetMaxChars?: number; minClauseChars?: number },
): string[] {
  const targetMax = Math.max(12, options?.targetMaxChars ?? 30);
  const minChars = Math.max(4, options?.minClauseChars ?? 8);

  const paragraphs = input
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const result: string[] = [];

  for (const para of paragraphs) {
    if (para.length <= targetMax) {
      result.push(para);
      continue;
    }

    // 1. Split by sentence terminators while keeping punctuation attached
    const sentences = para
      .split(/(?<=[。！？!?；;])/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const paraClauses: string[] = [];

    for (const sentence of sentences) {
      if (sentence.length <= targetMax) {
        paraClauses.push(sentence);
        continue;
      }

      // 2. Split long sentence by secondary pause punctuation (commas / colons, avoiding enumeration 、)
      const pieces = sentence
        .split(/(?<=[，,：:])/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      let buffer = '';
      for (const piece of pieces) {
        if (!buffer) {
          buffer = piece;
        } else if (buffer.length + piece.length <= targetMax || buffer.length < minChars) {
          buffer += piece;
        } else {
          paraClauses.push(buffer);
          buffer = piece;
        }
      }
      if (buffer) {
        paraClauses.push(buffer);
      }
    }

    // 3. Merge tiny trailing/orphan fragments into adjacent clause
    const merged: string[] = [];
    for (const clause of paraClauses) {
      const cleanLen = clause.replace(/[\s\p{P}\p{S}]+/gu, '').length;
      if (merged.length > 0 && cleanLen < minChars) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}${clause}`;
      } else {
        merged.push(clause);
      }
    }

    result.push(...merged);
  }

  return result;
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
      return {
        index,
        expected,
        actual,
        matched,
        ...(!matched && actual !== null ? { diff: computeExactLineDiff(expected, actual) } : {}),
      };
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
