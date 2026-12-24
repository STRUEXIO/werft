import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react';
import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { ModuleLoadBoundary } from '../../ui/AppUpdate.js';
import { storage } from '../../platform/storage.js';

// Inhalt erst beim Öffnen laden (Startpaket)
const SwitcherBody = lazy(() => import('./SwitcherBody.js').then((m) => ({ default: m.SwitcherBody })));

/**
 * ADR 0225: „Projekt wechseln“ – von überall (Knopf neben „Mein Tag“, Projekttitel, Strg/⌘ + J) direkt in ein anderes
 * Projekt, auch in eine andere Arbeitsgruppe, ohne Umweg über die Lobby.
 */
// Zustand außerhalb der Komponente (Öffnen aus der Kopfzeile, Projekttitel, Tastenkürzel)
// Undefined closes the dialog; null opens the global switcher; a workspace ID scopes it.
let scope: string | null | undefined;
const listeners = new Set<() => void>();
const setScope = (next: typeof scope) => {
  if (next === scope) return;
  scope = next;
  listeners.forEach((l) => l());
};
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
export const openSwitcher = (workspaceId?: string) => setScope(workspaceId ?? null);

/* ---------- zuletzt geöffnete Projekte (nur auf diesem Gerät, nur Kennungen) ---------- */

const recentKey = (userId: string) => `werft.recent.projects.${userId}`;
export function recentProjects(userId: string): string[] {
  const v = storage.get<unknown>(recentKey(userId));
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 8) : [];
}
export function recordProject(userId: string, projectId: string) {
  const list = [projectId, ...recentProjects(userId).filter((x) => x !== projectId)].slice(0, 8);
  storage.set(recentKey(userId), list);
}

/** Einmal je Seite einbinden (Shell) */
export function ProjectSwitcher() {
  const currentScope = useSyncExternalStore(subscribe, () => scope);
  const open = currentScope !== undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (scope === undefined) openSwitcher(); else setScope(undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <D.Root open={open} onOpenChange={value => { if (!value) setScope(undefined); }}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/30 dark:bg-black/60" />
        <D.Content
          aria-describedby={undefined}
          // Seiten setzen beim Laden den Fokus (Liste, Hauptbereich) – das schließt den Wechsler nicht; Klick daneben schon
          onFocusOutside={(e) => e.preventDefault()}
          // nach einem Wechsel gibt es den Auslöser oft nicht mehr – Fokus bleibt bei der neuen Seite
          onCloseAutoFocus={(e) => e.preventDefault()}
          data-switcher=""
          data-switcher-workspace={currentScope ?? undefined}
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-white outline-none sm:inset-auto sm:top-[8vh] sm:left-1/2 sm:max-h-[84vh] sm:w-[calc(100vw-24px)] sm:max-w-xl sm:-translate-x-1/2 sm:rounded-2xl sm:shadow-2xl dark:bg-zinc-900"
        >
          <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
            <D.Title className="min-w-0 flex-1 text-base font-semibold">{t('switcher.title')}</D.Title>
            <D.Close className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('common.close')}>
              <X className="size-5" aria-hidden />
            </D.Close>
          </div>
          {open && (
            <ModuleLoadBoundary>
              <Suspense fallback={<p className="p-4 text-sm text-zinc-500">{t('common.loading')}</p>}>
                <SwitcherBody key={currentScope ?? 'global'} workspaceId={currentScope ?? undefined} onClose={() => setScope(undefined)} />
              </Suspense>
            </ModuleLoadBoundary>
          )}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
