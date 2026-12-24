import '../../i18n/deLazy.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/react';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CheckSquare, FileText, LocateFixed, NotebookText } from 'lucide-react';
import type { EmbedDto, PageDto, TaskDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { ContentGroup, contentItemClass } from '../../ui/ContentGroup.js';
import { Input } from '../../ui/ui.js';
import { internalTarget } from './TextActions.js';

/**
 * ADR 0226: Reiter „Material“ – alles, was die Notiz verlinkt oder einbettet, ohne zur Stelle scrollen zu müssen.
 * Wird nur im Browser aus dem Editor-Dokument abgeleitet (keine Abfrage, kein Speichern); Rechte prüft wie bisher
 * das Öffnen selbst. Je Inhalt ein Eintrag (erste Stelle im Text), mit dem Abschnitt, in dem er steht.
 */
export type MaterialKind = 'file' | 'event' | 'task' | 'page';
export type MaterialItem = { kind: MaterialKind; id: string; text: string | null; heading: string | null; pos: number; embed: boolean; count: number };

const ORDER: MaterialKind[] = ['file', 'event', 'task', 'page'];
const ICON = { file: FileText, event: CalendarDays, task: CheckSquare, page: NotebookText } as const;

/** Verweise aus dem Dokument lesen – in Textreihenfolge, gleiche Inhalte zusammengefasst */
export function materialOf(doc: Editor['state']['doc']): MaterialItem[] {
  const byKey = new Map<string, MaterialItem>();
  let heading: string | null = null;
  const add = (kind: MaterialKind, id: string, text: string | null, pos: number, embed: boolean) => {
    const key = `${kind}:${id}`;
    const hit = byKey.get(key);
    if (hit) {
      hit.count++;
      if (!hit.text && text) hit.text = text;
      return;
    }
    byKey.set(key, { kind, id, text, heading, pos, embed, count: 1 });
  };
  doc.descendants((n, pos) => {
    if (n.type.name === 'heading') {
      heading = n.textContent.trim() || heading;
      return true;
    }
    if (n.type.name === 'werftEmbed') {
      const kind = n.attrs.kind as EmbedDto['kind'];
      if ((kind === 'file' || kind === 'event') && typeof n.attrs.ref === 'string') add(kind, n.attrs.ref, null, pos, true);
      return false;
    }
    if (n.type.name === 'werftPageLink') {
      if (typeof n.attrs.pageId === 'string') add('page', n.attrs.pageId, null, pos, false);
      return false;
    }
    if (n.isText) {
      const link = n.marks.find((m) => m.type.name === 'link');
      const target = link && typeof link.attrs.href === 'string' ? internalTarget(link.attrs.href) : null;
      if (target) add(target.kind, target.id, n.text?.trim() || null, pos, false);
    }
    return true;
  });
  return [...byKey.values()];
}

/** Material der Notiz, aktuell bei jeder Änderung im Text */
export function useNoteMaterial(editor: Editor | null) {
  const [items, setItems] = useState<MaterialItem[]>([]);
  useEffect(() => {
    if (!editor) {
      setItems([]);
      return;
    }
    const read = () => {
      const next = materialOf(editor.state.doc);
      setItems((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    read();
    editor.on('update', read);
    return () => void editor.off('update', read);
  }, [editor]);
  const jump = useCallback(
    (item: MaterialItem) => {
      if (!editor || editor.isDestroyed) return;
      const pos = Math.min(item.pos, editor.state.doc.content.size);
      const node = editor.view.nodeDOM(pos);
      const el = node instanceof HTMLElement ? node : (editor.view.domAtPos(pos).node as Node | null)?.parentElement ?? null;
      editor.commands.setTextSelection(item.embed ? pos : pos + 1);
      editor.view.focus();
      el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
    },
    [editor],
  );
  return { items, jump };
}

/** ADR 0232: `areaId` – Bereich des Inhalts (Seite über ihre oberste Seite, Aufgabe über ihre Liste, Termin aus der geladenen Terminliste) */
export type MaterialRow = MaterialItem & { label: string; areaId?: string | null };

/** Anzeigenamen: Seiten und Aufgaben aus den geladenen Listen, Dateien/Termine aus Einbettungen bzw. Linkvorschauen */
export function useMaterialRows(projectId: string, items: MaterialItem[], pages: PageDto[], tasks: TaskDto[], lists: { id: string; areaId: string | null }[] = []): MaterialRow[] {
  const qc = useQueryClient();
  const label = (i: MaterialItem): string => {
    if (i.kind === 'page') return pages.find((p) => p.id === i.id)?.title ?? i.text ?? t('noteSide.untitled');
    if (i.kind === 'task') return tasks.find((x) => x.id === i.id)?.title ?? i.text ?? t('noteSide.untitled');
    const embed = qc.getQueryData<EmbedDto>(['p', projectId, 'embed', i.kind, i.id, 'open']);
    if (embed && (embed.kind === 'file' || embed.kind === 'event')) return embed.kind === 'file' ? embed.name : embed.title;
    const cached = qc.getQueryData<{ name?: string; title?: string }>(['p', projectId, i.kind === 'file' ? 'file' : 'eventPreview', i.id]);
    return cached?.name ?? cached?.title ?? i.text ?? t(`noteSide.group.${i.kind}` as MessageKey);
  };
  const area = (i: MaterialItem): string | null => {
    if (i.kind === 'page') {
      let p = pages.find((x) => x.id === i.id);
      for (let n = 0; p?.parentId && n < 50; n++) p = pages.find((x) => x.id === p!.parentId);
      return p?.areaId ?? null;
    }
    if (i.kind === 'task') {
      const task = tasks.find((x) => x.id === i.id);
      return (task && lists.find((l) => l.id === task.listId)?.areaId) ?? null;
    }
    if (i.kind === 'event') return qc.getQueryData<{ items: { id: string; areaId: string | null }[] }>(['p', projectId, 'events', 'list'])?.items.find((e) => e.id === i.id)?.areaId ?? null;
    return null;
  };
  return items.map((i) => ({ ...i, label: label(i), areaId: area(i) }));
}

/**
 * Das Material der offenen Notiz auch in der Leiste daneben anbieten (Datei/Termin liegen über dem Kopf der Notiz).
 * Flüchtig, nur im Speicher dieses Tabs.
 */
let published: { pageId: string; rows: MaterialRow[] } = { pageId: '', rows: [] };
const listeners = new Set<() => void>();
export const materialStore = {
  set(pageId: string, rows: MaterialRow[]) {
    if (published.pageId === pageId && JSON.stringify(published.rows) === JSON.stringify(rows)) return;
    published = { pageId, rows };
    listeners.forEach((l) => l());
  },
  clear(pageId: string) {
    if (published.pageId !== pageId) return;
    published = { pageId: '', rows: [] };
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => published,
};
export const usePublishedMaterial = () => useSyncExternalStore(materialStore.subscribe, materialStore.get);

export function Material({
  material,
  rows: all,
  onOpen,
  onNavigate,
}: {
  material: ReturnType<typeof useNoteMaterial>;
  rows: MaterialRow[];
  onOpen: (item: MaterialItem) => void;
  /** schmale Fläche: erst Fenster schließen, dann springen */
  onNavigate: (run: () => void) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase(locale);
  const rows = all.filter((i) => !query || i.label.toLocaleLowerCase(locale).includes(query) || (i.heading ?? '').toLocaleLowerCase(locale).includes(query));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 text-sm" data-note-material="">
      <p className="text-xs text-zinc-500">{t('noteSide.materialHint')}</p>
      {material.items.length > 6 && <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t('noteSide.materialSearch')} placeholder={t('noteSide.materialSearch')} />}
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain">
        {!material.items.length && <p className="py-3 text-zinc-500">{t('noteSide.materialEmpty')}</p>}
        {material.items.length > 0 && !rows.length && <p className="py-3 text-zinc-500">{t('noteSide.materialNoMatch')}</p>}
        {ORDER.map((kind) => {
          const group = rows.filter((r) => r.kind === kind);
          if (!group.length) return null;
          return (
            <ContentGroup key={kind} title={t(`noteSide.group.${kind}` as MessageKey)} icon={ICON[kind]} count={group.length} level={3} data-material-group={kind}>
              <ul className="space-y-1">
                {group.map((r) => (
                  <li key={`${r.kind}:${r.id}`} className={`${contentItemClass} flex items-start gap-1 !p-1`} data-material-item={r.kind}>
                    <button type="button" onClick={() => onNavigate(() => onOpen(r))} className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800" data-material-open={r.id}>
                      <span className="break-words font-medium [overflow-wrap:anywhere]">{r.label}</span>
                      <AreaOriginChip static areaId={r.areaId ?? null} />
                      {r.heading && <span className="break-words text-xs text-zinc-500 [overflow-wrap:anywhere]">{t('noteSide.under', { heading: r.heading })}</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate(() => material.jump(r))}
                      aria-label={t('noteSide.toPlaceOf', { title: r.label })}
                      title={t('noteSide.toPlace')}
                      className="grid size-11 shrink-0 place-items-center rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      data-material-jump={r.id}
                    >
                      <LocateFixed className="size-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </ContentGroup>
          );
        })}
      </div>
    </div>
  );
}
