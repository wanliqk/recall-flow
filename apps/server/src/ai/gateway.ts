import {
  CardDraftSchema,
  FeynmanSummarySchema,
  SemanticJudgeResultSchema,
  normalizeExactText,
  parseCardContent,
  parseClozeTemplate,
  type AiStatusResponse,
  type CardDraft,
  type CardMode,
  type ClozeContent,
  type FeynmanContent,
  type FeynmanTurn,
  type FeynmanTurnResponse,
  type GenerateClozeResponse,
  type HintLevel,
  type HintResponse,
  type SemanticJudgeResult,
  type SemanticQaContent,
  type SpeechSection,
  type StructureSpeechResponse,
} from '@recall-flow/shared';
import { z } from 'zod';
import { toAiStatusResponse, type AiGatewayConfig } from './config.js';
import {
  AiTransportError,
  createOpenAiCompatibleTransport,
  type AiTransport,
} from './transport.js';

export interface CardContextForAi {
  id: string;
  mode: CardMode;
  title: string;
  prompt: string;
  content: unknown;
}

export type NoteToCardsStreamEvent =
  | { type: 'status'; message: string }
  | { type: 'delta'; text: string }
  | { type: 'drafts'; drafts: CardDraft[] }
  | { type: 'error'; code: string; message: string };

const FeynmanFollowUpPayloadSchema = z.object({
  followUpQuestion: z.string().min(1),
  probeFocus: z.string().default('逻辑与细节'),
});

const DraftsEnvelopeSchema = z.object({
  cards: z.array(z.unknown()),
});

const KeywordsEnvelopeSchema = z.object({
  keywords: z.array(z.array(z.string())),
  cues: z.array(z.array(z.string())).optional(),
});

const ClozeBlanksEnvelopeSchema = z.object({
  blanks: z.array(z.string()).min(1),
});

const StructuredSpeechEnvelopeSchema = z.object({
  sections: z
    .array(
      z.object({
        title: z.string().trim().min(1),
        clauses: z
          .array(
            z.object({
              text: z.string().trim().min(1),
              keywords: z.array(z.string()).default([]),
              cues: z.array(z.string()).default([]),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
});

function cleanVerbatimKeywords(item: string, rawKeywords: string[]): string[] {
  const itemNorm = normalizeExactText(item);
  const seen = new Set<string>();
  const cleaned: string[] = [];

  const pushIfValid = (candidate: string) => {
    const trimmed = candidate.trim();
    const norm = normalizeExactText(trimmed);
    if (!norm || seen.has(norm)) return;
    if (itemNorm.includes(norm)) {
      seen.add(norm);
      cleaned.push(trimmed);
    }
  };

  const trySplitCompound = (candidate: string): string[] | null => {
    const sepRe = /(?:、|，|,|以及|并且|\s+and\s+|\s*&\s*|[和与及])/i;
    if (!sepRe.test(candidate)) return null;
    const parts = candidate
      .split(sepRe)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length < 2) return null;
    const allMeaningfulAndVerbatim = parts.every((p) => {
      const hasAscii = /[A-Za-z0-9]/.test(p);
      if (!hasAscii && p.length < 2) return false;
      const norm = normalizeExactText(p);
      return Boolean(norm) && itemNorm.includes(norm);
    });
    return allMeaningfulAndVerbatim ? parts : null;
  };

  for (const kw of rawKeywords) {
    const trimmed = kw.trim();
    if (!trimmed) continue;
    const kwNorm = normalizeExactText(trimmed);
    if (kwNorm && itemNorm.includes(kwNorm)) {
      const atomicParts = trySplitCompound(trimmed);
      if (atomicParts) {
        for (const part of atomicParts) {
          pushIfValid(part);
        }
      } else {
        pushIfValid(trimmed);
      }
    } else {
      // Repair paraphrased tokens like "Agent开发" -> extract verbatim sub-tokens (e.g. "Agent") present in original
      const subTokens = trimmed.match(/[A-Za-z0-9][A-Za-z0-9._+-]*|[\u4e00-\u9fa5]{2,}/g) ?? [];
      for (const sub of subTokens) {
        pushIfValid(sub);
      }
    }
  }

  const capped = cleaned.slice(0, 12);
  return capped.length > 0 ? capped : [item.slice(0, Math.min(4, item.length))];
}

function cleanAbstractCues(
  rawCues: string[],
  cleanedKeywords: string[],
  clauseIndex: number,
): string[] {
  const kwNormSet = new Set(cleanedKeywords.map((k) => normalizeExactText(k)));
  const cleaned = rawCues
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !kwNormSet.has(normalizeExactText(c)))
    .slice(0, 5);
  return cleaned.length > 0 ? cleaned : [`第 ${clauseIndex + 1} 段要点（${cleanedKeywords.length} 项）`];
}

export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Failed to parse JSON from AI response');
  }
}

export function getHintRatingCapNote(level: HintLevel): string {
  if (level === 1) {
    return '已使用 1 级思路提示：通过后最高计为 Good（良好）。';
  }
  if (level === 2) {
    return '已使用 2 级关键词提示：通过后最高计为 Hard（困难）。';
  }
  return '已使用 3 级核心得分点提示：通过后最高计为 Hard（困难）。';
}

export class AiGateway {
  private readonly config: AiGatewayConfig;
  private readonly transport: AiTransport;

  constructor(config: AiGatewayConfig, transport?: AiTransport) {
    this.config = config;
    this.transport = transport ?? createOpenAiCompatibleTransport();
  }

  getStatus(): AiStatusResponse {
    return toAiStatusResponse(this.config);
  }

  async generateHint(
    card: CardContextForAi,
    level: HintLevel,
    currentInput?: string,
  ): Promise<HintResponse> {
    const scenarioCfg = this.config.hint;
    const levelInstruction =
      level === 1
        ? '只给 1 级提示：提供一个方向性思路、类比或记忆线索，绝对不要剧透答案全文或直接给出关键词列表。'
        : level === 2
          ? '只给 2 级提示：提供关键词、首字框架或结构提示，但不要直接写出完整答案句子。'
          : '只给 3 级提示：列出核心得分点或关键步骤要点，帮助用户组织最终回答，仍避免直接照抄整段标准答案。';

    const raw = await this.transport.complete(scenarioCfg, {
      temperature: 0.3,
      jsonMode: true,
      messages: [
        {
          role: 'system',
          content:
            '你是主动回忆学习助手，负责提供渐进式卡壳提示。请严格返回 JSON：{"hint": "提示内容"}，使用简洁中文。',
        },
        {
          role: 'user',
          content: JSON.stringify({
            mode: card.mode,
            title: card.title,
            prompt: card.prompt,
            referenceContent: card.content,
            level,
            instruction: levelInstruction,
            userCurrentInput: currentInput ?? '',
          }),
        },
      ],
    });

    let hintText: string;
    try {
      const parsed = z.object({ hint: z.string().min(1) }).parse(extractJsonFromText(raw));
      hintText = parsed.hint.trim();
    } catch {
      hintText = raw.trim();
    }

    return {
      cardId: card.id,
      level,
      hint: hintText,
      ratingCapNote: getHintRatingCapNote(level),
    };
  }

  async extractKeywords(
    items: string[],
    prompt?: string,
  ): Promise<{ keywords: string[][]; cues: string[][] }> {
    const scenarioCfg = this.config.hint;
    const raw = await this.transport.complete(scenarioCfg, {
      temperature: 0.1,
      jsonMode: true,
      messages: [
        {
          role: 'system',
          content: [
            '你是记忆锚点与演讲提词专家。给定按行拆分的待背诵/口述文本，请同时为每一行生成两套完全不同层级的辅助信息：',
            '1) keywords（必讲评分锚点）：用于后台判定用户是否讲全要点，必须是该行原文中真实出现的「原子短词/连续原文子串」（单个词严格控制在 2-8 个字或 1-2 个英文术语，禁止把整句或 10 字以上的长短语当成一个锚点；禁止缩写或改写，例如原文「Agent 应用开发」提取「Agent」或「Agent 应用开发」，绝不能改写成「Agent开发」）。严禁在单个锚点内包含「和/与/及/以及/并/、」等并列连接词，必须拆成独立原子词（如「LangGraph 和 MCP」拆成「LangGraph」「MCP」，「人工审批和权限校验」拆成「人工审批」「权限校验」），以便口述时自然换词或调换语序不被误判。覆盖整行前中后核心要点：短句（≤30字）2-4 个，中等（31-60字）4-6 个，长段（>60字）6-9 个。',
            '2) cues（抽象结构提词）：用于练习时的提词器，只提示“这一段要讲哪几个逻辑维度”（2-4 个简短抽象标签，如「全栈语言」「工程部署」「AI 实践」「覆盖规模」），【绝对不能】直接剧透具体技术栈名称、具体数字、人名或原词答案！',
            '严格返回 JSON：{"keywords": [[...], ...], "cues": [[...], ...]}，两个数组长度都必须与输入 items 完全一致。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            prompt: prompt ?? '',
            items,
          }),
        },
      ],
    });

    const parsed = KeywordsEnvelopeSchema.parse(extractJsonFromText(raw));

    // 1. Guarantee 1-to-1 alignment AND verbatim substring safety for keywords
    const keywords = items.map((item, idx) =>
      cleanVerbatimKeywords(item, parsed.keywords[idx] ?? []),
    );

    // 2. Clean abstract structure cues (never leaking exact keyword tokens if identical)
    const cues = items.map((_, idx) =>
      cleanAbstractCues(parsed.cues?.[idx] ?? [], keywords[idx] ?? [], idx),
    );

    return { keywords, cues };
  }

  async structureSpeech(rawText: string, prompt?: string): Promise<StructureSpeechResponse> {
    const scenarioCfg = this.config.note_to_cards.configured
      ? this.config.note_to_cards
      : this.config.hint;
    const raw = await this.transport.complete(scenarioCfg, {
      temperature: 0.1,
      jsonMode: true,
      messages: [
        {
          role: 'system',
          content: [
            '你是演讲与口述记忆结构化专家。用户会发给你一整篇原始口述讲稿（如自我介绍、项目介绍、演讲汇报），请你一次性完成以下 4 项结构化拆解，彻底减轻背诵者的排版与记忆负担：',
            '1) 语义模块划分（sections）：按演讲逻辑将全文自然划分为 2-6 个内容模块（如「个人背景」「技术能力」「项目经验」「求职意愿」），每个模块 title 简短精炼（2-6 字）。',
            '2) 模块内意群短句切分（clauses）：将每个模块内的文本按自然语义/停顿切分为好背的口述短句（每句约 20-45 字，单模块一般 2-6 句）。【严格忠实原文】：每句 text 必须直接保留原文措辞与顺序，不增删、不改写、不漏句。',
            '3) 原子必讲锚点（keywords）：每句提取 2-5 个原子短词（严格 2-8 字或 1-2 个英文术语，必须是该句 text 的真实连续原文子串，绝不包含「和/与/及/以及/并/、」等连接词，不提取整句长短语）。',
            '4) 抽象结构提词（cues）：每句生成 2-3 个抽象逻辑维度标签（如「主力语言」「部署能力」「覆盖规模」），【绝对不能】剧透具体技术栈名称、具体数字、人名或原文锚点词。',
            '严格返回 JSON：{"sections": [{"title": "模块名", "clauses": [{"text": "原文短句", "keywords": ["锚点1", "锚点2"], "cues": ["抽象线索1", "抽象线索2"]}]}]}',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            prompt: prompt ?? '',
            rawText,
          }),
        },
      ],
    });

    const parsed = StructuredSpeechEnvelopeSchema.parse(extractJsonFromText(raw));

    const paragraphs: string[] = [];
    const keywords: string[][] = [];
    const cues: string[][] = [];
    const sections: SpeechSection[] = [];

    for (const sec of parsed.sections) {
      const startIndex = paragraphs.length;
      for (const clause of sec.clauses) {
        const text = clause.text.trim();
        if (!text) continue;
        const clauseIdx = paragraphs.length;
        const cleanedKw = cleanVerbatimKeywords(text, clause.keywords);
        const cleanedCues = cleanAbstractCues(clause.cues, cleanedKw, clauseIdx);
        paragraphs.push(text);
        keywords.push(cleanedKw);
        cues.push(cleanedCues);
      }
      if (paragraphs.length > startIndex) {
        sections.push({
          title: sec.title.trim().slice(0, 40),
          startIndex,
          endIndex: paragraphs.length - 1,
        });
      }
    }

    if (paragraphs.length === 0) {
      throw new AiTransportError('AI_UNAVAILABLE', 'AI 拆解结果为空，请重试');
    }

    return { paragraphs, keywords, cues, sections };
  }

  async generateCloze(rawText: string, prompt?: string): Promise<GenerateClozeResponse> {
    const plainText = rawText.replace(/\{\{([^{}]+)\}\}/g, '$1').trim();
    const scenarioCfg = this.config.hint.configured ? this.config.hint : this.config.note_to_cards;

    const raw = await this.transport.complete(scenarioCfg, {
      temperature: 0.1,
      jsonMode: true,
      messages: [
        {
          role: 'system',
          content: [
            '你是间隔重复记忆卡片设计专家。给定一段需要做成「挖空填空」的原文，请挑出最值得主动回忆的核心术语、概念、关键词或数字作为空位。',
            '规则：',
            '1) 每个空位必须是原文中真实出现的「原样连续子串」，禁止改写、缩写或添加原文没有的字；',
            '2) 每个空位长度控制在 1-12 个字（核心词/术语/数字），不要挖掉整句，也不要挖掉「的、了、和、以及」等虚词；',
            '3) 按原文从前到后的顺序输出，密度适中：短句（≤40字）2-4 空，中等（41-120字）4-7 空，较长（>120字）6-10 空；',
            '4) 严格返回 JSON：{"blanks": ["词1", "词2", ...]}。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            prompt: prompt ?? '',
            text: plainText,
          }),
        },
      ],
    });

    const parsed = ClozeBlanksEnvelopeSchema.parse(extractJsonFromText(raw));

    // Deterministically wrap non-overlapping verbatim spans on plainText (guarantees zero text mutation)
    const occupied = new Array<boolean>(plainText.length).fill(false);
    const spans: Array<{ start: number; end: number }> = [];
    let cursor = 0;

    const findFreeSpan = (needle: string, fromIdx: number): { start: number; end: number } | null => {
      let searchFrom = fromIdx;
      while (searchFrom <= plainText.length - needle.length) {
        const idx = plainText.indexOf(needle, searchFrom);
        if (idx === -1) return null;
        let overlaps = false;
        for (let i = idx; i < idx + needle.length; i++) {
          if (occupied[i]) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          return { start: idx, end: idx + needle.length };
        }
        searchFrom = idx + 1;
      }
      return null;
    };

    for (const rawBlank of parsed.blanks.slice(0, 12)) {
      const needle = rawBlank.replace(/\{\{|\}\}/g, '').trim();
      if (!needle || needle.length > 24 || needle.length >= plainText.length) continue;

      // Prefer monotonic left-to-right match, fallback to any earlier unclaimed occurrence
      const span = findFreeSpan(needle, cursor) ?? findFreeSpan(needle, 0);
      if (!span) continue;

      for (let i = span.start; i < span.end; i++) {
        occupied[i] = true;
      }
      spans.push(span);
      if (span.end > cursor) {
        cursor = span.end;
      }
    }

    if (spans.length === 0) {
      throw new AiTransportError('AI_UNAVAILABLE', 'AI 未能识别出有效空位，请重试或手动添加 {{词条}}');
    }

    spans.sort((a, b) => a.start - b.start);
    let template = '';
    let pos = 0;
    for (const span of spans) {
      template += plainText.slice(pos, span.start);
      template += `{{${plainText.slice(span.start, span.end)}}}`;
      pos = span.end;
    }
    template += plainText.slice(pos);

    const verified = parseClozeTemplate(template);
    if (verified.blanks.length === 0) {
      throw new AiTransportError('AI_UNAVAILABLE', '生成挖空模板失败，请重试');
    }

    return {
      template,
      blanks: verified.blanks,
    };
  }

  async judgeSemanticAnswer(
    card: CardContextForAi,
    userAnswer: string,
  ): Promise<SemanticJudgeResult> {
    const scenarioCfg = this.config.semantic_judge;
    if (!scenarioCfg.configured) {
      return {
        verdict: 'unverifiable',
        shortCircuited: false,
        feedback: '尚未配置 AI 语义判定模型，本次不记错，你可以保留答案并稍后重试。',
        matchedKeyPoints: [],
        missedKeyPoints: [],
      };
    }

    const content = card.content as SemanticQaContent;

    try {
      const raw = await this.transport.complete(scenarioCfg, {
        temperature: 0.1,
        jsonMode: true,
        messages: [
          {
            role: 'system',
            content: [
              '你是严格而公正的技术面试官，负责对用户的开放式回答进行四态语义判定。',
              '四态定义：',
              '- correct：核心原理准确、覆盖主要得分点，表达可以与参考答案不同。',
              '- partial：答对部分要点，但遗漏关键点或存在次要偏差。',
              '- incorrect：核心概念错误、答非所问或严重缺失。',
              '- unverifiable：题目信息不足或无法可靠判断。',
              '请严格返回 JSON：{"verdict":"correct|partial|incorrect|unverifiable","feedback":"简明中文点评","matchedKeyPoints":["..."],"missedKeyPoints":["..."]}',
            ].join('\n'),
          },
          {
            role: 'user',
            content: JSON.stringify({
              title: card.title,
              question: card.prompt,
              referenceAnswer: content.referenceAnswer ?? '',
              keyPoints: content.keyPoints ?? [],
              userAnswer,
            }),
          },
        ],
      });

      const parsed = SemanticJudgeResultSchema.parse({
        ...(extractJsonFromText(raw) as Record<string, unknown>),
        shortCircuited: false,
      });
      return parsed;
    } catch (err) {
      const message =
        err instanceof AiTransportError
          ? err.message
          : 'AI 语义判定结果异常，本次不记错，请重试。';
      return {
        verdict: 'unverifiable',
        shortCircuited: false,
        feedback: `${message}（本次不记错，答案已保留）`,
        matchedKeyPoints: [],
        missedKeyPoints: [],
      };
    }
  }

  async runFeynmanTurn(
    card: CardContextForAi,
    history: FeynmanTurn[],
    userExplanation: string,
    finishNow: boolean,
  ): Promise<FeynmanTurnResponse> {
    const scenarioCfg = this.config.feynman;
    const content = card.content as FeynmanContent;
    const maxRounds = content.maxFollowUps ?? 3;
    const completedUserTurns = history.filter((t) => t.role === 'user').length;
    const currentRound = completedUserTurns + 1;
    const shouldFinish = finishNow || currentRound >= maxRounds;

    const fullConversation: FeynmanTurn[] = [
      ...history,
      { role: 'user', content: userExplanation },
    ];

    if (shouldFinish) {
      const raw = await this.transport.complete(scenarioCfg, {
        temperature: 0.2,
        jsonMode: true,
        messages: [
          {
            role: 'system',
            content: [
              '你是费曼学习法导师，请根据用户的口述讲解和追问对话，总结其掌握情况与知识盲区。',
              '严格返回 JSON：',
              '{"masteryRating":1|2|3|4,"passed":true|false,"strengths":["讲得好的点"],"blindSpots":["跳步/模糊/遗漏点"],"summary":"一句话总结与改进建议"}',
              '评分标准：1=Again(基本没讲清), 2=Hard(有明显盲区), 3=Good(核心清晰), 4=Easy(通俗透彻无盲区)。',
            ].join('\n'),
          },
          {
            role: 'user',
            content: JSON.stringify({
              title: card.title,
              topic: card.prompt,
              referenceOutline: content.referenceOutline ?? '',
              keyPoints: content.keyPoints ?? [],
              conversation: fullConversation,
            }),
          },
        ],
      });

      const summary = FeynmanSummarySchema.parse(extractJsonFromText(raw));
      return {
        done: true,
        round: currentRound,
        maxRounds,
        summary,
      };
    }

    const raw = await this.transport.complete(scenarioCfg, {
      temperature: 0.3,
      jsonMode: true,
      messages: [
        {
          role: 'system',
          content: [
            '你是费曼学习法追问者。请找出用户讲解中的跳步、模糊、未经解释的术语或潜在矛盾，提出 1 个尖锐但友好的追问，引导用户用自己的话讲透。',
            '严格返回 JSON：{"followUpQuestion":"追问内容","probeFocus":"本次追问聚焦的盲区关键词"}',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            title: card.title,
            topic: card.prompt,
            referenceOutline: content.referenceOutline ?? '',
            keyPoints: content.keyPoints ?? [],
            round: currentRound,
            maxRounds,
            conversation: fullConversation,
          }),
        },
      ],
    });

    const parsed = FeynmanFollowUpPayloadSchema.parse(extractJsonFromText(raw));
    return {
      done: false,
      round: currentRound,
      maxRounds,
      followUpQuestion: parsed.followUpQuestion,
      probeFocus: parsed.probeFocus,
    };
  }

  async *streamNoteToCards(
    notes: string,
    options: { preferredModes?: CardMode[]; maxCards: number },
  ): AsyncGenerator<NoteToCardsStreamEvent, void, unknown> {
    const scenarioCfg = this.config.note_to_cards;
    if (!scenarioCfg.configured) {
      yield {
        type: 'error',
        code: 'AI_UNCONFIGURED',
        message: '尚未配置笔记转题 AI 模型，请检查环境变量配置',
      };
      return;
    }

    yield { type: 'status', message: '正在流式分析笔记并生成候选卡片草稿...' };

    const modesHint = options.preferredModes?.length
      ? options.preferredModes.join(', ')
      : 'exact, cloze, flashcard, semantic_qa, feynman';

    let fullText = '';
    try {
      for await (const delta of this.transport.stream(scenarioCfg, {
        temperature: 0.3,
        messages: [
          {
            role: 'system',
            content: [
              '你是主动回忆制卡专家。请将用户粘贴的笔记拆解为高质量记忆卡片草稿。',
              `可用题型：${modesHint}，最多生成 ${options.maxCards} 张。`,
              '各题型 content 结构必须严格遵守：',
              '- exact: {"items": ["条1", "条2"], "ordered": true}',
              '- cloze: {"template": "原文中用 {{词条}} 标记空位"}',
              '- flashcard: {"back": "背面答案"}',
              '- semantic_qa: {"referenceAnswer": "参考答案", "keyPoints": ["得分点1", "得分点2"]}',
              '- feynman: {"referenceOutline": "讲解提纲", "keyPoints": ["要点1"], "maxFollowUps": 3}',
              '请仅输出严格合法的 JSON 对象：{"cards":[{"mode":"...","title":"...","prompt":"...","content":{...},"tags":["..."]}]}',
            ].join('\n'),
          },
          {
            role: 'user',
            content: notes,
          },
        ],
      })) {
        fullText += delta;
        yield { type: 'delta', text: delta };
      }
    } catch (err) {
      const code = err instanceof AiTransportError ? err.code : 'AI_UNAVAILABLE';
      const message =
        err instanceof AiTransportError ? err.message : 'AI 生成失败，请稍后重试';
      yield { type: 'error', code, message };
      return;
    }

    try {
      const rawObj = extractJsonFromText(fullText);
      const envelope = DraftsEnvelopeSchema.parse(rawObj);
      const validDrafts: CardDraft[] = [];

      for (const item of envelope.cards.slice(0, options.maxCards)) {
        const draftCheck = CardDraftSchema.safeParse(item);
        if (!draftCheck.success) continue;
        try {
          const validatedContent = parseCardContent(
            draftCheck.data.mode,
            draftCheck.data.content,
          );
          if (draftCheck.data.mode === 'cloze') {
            const cloze = validatedContent as ClozeContent;
            if (parseClozeTemplate(cloze.template).blanks.length === 0) {
              continue;
            }
          }
          validDrafts.push({
            ...draftCheck.data,
            content: validatedContent,
          });
        } catch {
          // Skip invalid candidate card rather than failing entire batch
        }
      }

      if (validDrafts.length === 0) {
        yield {
          type: 'error',
          code: 'AI_UNAVAILABLE',
          message: 'AI 未生成符合结构要求的有效卡片草稿，请调整笔记或重试',
        };
        return;
      }

      yield { type: 'drafts', drafts: validDrafts };
    } catch {
      yield {
        type: 'error',
        code: 'AI_UNAVAILABLE',
        message: '解析 AI 返回的卡片草稿失败，请重试',
      };
    }
  }
}
