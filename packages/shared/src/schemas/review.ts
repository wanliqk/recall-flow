import { z } from 'zod';
import { FeynmanSummarySchema, FeynmanTurnSchema } from './ai.js';
import { CardModeSchema, FsrsRatingSchema, FsrsStateSchema } from './card.js';

export const CardScheduleDtoSchema = z.object({
  cardId: z.string(),
  due: z.number().int(),
  stability: z.number(),
  difficulty: z.number(),
  elapsedDays: z.number().int(),
  scheduledDays: z.number().int(),
  reps: z.number().int(),
  lapses: z.number().int(),
  state: FsrsStateSchema,
  lastReview: z.number().int().nullable(),
  updatedAt: z.number().int(),
});

export type CardScheduleDto = z.infer<typeof CardScheduleDtoSchema>;

export const ReviewQueueSourceSchema = z.enum(['mixed', 'deck', 'single']);
export type ReviewQueueSource = z.infer<typeof ReviewQueueSourceSchema>;

export const ReviewInterferenceLevelSchema = z.enum(['low', 'medium', 'high']);
export type ReviewInterferenceLevel = z.infer<typeof ReviewInterferenceLevelSchema>;

export const ReviewInputMethodSchema = z.enum(['voice', 'typing', 'mixed']);
export type ReviewInputMethod = z.infer<typeof ReviewInputMethodSchema>;

export const ReviewContextSchema = z.object({
  queueSource: ReviewQueueSourceSchema.default('mixed'),
  interferenceLevel: ReviewInterferenceLevelSchema.optional(),
  usedTimedPressure: z.boolean().optional(),
  peekCount: z.number().int().min(0).max(99).optional(),
  warmedUpWithChunks: z.boolean().optional(),
  clearedWorkingMemory: z.boolean().optional(),
  inputMethod: ReviewInputMethodSchema.optional(),
});

export type ReviewContext = z.infer<typeof ReviewContextSchema>;

export const MasteryTierSchema = z.enum([
  'untested',
  'prompt_assisted',
  'low_interference',
  'high_interference',
]);

export type MasteryTier = z.infer<typeof MasteryTierSchema>;

export const CardMasteryProfileSchema = z.object({
  tier: MasteryTierSchema,
  label: z.string(),
  evidenceSummary: z.string(),
  provenZeroHint: z.boolean(),
  provenHighInterference: z.boolean(),
  maxProvenElapsedDays: z.number().int().min(0),
  lastDurationMs: z.number().int().min(0).nullable(),
  recentAttemptCount: z.number().int().min(0),
});

export type CardMasteryProfile = z.infer<typeof CardMasteryProfileSchema>;

export const CardDtoSchema = z.object({
  id: z.string(),
  deckId: z.string(),
  deckName: z.string().optional(),
  mode: CardModeSchema,
  title: z.string(),
  prompt: z.string(),
  content: z.unknown(),
  tags: z.array(z.string()),
  suspended: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  schedule: CardScheduleDtoSchema,
  mastery: CardMasteryProfileSchema.optional(),
});

export type CardDto = z.infer<typeof CardDtoSchema>;

export const CreateCardRequestSchema = z.object({
  deckId: z.string().min(1, '请选择所属卡组'),
  mode: CardModeSchema,
  title: z.string().trim().max(120).default(''),
  prompt: z.string().trim().min(1, '题面/提示不能为空').max(4000),
  content: z.unknown(),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
});

export type CreateCardRequest = z.infer<typeof CreateCardRequestSchema>;

export const UpdateCardRequestSchema = z.object({
  deckId: z.string().min(1).optional(),
  title: z.string().trim().max(120).optional(),
  prompt: z.string().trim().min(1, '题面/提示不能为空').max(4000).optional(),
  content: z.unknown().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
  suspended: z.boolean().optional(),
});

export type UpdateCardRequest = z.infer<typeof UpdateCardRequestSchema>;

export const SubmitReviewRequestSchema = z.discriminatedUnion('mode', [
  z.object({
    cardId: z.string().min(1),
    mode: z.literal('exact'),
    userText: z.string().optional(),
    userItems: z.array(z.string()).optional(),
    ratingOverride: FsrsRatingSchema.optional(),
    durationMs: z.number().int().min(0).optional(),
    hintLevelUsed: z.number().int().min(0).max(3).default(0),
    practiceOnly: z.boolean().optional(),
    context: ReviewContextSchema.optional(),
  }),
  z.object({
    cardId: z.string().min(1),
    mode: z.literal('cloze'),
    userAnswers: z.array(z.string()).optional(),
    fullTextInput: z.string().optional(),
    ratingOverride: FsrsRatingSchema.optional(),
    durationMs: z.number().int().min(0).optional(),
    hintLevelUsed: z.number().int().min(0).max(3).default(0),
    practiceOnly: z.boolean().optional(),
    context: ReviewContextSchema.optional(),
  }),
  z.object({
    cardId: z.string().min(1),
    mode: z.literal('flashcard'),
    rating: FsrsRatingSchema,
    durationMs: z.number().int().min(0).optional(),
    hintLevelUsed: z.number().int().min(0).max(3).default(0),
    practiceOnly: z.boolean().optional(),
    context: ReviewContextSchema.optional(),
  }),
  z.object({
    cardId: z.string().min(1),
    mode: z.literal('semantic_qa'),
    userAnswer: z.string().trim().min(1, '请输入你的回答后再提交').max(8000),
    ratingOverride: FsrsRatingSchema.optional(),
    durationMs: z.number().int().min(0).optional(),
    hintLevelUsed: z.number().int().min(0).max(3).default(0),
    practiceOnly: z.boolean().optional(),
    context: ReviewContextSchema.optional(),
  }),
  z.object({
    cardId: z.string().min(1),
    mode: z.literal('feynman'),
    rating: FsrsRatingSchema,
    summary: FeynmanSummarySchema,
    turns: z.array(FeynmanTurnSchema).max(20).default([]),
    durationMs: z.number().int().min(0).optional(),
    hintLevelUsed: z.number().int().min(0).max(3).default(0),
    practiceOnly: z.boolean().optional(),
    context: ReviewContextSchema.optional(),
  }),
  z.object({
    cardId: z.string().min(1),
    mode: z.literal('speech'),
    userSpeech: z.string().trim().min(1, '请先口述或输入你的讲稿内容').max(12000),
    ratingOverride: FsrsRatingSchema.optional(),
    durationMs: z.number().int().min(0).optional(),
    hintLevelUsed: z.number().int().min(0).max(3).default(0),
    practiceOnly: z.boolean().optional(),
    context: ReviewContextSchema.optional(),
  }),
]);

export type SubmitReviewRequest = z.infer<typeof SubmitReviewRequestSchema>;

export interface ReviewQueueResponse {
  items: CardDto[];
  totalDue: number;
  nextShortTermDueAt?: number | null;
  upcomingShortTermCount?: number;
}

export interface SubmitReviewResponse {
  recorded: boolean;
  retryable?: boolean;
  reviewLogId?: string;
  cardId: string;
  mode: 'exact' | 'cloze' | 'flashcard' | 'semantic_qa' | 'feynman' | 'speech';
  passed: boolean;
  rating: 1 | 2 | 3 | 4 | null;
  ratingReason?: string;
  judgeResult: unknown;
  schedule: CardScheduleDto;
}

export interface ReviewLogSummary {
  id: string;
  cardId: string;
  cardTitle: string;
  cardPrompt: string;
  deckId: string;
  deckName: string;
  mode: string;
  rating: number;
  ratingReason?: string | null;
  stateBefore: number;
  stateAfter: number;
  scheduledDays: number;
  scheduledSec?: number | null;
  hintLevelUsed: number;
  durationMs: number | null;
  context?: ReviewContext | null;
  reviewedAt: number;
}

export type DiagnosticSeverity = 'high' | 'medium' | 'info';
export type DiagnosticCategory =
  | 'stubborn'
  | 'context_bound'
  | 'prompt_dependent'
  | 'decay_risk';

export interface CardDiagnosticIssue {
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  title: string;
  detail: string;
  actionLabel: string;
  actionType: 'review_card' | 'mixed_queue';
}

export interface RetentionCurvePoint {
  dayOffset: number;
  retrievability: number;
}

export interface CardDiagnosticItem {
  cardId: string;
  deckId: string;
  deckName: string;
  cardTitle: string;
  cardPrompt: string;
  mode: 'exact' | 'cloze' | 'flashcard' | 'semantic_qa' | 'feynman' | 'speech';
  mastery: CardMasteryProfile;
  schedule: {
    due: number;
    state: 0 | 1 | 2 | 3;
    stability: number;
    reps: number;
    lapses: number;
    lastReview: number | null;
  };
  retrievabilityNow: number | null;
  retrievabilityIn3Days: number | null;
  retrievabilityIn7Days: number | null;
  retentionCurve: RetentionCurvePoint[];
  recentHardOrAgainStreak: number;
  issues: CardDiagnosticIssue[];
}

export interface ReviewDiagnosticsSummary {
  tierCounts: Record<MasteryTier, number>;
  cards: CardDiagnosticItem[];
  overallCurve: RetentionCurvePoint[];
  reviewedCardCount: number;
}

export interface ReviewStatsResponse {
  dueCount: number;
  reviewedTodayCount: number;
  totalCardsCount: number;
  totalDecksCount: number;
  recentLogs: ReviewLogSummary[];
  diagnostics?: ReviewDiagnosticsSummary;
}

export interface SpeechLastParagraphStatus {
  index: number;
  passed: boolean;
  coverage: number;
  missedKeywords: string[];
}

export interface SpeechWeaknessResponse {
  cardId: string;
  hasHistory: boolean;
  reviewedAt: number | null;
  paragraphs: SpeechLastParagraphStatus[];
}
