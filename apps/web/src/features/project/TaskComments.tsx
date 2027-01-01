import { AgentMarkdown } from './AgentMarkdown.js';
import { KI_MEMBER, waitingForKiIn } from '../ai/kiMention.js';
import '../../i18n/deLazy.js';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { LinkedHere } from './Linked.js';
import { Quote, MessageSquare, FlaskConical, Lightbulb, Gavel, TrendingUp, NotebookPen, SmilePlus, ListTodo, Sparkles, Trash2 } from 'lucide-react';
import { AnswerBody } from '../ai/AnswerBody.js';
import { AiSuggestions } from '../ai/AiSuggestions.js';
import { commentTarget } from '../ai/applyAction.js';
import { resultHref } from '../search/resultLinks.js';
import { COMMENT_KINDS, TEST_STATUSES, type CommentFilter, type CommentDto, type ProjectMemberDto } from '@werft/contracts';
import { REACTIONS } from '@werft/domain';
import { formatWhen, t, type MessageKey, locale } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { applyCommentOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { useComments, useMe, useProjectSnapshot } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { nameOr } from '../../platform/names.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Popover } from '../../ui/Popover.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { deleteComment, toggleReaction } from './commentActions.js';
import { Avatar } from './Pickers.js';
import { RichText } from './Collab.js';
import { FormattedText } from './FormattedText.js';
import { captureJournal } from '../journal/captureState.js';
import { QuoteDetails } from './QuoteDetails.js';
import { emptyProtocol, commentJournalKind, quoteSearchText } from './commentProtocol.js';
const CommentEditor = lazy(() => import('./CommentEditor.js'));
const CommentTaskSheet = lazy(() => import('./CommentTaskSheet.js'));
import { SelectionTaskButton, useSelectionIn } from './fromComment.js';
type Ctx = { completionVersion?: number | null; projectId: string; taskId: string; taskTitle?: string; members: ProjectMemberDto[]; isLead: boolean; isSubtask?: boolean };
const memberNames = (members: ProjectMemberDto[]) => new Map(members.map(m => [m.userId, m.name]));
/** ADR 0324: a question to „@KI“ without answer yet (younger than three minutes) */
export const waitingForKi = (comments: CommentDto[], now = Date.now()) => waitingForKiIn(comments, now);

export default function Comments({ completionVersion, projectId, taskId, taskTitle, members, isLead, isSubtask }: Ctx) {
  const rights = useRights();
  const hash = useLocation({ select: l => l.hash });
  const navigate = useNavigate();
  const focusId = /^kommentar-([0-9a-f-]{36})$/.exec(hash)?.[1];
  const snapshot = useProjectSnapshot(projectId);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [kind, setKind] = useState(''); const [status, setStatus] = useState(''); const [author, setAuthor] = useState('');
  useEffect(() => { const timer = setTimeout(() => setDebounced(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  const filters = focusId ? { commentId: focusId } : { search: debounced, kind: kind || undefined, status: status || undefined, author: author || undefined } as CommentFilter;
  const q = useComments(projectId, taskId, filters);
  const pending = useOutboxEntries(outbox, projectId);
  const completing = pending.some(e => e.kind === 'comment.complete' && e.url === `/api/tasks/${taskId}/comments/complete`);
  const me = useMe().data?.user.id ?? '';
  const [editing, setEditing] = useState<string | null>(null);
  const [taskFor, setTaskFor] = useState<{ c: CommentDto; quote?: string } | null>(null);
  // Pages[0] = newest; displayed old → new
  const server = useMemo(() => (q.data ? [...q.data.pages].reverse().flatMap((p) => p.items) : []), [q.data]);
  const comments = applyCommentOverlays(server, pending, taskId).filter(c => {
    if (focusId) return c.id === focusId;
    const p = c.protocol ?? emptyProtocol;
    return (!kind || p.kind === kind) && (!status || (p.kind === 'test' && p.status === status)) && (!author || c.authorId === author) && (!debounced || [c.body, p.expectation, p.result, quoteSearchText(p.quote)].join(' ').toLocaleLowerCase().includes(debounced.toLocaleLowerCase()));
  });
  // Keep the controls reachable during filtering, even when the result set shrinks.
  const compact = !q.hasNextPage && comments.length <= 5 && !(search || debounced || kind || status || author);
  const names = memberNames(members);
  // ADR 0324: „@KI“ – shown as a name in comments; offered in the editor for people who may ask it
  const kiOn = !!useMe().data?.assistantComments;
  const shown = useMemo(() => [...members, KI_MEMBER], [members]);
  const refetch = q.refetch;
  const waiting = waitingForKi(server);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refetch(), 4000);
    return () => clearInterval(timer);
  }, [waiting, refetch]);

  return (
    <section aria-label={t('comment.title')} className="space-y-3">
      {taskFor && snapshot.data && <Suspense fallback={null}><CommentTaskSheet snapshot={snapshot.data} comment={taskFor.c} quote={taskFor.quote} authorName={nameOr(names, taskFor.c.authorId)} taskTitle={taskTitle ?? ''} canSubtask={!isSubtask} onClose={() => setTaskFor(null)} /></Suspense>}
      <h3 className="text-sm font-semibold">{t('protocol.title')}</h3>
      {focusId ? <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 dark:border-teal-800 dark:bg-teal-950"><p className="text-sm font-medium">{t('reference.focus')}</p><Button variant="ghost" onClick={() => { setSearch(''); setDebounced(''); setKind(''); setStatus(''); setAuthor(''); void navigate({ to: '.', hash: '', search: (prev: Record<string, unknown>) => prev } as never); }}>{t('reference.showAll')}</Button></div> : <>
        {compact && <button type="button" className="min-h-11 text-sm font-medium underline underline-offset-4 sm:hidden"
          aria-expanded={filtersExpanded} onClick={() => setFiltersExpanded(open => !open)}>
          {t('protocol.searchAndFilter')}
        </button>}
        <div className={`space-y-3 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-950 ${compact && !filtersExpanded ? 'hidden sm:block' : ''}`}>
        <Input type="search" aria-label={t('protocol.search')} placeholder={t('protocol.search')} value={search} maxLength={200} onChange={e => setSearch(e.target.value)} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('protocol.kind')}><Select aria-label={t('protocol.kind')} className="w-full" value={kind} onChange={e => { setKind(e.target.value); if (e.target.value && e.target.value !== 'test') setStatus(''); }}><option value="">{t('protocol.allKinds')}</option>{COMMENT_KINDS.map(k => <option key={k} value={k}>{t(('protocol.kind.' + k) as MessageKey)}</option>)}</Select></Field>
          <Field label={t('protocol.author')}><Select aria-label={t('protocol.author')} className="w-full" value={author} onChange={e => setAuthor(e.target.value)}><option value="">{t('protocol.allAuthors')}</option>{members.map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}</Select></Field>
          {(!kind || kind === 'test') && <Field label={t('protocol.status')}><Select aria-label={t('protocol.status')} className="w-full" value={status} onChange={e => setStatus(e.target.value)}><option value="">{t('protocol.allStatuses')}</option>{TEST_STATUSES.map(k => <option key={k} value={k}>{t(('protocol.status.' + k) as MessageKey)}</option>)}</Select></Field>}
        </div>
        {(search || kind || status || author) && <div><p className="text-xs text-zinc-500">{t('protocol.filtered')}</p><Button variant="ghost" onClick={() => { setSearch(''); setDebounced(''); setKind(''); setStatus(''); setAuthor(''); }}>{t('protocol.reset')}</Button></div>}
      </div></>}
      {q.isPending && <p role="status">{t('common.loading')}</p>}
      {q.isError && <Button onClick={() => void q.refetch()}>{t('common.retry')}</Button>}
      {!q.isPending && !q.isError && !comments.length && <p className="rounded-xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-500">{t(focusId ? 'reference.unavailable' : search || kind || status || author ? 'protocol.noResults' : 'protocol.empty')}</p>}
      {q.hasNextPage && (
        <Button variant="ghost" onClick={() => void q.fetchNextPage()} busy={q.isFetchingNextPage}>
          {t('comment.older')}
        </Button>
      )}
      <ol className="space-y-3">
        {comments.map((c) => c.bot ? (
          <BotComment key={c.id} c={c} members={shown} names={names} askedBy={nameOr(names, c.askedBy ?? null)} canDelete={(c.askedBy === me || isLead) && rights.remove} canApply={rights.edit && !rights.guest} />
        ) : (
          <CommentItem
            key={c.id}
            focused={!!focusId}
            c={c}
            taskTitle={taskTitle}
            canJournal={rights.edit && !rights.guest && !!snapshot.data?.project.tools.includes('journal')}
            canTask={rights.edit && !rights.guest}
            onTask={(quote) => setTaskFor({ c, quote })}
            name={nameOr(names, c.authorId)}
            names={names}
            members={shown}
            me={me}
            canDelete={(c.authorId === me || isLead) && rights.remove}
            editing={editing === c.id}
            onEdit={(on) => setEditing(on ? c.id : null)}
          />
        ))}
      </ol>
      {!focusId && waitingForKi(server) && <p className="flex items-center gap-2 text-sm text-zinc-500" aria-live="polite" data-ki-thinking=""><Sparkles className="size-4 animate-pulse text-violet-600 motion-reduce:animate-none" aria-hidden />{t('assistant.commentThinking')}</p>}
      {completing && <p role="status" className="text-sm">{t('comment.completing')}</p>}
      {!focusId && rights.comment && <Suspense fallback={<p>{t('common.loading')}</p>}><CommentEditor completionVersion={completing ? null : completionVersion ?? null} projectId={projectId} taskId={taskId} members={kiOn ? shown : members} me={me} /></Suspense>}
    </section>
  );
}

function CommentItem(p: {
  c: CommentDto;
  taskTitle?: string;
  canJournal: boolean;
  canTask: boolean;
  onTask: (quote?: string) => void;
  focused?: boolean;
  name: string;
  names: Map<string, string>;
  members: ProjectMemberDto[];
  me: string;
  canDelete: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
}) {
  const { c } = p;
  const pending = c.id.startsWith('tmp-');
  const protocol = c.protocol ?? emptyProtocol;
  const icons = { quote: Quote, comment: MessageSquare, test: FlaskConical, insight: Lightbulb, decision: Gavel, update: TrendingUp };
  const Icon = icons[protocol.kind];
  const colors = { quote: 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200', comment: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200', test: 'bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200', insight: 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200', decision: 'bg-violet-50 text-violet-800 dark:bg-violet-950 dark:text-violet-200', update: 'bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-200' };
  const [expanded, setExpanded] = useState(!!p.focused);
  useEffect(() => { if (p.focused) setExpanded(true); }, [p.focused]);
  const long = c.body.length + protocol.expectation.length + protocol.result.length + (protocol.quote?.note.length ?? 0) > 1400;
  const capture = () => captureJournal({ projectId: c.projectId, kind: 'comment', id: c.id, title: p.taskTitle ?? t(('protocol.kind.' + protocol.kind) as MessageKey), areaId: null, draftId: c.id, entryKind: commentJournalKind(protocol.kind),
    body: [t(('protocol.kind.' + protocol.kind) as MessageKey) + ' · ' + p.name + ' · ' + new Date(c.createdAt).toLocaleString(locale), c.body, protocol.quote && [protocol.quote.name && t('quote.source') + ': ' + protocol.quote.name, protocol.quote.occurredOn, protocol.quote.origin, protocol.quote.note && t('quote.note') + '\n' + protocol.quote.note].filter(Boolean).join('\n'), protocol.expectation && t('protocol.expectation') + '\n' + protocol.expectation, protocol.result && t('protocol.result') + '\n' + protocol.result, protocol.kind === 'test' && t('protocol.status') + ': ' + t(('protocol.status.' + protocol.status) as MessageKey)].filter(Boolean).join('\n\n') });
  const [picker, setPicker] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const selected = useSelectionIn(bodyRef);
  return (
    <li data-comment-id={c.id} data-protocol-kind={protocol.kind} className={`rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-950 ${pending ? 'opacity-60' : ''}`} aria-label={`${p.name}, ${formatWhen(c.createdAt)}`}>
      <div className="mb-3 flex flex-wrap items-center gap-2"><span className={'inline-flex items-center gap-2 rounded-md px-2 py-1 text-xs font-medium ' + colors[protocol.kind]}><Icon className="size-4" aria-hidden />{t(('protocol.kind.' + protocol.kind) as MessageKey)}</span>{protocol.kind === 'test' && <span className="rounded-md border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-700">{t(('protocol.status.' + protocol.status) as MessageKey)}</span>}</div>
      <div className="flex items-center gap-2 mb-3"><Avatar name={p.name} image={p.members.find(m => m.userId === c.authorId)?.image} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="text-sm font-medium">{p.name}</span>
          <span className="text-xs text-zinc-500">
            {pending ? t('comment.pending') : formatWhen(c.createdAt)}
            {c.editedAt && ` · ${t('comment.edited')}`}
          </span>
          <span className="flex-1" />
          {!pending && (c.authorId === p.me || p.canDelete) && (
            <Menu small label={t('comment.menu', { name: p.name })} trigger={<span aria-hidden className="text-zinc-400">⋯</span>}>
              {c.authorId === p.me && <MenuItem onSelect={() => p.onEdit(true)}>{t('comment.edit')}</MenuItem>}
              {p.canDelete && (
                <MenuItem danger onSelect={() => deleteComment(c)}>
                  {t('comment.delete')}
                </MenuItem>
              )}
            </Menu>
          )}
        </div>
      </div></div>
      <div>
        {p.editing ? (
          <Suspense fallback={<p>{t('common.loading')}</p>}><CommentEditor projectId={c.projectId} taskId={c.taskId} members={p.members} me={p.me} comment={c} onDone={() => p.onEdit(false)} /></Suspense>
        ) : (
          <div ref={bodyRef} className="space-y-4 text-sm">
            {long && !expanded ? <p className="text-zinc-600 dark:text-zinc-300"><RichText body={c.body.slice(0, 240) + ' …'} members={p.members} /></p> : <>
              <div className={protocol.kind === 'quote' ? 'border-l-4 border-indigo-300 bg-indigo-50/40 p-4 dark:border-indigo-700 dark:bg-indigo-950/20' : undefined}>{protocol.kind === 'quote' && <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">{t('quote.original')}</h4>}{protocol.kind === 'test' && <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{t('protocol.steps')}</h4>}{c.bodyDoc ? <FormattedText doc={c.bodyDoc} members={p.members} /> : <RichText body={c.body} members={p.members} />}</div>
              {protocol.kind === 'quote' && protocol.quote && <QuoteDetails quote={protocol.quote} projectId={c.projectId} taskId={c.taskId} members={p.members} />}
              {protocol.kind === 'test' && (protocol.expectation || protocol.result) && <div className="space-y-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-900">{protocol.expectation && <div><h4 className="mb-2 text-xs font-semibold text-zinc-500">{t('protocol.expectation')}</h4>{protocol.expectationDoc ? <FormattedText doc={protocol.expectationDoc} members={p.members} /> : <RichText body={protocol.expectation} members={p.members} />}</div>}{protocol.result && <div className={protocol.expectation ? 'border-t border-zinc-200 pt-4 dark:border-zinc-700' : ''}><h4 className="mb-2 text-xs font-semibold text-zinc-500">{t('protocol.result')}</h4>{protocol.resultDoc ? <FormattedText doc={protocol.resultDoc} members={p.members} /> : <RichText body={protocol.result} members={p.members} />}</div>}</div>}
            </>}
            {long && <Button variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'protocol.less' : 'protocol.more')}</Button>}
          </div>
        )}
        {p.canTask && !pending && !p.editing && <SelectionTaskButton text={selected} onTask={p.onTask} />}
        {!pending && <CommentReferences projectId={c.projectId} id={c.id} />}
        {!pending && (
          <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-zinc-100 pt-2 dark:border-zinc-800">
            {p.canJournal && <Button variant="ghost" onClick={capture}><NotebookPen className="size-4" aria-hidden />{t('protocol.journal')}</Button>}
            {p.canTask && <Button variant="ghost" onClick={() => p.onTask()} data-comment-task=""><ListTodo className="size-4" aria-hidden />{t('ctask.action')}</Button>}
            {c.reactions.map((r) => {
              const mine = r.userIds.includes(p.me);
              return (
                <button
                  key={r.emoji}
                  type="button"
                  aria-pressed={mine}
                  title={t('comment.reaction', { emoji: r.emoji, names: r.userIds.map((u) => p.names.get(u) ?? '?').join(', ') })}
                  onClick={() => toggleReaction(c, r.emoji, p.me)}
                  className={`flex min-h-8 items-center gap-1 rounded-full border px-2 text-xs ${mine ? 'border-[var(--color-accent)] bg-orange-50 dark:bg-orange-950' : 'border-zinc-200 dark:border-zinc-700'}`}
                >
                  <span>{r.emoji}</span>
                  <span>{r.userIds.length}</span>
                </button>
              );
            })}
            <Popover
              open={picker}
              onOpenChange={setPicker}
              label={t('comment.react')}
              anchor={
                <button type="button" onClick={() => setPicker(true)} aria-label={t('comment.react')} className="grid size-8 place-items-center rounded-full text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <SmilePlus className="size-4" aria-hidden />
                </button>
              }
            >
              <div className="flex justify-between">
                {REACTIONS.map((e) => (
                  <button
                    key={e}
                    type="button"
                    className="grid size-10 place-items-center rounded-lg text-xl hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    onClick={() => {
                      setPicker(false);
                      toggleReaction(c, e, p.me);
                    }}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </Popover>
          </div>
        )}
      </div>
    </li>
  );
}

/** Only visible cards load their references; long logs do not trigger a request for an older entry. */
function CommentReferences({ projectId, id }: { projectId: string; id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(x => x.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: '200px' });
    observer.observe(el); return () => observer.disconnect();
  }, []);
  return <div ref={ref} className="mt-4" data-comment-references="">{visible && <LinkedHere projectId={projectId} self={{ kind: 'comment', id }} />}</div>;
}

/** ADR 0324: answer of the AI assistant to „@KI“ – marked as AI, with sources every reader of the task may open */
function BotComment({ c, members, names, askedBy, canDelete, canApply }: { c: CommentDto; members: ProjectMemberDto[]; names: Map<string, string>; askedBy: string; canDelete: boolean; canApply: boolean }) {
  const sender = c.agentName ? c.agentName + ' · ' + t('agents.ai') : t('assistant.botName');
  const navigate = useNavigate();
  return (
    <li data-comment-id={c.id} data-ki-answer="" className="rounded-xl border border-violet-200 bg-gradient-to-br from-violet-50/70 to-white p-4 dark:border-violet-900/70 dark:from-violet-950/40 dark:to-zinc-950" aria-label={`${sender}, ${formatWhen(c.createdAt)}`}>
      <div className="mb-3 flex items-center gap-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-sm" aria-hidden><Sparkles className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium">{sender}</span>
            <span className="text-xs text-zinc-500">{t('assistant.askedBy', { name: askedBy })} · {formatWhen(c.createdAt)}</span>
          </div>
          <p className="text-[11px] text-zinc-500">{t('assistant.commentNote')}</p>
        </div>
        {canDelete && <Button variant="ghost" className="px-2" aria-label={t('comment.delete')} title={t('comment.delete')} onClick={() => deleteComment(c)}><Trash2 className="size-4" /></Button>}
      </div>
      {c.agentName ? <AgentMarkdown body={c.body.slice(c.body.indexOf('\n') + 1)} /> : <div className="text-sm"><AnswerBody text={c.body.replace(/<@([^>]{1,100})>/g, (_, id: string) => `@${members.find(m => m.userId === id)?.name ?? '?'}`)} sources={c.sources ?? []} onOpen={(src) => void navigate({ href: resultHref(src.hit) })} /></div>}
      <AiSuggestions actions={c.actions} target={commentTarget(c)} canApply={canApply} names={names} />
    </li>
  );
}
