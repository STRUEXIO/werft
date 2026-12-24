import type { ReactNode } from 'react';
import { SaveStatus } from './SaveStatus.js';

/**
 * Briefing „Seitenleisten“ S4 (ADR 0176): fester Kopf für Detailansichten ohne eigenes Titelfeld (Termin, Person,
 * Entscheidung, Budgetposition, Ziel/Risiko, Einsatz, Datei). Gleiche Ordnung wie der Aufgabenkopf (ADR 0175): Titel,
 * darunter Art/Zustand, Speicherstatus des Inhalts und das Menü bzw. die Hauptaktion rechts. Der zugängliche Name des
 * Fensters bleibt `Sheet title`; der sichtbare Titel ist deshalb keine zweite Überschrift.
 */
export function DetailHead({ title, meta, contentKey, actions, onReview }: { title: ReactNode; meta?: ReactNode; contentKey: string | null; actions?: ReactNode; onReview?: () => void }) {
  // ADR 0360: Aktionen stehen rechts mittig neben Titel und Zeile darunter – auf einer Linie mit Blättern, Vollbild
  // und Schließen im Fensterkopf
  return (
    <div className="flex min-w-0 items-center gap-2 py-1" data-detail-head="">
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="min-h-11 py-2 text-xl font-semibold break-words" aria-hidden>
          {title}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0">
          {meta}
          {contentKey && <SaveStatus contentKey={contentKey} onReview={onReview} />}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center justify-end gap-1" data-detail-head-actions="">{actions}</div>}
    </div>
  );
}
