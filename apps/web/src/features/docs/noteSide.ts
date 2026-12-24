import { useCallback } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';

/**
 * ADR 0226: Sitzungen aus der Notiz heraus. Innerhalb der Notizen öffnen Dateien und Termine als angedockte Leiste
 * neben dem Text (`?datei=` / `?termin=`), Aufgaben wie bisher darüber (`?aufgabe=`). Die Notiz bleibt offen, Cursor
 * und Scrollstand bleiben erhalten. Außerhalb der Notizen (Freigabelink, andere Werkzeuge) ändert sich nichts.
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
        // Datei und Termin teilen sich den Platz neben der Notiz – der neue ersetzt den vorigen
        search: (prev: Record<string, unknown>) =>
          r.kind === 'task'
            ? { ...prev, aufgabe: r.id, aufgabenbereich: undefined }
            : { ...prev, aufgabe: undefined, aufgabenbereich: undefined, datei: r.kind === 'file' ? r.id : undefined, termin: r.kind === 'event' ? r.id : undefined },
      } as never),
    [navigate],
  );
  return { projectId, open };
}

/** Schließen: nur die Leiste, die Seite bleibt */
export function closeSideSearch(prev: Record<string, unknown>) {
  return { ...prev, datei: undefined, termin: undefined };
}

/** Einfacher Klick in der Notiz öffnet daneben; Strg/⌘/Umschalt-Klick und Mittelklick behalten den normalen Link */
export function plainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
