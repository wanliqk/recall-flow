import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createDatabase, runMigrations, type DatabaseHandle } from '../db/index.js';
import { CSRF_HEADER_NAME } from '../middleware/auth.js';

function extractCookie(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('M2 decks, cards, mixed review queue, and transactional FSRS submission', () => {
  let dbHandle: DatabaseHandle;
  let app: ReturnType<typeof createApp>;
  let cookie: string;
  let csrfToken: string;

  beforeEach(async () => {
    dbHandle = createDatabase(':memory:');
    runMigrations(dbHandle.db);
    app = createApp({
      db: dbHandle.db,
      config: loadConfig({ NODE_ENV: 'test', COOKIE_SECURE: 'false' }),
    });

    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'test-password-123' }),
    });
    cookie = extractCookie(setupRes);
    const body = await setupRes.json();
    csrfToken = body.csrfToken;
  });

  afterEach(() => {
    dbHandle.close();
  });

  function authHeaders(withCsrf = false): Record<string, string> {
    return {
      cookie,
      ...(withCsrf ? { [CSRF_HEADER_NAME]: csrfToken, 'content-type': 'application/json' } : {}),
    };
  }

  it('enforces auth and CSRF on deck and review endpoints', async () => {
    const unauth = await app.request('/api/decks');
    expect(unauth.status).toBe(401);

    const noCsrf = await app.request('/api/decks', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '未带 CSRF' }),
    });
    expect(noCsrf.status).toBe(403);
  });

  it('completes full deck -> 3-mode cards -> mixed queue -> FSRS review -> stats lifecycle', async () => {
    // 1. Create two decks
    const deck1Res = await app.request('/api/decks', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ name: '计算机网络', description: '核心协议' }),
    });
    expect(deck1Res.status).toBe(201);
    const deck1 = (await deck1Res.json()).deck;

    const deck2Res = await app.request('/api/decks', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ name: '设计原则', description: '工程基础' }),
    });
    expect(deck2Res.status).toBe(201);
    const deck2 = (await deck2Res.json()).deck;

    // 2. Reject invalid cloze without {{...}}
    const badClozeRes = await app.request('/api/cards', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({
        deckId: deck1.id,
        mode: 'cloze',
        prompt: '无效挖空',
        content: { template: '这里没有任何挖空标记' },
      }),
    });
    expect(badClozeRes.status).toBe(400);

    // 3. Create 3 cards across 2 decks and 3 modes
    const exactCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({
            deckId: deck2.id,
            mode: 'exact',
            title: 'OOP 三大特性',
            prompt: '按顺序默写面向对象三大特性',
            content: { items: ['封装', '继承', '多态'], ordered: true },
          }),
        })
      ).json()
    ).card;

    const clozeCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({
            deckId: deck1.id,
            mode: 'cloze',
            title: 'TCP 三次握手',
            prompt: '补全三次握手报文',
            content: { template: '三次握手依次发送 {{SYN}}、{{SYN-ACK}}、{{ACK}}。' },
          }),
        })
      ).json()
    ).card;

    const flashCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({
            deckId: deck1.id,
            mode: 'flashcard',
            title: 'HTTP 409',
            prompt: 'HTTP 状态码 409 的含义是什么？',
            content: { back: 'Conflict，表示请求与服务器当前状态冲突' },
          }),
        })
      ).json()
    ).card;

    // 4. Today's mixed due queue contains all 3 cards across decks
    const queueRes = await app.request('/api/review/queue', { headers: authHeaders() });
    expect(queueRes.status).toBe(200);
    const queue = await queueRes.json();
    expect(queue.totalDue).toBe(3);
    expect(queue.items).toHaveLength(3);

    // 5. Submit exact recall (passing with numbering & punctuation)
    const exactSubmit = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          cardId: exactCard.id,
          mode: 'exact',
          userText: '1. 封装；\n2、继承。\n3) 多态！',
          durationMs: 12000,
          context: { queueSource: 'mixed', usedTimedPressure: true, peekCount: 0 },
        }),
      })
    ).json();
    expect(exactSubmit.passed).toBe(true);
    // 100% accurate + zero hint + fluent 12s + mixed high interference + timed pressure -> Easy (4)
    expect(exactSubmit.rating).toBe(4);
    expect(exactSubmit.ratingReason).toContain('晋升 Easy');
    expect(exactSubmit.schedule.reps).toBe(1);
    expect(exactSubmit.schedule.due).toBeGreaterThan(Date.now());

    // 6. Submit cloze (failing one blank -> rating 1 Again)
    const clozeSubmit = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          cardId: clozeCard.id,
          mode: 'cloze',
          userAnswers: ['SYN', 'FIN', 'ACK'],
        }),
      })
    ).json();
    expect(clozeSubmit.passed).toBe(false);
    expect(clozeSubmit.rating).toBe(1);
    expect(clozeSubmit.judgeResult.blankResults[1].matched).toBe(false);

    // 7. Submit flashcard self-rating Easy (4)
    const flashSubmit = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          cardId: flashCard.id,
          mode: 'flashcard',
          rating: 4,
        }),
      })
    ).json();
    expect(flashSubmit.passed).toBe(true);
    expect(flashSubmit.rating).toBe(4);
    expect(flashSubmit.schedule.scheduledDays).toBeGreaterThanOrEqual(1);

    // 8. Queue is now empty (all 3 cards moved to future due dates), while 1 short-term card (cloze Again) is upcoming
    const afterQueue = await (
      await app.request('/api/review/queue', { headers: authHeaders() })
    ).json();
    expect(afterQueue.totalDue).toBe(0);
    expect(afterQueue.upcomingShortTermCount).toBe(1);
    expect(afterQueue.nextShortTermDueAt).toBeGreaterThan(Date.now());

    // 8b. Learn-ahead pulls only upcoming Learning/Relearning cards (not the graduated Easy cards)
    const learnAheadQueue = await (
      await app.request('/api/review/queue?learnAheadSec=1800', { headers: authHeaders() })
    ).json();
    expect(learnAheadQueue.items).toHaveLength(1);

    // 9. Stats reflect 3 reviews today and 2 decks / 3 cards
    const stats = await (
      await app.request('/api/review/stats', { headers: authHeaders() })
    ).json();
    expect(stats.totalDecksCount).toBe(2);
    expect(stats.totalCardsCount).toBe(3);
    expect(stats.reviewedTodayCount).toBe(3);
    expect(stats.dueCount).toBe(0);
    expect(stats.recentLogs).toHaveLength(3);
    const exactLog = stats.recentLogs.find((l: { cardId: string }) => l.cardId === exactCard.id);
    expect(exactLog.context).toMatchObject({
      queueSource: 'mixed',
      interferenceLevel: 'high',
      usedTimedPressure: true,
    });
    expect(exactLog.durationMs).toBe(12000);

    // 10. Deleting deck1 cascades its 2 cards
    const delRes = await app.request(`/api/decks/${deck1.id}`, {
      method: 'DELETE',
      headers: authHeaders(true),
    });
    expect(delRes.status).toBe(200);

    const remainingCards = await (
      await app.request('/api/cards', { headers: authHeaders() })
    ).json();
    expect(remainingCards.items).toHaveLength(1);
    expect(remainingCards.items[0].id).toBe(exactCard.id);
    expect(remainingCards.items[0].mastery.provenZeroHint).toBe(true);
    expect(remainingCards.items[0].mastery.provenHighInterference).toBe(true);
  });

  it('supports speech mode with anchor-keyword coverage tolerance and FSRS scheduling', async () => {
    const deck = (
      await (
        await app.request('/api/decks', {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({ name: '面试口述' }),
        })
      ).json()
    ).deck;

    const speechCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({
            deckId: deck.id,
            mode: 'speech',
            title: '1 分钟自我介绍',
            prompt: '流畅口述自我介绍核心要点',
            content: {
              paragraphs: [
                '技术方面，我主要使用 Python、Java 和 Vue 3 进行全栈开发。',
                '独立开发了商户运营智能体，覆盖六十家门店。',
              ],
              keywords: [
                ['Python', 'Java', 'Vue 3'],
                ['商户运营智能体', '六十家门店'],
              ],
              targetDurationSec: 60,
            },
          }),
        })
      ).json()
    ).card;

    // Spoken naturally without "和" -> 100% anchor coverage -> Good (3)
    const submitRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          cardId: speechCard.id,
          mode: 'speech',
          userSpeech: '技术上我主要用 python java vue3 做开发，还独立做了商户运营智能体，上线覆盖六十家门店。',
        }),
      })
    ).json();

    expect(submitRes.recorded).toBe(true);
    expect(submitRes.passed).toBe(true);
    expect(submitRes.rating).toBe(3);
    expect(submitRes.judgeResult.coverage).toBe(1);
    expect(submitRes.schedule.reps).toBe(1);

    // Single-card queue fetches the card even when it is no longer due
    const singleQueue = await (
      await app.request(`/api/review/queue?cardId=${speechCard.id}`, {
        headers: authHeaders(),
      })
    ).json();
    expect(singleQueue.items).toHaveLength(1);
    expect(singleQueue.items[0].id).toBe(speechCard.id);
    expect(singleQueue.totalDue).toBe(0);

    // Submitting in practiceOnly mode returns judge result without mutating FSRS schedule or logs
    const beforeDue = submitRes.schedule.due;
    const practiceRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          cardId: speechCard.id,
          mode: 'speech',
          userSpeech: '只讲了一句 python',
          practiceOnly: true,
        }),
      })
    ).json();
    expect(practiceRes.recorded).toBe(false);
    expect(practiceRes.passed).toBe(false);
    expect(practiceRes.schedule.reps).toBe(1);
    expect(practiceRes.schedule.due).toBe(beforeDue);

    const statsAfterPractice = await (
      await app.request('/api/review/stats', { headers: authHeaders() })
    ).json();
    expect(statsAfterPractice.reviewedTodayCount).toBe(1);
  });
});
