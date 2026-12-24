import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Folder, FolderPlus, MoreHorizontal } from 'lucide-react';
import type { LobbyFolderDto, ProjectCardDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';

/**
 * ADR 0124 (Nachprüfung 0.111 U03 Stufe 2): persönliche Lobby-Ordner. Ordnen nur die eigene Lobby – keine Rechte, keine
 * Änderung für Kolleginnen. Projekte per Menü („In Ordner verschieben“) oder per Ziehen auf eine Ordnerkachel ablegen.
 */
const DEPTH = 3;
export const folderKey = (ws: string) => ['lobby-folders', ws] as const;
export const DRAG_TYPE = 'application/x-werft-project';

export function useFolders(workspaceId: string) {
  return useQuery({ queryKey: folderKey(workspaceId), queryFn: () => api.get<{ items: LobbyFolderDto[] }>(`/api/workspaces/${workspaceId}/lobby-folders`), staleTime: 60_000 });
}

function refresh(ws: string) {
  void queryClient.invalidateQueries({ queryKey: folderKey(ws) });
  void queryClient.invalidateQueries({ queryKey: keys.projectCards(ws) });
}
const fail = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });

const pathOf = (all: LobbyFolderDto[], id: string | null) => {
  const out: LobbyFolderDto[] = [];
  for (let cur = id; cur; ) {
    const f = all.find((x) => x.id === cur);
    if (!f) break;
    out.unshift(f);
    cur = f.parentId;
  }
  return out;
};

/** Projekt in einen Ordner legen – sofort sichtbar, bei Fehler neu laden */
export async function placeProject(p: ProjectCardDto, folderId: string | null) {
  queryClient.setQueriesData<{ items: ProjectCardDto[] }>({ queryKey: ['ws', p.workspaceId] }, (old) => (old?.items ? { ...old, items: old.items.map((x) => (x.id === p.id ? { ...x, folderId } : x)) } : old));
  try {
    await api.put(`/api/projects/${p.id}/place`, { opId: newOpId(), folderId });
  } catch (err) {
    fail(err);
  } finally {
    void queryClient.invalidateQueries({ queryKey: keys.projectCards(p.workspaceId) });
  }
}

/** Brotkrumen und Ordnerkacheln der aktuellen Ebene */
export function FolderBar({ workspaceId, current, onOpen, projects }: { workspaceId: string; current: string | null; onOpen: (id: string | null) => void; projects: ProjectCardDto[] }) {
  const q = useFolders(workspaceId);
  const all = q.data?.items ?? [];
  const [edit, setEdit] = useState<{ id?: string; parentId: string | null; name: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const path = pathOf(all, current);
  const kids = all.filter((f) => f.parentId === current);
  // Projekte im Ordner samt Unterordnern
  const inside = (id: string): number => projects.filter((p) => p.folderId === id).length + all.filter((f) => f.parentId === id).reduce((n, f) => n + inside(f.id), 0);
  async function dissolve(f: LobbyFolderDto) {
    try {
      const r = await api.post<{ projects: number; folders: number }>(`/api/workspaces/${workspaceId}/lobby-folders/${f.id}/dissolve`, { opId: newOpId() });
      toast(t('folders.dissolved', { name: f.name, n: r.projects + r.folders }), { kind: 'success' });
      if (current === f.id) onOpen(f.parentId);
    } catch (err) {
      fail(err);
    } finally {
      refresh(workspaceId);
    }
  }
  const drop = (folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      setOver(folderId ?? '');
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(DRAG_TYPE);
      setOver(null);
      const p = projects.find((x) => x.id === id);
      if (!p) return;
      e.preventDefault();
      void placeProject(p, folderId);
    },
  });
  if (!q.data) return null;
  return (
    <div className="space-y-2" data-lobby-folders="">
      {/* ADR 0249: path as pill tabs – the current level is the raised pill */}
      <nav aria-label={t('folders.path')} className="flex flex-wrap items-center gap-2 text-sm">
        <span className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800/70">
        <button type="button" onClick={() => onOpen(null)} {...drop(null)} className={`min-h-9 rounded-lg px-3 ${current ? 'text-zinc-600 hover:bg-white/70 dark:text-zinc-400 dark:hover:bg-zinc-700' : 'bg-white font-medium shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-700'} ${over === '' ? 'ring-2 ring-[var(--color-accent)]' : ''}`} aria-current={current ? undefined : 'location'} data-folder-root="">
          {t('folders.all')}
        </button>
        {path.map((f) => (
          <span key={f.id} className="flex items-center gap-1">
            <ChevronRight className="size-4 text-zinc-400" aria-hidden />
            <button type="button" onClick={() => onOpen(f.id)} {...drop(f.id)} className={`min-h-9 rounded-lg px-3 ${f.id === current ? 'bg-white font-medium shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-700' : 'text-zinc-600 hover:bg-white/70 dark:text-zinc-400 dark:hover:bg-zinc-700'}`} aria-current={f.id === current ? 'location' : undefined} data-folder-crumb={f.name}>
              {f.name}
            </button>
          </span>
        ))}
        </span>
        {path.length < DEPTH && (
          <Button variant="ghost" onClick={() => setEdit({ parentId: current, name: '' })} data-folder-new="">
            <FolderPlus className="size-4" aria-hidden />
            {t(current ? 'folders.newSub' : 'folders.new')}
          </Button>
        )}
      </nav>
      {kids.length > 0 && (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {kids.map((f) => (
            <li key={f.id} {...drop(f.id)} className={`flex items-center gap-1 rounded-xl bg-white pr-1 shadow-sm ring-1 transition hover:-translate-y-0.5 hover:shadow-md dark:bg-zinc-900 ${over === f.id ? 'ring-2 ring-[var(--color-accent)]' : 'ring-zinc-200 dark:ring-zinc-800'}`} data-folder={f.name}>
              <button type="button" onClick={() => onOpen(f.id)} className="flex min-h-12 min-w-0 flex-1 items-center gap-2 py-2 pr-2 pl-2 text-left">
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg text-[var(--color-accent-text)]" style={{ background: 'color-mix(in srgb, var(--color-accent) 12%, transparent)' }}><Folder className="size-4" /></span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{f.name}</span>
                <span className="text-xs text-zinc-500">{t('folders.count', { n: inside(f.id) })}</span>
              </button>
              <Menu label={t('folders.menu', { name: f.name })} trigger={<MoreHorizontal className="size-4" aria-hidden />} small>
                <MenuItem onSelect={() => setEdit({ id: f.id, parentId: f.parentId, name: f.name })}>{t('folders.rename')}</MenuItem>
                <MenuItem onSelect={() => void dissolve(f)}>{t('folders.dissolve')}</MenuItem>
              </Menu>
            </li>
          ))}
        </ul>
      )}
      {edit && <FolderForm workspaceId={workspaceId} value={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function FolderForm({ workspaceId, value, onClose }: { workspaceId: string; value: { id?: string; parentId: string | null; name: string }; onClose: () => void }) {
  const [name, setName] = useState(value.name);
  const [busy, setBusy] = useState(false);
  const [opId] = useState(newOpId);
  const [id] = useState(() => value.id ?? newUuid());
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      if (value.id) await api.patch(`/api/workspaces/${workspaceId}/lobby-folders/${value.id}`, { opId, name: name.trim() });
      else await api.post(`/api/workspaces/${workspaceId}/lobby-folders`, { opId, id, name: name.trim(), parentId: value.parentId });
      refresh(workspaceId);
      onClose();
    } catch (err) {
      fail(err);
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t(value.id ? 'folders.rename' : value.parentId ? 'folders.newSub' : 'folders.new')}>
      <form onSubmit={save} className="space-y-3">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label={t('folders.name')} placeholder={t('folders.name')} autoFocus data-folder-name="" />
        <p className="text-xs text-zinc-500">{t('folders.personal')}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()} data-folder-save="">
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

/** „In Ordner verschieben“ – Weg ohne Ziehen (Menü an der Karte) */
export function MoveToFolder({ project, onClose }: { project: ProjectCardDto; onClose: () => void }) {
  const q = useFolders(project.workspaceId);
  const all = q.data?.items ?? [];
  const [target, setTarget] = useState<string | null>(project.folderId);
  const tree = (parentId: string | null, level: number): { f: LobbyFolderDto; level: number }[] => all.filter((f) => f.parentId === parentId).flatMap((f) => [{ f, level }, ...tree(f.id, level + 1)]);
  const option = (id: string | null, label: string, level: number) => (
    <label key={id ?? 'root'} className="flex min-h-11 items-center gap-2 rounded-lg px-2 hover:bg-zinc-50 dark:hover:bg-zinc-800" style={{ paddingLeft: `${0.5 + level * 1.25}rem` }}>
      <input type="radio" name="folder" className="size-4 accent-[var(--color-accent)]" checked={target === id} onChange={() => setTarget(id)} />
      {id ? <Folder className="size-4 text-zinc-500" aria-hidden /> : null}
      <span className="truncate">{label}</span>
    </label>
  );
  return (
    <Sheet open onClose={onClose} title={t('folders.moveTitle', { name: project.name })}>
      <div className="space-y-3" data-move-dialog="">
        <fieldset className="space-y-0.5">
          <legend className="sr-only">{t('folders.target')}</legend>
          {option(null, t('folders.top'), 0)}
          {tree(null, 0).map(({ f, level }) => option(f.id, f.name, level))}
        </fieldset>
        {q.data && !all.length && <p className="text-sm text-zinc-500">{t('folders.none')}</p>}
        <p className="text-xs text-zinc-500">{t('folders.personal')}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={target === project.folderId}
            onClick={() => {
              void placeProject(project, target);
              onClose();
            }}
            data-move-confirm=""
          >
            {t('folders.move')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
