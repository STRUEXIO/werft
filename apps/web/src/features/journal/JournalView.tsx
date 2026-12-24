import { ContentAreaDrag, useContentDrag } from '../areas/ContentAreaDrag.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import { useBusinessAreaItems } from '../areas/businessAreaActions.js';
import { ContentGroup } from '../../ui/ContentGroup.js';
import { JournalInsights } from './JournalInsights.js';
import { EmptyArt } from '../../ui/Tool.js';
import { useLively } from '../../platform/display.js';
import { usePaletteActions } from '../palette/CommandPalette.js';
import '../../i18n/deLazy.js';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { NotebookPen, Plus, Archive, RotateCcw, Pencil, ArrowRight, Paperclip, Search, Lock, Link2 } from 'lucide-react';
import { JOURNAL_KINDS, JOURNAL_ORIGINS } from '@werft/contracts';
import type { AreaDto, JournalEntryDto, JournalKind, LinkKind, ProjectSnapshotDto } from '@werft/contracts';
import { api, ApiError, newUuid } from '../../platform/api.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { outbox } from '../../platform/sync.js';
import { drafts, useDraftText } from '../../platform/drafts.js';
import { useRights } from '../../platform/rights.js';
import { nameOr } from '../../platform/names.js';
import { t, formatDue, formatWhen, today, type MessageKey, locale } from '../../i18n/index.js';
import { Button, Input, Field, Select } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, Loading, CardsSkeleton } from '../../ui/Skeleton.js';
import { Avatar } from '../project/Pickers.js';
import { Linked } from '../project/Linked.js';
import { TalkBody, TalkComposer, TalkFiles } from '../talk/TalkComposer.js';
import { existingTalkDraft, talkPayload } from '../talk/talkDrafts.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { JournalLinks, JournalOrigin } from './JournalLinks.js';
import { JournalExport } from './JournalExport.js';
import { JournalComments } from './JournalComments.js';
import type { JournalSource } from './captureState.js';
import { journalKey } from './journalActions.js';
import { saveJournal, archiveJournal } from './journalMutations.js';
import { useJournal } from './journalQueries.js';
import { kindColors, kindIcons } from './kinds.js';
import { AiAvatar, AiJournalButton, AiJournalMark } from './AiJournal.js';
// ADR 0214: Teilen-Dialog (mit Empfängervorschau) erst beim Öffnen laden
const JournalShare = lazy(() => import('./JournalShare.js').then((m) => ({ default: m.JournalShare })));
const InternalMark = () => <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200" title={t('journal.internalHint')}><Lock className="size-3" aria-hidden />{t('journal.internal')}</span>;

const kinds = JOURNAL_KINDS;
const icons = kindIcons;
const colors = kindColors;
/** ADR 0216: Herkunftsfilter auch für noch nicht bestätigte (vorgemerkte) Einträge */
const ORIGIN_KINDS: Record<string, string[]> = { task: ['task'], comment: ['comment'], page: ['page'], topic: ['topic'], file: ['file', 'folder'], event: ['event'], decision: ['decision', 'approval'] };
const originMatches = (x: JournalEntryDto, o: string) => { const src = x.links?.find(l => l.relation === 'origin'); return o === 'none' ? !src : !!src && (ORIGIN_KINDS[o] ?? []).includes(src.kind); };
export const kindLabel = (kind: JournalKind) => t(`journal.kind.${kind}` as MessageKey);
type Props = { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter: AreaFilter; meId: string; entryId?: string; create?: boolean; source?: string };

export function JournalView(p: Props) {
  const { project, members } = p.snapshot;
  const rights = useRights(), navigate = useNavigate();
  const lively = useLively();
  const [exporting, setExporting] = useState(false), [from, setFrom] = useState(''), [until, setUntil] = useState(''), [author, setAuthor] = useState('');
  const [archived, setArchived] = useState(false), [search, setSearch] = useState(''), [kind, setKind] = useState(''), [origin, setOrigin] = useState(''), [visibility, setVisibility] = useState(''), [sharing, setSharing] = useState(false);
  const [edit, setEdit] = useState<JournalEntryDto | 'new' | null>(p.create ? 'new' : null);
  useEffect(() => { if (p.create) setEdit('new'); }, [p.create, p.source]);
  usePaletteActions('journal', rights.edit && !rights.guest ? [{ id: 'journal-new', label: t('journal.new'), keywords: 'journal protokoll update', icon: <NotebookPen className="size-4" />, run: () => setEdit('new') }] : []);
  const q = useJournal(project.id, archived, true, { area: p.areaFilter, kind, q: search, from, until, author, ...(origin ? { origin } : {}), ...(visibility ? { internal: visibility } : {}) });
  const detail = useQuery({ queryKey: [...journalKey(project.id), 'entry', p.entryId], queryFn: () => api.get<JournalEntryDto>(`/api/journal/${p.entryId}`), enabled: !!p.entryId });
  const projected = useBusinessAreaItems(project.id,'journal',q.items);
  const movedDetail = useBusinessAreaItems(project.id,'journal',detail.data ? [detail.data] : []);
  const selected = projected.find(x => x.id === p.entryId) ?? movedDetail[0];
  const match = areaMatcher(p.areas, p.areaFilter);
  const items = projected.filter(x => match(x.areaId) && (!from || x.occurredOn >= from) && (!until || x.occurredOn <= until) && (!author || x.authorId === author) && (!kind || x.kind === kind) && (!visibility || x.internal === (visibility === '1')) && (!origin || originMatches(x, origin)) && (!search || `${x.title} ${x.body}`.toLocaleLowerCase(locale).includes(search.toLocaleLowerCase(locale))));
  const names = new Map(members.map(m => [m.userId, m.name]));
  const canEdit = (x: JournalEntryDto) => rights.edit && !rights.guest && (rights.lead || x.authorId === p.meId);
  const close = () => void navigate({ to: '/p/$projectId/journal', params: { projectId: project.id } });
  const open = (id: string) => void navigate({ to: '/p/$projectId/journal', params: { projectId: project.id }, search: { eintrag: id } });
  return <ContentAreaDrag><div className="mx-auto max-w-5xl space-y-6" data-journal="">
    <header className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-6 dark:border-zinc-700 dark:bg-zinc-900">
      <div className="flex flex-wrap items-start justify-between gap-4"><div className="flex min-w-0 items-start gap-3"><span className="grid size-12 shrink-0 place-items-center rounded-xl text-[var(--color-accent-text)]" style={{ background: 'color-mix(in srgb, var(--color-accent) 12%, transparent)' }}><NotebookPen className="size-6" /></span><div><h1 className="text-xl font-semibold">{t('tools.journal')}</h1><p className="mt-1 max-w-xl text-sm text-zinc-500">{t('journal.intro')}</p></div></div><div className="flex flex-wrap gap-2">{!rights.guest && project.sharing !== 'off' && (project.sharing === 'members' || project.role === 'lead') && <Button onClick={() => setSharing(true)} data-journal-share-open=""><Link2 className="size-4" aria-hidden />{t('journal.share')}</Button>}{rights.lead && <AiJournalButton projectId={project.id} onWritten={() => void q.refetch()} />}{rights.edit && !rights.guest && <Button variant="primary" onClick={() => setEdit('new')}><Plus className="size-4" />{t('journal.new')}</Button>}</div></div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800"><div className="relative min-w-0 flex-1 basis-48"><Search className="absolute left-3 top-3.5 size-4 text-zinc-400" aria-hidden /><Input className="pl-8" aria-label={t('journal.search')} placeholder={t('journal.search')} value={search} onChange={e => setSearch(e.target.value)} /></div><Select aria-label={t('journal.kind')} value={kind} onChange={e => setKind(e.target.value)}><option value="">{t('journal.allKinds')}</option>{kinds.map(k => <option key={k} value={k}>{kindLabel(k)}</option>)}</Select><Select aria-label={t('jorigin.label')} className="min-w-0 max-w-full" value={origin} onChange={e => setOrigin(e.target.value)} data-journal-origin-filter=""><option value="">{t('jorigin.all')}</option>{JOURNAL_ORIGINS.map(o => <option key={o} value={o}>{t(`jorigin.filter.${o}` as MessageKey)}</option>)}</Select>{!rights.guest && <Select aria-label={t('journal.visibility')} value={visibility} onChange={e => setVisibility(e.target.value)}><option value="">{t('journal.visibility.all')}</option><option value="0">{t('journal.visibility.shared')}</option><option value="1">{t('journal.visibility.internal')}</option></Select>}<Button variant={archived ? 'secondary' : 'ghost'} aria-pressed={archived} onClick={() => setArchived(!archived)}><Archive className="size-4" />{t('journal.archive')}</Button></div>
      <div className="mt-3 flex flex-wrap items-end gap-3"><Field label={t('journal.from')}><Input type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label={t('journal.until')}><Input type="date" value={until} onChange={e => setUntil(e.target.value)} /></Field><Field label={t('journal.author')}><Select value={author} onChange={e => setAuthor(e.target.value)}><option value="">{t('journal.allAuthors')}</option>{members.map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}</Select></Field><Button onClick={() => setExporting(true)}>{t('journal.export')}</Button>{(from || until || author || kind || search || visibility || origin) && <Button variant="ghost" onClick={() => { setFrom(''); setUntil(''); setAuthor(''); setKind(''); setSearch(''); setVisibility(''); setOrigin(''); }}>{t('journal.resetFilters')}</Button>}</div>
    </header>
    {/* ADR 0246: activity at a glance – hideable */}
    {!archived && <JournalInsights pid={project.id} area={p.areaFilter} onKind={(k) => setKind(k)} />}
    {sharing && <Suspense fallback={null}><JournalShare project={project} areas={p.areas} onClose={() => setSharing(false)} /></Suspense>}
    {exporting && <JournalExport projectId={project.id} filters={{ area: p.areaFilter, kind, q: search, from, until, author, archived: archived ? '1' : '0' }} onClose={() => setExporting(false)} />}
    {q.isError && <LoadError onRetry={() => void q.refetch()} />}
    {q.isPending && <Loading><CardsSkeleton cards={2} lines={3} /></Loading>}
    {!q.isPending && !items.length && <div className="rounded-2xl border border-dashed border-zinc-300 p-8 text-center dark:border-zinc-700">{lively ? <EmptyArt /> : <NotebookPen className="mx-auto mb-3 size-8 text-zinc-400" />}<h2 className="font-semibold">{search || kind || archived || from || until || author || visibility || origin ? t('journal.noResults') : t('journal.empty')}</h2><p className="mx-auto mt-2 max-w-lg text-sm text-zinc-500">{t('journal.emptyHint')}</p></div>}
    <ol className="space-y-0" aria-label={t('journal.timeline')}>
      {items.map((x, i) => { const Icon = icons[x.kind]; const month = x.occurredOn.slice(0, 7), newMonth = i === 0 || month !== items[i - 1]!.occurredOn.slice(0, 7); const ai = !!x.aiPeriod, author = ai ? t('aiJournal.author') : nameOr(names, x.authorId); return <JournalDragEntry key={x.id} entry={x} enabled={canEdit(x)}>{handle=><>
        {newMonth && <h2 className="mb-4 mt-2 text-sm font-semibold capitalize text-zinc-500">{new Date(`${month}-01T12:00:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' })}</h2>}
        <div className="relative grid grid-cols-[2.75rem_minmax(0,1fr)] gap-3 pb-6 sm:grid-cols-[6rem_2.75rem_minmax(0,1fr)]"><time className="hidden pt-3 text-right text-sm font-medium text-zinc-500 sm:block" dateTime={x.occurredOn}>{formatDue(x.occurredOn)}</time><div className="relative flex justify-center"><span className="absolute bottom-[-1.5rem] top-10 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden /><span className={`relative grid size-11 shrink-0 place-items-center rounded-full border-4 border-white shadow-sm dark:border-zinc-900 ${colors[x.kind]}`}><Icon className="size-4" aria-hidden /></span></div>
        <article className="min-w-0 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-900"><div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-4 py-2 dark:border-zinc-800"><span className={`rounded-full px-2 py-1 text-xs font-medium ${colors[x.kind]}`}>{kindLabel(x.kind)}</span><time className="text-xs text-zinc-500 sm:hidden" dateTime={x.occurredOn}>{formatDue(x.occurredOn)}</time>{ai && <AiJournalMark />}{x.internal && <InternalMark />}{x.areaId && p.areaFilter === 'alle' && <span className="min-w-0 truncate text-xs text-zinc-500">{p.areas.find(a => a.id === x.areaId)?.name}</span>}<AreaOriginChip areaId={x.areaId} /><span className="ml-auto flex items-center gap-2 text-xs text-zinc-500">{ai ? <AiAvatar /> : <Avatar name={author} image={members.find(m => m.userId === x.authorId)?.image} />}<span className="hidden sm:inline">{author}</span></span><ContentInlineMenu available={canEdit(x)} content={{kind:'journal',projectId:project.id,item:x}} /></div>
          {x.links?.some(l => l.relation === 'origin') && <div className="px-4 pt-3"><JournalOrigin projectId={project.id} items={x.links} /></div>}
          <button {...handle} type="button" className="block w-full space-y-2 p-4 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800" onClick={() => open(x.id)}><h3 className="break-words text-base font-semibold">{x.title}</h3>{x.body && <p className="line-clamp-3 whitespace-pre-line break-words text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">{x.body.replace(/<@([^>]+)>/g, (_, id: string) => nameOr(names, id))}</p>}<span className="flex items-center gap-2 pt-1 text-xs font-medium text-[var(--color-accent-text)]">{x.attachments.length > 0 && <><Paperclip className="size-3" />{x.attachments.length}<span aria-hidden>·</span></>}{t('journal.open')}<ArrowRight className="size-3" /></span></button>

          {x.links?.some(l => l.relation !== 'origin') && <div className="border-t border-zinc-100 px-4 py-2 dark:border-zinc-800"><JournalLinks projectId={project.id} items={x.links} onMore={() => open(x.id)} /></div>}
        </article></div>
      </>}</JournalDragEntry>; })}
    </ol>
    {q.hasNextPage && <Button busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('journal.more')}</Button>}
    {p.entryId && !edit && <Sheet open dock detail="journal" step={{ id: p.entryId, onOpen: open }} wide tinted onClose={close} title={t('journal.entry')}><div className="space-y-4" data-journal-detail="" data-detail-stack="">{detail.isError ? <LoadError onRetry={() => void detail.refetch()} /> : selected ? <><article className="space-y-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-950"><div className="flex flex-wrap items-center gap-2 text-sm"><span className={`rounded-full px-3 py-1 ${colors[selected.kind]}`}>{kindLabel(selected.kind)}</span><time dateTime={selected.occurredOn}>{formatDue(selected.occurredOn)}</time>{selected.aiPeriod && <AiJournalMark />}{selected.internal && <InternalMark />}</div><AreaPath areaId={selected.areaId} /><h2 className="break-words text-xl font-semibold">{selected.title}</h2><p className="text-xs text-zinc-500">{t('journal.by', { name: selected.aiPeriod ? t('aiJournal.author') : nameOr(names, selected.authorId) })}</p><p className="text-xs text-zinc-500">{t('journal.capturedAt', { when: formatWhen(selected.createdAt) })}{selected.version > 1 && <> · {t('journal.lastEdited', { when: formatWhen(selected.updatedAt) })}</>}</p><TalkBody x={selected} members={members} showFiles={false} /></article>{!!selected.attachments.length && <ContentGroup title={t('detail.material.files')} icon={Paperclip} level={3} data-material-files=""><div className="rounded-lg bg-white p-3 dark:bg-zinc-950"><TalkFiles files={selected.attachments} /></div></ContentGroup>}<JournalComments projectId={project.id} entryId={selected.id} archived={selected.archived} members={members} meId={p.meId} /><Linked projectId={project.id} self={{ kind: 'journal', id: selected.id }} tools={project.tools} projectKey={project.key} />{canEdit(selected) && <div className="flex flex-wrap gap-2 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-950"><ContentInlineMenu available={canEdit(selected)} content={{kind:'journal',projectId:project.id,item:selected}} /><Button onClick={() => setEdit(selected)}><Pencil className="size-4" />{t('common.edit')}</Button><Button variant="ghost" disabled={q.pending.some(e => e.overlay?.type === 'journal' && e.overlay.entry.id === selected.id)} onClick={() => { archiveJournal(selected, !selected.archived); close(); }}>{selected.archived ? <RotateCcw className="size-4" /> : <Archive className="size-4" />}{t(selected.archived ? 'journal.restore' : 'journal.archiveEntry')}</Button></div>}</> : <Loading><CardsSkeleton cards={1} lines={3} /></Loading>}</div></Sheet>}
    {edit && <JournalForm key={edit === 'new' ? `new:${p.source ?? ''}` : edit.id} p={p} entry={edit === 'new' ? undefined : edit} onClose={() => { setEdit(null); if (p.create) close(); }} onSaved={id => { setEdit(null); open(id); }} />}
  </div></ContentAreaDrag>;
}

function JournalDragEntry({entry,enabled,children}:{entry:JournalEntryDto;enabled:boolean;children:(handle:import('react').HTMLAttributes<HTMLElement>)=>import('react').ReactNode}) {
  const drag=useContentDrag({kind:'journal',projectId:entry.projectId,item:entry},enabled);
  return <li ref={drag.setNodeRef} onDragStart={e=>e.preventDefault()} style={{opacity:drag.isDragging?0.4:undefined}} data-journal-entry={entry.id} data-content-drag={entry.id} {...stepAttrs('journal', entry.id)}>{children(drag.listeners ?? {})}</li>;
}

export function JournalForm({ p, entry, sourceContext, onClose, onSaved }: { p: Props; entry?: JournalEntryDto; sourceContext?: JournalSource; onClose: () => void; onSaved: (id: string) => void }) {
  const key = `journal:${p.meId}:${p.snapshot.project.id}:${entry?.id ?? `new:${sourceContext?.draftId ?? p.source ?? ''}`}`;
  const [id] = useState(() => { const existing = entry?.id ?? drafts.get<string>(`${key}:id`); if (existing) return existing; const next = newUuid(); drafts.set(`${key}:id`, next); return next; });
  const [title, setTitle] = useDraftText(`${key}:title`, entry?.title ?? sourceContext?.title ?? '');
  const [body, setBody] = useDraftText(`${key}:body`, entry ? existingTalkDraft(entry, true) : sourceContext?.body ?? '');
  const [kind, setKind] = useDraftText(`${key}:kind`, entry?.kind ?? sourceContext?.entryKind ?? 'update');
  const [day, setDay] = useDraftText(`${key}:day`, entry?.occurredOn ?? today());
  const [area, setArea] = useDraftText(`${key}:area`, entry ? entry.areaId ?? '' : sourceContext ? sourceContext.areaId ?? '' : newAreaId(p.areaFilter) ?? '');
  const [internal, setInternal] = useDraftText(`${key}:internal`, entry?.internal ? '1' : '');
  const [base, setBase] = useState(entry), [busy, setBusy] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const pending = useOutboxEntries(outbox, p.snapshot.project.id).some(e => e.overlay?.type === 'journal' && e.overlay.entry.id === id);
  const wasPending = useRef(false);
  useEffect(() => { if (pending) wasPending.current = true; else if (wasPending.current && drafts.get(`${key}:id`) === undefined && !entry) onSaved(id); }, [pending, key, id, entry, onSaved]);
  const sourceParts = p.source?.split(':');
  const source = sourceParts && ['task', 'comment', 'approval', 'topic', 'event', 'file', 'page', 'contact', 'intake', 'decision', 'goal', 'risk', 'budget', 'shift', 'folder'].includes(sourceParts[0]!) && /^[0-9a-f-]{36}$/.test(sourceParts[1] ?? '') ? { kind: sourceParts[0] as LinkKind, id: sourceParts[1]! } : undefined;
  const submit = () => {
    if (busy || saving || pending || !title.trim() || !day) return;
    const rich = talkPayload(body, p.snapshot.members);
    const now = new Date().toISOString();
    const x: JournalEntryDto = { id, projectId: p.snapshot.project.id, areaId: area || null, title: title.trim(), kind: kind as JournalKind, occurredOn: day, body: rich.body, bodyDoc: rich.bodyDoc ?? null, attachments: rich.attachments, authorId: base?.authorId ?? p.meId, createdAt: base?.createdAt ?? now, updatedAt: now, archived: base?.archived ?? false, version: base?.version ?? 0, internal: internal === '1' };
    setSaving(true); setError('');
    void saveJournal(x, source, key).then(() => { for (const part of ['title', 'body', 'kind', 'day', 'area', 'internal']) drafts.clear(`${key}:${part}`); onSaved(id); }).catch(async err => {
      setError(err instanceof Error ? err.message : t('task.failed'));
      if (err instanceof ApiError && err.status === 409) { const current = await api.get<JournalEntryDto>(`/api/journal/${id}`).catch(() => null); if (current) setBase(current); }
    }).finally(() => setSaving(false));
  };
  return <Sheet open wide {...(entry ? { detail: 'journal' as const } : {})} onClose={onClose} title={entry ? t('journal.edit') : t('journal.new')}><div className="space-y-4">
    {pending && <p role="status" className="text-sm text-zinc-500">{t('journal.pending')}</p>}
    <div inert={saving || pending} className="space-y-4">
    <Field label={t('journal.title')}><Input autoFocus required maxLength={240} value={title} onChange={e => setTitle(e.target.value)} placeholder={t('journal.titleHint')} /></Field>
    <div className="grid gap-3 sm:grid-cols-2"><Field label={t('journal.kind')}><Select aria-label={t('journal.kind')} className="w-full" value={kind} onChange={e => setKind(e.target.value)}>{kinds.map(k => <option key={k} value={k}>{kindLabel(k)}</option>)}</Select></Field><Field label={t('journal.date')} hint={t('journal.dateHint')}><Input required type="date" value={day} onChange={e => setDay(e.target.value)} /></Field></div>
    {!!p.areas.length && <Field label={t('areas.title')}><Select className="w-full" value={area} onChange={e => setArea(e.target.value)}><option value="">{t('areas.general')}</option>{p.areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>}
    {sourceContext && <p className="break-words text-sm font-medium">{t('journal.sourceTitle', { title: sourceContext.title })}</p>}
    {source && <p className="rounded-lg bg-teal-50 p-3 text-sm text-teal-800 dark:bg-teal-950 dark:text-teal-200">{t('journal.sourceHint')}</p>}
    <TalkComposer projectId={p.snapshot.project.id} draftId={id} value={body} onChange={setBody} members={p.snapshot.members} label={t('journal.body')} onSubmit={submit} onBusy={setBusy} />
    <p className="text-xs text-zinc-500">{t('journal.linkHint')}</p>
    <label className="flex items-start gap-3 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-700" data-journal-internal=""><input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-accent)]" checked={internal === '1'} onChange={e => setInternal(e.target.checked ? '1' : '')} /><span><span className="flex items-center gap-1 font-medium"><Lock className="size-3.5" aria-hidden />{t('journal.internalLabel')}</span><span className="block text-xs text-zinc-500">{t('journal.internalHint')}</span></span></label>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
    <div className="sticky bottom-0 flex flex-wrap gap-2 border-t border-zinc-200 bg-white py-3 dark:border-zinc-700 dark:bg-zinc-900"><Button type="button" variant="primary" onClick={submit} disabled={busy || pending || !title.trim()} busy={saving}>{t('common.save')}</Button><Button type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button></div>
  </div></Sheet>;
}

/** Quellbereich vor dem Öffnen auflösen: Aufgabe erbt Liste, Datei erbt Ordner. */
export function JournalCaptureForm({ p, sourceContext, onClose, onSaved }: { p: Props; sourceContext: JournalSource; onClose: () => void; onSaved: (id: string) => void }) {
  const q = useQuery({ queryKey: ['p', p.snapshot.project.id, 'journalSource', sourceContext.kind, sourceContext.id],
    queryFn: () => api.get<{ areaId: string | null }>(`/api/projects/${p.snapshot.project.id}/journal/source?${new URLSearchParams({ kind: sourceContext.kind, id: sourceContext.id })}`), staleTime: 0 });
  if (!q.data || q.isError) return <Sheet open wide title={t('journal.new')} onClose={onClose}>{q.isError ? <LoadError onRetry={() => void q.refetch()} /> : <Loading><CardsSkeleton cards={1} lines={3} /></Loading>}</Sheet>;
  return <JournalForm p={p} sourceContext={{ ...sourceContext, areaId: q.data.areaId }} onClose={onClose} onSaved={onSaved} />;
}
