import type {
  CardDto,
  CardMode,
  CreateCardRequest,
  CreateDeckRequest,
  DeckSummary,
  ReviewQueueResponse,
  ReviewStatsResponse,
  SpeechWeaknessResponse,
  SubmitReviewRequest,
  SubmitReviewResponse,
  UpdateCardRequest,
  UpdateDeckRequest,
} from '@recall-flow/shared';
import { apiRequest } from './client';

export const MODE_LABELS: Record<CardMode, string> = {
  exact: '精确背诵',
  cloze: '挖空填空',
  flashcard: '闪卡',
  semantic_qa: '面试问答',
  feynman: '费曼口述',
  speech: '口述讲稿',
};

export const RATING_LABELS: Record<number, string> = {
  1: '重来 (Again)',
  2: '困难 (Hard)',
  3: '良好 (Good)',
  4: '简单 (Easy)',
};

// Decks
export function listDecks(includeArchived = false) {
  const qs = includeArchived ? '?includeArchived=true' : '';
  return apiRequest<{ items: DeckSummary[] }>(`/api/decks${qs}`);
}

export function getDeck(id: string) {
  return apiRequest<{ deck: DeckSummary }>(`/api/decks/${id}`);
}

export function createDeck(payload: CreateDeckRequest) {
  return apiRequest<{ deck: DeckSummary }>('/api/decks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateDeck(id: string, payload: UpdateDeckRequest) {
  return apiRequest<{ deck: DeckSummary }>(`/api/decks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteDeck(id: string) {
  return apiRequest<{ ok: true }>(`/api/decks/${id}`, {
    method: 'DELETE',
  });
}

// Cards
export function listCards(params?: { deckId?: string; mode?: CardMode; search?: string }) {
  const sp = new URLSearchParams();
  if (params?.deckId) sp.set('deckId', params.deckId);
  if (params?.mode) sp.set('mode', params.mode);
  if (params?.search) sp.set('search', params.search);
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  return apiRequest<{ items: CardDto[] }>(`/api/cards${qs}`);
}

export function createCard(payload: CreateCardRequest) {
  return apiRequest<{ card: CardDto }>('/api/cards', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateCard(id: string, payload: UpdateCardRequest) {
  return apiRequest<{ card: CardDto }>(`/api/cards/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteCard(id: string) {
  return apiRequest<{ ok: true }>(`/api/cards/${id}`, {
    method: 'DELETE',
  });
}

// Review
export function fetchReviewQueue(params?: {
  cardId?: string;
  deckId?: string;
  mode?: CardMode;
  includeAll?: boolean;
  learnAheadSec?: number;
  limit?: number;
}) {
  const sp = new URLSearchParams();
  if (params?.cardId) sp.set('cardId', params.cardId);
  if (params?.deckId) sp.set('deckId', params.deckId);
  if (params?.mode) sp.set('mode', params.mode);
  if (params?.includeAll) sp.set('includeAll', 'true');
  if (params?.learnAheadSec) sp.set('learnAheadSec', String(params.learnAheadSec));
  if (params?.limit) sp.set('limit', String(params.limit));
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  return apiRequest<ReviewQueueResponse>(`/api/review/queue${qs}`);
}

export function submitReview(payload: SubmitReviewRequest) {
  return apiRequest<SubmitReviewResponse>('/api/review/submit', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchReviewStats() {
  return apiRequest<ReviewStatsResponse>('/api/review/stats');
}

export function fetchSpeechWeakness(cardId: string) {
  return apiRequest<SpeechWeaknessResponse>(`/api/review/cards/${cardId}/speech-weakness`);
}
