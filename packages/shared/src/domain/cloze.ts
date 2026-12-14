import { normalizeExactText } from './exact.js';

export type ClozeSegment =
  | { type: 'text'; value: string }
  | { type: 'blank'; index: number; answer: string };

export interface ParsedCloze {
  segments: ClozeSegment[];
  blanks: string[];
  fullText: string;
}

export interface ClozeBlankResult {
  index: number;
  expected: string;
  actual: string;
  matched: boolean;
}

export interface ClozeJudgeResult {
  passed: boolean;
  mode: 'blanks' | 'full_text';
  matchedCount: number;
  totalCount: number;
  blankResults: ClozeBlankResult[];
  expectedFullText?: string;
}

const CLOZE_REGEX = /\{\{([^{}]+?)\}\}/g;

export function parseClozeTemplate(template: string): ParsedCloze {
  const segments: ClozeSegment[] = [];
  const blanks: string[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  CLOZE_REGEX.lastIndex = 0;
  while ((match = CLOZE_REGEX.exec(template)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: 'text',
        value: template.slice(lastIndex, match.index),
      });
    }

    const answer = (match[1] ?? '').trim();
    if (answer.length > 0) {
      const blankIndex = blanks.length;
      blanks.push(answer);
      segments.push({
        type: 'blank',
        index: blankIndex,
        answer,
      });
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < template.length) {
    segments.push({
      type: 'text',
      value: template.slice(lastIndex),
    });
  }

  const fullText = segments
    .map((seg) => (seg.type === 'text' ? seg.value : seg.answer))
    .join('');

  return { segments, blanks, fullText };
}

export function judgeClozeAnswer(
  template: string,
  options: { userAnswers?: string[]; fullTextInput?: string },
): ClozeJudgeResult {
  const parsed = parseClozeTemplate(template);

  if (options.fullTextInput !== undefined) {
    const matched =
      parsed.fullText.length > 0 &&
      normalizeExactText(options.fullTextInput) === normalizeExactText(parsed.fullText);

    return {
      passed: matched,
      mode: 'full_text',
      matchedCount: matched ? parsed.blanks.length : 0,
      totalCount: parsed.blanks.length,
      blankResults: parsed.blanks.map((expected, index) => ({
        index,
        expected,
        actual: matched ? expected : options.fullTextInput ?? '',
        matched,
      })),
      expectedFullText: parsed.fullText,
    };
  }

  const answers = options.userAnswers ?? [];
  const blankResults: ClozeBlankResult[] = parsed.blanks.map((expected, index) => {
    const actual = (answers[index] ?? '').trim();
    const matched =
      actual.length > 0 && normalizeExactText(actual) === normalizeExactText(expected);
    return { index, expected, actual, matched };
  });

  const matchedCount = blankResults.filter((r) => r.matched).length;
  const passed = parsed.blanks.length > 0 && matchedCount === parsed.blanks.length;

  return {
    passed,
    mode: 'blanks',
    matchedCount,
    totalCount: parsed.blanks.length,
    blankResults,
    expectedFullText: parsed.fullText,
  };
}
