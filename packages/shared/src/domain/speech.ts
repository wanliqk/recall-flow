import type { SpeechSection } from '../schemas/card.js';
import { normalizeExactText } from './exact.js';

export interface SpeechParagraphResult {
  index: number;
  text: string;
  matchedKeywords: string[];
  missedKeywords: string[];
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
  const hasAnyKeywords = paragraphs.some((_, idx) => (keywords[idx] ?? []).length > 0);

  let totalAnchors = 0;
  let matchedAnchors = 0;

  const paragraphResults: SpeechParagraphResult[] = paragraphs.map((text, index) => {
    const kwList = (keywords[index] ?? []).map((k) => k.trim()).filter(Boolean);

    if (kwList.length > 0) {
      const matchedKeywords: string[] = [];
      const missedKeywords: string[] = [];

      for (const kw of kwList) {
        const kwNorm = normalizeExactText(kw);
        if (kwNorm && normalizedSpoken.includes(kwNorm)) {
          matchedKeywords.push(kw);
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
