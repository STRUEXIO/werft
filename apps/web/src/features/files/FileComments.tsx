import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleDot, Clock, Crosshair, ListTodo, MapPin, MoreHorizontal, Reply, X } from 'lucide-react';
import type { FileCommentDto, FileDto, ProjectMemberDto, TaskDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { useDraftText } from '../../platform/drafts.js';
import { nameOr } from '../../platform/names.js';
import { applyFileCommentOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { keys, queryClient, useMe, useProjectSnapshot, useSearch } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { addFileComment, assignFileCommentTask, fileCommentToTask, patchFileComment, removeFileComment } from './fileActions.js';
import { useLinkedItems } from '../project/Linked.js';
import { clock, markNumbers, marks, media, useMarks } from './markers.js';
import { QuoteBlock, ReplyToggle, replyValue, SelectionTaskButton, suggestFrom, useReplyDefault, useSelectionIn } from '../project/fromComment.js';

const AREA = 'block w-full resize-y rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[var(--color-accent)]/30 dark:border-zinc-700 dark:bg-zinc-900';

export const useFileComments = (projectId: string, fileId: string) =>
  useQuery({ queryKey: keys.fileComments(projectId, fileId), queryFn: () => api.get<{ items: FileCommentDto[] }>(`/api/files/${fileId}/comments`) });

/** Rückmeldungen mit offenen Änderungen aus dem Ausgangskorb */
export function useFileCommentList(projectId: string, fileId: string): { items: FileCommentDto[]; loading: boolean } {
  const q = useFileComments(projectId, fileId);
  const pending = useOutboxEntries(outbox, projectId);
  const items = useMemo(() => applyFileCommentOverlays(q.data?.items ?? [], pending, fileId), [q.data, pending, fileId]);
  return { items, loading: q.isPending };
}

/**
 * Projektinsel W08: Rückmeldungen an einer Datei. Jede gehört zur Fassung, die beim Schreiben angesehen wurde; eine
 * neue Fassung lässt sie offen (Hinweis „frühere Fassung“). Antworten eine Ebene tief, „geklärt“ an der Rückmeldung,
 * „Als Aufgabe“ legt eine verknüpfte Aufgabe an. Rechte wie am Server – die Oberfläche blendet nur aus.
 */
export function FileComments({
  file,
  members,
  viewing,
  onOpenTask,
  focusId,
  markable = false,
  timeable = false,
}: {
  file: FileDto;
  members: ProjectMemberDto[];
  /** ADR 0094: Bild/PDF – Rückmeldung kann auf eine Stelle zeigen */
  markable?: boolean;
  /** ADR 0341: Video/Audio – Rückmeldung kann an einem Zeitpunkt hängen */
  timeable?: boolean;
  /** angesehene Fassung (null = aktuelle) */
  viewing: { id: string; number: number } | null;
  onOpenTask?: (id: string) => void;
  /** F02: diese Rückmeldung hervorheben und in den Blick holen */
  focusId?: string;
}) {
  const { items, loading } = useFileCommentList(file.projectId, file.id);
  const rights = useRights();
  const me = useMe().data?.user.id ?? '';
  const names = useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  // F02: angesteuerte Rückmeldung – passenden Filter wählen, hinscrollen
  const focused = focusId ? items.find((c) => c.id === focusId && !c.parentId) : undefined;
  const focusedState = focused ? (focused.state === 'resolved' || focused.deleted ? 'resolved' : 'open') : null;
  useEffect(() => {
    if (!focusedState) return;
    setShow(focusedState);
    // ADR 0341: opened from a task – the player jumps to the point in time
    if (focused?.anchor?.t !== undefined) media.seek(file.id, focused.anchor.t);
    const id = window.setTimeout(() => document.querySelector(`[data-file-comment="${CSS.escape(focusId!)}"]`)?.scrollIntoView({ block: 'center' }), 50);
    return () => window.clearTimeout(id);
  }, [focusId, focusedState]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useDraftText(`filecomment:${file.id}`);
  const [taskFor, setTaskFor] = useState<{ c: FileCommentDto; quote?: string } | null>(null);
  /** ADR 0340: mark a spot and make it a task in one go (e.g. a defect on a plan) */
  const [asTask, setAsTask] = useState(false);
  const roots = items.filter((c) => !c.parentId);
  const open = roots.filter((c) => c.state === 'open' && !c.deleted);
  const resolved = roots.filter((c) => c.state === 'resolved' || c.deleted);
  const shown = show === 'open' ? open : resolved;
  const version = viewing ?? { id: null, number: file.versionNumber };
  const m = useMarks();
  const numbers = useMemo(() => markNumbers(items), [items]);
  const mark = m.fileId === file.id ? m.draft : null;
  // Aus der Vorschau angesteuert: Rückmeldung zeigen (passender Filter) und hinscrollen
  useEffect(() => {
    if (m.fileId !== file.id || m.from !== 'pin' || !m.active) return;
    const c = items.find((x) => x.id === m.active);
    if (c) setShow(c.state === 'resolved' || c.deleted ? 'resolved' : 'open');
    const id = window.setTimeout(() => document.querySelector(`[data-file-comment="${CSS.escape(m.active!)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
    return () => window.clearTimeout(id);
  }, [m.active, m.from]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => {
    const body = draft.trim();
    if (!body) return;
    const created = addFileComment(file, me, body, { ...(viewing ? { version: viewing } : {}), ...(mark ? { anchor: mark } : {}) });
    setDraft('');
    setShow('open');
    if (mark) marks.set({ draft: null, picking: false });
    // the comment goes first through the outbox, the task follows in the same order
    if (mark && asTask && rights.edit) setTaskFor({ c: created });
  };
  /** ADR 0341: the current point in time of the player becomes the draft (and the player pauses) */
  const takeTime = () => {
    const at = media.time(file.id);
    if (at === null) return;
    media.pause(file.id);
    marks.set({ draft: { t: at }, picking: false });
  };
  const timeOnly = !!mark && mark.t !== undefined && mark.x === undefined;

  return (
    <section aria-label={t('fileComments.title')} data-file-comments="" className="space-y-3">
      {rights.comment && !file.deletedAt && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <label className="block text-sm font-medium">
            {t('fileComments.new', { n: version.number })}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              // ADR 0341: writing while the video runs – hold it there and attach the point in time
              onFocus={() => timeable && !mark && media.playing(file.id) && takeTime()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), send());
              }}
              rows={3}
              maxLength={10_000}
              placeholder={t('fileComments.placeholder')}
              className={`${AREA} mt-1 font-normal`}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" disabled={!draft.trim()}>
              {t('fileComments.send')}
            </Button>
            {timeable && !mark && (
              <Button type="button" variant="ghost" onClick={takeTime} data-mark-time="">
                <Clock className="size-4" aria-hidden /> {t('marks.time')}
              </Button>
            )}
            {markable && (!mark || timeOnly) && (
              <Button
                type="button"
                variant="ghost"
                aria-pressed={m.picking && m.fileId === file.id}
                onClick={() => {
                  if (timeable) media.pause(file.id);
                  marks.set({ picking: !(m.picking && m.fileId === file.id), draft: null });
                }}
                data-mark-pick=""
              >
                <Crosshair className="size-4" aria-hidden /> {t('marks.pick')}
              </Button>
            )}
            {mark && rights.edit && !timeOnly && (
              <label className="inline-flex min-h-11 items-center gap-2 text-sm" data-mark-as-task="">
                <input type="checkbox" className="size-4" checked={asTask} onChange={(e) => setAsTask(e.target.checked)} />
                <ListTodo className="size-4" aria-hidden /> {t('marks.asTask')}
              </label>
            )}
            {mark && (
              <span data-mark-draft="" className="inline-flex items-center gap-1 rounded-full bg-[var(--color-accent)]/10 py-0.5 pr-1 pl-3 text-xs">
                {timeOnly ? <Clock className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}
                {timeOnly
                  ? t('marks.draftTime', { time: clock(mark.t!) })
                  : `${mark.page ? t(mark.w !== undefined ? 'marks.draftAreaPage' : 'marks.draftPage', { page: mark.page }) : t(mark.w !== undefined ? 'marks.draftArea' : 'marks.draft')}${mark.t !== undefined ? ` · ${clock(mark.t)}` : ''}`}
                <button type="button" onClick={() => marks.set({ draft: null })} aria-label={t('marks.remove')} className="grid size-8 place-items-center rounded-full hover:bg-black/5 dark:hover:bg-white/10">
                  <X className="size-3.5" aria-hidden />
                </button>
              </span>
            )}
          </div>
        </form>
      )}
      <div role="group" aria-label={t('fileComments.filter')} className="flex gap-1">
        {(['open', 'resolved'] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={show === s}
            onClick={() => setShow(s)}
            className={`min-h-11 rounded-lg px-3 text-sm ${show === s ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
          >
            {t(s === 'open' ? 'fileComments.open' : 'fileComments.resolved', { n: s === 'open' ? open.length : resolved.length })}
          </button>
        ))}
      </div>
      {loading && !items.length && <p className="text-sm text-zinc-500">{t('common.loading')}</p>}
      {!loading && !shown.length && <p className="text-sm text-zinc-500">{show === 'open' ? t('fileComments.noneOpen') : t('fileComments.noneResolved')}</p>}
      <ul className="space-y-3">
        {shown.map((c) => (
          <Thread
            key={c.id}
            comment={c}
            replies={items.filter((x) => x.parentId === c.id && !x.deleted)}
            file={file}
            me={me}
            names={names}
            onTask={(quote?: string) => setTaskFor({ c, quote })}
            focused={c.id === focusId || (m.fileId === file.id && m.active === c.id)}
            markNo={numbers.get(c.id)}
            {...(onOpenTask ? { onOpenTask } : {})}
          />
        ))}
      </ul>
      {taskFor && <ToTask file={file} comment={taskFor.c} quote={taskFor.quote} onClose={() => setTaskFor(null)} />}
    </section>
  );
}

function Thread({
  comment: c,
  replies,
  file,
  me,
  names,
  onTask,
  onOpenTask,
  focused,
  markNo,
}: {
  focused?: boolean;
  markNo?: number | undefined;
  comment: FileCommentDto;
  replies: FileCommentDto[];
  file: FileDto;
  me: string;
  names: ReadonlyMap<string, string>;
  onTask: (quote?: string) => void;
  onOpenTask?: (id: string) => void;
}) {
  const rights = useRights();
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const selected = useSelectionIn(bodyRef);
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useDraftText(`filecomment:${file.id}:${c.id}`);
  const older = c.versionNumber < file.versionNumber;
  const mayResolve = !c.deleted && rights.comment && (c.authorId === me || !rights.guest || rights.edit);
  const pending = c.version === 0 && c.authorId === me;
  const sendReply = () => {
    const body = reply.trim();
    if (!body) return;
    addFileComment(file, me, body, { parent: c });
    setReply('');
    setReplying(false);
  };
  return (
    <li data-file-comment={c.id} data-state={c.state} data-focused={focused || undefined} className={`rounded-xl border p-3 text-sm ${focused ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/30' : 'border-zinc-200 dark:border-zinc-800'}`}>
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 pt-1">
          {c.state === 'resolved' ? <CheckCircle2 className="size-4 text-emerald-600" aria-hidden /> : <CircleDot className="size-4 text-amber-600" aria-hidden />}
          <span className="font-medium">{c.deleted ? t('fileComments.deletedBy') : nameOr(names, c.authorId)}</span>
          <span className="text-xs text-zinc-500">{formatWhen(c.createdAt)}</span>
          <span data-comment-version="" className={`rounded-full px-2 text-xs ${older ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' : 'bg-zinc-100 dark:bg-zinc-800'}`}>
            {older ? t('fileComments.olderVersion', { n: c.versionNumber }) : t('fileComments.version', { n: c.versionNumber })}
          </span>
          {markNo === undefined && c.anchor?.t !== undefined && (
            <button
              type="button"
              data-comment-time={c.anchor.t}
              onClick={() => {
                media.seek(file.id, c.anchor!.t!);
                marks.set({ active: c.id, from: 'list' });
              }}
              className="inline-flex min-h-8 items-center gap-1 rounded-full bg-amber-100 px-2 text-xs text-amber-900 tabular-nums hover:bg-amber-200 dark:bg-amber-900/40 dark:text-amber-100"
              aria-label={t('marks.showTime', { time: clock(c.anchor.t) })}
            >
              <Clock className="size-3" aria-hidden />
              {clock(c.anchor.t)}
            </button>
          )}
          {markNo !== undefined && c.anchor && (
            <button
              type="button"
              data-comment-mark={markNo}
              onClick={() => {
                if (c.anchor!.t !== undefined) media.seek(file.id, c.anchor!.t);
                marks.set({ active: c.id, from: 'list' });
              }}
              className="inline-flex min-h-8 items-center gap-1 rounded-full bg-amber-100 px-2 text-xs text-amber-900 hover:bg-amber-200 dark:bg-amber-900/40 dark:text-amber-100"
              aria-label={c.anchor.page ? t('marks.showPage', { n: markNo, page: c.anchor.page }) : t('marks.show', { n: markNo })}
            >
              <MapPin className="size-3" aria-hidden />
              {c.anchor.page ? t('marks.badgePage', { n: markNo, page: c.anchor.page }) : t('marks.badge', { n: markNo })}
              {c.anchor.t !== undefined && <span className="tabular-nums"> · {clock(c.anchor.t)}</span>}
            </button>
          )}
          {c.state === 'resolved' && c.resolvedBy && <span className="text-xs text-zinc-500">{t('fileComments.resolvedBy', { name: nameOr(names, c.resolvedBy) })}</span>}
        </div>
        {!c.deleted && !pending && <CommentMenu comment={c} file={file} me={me} onTask={() => onTask()} />}
      </div>
      <p ref={bodyRef} className={`mt-1 whitespace-pre-wrap break-words ${c.deleted ? 'text-zinc-500 italic' : ''}`}>{c.deleted ? t('fileComments.deleted') : c.body}</p>
      {!c.deleted && !c.task && rights.edit && !file.deletedAt && <SelectionTaskButton text={selected} onTask={onTask} />}
      {c.editedAt && !c.deleted && <p className="text-xs text-zinc-500">{t('fileComments.edited')}</p>}
      {c.task && (
        <button type="button" onClick={() => onOpenTask?.(c.task!.id)} className="mt-1 inline-flex min-h-11 items-center gap-1 text-[var(--color-accent-text)] hover:underline">
          <ListTodo className="size-4" aria-hidden /> {t(c.task.done ? 'fileComments.taskDone' : 'fileComments.task', { title: c.task.title })}
        </button>
      )}
      {replies.length > 0 && (
        <ul className="mt-2 space-y-2 border-l-2 border-zinc-200 pl-3 dark:border-zinc-800">
          {replies.map((r) => (
            <li key={r.id} data-file-comment={r.id}>
              <div className="flex items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 pt-1">
                  <span className="font-medium">{nameOr(names, r.authorId)}</span>
                  <span className="text-xs text-zinc-500">{formatWhen(r.createdAt)}</span>
                </div>
                {r.version > 0 && <CommentMenu comment={r} file={file} me={me} />}
              </div>
              <p className="whitespace-pre-wrap break-words">{r.body}</p>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex flex-wrap gap-1">
        {rights.comment && !c.deleted && !pending && !file.deletedAt && (
          <Button variant="ghost" onClick={() => setReplying((x) => !x)} aria-expanded={replying}>
            <Reply className="size-4" aria-hidden /> {t('fileComments.reply')}
          </Button>
        )}
        {mayResolve && !pending && (
          <Button variant="ghost" onClick={() => patchFileComment(file.projectId, c, me, { state: c.state === 'open' ? 'resolved' : 'open' })}>
            {c.state === 'open' ? <CheckCircle2 className="size-4" aria-hidden /> : <CircleDot className="size-4" aria-hidden />}
            {c.state === 'open' ? t('fileComments.resolve') : t('fileComments.reopen')}
          </Button>
        )}
      </div>
      {replying && (
        <form
          className="mt-2 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            sendReply();
          }}
        >
          <textarea
            autoFocus
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), sendReply());
              if (e.key === 'Escape') (e.stopPropagation(), setReplying(false));
            }}
            rows={2}
            maxLength={10_000}
            aria-label={t('fileComments.replyLabel', { name: c.deleted ? t('fileComments.deletedBy') : nameOr(names, c.authorId) })}
            className={AREA}
          />
          <Button type="submit" disabled={!reply.trim()}>
            {t('fileComments.sendReply')}
          </Button>
        </form>
      )}
    </li>
  );
}

function CommentMenu({ comment: c, file, me, onTask }: { comment: FileCommentDto; file: FileDto; me: string; onTask?: () => void }) {
  const rights = useRights();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(c.body);
  const own = c.authorId === me;
  const mayTask = !!onTask && !c.task && rights.edit && !file.deletedAt;
  const mayUnassign = !!onTask && !!c.task && rights.edit && !file.deletedAt;
  const mayRemove = !rights.guest && (own || rights.lead);
  if (!own && !mayTask && !mayUnassign && !mayRemove) return null;
  return (
    <>
      <Menu label={t('fileComments.menu')} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
        {() => (
          <>
            {mayTask && <MenuItem onSelect={() => setTimeout(onTask!, 0)}>{t('fileComments.toTask')}</MenuItem>}
            {mayUnassign && <MenuItem onSelect={() => assignFileCommentTask(file.projectId, c, null)}>{t('fileComments.unassign')}</MenuItem>}
            {own && <MenuItem onSelect={() => setTimeout(() => (setBody(c.body), setEditing(true)), 0)}>{t('fileComments.edit')}</MenuItem>}
            {mayRemove && (
              <>
                <MenuSeparator />
                <MenuItem danger onSelect={() => removeFileComment(file.projectId, c)}>
                  {t('fileComments.remove')}
                </MenuItem>
              </>
            )}
          </>
        )}
      </Menu>
      {editing && (
        <Sheet open onClose={() => setEditing(false)} title={t('fileComments.edit')}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (body.trim() && body.trim() !== c.body) patchFileComment(file.projectId, c, me, { body: body.trim() });
              setEditing(false);
            }}
          >
            <textarea autoFocus value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={10_000} aria-label={t('fileComments.edit')} className={AREA} />
            <Button type="submit" variant="primary" disabled={!body.trim()}>
              {t('common.save')}
            </Button>
          </form>
        </Sheet>
      )}
    </>
  );
}

/** „Als Aufgabe“: Titel aus der ersten Zeile, Liste wählbar; die Datei wird verknüpft, die Rückmeldung zeigt auf die Aufgabe */
/** Bekannte Angaben einer Aufgabe aus dem Zwischenspeicher (Zuständige für die Auswahl) – ohne eigene Abfrage */
function findCachedTask(projectId: string, id: string): TaskDto | undefined {
  const one = queryClient.getQueryData<TaskDto>(keys.task(projectId, id));
  if (one) return one;
  for (const [, d] of queryClient.getQueriesData<{ items?: unknown; tasks?: unknown }>({ queryKey: ['p', projectId] })) {
    const arr = (Array.isArray(d?.items) ? d.items : Array.isArray(d?.tasks) ? d.tasks : null) as TaskDto[] | null;
    const hit = arr?.find((x) => x?.id === id && Array.isArray(x.assigneeIds));
    if (hit) return hit;
  }
  return undefined;
}

function ToTask({ file, comment, quote, onClose }: { file: FileDto; comment: FileCommentDto; quote?: string; onClose: () => void }) {
  const snap = useProjectSnapshot(file.projectId).data;
  const lists = snap?.lists ?? [];
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [title, setTitle] = useState(() => suggestFrom(quote ?? comment.body));
  const [reply, setReply] = useState<boolean | null>(null);
  const defaults = useReplyDefault(file.projectId);
  const [listId, setListId] = useState(lists[0]?.id ?? '');
  const [q, setQ] = useState('');
  const found = useSearch(q, file.projectId);
  // F02: bereits mit der Datei verbundene Aufgaben zuerst anbieten
  const linked = useLinkedItems(file.projectId, { kind: 'file', id: file.id }, snap?.project.tools ?? []).items.filter((x) => x.kind === 'task');
  const candidates: { id: string; title: string; key: string; done: boolean; linked: boolean }[] =
    q.trim().length >= 2
      ? (found.data?.tasks ?? []).filter((x) => x.projectId === file.projectId).map((x) => ({ id: x.id, title: x.title, key: x.key, done: x.completed, linked: linked.some((l) => l.id === x.id) }))
      : linked.map((x) => ({ id: x.id, title: x.title, key: x.number && snap ? `${snap.project.key}-${x.number}` : '', done: x.done, linked: true }));
  const names = new Map((snap?.members ?? []).map((m) => [m.userId, m.name]));
  const assigneesOf = (id: string) => (findCachedTask(file.projectId, id)?.assigneeIds ?? []).map((u) => nameOr(names, u));
  return (
    <Sheet open onClose={onClose} title={t('fileComments.toTask')}>
      <div className="space-y-3">
        <QuoteBlock text={quote ?? comment.body.slice(0, 2000)} label={t('fileComments.source', { name: file.name, n: comment.versionNumber })} />
        <div role="radiogroup" aria-label={t('fileComments.taskMode')} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(['new', 'existing'] as const).map((m) => (
            <label key={m} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm ${mode === m ? 'border-[var(--color-accent)] font-medium' : 'border-zinc-300 dark:border-zinc-700'}`}>
              <input type="radio" name="taskMode" checked={mode === m} onChange={() => setMode(m)} className="size-4" />
              {t(m === 'new' ? 'fileComments.modeNew' : 'fileComments.modeExisting')}
            </label>
          ))}
        </div>
        {mode === 'new' ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!title.trim()) return;
              fileCommentToTask(file.projectId, comment, title.trim(), lists.length > 1 ? listId : undefined, { ...(quote ? { quote } : {}), reply: replyValue(reply, defaults.data) });
              onClose();
            }}
          >
            <label className="block text-sm font-medium">
              {t('talk.taskTitle')}
              <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} className="mt-1" />
            </label>
            {lists.length > 1 && (
              <label className="block text-sm font-medium">
                {t('talk.taskList')}
                <Select value={listId} onChange={(e) => setListId(e.target.value)} className="mt-1 w-full">
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <ReplyToggle projectId={file.projectId} value={reply} onChange={setReply} where="file" />
            <p className="text-xs text-zinc-500">{t('fileComments.taskHint', { name: file.name })}</p>
            <Button type="submit" variant="primary" disabled={!title.trim()}>
              {t('talk.taskCreate')}
            </Button>
          </form>
        ) : (
          <div className="space-y-2" data-assign-existing="">
            <label className="block text-sm font-medium">
              {t('fileComments.searchTask')}
              <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('fileComments.searchPlaceholder')} className="mt-1" />
            </label>
            {q.trim().length < 2 && linked.length > 0 && <p className="text-xs text-zinc-500">{t('fileComments.linkedFirst')}</p>}
            {q.trim().length >= 2 && !found.isPending && !candidates.length && <p className="text-sm text-zinc-500">{t('fileComments.noTask')}</p>}
            <ul className="space-y-1">
              {candidates.slice(0, 12).map((x) => {
                const people = assigneesOf(x.id);
                return (
                  <li key={x.id}>
                    <button
                      type="button"
                      onClick={() => {
                        assignFileCommentTask(file.projectId, comment, { id: x.id, title: x.title, done: x.done });
                        onClose();
                      }}
                      className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-left text-sm hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                    >
                      {x.key && <span className="shrink-0 font-mono text-xs text-zinc-500">{x.key}</span>}
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate ${x.done ? 'text-zinc-500 line-through' : ''}`}>{x.title}</span>
                        <span className="block truncate text-xs text-zinc-500">
                          {[x.done ? t('link.stateDone') : t('fileComments.taskOpen'), ...(people.length ? [people.join(', ')] : []), ...(x.linked ? [t('fileComments.alreadyLinked')] : [])].join(' · ')}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-zinc-500">{t('fileComments.assignHint')}</p>
          </div>
        )}
      </div>
    </Sheet>
  );
}
