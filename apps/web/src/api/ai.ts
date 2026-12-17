import type {
  AiStatusResponse,
  BatchCreateCardsRequest,
  CardDraft,
  CardDto,
  ExtractKeywordsRequest,
  ExtractKeywordsResponse,
  FeynmanTurnRequest,
  FeynmanTurnResponse,
  GenerateClozeRequest,
  GenerateClozeResponse,
  HintRequest,
  HintResponse,
  NoteToCardsRequest,
  StructureSpeechRequest,
  StructureSpeechResponse,
} from '@recall-flow/shared';
import { ApiClientError, apiRequest } from './client';

export function fetchAiStatus() {
  return apiRequest<AiStatusResponse>('/api/ai/status');
}

export function requestCardHint(payload: HintRequest) {
  return apiRequest<HintResponse>('/api/ai/hint', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function extractExactKeywords(payload: ExtractKeywordsRequest) {
  return apiRequest<ExtractKeywordsResponse>('/api/ai/extract-keywords', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function structureSpeechScript(payload: StructureSpeechRequest) {
  return apiRequest<StructureSpeechResponse>('/api/ai/structure-speech', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function generateClozeTemplate(payload: GenerateClozeRequest) {
  return apiRequest<GenerateClozeResponse>('/api/ai/generate-cloze', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function sendFeynmanTurn(payload: FeynmanTurnRequest) {
  return apiRequest<FeynmanTurnResponse>('/api/ai/feynman/turn', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function batchCreateCards(payload: BatchCreateCardsRequest) {
  return apiRequest<{ items: CardDto[] }>('/api/cards/batch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface NoteStreamCallbacks {
  onStatus?: (message: string) => void;
  onDelta?: (text: string) => void;
  onDrafts?: (drafts: CardDraft[]) => void;
  onError?: (code: string, message: string) => void;
}

export async function streamNoteToCards(
  payload: NoteToCardsRequest,
  csrfToken: string | null,
  callbacks: NoteStreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (csrfToken) {
    headers['x-csrf-token'] = csrfToken;
  }

  let response: Response;
  try {
    response = await fetch('/api/ai/note-to-cards/stream', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') return;
    throw new ApiClientError(0, 'NETWORK_ERROR', '网络请求失败，请检查服务端是否运行');
  }

  if (!response.ok) {
    const errJson = await response.json().catch(() => null);
    const code = errJson?.error?.code ?? 'INTERNAL_ERROR';
    const message = errJson?.error?.message ?? `请求失败 (${response.status})`;
    throw new ApiClientError(response.status, code, message);
  }

  if (!response.body) {
    throw new ApiClientError(500, 'INTERNAL_ERROR', '服务端未返回流式响应');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const dataLines = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());

        if (dataLines.length === 0) continue;
        const rawData = dataLines.join('\n');

        try {
          const parsed = JSON.parse(rawData) as
            | { type: 'status'; message: string }
            | { type: 'delta'; text: string }
            | { type: 'drafts'; drafts: CardDraft[] }
            | { type: 'error'; code: string; message: string }
            | { done: true };

          if ('type' in parsed) {
            if (parsed.type === 'status') callbacks.onStatus?.(parsed.message);
            else if (parsed.type === 'delta') callbacks.onDelta?.(parsed.text);
            else if (parsed.type === 'drafts') callbacks.onDrafts?.(parsed.drafts);
            else if (parsed.type === 'error') callbacks.onError?.(parsed.code, parsed.message);
          }
        } catch {
          // Ignore malformed event chunk
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
