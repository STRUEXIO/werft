import '../../i18n/deLazy.js';
import { useMemo, useState, type CSSProperties } from 'react';
import { Check, Minus, Plus, Search, Tag as TagIcon } from 'lucide-react';
import { LABEL_COLORS, PALETTE_HEX } from '@werft/domain';
import type { FileDto, FileTagDto, FileTagsResultDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { queryClient, useFileTags } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { ColorButton, ColorPicker, type Swatch } from '../../ui/ColorPicker.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';

/**
 * 0.152 (ADR 0154): Tags an Dateien. Ein Begriff ist nie nur Farbe – Name immer sichtbar, Farbe als getönter Grund mit
 * neutraler Schrift (lesbar bei jeder HEX-Farbe, auch im Dunkeln). Zuweisen ändert nur, was man anfasst: gemischte
 * Zustände bleiben gemischt, nichts ersetzt still alle Tags.
 */
export const tagSwatches = (): Swatch[] => LABEL_COLORS.map((c) => ({ value: PALETTE_HEX[c], name: t(`color.${c}` as 'color.red'), css: PALETTE_HEX[c] }));

export function TagChip({ tag, small }: { tag: Pick<FileTagDto, 'name' | 'color'>; small?: boolean }) {
  const style = tag.color ? ({ '--c': tag.color } as CSSProperties) : undefined;
  return (
    <span
      className={`inline-flex max-w-40 items-center truncate rounded-full px-2 ${small ? 'py-0 text-[11px]' : 'py-0.5 text-xs'} font-medium ${tag.color ? 'color-chip' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'}`}
      style={style}
      title={tag.name}
      data-tag-chip={tag.name}
    >
      {tag.name}
    </span>
  );
}

/** Tags einer Zeile/Kachel: höchstens drei, dann „+n“ */
export function TagChips({ ids, tags, max = 3 }: { ids: string[] | undefined; tags: FileTagDto[] | undefined; max?: number }) {
  const shown = useMemo(() => (ids ?? []).map((id) => tags?.find((x) => x.id === id)).filter((x): x is FileTagDto => !!x), [ids, tags]);
  if (!shown.length) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1" data-file-tags={shown.length}>
      {shown.slice(0, max).map((x) => (
        <TagChip key={x.id} tag={x} small />
      ))}
      {shown.length > max && <span className="text-[11px] text-zinc-500" title={shown.slice(max).map((x) => x.name).join(', ')}>+{shown.length - max}</span>}
    </span>
  );
}

export async function applyTags(projectId: string, fileIds: string[], add: string[], remove: string[]): Promise<FileTagsResultDto> {
  const r = await api.post<FileTagsResultDto>(`/api/projects/${projectId}/files/tags`, { opId: newOpId(), fileIds, add, remove });
  void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'filequery'] });
  void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'filetags'] });
  return r;
}

type State = 'on' | 'off' | 'mixed';

/**
 * Tags bearbeiten – für eine Datei oder eine Auswahl. Jeder Begriff zeigt seinen Stand (alle/keine/einige);
 * Antippen wechselt zu „hinzufügen“ bzw. „entfernen“, ein zweites Mal zurück. „Übernehmen“ ändert genau das.
 */
export function TagSheet({ projectId, files, onClose, onDone }: { projectId: string; files: FileDto[]; onClose: () => void; onDone?: (r: FileTagsResultDto) => void }) {
  const rights = useRights();
  const tags = useFileTags(projectId);
  const [q, setQ] = useState('');
  const [want, setWant] = useState<Map<string, 'on' | 'off'>>(new Map());
  const [busy, setBusy] = useState(false);
  const [color, setColor] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const before = (id: string): State => {
    const n = files.filter((f) => f.tagIds?.includes(id)).length;
    return n === 0 ? 'off' : n === files.length ? 'on' : 'mixed';
  };
  const stateOf = (id: string): State => want.get(id) ?? before(id);
  const toggle = (id: string) =>
    setWant((m) => {
      const next = new Map(m);
      const cur = stateOf(id);
      const target = cur === 'on' ? 'off' : 'on';
      if (target === before(id)) next.delete(id);
      else next.set(id, target);
      return next;
    });
  const needle = q.trim().toLocaleLowerCase(locale);
  const list = (tags.data ?? []).filter((x) => !needle || x.name.toLocaleLowerCase(locale).includes(needle));
  const exact = (tags.data ?? []).some((x) => x.name.toLocaleLowerCase(locale) === needle);
  const add = [...want].filter(([, v]) => v === 'on').map(([k]) => k);
  const remove = [...want].filter(([, v]) => v === 'off').map(([k]) => k);
  async function create() {
    const name = q.trim();
    if (!name) return;
    try {
      const tag = await api.post<FileTagDto>(`/api/projects/${projectId}/file-tags`, { opId: newOpId(), id: newUuid(), name, color });
      await queryClient.invalidateQueries({ queryKey: ['p', projectId, 'filetags'] });
      setWant((m) => new Map(m).set(tag.id, 'on'));
      setQ('');
      setColor(null);
    } catch (e) {
      toast((e as Error).message, { kind: 'error' });
    }
  }
  return (
    <Sheet open onClose={onClose} title={files.length === 1 ? t('tags.titleOne', { name: files[0]!.name }) : t('tags.titleMany', { n: files.length })}>
      <div className="space-y-4" data-tag-sheet="">
        <label className="flex items-center gap-2 rounded-lg border border-zinc-300 px-3 focus-within:ring-2 focus-within:ring-[var(--color-accent)] dark:border-zinc-700">
          <Search className="size-4 shrink-0 text-zinc-400" aria-hidden />
          <input
            autoFocus
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && needle) {
                e.preventDefault();
                const hit = list[0];
                if (hit && hit.name.toLocaleLowerCase(locale) === needle) toggle(hit.id);
                else if (!exact && !rights.guest) void create();
              }
            }}
            placeholder={t('tags.search')}
            aria-label={t('tags.search')}
            className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
            data-tag-search=""
          />
        </label>
        {files.length > 1 && <p className="text-xs text-zinc-500">{t('tags.mixedHint')}</p>}
        <ul className="max-h-[50vh] space-y-1 overflow-y-auto" role="group" aria-label={t('tags.list')}>
          {list.map((x) => {
            const s = stateOf(x.id);
            const changed = want.has(x.id);
            return (
              <li key={x.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={s === 'mixed' ? 'mixed' : s === 'on'}
                  onClick={() => toggle(x.id)}
                  className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900 ${changed ? 'bg-[var(--color-accent)]/5' : ''}`}
                  data-tag-option={x.name}
                  data-state={s}
                >
                  <span className={`grid size-5 shrink-0 place-items-center rounded border ${s === 'off' ? 'border-zinc-400' : 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'}`} aria-hidden>
                    {s === 'on' ? <Check className="size-3.5" strokeWidth={3} /> : s === 'mixed' ? <Minus className="size-3.5" strokeWidth={3} /> : null}
                  </span>
                  <TagChip tag={x} />
                  <span className="ml-auto text-xs tabular-nums text-zinc-500">{x.n}</span>
                </button>
              </li>
            );
          })}
          {!list.length && !needle && <li className="px-2 py-3 text-sm text-zinc-500">{t('tags.none')}</li>}
        </ul>
        {/* Neuer Begriff (Mitglieder): Name aus der Suche, Farbe frei wählbar */}
        {needle && !exact && !rights.guest && (
          <div className="space-y-2 rounded-xl border border-dashed border-zinc-300 p-3 dark:border-zinc-700" data-tag-create="">
            <div className="flex items-center gap-2">
              <TagChip tag={{ name: q.trim(), color }} />
              <Button variant="secondary" onClick={() => void create()} data-tag-create-button="">
                <Plus className="size-4" aria-hidden /> {t('tags.create', { name: q.trim() })}
              </Button>
            </div>
            <ColorPicker label={t('tags.color')} value={color} onChange={setColor} palette={tagSwatches()} none={t('tags.noColor')} />
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <span className="text-sm text-zinc-600 dark:text-zinc-400" role="status">
            {add.length || remove.length ? t('tags.pending', { add: add.length, remove: remove.length }) : ''}
          </span>
          <span className="flex gap-2">
            {rights.manage && (
              <Button variant="ghost" onClick={() => setManaging(true)} data-tag-manage="">
                {t('tags.manage')}
              </Button>
            )}
            <Button
              variant="primary"
              busy={busy}
              disabled={!add.length && !remove.length}
              data-tag-apply=""
              onClick={() => {
                setBusy(true);
                applyTags(
                  projectId,
                  files.map((f) => f.id),
                  add,
                  remove,
                ).then(
                  (r) => {
                    setBusy(false);
                    onDone?.(r);
                    if (files.length > 1 || r.skipped.length) toast(resultText(r));
                    onClose();
                  },
                  (e: Error) => {
                    setBusy(false);
                    toast(e.message, { kind: 'error' });
                  },
                );
              }}
            >
              {t('tags.apply')}
            </Button>
          </span>
        </div>
      </div>
      {managing && <TagManager projectId={projectId} onClose={() => setManaging(false)} />}
    </Sheet>
  );
}

export const resultText = (r: FileTagsResultDto) =>
  [t('bulk.changed', { n: r.changed }), r.unchanged ? t('bulk.unchanged', { n: r.unchanged }) : '', r.skipped.length ? t('bulk.skipped', { n: r.skipped.length }) : ''].filter(Boolean).join(', ');

/** Projektleitung: Begriffe pflegen – umbenennen, Farbe, „für alle vorschlagen“, zusammenführen, entfernen */
export function TagManager({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const tags = useFileTags(projectId);
  const [removing, setRemoving] = useState<FileTagDto | null>(null);
  const reload = () => void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'filetags'] });
  const patch = (x: FileTagDto, p: Partial<Pick<FileTagDto, 'name' | 'color' | 'curated'>>) =>
    api.patch(`/api/projects/${projectId}/file-tags/${x.id}`, { opId: newOpId(), expectedVersion: x.version, patch: p }).then(reload, (e: Error) => (toast(e.message, { kind: 'error' }), reload()));
  return (
    <Sheet open onClose={onClose} title={t('tags.manage')}>
      <ul className="space-y-3" data-tag-manager="">
        {(tags.data ?? []).map((x) => (
          <li key={x.id} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-tag-row={x.name}>
            <div className="flex flex-wrap items-center gap-2">
              <TagIcon className="size-4 text-zinc-400" aria-hidden />
              <Input
                defaultValue={x.name}
                aria-label={t('tags.rename', { name: x.name })}
                className="w-auto min-w-0 flex-1"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== x.name) void patch(x, { name: v });
                }}
              />
              <ColorButton label={t('tags.colorOf', { name: x.name })} value={x.color} palette={tagSwatches()} none={t('tags.noColor')} onSave={(c) => void patch(x, { color: c })} mark={<TagChip tag={x} small />} />
              <span className="text-xs tabular-nums text-zinc-500">{t('tags.files', { n: x.n })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={x.curated} onChange={(e) => void patch(x, { curated: e.target.checked })} className="size-5 accent-[var(--color-accent)]" />
                {t('tags.curated')}
              </label>
              <Select
                aria-label={t('tags.mergeInto', { name: x.name })}
                value=""
                onChange={(e) => {
                  const into = e.target.value;
                  if (into) void api.post(`/api/projects/${projectId}/file-tags/${x.id}/merge`, { opId: newOpId(), into }).then(reload, (er: Error) => toast(er.message, { kind: 'error' }));
                }}
              >
                <option value="">{t('tags.mergeLabel')}</option>
                {(tags.data ?? [])
                  .filter((o) => o.id !== x.id)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
              </Select>
              <Button variant="ghost" className="text-red-700 dark:text-red-400" onClick={() => setRemoving(x)}>
                {t('tags.remove')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={t('tags.removeTitle', { name: removing?.name ?? '' })}
        confirm={t('tags.remove')}
        onConfirm={() => removing && void api.del(`/api/projects/${projectId}/file-tags/${removing.id}`, { opId: newOpId() }).then(reload)}
      >
        <p>{t('tags.removeText', { n: removing?.n ?? 0 })}</p>
      </ConfirmDialog>
    </Sheet>
  );
}
