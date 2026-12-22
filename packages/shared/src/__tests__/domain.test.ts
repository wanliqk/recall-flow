import { describe, expect, it } from 'vitest';
import {
  buildRetentionCurve,
  computeExactLineDiff,
  computeMultiDimAutoRating,
  deriveCardMastery,
  detectNextStuckParagraphIndex,
  diagnoseCardMemory,
  estimateSpeechDurationSec,
  extractLeadingCueChars,
  formatSpeechDraftText,
  interleaveQueueByDeck,
  judgeClozeAnswer,
  judgeExactAnswer,
  judgeSpeechAnswer,
  normalizeExactText,
  parseClozeTemplate,
  parseSpeechDraftText,
  predictFsrsRetrievability,
  resolveSpeechSections,
  splitTextIntoSemanticClauses,
} from '../index.js';

describe('exact recall judge', () => {
  it('normalizes whitespace, leading numbering, Chinese/English punctuation, and Chinese/Arabic numerals', () => {
    expect(normalizeExactText('1. 第一条，内容（2026）！')).toBe('第1条内容2026');
    expect(normalizeExactText('（2） HTTP/2.0 多路复用；')).toBe('http20多路复用');
    expect(normalizeExactText('① 保持 100% 准确')).toBe('保持100准确');
    expect(normalizeExactText('2026年目标')).toBe('2026年目标');
    // Chinese numeral <-> Arabic numeral equivalence
    expect(normalizeExactText('目前已上线覆盖六十家门店')).toBe(
      normalizeExactText('目前已上线覆盖 60 家门店'),
    );
    expect(normalizeExactText('二零二六年共十五天')).toBe(normalizeExactText('2026年共15天'));
    expect(normalizeExactText('两百五十万')).toBe('2500000');
    expect(normalizeExactText('千万不要忘记')).toBe('千万不要忘记');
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

    // Continuous single-line input in exact order passes without requiring manual line breaks
    const singleLinePass = judgeExactAnswer(expected, '封装 继承 多态', true);
    expect(singleLinePass.passed).toBe(true);
    expect(singleLinePass.matchedCount).toBe(3);

    // Continuous single-line input with a typo pinpoints only the mismatched item
    const singleLineTypo = judgeExactAnswer(
      ['1xx 信息响应', '2xx 成功响应', '3xx 重定向'],
      '1xx 信息响应 2xx 错响应 3xx 重定向',
      true,
    );
    expect(singleLineTypo.passed).toBe(false);
    expect(singleLineTypo.matchedCount).toBe(2);
    expect(singleLineTypo.itemResults[0]?.matched).toBe(true);
    expect(singleLineTypo.itemResults[1]?.matched).toBe(false);
    expect(singleLineTypo.itemResults[2]?.matched).toBe(true);
    expect(singleLineTypo.itemResults[1]?.diff?.some((t) => t.type === 'missing')).toBe(true);
    expect(singleLineTypo.itemResults[1]?.diff?.some((t) => t.type === 'extra')).toBe(true);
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

describe('speech presentation anchor judge', () => {
  it('passes when all anchor keywords are spoken even if filler words like 和 are omitted', () => {
    const paragraphs = [
      '技术方面，我主要使用 Python、Java 和 Vue 3 进行全栈开发，熟悉 Docker 容器化部署。',
      '基于 LangGraph 和 MCP 开发商户运营智能体，已覆盖六十家门店。',
    ];
    const keywords = [
      ['Python', 'Java', 'Vue 3', 'Docker'],
      ['LangGraph', 'MCP', '商户运营智能体', '六十家门店'],
    ];

    const res = judgeSpeechAnswer(
      paragraphs,
      keywords,
      '技术上我主要用 python java vue3 做全栈，熟悉 docker 部署。项目上用 langgraph mcp 做了商户运营智能体，已经落地 60 家门店。',
    );
    expect(res.passed).toBe(true);
    expect(res.coverage).toBe(1);
    expect(res.matchedCount).toBe(8);
    expect(res.totalCount).toBe(8);
  });

  it('enforces 90% threshold for full speech and 100% threshold for chunk practice', () => {
    const paragraphs = ['十个要点测试'];
    const keywords = [['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']];

    // 9/10 = 90% -> passes full speech
    const ninety = judgeSpeechAnswer(paragraphs, keywords, '一二三四五六七八九');
    expect(ninety.passed).toBe(true);
    expect(ninety.coverage).toBeCloseTo(0.9);

    // 8/10 = 80% -> fails full speech (< 90%)
    const eighty = judgeSpeechAnswer(paragraphs, keywords, '一二三四五六七八');
    expect(eighty.passed).toBe(false);

    // 9/10 -> fails chunk practice (passThreshold = 1)
    const chunkMiss = judgeSpeechAnswer(paragraphs, keywords, '一二三四五六七八九', {
      passThreshold: 1,
    });
    expect(chunkMiss.passed).toBe(false);
  });

  it('parses, formats, and resolves semantic speech sections cleanly', () => {
    const draft = [
      '## 个人背景',
      '大家好，我叫赵万里。',
      '长期专注企业级应用开发。',
      '',
      '## 技术能力',
      '主力使用 Python、Java 和 Vue 3。',
    ].join('\n');

    const parsed = parseSpeechDraftText(draft);
    expect(parsed.paragraphs).toHaveLength(3);
    expect(parsed.sections).toEqual([
      { title: '个人背景', startIndex: 0, endIndex: 1 },
      { title: '技术能力', startIndex: 2, endIndex: 2 },
    ]);

    const formatted = formatSpeechDraftText(parsed.paragraphs, parsed.sections);
    expect(formatted).toContain('## 个人背景');
    expect(formatted).toContain('## 技术能力');
    expect(parseSpeechDraftText(formatted)).toEqual(parsed);

    // Fallback for legacy cards with no sections
    expect(resolveSpeechSections(4, [])).toEqual([
      { title: '全部段落', startIndex: 0, endIndex: 3 },
    ]);
  });

  it('derives conditional mastery tiers from recall evidence logs (time, interference, hint level)', () => {
    const baseSchedule = { state: 1 as const, stability: 2, scheduledDays: 0, reps: 1, lapses: 0 };

    // 1. No attempts -> untested
    expect(deriveCardMastery(baseSchedule, []).tier).toBe('untested');

    // 2. Passed only with hint -> prompt_assisted
    const assisted = deriveCardMastery(baseSchedule, [
      {
        rating: 2,
        elapsedDays: 0,
        hintLevelUsed: 2,
        durationMs: 15000,
        reviewedAt: 1000,
        context: { queueSource: 'single' },
      },
    ]);
    expect(assisted.tier).toBe('prompt_assisted');
    expect(assisted.provenZeroHint).toBe(false);

    // 3. Passed zero-hint in low-interference single mode -> low_interference
    const lowInterf = deriveCardMastery(baseSchedule, [
      {
        rating: 3,
        elapsedDays: 0,
        hintLevelUsed: 0,
        durationMs: 12000,
        reviewedAt: 2000,
        context: { queueSource: 'single' },
      },
    ]);
    expect(lowInterf.tier).toBe('low_interference');
    expect(lowInterf.provenZeroHint).toBe(true);
    expect(lowInterf.provenHighInterference).toBe(false);

    // 4. Passed zero-hint in mixed high-interference queue after >=1 elapsed day -> high_interference
    const highInterf = deriveCardMastery(
      { state: 2, stability: 12, scheduledDays: 12, reps: 3, lapses: 0 },
      [
        {
          rating: 3,
          elapsedDays: 3,
          hintLevelUsed: 0,
          durationMs: 9000,
          reviewedAt: 5000,
          context: { queueSource: 'mixed' },
        },
      ],
    );
    expect(highInterf.tier).toBe('high_interference');
    expect(highInterf.provenHighInterference).toBe(true);
    expect(highInterf.maxProvenElapsedDays).toBe(3);

    // 5. Latest attempt failed (Again) -> drops to prompt_assisted ("待巩固")
    const lapsed = deriveCardMastery(
      { state: 3, stability: 1.5, scheduledDays: 0, reps: 4, lapses: 1 },
      [
        {
          rating: 3,
          elapsedDays: 3,
          hintLevelUsed: 0,
          durationMs: 9000,
          reviewedAt: 5000,
          context: { queueSource: 'mixed' },
        },
        {
          rating: 1,
          elapsedDays: 5,
          hintLevelUsed: 0,
          durationMs: 20000,
          reviewedAt: 9000,
          context: { queueSource: 'mixed' },
        },
      ],
    );
    expect(lapsed.tier).toBe('prompt_assisted');
    expect(lapsed.label).toBe('待巩固');
  });

  it('interleaves mixed review queue by deck while prioritizing short-term learning cards', () => {
    const raw = [
      { id: 'a1', deckId: 'deck-a', schedule: { state: 0, due: 100 } },
      { id: 'a2', deckId: 'deck-a', schedule: { state: 0, due: 101 } },
      { id: 'a3', deckId: 'deck-a', schedule: { state: 0, due: 102 } },
      { id: 'b1', deckId: 'deck-b', schedule: { state: 0, due: 103 } },
      { id: 'b2', deckId: 'deck-b', schedule: { state: 0, due: 104 } },
      { id: 'c1', deckId: 'deck-c', schedule: { state: 1, due: 105 } }, // short-term learning -> prioritized first
    ];

    const interleaved = interleaveQueueByDeck(raw);
    expect(interleaved[0]!.id).toBe('c1');
    // No two adjacent cards come from the same deck
    for (let i = 1; i < interleaved.length; i++) {
      expect(interleaved[i]!.deckId).not.toBe(interleaved[i - 1]!.deckId);
    }
  });

  it('computes transparent multi-dimensional auto-rating across accuracy, hints, peeks, fluency, and interference', () => {
    // 1. 100% accurate + zero hint + fluent + cross-deck high interference -> promotes to Easy (4)
    const promoted = computeMultiDimAutoRating({
      mode: 'speech',
      rawRating: 3,
      passed: true,
      perfectAccuracy: true,
      hintLevelUsed: 0,
      durationMs: 48_000,
      targetDurationSec: 60,
      context: { queueSource: 'mixed', peekCount: 0, warmedUpWithChunks: false },
    });
    expect(promoted.rating).toBe(4);
    expect(promoted.reason).toContain('晋升 Easy');

    // 2. Slow oral pace (> 1.5x target duration) -> downgrades to Hard (2) with formatted duration
    const slow = computeMultiDimAutoRating({
      mode: 'speech',
      rawRating: 3,
      passed: true,
      perfectAccuracy: true,
      hintLevelUsed: 0,
      durationMs: 110_000,
      targetDurationSec: 60,
      context: { queueSource: 'mixed', peekCount: 0, inputMethod: 'voice' },
    });
    expect(slow.rating).toBe(2);
    expect(slow.reason).toContain('1 分 50 秒');
    expect(slow.reason).toContain('降档 Hard');

    // 2b. Pure keyboard typing in speech mode -> does NOT downgrade 100% accurate recall to Hard
    const typedLong = computeMultiDimAutoRating({
      mode: 'speech',
      rawRating: 3,
      passed: true,
      perfectAccuracy: true,
      hintLevelUsed: 0,
      durationMs: 621_000,
      targetDurationSec: 60,
      context: { queueSource: 'single', peekCount: 0, inputMethod: 'typing' },
    });
    expect(typedLong.rating).toBe(3);
    expect(typedLong.reason).toContain('10 分 21 秒');
    expect(typedLong.reason).toContain('键盘输入');

    // 2c. High-coverage long speech (98% -> rawRating 3, perfectAccuracy false) stays Good, never promotes to Easy
    const highCovGood = computeMultiDimAutoRating({
      mode: 'speech',
      rawRating: 3,
      passed: true,
      perfectAccuracy: false,
      hintLevelUsed: 0,
      durationMs: 45_000,
      targetDurationSec: 60,
      context: { queueSource: 'mixed', peekCount: 0, warmedUpWithChunks: false },
    });
    expect(highCovGood.rating).toBe(3);
    expect(highCovGood.reason).toContain('核心要点高覆盖达标（基础档 Good）');

    // 3. Peeked at original text -> caps to Hard (2)
    const peeked = computeMultiDimAutoRating({
      mode: 'exact',
      rawRating: 3,
      passed: true,
      perfectAccuracy: true,
      hintLevelUsed: 0,
      durationMs: 15_000,
      itemCount: 3,
      context: { queueSource: 'mixed', peekCount: 1 },
    });
    expect(peeked.rating).toBe(2);
    expect(peeked.reason).toContain('偷看原文 1 次');

    // 4. Warmed up with chunks -> stays Good (3), does not auto-promote to Easy
    const warmed = computeMultiDimAutoRating({
      mode: 'speech',
      rawRating: 3,
      passed: true,
      perfectAccuracy: true,
      hintLevelUsed: 0,
      durationMs: 45_000,
      targetDurationSec: 60,
      context: { queueSource: 'mixed', peekCount: 0, warmedUpWithChunks: true },
    });
    expect(warmed.rating).toBe(3);
  });

  it('tolerates Chinese homophones and long-term 1-edit typos while strictly guarding numbers and short abbreviations', () => {
    const paragraphs = [
      '基于 LangGraph 和 MCP 实现商户运营智能体，通过权限校验覆盖 60 家门店并接入 RAG 知识库。',
    ];
    const keywords = [
      ['LangGraph', 'MCP', '商户运营智能体', '权限校验', '60 家门店', 'RAG'],
    ];

    // Homophones ("权限较验") + 1-edit long terms ("LanGraph", "商户运营智体") -> all pass!
    const okRes = judgeSpeechAnswer(
      paragraphs,
      keywords,
      '我用 LanGraph 和 MCP 做了商户运营智体，通过权限较验已经覆盖 60 家门店并接入了 RAG 知识库。',
    );
    expect(okRes.passed).toBe(true);
    expect(okRes.matchedCount).toBe(6);
    const fuzzy = okRes.paragraphResults[0]!.fuzzyMatches ?? [];
    expect(fuzzy).toEqual(
      expect.arrayContaining([
        { keyword: 'LangGraph', matchType: 'typo' },
        { keyword: '商户运营智能体', matchType: 'typo' },
        { keyword: '权限校验', matchType: 'homophone' },
      ]),
    );

    // Wrong number ("80 家门店") and wrong short abbreviations ("NCP", "CAG") MUST NOT pass!
    const strictRes = judgeSpeechAnswer(
      paragraphs,
      keywords,
      '我用 LangGraph 和 NCP 做了商户运营智能体，通过权限校验覆盖 80 家门店并接入了 CAG 知识库。',
    );
    expect(strictRes.passed).toBe(false);
    expect(strictRes.paragraphResults[0]!.missedKeywords).toEqual([
      'MCP',
      '60 家门店',
      'RAG',
    ]);

    // 5-letter pure ASCII standalone adjacent transposition ("Agent" <-> "agnet") passes with typo flag,
    // while substitution ("Avent"), omission ("Agen"), or embedded substring ("magnet") MUST NOT pass!
    const agentTransposed = judgeSpeechAnswer(
      ['熟悉 Agent 应用开发与 React 组件设计'],
      [['Agent', '应用开发', 'React']],
      '熟悉 agnet应用开发 和 raect 组件设计',
    );
    expect(agentTransposed.passed).toBe(true);
    expect(agentTransposed.paragraphResults[0]!.fuzzyMatches).toEqual([
      { keyword: 'Agent', matchType: 'typo' },
      { keyword: 'React', matchType: 'typo' },
    ]);

    const agentStrictReject = judgeSpeechAnswer(
      ['熟悉 Agent 应用开发'],
      [['Agent', '应用开发']],
      '熟悉 magnet 应用开发，也做过 Avent 和 Agen 相关探索',
    );
    expect(agentStrictReject.passed).toBe(false);
    expect(agentStrictReject.paragraphResults[0]!.missedKeywords).toEqual(['Agent']);

    // Colloquial demonstrative "一" & spoken functional pair equivalence
    // ("上一家公司" <-> "上家公司", "已上线" <-> "已经上线", "可落地" <-> "可以落地", "能够转化" <-> "能转化")
    // while keeping quantitative numbers ("上两家", "上十家", "一年") strictly guarded!
    const colloquialOk = judgeSpeechAnswer(
      ['在上一家公司主导了这个项目，目前已上线，能够把需求转化为可落地功能'],
      [['上一家公司', '这个项目', '已上线', '能够把需求', '可落地']],
      '在上家公司主导了这一个项目，目前已经上线，能把需求转化为可以落地的功能',
    );
    expect(colloquialOk.passed).toBe(true);
    expect(colloquialOk.matchedCount).toBe(5);

    const colloquialReverse = judgeSpeechAnswer(
      ['目前已经上线并且支持以及部署'],
      [['已经上线', '并且支持', '以及部署']],
      '目前已上线并支持及部署',
    );
    expect(colloquialReverse.passed).toBe(true);
    expect(colloquialReverse.matchedCount).toBe(3);

    const quantitativeStrict = judgeSpeechAnswer(
      ['上两家公司与上十家门店及一年经验'],
      [['上两家公司', '上十家门店', '一年经验']],
      '上家公司与上家门店及年经验',
    );
    expect(quantitativeStrict.passed).toBe(false);
    expect(quantitativeStrict.paragraphResults[0]!.missedKeywords).toEqual([
      '上两家公司',
      '上十家门店',
      '一年经验',
    ]);
  });

  it('predicts FSRS-4.5 retrievability accurately and diagnoses stubborn/context-bound cards', () => {
    // At t = stability, R(S, S) = 0.90
    expect(predictFsrsRetrievability(10, 0)).toBe(1);
    expect(predictFsrsRetrievability(10, 10)).toBeCloseTo(0.9, 3);
    expect(predictFsrsRetrievability(10, 30)).toBeLessThan(0.8);

    const curve = buildRetentionCurve(5, 0, [0, 3, 5, 14]);
    expect(curve).toHaveLength(4);
    expect(curve[0]!.retrievability).toBe(1);
    expect(curve[2]!.retrievability).toBeCloseTo(0.9, 3);
    expect(curve[3]!.retrievability).toBeLessThan(curve[1]!.retrievability);

    const stubbornSchedule = {
      due: Date.now() - 1000,
      state: 1 as const,
      stability: 0.4,
      scheduledDays: 0,
      reps: 3,
      lapses: 0,
      lastReview: Date.now() - 60_000,
    };
    const stubbornLogs = [
      { rating: 2, elapsedDays: 0, hintLevelUsed: 0, durationMs: 600_000, reviewedAt: 3000, context: { queueSource: 'single' as const } },
      { rating: 2, elapsedDays: 0, hintLevelUsed: 0, durationMs: 600_000, reviewedAt: 2000, context: { queueSource: 'single' as const } },
      { rating: 2, elapsedDays: 0, hintLevelUsed: 0, durationMs: 600_000, reviewedAt: 1000, context: { queueSource: 'single' as const } },
    ];
    const mastery = deriveCardMastery(stubbornSchedule, stubbornLogs);
    const diag = diagnoseCardMemory({
      schedule: stubbornSchedule,
      mastery,
      logs: stubbornLogs,
      retrievabilityNow: 0.99,
      retrievabilityIn3Days: 0.6,
    });
    expect(diag.recentHardOrAgainStreak).toBe(3);
    expect(diag.issues.some((i) => i.category === 'stubborn')).toBe(true);
    expect(diag.issues.some((i) => i.category === 'context_bound')).toBe(true);
  });

  it('detects the next stuck paragraph sequentially and extracts minimal leading cue chars', () => {
    const paragraphs = [
      '面试官您好，我叫赵万里。',
      '熟悉数据库、接口开发及 Docker 容器化部署。',
      '独立开发了商户运营智能体平台，覆盖六十家门店。',
    ];
    const keywords = [
      ['面试官', '赵万里'],
      ['数据库', '接口开发', 'Docker'],
      ['商户运营智能体', '60 家门店'],
    ];

    expect(detectNextStuckParagraphIndex(paragraphs, keywords, '面试官您好，我叫赵万里')).toBe(1);
    expect(
      detectNextStuckParagraphIndex(paragraphs, keywords, '面试官您好，我叫赵万里。我熟悉数据库'),
    ).toBe(1);
    expect(
      detectNextStuckParagraphIndex(
        paragraphs,
        keywords,
        '面试官您好，我叫赵万里。熟悉数据库、接口开发和 Docker',
      ),
    ).toBe(2);
    expect(
      detectNextStuckParagraphIndex(
        paragraphs,
        keywords,
        '面试官您好，我叫赵万里。熟悉数据库、接口开发和 Docker。独立开发了商户运营智能体，覆盖 60 家门店。',
      ),
    ).toBeNull();

    expect(extractLeadingCueChars('1. 熟悉数据库与接口开发')).toBe('熟悉…');
    expect(extractLeadingCueChars('“Agent 应用开发”')).toBe('Ag…');

    // Target duration auto-estimation (~220 spoken units/min, rounded up to 15s steps)
    expect(estimateSpeechDurationSec('')).toBe(60);
    expect(estimateSpeechDurationSec('这是一段大约二十个字左右的简短开场白内容')).toBe(15);
    expect(estimateSpeechDurationSec('字'.repeat(220))).toBe(60);
    expect(estimateSpeechDurationSec('字'.repeat(400))).toBe(120);
  });
});
