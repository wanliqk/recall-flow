import { describe, expect, it } from 'vitest';
import {
  computeExactLineDiff,
  judgeClozeAnswer,
  judgeExactAnswer,
  normalizeExactText,
  parseClozeTemplate,
  splitTextIntoSemanticClauses,
} from '../index.js';

describe('exact recall judge', () => {
  it('normalizes whitespace, leading numbering, and Chinese/English punctuation while keeping words & numbers', () => {
    expect(normalizeExactText('1. 第一条，内容（2026）！')).toBe('第一条内容2026');
    expect(normalizeExactText('（2） HTTP/2.0 多路复用；')).toBe('http20多路复用');
    expect(normalizeExactText('① 保持 100% 准确')).toBe('保持100准确');
    expect(normalizeExactText('2026年目标')).toBe('2026年目标');
  });

  it('judges ordered exact list strictly by order and item count', () => {
    const expected = ['封装', '继承', '多态'];

    const passRes = judgeExactAnswer(expected, '1. 封装！\n2、继承；\n3) 多态。', true);
    expect(passRes.passed).toBe(true);
    expect(passRes.matchedCount).toBe(3);

    const wrongOrder = judgeExactAnswer(expected, '继承\n封装\n多态', true);
    expect(wrongOrder.passed).toBe(false);
    expect(wrongOrder.matchedCount).toBe(1);

    const extraLine = judgeExactAnswer(expected, '封装\n继承\n多态\n抽象', true);
    expect(extraLine.passed).toBe(false);
    expect(extraLine.extraItems).toEqual(['抽象']);
  });

  it('judges unordered exact list regardless of order but enforces exact count & text', () => {
    const expected = ['TCP', 'UDP', 'QUIC'];

    const passRes = judgeExactAnswer(expected, '- quic\n- TCP\n- udp', false);
    expect(passRes.passed).toBe(true);
    expect(passRes.matchedCount).toBe(3);

    const missingOne = judgeExactAnswer(expected, 'TCP\nUDP', false);
    expect(missingOne.passed).toBe(false);
    expect(missingOne.matchedCount).toBe(2);
  });

  it('computes character-level diff for missed and extra characters on mismatched lines', () => {
    const diff = computeExactLineDiff(
      '具备从业务需求分析到部署上线的能力',
      '具备从需求分析到上线部署的能力',
    );
    expect(diff.some((t) => t.type === 'missing' && t.text.includes('业务'))).toBe(true);
    expect(diff.some((t) => t.type === 'equal' && t.text.includes('需求分析'))).toBe(true);

    const judged = judgeExactAnswer(['封装继承多态'], '封装多态', true);
    expect(judged.passed).toBe(false);
    expect(judged.itemResults[0]?.diff).toEqual([
      { type: 'equal', text: '封装' },
      { type: 'missing', text: '继承' },
      { type: 'equal', text: '多态' },
    ]);

    // Preserves original punctuation, spaces, and English casing in diff output
    const readable = computeExactLineDiff(
      '技术方面，我主要使用 Python、Java 和 Vue 3 进行全栈开发。',
      '技术方面我主要使用python java vue 3进行全栈开发',
    );
    expect(readable).toEqual([
      { type: 'equal', text: '技术方面，我主要使用 Python、Java ' },
      { type: 'missing', text: '和' },
      { type: 'equal', text: ' Vue 3 进行全栈开发。' },
    ]);
  });

  it('splits long Chinese/English prose into natural semantic clauses without orphan tails', () => {
    const text = [
      '面试官您好，我叫赵万里，之前主要从事企业级应用开发、业务流程自动化及数字化系统建设相关工作，具备从业务需求分析、系统架构设计、前后端开发到部署上线的完整项目交付能力。',
      '目前，我希望进一步深耕 AI 应用开发方向，将自身的业务理解能力与技术开发能力相结合。谢谢。',
    ].join('\n');

    const clauses = splitTextIntoSemanticClauses(text);
    expect(clauses.length).toBeGreaterThanOrEqual(4);
    expect(clauses.length).toBeLessThanOrEqual(8);
    // "谢谢。" should be merged into the preceding clause rather than standing alone
    expect(clauses[clauses.length - 1]).toContain('谢谢');
    expect(clauses[clauses.length - 1]!.length).toBeGreaterThan(6);
    // No content lost after normalization
    expect(normalizeExactText(clauses.join(''))).toBe(normalizeExactText(text));
  });
});

describe('cloze parser and judge', () => {
  it('parses {{...}} blanks into segments and full text', () => {
    const parsed = parseClozeTemplate('HTTP {{409}} 表示 {{Conflict}}，常用于重复初始化。');
    expect(parsed.blanks).toEqual(['409', 'Conflict']);
    expect(parsed.fullText).toBe('HTTP 409 表示 Conflict，常用于重复初始化。');
    expect(parsed.segments).toHaveLength(5);
  });

  it('judges per-blank answers and full-text recall', () => {
    const template = '三次握手依次发送 {{SYN}}、{{SYN-ACK}}、{{ACK}}。';

    const passBlanks = judgeClozeAnswer(template, {
      userAnswers: ['syn', 'SYN ACK', 'ACK'],
    });
    expect(passBlanks.passed).toBe(true);
    expect(passBlanks.matchedCount).toBe(3);

    const failBlanks = judgeClozeAnswer(template, {
      userAnswers: ['SYN', 'FIN', 'ACK'],
    });
    expect(failBlanks.passed).toBe(false);
    expect(failBlanks.blankResults[1]?.matched).toBe(false);

    const passFull = judgeClozeAnswer(template, {
      fullTextInput: '三次握手依次发送SYN SYNACK ACK',
    });
    expect(passFull.passed).toBe(true);
  });
});
