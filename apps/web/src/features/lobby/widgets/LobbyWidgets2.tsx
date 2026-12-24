import '../../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ClipboardCheck, Gavel, MessageCircle, Sparkles, Vote } from 'lucide-react';
import { splitDueSuffix } from '@werft/domain';
import type { AssistantMessageDto, AssistantSourceDto, FullSearchResult, LobbyNewsSummaryDto, LobbyNoteDto, LobbyWaitingDto, LobbyWidget, ProjectCardDto, TaskDto } from '@werft/contracts';
import { formatDue, formatWhen, t, today as todayLocal, type MessageKey } from '../../../i18n/index.js';
import { api, ApiError, newOpId } from '../../../platform/api.js';
import { queryClient, useMe, useMembers, useProjectCards } from '../../../platform/queries.js';
import { toast } from '../../../platform/toast.js';
import { Button } from '../../../ui/ui.js';
import { AnswerBody } from '../../ai/AnswerBody.js';
import { activityText } from '../../project/activityText.js';
import { resultHref } from '../../search/resultLinks.js';
import { saveLobby, useLobbyLayout } from './lobbyLayout.js';
import { ContrastToggle, LwInput, LwSelect, LwTextarea } from './fields.js';

/** ADR 0333: Stufe 2 der Lobby-Widgets – Neuigkeiten, wartet auf dich, Frag Werft, Notizzettel, Projektlage, Schnelleingabe */

const go = (navigate: ReturnType<typeof useNavigate>, href: string) => (e: React.MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  void navigate({ href });
};

/* ---------- Was ist neu ---------- */

export function NewsWidget({ workspaceId, w, ai, projectId }: { workspaceId: string; w: { days: number }; ai: boolean; projectId?: string }) {
  const me = useMe();
  const navigate = useNavigate();
  const members = useMembers(workspaceId);
  const from = new Date(Date.now() - w.days * 86_400_000).toISOString().slice(0, 10);
  const q = useQuery({
    queryKey: ['ws', workspaceId, 'lobby', 'news', w.days, projectId ?? ''],
    queryFn: () => api.get<FullSearchResult>(`/api/search/full?mode=activities&${projectId ? `project=${projectId}` : `workspace=${workspaceId}`}&from=${from}&limit=40`),
    staleTime: 60_000,
  });
  const [sum, setSum] = useState<LobbyNewsSummaryDto | null>(null);
  const [busy, setBusy] = useState(false);
  const names = new Map((members.data?.items ?? []).map((m) => [m.userId, m.name] as [string, string]));
  const items = q.data?.mode === 'activities' ? q.data.items.filter((x) => x.actorId !== me.data?.user.id).slice(0, 8) : [];
  async function summarize() {
    setBusy(true);
    try {
      setSum(await api.post<LobbyNewsSummaryDto>(`/api/workspaces/${workspaceId}/lobby/news/summary`, { days: w.days }));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  if (q.isLoading) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  if (q.isError) return <p className="text-sm text-zinc-500">{t('lw.error')}</p>;
  return (
    <div className="space-y-3" data-lw-news="">
      {sum && (
        <p className="rounded-lg bg-violet-50 p-3 text-sm text-violet-950 dark:bg-violet-950/40 dark:text-violet-100" data-lw-news-summary="">
          <Sparkles className="mr-1 inline size-3" aria-hidden />
          {sum.text}
        </p>
      )}
      {!items.length && <p className="text-sm text-zinc-500">{t('lw.news.none', { n: w.days })}</p>}
      <ul className="space-y-2">
        {items.map((x) => {
          const text = activityText(x, names);
          return (
            <li key={x.seq} className="text-sm" data-lw-news-item="">
              {x.target ? (
                <a href={resultHref(x.target)} onClick={go(navigate, resultHref(x.target))} className="break-words hover:underline">{text}</a>
              ) : (
                <span className="break-words">{text}</span>
              )}
              <span className="block text-xs text-zinc-500">{x.projectName} · {formatWhen(x.createdAt)}</span>
            </li>
          );
        })}
      </ul>
      {ai && !projectId && items.length > 0 && !sum && (
        <Button type="button" variant="ghost" busy={busy} onClick={() => void summarize()} data-lw-news-ai="">
          <Sparkles className="size-4" aria-hidden /> {t('lw.news.summarize')}
        </Button>
      )}
    </div>
  );
}

/* ---------- Wartet auf dich ---------- */

const WAIT_ICON = { decision: Gavel, poll: Vote, approval: ClipboardCheck } as const;

export function WaitingWidget({ workspaceId, projectId }: { workspaceId: string; projectId?: string }) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['ws', workspaceId, 'lobby', 'waiting', projectId ?? ''], queryFn: () => api.get<LobbyWaitingDto>(`/api/workspaces/${workspaceId}/lobby/waiting${projectId ? `?project=${projectId}` : ''}`), staleTime: 30_000 });
  const now = todayLocal();
  if (q.isLoading) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  if (q.isError || !q.data) return <p className="text-sm text-zinc-500">{t('lw.error')}</p>;
  if (!q.data.items.length)
    return (
      <p className="flex items-center gap-2 text-sm text-zinc-500" data-lw-waiting="">
        <CheckCircle2 className="size-4 text-emerald-600" aria-hidden /> {t('lw.waiting.none')}
      </p>
    );
  return (
    <ul className="space-y-2" data-lw-waiting="">
      {q.data.items.map((x) => {
        const Icon = WAIT_ICON[x.kind];
        const href = resultHref(x.hit);
        return (
          <li key={`${x.kind}${x.id}`} className="flex items-start gap-2" data-lw-waiting-item={x.kind}>
            <Icon className="mt-0.5 size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
            <a href={href} onClick={go(navigate, href)} className="min-w-0 flex-1 hover:underline">
              <span className="block truncate text-sm">{x.title}</span>
              <span className="block truncate text-xs text-zinc-500">
                {t(`lw.waiting.kind.${x.kind}` as MessageKey)} · {x.projectName}
                {x.due && <span className={x.due < now ? 'text-red-700 dark:text-red-400' : ''}> · {formatDue(x.due, now)}</span>}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- Frag Werft ---------- */

export function AskWidget({ workspaceId, projectId }: { workspaceId: string; projectId?: string }) {
  const me = useMe();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ q: string; a: AssistantMessageDto } | null>(null);
  if (me.data && !me.data.assistant) return <p className="text-sm text-zinc-500" data-lw-ask="off">{t('lw.ask.off')}</p>;
  async function ask(e: FormEvent) {
    e.preventDefault();
    const question = text.trim();
    if (!question) return;
    setBusy(true);
    try {
      const r = await api.post<{ items: AssistantMessageDto[] }>('/api/assistant', { opId: newOpId(), text: question, ...(projectId ? { projectId } : { workspaceId }) });
      const a = [...r.items].reverse().find((m) => m.role === 'assistant');
      if (a) setAnswer({ q: question, a });
      setText('');
      void queryClient.invalidateQueries({ queryKey: ['assistant'] });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const open = (s: AssistantSourceDto) => void navigate({ href: resultHref(s.hit) });
  return (
    <div className="space-y-3" data-lw-ask="">
      <form onSubmit={ask} className="flex items-center gap-2">
        <LwInput label={t('lw.ask.label')} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('lw.ask.example')} maxLength={2000} className="flex-1" data-lw-ask-input="" />
        <Button type="submit" variant="primary" busy={busy} disabled={!text.trim()}>{t('lw.ask.send')}</Button>
        <ContrastToggle />
      </form>
      {busy && <p className="text-sm text-zinc-500" aria-live="polite">{t('assistant.thinking')}</p>}
      {answer && (
        <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-800/50" data-lw-ask-answer="">
          <p className="font-medium">{answer.q}</p>
          <AnswerBody text={answer.a.text} sources={answer.a.sources} onOpen={open} />
          <button type="button" onClick={() => (location.hash = '#chat=assistant')} className="inline-flex min-h-11 items-center gap-1 text-[var(--color-accent-text)] hover:underline">
            <MessageCircle className="size-4" aria-hidden /> {t('lw.ask.continue')}
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------- Notizzettel ---------- */

export function NoteWidget({ workspaceId, w }: { workspaceId: string; w: Extract<LobbyWidget, { kind: 'note' }> }) {
  return w.shared ? <SharedNote workspaceId={workspaceId} /> : <PersonalNote workspaceId={workspaceId} w={w} />;
}

function NoteArea({ value, onChange, onSave, dirty, busy, meta }: { value: string; onChange: (v: string) => void; onSave: () => void; dirty: boolean; busy: boolean; meta?: string }) {
  return (
    <div className="space-y-2">
      <LwTextarea label={t('lw.note.label')} value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => dirty && onSave()} rows={5} maxLength={4000} placeholder={t('lw.note.placeholder')} data-lw-note-text="" />
      <div className="flex items-center gap-2 text-xs text-zinc-500">
        <span className="min-w-0 flex-1 truncate">{meta}</span>
        {dirty && <Button type="button" variant="ghost" busy={busy} onClick={onSave} data-lw-note-save="">{t('lw.note.save')}</Button>}
        <ContrastToggle />
      </div>
    </div>
  );
}

function SharedNote({ workspaceId }: { workspaceId: string }) {
  const key = ['ws', workspaceId, 'lobby', 'note'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<LobbyNoteDto>(`/api/workspaces/${workspaceId}/lobby/note`), retry: false, staleTime: 30_000 });
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (q.isError) return <p className="text-sm text-zinc-500">{t('lw.note.noShared')}</p>;
  if (!q.data) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  const value = text ?? q.data.text;
  async function save() {
    setBusy(true);
    try {
      queryClient.setQueryData(key, await api.put<LobbyNoteDto>(`/api/workspaces/${workspaceId}/lobby/note`, { text: value, expectedVersion: q.data!.version }));
      setText(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        toast(t('lw.note.conflict'), { kind: 'error' });
        void q.refetch();
      } else toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return <NoteArea value={value} onChange={setText} onSave={() => void save()} dirty={text !== null && text !== q.data.text} busy={busy} meta={q.data.updatedBy && q.data.updatedAt ? t('lw.note.by', { name: q.data.updatedBy, when: formatWhen(q.data.updatedAt) }) : t('lw.note.sharedHint')} />;
}

function PersonalNote({ workspaceId, w }: { workspaceId: string; w: Extract<LobbyWidget, { kind: 'note' }> }) {
  const lobby = useLobbyLayout(workspaceId);
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = text ?? w.text ?? '';
  async function save() {
    const layout = lobby.data?.layout;
    if (!layout) return;
    setBusy(true);
    try {
      await saveLobby(workspaceId, { ...layout, widgets: layout.widgets.map((x) => (x.id === w.id ? { ...x, text: value.slice(0, 2000) } : x)) });
      setText(null);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return <NoteArea value={value} onChange={(v) => setText(v.slice(0, 2000))} onSave={() => void save()} dirty={text !== null && text !== (w.text ?? '')} busy={busy} meta={t('lw.note.personalHint')} />;
}

/* ---------- Projektlage ---------- */

const RANK = { critical: 0, at_risk: 1, on_track: 2 } as const;
const DOT = { critical: 'bg-red-600', at_risk: 'bg-amber-500', on_track: 'bg-emerald-600' } as const;

export function HealthWidget({ workspaceId, w }: { workspaceId: string; w: Extract<LobbyWidget, { kind: 'health' }> }) {
  const cards = useProjectCards(workspaceId);
  const list = (cards.data?.items ?? [])
    .filter((p: ProjectCardDto) => !p.template)
    .filter((p) => !w.onlyAttention || p.health?.kind === 'critical' || p.health?.kind === 'at_risk' || p.overdueTasks > 0)
    .sort((a, b) => (a.health ? RANK[a.health.kind] : 3) - (b.health ? RANK[b.health.kind] : 3) || b.overdueTasks - a.overdueTasks || a.name.localeCompare(b.name));
  if (!cards.data) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  if (!list.length)
    return (
      <p className="flex items-center gap-2 text-sm text-zinc-500" data-lw-health="">
        <CheckCircle2 className="size-4 text-emerald-600" aria-hidden /> {t('lw.health.calm')}
      </p>
    );
  return (
    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800" data-lw-health="">
      {list.slice(0, 12).map((p) => {
        const total = p.openTasks + p.doneTasks;
        const pct = total ? Math.round((p.doneTasks / total) * 100) : 0;
        return (
          <li key={p.id} className="py-2" data-lw-health-item={p.name}>
            <Link to="/p/$projectId" params={{ projectId: p.id }} className="flex items-center gap-2 hover:underline">
              <span className={`size-3 shrink-0 rounded-full ${p.health ? DOT[p.health.kind] : 'bg-zinc-300 dark:bg-zinc-600'}`} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
              <span className="shrink-0 text-xs text-zinc-500">{p.health ? t(`health.${p.health.kind}` as MessageKey) : t('lw.health.none')}</span>
            </Link>
            <div className="mt-1 flex items-center gap-2 pl-6">
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800" aria-hidden>
                <span className="block h-full rounded-full bg-[var(--color-accent)]" style={{ width: `${pct}%` }} />
              </span>
              <span className="shrink-0 text-xs text-zinc-500 tabular-nums">{pct} %{p.overdueTasks > 0 && <span className="text-red-700 dark:text-red-400"> · {t('lw.health.overdue', { n: p.overdueTasks })}</span>}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- Schnelleingabe ---------- */

export function QuickWidget({ workspaceId, w, locked = false }: { workspaceId: string; w: { projectId?: string | null }; /** ADR 0334: Projekt fest (Übersicht) */ locked?: boolean }) {
  const me = useMe();
  const navigate = useNavigate();
  const cards = useProjectCards(workspaceId);
  const targets = (cards.data?.items ?? []).filter((p) => !p.template && !p.archived && p.role !== 'guest');
  const [projectId, setProjectId] = useState(w.projectId ?? '');
  const [title, setTitle] = useState('');
  const [mine, setMine] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!projectId && targets[0]) setProjectId(w.projectId && targets.some((p) => p.id === w.projectId) ? w.projectId : targets[0].id);
  }, [targets, projectId, w.projectId]);
  const split = title.trim() ? splitDueSuffix(title.trim(), todayLocal()) : null;
  async function create(e: FormEvent) {
    e.preventDefault();
    const name = (split?.title ?? title).trim();
    if (!name || !projectId) return;
    setBusy(true);
    try {
      const task = await api.post<TaskDto>(`/api/projects/${projectId}/tasks`, { opId: newOpId(), title: name.slice(0, 500), ...(split ? { dueDate: split.dueDate } : {}), ...(mine && me.data ? { assigneeIds: [me.data.user.id] } : {}) });
      setTitle('');
      void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId, 'lobby', 'tasks'] });
      toast(t('lw.quick.done', { title: name }), { kind: 'success', action: { label: t('lw.quick.open'), run: () => void navigate({ to: '/p/$projectId', params: { projectId }, search: { aufgabe: task.id } }) } });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  if (cards.data && !targets.length) return <p className="text-sm text-zinc-500">{t('lw.quick.noProject')}</p>;
  return (
    <form onSubmit={create} className="space-y-2" data-lw-quick="">
      <LwInput label={t('lw.quick.label')} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('lw.quick.example')} maxLength={500} data-lw-quick-title="" />
      {split && <p className="text-xs text-zinc-500" data-lw-quick-due="">{t('lw.quick.due', { title: split.title, due: formatDue(split.dueDate, todayLocal()) })}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {!locked && <LwSelect label={t('lw.drop.project')} value={projectId} onChange={(e) => setProjectId(e.target.value)} className="flex-1 basis-48" data-lw-quick-project="">
          {targets.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </LwSelect>}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          {t('lw.quick.mine')}
        </label>
        <Button type="submit" variant="primary" busy={busy} disabled={!title.trim() || !projectId} data-lw-quick-go="">{t('lw.quick.add')}</Button>
        <ContrastToggle />
      </div>
    </form>
  );
}
