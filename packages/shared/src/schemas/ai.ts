import { z } from 'zod';
import { CardModeSchema, FsrsRatingSchema } from './card.js';

export const AiScenarioSchema = z.enum([
  'note_to_cards',
  'hint',
  'semantic_judge',
  'feynman',
]);

export type AiScenario = z.infer<typeof AiScenarioSchema>;

export const AiScenarioStatusSchema = z.object({
  configured: z.boolean(),
  model: z.string(),
  timeoutMs: z.number().int(),
});

export type AiScenarioStatus = z.infer<typeof AiScenarioStatusSchema>;

export const AiStatusResponseSchema = z.object({
  configured: z.boolean(),
  scenarios: z.record(AiScenarioSchema, AiScenarioStatusSchema),
});

export type AiStatusResponse = z.infer<typeof AiStatusResponseSchema>;

// 1. Note-to-cards
export const NoteToCardsRequestSchema = z.object({
  notes: z.string().trim().min(10, '笔记内容至少需要 10 个字符').max(20000, '单次笔记不超过 20000 字'),
  preferredModes: z.array(CardModeSchema).optional(),
  maxCards: z.number().int().min(1).max(20).default(6),
});

export type NoteToCardsRequest = z.infer<typeof NoteToCardsRequestSchema>;

export const CardDraftSchema = z.object({
  mode: CardModeSchema,
  title: z.string().trim().max(120).default(''),
  prompt: z.string().trim().min(1).max(4000),
  content: z.unknown(),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
});

export type CardDraft = z.infer<typeof CardDraftSchema>;

export const BatchCreateCardsRequestSchema = z.object({
  deckId: z.string().min(1, '请选择目标卡组'),
  cards: z.array(CardDraftSchema).min(1, '至少选择一条卡片入库').max(50),
});

export type BatchCreateCardsRequest = z.infer<typeof BatchCreateCardsRequestSchema>;

// 2. 3-level progressive hints
export const HintLevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type HintLevel = z.infer<typeof HintLevelSchema>;

export const HintRequestSchema = z.object({
  cardId: z.string().min(1),
  level: HintLevelSchema,
  currentInput: z.string().max(4000).optional(),
});

export type HintRequest = z.infer<typeof HintRequestSchema>;

export const HintResponseSchema = z.object({
  cardId: z.string(),
  level: HintLevelSchema,
  hint: z.string(),
  ratingCapNote: z.string(),
});

export type HintResponse = z.infer<typeof HintResponseSchema>;

// 2b. AI keyword anchor extraction for exact recall
export const ExtractKeywordsRequestSchema = z.object({
  items: z.array(z.string().trim().min(1)).min(1, '至少需要一条内容').max(50, '单次最多提取 50 条'),
  prompt: z.string().max(4000).optional(),
});

export type ExtractKeywordsRequest = z.infer<typeof ExtractKeywordsRequestSchema>;

export const ExtractKeywordsResponseSchema = z.object({
  keywords: z.array(z.array(z.string())),
  cues: z.array(z.array(z.string())).optional(),
});

export type ExtractKeywordsResponse = z.infer<typeof ExtractKeywordsResponseSchema>;

// 2c. AI one-click speech structuring (semantic modules + short clauses + cues + atomic keywords)
export const StructureSpeechRequestSchema = z.object({
  rawText: z
    .string()
    .trim()
    .min(10, '讲稿内容至少需要 10 个字')
    .max(12000, '单次讲稿不超过 12000 字'),
  prompt: z.string().max(4000).optional(),
});

export type StructureSpeechRequest = z.infer<typeof StructureSpeechRequestSchema>;

export const StructureSpeechResponseSchema = z.object({
  paragraphs: z.array(z.string()),
  keywords: z.array(z.array(z.string())),
  cues: z.array(z.array(z.string())),
  sections: z.array(
    z.object({
      title: z.string(),
      startIndex: z.number().int().min(0),
      endIndex: z.number().int().min(0),
    }),
  ),
});

export type StructureSpeechResponse = z.infer<typeof StructureSpeechResponseSchema>;

// 2d. AI one-click cloze blank generation (verbatim-safe)
export const GenerateClozeRequestSchema = z.object({
  rawText: z
    .string()
    .trim()
    .min(5, '原文内容至少需要 5 个字')
    .max(4000, '单条挖空原文不超过 4000 字'),
  prompt: z.string().max(4000).optional(),
});

export type GenerateClozeRequest = z.infer<typeof GenerateClozeRequestSchema>;

export const GenerateClozeResponseSchema = z.object({
  template: z.string(),
  blanks: z.array(z.string()),
});

export type GenerateClozeResponse = z.infer<typeof GenerateClozeResponseSchema>;

// 3. Semantic QA 4-state judge
export const SemanticVerdictSchema = z.enum([
  'correct',
  'partial',
  'incorrect',
  'unverifiable',
]);

export type SemanticVerdict = z.infer<typeof SemanticVerdictSchema>;

export const SemanticJudgeResultSchema = z.object({
  verdict: SemanticVerdictSchema,
  shortCircuited: z.boolean().default(false),
  feedback: z.string(),
  matchedKeyPoints: z.array(z.string()).default([]),
  missedKeyPoints: z.array(z.string()).default([]),
});

export type SemanticJudgeResult = z.infer<typeof SemanticJudgeResultSchema>;

// 4. Feynman oral follow-up
export const FeynmanTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(8000),
});

export type FeynmanTurn = z.infer<typeof FeynmanTurnSchema>;

export const FeynmanTurnRequestSchema = z.object({
  cardId: z.string().min(1),
  history: z.array(FeynmanTurnSchema).max(20).default([]),
  userExplanation: z.string().trim().min(1, '请先输入你的讲解内容').max(8000),
  finishNow: z.boolean().default(false),
});

export type FeynmanTurnRequest = z.infer<typeof FeynmanTurnRequestSchema>;

export const FeynmanSummarySchema = z.object({
  masteryRating: FsrsRatingSchema,
  passed: z.boolean(),
  strengths: z.array(z.string()).default([]),
  blindSpots: z.array(z.string()).default([]),
  summary: z.string(),
});

export type FeynmanSummary = z.infer<typeof FeynmanSummarySchema>;

export const FeynmanTurnResponseSchema = z.object({
  done: z.boolean(),
  round: z.number().int().min(1),
  maxRounds: z.number().int().min(1),
  followUpQuestion: z.string().optional(),
  probeFocus: z.string().optional(),
  summary: FeynmanSummarySchema.optional(),
});

export type FeynmanTurnResponse = z.infer<typeof FeynmanTurnResponseSchema>;
