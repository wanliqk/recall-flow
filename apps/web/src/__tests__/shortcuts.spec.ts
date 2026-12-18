import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import {
  blurActiveElement,
  focusFirstStudyInput,
  useStudyShortcuts,
} from '@/composables/useStudyShortcuts';

describe('useStudyShortcuts', () => {
  it('handles Ctrl+Enter inside textarea while blocking single-key shortcuts while typing or IME composing', () => {
    const onPrimarySubmit = vi.fn();
    const onPrimaryAction = vi.fn();
    const onRate = vi.fn();
    const onSnowball = vi.fn();
    const onBack = vi.fn();

    const Host = defineComponent({
      setup() {
        useStudyShortcuts({
          onPrimarySubmit,
          onPrimaryAction,
          onRate,
          onSnowball,
          onBack,
        });
        return {};
      },
      template: '<div><textarea class="editor" /></div>',
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const textarea = wrapper.find('textarea').element;
    textarea.focus();

    // 1. Typing "1" or "r" inside textarea must NOT trigger rate/snowball
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    expect(onRate).not.toHaveBeenCalled();
    expect(onSnowball).not.toHaveBeenCalled();

    // 2. Ctrl+Enter inside textarea DOES trigger onPrimarySubmit
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
    );
    expect(onPrimarySubmit).toHaveBeenCalledTimes(1);

    // 3. IME composing event is ignored completely
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    );
    expect(onPrimaryAction).not.toHaveBeenCalled();

    // 4. Blur textarea -> single-key shortcuts now work cleanly
    textarea.blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(onRate).toHaveBeenCalledWith(3);
    expect(onSnowball).toHaveBeenCalledTimes(1);
    expect(onPrimaryAction).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it('auto-focuses primary study input on desktop and clears lingering button focus', async () => {
    const Host = defineComponent({
      template: '<div><button class="btn">btn</button><textarea class="editor" /></div>',
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const btn = wrapper.find('button').element;
    const textarea = wrapper.find('textarea').element;

    btn.focus();
    expect(document.activeElement).toBe(btn);
    blurActiveElement();
    expect(document.activeElement).not.toBe(btn);

    focusFirstStudyInput(wrapper.element as HTMLElement);
    await nextTick();
    expect(document.activeElement).toBe(textarea);

    wrapper.unmount();
  });
});
