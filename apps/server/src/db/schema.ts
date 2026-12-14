import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const authConfig = sqliteTable('auth_config', {
  id: integer('id').primaryKey(),
  passwordHash: text('password_hash').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const authSessions = sqliteTable(
  'auth_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    csrfToken: text('csrf_token').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    userAgent: text('user_agent'),
  },
  (table) => [index('idx_auth_sessions_expires_at').on(table.expiresAt)],
);

export const decks = sqliteTable('decks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const cards = sqliteTable(
  'cards',
  {
    id: text('id').primaryKey(),
    deckId: text('deck_id')
      .notNull()
      .references(() => decks.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull(),
    title: text('title').notNull().default(''),
    prompt: text('prompt').notNull(),
    contentJson: text('content_json').notNull(),
    tagsJson: text('tags_json').notNull().default('[]'),
    suspended: integer('suspended', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_cards_deck_id').on(table.deckId),
    index('idx_cards_mode').on(table.mode),
  ],
);

export const cardSchedules = sqliteTable(
  'card_schedules',
  {
    cardId: text('card_id')
      .primaryKey()
      .references(() => cards.id, { onDelete: 'cascade' }),
    due: integer('due').notNull(),
    stability: real('stability').notNull().default(0),
    difficulty: real('difficulty').notNull().default(0),
    elapsedDays: integer('elapsed_days').notNull().default(0),
    scheduledDays: integer('scheduled_days').notNull().default(0),
    learningSteps: integer('learning_steps').notNull().default(0),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    state: integer('state').notNull().default(0),
    lastReview: integer('last_review'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_card_schedules_due').on(table.due)],
);

export const reviewLogs = sqliteTable(
  'review_logs',
  {
    id: text('id').primaryKey(),
    cardId: text('card_id')
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull(),
    rating: integer('rating').notNull(),
    stateBefore: integer('state_before').notNull(),
    stateAfter: integer('state_after').notNull(),
    scheduledDays: integer('scheduled_days').notNull().default(0),
    elapsedDays: integer('elapsed_days').notNull().default(0),
    hintLevelUsed: integer('hint_level_used').notNull().default(0),
    durationMs: integer('duration_ms'),
    resultJson: text('result_json').notNull().default('{}'),
    reviewedAt: integer('reviewed_at').notNull(),
  },
  (table) => [index('idx_review_logs_card_reviewed_at').on(table.cardId, table.reviewedAt)],
);
