import { useLayoutEffect, type RefObject } from 'react';

/**
 * 0.156.4 (R156-08): fixierte Aktionsleisten am unteren Rand melden ihre Höhe (Abstand ihrer Oberkante zum unteren
 * Bildschirmrand). Hinweise (Toaster) und Vorschläge liegen dann darüber statt darauf – CSS-Variable
 * `--werft-bottom-bar` am Wurzelelement; ohne Leiste 0.
 */
const bars = new Map<symbol, number>();
function apply() {
  const h = Math.max(0, ...bars.values());
  document.documentElement.style.setProperty('--werft-bottom-bar', `${Math.ceil(h)}px`);
}

export function useBottomBar(ref: RefObject<HTMLElement | null>, active = true) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    const key = Symbol('bar');
    const measure = () => {
      const r = el.getBoundingClientRect();
      const vh = window.visualViewport?.height ?? window.innerHeight;
      bars.set(key, r.height ? Math.max(0, vh - r.top) : 0);
      apply();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      bars.delete(key);
      apply();
    };
  }, [ref, active]);
}
