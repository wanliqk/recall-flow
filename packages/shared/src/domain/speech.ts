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
