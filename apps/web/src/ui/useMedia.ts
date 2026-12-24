import { useEffect, useState } from 'react';

/** Medienabfrage als Zustand (z. B. „breit genug zum Andocken“) */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const f = () => setOn(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

/** 0.206.0 (ADR 0213): ab dieser Breite docken Detail-Seitenleisten neben dem Inhalt an */
export const DOCK_QUERY = '(min-width: 1280px)';
export const useDockable = () => useMedia(DOCK_QUERY);
