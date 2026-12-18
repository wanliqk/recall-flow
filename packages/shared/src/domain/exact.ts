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

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_SMALL_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const CN_BIG_UNITS: Record<string, number> = { 万: 10000, 亿: 100000000 };
const CN_NUMERAL_RUN_REGEX = /[零〇一二两三四五六七八九十][零〇一二两三四五六七八九十百千万亿]*/g;

function parseChineseNumeralRun(token: string): string {
  // Pure digit sequence without unit chars (e.g. "二零二六" -> "2026", "三" -> "3")
  if (!/[十百千万亿]/.test(token)) {
    return Array.from(token)
      .map((ch) => String(CN_DIGITS[ch] ?? ch))
      .join('');
  }

  let total = 0;
  let section = 0;
  let num = 0;
  let hasNum = false;

  for (const ch of Array.from(token)) {
    if (ch in CN_DIGITS) {
      num = CN_DIGITS[ch]!;
      hasNum = true;
    } else if (ch in CN_SMALL_UNITS) {
      const unit = CN_SMALL_UNITS[ch]!;
      if (!hasNum) {
        if (ch === '十') {
          num = 1;
        } else {
          return token;
        }
      }
      section += num * unit;
      num = 0;
      hasNum = false;
    } else if (ch in CN_BIG_UNITS) {
      const bigUnit = CN_BIG_UNITS[ch]!;
      section += num;
      if (section === 0) {
        return token;
      }
      total += section * bigUnit;
      section = 0;
      num = 0;
      hasNum = false;
    }
  }

  return String(total + section + num);
}

/**
 * Converts standard Chinese numerals into Arabic digits for equivalence matching
 * (e.g. "六十家门店" -> "60家门店", "二零二六" -> "2026", "十五" -> "15").
 */
export function normalizeChineseNumerals(input: string): string {
  return input.replace(CN_NUMERAL_RUN_REGEX, (match) => parseChineseNumeralRun(match));
}

/**
 * Normalizes text for exact recall comparison:
 * - Strips leading list numbering/bullets (only at the start)
 * - NFKC normalization (e.g. fullwidth digits -> ASCII digits)
 * - Removes whitespace and Chinese/English punctuation/symbols
 * - Converts Chinese numerals to Arabic digits (e.g. "六十" <-> "60")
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
  const stripped = text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
  return normalizeChineseNumerals(stripped);
}

function stripLeadingMarkers(input: string): { prefix: string; rest: string } {
  let rest = input;
  let prefix = '';
  // Trim leading whitespace into prefix
  const wsMatch = rest.match(/^\s+/);
  if (wsMatch) {
    prefix += wsMatch[0];
    rest = rest.slice(wsMatch[0].length);
  }
  while (LEADING_MARKER_REGEX.test(rest)) {
    const m = rest.match(LEADING_MARKER_REGEX);
    if (!m) break;
    prefix += m[0];
    rest = rest.slice(m[0].length);
  }
  return { prefix, rest };
}

interface IndexedCharUnit {
  norm: string;
  orig: string;
}

function toNormalizedUnits(input: string): {
  units: IndexedCharUnit[];
  // For expected reconstruction: sequence of either a passthrough string or a unit index
  slots: Array<{ kind: 'passthrough'; text: string } | { kind: 'unit'; unitIndex: number }>;
} {
  const { prefix, rest } = stripLeadingMarkers(input);
  const units: IndexedCharUnit[] = [];
  const slots: Array<{ kind: 'passthrough'; text: string } | { kind: 'unit'; unitIndex: number }> =
    [];

  if (prefix) {
    slots.push({ kind: 'passthrough', text: prefix });
  }

  // Walk through `rest`, treating contiguous Chinese numeral runs as unified normalized units
  let cursor = 0;
  CN_NUMERAL_RUN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushPlainText = (segment: string) => {
    for (const origCh of Array.from(segment)) {
      const normStr = origCh
        .normalize('NFKC')
        .replace(/[\s\p{P}\p{S}]+/gu, '')
        .toLowerCase();

      if (normStr.length === 0) {
        slots.push({ kind: 'passthrough', text: origCh });
        continue;
      }

      const normChars = Array.from(normStr);
      for (let k = 0; k < normChars.length; k++) {
        const unitIndex = units.length;
        units.push({
          norm: normChars[k]!,
          orig: k === 0 ? origCh : '',
        });
        slots.push({ kind: 'unit', unitIndex });
      }
    }
  };

  while ((match = CN_NUMERAL_RUN_REGEX.exec(rest)) !== null) {
    if (match.index > cursor) {
      pushPlainText(rest.slice(cursor, match.index));
    }
    const rawNumeral = match[0];
    const arabic = parseChineseNumeralRun(rawNumeral);
    const normChars = Array.from(arabic);
    for (let k = 0; k < normChars.length; k++) {
      const unitIndex = units.length;
      units.push({
        norm: normChars[k]!,
        orig: k === 0 ? rawNumeral : '',
      });
      slots.push({ kind: 'unit', unitIndex });
    }
    cursor = match.index + rawNumeral.length;
  }

  if (cursor < rest.length) {
    pushPlainText(rest.slice(cursor));
  }

  return { units, slots };
}

/**
 * Computes a character-level LCS diff between expected & actual lines while preserving
 * expected's original punctuation, spaces, and casing for readability.
 * - 'equal': matched characters (plus surrounding original punctuation/spaces)
 * - 'missing': characters present in expected but missed by user
 * - 'extra': extra/wrong characters typed by user
 */
export function computeExactLineDiff(expected: string, actual: string): ExactDiffToken[] {
  const exp = toNormalizedUnits(expected);
  const act = toNormalizedUnits(actual);
  const a = exp.units;
  const b = act.units;

  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return [{ type: 'extra', text: actual.trim() }];
  if (b.length === 0) return [{ type: 'missing', text: expected }];

  // Guard against extreme lengths (> 600 normalized chars per line) to keep DP fast
  if (a.length > 600 || b.length > 600) {
    return [
      { type: 'missing', text: expected },
      { type: 'extra', text: actual },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i]!.norm === b[j]!.norm) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  // Record unit match status and any extra text inserted before each expected unit index (0..m)
  const unitMatched = new Array<boolean>(m).fill(false);
  const extrasBefore: string[][] = Array.from({ length: m + 1 }, () => []);

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i]!.norm === b[j]!.norm) {
      unitMatched[i] = true;
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      unitMatched[i] = false;
      i++;
    } else {
      extrasBefore[i]!.push(b[j]!.orig);
      j++;
    }
  }
  while (i < m) {
    unitMatched[i] = false;
    i++;
  }
  while (j < n) {
    extrasBefore[m]!.push(b[j]!.orig);
    j++;
  }

  // Reconstruct readable tokens preserving expected's punctuation, spaces, and casing
  const tokens: ExactDiffToken[] = [];
  const pushToken = (type: ExactDiffToken['type'], text: string) => {
    if (!text) return;
    const last = tokens[tokens.length - 1];
    if (last && last.type === type) {
      last.text += text;
    } else {
      tokens.push({ type, text });
    }
  };

  let prevUnitIdx = -1;
  for (let s = 0; s < exp.slots.length; s++) {
    const slot = exp.slots[s]!;
    if (slot.kind === 'passthrough') {
      // Find next unit index to decide if punctuation sits inside a continuous missing span
      let nextUnitIdx = -1;
      for (let k = s + 1; k < exp.slots.length; k++) {
        const nextSlot = exp.slots[k]!;
        if (nextSlot.kind === 'unit') {
          nextUnitIdx = nextSlot.unitIndex;
          break;
        }
      }
      const inMissingSpan =
        prevUnitIdx >= 0 &&
        nextUnitIdx >= 0 &&
        !unitMatched[prevUnitIdx] &&
        !unitMatched[nextUnitIdx];
      pushToken(inMissingSpan ? 'missing' : 'equal', slot.text);
    } else {
      const idx = slot.unitIndex;
      const extras = extrasBefore[idx];
      if (extras && extras.length > 0) {
        pushToken('extra', extras.join(''));
      }
      pushToken(unitMatched[idx] ? 'equal' : 'missing', a[idx]!.orig);
      prevUnitIdx = idx;
    }
  }

  const trailingExtras = extrasBefore[m];
  if (trailingExtras && trailingExtras.length > 0) {
    pushToken('extra', trailingExtras.join(''));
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

function judgeContinuousOrdered(
  expectedItems: string[],
  expectedNorm: string[],
  actualItems: string[],
  actualNorm: string[],
): ExactJudgeResult | null {
  const expectedJoined = expectedNorm.join('');
  const actualJoinedNorm = actualNorm.join('');

  // Fast path: 100% exact continuous match across fewer lines (e.g. single line without line breaks)
  if (expectedJoined.length > 0 && actualJoinedNorm === expectedJoined) {
    return {
      passed: true,
      matchedCount: expectedItems.length,
      totalCount: expectedItems.length,
      ordered: true,
      itemResults: expectedItems.map((expected, index) => ({
        index,
        expected,
        actual: expected,
        matched: true,
      })),
      extraItems: [],
    };
  }

  // Only align partial/imperfect single-line continuous input when it spans beyond item 0
  if (actualItems.length !== 1 || actualJoinedNorm.length <= (expectedNorm[0]?.length ?? 0)) {
    return null;
  }

  const perItemExp = expectedItems.map((item) => toNormalizedUnits(item));
  const flatExpUnits: IndexedCharUnit[] = [];
  const itemRanges: Array<{ start: number; end: number }> = [];
  for (const exp of perItemExp) {
    const start = flatExpUnits.length;
    for (const u of exp.units) {
      flatExpUnits.push(u);
    }
    itemRanges.push({ start, end: flatExpUnits.length });
  }

  const act = toNormalizedUnits(actualItems[0]!);
  const a = flatExpUnits;
  const b = act.units;
  const m = a.length;
  const n = b.length;

  if (m === 0 || n === 0 || m > 1200 || n > 1200) {
    return null;
  }

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i]!.norm === b[j]!.norm) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const unitMatched = new Array<boolean>(m).fill(false);
  const extrasBefore: string[][] = Array.from({ length: m + 1 }, () => []);

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i]!.norm === b[j]!.norm) {
      unitMatched[i] = true;
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      unitMatched[i] = false;
      i++;
    } else {
      extrasBefore[i]!.push(b[j]!.orig);
      j++;
    }
  }
  while (i < m) {
    unitMatched[i] = false;
    i++;
  }
  while (j < n) {
    extrasBefore[m]!.push(b[j]!.orig);
    j++;
  }

  const itemResults: ExactItemResult[] = expectedItems.map((expected, itemIdx) => {
    const exp = perItemExp[itemIdx]!;
    const range = itemRanges[itemIdx]!;
    const isLast = itemIdx === expectedItems.length - 1;

    const tokens: ExactDiffToken[] = [];
    const pushToken = (type: ExactDiffToken['type'], text: string) => {
      if (!text) return;
      const last = tokens[tokens.length - 1];
      if (last && last.type === type) {
        last.text += text;
      } else {
        tokens.push({ type, text });
      }
    };

    let matchedUnitsInItem = 0;
    let hasExtrasInItem = false;
    let prevAbsUnit = -1;

    for (let s = 0; s < exp.slots.length; s++) {
      const slot = exp.slots[s]!;
      if (slot.kind === 'passthrough') {
        let nextAbsUnit = -1;
        for (let k = s + 1; k < exp.slots.length; k++) {
          const nextSlot = exp.slots[k]!;
          if (nextSlot.kind === 'unit') {
            nextAbsUnit = range.start + nextSlot.unitIndex;
            break;
          }
        }
        const inMissingSpan =
          prevAbsUnit >= 0 &&
          nextAbsUnit >= 0 &&
          !unitMatched[prevAbsUnit] &&
          !unitMatched[nextAbsUnit];
        pushToken(inMissingSpan ? 'missing' : 'equal', slot.text);
      } else {
        const absIdx = range.start + slot.unitIndex;
        const extras = extrasBefore[absIdx];
        if (extras && extras.length > 0) {
          hasExtrasInItem = true;
          pushToken('extra', extras.join(''));
        }
        if (unitMatched[absIdx]) {
          matchedUnitsInItem += 1;
          pushToken('equal', a[absIdx]!.orig);
        } else {
          pushToken('missing', a[absIdx]!.orig);
        }
        prevAbsUnit = absIdx;
      }
    }

    if (isLast && extrasBefore[m]!.length > 0) {
      hasExtrasInItem = true;
      pushToken('extra', extrasBefore[m]!.join(''));
    }

    const totalUnitsInItem = range.end - range.start;
    const matched = totalUnitsInItem > 0 && matchedUnitsInItem === totalUnitsInItem && !hasExtrasInItem;

    if (matched) {
      return {
        index: itemIdx,
        expected,
        actual: expected,
        matched: true,
      };
    }

    if (matchedUnitsInItem === 0 && !hasExtrasInItem) {
      return {
        index: itemIdx,
        expected,
        actual: null,
        matched: false,
      };
    }

    return {
      index: itemIdx,
      expected,
      actual: actualItems[0]!,
      matched: false,
      diff: tokens,
    };
  });

  const matchedCount = itemResults.filter((r) => r.matched).length;
  return {
    passed: expectedItems.length > 0 && matchedCount === expectedItems.length,
    matchedCount,
    totalCount: expectedItems.length,
    ordered: true,
    itemResults,
    extraItems: [],
  };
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
    if (
      expectedItems.length > 1 &&
      actualItems.length > 0 &&
      actualItems.length < expectedItems.length
    ) {
      const continuousResult = judgeContinuousOrdered(
        expectedItems,
        expectedNorm,
        actualItems,
        actualNorm,
      );
      if (continuousResult) {
        return continuousResult;
      }
    }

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
