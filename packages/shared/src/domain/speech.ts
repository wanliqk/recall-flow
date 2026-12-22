import { pinyin } from 'pinyin-pro';
import type { SpeechSection } from '../schemas/card.js';
import { normalizeExactText } from './exact.js';

export interface SpeechFuzzyMatch {
  keyword: string;
  matchType: 'homophone' | 'typo';
}

export interface SpeechParagraphResult {
  index: number;
  text: string;
  matchedKeywords: string[];
  missedKeywords: string[];
  fuzzyMatches?: SpeechFuzzyMatch[];
  coverage: number;
  passed: boolean;
}

export interface SpeechJudgeResult {
  passed: boolean;
  coverage: number;
  matchedCount: number;
  totalCount: number;
  usedKeywordMode: boolean;
  paragraphResults: SpeechParagraphResult[];
}

const CJK_CHAR_RE = /^[\u4e00-\u9fff]$/;
const singleCharPinyinCache = new Map<string, Set<string>>();

function isCjkChar(ch: string): boolean {
  return CJK_CHAR_RE.test(ch);
}

function getCharPinyinSet(ch: string): Set<string> {
  const cached = singleCharPinyinCache.get(ch);
  if (cached) return cached;
  const list = pinyin(ch, { toneType: 'none', multiple: true, type: 'array' })
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const set = new Set(list);
  singleCharPinyinCache.set(ch, set);
  return set;
}

function extractDigitSignature(str: string): string {
  return (str.match(/\d+/g) ?? []).join('#');
}

function isAdjacentTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a === b) return false;
  let foundSwap = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      if (
        !foundSwap &&
        i + 1 < a.length &&
        a[i] === b[i + 1] &&
        a[i + 1] === b[i]
      ) {
        foundSwap = true;
        i += 1;
      } else {
        return false;
      }
    }
  }
  return foundSwap;
}

/**
 * Checks whether two strings are within Damerau-Levenshtein distance <= 1
 * (1 substitution, 1 insertion, 1 deletion, or 1 adjacent transposition),
 * while strictly requiring all digit sequences to match identically.
 */
function isWithinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;
  if (extractDigitSignature(a) !== extractDigitSignature(b)) return false;

  if (lenA === lenB) {
    let diffs = 0;
    for (let i = 0; i < lenA; i++) {
      if (a[i] !== b[i]) {
        // Adjacent transposition (e.g. "dokcer" <-> "docker")
        if (
          diffs === 0 &&
          i + 1 < lenA &&
          a[i] === b[i + 1] &&
          a[i + 1] === b[i]
        ) {
          diffs = 1;
          i += 1;
        } else {
          diffs += 1;
          if (diffs > 1) return false;
        }
      }
    }
    return diffs <= 1;
  }

  // Insertion / deletion (lengths differ by 1)
  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else {
      if (skipped) return false;
      skipped = true;
      j += 1;
    }
  }
  return true;
}

export interface SpeechAnchorMatchRange {
  start: number;
  end: number;
  matchType: 'exact' | 'homophone' | 'typo';
}

interface SpokenIndexContext {
  norm: string;
  chars: string[];
  contextPinyins: string[];
  colloquialText: string;
  colloquialIndexMap: number[];
}

const DEMONSTRATIVE_PREFIX_RE = /^[上下这那另每某]$/;
const COLLOQUIAL_PAIR_MAP: Record<string, string> = {
  已: '经',
  能: '够',
  可: '以',
  并: '且',
};

/**
 * Normalizes natural Chinese spoken variants into a compact canonical form while preserving
 * exact character-index mapping back to the input string:
 * 1) Optional colloquial "一" (normalized to "1") after demonstratives (上/下/这/那/另/每/某 + 1 + CJK),
 *    e.g. "上1家公司" <-> "上家公司", "这1个项目" <-> "这个项目" (strictly leaves "上10家", "上2家", "1年" untouched).
 * 2) Common spoken single/double-syllable functional pairs before a CJK char:
 *    "已经" <-> "已", "能够" <-> "能", "可以" <-> "可", "并且" <-> "并", "以及" <-> "及".
 */
function normalizeSpeechColloquial(str: string): {
  text: string;
  indexMap: number[];
} {
  const chars = Array.from(str);
  let text = '';
  const indexMap: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (
      ch === '1' &&
      i > 0 &&
      i + 1 < chars.length &&
      DEMONSTRATIVE_PREFIX_RE.test(chars[i - 1]!) &&
      isCjkChar(chars[i + 1]!)
    ) {
      continue;
    }
    if (
      i + 2 < chars.length &&
      COLLOQUIAL_PAIR_MAP[ch] === chars[i + 1] &&
      isCjkChar(chars[i + 2]!)
    ) {
      text += ch;
      indexMap.push(i);
      i += 1;
      continue;
    }
    if (ch === '以' && i + 2 < chars.length && chars[i + 1] === '及' && isCjkChar(chars[i + 2]!)) {
      continue;
    }
    text += ch;
    indexMap.push(i);
  }
  return { text, indexMap };
}

function createSpokenContext(normalizedSpoken: string): SpokenIndexContext {
  const chars = Array.from(normalizedSpoken);
  const contextPinyins =
    chars.length > 0
      ? pinyin(normalizedSpoken, { toneType: 'none', type: 'array' }).map((p) =>
          p.trim().toLowerCase(),
        )
      : [];
  const colloquial = normalizeSpeechColloquial(normalizedSpoken);
  return {
    norm: normalizedSpoken,
    chars,
    contextPinyins,
    colloquialText: colloquial.text,
    colloquialIndexMap: colloquial.indexMap,
  };
}

function matchAnchorWithContext(
  spoken: SpokenIndexContext,
  kwNorm: string,
): SpeechAnchorMatchRange | null {
  if (!kwNorm || !spoken.norm) return null;

  // 1. Exact substring match
  const exactIdx = spoken.norm.indexOf(kwNorm);
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + kwNorm.length, matchType: 'exact' };
  }

  // 1b. Colloquial spoken equivalence (e.g. "上一家公司" <-> "上家公司", "已上线" <-> "已经上线", "可落地" <-> "可以落地")
  const kwColloquial = normalizeSpeechColloquial(kwNorm).text;
  if (
    kwColloquial &&
    (kwColloquial !== kwNorm || spoken.colloquialText !== spoken.norm)
  ) {
    const colIdx = spoken.colloquialText.indexOf(kwColloquial);
    if (colIdx !== -1) {
      const start = spoken.colloquialIndexMap[colIdx]!;
      const end = spoken.colloquialIndexMap[colIdx + kwColloquial.length - 1]! + 1;
      return { start, end, matchType: 'exact' };
    }
  }

  const kwChars = Array.from(kwNorm);
  const kwLen = kwChars.length;
  const cjkCount = kwChars.filter(isCjkChar).length;

  // 2. Chinese homophone pinyin match (requires >= 2 CJK chars; non-CJK chars & digits MUST match identically)
  if (cjkCount >= 2 && spoken.chars.length >= kwLen) {
    const kwContextPinyins = pinyin(kwNorm, { toneType: 'none', type: 'array' }).map((p) =>
      p.trim().toLowerCase(),
    );
    const kwCharPySets = kwChars.map((ch, idx) => {
      if (!isCjkChar(ch)) return null;
      const ctxPy = kwContextPinyins[idx];
      return ctxPy ? new Set([ctxPy]) : getCharPinyinSet(ch);
    });

    for (let i = 0; i <= spoken.chars.length - kwLen; i++) {
      let allMatch = true;
      for (let j = 0; j < kwLen; j++) {
        const kwCh = kwChars[j]!;
        const spCh = spoken.chars[i + j]!;
        if (kwCh === spCh) continue;

        if (!isCjkChar(kwCh) || !isCjkChar(spCh)) {
          allMatch = false;
          break;
        }

        const targetPySet = kwCharPySets[j]!;
        const spCtxPy = spoken.contextPinyins[i + j];
        let pyMatched = Boolean(spCtxPy && targetPySet.has(spCtxPy));
        if (!pyMatched) {
          const spAllPys = getCharPinyinSet(spCh);
          for (const targetPy of targetPySet) {
            if (spAllPys.has(targetPy)) {
              pyMatched = true;
              break;
            }
          }
        }
        if (!pyMatched) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        return { start: i, end: i + kwLen, matchType: 'homophone' };
      }
    }
  }

  // 3. Long-term 1-edit-distance typo tolerance:
  //    - CJK terms: length >= 4
  //    - Pure ASCII terms: length >= 6 (strictly excludes short abbreviations like RAG/MCP/TCP/QPS)
  //    - Digits inside the window MUST match 100% identically
  const eligibleForTypo = cjkCount > 0 ? kwLen >= 4 : /^[a-z0-9]+$/.test(kwNorm) && kwLen >= 6;
  if (eligibleForTypo && spoken.chars.length >= kwLen - 1) {
    // Check same-length first (substitution/transposition), then len-1 (omission), then len+1 (extra char)
    const candidateLengths = [kwLen, kwLen - 1, kwLen + 1];
    for (const winLen of candidateLengths) {
      if (winLen <= 0 || winLen > spoken.chars.length) continue;
      for (let i = 0; i <= spoken.chars.length - winLen; i++) {
        const slice = spoken.chars.slice(i, i + winLen).join('');
        if (isWithinOneEdit(kwNorm, slice)) {
          return { start: i, end: i + winLen, matchType: 'typo' };
        }
      }
    }
  }

  // 3b. 5-letter pure ASCII words: tolerate ONLY standalone adjacent-letter transposition
  //     (e.g. "Agent" <-> "agnet", "React" <-> "raect"), while strictly rejecting
  //     substitutions/omissions/insertions, embedded substrings (e.g. "magnet"), digits, and <= 4-letter abbreviations.
  if (cjkCount === 0 && /^[a-z]{5}$/.test(kwNorm) && spoken.chars.length >= 5) {
    for (let i = 0; i <= spoken.chars.length - 5; i++) {
      const prevCh = i > 0 ? spoken.chars[i - 1]! : '';
      const nextCh = i + 5 < spoken.chars.length ? spoken.chars[i + 5]! : '';
      if (/[a-z]/.test(prevCh) || /[a-z]/.test(nextCh)) continue;
      const slice = spoken.chars.slice(i, i + 5).join('');
      if (isAdjacentTransposition(kwNorm, slice)) {
        return { start: i, end: i + 5, matchType: 'typo' };
      }
    }
  }

  return null;
}

/**
 * Finds the matched span (in normalized-character coordinates) of a keyword inside normalized spoken text,
 * using the exact same 3-tier matcher (exact -> homophone -> long-term 1-edit typo).
 */
export function findSpeechAnchorMatch(
  normalizedSpoken: string,
  keyword: string,
): SpeechAnchorMatchRange | null {
  const kwNorm = normalizeExactText(keyword);
  if (!kwNorm || !normalizedSpoken) return null;
  const spoken = createSpokenContext(normalizedSpoken);
  return matchAnchorWithContext(spoken, kwNorm);
}

function charOverlapCoverage(expected: string, normalizedSpoken: string): number {
  const expChars = Array.from(normalizeExactText(expected));
  if (expChars.length === 0) return 1;
  if (!normalizedSpoken) return 0;

  // Subsequence coverage: counts how many expected characters appear in order in spoken text
  let j = 0;
  let matched = 0;
  for (let i = 0; i < expChars.length && j < normalizedSpoken.length; i++) {
    const found = normalizedSpoken.indexOf(expChars[i]!, j);
    if (found !== -1) {
      matched += 1;
      j = found + 1;
    }
  }
  return matched / expChars.length;
}

/**
 * Judges spoken/free-flow presentation recall against paragraph anchor keywords
 * (with automatic subsequence coverage fallback if a paragraph has no saved keywords).
 * Naturally tolerates omitted filler words (e.g. "和", "另外") and natural rephrasing,
 * while strictly checking that all key anchor concepts are covered.
 */
export function judgeSpeechAnswer(
  paragraphs: string[],
  keywords: string[][] = [],
  userSpeech: string,
  options?: { passThreshold?: number },
): SpeechJudgeResult {
  const passThreshold = options?.passThreshold ?? 0.9;
  const fallbackThreshold = options?.passThreshold ?? 0.75;
  const normalizedSpoken = normalizeExactText(userSpeech);
  const spokenCtx = createSpokenContext(normalizedSpoken);
  const hasAnyKeywords = paragraphs.some((_, idx) => (keywords[idx] ?? []).length > 0);

  let totalAnchors = 0;
  let matchedAnchors = 0;

  const paragraphResults: SpeechParagraphResult[] = paragraphs.map((text, index) => {
    const kwList = (keywords[index] ?? []).map((k) => k.trim()).filter(Boolean);

    if (kwList.length > 0) {
      const matchedKeywords: string[] = [];
      const missedKeywords: string[] = [];
      const fuzzyMatches: SpeechFuzzyMatch[] = [];

      for (const kw of kwList) {
        const kwNorm = normalizeExactText(kw);
        const match = kwNorm ? matchAnchorWithContext(spokenCtx, kwNorm) : null;
        if (match) {
          matchedKeywords.push(kw);
          if (match.matchType !== 'exact') {
            fuzzyMatches.push({ keyword: kw, matchType: match.matchType });
          }
        } else {
          missedKeywords.push(kw);
        }
      }

      totalAnchors += kwList.length;
      matchedAnchors += matchedKeywords.length;
      const coverage = matchedKeywords.length / kwList.length;

      return {
        index,
        text,
        matchedKeywords,
        missedKeywords,
        ...(fuzzyMatches.length > 0 ? { fuzzyMatches } : {}),
        coverage,
        passed: coverage >= passThreshold,
      };
    }

    // Fallback when paragraph has no explicit anchor keywords
    const coverage = charOverlapCoverage(text, normalizedSpoken);
    return {
      index,
      text,
      matchedKeywords: [],
      missedKeywords: [],
      coverage,
      passed: coverage >= fallbackThreshold,
    };
  });

  if (hasAnyKeywords && totalAnchors > 0) {
    const coverage = matchedAnchors / totalAnchors;
    return {
      passed: coverage >= passThreshold,
      coverage,
      matchedCount: matchedAnchors,
      totalCount: totalAnchors,
      usedKeywordMode: true,
      paragraphResults,
    };
  }

  const passedParagraphs = paragraphResults.filter((p) => p.passed).length;
  const avgCoverage =
    paragraphResults.length > 0
      ? paragraphResults.reduce((sum, p) => sum + p.coverage, 0) / paragraphResults.length
      : 0;

  return {
    passed: avgCoverage >= fallbackThreshold,
    coverage: avgCoverage,
    matchedCount: passedParagraphs,
    totalCount: paragraphResults.length,
    usedKeywordMode: false,
    paragraphResults,
  };
}

/**
 * Detects which paragraph index the learner is most likely currently stuck on
 * during sequential full-speech recall (0-latency, fully local).
 * Returns null if all paragraphs have already been covered.
 */
export function detectNextStuckParagraphIndex(
  paragraphs: string[],
  keywords: string[][] = [],
  userSpeech: string,
): number | null {
  if (paragraphs.length === 0) return null;
  if (!userSpeech.trim()) return 0;

  const res = judgeSpeechAnswer(paragraphs, keywords, userSpeech, { passThreshold: 0.75 });
  let lastProgressedIdx = -1;

  for (let i = 0; i < res.paragraphResults.length; i++) {
    const pr = res.paragraphResults[i]!;
    const hasProgress =
      pr.matchedKeywords.length > 0 || (pr.matchedKeywords.length === 0 && pr.coverage >= 0.35);
    if (hasProgress) {
      lastProgressedIdx = i;
    }
  }

  if (lastProgressedIdx === -1) return 0;

  const lastPr = res.paragraphResults[lastProgressedIdx]!;
  // Mid-sentence freeze: started this sentence but hasn't covered most of it yet
  if (lastPr.coverage < 0.75) {
    return lastProgressedIdx;
  }

  // Just finished sentence N -> stuck trying to start sentence N+1
  if (lastProgressedIdx + 1 < paragraphs.length) {
    return lastProgressedIdx + 1;
  }

  // Already reached the final sentence: check if an earlier sentence was skipped
  const earlierMissed = res.paragraphResults.find((pr) => !pr.passed);
  return earlierMissed ? earlierMissed.index : null;
}

/**
 * Extracts a minimal leading character cue (default 2 chars) to break
 * tip-of-the-tongue blocks without spoiling the sentence or full keyword.
 */
export function extractLeadingCueChars(paragraph: string, count = 2): string {
  const cleaned = paragraph
    .trim()
    .replace(
      /^(?:第[一二三四五六七八九十百千万0-9]+[条点段句]|[（(]?[0-9一二三四五六七八九十]+[)）\.、:：]|[①-⑳]|[-*•·])\s*/u,
      '',
    )
    .replace(/^[\s\p{P}\p{S}]+/u, '');
  if (!cleaned) return '';
  const chars = Array.from(cleaned);
  const take = Math.max(1, Math.min(count, chars.length));
  const head = chars.slice(0, take).join('');
  return chars.length > take ? `${head}…` : head;
}

/**
 * Counts approximate spoken character-equivalents in a speech script:
 * - Each CJK character = 1 unit
 * - Each ASCII word / number token = 2 units (average spoken syllable weight)
 */
export function countSpeechSpokenUnits(input: string | string[]): number {
  const joined = Array.isArray(input) ? input.join(' ') : input;
  const cjkMatches = joined.match(/[\u4e00-\u9fff]/g) ?? [];
  const asciiWordMatches = joined.match(/[A-Za-z0-9]+/g) ?? [];
  return cjkMatches.length + asciiWordMatches.length * 2;
}

/**
 * Estimates a realistic target oral delivery duration in seconds at ~220 spoken units/min,
 * rounded up to 15-second increments and clamped to [15, 600].
 */
export function estimateSpeechDurationSec(input: string | string[]): number {
  const units = countSpeechSpokenUnits(input);
  if (units <= 0) return 60;
  const rawSec = (units / 220) * 60;
  const rounded = Math.ceil(rawSec / 15) * 15;
  return Math.min(600, Math.max(15, rounded));
}

const SECTION_HEADER_RE = /^#{1,3}\s+(.+)$/;

/**
 * Parses speech editor text that may contain `## 模块名` headings into
 * flat paragraphs + contiguous semantic sections.
 */
export function parseSpeechDraftText(rawText: string): {
  paragraphs: string[];
  sections: SpeechSection[];
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const paragraphs: string[] = [];
  const sections: SpeechSection[] = [];
  let currentTitle: string | null = null;
  let currentStart = 0;

  const flushSection = () => {
    if (currentTitle !== null && paragraphs.length > currentStart) {
      sections.push({
        title: currentTitle,
        startIndex: currentStart,
        endIndex: paragraphs.length - 1,
      });
    }
  };

  for (const line of lines) {
    const match = SECTION_HEADER_RE.exec(line);
    if (match) {
      if (currentTitle === null && paragraphs.length > 0) {
        sections.push({
          title: '开篇',
          startIndex: 0,
          endIndex: paragraphs.length - 1,
        });
      } else {
        flushSection();
      }
      currentTitle = match[1]!.trim().slice(0, 40);
      currentStart = paragraphs.length;
    } else {
      paragraphs.push(line);
    }
  }

  flushSection();

  return {
    paragraphs,
    sections: sections.length > 0 ? sections : [],
  };
}

/**
 * Formats paragraphs + optional semantic sections back into editable text
 * with `## 模块名` section headers.
 */
export function formatSpeechDraftText(
  paragraphs: string[],
  sections?: SpeechSection[],
): string {
  if (!sections || sections.length === 0) {
    return paragraphs.join('\n');
  }

  const resolved = resolveSpeechSections(paragraphs.length, sections);
  if (resolved.length <= 1 && sections.length === 0) {
    return paragraphs.join('\n');
  }

  return resolved
    .map((sec) => {
      const body = paragraphs.slice(sec.startIndex, sec.endIndex + 1).join('\n');
      return `## ${sec.title}\n${body}`;
    })
    .join('\n\n');
}

/**
 * Guarantees a valid, contiguous array of sections covering [0..paragraphCount-1].
 */
export function resolveSpeechSections(
  paragraphCount: number,
  sections?: SpeechSection[],
): SpeechSection[] {
  if (paragraphCount <= 0) return [];
  if (!sections || sections.length === 0) {
    return [{ title: '全部段落', startIndex: 0, endIndex: paragraphCount - 1 }];
  }

  const valid = sections
    .filter(
      (s) =>
        s.title.trim().length > 0 &&
        s.startIndex >= 0 &&
        s.endIndex >= s.startIndex &&
        s.endIndex < paragraphCount,
    )
    .sort((a, b) => a.startIndex - b.startIndex);

  if (valid.length === 0) {
    return [{ title: '全部段落', startIndex: 0, endIndex: paragraphCount - 1 }];
  }

  const normalized: SpeechSection[] = [];
  let cursor = 0;
  for (const sec of valid) {
    if (sec.startIndex > cursor) {
      normalized.push({
        title: normalized.length === 0 ? '开篇' : `模块 ${normalized.length + 1}`,
        startIndex: cursor,
        endIndex: sec.startIndex - 1,
      });
    }
    const start = Math.max(sec.startIndex, cursor);
    if (start <= sec.endIndex) {
      normalized.push({
        title: sec.title.trim(),
        startIndex: start,
        endIndex: sec.endIndex,
      });
      cursor = sec.endIndex + 1;
    }
  }
  if (cursor < paragraphCount) {
    normalized.push({
      title: `模块 ${normalized.length + 1}`,
      startIndex: cursor,
      endIndex: paragraphCount - 1,
    });
  }

  return normalized.length > 0
    ? normalized
    : [{ title: '全部段落', startIndex: 0, endIndex: paragraphCount - 1 }];
}
