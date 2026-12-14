import type { AiScenarioConfig } from './config.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionOptions {
  messages: ChatMessage[];
  temperature?: number;
  jsonMode?: boolean;
}

export class AiTransportError extends Error {
  readonly code: 'AI_UNCONFIGURED' | 'AI_TIMEOUT' | 'AI_UNAVAILABLE';

  constructor(code: 'AI_UNCONFIGURED' | 'AI_TIMEOUT' | 'AI_UNAVAILABLE', message: string) {
    super(message);
    this.name = 'AiTransportError';
    this.code = code;
  }
}

export interface AiTransport {
  complete(config: AiScenarioConfig, options: ChatCompletionOptions): Promise<string>;
  stream(
    config: AiScenarioConfig,
    options: ChatCompletionOptions,
  ): AsyncGenerator<string, void, unknown>;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.name === 'TimeoutError' || err.message.includes('aborted'))
  );
}

export function createOpenAiCompatibleTransport(): AiTransport {
  return {
    async complete(config, options) {
      if (!config.configured) {
        throw new AiTransportError('AI_UNCONFIGURED', '尚未配置该场景的 AI 模型');
      }

      const url = `${config.baseUrl}/chat/completions`;
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };
      if (config.apiKey) {
        headers.authorization = `Bearer ${config.apiKey}`;
      }

      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: config.model,
            messages: options.messages,
            temperature: options.temperature ?? 0.2,
            ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
            stream: false,
          }),
          signal: AbortSignal.timeout(config.timeoutMs),
        });
      } catch (err) {
        if (isAbortError(err)) {
          throw new AiTransportError('AI_TIMEOUT', 'AI 响应超时，请稍后重试');
        }
        throw new AiTransportError('AI_UNAVAILABLE', 'AI 服务暂时不可用，请稍后重试');
      }

      if (!response.ok) {
        throw new AiTransportError(
          'AI_UNAVAILABLE',
          `AI 服务返回错误状态 (${response.status})`,
        );
      }

      const data = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: string } }>;
      } | null;

      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new AiTransportError('AI_UNAVAILABLE', 'AI 返回内容为空');
      }

      return content;
    },

    async *stream(config, options) {
      if (!config.configured) {
        throw new AiTransportError('AI_UNCONFIGURED', '尚未配置该场景的 AI 模型');
      }

      const url = `${config.baseUrl}/chat/completions`;
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };
      if (config.apiKey) {
        headers.authorization = `Bearer ${config.apiKey}`;
      }

      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: config.model,
            messages: options.messages,
            temperature: options.temperature ?? 0.3,
            stream: true,
          }),
          signal: AbortSignal.timeout(config.timeoutMs),
        });
      } catch (err) {
        if (isAbortError(err)) {
          throw new AiTransportError('AI_TIMEOUT', 'AI 流式响应超时，请稍后重试');
        }
        throw new AiTransportError('AI_UNAVAILABLE', 'AI 服务暂时不可用，请稍后重试');
      }

      if (!response.ok || !response.body) {
        throw new AiTransportError(
          'AI_UNAVAILABLE',
          `AI 流式接口返回错误状态 (${response.status})`,
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;

            try {
              const parsed = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) {
                yield delta;
              }
            } catch {
              // Ignore partial/non-JSON keepalive frames
            }
          }
        }
      } catch (err) {
        if (isAbortError(err)) {
          throw new AiTransportError('AI_TIMEOUT', 'AI 流式响应超时，请稍后重试');
        }
        throw new AiTransportError('AI_UNAVAILABLE', 'AI 流式连接中断，请重试');
      } finally {
        reader.releaseLock();
      }
    },
  };
}
