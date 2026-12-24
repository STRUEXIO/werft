/**
 * Approval 0.58 F07: on-screen keyboard. Focus zoom is solved by the font size (index.css); here it is about
 * the visible area reduced by the keyboard: If a field in a window has the focus and the keyboard covers it,
 * the next scrollable ancestor is moved so far that the field and cursor remain visible. The basis is
 * `visualViewport` (height and offset) - `100dvh` alone is not enough in all browsers.
 */
const editable = (el: Element | null): el is HTMLElement =>
  !!el && (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(el.type)) || (el as HTMLElement).isContentEditable);

function scroller(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** Bring field into the visible area (touch only, only if concealed) */
export function fitFocused(target: EventTarget | null) {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv || !matchMedia('(pointer: coarse)').matches || !editable(target as Element)) return;
  const el = target as HTMLElement;
  const fit = () => {
    if (document.activeElement !== el) return;
    const r = el.getBoundingClientRect();
    const bottom = vv.offsetTop + vv.height - 12;
    const top = vv.offsetTop + 12;
    const box = scroller(el);
    if (!box) return;
    if (r.bottom > bottom) box.scrollTop += Math.min(r.bottom - bottom, r.top - top);
    else if (r.top < top) box.scrollTop -= top - r.top;
  };
  // Keyboard drives on animated: after the size change and for safety check after a short time
  vv.addEventListener('resize', fit, { once: true });
  window.setTimeout(fit, 350);
}
