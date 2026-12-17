import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAiConfig } from '../ai/config.js';
import { AiGateway } from '../ai/gateway.js';
import { AiTransportError, type AiTransport } from '../ai/transport.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createDatabase, runMigrations, type DatabaseHandle } from '../db/index.js';
import { cardSchedules, reviewLogs } from '../db/schema.js';
import { CSRF_HEADER_NAME } from '../middleware/auth.js';

function extractCookie(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

function createConfiguredAiConfig() {
  return loadAiConfig({
    AI_BASE_URL: 'https://mock-ai.local/v1',
    AI_API_KEY: 'test-key',
    AI_MODEL: 'mock-fast',
    AI_SEMANTIC_JUDGE_MODEL: 'mock-reasoner',
    AI_FEYNMAN_MODEL: 'mock-reasoner',
  });
}

describe('M3 AI gateway, 3-level hints, semantic QA, Feynman, and note-to-cards regression', () => {
  let dbHandle: DatabaseHandle;

  beforeEach(() => {
    dbHandle = createDatabase(':memory:');
    runMigrations(dbHandle.db);
  });

  afterEach(() => {
    dbHandle.close();
  });

  async function bootstrapApp(aiGateway: AiGateway) {
    const app = createApp({
      db: dbHandle.db,
      config: loadConfig({ NODE_ENV: 'test', COOKIE_SECURE: 'false' }),
      aiGateway,
    });

    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'test-password-123' }),
    });
    const cookie = extractCookie(setupRes);
    const { csrfToken } = await setupRes.json();

    const headers = (withCsrf = false): Record<string, string> => ({
      cookie,
      ...(withCsrf ? { [CSRF_HEADER_NAME]: csrfToken, 'content-type': 'application/json' } : {}),
    });

    const deck = (
      await (
        await app.request('/api/decks', {
          method: 'POST',
          headers: headers(true),
          body: JSON.stringify({ name: 'M3 回归测试卡组' }),
        })
      ).json()
    ).deck;

    return { app, headers, deck };
  }

  it('keeps M2 modes and semantic exact-hit working when AI is offline, and never records mistakes on AI failure/timeout', async () => {
    const offlineGateway = new AiGateway(loadAiConfig({}));
    const { app, headers, deck } = await bootstrapApp(offlineGateway);

    const status = await (await app.request('/api/ai/status', { headers: headers() })).json();
    expect(status.configured).toBe(false);

    // M2 exact mode still works 100% offline
    const exactCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: headers(true),
          body: JSON.stringify({
            deckId: deck.id,
            mode: 'exact',
            prompt: '默写 ACID',
            content: { items: ['原子性', '一致性', '隔离性', '持久性'], ordered: true },
          }),
        })
      ).json()
    ).card;

    const exactRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: exactCard.id,
          mode: 'exact',
          userText: '原子性\n一致性\n隔离性\n持久性',
        }),
      })
    ).json();
    expect(exactRes.recorded).toBe(true);
    expect(exactRes.passed).toBe(true);

    // Semantic QA card
    const qaCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: headers(true),
          body: JSON.stringify({
            deckId: deck.id,
            mode: 'semantic_qa',
            title: 'SQLite WAL 模式',
            prompt: 'SQLite 开启 WAL 模式的主要好处是什么？',
            content: {
              referenceAnswer: '读写并发性能更好，读不阻塞写，写不阻塞读',
              keyPoints: ['读写并发', '不互相阻塞'],
            },
          }),
        })
      ).json()
    ).card;

    // 1. Non-exact answer while AI is offline -> unverifiable, NOT recorded as mistake
    const beforeSchedule = dbHandle.db
      .select()
      .from(cardSchedules)
      .where(eq(cardSchedules.cardId, qaCard.id))
      .get()!;

    const offlineQaRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: qaCard.id,
          mode: 'semantic_qa',
          userAnswer: '可以提高并发性能',
        }),
      })
    ).json();
    expect(offlineQaRes.recorded).toBe(false);
    expect(offlineQaRes.retryable).toBe(true);
    expect(offlineQaRes.rating).toBeNull();
    expect(offlineQaRes.judgeResult.verdict).toBe('unverifiable');

    const afterSchedule = dbHandle.db
      .select()
      .from(cardSchedules)
      .where(eq(cardSchedules.cardId, qaCard.id))
      .get()!;
    expect(afterSchedule.reps).toBe(beforeSchedule.reps);
    expect(afterSchedule.due).toBe(beforeSchedule.due);
    expect(
      dbHandle.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, qaCard.id)).all(),
    ).toHaveLength(0);

    // 2. Exact-hit short-circuit succeeds even when AI is offline!
    const exactHitRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: qaCard.id,
          mode: 'semantic_qa',
          userAnswer: '读写并发性能更好，读不阻塞写，写不阻塞读！',
        }),
      })
    ).json();
    expect(exactHitRes.recorded).toBe(true);
    expect(exactHitRes.passed).toBe(true);
    expect(exactHitRes.rating).toBe(3);
    expect(exactHitRes.judgeResult.shortCircuited).toBe(true);
  });

  it('handles semantic QA 4-state verdicts, AI timeout without mistake, and 3-level hint FSRS rating caps', async () => {
    let nextJudgeResponse: string | 'TIMEOUT' = '';
    const mockTransport: AiTransport = {
      async complete(_cfg, options) {
        const sys = options.messages[0]?.content ?? '';
        if (sys.includes('记忆锚点与演讲提词专家')) {
          return JSON.stringify({
            keywords: [
              ['赵万里', '企业级应用开发', '业务流程自动化'],
              ['Python', 'Java', 'Vue 3', '数据库', '接口开发', 'Docker', '大模型 API', 'Agent开发', '业务自动化'],
              ['LangGraph 和 MCP', '人工审批和权限校验', '中和反应'],
            ],
            cues: [
              ['个人定位', '核心业务领域'],
              ['全栈语言', '工程部署', 'AI 与自动化实践'],
              ['技术框架', '风控机制'],
            ],
          });
        }
        if (sys.includes('渐进式卡壳提示')) {
          const req = JSON.parse(options.messages[1]?.content ?? '{}');
          return JSON.stringify({ hint: `第 ${req.level} 级提示内容` });
        }
        if (nextJudgeResponse === 'TIMEOUT') {
          throw new AiTransportError('AI_TIMEOUT', 'AI 响应超时，请稍后重试');
        }
        return nextJudgeResponse;
      },
      async *stream() {
        yield '';
      },
    };

    const gateway = new AiGateway(createConfiguredAiConfig(), mockTransport);
    const { app, headers, deck } = await bootstrapApp(gateway);

    const qaCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: headers(true),
          body: JSON.stringify({
            deckId: deck.id,
            mode: 'semantic_qa',
            prompt: '解释 HTTP 幂等性',
            content: {
              referenceAnswer: '多次执行同一请求对资源状态产生的副作用与执行一次相同',
              keyPoints: ['多次执行', '副作用相同'],
            },
          }),
        })
      ).json()
    ).card;

    // 1. Progressive hints 1 -> 2 -> 3
    for (const level of [1, 2, 3] as const) {
      const hintRes = await app.request('/api/ai/hint', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({ cardId: qaCard.id, level }),
      });
      expect(hintRes.status).toBe(200);
      const hintBody = await hintRes.json();
      expect(hintBody.level).toBe(level);
      expect(hintBody.hint).toContain(`第 ${level} 级提示`);
    }

    // 1b. AI keyword anchor extraction for exact/speech recall: preserves >5 keywords and repairs paraphrased tokens
    const kwRes = await app.request('/api/ai/extract-keywords', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({
        items: [
          '我叫赵万里，从事企业级应用开发与业务流程自动化',
          '主要使用 Python、Java 和 Vue 3，熟悉数据库、接口开发及 Docker，具备大模型 API 对接、Agent 应用开发和业务自动化经验',
          '基于 LangGraph 和 MCP 实现功能，并通过人工审批和权限校验保障可控，类似化学中和反应',
        ],
      }),
    });
    expect(kwRes.status).toBe(200);
    const kwBody = await kwRes.json();
    expect(kwBody.keywords[0]).toEqual(['赵万里', '企业级应用开发', '业务流程自动化']);
    // "Agent开发" was paraphrased by AI -> repaired into verbatim tokens present in original ("Agent", "开发"), and >5 keywords kept
    expect(kwBody.keywords[1]).toContain('Docker');
    expect(kwBody.keywords[1]).toContain('大模型 API');
    expect(kwBody.keywords[1]).toContain('业务自动化');
    expect(kwBody.keywords[1]).toContain('Agent');
    expect(kwBody.keywords[1]).not.toContain('Agent开发');
    expect(kwBody.keywords[1].length).toBeGreaterThan(6);
    // Compound anchors with conjunctions split into atomic terms, while real words like "中和反应" stay intact
    expect(kwBody.keywords[2]).toEqual(['LangGraph', 'MCP', '人工审批', '权限校验', '中和反应']);
    expect(kwBody.cues).toEqual([
      ['个人定位', '核心业务领域'],
      ['全栈语言', '工程部署', 'AI 与自动化实践'],
      ['技术框架', '风控机制'],
    ]);

    // 2. AI timeout -> unverifiable, NOT recorded
    nextJudgeResponse = 'TIMEOUT';
    const timeoutRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: qaCard.id,
          mode: 'semantic_qa',
          userAnswer: '多次调用结果一样',
        }),
      })
    ).json();
    expect(timeoutRes.recorded).toBe(false);
    expect(timeoutRes.judgeResult.verdict).toBe('unverifiable');
    expect(
      dbHandle.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, qaCard.id)).all(),
    ).toHaveLength(0);

    // 3. Partial verdict -> Hard (2), recorded
    nextJudgeResponse = JSON.stringify({
      verdict: 'partial',
      feedback: '提到了多次调用，但未强调副作用一致。',
      matchedKeyPoints: ['多次执行'],
      missedKeyPoints: ['副作用相同'],
    });
    const partialRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: qaCard.id,
          mode: 'semantic_qa',
          userAnswer: '多次调用结果一样',
        }),
      })
    ).json();
    expect(partialRes.recorded).toBe(true);
    expect(partialRes.rating).toBe(2);

    // 4. Correct verdict WITH hintLevelUsed=2 -> rating capped at Hard (2)
    nextJudgeResponse = JSON.stringify({
      verdict: 'correct',
      feedback: '回答准确',
      matchedKeyPoints: ['多次执行', '副作用相同'],
      missedKeyPoints: [],
    });
    const cappedRes = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: qaCard.id,
          mode: 'semantic_qa',
          userAnswer: '同一请求执行一次与多次对服务端资源副作用一致',
          hintLevelUsed: 2,
        }),
      })
    ).json();
    expect(cappedRes.recorded).toBe(true);
    expect(cappedRes.passed).toBe(true);
    expect(cappedRes.rating).toBe(2);
  });

  it('runs Feynman 3-round follow-up cap + summary and streams note-to-cards into batch import', async () => {
    const mockTransport: AiTransport = {
      async complete(_cfg, options) {
        const sys = options.messages[0]?.content ?? '';
        if (sys.includes('费曼学习法追问者')) {
          const req = JSON.parse(options.messages[1]?.content ?? '{}');
          return JSON.stringify({
            followUpQuestion: `第 ${req.round} 轮追问：能举例说明为什么不会阻塞吗？`,
            probeFocus: '并发细节',
          });
        }
        if (sys.includes('费曼学习法导师')) {
          return JSON.stringify({
            masteryRating: 3,
            passed: true,
            strengths: ['核心原理表达清晰'],
            blindSpots: ['未提及 checkpoint 机制'],
            summary: '整体掌握良好，可补充了解 WAL checkpoint。',
          });
        }
        throw new Error('Unexpected complete call');
      },
      async *stream() {
        const payload = JSON.stringify({
          cards: [
            {
              mode: 'cloze',
              title: 'B+ 树叶子节点',
              prompt: '补全 B+ 树特性',
              content: { template: 'B+ 树所有数据都存储在 {{叶子节点}}，并通过 {{双向链表}} 连接。' },
              tags: ['数据库'],
            },
            {
              mode: 'semantic_qa',
              title: '索引下推',
              prompt: '什么是索引下推（ICP）？',
              content: {
                referenceAnswer: '在存储引擎层利用联合索引字段提前过滤不符合条件的记录，减少回表',
                keyPoints: ['存储引擎层过滤', '减少回表'],
              },
              tags: ['MySQL'],
            },
          ],
        });
        // Stream in chunks
        yield payload.slice(0, 60);
        yield payload.slice(60);
      },
    };

    const gateway = new AiGateway(createConfiguredAiConfig(), mockTransport);
    const { app, headers, deck } = await bootstrapApp(gateway);

    // 1. Feynman card with maxFollowUps = 3
    const feynmanCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: headers(true),
          body: JSON.stringify({
            deckId: deck.id,
            mode: 'feynman',
            title: '费曼讲解 WAL',
            prompt: '用通俗语言讲解数据库 WAL（预写日志）',
            content: {
              referenceOutline: '先写顺序日志再刷盘，保证崩溃恢复与性能',
              keyPoints: ['顺序写', '崩溃恢复'],
              maxFollowUps: 3,
            },
          }),
        })
      ).json()
    ).card;

    // Round 1 -> follow-up
    const r1 = await (
      await app.request('/api/ai/feynman/turn', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: feynmanCard.id,
          history: [],
          userExplanation: '先把修改记到日志里，再慢慢写回数据页。',
        }),
      })
    ).json();
    expect(r1.done).toBe(false);
    expect(r1.round).toBe(1);
    expect(r1.followUpQuestion).toContain('第 1 轮追问');

    // Round 2 -> follow-up
    const h2 = [
      { role: 'user', content: '先把修改记到日志里，再慢慢写回数据页。' },
      { role: 'assistant', content: r1.followUpQuestion },
    ];
    const r2 = await (
      await app.request('/api/ai/feynman/turn', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: feynmanCard.id,
          history: h2,
          userExplanation: '因为追加日志是顺序 I/O，比随机改数据页快得多。',
        }),
      })
    ).json();
    expect(r2.done).toBe(false);
    expect(r2.round).toBe(2);

    // Round 3 -> hits maxFollowUps cap and returns final summary!
    const h3 = [
      ...h2,
      { role: 'user', content: '因为追加日志是顺序 I/O，比随机改数据页快得多。' },
      { role: 'assistant', content: r2.followUpQuestion },
    ];
    const r3 = await (
      await app.request('/api/ai/feynman/turn', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: feynmanCard.id,
          history: h3,
          userExplanation: '崩溃重启时只要重放日志就能恢复未刷盘的数据。',
        }),
      })
    ).json();
    expect(r3.done).toBe(true);
    expect(r3.round).toBe(3);
    expect(r3.summary.masteryRating).toBe(3);
    expect(r3.summary.blindSpots).toContain('未提及 checkpoint 机制');

    // Commit Feynman review
    const feynmanCommit = await (
      await app.request('/api/review/submit', {
        method: 'POST',
        headers: headers(true),
        body: JSON.stringify({
          cardId: feynmanCard.id,
          mode: 'feynman',
          rating: r3.summary.masteryRating,
          summary: r3.summary,
          turns: h3,
        }),
      })
    ).json();
    expect(feynmanCommit.recorded).toBe(true);
    expect(feynmanCommit.rating).toBe(3);

    // 2. Note-to-cards SSE streaming -> user reviews -> batch import
    const sseRes = await app.request('/api/ai/note-to-cards/stream', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({
        notes: 'B+ 树所有数据存储在叶子节点并用双向链表连接；索引下推在引擎层提前过滤减少回表。',
        maxCards: 5,
      }),
    });
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain('event: status');
    expect(sseText).toContain('event: delta');
    expect(sseText).toContain('event: drafts');

    // Extract drafts event payload
    const draftsLine = sseText
      .split('\n')
      .find((line) => line.startsWith('data:') && line.includes('"type":"drafts"'));
    expect(draftsLine).toBeTruthy();
    const draftsPayload = JSON.parse(draftsLine!.slice(5).trim());
    expect(draftsPayload.drafts).toHaveLength(2);

    // Batch import approved drafts
    const batchRes = await app.request('/api/cards/batch', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({
        deckId: deck.id,
        cards: draftsPayload.drafts,
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchBody = await batchRes.json();
    expect(batchBody.items).toHaveLength(2);
  });

  it('structures raw speech scripts into semantic modules via AI and reports historical weak paragraphs', async () => {
    const mockTransport: AiTransport = {
      async complete(_cfg, options) {
        const sys = options.messages[0]?.content ?? '';
        if (sys.includes('演讲与口述记忆结构化专家')) {
          return JSON.stringify({
            sections: [
              {
                title: '个人背景',
                clauses: [
                  {
                    text: '大家好，我叫赵万里，专注企业级应用开发。',
                    keywords: ['赵万里', '企业级应用开发'],
                    cues: ['开场问候', '核心领域'],
                  },
                ],
              },
              {
                title: '项目经验',
                clauses: [
                  {
                    text: '基于 LangGraph 和 MCP 独立开发了商户运营智能体平台。',
                    keywords: ['LangGraph 和 MCP', '商户运营智能体平台'],
                    cues: ['技术框架', '核心产出'],
                  },
                  {
                    text: '目前已上线覆盖六十家门店。',
                    keywords: ['六十家门店'],
                    cues: ['覆盖规模'],
                  },
                ],
              },
            ],
          });
        }
        if (sys.includes('挖空填空')) {
          return JSON.stringify({
            blanks: ['SYN', '不存在的幻觉词', 'SYN-ACK', 'ACK', 'ESTABLISHED'],
          });
        }
        return '{}';
      },
      async *stream() {
        yield '';
      },
    };

    const gateway = new AiGateway(createConfiguredAiConfig(), mockTransport);
    const { app, headers, deck } = await bootstrapApp(gateway);

    // 1. One-click AI structuring
    const structRes = await app.request('/api/ai/structure-speech', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({
        rawText: '大家好，我叫赵万里，专注企业级应用开发。基于 LangGraph 和 MCP 独立开发了商户运营智能体平台。目前已上线覆盖六十家门店。',
      }),
    });
    expect(structRes.status).toBe(200);
    const structured = await structRes.json();
    expect(structured.sections).toEqual([
      { title: '个人背景', startIndex: 0, endIndex: 0 },
      { title: '项目经验', startIndex: 1, endIndex: 2 },
    ]);
    expect(structured.paragraphs).toHaveLength(3);
    // Compound "LangGraph 和 MCP" is automatically split into atomic anchors
    expect(structured.keywords[1]).toEqual(['LangGraph', 'MCP', '商户运营智能体平台']);

    // 2. Create speech card with sections & submit an incomplete blind attempt
    const speechCard = (
      await (
        await app.request('/api/cards', {
          method: 'POST',
          headers: headers(true),
          body: JSON.stringify({
            deckId: deck.id,
            mode: 'speech',
            title: '结构化自我介绍',
            prompt: '脱稿口述自我介绍',
            content: {
              paragraphs: structured.paragraphs,
              keywords: structured.keywords,
              cues: structured.cues,
              sections: structured.sections,
              targetDurationSec: 60,
            },
          }),
        })
      ).json()
    ).card;

    await app.request('/api/review/submit', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({
        cardId: speechCard.id,
        mode: 'speech',
        userSpeech: '大家好我叫赵万里，做企业级应用开发。用 LangGraph 和 MCP 做了商户运营智能体平台。',
      }),
    });

    // 3. Historical weakness API identifies paragraph 2 ("六十家门店") as weak
    const weakRes = await app.request(`/api/review/cards/${speechCard.id}/speech-weakness`, {
      headers: headers(),
    });
    expect(weakRes.status).toBe(200);
    const weakBody = await weakRes.json();
    expect(weakBody.hasHistory).toBe(true);
    expect(weakBody.paragraphs).toHaveLength(3);
    expect(weakBody.paragraphs[0].passed).toBe(true);
    expect(weakBody.paragraphs[1].passed).toBe(true);
    expect(weakBody.paragraphs[2].passed).toBe(false);
    expect(weakBody.paragraphs[2].missedKeywords).toContain('六十家门店');

    // 4. One-click AI cloze generation wraps verbatim substrings safely without mutating text
    const clozeRaw =
      '客户端发送 {{SYN}} 报文，服务端回复 SYN-ACK，客户端回复 ACK 后进入 ESTABLISHED 状态。';
    const clozeRes = await app.request('/api/ai/generate-cloze', {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({ rawText: clozeRaw }),
    });
    expect(clozeRes.status).toBe(200);
    const clozeBody = await clozeRes.json();
    expect(clozeBody.blanks).toEqual(['SYN', 'SYN-ACK', 'ACK', 'ESTABLISHED']);
    expect(clozeBody.template).toBe(
      '客户端发送 {{SYN}} 报文，服务端回复 {{SYN-ACK}}，客户端回复 {{ACK}} 后进入 {{ESTABLISHED}} 状态。',
    );
  });
});
