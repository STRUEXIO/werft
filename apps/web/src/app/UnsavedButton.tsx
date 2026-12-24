import '../i18n/deLazy.js';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertTriangle } from 'lucide-react';
import { useProblems } from '../platform/saveStatus.js';
import { CopyButton, DiscardButton } from '../ui/SaveActions.js';
import { Popover } from '../ui/Popover.js';
import { Button } from '../ui/ui.js';
import { t } from '../i18n/index.js';

const PROBLEM_ROUTES: Record<string, [string, string]> = {
  task: ['/p/$projectId', 'aufgabe'],
  event: ['/p/$projectId/termine', 'termin'],
  contact: ['/p/$projectId/personen', 'kontakt'],
  decision: ['/p/$projectId/freigaben', 'entscheidung'],
  budget: ['/p/$projectId/budget', 'position'],
  goal: ['/p/$projectId/ziele', 'ziel'],
  risk: ['/p/$projectId/ziele', 'risiko'],
  shift: ['/p/$projectId/einsaetze', 'einsatz'],
  file: ['/p/$projectId/dateien', 'datei'],
  page: ['/p/$projectId/notizen', 'seite'],
};

export default function UnsavedButton() {
  const problems = useProblems();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  if (!problems.length) return null;
  const go = (key: string, projectId: string | null) => {
    if (!projectId) return;
    const [kind, id] = key.split(':');
    setOpen(false);
    // ADR 0176: jede Inhaltsart führt zu ihrem Fenster (Schlüssel `<art>:<id>` aus saveStatus)
    const to = PROBLEM_ROUTES[kind ?? ''];
    if (to) void navigate({ to: to[0], params: { projectId }, search: { [to[1]]: id } as never });
    else void navigate({ to: '/p/$projectId', params: { projectId } });
  };
  // Nachprüfung 0.167.2, Punkt 2: auch ungesicherte Entwürfe stehen hier – mit Öffnen, Kopieren und bewusstem Verwerfen
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('save.unsavedList')}
      anchor={
        <Button
          variant="ghost"
          className="text-red-700 dark:text-red-400"
          data-unsaved={problems.length}
          aria-label={t('save.unsavedOpen', { n: problems.length, what: problems.flatMap((p) => p.labels).join(', ') })}
          onClick={() => setOpen(true)}
        >
          <AlertTriangle className="size-4" aria-hidden />
          <span className="text-sm">{t('save.unsaved', { n: problems.length })}</span>
        </Button>
      }
    >
      {open && (
        <ul className="space-y-2" data-unsaved-list="">
          {problems.map((p) => (
            <li key={p.key} className="space-y-1 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800" data-unsaved-item={p.key}>
              <p className="font-medium">{p.labels.join(', ')}</p>
              {p.ops.some((o) => o.durable === false) && <p className="text-xs text-red-700 dark:text-red-400">{t('save.localOnlyHint')}</p>}
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={() => go(p.key, p.projectId)} data-unsaved-open="">
                  {t('save.openContent')}
                </Button>
                {p.ops
                  .filter((o) => o.copy)
                  .map((o) => (
                    <CopyButton key={o.id} op={o} />
                  ))}
                {p.ops
                  .filter((o) => o.durable === false)
                  .map((o) => (
                    <DiscardButton key={o.id} contentKey={p.key} op={o} />
                  ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
