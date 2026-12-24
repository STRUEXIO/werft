import { useCallback } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';

/**
 * ADR 0226: Within the notes, open files and events as a docked bar next to the text`?datei=` / `?termin=`),
 * tasks as before about it (`?aufgabe=`The note remains open, the cursor and the scrollstand remain, and
 * nothing changes outside of the notes (sharing link, other tools).
 */
export const NOTE_PATH = /^\/p\/([0-9a-f-]{36})\/notizen\/?$/;
export type SideRef = { kind: 'file' | 'event' | 'task'; id: string };

export function useNoteSide(): { projectId: string | null; open: (r: SideRef) => void } {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (l) => l.pathname });
  const projectId = NOTE_PATH.exec(pathname)?.[1] ?? null;
  const open = useCallback(
    (r: SideRef) =>
      void navigate({
        to: '.',
        hash: '',
        // File and date share the space next to the note – the new one replaces the previous one
        search: (prev: Record<string, unknown>) =>
          r.kind === 'task'
            ? { ...prev, aufgabe: r.id, aufgabenbereich: undefined }
            : { ...prev, aufgabe: undefined, aufgabenbereich: undefined, datei: r.kind === 'file' ? r.id : undefined, termin: r.kind === 'event' ? r.id : undefined },
      } as never),
    [navigate],
  );
  return { projectId, open };
}

/** Close: only the bar, the side remains */
export function closeSideSearch(prev: Record<string, unknown>) {
  return { ...prev, datei: undefined, termin: undefined };
}

/** Simple click in the note opens next to it; Ctrl/➳/Shift click and middle click keep the normal link */
export function plainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
