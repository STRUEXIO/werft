import { useLayoutEffect, useRef, useState, type RefObject, type PointerEvent, type KeyboardEvent } from 'react';
import { storage } from '../../platform/storage.js';
import { draftUser } from '../../platform/drafts.js';

export const COLUMN_WIDTH = { min: 240, default: 288, max: 520 } as const;
export function columnWidth(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(COLUMN_WIDTH.min, Math.min(COLUMN_WIDTH.max, Math.round(value)))
    : COLUMN_WIDTH.default;
}

/** Broadnesses are personal views, separated by account, project, and column. */
export function useColumnWidth(projectId: string, statusId: string) {
  const key = `werft.column-width.${draftUser() ?? 'x'}.${projectId}.${statusId}`;
  const [width, preview] = useState(() => columnWidth(storage.get(key)));
  const save = (value: number) => {
    const next = columnWidth(value);
    preview(next);
    storage.set(key, next);
  };
  return { width, preview, save };
}

/** Actual tool head instead of fixed pixel assumptions: areas, banners and mobile navigation are allowed to break over. */
export function useBoardHeight(root: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const surface = root.current?.closest<HTMLElement>('.project-workspace');
    if (!surface) return;
    let frame = 0;
    const measure = () => {
      const top = surface.getBoundingClientRect().top + window.scrollY;
      // 0.338.0: on the mobile phone (under sm) as high as the screen – when scrolling down, the header disappears and the
      // Board fills the entire surface; from sm as before to the lower edge
      const height = window.innerWidth < 640 ? Math.max(360, window.innerHeight - 24) : Math.max(360, window.innerHeight - top - 16);
      surface.style.setProperty('--board-height', `${Math.round(height)}px`);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    surface.classList.add('board-workspace');
    measure();
    const observer = new ResizeObserver(schedule);
    const main = surface.closest('main');
    if (main) observer.observe(main);
    const header = document.querySelector('body header');
    if (header) observer.observe(header);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      surface.classList.remove('board-workspace');
      surface.style.removeProperty('--board-height');
    };
  }, [root]);
}

export function useColumnResize(width: number, preview: (n: number) => void, save: (n: number) => void) {
  const drag = useRef<{ x: number; width: number; next: number } | null>(null);
  return {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.focus();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, width, next: width };
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      if (!drag.current) return;
      drag.current.next = columnWidth(drag.current.width + e.clientX - drag.current.x);
      preview(drag.current.next);
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      if (!drag.current) return;
      const next = drag.current.next;
      drag.current = null;
      save(next);
      e.currentTarget.releasePointerCapture(e.pointerId);
    },
    onLostPointerCapture() {
      if (drag.current) preview(drag.current.width);
      drag.current = null;
    },
    onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
      if (e.key === 'Escape' && drag.current) {
        preview(drag.current.width);
        drag.current = null;
      } else if (e.key === 'ArrowLeft') save(columnWidth(width - 16));
      else if (e.key === 'ArrowRight') save(columnWidth(width + 16));
      else if (e.key === 'Home') save(COLUMN_WIDTH.min);
      else if (e.key === 'End') save(COLUMN_WIDTH.max);
      else if (e.key === 'Enter') save(COLUMN_WIDTH.default);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    onDoubleClick() { save(COLUMN_WIDTH.default); },
  };
}
