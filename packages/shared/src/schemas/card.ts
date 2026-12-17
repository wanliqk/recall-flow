import { z } from 'zod';

export const CardModeSchema = z.enum([
  'exact',
  'cloze',
  'flashcard',
  'semantic_qa',
  'feynman',
  'speech',
]);

export type CardMode = z.infer<typeof CardModeSchema>;

export const FsrsRatingSchema = z.union([
  z.literal(1), // Again
  z.literal(2), // Hard
  z.literal(3), // Good
  z.literal(4), // Easy
]);

export type FsrsRating = z.infer<typeof FsrsRatingSchema>;

export const FsrsStateSchema = z.union([
  z.literal(0), // New
  z.literal(1), // Learning
  z.literal(2), // Review
  z.literal(3), // Relearning
]);

export type FsrsState = z.infer<typeof FsrsStateSchema>;

export const ExactContentSchema = z.object({
  items: z.array(z.string().min(1)).min(1),
  ordered: z.boolean().default(true),
  keywords: z.array(z.array(z.string().trim().min(1))).optional(),
  notes: z.string().optional(),
});

export const ClozeContentSchema = z.object({
  template: z.string().min(1),
  notes: z.string().optional(),
});

export const FlashcardContentSchema = z.object({
  back: z.string().min(1),
  notes: z.string().optional(),
});

export const SemanticQaContentSchema = z.object({
  referenceAnswer: z.string().optional(),
  keyPoints: z.array(z.string().min(1)).default([]),
  notes: z.string().optional(),
});

export const FeynmanContentSchema = z.object({
  referenceOutline: z.string().optional(),
  keyPoints: z.array(z.string().min(1)).default([]),
  maxFollowUps: z.number().int().min(1).max(5).default(3),
});

export const SpeechSectionSchema = z.object({
  title: z.string().trim().min(1).max(40),
  startIndex: z.number().int().min(0),
  endIndex: z.number().int().min(0),
});

export type SpeechSection = z.infer<typeof SpeechSectionSchema>;

export const SpeechContentSchema = z.object({
  paragraphs: z.array(z.string().min(1)).min(1),
  keywords: z.array(z.array(z.string().trim().min(1))).default([]),
  cues: z.array(z.array(z.string().trim().min(1))).default([]),
  sections: z.array(SpeechSectionSchema).default([]),
  targetDurationSec: z.number().int().min(10).max(600).default(60),
  notes: z.string().optional(),
});

export const CardContentByModeSchema = {
  exact: ExactContentSchema,
  cloze: ClozeContentSchema,
  flashcard: FlashcardContentSchema,
  semantic_qa: SemanticQaContentSchema,
  feynman: FeynmanContentSchema,
  speech: SpeechContentSchema,
} as const;

export type ExactContent = z.infer<typeof ExactContentSchema>;
export type ClozeContent = z.infer<typeof ClozeContentSchema>;
export type FlashcardContent = z.infer<typeof FlashcardContentSchema>;
export type SemanticQaContent = z.infer<typeof SemanticQaContentSchema>;
export type FeynmanContent = z.infer<typeof FeynmanContentSchema>;
export type SpeechContent = z.infer<typeof SpeechContentSchema>;

export type CardContent =
  | ExactContent
  | ClozeContent
  | FlashcardContent
  | SemanticQaContent
  | FeynmanContent
  | SpeechContent;

export function parseCardContent(mode: CardMode, raw: unknown): CardContent {
  return CardContentByModeSchema[mode].parse(raw);
}
