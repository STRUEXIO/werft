import { useState } from 'react';
import { BookmarkPlus, MoreHorizontal, Users } from 'lucide-react';
import type { SavedViewDto, ViewFilters } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useSavedViews } from '../../platform/queries.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Popover } from '../../ui/Popover.js';
import { Button, Input } from '../../ui/ui.js';
import { BUILTIN, builtinFilters, createView, fromPrefs, removeView, sameFilters, toPrefs, updateView, type Filters } from './savedViews.js';

/**
 * Ansichten der Tabelle (P25): „Alle offenen“, „Meine Aufgaben“ und gespeicherte (eigene und geteilte). Wer Filter
 * ändert, sieht „geändert“ und kann speichern – als neue Ansicht oder in die gewählte.
 */

/** Ansicht von außen wählen (Befehlspalette): merkt sie vor, bis die Tabelle sie übernimmt */
export { requestView, takeRequestedView } from './viewRequest.js';

export function ViewsBar({
  projectId,
  meId,
  prefs,
  q,
  guest,
  solo,
  onApply,
}: {
  projectId: string;
  meId: string;
  prefs: Filters & { view: string };
  q: string;
  guest: boolean;
  solo: boolean;
  onApply: (id: string, filters: ViewFilters) => void;
}) {
  const views = useSavedViews(projectId).data?.items ?? [];
  const saved = views.find((v) => v.id === prefs.view);
  const activeFilters = builtinFilters(prefs.view) ?? saved?.filters ?? {};
  const dirty = !sameFilters(toPrefs(activeFilters, meId), prefs) || q !== (activeFilters.q ?? '');
  const current = (): ViewFilters => ({ ...fromPrefs(prefs, meId), ...(q ? { q } : {}) });
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState<SavedViewDto | null>(null);

  const chip = (id: string, label: string, filters: ViewFilters, shared = false) => {
    const active = prefs.view === id;
    return (
      <button
        key={id}
        type="button"
        aria-pressed={active}
        onClick={() => onApply(id, filters)}
        className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3 text-sm ${
          active ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 font-medium' : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800'
        }`}
      >
        {shared && <Users className="size-3.5" aria-label={t('views.sharedBadge')} />}
        {label}
        {active && dirty && <span className="text-xs font-normal text-zinc-500">· {t('views.changed')}</span>}
      </button>
    );
  };

  return (
    <div role="group" aria-label={t('views.label')} className="flex flex-wrap items-center gap-2">
      {chip(BUILTIN.all, t('views.all'), {})}
      {!solo && chip(BUILTIN.mine, t('views.mine'), { assignee: 'me' })}
      {views.map((v) => chip(v.id, v.name, v.filters, v.shared))}
      {saved?.mine && (
        <Menu label={t('views.menu', { name: saved.name })} trigger={<MoreHorizontal className="size-4" aria-hidden />} small>
          <MenuItem onSelect={() => setTimeout(() => setRenaming(saved), 0)}>{t('views.rename')}</MenuItem>
          {!guest && <MenuItem onSelect={() => updateView(saved, { shared: !saved.shared })}>{saved.shared ? t('views.unshare') : t('views.share')}</MenuItem>}
          <MenuItem
            danger
            onSelect={() => {
              removeView(saved);
              onApply(BUILTIN.all, {});
            }}
          >
            {t('views.delete')}
          </MenuItem>
        </Menu>
      )}
      {dirty && saved?.mine && (
        <Button variant="ghost" onClick={() => updateView(saved, { filters: current() })}>
          {t('views.update')}
        </Button>
      )}
      {dirty && (
        <Popover
          open={saving}
          onOpenChange={setSaving}
          label={t('views.saveAs')}
          anchor={
            <Button variant="ghost" onClick={() => setSaving(true)}>
              <BookmarkPlus className="size-4" aria-hidden />
              {t('views.saveAs')}
            </Button>
          }
        >
          <NameForm
            guest={guest}
            onSave={(name, shared) => {
              const id = createView(projectId, meId, name, current(), shared);
              onApply(id, current());
              setSaving(false);
            }}
          />
        </Popover>
      )}
      {renaming && (
        <Popover open onOpenChange={(o) => !o && setRenaming(null)} label={t('views.rename')} anchor={<span />}>
          <NameForm
            guest
            initial={renaming.name}
            onSave={(name) => {
              updateView(renaming, { name });
              setRenaming(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function NameForm({ guest, initial = '', onSave }: { guest: boolean; initial?: string; onSave: (name: string, shared: boolean) => void }) {
  const [name, setName] = useState(initial);
  const [shared, setShared] = useState(false);
  return (
    <form
      className="space-y-2 p-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave(name.trim(), shared);
      }}
    >
      <Input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label={t('views.name')} placeholder={t('views.name')} className="w-full" />
      {!guest && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="mt-1 size-4 accent-[var(--color-accent)]" />
          <span>
            <span className="block">{t('views.shared')}</span>
            <span className="block text-xs text-zinc-500">{t('views.sharedHint')}</span>
          </span>
        </label>
      )}
      <Button type="submit" variant="primary" disabled={!name.trim()}>
        {t('views.save')}
      </Button>
    </form>
  );
}
