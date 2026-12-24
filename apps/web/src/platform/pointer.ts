/**
 * Coarse pointers (fingers) without mouse: Keyboard hints like “Ctrl+Enter” are ballast there (Audit F03).
 * consciously without subscription to changes – a device rarely changes this, and the hints are only text.
 */
export const touchOnly = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

/**
 * Stage D (performance): Window height cached – `innerHeight` in rendering otherwise enforces a layout (on
 * mobile phone ≈ 40 ms per read for a freshly changed page).
 */
let height = typeof window === 'undefined' ? 900 : window.innerHeight;
if (typeof window !== 'undefined') window.addEventListener('resize', () => (height = window.innerHeight), { passive: true });
export const viewportHeight = () => height;
