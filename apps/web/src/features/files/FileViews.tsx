import '../../i18n/deLazy.js';
import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bookmark, LayoutGrid, List, Trash2 } from 'lucide-react';
import { fileViewStateSchema, type FileViewState } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { queryClient, useFileViews, type FileViewDto } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input } from '../../ui/ui.js';
import { FILTER_KEYS, type FileFilters, type SortState } from './FileOrder.js';

/**
 * 0.152 (ADR 0154): Darstellung Liste/Raster und gespeicherte Ansichten der Ablage. Eine Ansicht merkt Filter,
 * Sortierung, Geltungsbereich und Darstellungsart; persönlich ist Standard, „für alle“ legt die Projektleitung an.
 * Geöffnet wird sie wie eine Adresse – der Server filtert für die aktuelle Person.
 */
export function LayoutSwitch({ layout, onChange }: { layout: 'liste' | 'raster'; onChange: (l: 'liste' | 'raster') => void }) {
  const item = (l: 'liste' | 'raster', label: string, Icon: typeof List) => (
    <button
      type="button"
      role="radio"
      aria-checked={layout === l}
      aria-label={label}
      title={label}
      onClick={() => onChange(l)}
      className={`grid size-11 place-items-center rounded-lg ${layout === l ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'}`}
      data-layout={l}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
  return (
    <div role="radiogroup" aria-label={t('layout.label')} className="inline-flex shrink-0 gap-0.5 rounded-xl bg-zinc-100 p-0.5 dark:bg-zinc-800" data-layout-switch="">
      {item('liste', t('layout.list'), List)}
      {item('raster', t('layout.grid'), LayoutGrid)}
    </div>
  );
}

export function stateOf(filters: FileFilters, sort: SortState, folderId: string | null): FileViewState {
  const s: Record<string, unknown> = {};
  for (const k of FILTER_KEYS) if (filters[k]) s[k] = filters[k];
  if (filters.umfang !== 'projekt' && folderId) s.ordner = folderId;
  s.sort = sort.key;
  s.dir = sort.dir;
  return fileViewStateSchema.parse(s);
}

export function ViewsMenu({ projectId, current, onOpen }: { projectId: string; current: FileViewState; onOpen: (v: FileViewState) => void }) {
  const rights = useRights();
  const views = useFileViews(projectId);
  const [saving, setSaving] = useState(false);
  const mine = (views.data ?? []).filter((v) => !v.shared);
  const team = (views.data ?? []).filter((v) => v.shared);
  const item = 'flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 outline-none data-[highlighted]:bg-zinc-100 dark:data-[highlighted]:bg-zinc-800';
  const row = (v: FileViewDto) => (
    <div key={v.id} className="flex items-center">
      <DropdownMenu.Item className={`${item} min-w-0 flex-1`} onSelect={() => onOpen(v.state)} data-view-open={v.name}>
        <span className="truncate">{v.name}</span>
      </DropdownMenu.Item>
      {v.mine && (
        <DropdownMenu.Item
          className={`${item} text-zinc-500`}
          aria-label={t('fviews.delete', { name: v.name })}
          onSelect={() => void api.del(`/api/projects/${projectId}/file-views/${v.id}`, { opId: newOpId() }).then(() => queryClient.invalidateQueries({ queryKey: ['p', projectId, 'fileviews'] }))}
        >
          <Trash2 className="size-4" aria-hidden />
        </DropdownMenu.Item>
      )}
    </div>
  );
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm text-zinc-800 hover:bg-zinc-100 data-[state=open]:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800" aria-label={t('fviews.menu')} data-views-menu="">
          <Bookmark className="size-4" aria-hidden />
          <span className="max-sm:sr-only">{t('fviews.menu')}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className="z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-zinc-200 bg-white p-1 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
            {mine.length > 0 && <DropdownMenu.Label className="px-3 pt-2 pb-1 text-xs font-medium text-zinc-500">{t('fviews.mine')}</DropdownMenu.Label>}
            {mine.map(row)}
            {team.length > 0 && <DropdownMenu.Label className="px-3 pt-2 pb-1 text-xs font-medium text-zinc-500">{t('fviews.team')}</DropdownMenu.Label>}
            {team.map(row)}
            {!mine.length && !team.length && <p className="px-3 py-2 text-zinc-500">{t('fviews.none')}</p>}
            <DropdownMenu.Separator className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />
            <DropdownMenu.Item className={item} onSelect={() => setTimeout(() => setSaving(true), 0)} data-view-save="">
              {t('fviews.save')}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {saving && <SaveView projectId={projectId} state={current} canShare={rights.manage} onClose={() => setSaving(false)} />}
    </>
  );
}

function SaveView({ projectId, state, canShare, onClose }: { projectId: string; state: FileViewState; canShare: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open onClose={onClose} title={t('fviews.saveTitle')}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          setBusy(true);
          api.post(`/api/projects/${projectId}/file-views`, { opId: newOpId(), name: name.trim(), state, shared }).then(
            () => {
              void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'fileviews'] });
              toast(t('fviews.saved', { name: name.trim() }));
              onClose();
            },
            (er: Error) => {
              setBusy(false);
              toast(er.message, { kind: 'error' });
            },
          );
        }}
        data-view-form=""
      >
        <Field label={t('fviews.name')}>
          <Input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t('fviews.namePlaceholder')} required />
        </Field>
        {canShare && (
          <label className="flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="mt-0.5 size-5 accent-[var(--color-accent)]" data-view-shared="" />
            <span>
              {t('fviews.shared')}
              <span className="block text-xs text-zinc-500">{t('fviews.sharedHint')}</span>
            </span>
          </label>
        )}
        <Button type="submit" variant="primary" busy={busy}>
          {t('fviews.saveTitle')}
        </Button>
      </form>
    </Sheet>
  );
}
