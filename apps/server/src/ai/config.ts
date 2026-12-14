import type { AiScenario, AiStatusResponse } from '@recall-flow/shared';

export interface AiScenarioConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  configured: boolean;
}

export type AiGatewayConfig = Record<AiScenario, AiScenarioConfig>;

const SCENARIO_ENV_PREFIX: Record<AiScenario, string> = {
  note_to_cards: 'AI_NOTE_TO_CARDS',
  hint: 'AI_HINT',
  semantic_judge: 'AI_SEMANTIC_JUDGE',
  feynman: 'AI_FEYNMAN',
};

const DEFAULT_TIMEOUTS: Record<AiScenario, number> = {
  note_to_cards: 45000,
  hint: 15000,
  semantic_judge: 20000,
  feynman: 25000,
};

function parseTimeout(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 1000) return fallback;
  return Math.min(parsed, 120000);
}

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiGatewayConfig {
  const defaultBaseUrl = (env.AI_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const defaultApiKey = (env.AI_API_KEY ?? '').trim();
  const defaultModel = (env.AI_MODEL ?? '').trim();
  const defaultTimeout = parseTimeout(env.AI_TIMEOUT_MS, 25000);

  const scenarios = {} as AiGatewayConfig;
  for (const scenario of ['note_to_cards', 'hint', 'semantic_judge', 'feynman'] as const) {
    const prefix = SCENARIO_ENV_PREFIX[scenario];
    const baseUrl = (env[`${prefix}_BASE_URL`] ?? defaultBaseUrl).trim().replace(/\/+$/, '');
    const apiKey = (env[`${prefix}_API_KEY`] ?? defaultApiKey).trim();
    const model = (env[`${prefix}_MODEL`] ?? defaultModel).trim();
    const timeoutMs = parseTimeout(
      env[`${prefix}_TIMEOUT_MS`],
      env.AI_TIMEOUT_MS ? defaultTimeout : DEFAULT_TIMEOUTS[scenario],
    );

    // Local Ollama endpoints may omit API key; cloud endpoints usually require one.
    const isLocalhost =
      baseUrl.startsWith('http://127.0.0.1') || baseUrl.startsWith('http://localhost');
    const configured = Boolean(baseUrl && model && (apiKey || isLocalhost));

    scenarios[scenario] = {
      baseUrl,
      apiKey,
      model,
      timeoutMs,
      configured,
    };
  }

  return scenarios;
}

export function toAiStatusResponse(config: AiGatewayConfig): AiStatusResponse {
  const scenarios = {
    note_to_cards: {
      configured: config.note_to_cards.configured,
      model: config.note_to_cards.model,
      timeoutMs: config.note_to_cards.timeoutMs,
    },
    hint: {
      configured: config.hint.configured,
      model: config.hint.model,
      timeoutMs: config.hint.timeoutMs,
    },
    semantic_judge: {
      configured: config.semantic_judge.configured,
      model: config.semantic_judge.model,
      timeoutMs: config.semantic_judge.timeoutMs,
    },
    feynman: {
      configured: config.feynman.configured,
      model: config.feynman.model,
      timeoutMs: config.feynman.timeoutMs,
    },
  };

  const configured = Object.values(scenarios).some((s) => s.configured);
  return { configured, scenarios };
}
