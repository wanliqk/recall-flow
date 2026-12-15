import { describe, expect, it } from 'vitest';
import {
  AuthStatusResponseSchema,
  CardModeSchema,
  SetupRequestSchema,
  parseCardContent,
} from '../index.js';

describe('shared schemas', () => {
  it('validates setup password constraints', () => {
    expect(SetupRequestSchema.safeParse({ password: 'short' }).success).toBe(false);
    expect(SetupRequestSchema.safeParse({ password: 'valid-password-123' }).success).toBe(true);
  });

  it('validates auth status response', () => {
    const parsed = AuthStatusResponseSchema.parse({
      initialized: true,
      authenticated: true,
      csrfToken: 'abc123',
    });
    expect(parsed.authenticated).toBe(true);
  });

  it('validates card modes and mode-specific content payloads', () => {
    expect(CardModeSchema.parse('exact')).toBe('exact');
    const exact = parseCardContent('exact', {
      items: ['第一条', '第二条'],
      keywords: [['第一'], ['第二']],
    });
    expect(exact).toEqual({
      items: ['第一条', '第二条'],
      ordered: true,
      keywords: [['第一'], ['第二']],
    });

    const feynman = parseCardContent('feynman', { keyPoints: ['核心概念'] });
    expect(feynman).toEqual({ keyPoints: ['核心概念'], maxFollowUps: 3 });

    expect(() => parseCardContent('exact', { items: [] })).toThrow();
  });
});
