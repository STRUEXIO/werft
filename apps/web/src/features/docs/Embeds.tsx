import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { NodeViewWrapper, type NodeViewProps, type Editor } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { CalendarDays, CheckSquare, FileText, LayoutPanelTop, Wallet } from 'lucide-react';
import type { EmbedDto, EventListDto } from '@werft/contracts';
import { formatDue, t, type MessageKey, locale } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { listName } from '../project/structureActions.js';
import { listStatuses } from '../project/listWorkflow.js';
import { OnlineJoin, onlineShort } from '../schedule/OnlineJoin.js';
import { useProjectSnapshot, useSearch } from '../../platform/queries.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { plainClick, useNoteSide, type SideRef } from './noteSide.js';

/**
 * ADR 0129 (Nachprüfung 0.111 U05): lebende Einbettungen in Notizen. Die Seite speichert nur Art und Verweis; die Daten
 * holt jede betrachtende Person mit ihren eigenen Rechten – wer etwas nicht sieht, sieht nur einen Hinweis.
 */
type Kind = EmbedDto['kind'];
const ICON = { tasks: CheckSquare, event: CalendarDays, budget: Wallet, file: FileText } as const;
const euro = (cents: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);

export function EmbedView({ node, selected, projectId, editor, getPos }: NodeViewProps & { projectId: string }) {
  const kind = node.attrs.kind as Kind;
  const ref = node.attrs.ref as string | null;
  const filter = node.attrs.filter === 'all' ? 'all' : 'open';
  // ADR 0229: optional nur eine Spalte der Liste
  const status = kind === 'tasks' && typeof node.attrs.status === 'string' ? (node.attrs.status as string) : null;
  const url = kind === 'budget' ? `/api/projects/${projectId}/embeds/budget` : `/api/projects/${projectId}/embeds/${kind}/${ref}${kind === 'tasks' ? `?filter=${filter}${status ? `&status=${status}` : ''}` : ''}`;
  const q = useQuery({ queryKey: ['p', projectId, 'embed', kind, ref, filter, ...(status ? [status] : [])], queryFn: () => api.get<EmbedDto>(url), retry: false, staleTime: 15_000 });
  const Icon = ICON[kind] ?? LayoutPanelTop;
  const d = q.data;
  // ADR 0226: in der Notiz öffnen Aufgaben darüber, Dateien und Termine daneben – die Stelle im Text bleibt
  const side = useNoteSide();
  const beside = (r: SideRef) => (e: React.MouseEvent) => {
    if (side.projectId !== projectId || !plainClick(e)) return;
    e.preventDefault();
    // Die Einbettung nicht markiert lassen – sonst ersetzte das nächste Tippen sie; Schreibmarke dahinter
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (editor.isEditable && typeof pos === 'number') editor.commands.setTextSelection(Math.min(pos + node.nodeSize, editor.state.doc.content.size));
    side.open(r);
  };
  return (
    <NodeViewWrapper as="div" className={`my-3 rounded-xl border bg-zinc-50/60 p-3 not-prose dark:bg-zinc-900/60 ${selected ? 'border-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-700'}`} data-embed={kind} contentEditable={false}>
      <div className="mb-2 flex items-center gap-2 text-xs text-zinc-500">
        <Icon className="size-4" aria-hidden />
        <span className="font-medium">{t(`embed.kind.${kind}` as MessageKey)}</span>
        <span className="flex-1" />
        {d && <span>{t('embed.live')}</span>}
      </div>
      {q.isError && <p className="text-sm text-zinc-500" data-embed-hidden="">{t('embed.hidden')}</p>}
      {q.isPending && <p className="text-sm text-zinc-400">…</p>}
      {d?.kind === 'tasks' && (
        <div className="text-sm">
          <Link to="/p/$projectId" params={{ projectId }} className="font-medium hover:underline">
            {d.title || t('list.default')}
          </Link>
          {d.status && <span className="ml-1 text-zinc-600 dark:text-zinc-400" data-embed-status="">{t('embed.column', { name: d.status })}</span>}
          <span className="ml-2 text-xs text-zinc-500">{t('embed.tasksCount', { open: d.open, done: d.done })}</span>
          <ul className="mt-1 space-y-0.5">
            {d.items.map((i) => (
              <li key={i.id} className="flex items-center gap-2" data-embed-item="">
                <span aria-hidden className={`size-3.5 shrink-0 rounded border ${i.done ? 'border-green-600 bg-green-600' : 'border-zinc-400'}`} />
                <Link to="/p/$projectId" params={{ projectId }} search={{ aufgabe: i.id }} onClick={beside({ kind: 'task', id: i.id })} className={`min-w-0 flex-1 truncate hover:underline ${i.done ? 'text-zinc-500 line-through' : ''}`}>
                  {i.title}
                </Link>
                {i.dueDate && <span className="shrink-0 text-xs text-zinc-500">{formatDue(i.dueDate)}</span>}
              </li>
            ))}
            {d.more > 0 && <li className="text-xs text-zinc-500">{t('embed.more', { n: d.more })}</li>}
          </ul>
        </div>
      )}
      {d?.kind === 'event' && (
        <div className="text-sm">
          <Link to="/p/$projectId/termine" params={{ projectId }} search={{ termin: d.id }} onClick={beside({ kind: 'event', id: d.id })} data-embed-open="event" className="font-medium hover:underline">
            {d.title}
          </Link>
          <p className="text-zinc-600 dark:text-zinc-400">
            {d.startDay ? `${formatDue(d.startDay)}${d.startTime ? `, ${d.startTime}` : ''}` : t('embed.noDate')}
            {d.location ? ` · ${d.location}` : ''}
            {d.onlineUrl ? ` · ${onlineShort(d.onlineUrl)}` : ''}
            {d.agenda ? ` · ${t('embed.agenda', { n: d.agenda })}` : ''}
            {d.state === 'cancelled' ? ` · ${t('embed.cancelled')}` : ''}
          </p>
          {/* ADR 0231: in der Sitzung direkt beitreten */}
          {d.onlineUrl && <div className="mt-2"><OnlineJoin url={d.onlineUrl} /></div>}
        </div>
      )}
      {d?.kind === 'budget' && (
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" data-embed-budget="">
          {(
            [
              ['plan', d.planCents],
              ['committed', d.committedCents],
              ['actual', d.actualCents],
              ['available', d.availableCents],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-zinc-500">{t(`embed.budget.${k}` as MessageKey)}</dt>
              <dd className={`font-medium tabular-nums ${k === 'available' && v < 0 ? 'text-red-700 dark:text-red-400' : ''}`}>{euro(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {d?.kind === 'file' && (
        <div className="text-sm">
          <Link to="/p/$projectId/dateien" params={{ projectId }} search={{ datei: d.id }} onClick={beside({ kind: 'file', id: d.id })} data-embed-open="file" className="font-medium hover:underline">
            {d.name}
          </Link>
          <p className="text-zinc-600 dark:text-zinc-400">
            {t('embed.version', { n: d.version })}
            {d.approval ? ` · ${t(`embed.approval.${d.approval}` as MessageKey, { n: d.approvalVersion ?? d.version })}` : ''}
          </p>
        </div>
      )}
    </NodeViewWrapper>
  );
}

/** Werkzeugleiste: „Einbetten“ – nur angebotene Arten, für die das Werkzeug sichtbar ist */
export function EmbedMenu({ editor, projectId }: { editor: Editor; projectId: string }) {
  const tools = useProjectSnapshot(projectId).data?.project.tools ?? [];
  const [pick, setPick] = useState<Kind | null>(null);
  // eine markierte Einbettung nie ersetzen – dahinter einfügen
  const insert = (kind: Kind, ref: string | null, filter: 'open' | 'all' = 'open', status: string | null = null) => {
    const node = { type: 'werftEmbed', attrs: { kind, ref, filter, status } };
    const sel = editor.state.selection;
    return sel instanceof NodeSelection ? editor.chain().focus().insertContentAt(sel.to, node).run() : editor.chain().focus().insertContent(node).run();
  };
  return (
    <>
      <Menu label={t('embed.menu')} trigger={<LayoutPanelTop className="size-4" aria-hidden />}>
        <MenuItem onSelect={() => setTimeout(() => setPick('tasks'), 0)}>{t('embed.pick.tasks')}</MenuItem>
        {tools.includes('events') && <MenuItem onSelect={() => setTimeout(() => setPick('event'), 0)}>{t('embed.pick.event')}</MenuItem>}
        {tools.includes('budget') && <MenuItem onSelect={() => insert('budget', null)}>{t('embed.pick.budget')}</MenuItem>}
        {tools.includes('files') && <MenuItem onSelect={() => setTimeout(() => setPick('file'), 0)}>{t('embed.pick.file')}</MenuItem>}
      </Menu>
      {pick && <EmbedPicker projectId={projectId} kind={pick} onPick={(ref, filter, status) => (insert(pick, ref, filter, status ?? null), setPick(null))} onClose={() => setPick(null)} />}
    </>
  );
}

function EmbedPicker({ projectId, kind, onPick, onClose }: { projectId: string; kind: Kind; onPick: (ref: string, filter?: 'open' | 'all', status?: string | null) => void; onClose: () => void }) {
  const snap = useProjectSnapshot(projectId).data;
  const events = useQuery({ queryKey: ['p', projectId, 'events', 'list'], queryFn: () => api.get<EventListDto>(`/api/projects/${projectId}/events`), enabled: kind === 'event' });
  const [ref, setRef] = useState('');
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [q, setQ] = useState('');
  const found = useSearch(kind === 'file' ? q.trim() : '', projectId);
  const lists = snap?.lists ?? [];
  const listId = ref || (lists.length === 1 ? lists[0]!.id : '');
  // ADR 0229: Wahlmöglichkeit „nur eine Spalte“ (Vorgabe: ganze Liste)
  const [column, setColumn] = useState('');
  const columns = listId ? listStatuses(snap?.statuses ?? [], lists.find((l) => l.id === listId)) : [];
  const status = columns.some((s) => s.id === column) ? column : '';
  return (
    <Sheet open onClose={onClose} title={t(`embed.pick.${kind}` as MessageKey)}>
      <div className="space-y-3 text-sm" data-embed-picker={kind}>
        {kind === 'tasks' && (
          <>
            <Select value={listId} onChange={(e) => (setRef(e.target.value), setColumn(''))} aria-label={t('embed.list')} data-embed-list="">
              <option value="">{t('embed.chooseList')}</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {listName(l)}
                </option>
              ))}
            </Select>
            {columns.length > 1 && (
              <Select value={status} onChange={(e) => setColumn(e.target.value)} aria-label={t('embed.columnPick')} data-embed-column="">
                <option value="">{t('embed.allColumns')}</option>
                {columns.map((s) => (
                  <option key={s.id} value={s.id}>
                    {t('embed.onlyColumn', { name: s.name })}
                  </option>
                ))}
              </Select>
            )}
            <fieldset className="flex gap-4">
              <legend className="sr-only">{t('embed.filter')}</legend>
              {(['open', 'all'] as const).map((f) => (
                <label key={f} className="flex min-h-10 items-center gap-2">
                  <input type="radio" checked={filter === f} onChange={() => setFilter(f)} /> {t(`embed.filter.${f}` as MessageKey)}
                </label>
              ))}
            </fieldset>
            <Button variant="primary" disabled={!listId} onClick={() => onPick(listId, filter, status || null)} data-embed-insert="">
              {t('embed.insert')}
            </Button>
          </>
        )}
        {kind === 'event' && (
          <ul>
            {(events.data?.items ?? []).filter((e) => e.state !== 'cancelled').map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => onPick(e.id)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <span className="min-w-0 flex-1 truncate">{e.title}</span>
                  {e.startDay && <span className="text-xs text-zinc-500">{formatDue(e.startDay)}</span>}
                </button>
              </li>
            ))}
            {events.data && !events.data.items.length && <li className="text-zinc-500">{t('embed.noEvents')}</li>}
          </ul>
        )}
        {kind === 'file' && (
          <>
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('embed.searchFile')} aria-label={t('embed.searchFile')} />
            <ul>
              {(found.data?.files ?? []).map((f) => (
                <li key={f.id}>
                  <button type="button" onClick={() => onPick(f.id)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <FileText className="size-4 text-zinc-500" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="text-xs text-zinc-500">{t('embed.hint')}</p>
      </div>
    </Sheet>
  );
}
