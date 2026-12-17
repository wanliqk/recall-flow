import {
  ExtractKeywordsRequestSchema,
  FeynmanTurnRequestSchema,
  GenerateClozeRequestSchema,
  HintRequestSchema,
  NoteToCardsRequestSchema,
  StructureSpeechRequestSchema,
  type CardMode,
} from '@recall-flow/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AiGateway } from '../ai/gateway.js';
import { AiTransportError } from '../ai/transport.js';
import type { AppDatabase } from '../db/index.js';
import { cards } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { requireAuth, requireCsrf, type AppBindings } from '../middleware/auth.js';

function mapAiErrorToHttp(err: unknown): never {
  if (err instanceof AiTransportError) {
    const status =
      err.code === 'AI_UNCONFIGURED' ? 503 : err.code === 'AI_TIMEOUT' ? 504 : 502;
    throw new AppError(status, err.code, err.message);
  }
  throw new AppError(502, 'AI_UNAVAILABLE', 'AI 服务暂时不可用，请稍后重试');
}

export function createAiRoutes(db: AppDatabase, aiGateway: AiGateway) {
  const router = new Hono<AppBindings>();

  router.use('*', requireAuth, requireCsrf);

  router.get('/status', (c) => {
    return c.json(aiGateway.getStatus());
  });

  router.post('/hint', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = HintRequestSchema.parse(body);

    const card = db.select().from(cards).where(eq(cards.id, parsed.cardId)).get();
    if (!card) {
      throw new AppError(404, 'NOT_FOUND', '条目不存在');
    }

    try {
      const hint = await aiGateway.generateHint(
        {
          id: card.id,
          mode: card.mode as CardMode,
          title: card.title,
          prompt: card.prompt,
          content: JSON.parse(card.contentJson),
        },
        parsed.level,
        parsed.currentInput,
      );
      return c.json(hint);
    } catch (err) {
      mapAiErrorToHttp(err);
    }
  });

  router.post('/extract-keywords', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ExtractKeywordsRequestSchema.parse(body);

    try {
      const result = await aiGateway.extractKeywords(parsed.items, parsed.prompt);
      return c.json(result);
    } catch (err) {
      mapAiErrorToHttp(err);
    }
  });

  router.post('/structure-speech', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = StructureSpeechRequestSchema.parse(body);

    try {
      const result = await aiGateway.structureSpeech(parsed.rawText, parsed.prompt);
      return c.json(result);
    } catch (err) {
      mapAiErrorToHttp(err);
    }
  });

  router.post('/generate-cloze', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = GenerateClozeRequestSchema.parse(body);

    try {
      const result = await aiGateway.generateCloze(parsed.rawText, parsed.prompt);
      return c.json(result);
    } catch (err) {
      mapAiErrorToHttp(err);
    }
  });

  router.post('/feynman/turn', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = FeynmanTurnRequestSchema.parse(body);

    const card = db.select().from(cards).where(eq(cards.id, parsed.cardId)).get();
    if (!card) {
      throw new AppError(404, 'NOT_FOUND', '条目不存在');
    }

    if (card.mode !== 'feynman') {
      throw new AppError(400, 'VALIDATION_ERROR', '该条目不是费曼口述模式');
    }

    try {
      const turnResult = await aiGateway.runFeynmanTurn(
        {
          id: card.id,
          mode: 'feynman',
          title: card.title,
          prompt: card.prompt,
          content: JSON.parse(card.contentJson),
        },
        parsed.history,
        parsed.userExplanation,
        parsed.finishNow,
      );
      return c.json(turnResult);
    } catch (err) {
      mapAiErrorToHttp(err);
    }
  });

  router.post('/note-to-cards/stream', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = NoteToCardsRequestSchema.parse(body);

    return streamSSE(c, async (stream) => {
      for await (const event of aiGateway.streamNoteToCards(parsed.notes, {
        preferredModes: parsed.preferredModes,
        maxCards: parsed.maxCards,
      })) {
        await stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event),
        });
      }
      await stream.writeSSE({
        event: 'done',
        data: JSON.stringify({ done: true }),
      });
    });
  });

  return router;
}
