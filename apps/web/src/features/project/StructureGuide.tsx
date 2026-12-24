import { useState } from 'react';
import { Layers, ListPlus, Rows3 } from 'lucide-react';
import { keyBetween } from '@werft/domain';
import type { ProjectSnapshotDto, TaskListDto } from '@werft/contracts';
import { t, type MessageKey, language } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { newUuid } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { createSection } from './detailActions.js';
import { createList, listName, renameList } from './structureActions.js';

/**
 * Audit 0.36 F03 „Gliedern …“: Abschnitt, Liste und Bereich mit je einem Satz erklärt – wann welches Mittel hilft – und
 * drei schlanke Startgerüste. Nichts davon ist Pflicht; vorhandene Aufgaben bleiben, wo sie sind (die erste Liste wird
 * nur umbenannt). Getrennt geladen, erst beim Öffnen.
 */
type Starter = { lists: readonly string[]; sections: Record<string, string[]> };
const STARTERS_DE = {
  event: { lists: ['Programm', 'Organisation', 'Öffentlichkeitsarbeit'], sections: {} },
  phases: { lists: ['Konzeption', 'Umsetzung', 'Abnahme'], sections: {} },
  routine: { lists: ['Redaktion', 'Betrieb'], sections: { Redaktion: ['Diese Woche', 'Später'] } },
} satisfies Record<string, Starter>;
const STARTERS_EN: Record<keyof typeof STARTERS_DE, Starter> = {
  event: { lists: ['Program', 'Organization', 'Public relations'], sections: {} },
  phases: { lists: ['Concept', 'Implementation', 'Sign-off'], sections: {} },
  routine: { lists: ['Editorial', 'Operations'], sections: { Editorial: ['This week', 'Later'] } },
};
/** List names are created as content, so they follow the active interface language */
export const STARTERS: Record<keyof typeof STARTERS_DE, Starter> = language === 'de' ? STARTERS_DE : STARTERS_EN;
export type StarterKey = keyof typeof STARTERS;

/** Startgerüst anwenden: erste (einzige) Liste umbenennen, weitere Listen und Abschnitte anlegen */
export function applyStarter(projectId: string, lists: TaskListDto[], key: StarterKey) {
  const s = STARTERS[key];
  const first = lists[0];
  const all: TaskListDto[] = [...lists];
  const ids: Record<string, string> = {};
  s.lists.forEach((name, i) => {
    if (i === 0 && first) {
      if (first.name !== name) renameList(first, name);
      ids[name] = first.id;
      return;
    }
    const id = newUuid();
    void createList(projectId, name, all, null, id);
    all.push({ id, projectId, name, position: keyBetween(all.at(-1)?.position ?? null, null), areaId: null, version: 0 });
    ids[name] = id;
  });
  for (const [list, names] of Object.entries(s.sections)) for (const n of names) void createSection(projectId, ids[list]!, n);
  toast(t('structure.applied', { name: t(`structure.starter.${key}` as MessageKey) }));
}

export function StructureGuide({
  open,
  onClose,
  snapshot,
  lists,
  onSection,
  onList,
  onArea,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: ProjectSnapshotDto;
  lists: TaskListDto[];
  onSection: () => void;
  onList: () => void;
  onArea: (() => void) | null;
}) {
  const [picked, setPicked] = useState<StarterKey | null>(null);
  // Startgerüste nur, solange das Projekt noch schlicht ist (eine Liste, keine Bereiche)
  const simple = lists.length <= 1 && !snapshot.areas.length;
  const run = (fn: () => void) => () => {
    onClose();
    setTimeout(fn, 0);
  };
  const option = (icon: React.ReactNode, title: string, text: string, example: string, action: string, onClick: () => void, count?: number) => (
    <li className="flex gap-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
      <span className="mt-0.5 shrink-0 text-zinc-500">{icon}</span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block font-medium">
          {title}
          {count !== undefined && count > 0 && <span className="ml-2 text-xs font-normal text-zinc-500">{t('structure.inUse', { n: count })}</span>}
        </span>
        <span className="block text-sm text-zinc-600 dark:text-zinc-300">{text}</span>
        <span className="block text-xs text-zinc-500">{example}</span>
        <Button variant="secondary" className="mt-1" onClick={onClick}>
          {action}
        </Button>
      </span>
    </li>
  );
  return (
    <Sheet open={open} onClose={onClose} title={t('structure.title')}>
      <div className="space-y-6">
        <p className="text-sm text-zinc-600 dark:text-zinc-300">{t('structure.intro')}</p>
        <ul className="space-y-2">
          {option(<Rows3 className="size-5" aria-hidden />, t('structure.section'), t('structure.sectionText'), t('structure.sectionExample'), t('section.add'), run(onSection), snapshot.sections.length)}
          {option(<ListPlus className="size-5" aria-hidden />, t('structure.list'), t('structure.listText'), t('structure.listExample'), t('list.add'), run(onList), lists.length > 1 ? lists.length : 0)}
          {onArea && option(<Layers className="size-5" aria-hidden />, t('structure.area'), t('structure.areaText'), t('structure.areaExample'), t('areas.addFirst'), run(onArea), snapshot.areas.length)}
        </ul>
        {simple && (
          <section aria-label={t('structure.starters')} className="space-y-2">
            <h3 className="text-sm font-semibold">{t('structure.starters')}</h3>
            <p className="text-xs text-zinc-500">{t('structure.startersHint')}</p>
            <div role="radiogroup" aria-label={t('structure.starters')} className="space-y-2">
              {(Object.keys(STARTERS) as StarterKey[]).map((k) => (
                <label key={k} className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${picked === k ? 'border-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-800'}`}>
                  <input type="radio" name="starter" checked={picked === k} onChange={() => setPicked(k)} className="mt-1 size-4 accent-[var(--color-accent)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t(`structure.starter.${k}` as MessageKey)}</span>
                    {/* Vorschau: genau das entsteht */}
                    <span className="mt-1 flex flex-wrap gap-1">
                      {STARTERS[k].lists.map((l, i) => (
                        <span key={l} className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">
                          {l}
                          {i === 0 && lists[0] && listName(lists[0]) !== l ? ` (${t('structure.renamed', { name: listName(lists[0]) })})` : ''}
                          {STARTERS[k].sections[l] ? ` · ${STARTERS[k].sections[l]!.join(' / ')}` : ''}
                        </span>
                      ))}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <Button
              variant="primary"
              disabled={!picked}
              onClick={() => {
                if (!picked) return;
                applyStarter(snapshot.project.id, lists, picked);
                onClose();
              }}
            >
              {t('structure.apply')}
            </Button>
          </section>
        )}
      </div>
    </Sheet>
  );
}
