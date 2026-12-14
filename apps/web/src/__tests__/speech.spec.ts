import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { useSpeechInput } from '@/composables/useSpeechInput';

describe('useSpeechInput', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  it('gracefully falls back to keyboard when SpeechRecognition is unsupported', () => {
    let api!: ReturnType<typeof useSpeechInput>;
    const Comp = defineComponent({
      setup() {
        api = useSpeechInput();
        return {};
      },
      template: '<div />',
    });

    mount(Comp);
    expect(api.isSupported.value).toBe(false);

    const onFinal = vi.fn();
    api.start(onFinal);
    expect(api.isListening.value).toBe(false);
    expect(api.notice.value).toContain('键盘');
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('fills editable text via callback and handles permission denial without throwing', () => {
    const instances: MockSpeechRecognition[] = [];

    class MockSpeechRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn();
      abort = vi.fn();
      constructor() {
        instances.push(this);
      }
    }

    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = MockSpeechRecognition;

    let api!: ReturnType<typeof useSpeechInput>;
    const Comp = defineComponent({
      setup() {
        api = useSpeechInput();
        return {};
      },
      template: '<div />',
    });

    mount(Comp);
    expect(api.isSupported.value).toBe(true);

    const transcripts: string[] = [];
    api.start((text) => transcripts.push(text));
    expect(api.isListening.value).toBe(true);

    const latestInstance = instances[0];
    expect(latestInstance).toBeDefined();

    latestInstance?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: '封装' } }],
    });
    expect(transcripts).toEqual(['封装']);

    latestInstance?.onerror?.({ error: 'not-allowed' });
    expect(api.isListening.value).toBe(false);
    expect(api.notice.value).toContain('麦克风权限');
  });
});
