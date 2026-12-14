import { z } from 'zod';

export const CreateDeckRequestSchema = z.object({
  name: z.string().trim().min(1, '卡组名称不能为空').max(100, '卡组名称不能超过 100 字'),
  description: z.string().trim().max(500, '描述不能超过 500 字').default(''),
});

export type CreateDeckRequest = z.infer<typeof CreateDeckRequestSchema>;

export const UpdateDeckRequestSchema = z.object({
  name: z.string().trim().min(1, '卡组名称不能为空').max(100).optional(),
  description: z.string().trim().max(500).optional(),
  archived: z.boolean().optional(),
});

export type UpdateDeckRequest = z.infer<typeof UpdateDeckRequestSchema>;

export const DeckSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  archived: z.boolean(),
  cardCount: z.number().int(),
  dueCount: z.number().int(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

export type DeckSummary = z.infer<typeof DeckSummarySchema>;
