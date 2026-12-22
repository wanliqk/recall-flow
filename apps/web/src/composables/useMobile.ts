import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const MOBILE_BREAKPOINT = 640;

function readViewportWidth(): number {
  if (typeof window === 'undefined') return 1024;
  return window.innerWidth || 1024;
}

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(pointer: coarse)').matches) return true;
    if (window.matchMedia('(hover: none)').matches) return true;
  }
  return 'ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
}

export function useMobile() {
  const viewportWidth = ref(readViewportWidth());
  const isTouchDevice = ref(detectTouchDevice());

  function onResize() {
    viewportWidth.value = readViewportWidth();
    isTouchDevice.value = detectTouchDevice();
  }

  onMounted(() => {
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onResize, { passive: true });
    }
  });

  onBeforeUnmount(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', onResize);
    }
  });

  const isMobile = computed(() => viewportWidth.value < MOBILE_BREAKPOINT);
  const peekPopoverWidth = computed(() => Math.min(380, Math.max(240, viewportWidth.value - 32)));

  return {
    viewportWidth,
    isMobile,
    isTouchDevice,
    peekPopoverWidth,
  };
}
