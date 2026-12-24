import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Editor } from '@tiptap/react';
import { Bookmark, ListTodo, Link2, MessageSquarePlus, Sparkles } from 'lucide-react';
import type { FileDto, ProjectEventDto, TaskDto, TaskListDto } from '@werft/contracts';
import { onlineShort } from '../schedule/OnlineJoin.js';
import { formatDue, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { usePages, useProjectSnapshot } from '../../platform/queries.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { useLinkedItems, useOpen } from '../project/Linked.js';
import { taskFromText } from './docActions.js';
import { listName } from '../project/structureActions.js';

/**
 * Briefing „Arbeitsfreude“ AF22/AF23: Notizen verbinden Wissen und Arbeit.
 *
 * - Auswahlleiste: bei sinnvoller Textauswahl über (sonst unter) der Stelle, ohne Text zu verdecken – Kommentieren,
 *   Aufgabe verlinken, Als Aufgabe. Dieselben Wege stehen in der Werkzeugleiste (Tastatur).
 * - „Als Aufgabe“ speichert nichts beim Öffnen; Titel bearbeitbar, Liste wählbar; die Notiz wird mit der Aufgabe
 *   verknüpft (Rückweg), auf Wunsch wird die markierte Stelle zum Link. Hat sich die Stelle durch gemeinsames Schreiben
 *   geändert, zeigt das Fenster den neuen Text und verlinkt nicht ungefragt.
 * - Vorschau verlinkter Aufgaben/Dateien: kurz nach dem Darüberfahren oder direkt am angeklickten Link (Touch, Tastatur);
 *   nur was die Person sehen darf (Abruf über die normalen, rechtegeprüften Wege), externe Links werden nie abgerufen.
 */

export interface TextSel {
  from: number;
  to: number;
  text: string;
}

const currentSel = (editor: Editor): TextSel | null => {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const text = editor.state.doc.textBetween(from, to, ' ').trim();
  return text.length >= 2 ? { from, to, text } : null;
};

/** Schwebende Leiste an der Auswahl */
export function SelectionBar({ editor, onComment, onLinkTask, onTask, canComment, canTask, onAnchor, onWrite }: { editor: Editor; onComment: () => void; onLinkTask: () => void; onTask: (s: TextSel) => void; canComment: boolean; canTask: boolean; onAnchor?: () => void; onWrite?: () => void }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const down = useRef(false);
  useEffect(() => {
    const update = () => {
      if (down.current || !editor.isFocused || !editor.isEditable) return setPos(null);
      const sel = currentSel(editor);
      if (!sel) return setPos(null);
      const a = editor.view.coordsAtPos(sel.from);
      const b = editor.view.coordsAtPos(sel.to);
      const above = a.top > 120;
      // über der ersten Zeile – reicht der Platz nicht, unter der letzten (verdeckt keinen markierten Text)
      setPos({ top: above ? a.top - 48 : b.bottom + 8, left: Math.max(8, Math.min(window.innerWidth - 300, a.left)) });
    };
    const onDown = () => {
      down.current = true;
      setPos(null);
    };
    const onUp = () => {
      down.current = false;
      setTimeout(update, 0);
    };
    editor.on('selectionUpdate', update);
    editor.on('blur', update);
    const dom = editor.view.dom;
    dom.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('scroll', update, true);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('blur', update);
      dom.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('scroll', update, true);
    };
  }, [editor]);
  if (!pos) return null;
  const btn = 'flex min-h-9 items-center gap-2 rounded-lg px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800';
  return (
    <div
      role="toolbar"
      aria-label={t('docs.selectionActions')}
      data-selection-bar=""
      style={{ position: 'fixed', top: pos.top, left: pos.left }}
      className="z-30 flex items-center gap-0.5 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
      onMouseDown={(e) => e.preventDefault()}
    >
      {canComment && (
        <button type="button" className={btn} onClick={onComment}>
          <MessageSquarePlus className="size-4" aria-hidden /> {t('docs.comment')}
        </button>
      )}
      {canTask && (
        <button type="button" className={btn} onClick={onLinkTask}>
          <Link2 className="size-4" aria-hidden /> {t('docs.selLink')}
        </button>
      )}
      {canTask && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            const s = currentSel(editor);
            if (s) onTask(s);
          }}
        >
          <ListTodo className="size-4" aria-hidden /> {t('docs.selTask')}
        </button>
      )}
      {onWrite && (
        <button type="button" className={btn} onClick={onWrite} data-ai-write-open="">
          <Sparkles className="size-4" aria-hidden /> {t('aiWrite.short')}
        </button>
      )}
      {onAnchor && (
        <button type="button" className={btn} onClick={onAnchor} data-copy-anchor="">
          <Bookmark className="size-4" aria-hidden /> {t('docs.anchorCopy')}
        </button>
      )}
    </div>
  );
}

/** „Als Aufgabe“ – Titel und Liste prüfen, dann anlegen; Rückverknüpfung zur Notiz, optional Link an der Stelle */
export function TaskFromText({ editor, sel, projectId, pageId, onClose }: { editor: Editor; sel: TextSel; projectId: string; pageId: string; onClose: () => void }) {
  const snap = useProjectSnapshot(projectId);
  // 0.198.2 (ADR 0112): nur Listen im Bereich der Notiz anbieten – sonst lehnt der Server mit `unsafe_target` ab.
  // `areaId` der Seite ist der wirksame Bereich (auch bei Unterseiten). Keine Liste dort → ohne listId senden, der
  // Server meldet `no_safe_list` und wir bieten „Liste dort anlegen“ an.
  const page = usePages(projectId).data?.items.find((p) => p.id === pageId);
  const lists: TaskListDto[] = (snap.data?.lists ?? []).filter((l) => !l.id.startsWith('tmp-') && (!page || l.areaId === page.areaId));
  // 0.198.3: Keine Liste im Bereich → vorher sagen, was passiert, und die Liste mit anlegen (`safeList`), statt erst
  // nach dem Klick mit einem Fehlerhinweis zu antworten. Nur mit Bereich – „Allgemein“ kann der Server nicht anlegen.
  const pageArea = page?.areaId ? (snap.data?.areas ?? []).find((a) => a.id === page.areaId) : undefined;
  const newList = page && lists.length === 0 && pageArea ? `Aufgaben ${pageArea.name}`.slice(0, 80) : null;
  const firstLine = sel.text.split(/\n/)[0]!.slice(0, 200);
  const [title, setTitle] = useState(firstLine);
  const [listId, setListId] = useState('');
  const [linkHere, setLinkHere] = useState(true);
  const [busy, setBusy] = useState(false);
  // W11: eine opId je Dialog – mehrfach senden legt höchstens eine Aufgabe an
  const [opId] = useState(newOpId);
  // W11: bereits aus dieser Notiz entstandene Arbeit zeigen und öffnen lassen
  const tools = snap.data?.project.tools ?? [];
  const already = useLinkedItems(projectId, { kind: 'page', id: pageId }, tools).items.filter((x) => x.kind === 'task' && x.relation === 'derived');
  const openHere = useOpen(projectId, 'page');
  // Gemeinsames Schreiben: Hat sich die markierte Stelle verändert, zeigen wir den aktuellen Text
  const [changed, setChanged] = useState<string | null>(null);
  const baseNow = () => {
    const size = editor.state.doc.content.size;
    return sel.to <= size ? editor.state.doc.textBetween(sel.from, sel.to, ' ').trim() : '';
  };
  const submit = async () => {
    const now = baseNow();
    const intact = now === sel.text;
    if (!intact && linkHere && changed === null) {
      setChanged(now);
      setLinkHere(false);
      return;
    }
    setBusy(true);
    try {
      // Anlegen über den Ausgangskorb: dieselbe opId bei Wiederholung – kein Doppel
      const { task } = await taskFromText(projectId, pageId, opId, { title: title.trim(), listId: (listId && lists.some((l) => l.id === listId) ? listId : lists[0]?.id) || undefined, safeList: newList !== null, quote: changed ?? sel.text });
      if (linkHere && intact) editor.chain().setTextSelection({ from: sel.from, to: sel.to }).setLink({ href: `/p/${projectId}?aufgabe=${task.id}` }).run();
      onClose();
    } catch {
      setBusy(false);
    }
  };
  return (
    <Sheet open onClose={onClose} title={t('docs.selTaskTitle')}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim() && !busy) void submit();
        }}
      >
        {already.length > 0 && (
          <div data-already-derived="" className="rounded-lg bg-zinc-50 p-2 text-sm dark:bg-zinc-900">
            <p className="text-zinc-600 dark:text-zinc-300">{t('link.alreadyDerived')}</p>
            <ul>
              {already.slice(0, 5).map((x) => (
                <li key={x.id}>
                  {/* F01: über der Notiz öffnen – Schließen führt zurück an dieselbe Stelle */}
                  <button type="button" onClick={() => (onClose(), openHere(x))} className={`inline-flex min-h-9 items-center gap-1 text-left text-[var(--color-accent-text)] hover:underline ${x.done ? 'line-through' : ''}`}>
                    <ListTodo className="size-4" aria-hidden /> {x.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-zinc-500">{t('link.connection', { from: t('link.kind.page'), to: t('link.kind.task') })}</p>
        <blockquote className="border-l-2 border-zinc-300 pl-3 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" aria-label={t('docs.selBase')}>
          {(changed ?? sel.text).slice(0, 400)}
        </blockquote>
        {changed !== null && <Notice kind="info">{t('docs.selChanged')}</Notice>}
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t('docs.selTaskName')}</span>
          <Input autoFocus value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} className="w-full" />
        </label>
        {newList && pageArea && <Notice kind="info">{t('docs.selTaskNewList', { area: pageArea.name, list: newList })}</Notice>}
        {lists.length > 0 && (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t('docs.selTaskList')}</span>
            <Select className="w-full" value={listId || lists[0]!.id} onChange={(e) => setListId(e.target.value)}>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {listName(l)}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" checked={linkHere} disabled={changed !== null} onChange={(e) => setLinkHere(e.target.checked)} />
          <span>{t('docs.selLinkHere')}</span>
        </label>
        <p className="text-xs text-zinc-500">{t('docs.selTaskHint')}</p>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={busy} disabled={!title.trim()}>
            {t('docs.selTaskCreate')}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

/** Internes Ziel eines Links: Aufgabe oder Datei im selben Programm (externe Links: null – nie abrufen) */
export function internalTarget(href: string): { kind: 'task' | 'file' | 'event'; projectId: string; id: string } | null {
  if (!href.startsWith('/') || href.startsWith('//')) return null;
  try {
    const u = new URL(href, 'http://x');
    const m = /^\/p\/([0-9a-f-]{36})(\/dateien|\/termine)?$/.exec(u.pathname);
    if (!m) return null;
    const task = u.searchParams.get('aufgabe');
    const file = u.searchParams.get('datei');
    const event = u.searchParams.get('termin');
    if (task) return { kind: 'task', projectId: m[1]!, id: task };
    if (file && m[2] === '/dateien') return { kind: 'file', projectId: m[1]!, id: file };
    // ADR 0226: Termin-Links öffnen neben der Notiz wie Dateien
    if (event && m[2] === '/termine') return { kind: 'event', projectId: m[1]!, id: event };
  } catch {
    /* kein Link */
  }
  return null;
}

/** Kompakte Vorschau eines verlinkten Inhalts – nur mit Leserecht (sonst „nicht verfügbar“) */
export function LinkPreview({ href }: { href: string }) {
  const target = internalTarget(href);
  const snap = useProjectSnapshot(target?.projectId ?? '', !!target);
  const q = useQuery({
    queryKey: ['p', target?.projectId ?? '', target?.kind === 'file' ? 'file' : target?.kind === 'event' ? 'eventPreview' : 'task', target?.id ?? ''],
    queryFn: () => api.get<TaskDto | FileDto | ProjectEventDto>(target!.kind === 'file' ? `/api/files/${target!.id}` : target!.kind === 'event' ? `/api/events/${target!.id}` : `/api/tasks/${target!.id}`),
    enabled: !!target,
    retry: false,
    staleTime: 15_000,
  });
  if (!target) return null;
  if (q.isPending) return <p className="text-xs text-zinc-500">{t('common.loading')}</p>;
  if (q.isError || !q.data) return <p className="text-xs text-zinc-500">{q.error instanceof ApiError && q.error.status === 403 ? t('docs.previewDenied') : t('docs.previewGone')}</p>;
  if (target.kind === 'event') {
    const ev = q.data as ProjectEventDto;
    return (
      <p className="text-xs" data-link-preview="event">
        <span className="font-medium">{ev.title}</span>
        {ev.startDay ? ` · ${formatDue(ev.startDay)}${ev.startTime ? `, ${ev.startTime}` : ''}` : ''}
        {ev.location ? ` · ${ev.location}` : ''}
        {ev.onlineUrl ? ` · ${onlineShort(ev.onlineUrl)}` : ''}
      </p>
    );
  }
  if (target.kind === 'file') {
    const f = q.data as FileDto;
    return (
      <p className="text-xs" data-link-preview="file">
        <span className="font-medium">{f.name}</span> · {f.mime} · {t('files.versionOf', { n: f.versionNumber })}
      </p>
    );
  }
  const task = q.data as TaskDto;
  const status = snap.data?.statuses.find((s) => s.id === task.statusId)?.name;
  const names = task.assigneeIds.map((id) => snap.data?.members.find((m) => m.userId === id)?.name ?? '?');
  return (
    <p className="text-xs" data-link-preview="task">
      <span className="font-medium">{task.title}</span>
      {status && ` · ${task.completedAt ? t('docs.previewDone') : status}`}
      {task.dueDate && ` · ${t('docs.previewDue', { date: formatDue(task.dueDate) })}`}
      {names.length > 0 && ` · ${names.join(', ')}`}
    </p>
  );
}
