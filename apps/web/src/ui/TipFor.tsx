import { useEffect, useState, type RefObject } from 'react';
import { TipBubble } from './Tip.js';

/**
 * 0.200.0: Instant notice hanging on an existing item (via Ref instead of event props). loaded separately
 * (`lazy`) so that parts of the starting package (toolbar) reload it only when needed.
 */
export default function TipFor({ text, anchor }: { text: string; anchor: RefObject<HTMLElement | null> }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const el = anchor.current;
    if (!el) return;
    const show = () => {
      const r = el.getBoundingClientRect();
      setAt({ x: r.left + r.width / 2, y: r.bottom + 10 });
    };
    const enter = (e: PointerEvent) => e.pointerType !== 'touch' && show();
    const focus = () => el.matches(':focus-visible') && show();
    const hide = () => setAt(null);
    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointerleave', hide);
    el.addEventListener('focus', focus);
    el.addEventListener('blur', hide);
    window.addEventListener('scroll', hide, true);
    return () => {
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointerleave', hide);
      el.removeEventListener('focus', focus);
      el.removeEventListener('blur', hide);
      window.removeEventListener('scroll', hide, true);
    };
  }, [anchor]);
  return at ? <TipBubble text={text} at={at} below /> : null;
}
