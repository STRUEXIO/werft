import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_DISPLAY, BOARD_MODES, DISPLAY_PROPS, type BoardDisplay, type DisplayProp, type ListDisplay, type ProjectDto, type TaskListDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { displayForList, displayOf, displayStore, type DisplayView } from './display.js';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { setProjectDisplay } from './projectActions.js';

/**
 * Projektinsel W03/W04: „Darstellung“ für Liste bzw. Board. Wenige verständliche Entscheidungen; jede Änderung ist sofort
 * als Vorschau in der Ansicht sichtbar, gespeichert wird erst bewusst – persönlich (nur ich, dieser Browser) oder als
 * Projektvorgabe (Projektleitung, für alle). Schließen ohne Speichern verwirft die Vorschau.
 */
export default function DisplayPanel({ project, list, view, onDone }: { project: ProjectDto; list?: TaskListDto; view: DisplayView; onDone: () => void }) {
  const scoped = displayForList(project, list);
  const state = displayOf(scoped, view as 'list');
  const [draft, setDraft] = useState<ListDisplay | BoardDisplay>(() => state.value);
  const saved = useRef(false);
  // Vorschau: sofort in der Ansicht; beim Schließen ohne Speichern zurück
  useEffect(() => displayStore.preview(scoped.id, view, draft), [draft, scoped.id, view]);
  useEffect(() => () => void (saved.current || displayStore.preview(scoped.id, view, null)), [scoped.id, view]);
  const lead = project.role === 'lead';
  const props = new Set(draft.props);
  const toggle = (p: DisplayProp, on: boolean) => setDraft({ ...draft, props: DISPLAY_PROPS.filter((x) => (x === p ? on : props.has(x))) });
  const finish = () => {
    saved.current = true;
    displayStore.preview(scoped.id, view, null);
    onDone();
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(state.personal ?? state.project);
  const radio = 'flex min-h-10 items-start gap-2 rounded-lg px-2 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-800';

  return (
    <div className="space-y-3 p-1" data-display-panel={view}>
      <p className="px-1 text-xs text-zinc-500" data-display-source={state.personal ? 'personal' : 'project'}>
        {state.personal ? t('display.usingPersonal') : t(list ? 'listWorkflow.usingDisplay' : 'display.usingProject')}
      </p>
      {'mode' in draft ? (
        <fieldset className="space-y-0.5">
          <legend className="px-1 pb-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">{t('display.boardMode')}</legend>
          {BOARD_MODES.map((m) => (
            <label key={m} className={radio}>
              <input type="radio" name="board-mode" checked={draft.mode === m} onChange={() => setDraft({ ...draft, mode: m })} className="mt-1 size-4 accent-[var(--color-accent)]" />
              <span>
                <span className="block">{t(`display.mode.${m}` as MessageKey)}</span>
                <span className="block text-xs text-zinc-500">{t(`display.mode.${m}.hint` as MessageKey)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <fieldset className="space-y-0.5">
          <legend className="px-1 pb-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">{t('display.density')}</legend>
          {(['comfortable', 'compact'] as const).map((d) => (
            <label key={d} className={radio}>
              <input type="radio" name="list-density" checked={draft.density === d} onChange={() => setDraft({ ...draft, density: d })} className="mt-1 size-4 accent-[var(--color-accent)]" />
              {t(`display.density.${d}` as MessageKey)}
            </label>
          ))}
          <label className={radio}>
            <input type="checkbox" checked={draft.wrap} onChange={(e) => setDraft({ ...draft, wrap: e.target.checked })} className="mt-1 size-4 accent-[var(--color-accent)]" />
            {t('display.wrap')}
          </label>
        </fieldset>
      )}
      {!('mode' in draft) && <div className="space-y-2"><label className="block text-sm">{t('display.heading')}<select aria-label={t('display.heading')} className="min-h-11 w-full rounded-lg border bg-transparent px-2" value={draft.heading??'title'} onChange={e=>setDraft({...draft,heading:e.target.value as ListDisplay['heading']})}>{(['icon','title','both'] as const).map(mode=><option value={mode} key={mode}>{t(`display.status.${mode}`)}</option>)}</select></label><label className="block text-sm">{t('display.rowColor')}<select aria-label={t('display.rowColor')} className="min-h-11 w-full rounded-lg border bg-transparent px-2" value={draft.rowColor??'none'} onChange={e=>setDraft({...draft,rowColor:e.target.value as ListDisplay['rowColor']})}>{(['none','status','list'] as const).map(mode=><option value={mode} key={mode}>{t(`display.rowColor.${mode}`)}</option>)}</select></label><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={draft.tint??false} onChange={e=>setDraft({...draft,tint:e.target.checked})}/>{t('display.tint')}</label></div>}
      {'mode' in draft && <label className="block space-y-1 text-sm"><span>{t('display.colorMode')}</span><select aria-label={t('display.colorMode')} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900" value={draft.colorMode ?? 'column'} onChange={e => { const colorMode = e.target.value as NonNullable<BoardDisplay['colorMode']>; const needsIcon = colorMode === 'icon' || colorMode === 'both'; const needsTitle = colorMode === 'title' || colorMode === 'both'; const status = (needsIcon && (draft.status ?? 'title') === 'title') || (needsTitle && draft.status === 'icon') ? 'both' : draft.status; setDraft({...draft,colorMode,status}); }}>{(['column','title','both','icon'] as const).map(mode => <option key={mode} value={mode}>{t(`display.colorMode.${mode}`)}</option>)}</select></label>}
      <label className="block space-y-1 text-sm"><span>{t('display.status')}</span><select aria-label={t('display.status')} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900" value={draft.status ?? ('mode' in draft ? 'title' : 'none')} onChange={e => setDraft({ ...draft, status: e.target.value } as typeof draft)}>{('mode' in draft ? ['icon', 'title', 'both'] as const : ['none', 'icon', 'title', 'both'] as const).map(mode => <option key={mode} value={mode}>{t(`display.status.${mode}`)}</option>)}</select></label>
      <fieldset className="space-y-0.5">
        <legend className="px-1 pb-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">{t('display.props')}</legend>
        {DISPLAY_PROPS.map((p) => (
          <label key={p} className={radio}>
            <input type="checkbox" checked={props.has(p)} disabled={'mode' in draft && draft.mode === 'compact'} onChange={(e) => toggle(p, e.target.checked)} className="mt-1 size-4 accent-[var(--color-accent)]" />
            {t(`display.prop.${p}` as MessageKey)}
          </label>
        ))}
        <p className="px-1 text-xs text-zinc-500">{'mode' in draft && draft.mode === 'compact' ? t('display.compactHint') : t('display.warningsHint')}</p>
      </fieldset>
      <div className="flex flex-wrap gap-2 border-t border-zinc-200 pt-2 dark:border-zinc-700">
        <Button
          onClick={() => {
            displayStore.setPersonal(scoped.id, view, draft);
            finish();
          }}
          disabled={!changed && !!state.personal}
        >
          {t('display.saveMine')}
        </Button>
        {lead && (
          <Button
            variant="secondary"
            onClick={() => {
              if (list) {
                const opId = newOpId();
                displayStore.setPersonal(scoped.id, view, draft);
                void outbox.enqueue({ opId, kind: 'list.display', projectId: project.id, method: 'PATCH', url: `/api/lists/${list.id}`, body: { opId, expectedVersion: list.version, patch: { display: { ...(scoped.display ?? DEFAULT_DISPLAY), [view]: draft } } }, meta: { scope: scoped.id, view } }).catch(() => {});
              } else {
                setProjectDisplay(project, view, draft);
                displayStore.setPersonal(scoped.id, view, null);
              }
              finish();
            }}
          >
            {t(list ? 'listWorkflow.saveDisplay' : 'display.saveProject')}
          </Button>
        )}
        <Button variant="ghost" onClick={onDone}>
          {t('display.discard')}
        </Button>
        {state.personal && (
          <Button
            variant="ghost"
            onClick={() => {
              displayStore.setPersonal(scoped.id, view, null);
              finish();
            }}
          >
            {t('display.useProject')}
          </Button>
        )}
      </div>
      <p className="px-1 text-xs text-zinc-500">{lead ? t('display.scopeLead') : t('display.scope')}</p>
    </div>
  );
}
