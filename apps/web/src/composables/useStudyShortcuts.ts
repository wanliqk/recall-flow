import { nextTick, onBeforeUnmount, onMounted } from 'vue';

export interface StudyShortcutHandlers {
  /** Triggered by Ctrl+Enter / Cmd+Enter anywhere (including inside textarea/input) */
  onPrimarySubmit?: () => void;
  /** Triggered by Enter or Space when focus is NOT in an editable element */
  onPrimaryAction?: () => void;
  /** Triggered by KeyR when focus is NOT in an editable element (e.g. snowball recall) */
  onSnowball?: () => void;
  /** Triggered by Digit1..Digit4 when focus is NOT in an editable element */
  onRate?: (rating: 1 | 2 | 3 | 4) => void;
  /** Triggered by ArrowLeft / ArrowRight when focus is NOT in an editable element */
  onPrev?: () => void;
  onNext?: () => void;
  /** Triggered by Escape when focus is NOT in an editable element */
  onBack?: () => void;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isTouchPrimaryDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Clears lingering focus on secondary buttons when transitioning to preview/result/rating stages,
 * so Space / Enter / 1-4 / R always trigger the primary shortcut reliably.
 */
export function blurActiveElement() {
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
    document.activeElement.blur();
  }
}

/**
 * Auto-focuses the primary editable input/textarea on desktop when entering an active input stage.
 * Skipped on touch-primary devices so soft keyboards do not unexpectedly cover the prompt.
 */
export function focusFirstStudyInput(container: HTMLElement | null) {
  if (!container || isTouchPrimaryDevice()) return;
  void nextTick(() => {
    const el = container.querySelector<HTMLElement>(
      'textarea:not([disabled]), input[type="text"]:not([disabled]), input:not([type]):not([disabled])',
    );
    el?.focus();
  });
}

function hasOpenModal(): boolean {
  return Boolean(
    document.querySelector(
      '.el-overlay-dialog[style*="display: block"], .el-overlay-message-box:not([style*="display: none"])',
    ),
  );
}

/**
 * Ergonomic, IME-safe keyboard shortcuts for active recall study views.
 */
export function useStudyShortcuts(handlers: StudyShortcutHandlers) {
  function onKeyDown(e: KeyboardEvent) {
    // Never hijack Chinese/Japanese IME candidate selection
    if (e.isComposing || e.keyCode === 229) return;
    if (hasOpenModal()) return;

    const editing = isEditableTarget(e.target);

    // 1. Ctrl+Enter / Cmd+Enter -> submit or check anywhere
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Enter') {
      if (handlers.onPrimarySubmit) {
        e.preventDefault();
        handlers.onPrimarySubmit();
      }
      return;
    }

    // 2. Escape -> blur editable input first; otherwise trigger back/preview action
    if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (editing && e.target instanceof HTMLElement) {
        e.target.blur();
        return;
      }
      if (handlers.onBack) {
        e.preventDefault();
        handlers.onBack();
      }
      return;
    }

    // Ignore remaining single-key shortcuts while typing or when modifier keys are held
    if (editing || e.ctrlKey || e.metaKey || e.altKey) return;

    // 3. Space or Enter -> primary progression action (flip, start practice, retry, next)
    if (e.key === 'Enter' || e.key === ' ') {
      // Avoid double-triggering if focus is already on a native button
      if (e.target instanceof HTMLButtonElement) return;
      if (handlers.onPrimaryAction) {
        e.preventDefault();
        handlers.onPrimaryAction();
      }
      return;
    }

    // 4. Digits 1-4 -> FSRS self-rating
    if (handlers.onRate && (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4')) {
      e.preventDefault();
      handlers.onRate(Number(e.key) as 1 | 2 | 3 | 4);
      return;
    }

    // 5. KeyR -> snowball cumulative recall
    if (handlers.onSnowball && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      handlers.onSnowball();
      return;
    }

    // 6. ArrowLeft / ArrowRight -> previous / next chunk
    if (handlers.onPrev && e.key === 'ArrowLeft') {
      e.preventDefault();
      handlers.onPrev();
      return;
    }
    if (handlers.onNext && e.key === 'ArrowRight') {
      e.preventDefault();
      handlers.onNext();
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', onKeyDown);
  });

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeyDown);
  });
}
