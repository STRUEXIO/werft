import '../../i18n/deLazy.js';
import { useLively } from '../../platform/display.js';
import { PROJECT_PHOTOS } from '@werft/contracts';
import { moduleExtras } from './moduleExtras.js';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
const AiPlan = lazy(() => import('../ai/AiPlan.js').then((m) => ({ default: m.AiPlan })));
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  CalendarDays,
  CalendarHeart,
  Check,
  Code,
  Compass,
  Copy,
  FileText,
  FolderKanban,
  FolderOpen,
  GraduationCap,
  HeartHandshake,
  History,
  LayoutGrid,
  LifeBuoy,
  ListChecks,
  Megaphone,
  Palette,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  Diamond,
  Briefcase,
  Filter,
  MessagesSquare,
  Repeat,
  Tag,
  TextCursorInput,
} from 'lucide-react';
import { BLUEPRINT_CATEGORIES, BLUEPRINT_INDUSTRIES, type BlueprintIndustry, type BlueprintCategory, type BlueprintDto, type BlueprintPlanDto, type BlueprintSummaryDto, type ProjectDto, type TemplateDto } from '@werft/contracts';
import { formatDate, formatDue, t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient, useMembers, useWorkspace } from '../../platform/queries.js';
import { WideModal } from '../../ui/WideModal.js';
import { RoleOptions, useTeamNames } from './roleOptions.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { homeRoute } from '../project/home.js';
import { chipStyle } from '../project/Labels.js';

/**
 * Vorlagen verwenden (ADR 0062; 0.97.0 als breites Fenster nach dem Vorbild der Kaba-Vorlagenauswahl): links „Leer
 * starten“, Kategorien mit Anzahl und eigene Vorlagen; rechts Suche und Kacheln (empfohlene zuerst, zuletzt
 * verwendete oben). Eine Vorlage öffnet ihre Detailseite: links die Vorschau des Arbeitszusammenhangs (Listen mit
 * Aufgaben, Notizen, Termine, Ablage), rechts Erklärung, Rechte und Einrichten – angelegt wird erst dort.
 */
type Cat = 'all' | BlueprintCategory | 'own';
type View = { kind: 'browse' } | { kind: 'detail'; key: string } | { kind: 'empty' } | { kind: 'ai' };

const CAT_ICON: Record<BlueprintCategory | 'own', ReactNode> = {
  team: <FolderKanban className="size-4" aria-hidden />,
  events: <CalendarHeart className="size-4" aria-hidden />,
  education: <GraduationCap className="size-4" aria-hidden />,
  club: <HeartHandshake className="size-4" aria-hidden />,
  communication: <Megaphone className="size-4" aria-hidden />,
  design: <Palette className="size-4" aria-hidden />,
  it: <Code className="size-4" aria-hidden />,
  people: <Users className="size-4" aria-hidden />,
  service: <LifeBuoy className="size-4" aria-hidden />,
  steering: <Compass className="size-4" aria-hidden />,
  own: <Copy className="size-4" aria-hidden />,
};
const norm = (s: string) => s.toLocaleLowerCase(locale);

export function TemplateCatalog({ workspaceId, own, onUseOwn, onClose }: { workspaceId: string; own: TemplateDto[]; onUseOwn: (t: TemplateDto) => void; onClose: () => void }) {
  const list = useQuery({ queryKey: ['blueprints', workspaceId], queryFn: () => api.get<{ items: BlueprintSummaryDto[] }>(`/api/workspaces/${workspaceId}/blueprints`), staleTime: 5 * 60_000 });
  const [view, setView] = useState<View>({ kind: 'browse' });
  const [cat, setCat] = useState<Cat>('all');
  /** ADR 0337: industry as a second filter beside the category */
  const [ind, setInd] = useState<BlueprintIndustry | null>(null);
  // ADR 0345: the workspace's industry is where the catalog opens (once, when known)
  const wsQ = useWorkspace(workspaceId);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !wsQ.data) return;
    opened.current = true;
    if (wsQ.data.industry) setInd(wsQ.data.industry);
  }, [wsQ.data]);
  const [q, setQ] = useState('');
  const [ready, setReady] = useState(false);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
  }, [view, cat, ind]);
  const all = useMemo(() => list.data?.items ?? [], [list.data]);
  const counts = useMemo(() => {
    const m = new Map<Cat, number>([['all', all.length]]);
    for (const b of all) m.set(b.category, (m.get(b.category) ?? 0) + 1);
    m.set('own', own.length);
    return m;
  }, [all, own.length]);
  const indCounts = useMemo(() => {
    const m = new Map<BlueprintIndustry, number>();
    for (const b of all) for (const i of b.industries ?? []) m.set(i, (m.get(i) ?? 0) + 1);
    return m;
  }, [all]);
  const inds = BLUEPRINT_INDUSTRIES.filter((i) => indCounts.get(i));
  const indLabel = (i: BlueprintIndustry) => t(`bp.ind.${i}` as MessageKey);
  const needle = norm(q.trim());
  const shown = useMemo(() => {
    const base = all.filter(
      (b) =>
        (!ready || b.planned === 0) &&
        (needle
          ? norm([b.name, b.summary, b.forWhom, t(`bp.cat.${b.category}` as MessageKey), ...(b.industries ?? []).map((i) => t(`bp.ind.${i}` as MessageKey)), ...b.keywords].join(' ')).includes(needle)
          : ind
            ? (b.industries ?? []).includes(ind)
            : cat === 'all' || b.category === cat),
    );
    // empfohlener Einstieg zuerst, sonst Katalogreihenfolge
    return [...base.filter((b) => b.recommended), ...base.filter((b) => !b.recommended)];
  }, [all, needle, cat, ind, ready]);
  const recent = useMemo(() => all.filter((b) => b.lastUsedAt).sort((a, b) => b.lastUsedAt!.localeCompare(a.lastUsedAt!)).slice(0, 3), [all]);
  const cats: Cat[] = ['all', ...BLUEPRINT_CATEGORIES.filter((c) => counts.get(c)), ...(own.length ? (['own'] as const) : [])];
  const catLabel = (c: Cat) => (c === 'all' ? t('bp.cat.allTemplates') : c === 'own' ? t('bp.own') : t(`bp.cat.${c}` as MessageKey));
  const go = (c: Cat) => (setCat(c), setInd(null), setQ(''), setView({ kind: 'browse' }));
  const goInd = (i: BlueprintIndustry) => (setCat('all'), setInd(i), setQ(''), setView({ kind: 'browse' }));
  const catOn = (c: Cat) => !needle && !ind && cat === c;
  const detail = view.kind === 'detail' ? all.find((b) => b.key === view.key) : undefined;
  const aiWs = useQuery({ queryKey: ['ws-ai', workspaceId], queryFn: () => api.get<{ enabled: boolean; journal: boolean }>(`/api/workspaces/${workspaceId}/ai`), staleTime: 5 * 60_000, retry: false });
  const heading = view.kind === 'ai' ? t('aiPlan.title') : view.kind === 'empty' ? t('bp.empty') : view.kind === 'detail' ? (detail?.name ?? t('bp.title')) : t('bp.title');
  const navItem = (on: boolean) => `flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm sm:min-h-9 ${on ? 'bg-[var(--color-accent)]/10 font-semibold' : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'}`;

  return (
    <WideModal open onClose={onClose} title={t('bp.title')} heading={heading} {...(view.kind !== 'browse' ? { onBack: () => setView({ kind: 'browse' }), backLabel: t('bp.back') } : {})}>
      {/* Seitenleiste ab Tablet */}
      <nav aria-label={t('bp.categories')} className={`hidden w-64 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-zinc-200 p-3 dark:border-zinc-800 ${view.kind === 'detail' ? '' : 'md:flex'}`}>
        <button type="button" className={navItem(view.kind === 'empty')} onClick={() => setView({ kind: 'empty' })} data-catalog-empty="">
          <Plus className="size-4" aria-hidden /> {t('bp.empty')}
        </button>
        {aiWs.data?.enabled && (
          <button type="button" className={navItem(view.kind === 'ai')} onClick={() => setView({ kind: 'ai' })} data-catalog-ai="">
            <Sparkles className="size-4 text-violet-600" aria-hidden /> {t('aiPlan.title')}
          </button>
        )}
        <p className="mt-4 mb-1 px-3 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">{t('bp.list')}</p>
        {cats.map((c) => (
          <button key={c} type="button" aria-current={view.kind === 'browse' && catOn(c) ? 'page' : undefined} className={navItem(view.kind === 'browse' && catOn(c))} onClick={() => go(c)} data-catalog-cat={c}>
            {c === 'all' ? <LayoutGrid className="size-4" aria-hidden /> : CAT_ICON[c]}
            <span className="min-w-0 flex-1 truncate">{catLabel(c)}</span>
            <span className="text-xs text-zinc-500">{counts.get(c) ?? 0}</span>
          </button>
        ))}
        {inds.length > 0 && (
          <>
            <p className="mt-4 mb-1 px-3 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">{t('bp.industries')}</p>
            {inds.map((i) => (
              <button key={i} type="button" aria-current={view.kind === 'browse' && !needle && ind === i ? 'page' : undefined} className={navItem(view.kind === 'browse' && !needle && ind === i)} onClick={() => goInd(i)} data-catalog-ind={i}>
                <Briefcase className="size-4" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{indLabel(i)}</span>
                <span className="text-xs text-zinc-500">{indCounts.get(i) ?? 0}</span>
              </button>
            ))}
          </>
        )}
      </nav>

      <div ref={main} className="min-w-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        {view.kind === 'browse' && (
          <div className="space-y-4 p-4 sm:p-4" data-template-catalog="">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('bp.intro')}</p>
            <Button className="w-full md:hidden" onClick={() => setView({ kind: 'empty' })}>
              <Plus className="size-4" aria-hidden /> {t('bp.empty')}
            </Button>
            {aiWs.data?.enabled && (
              <button type="button" onClick={() => setView({ kind: 'ai' })} className="flex w-full items-start gap-3 rounded-xl border border-violet-200 bg-gradient-to-br from-violet-50 to-white p-4 text-left hover:border-violet-400 dark:border-violet-900 dark:from-violet-950/40 dark:to-zinc-950" data-catalog-ai-card="">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 text-white"><Sparkles className="size-5" aria-hidden /></span>
                <span><span className="block font-semibold">{t('aiPlan.title')}</span><span className="block text-sm text-zinc-600 dark:text-zinc-400">{t('aiPlan.teaser')}</span></span>
              </button>
            )}
            <label className="relative block">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
              <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('bp.search')} aria-label={t('bp.search')} className="pl-8" />
            </label>
            {/* Handy: Kategorien als Leiste */}
            <div className="relative -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:hidden" role="group" aria-label={t('bp.categories')}>
              {cats.map((c) => (
                <button key={c} type="button" aria-pressed={catOn(c)} onClick={() => go(c)} className={chip(catOn(c))}>
                  {catLabel(c)} <span className="text-xs text-zinc-500">{counts.get(c) ?? 0}</span>
                </button>
              ))}
            </div>
            {inds.length > 0 && (
              <div className="relative -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:hidden" role="group" aria-label={t('bp.industries')}>
                {inds.map((i) => (
                  <button key={i} type="button" aria-pressed={!needle && ind === i} onClick={() => (ind === i ? go('all') : goInd(i))} className={chip(!needle && ind === i)} data-catalog-ind-chip={i}>
                    {indLabel(i)} <span className="text-xs text-zinc-500">{indCounts.get(i) ?? 0}</span>
                  </button>
                ))}
              </div>
            )}
            {cat !== 'own' && (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={ready} onChange={(e) => setReady(e.target.checked)} className="size-4 accent-[var(--color-accent)]" data-catalog-ready="" />
                {t('bp.onlyReady')}
              </label>
            )}
            {cat === 'all' && !ind && !needle && recent.length > 0 && (
              <section aria-label={t('bp.recent')} className="space-y-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-600 dark:text-zinc-400">
                  <History className="size-4" aria-hidden /> {t('bp.recent')}
                </h3>
                <ul className="flex flex-wrap gap-2">
                  {recent.map((b) => (
                    <li key={b.key}>
                      <button type="button" data-blueprint-recent={b.key} onClick={() => setView({ kind: 'detail', key: b.key })} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-zinc-200 px-3 text-sm hover:border-[var(--color-accent)] dark:border-zinc-700">
                        {CAT_ICON[b.category]} {b.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <h3 className="text-lg font-semibold" aria-live="polite">
              {needle ? t('bp.hits', { n: cat === 'own' ? 0 : shown.length, q: q.trim() }) : ind ? indLabel(ind) : catLabel(cat)}
            </h3>
            {cat === 'own' && !needle ? (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {own.map((x) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => onUseOwn(x)} className="flex h-full min-h-24 w-full flex-col gap-1 rounded-xl border border-dashed border-zinc-300 p-3 text-left hover:border-[var(--color-accent)] dark:border-zinc-700" data-own-template={x.name}>
                      <span className="flex items-center gap-2 font-semibold">
                        <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: x.color ?? 'var(--color-accent)' }} />
                        <span className="min-w-0 truncate">{x.name}</span>
                      </span>
                      <span className="text-sm text-zinc-600 dark:text-zinc-400">{t('bp.ownHint')}</span>
                      {/* ADR 0104: veröffentlichte, unveränderliche Fassung */}
                      {x.release && (
                        <span className="text-xs text-zinc-500" data-own-release={x.release.version}>
                          {t('tplrel.chip', { n: x.release.version, date: formatDate(x.release.publishedAt) })}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            ) : list.isPending ? (
              <p className="text-sm text-zinc-500">{t('common.loading')}</p>
            ) : shown.length ? (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={t('bp.list')}>
                {shown.map((b) => (
                  <li key={b.key}>
                    <Tile b={b} onOpen={() => setView({ kind: 'detail', key: b.key })} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-500">
                {t('bp.none')}{' '}
                <button type="button" className="text-[var(--color-accent-text)] underline" onClick={() => setView({ kind: 'empty' })}>
                  {t('bp.emptyLink')}
                </button>
              </p>
            )}
          </div>
        )}
        {view.kind === 'detail' && <BlueprintSetup workspaceId={workspaceId} bpKey={view.key} summary={detail} onDone={onClose} />}
        {view.kind === 'empty' && <EmptyStart workspaceId={workspaceId} onDone={onClose} />}
        {view.kind === 'ai' && <Suspense fallback={null}><AiPlan workspaceId={workspaceId} journalAllowed={!!aiWs.data?.journal} onDone={onClose} /></Suspense>}
      </div>
    </WideModal>
  );
}

const chip = (on: boolean) =>
  `inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 font-medium' : 'border-zinc-200 dark:border-zinc-700'}`;

function Tile({ b, onOpen }: { b: BlueprintSummaryDto; onOpen: () => void }) {
  const lively = useLively();
  const photo = PROJECT_PHOTOS.find(p => p.url === b.coverUrl);
  return (
    <button type="button" data-blueprint={b.key} onClick={onOpen} className="group flex h-full w-full flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white text-left transition hover:border-[var(--color-accent)] hover:shadow-md focus-visible:border-[var(--color-accent)] dark:border-zinc-800 dark:bg-zinc-900">
      {lively && photo && <img src={photo.thumbnail} alt="" width={528} height={176} loading="lazy" decoding="async" className="h-20 w-full object-cover" />}
      <span className="flex items-center gap-2 bg-[var(--color-accent)]/[0.07] px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
        {CAT_ICON[b.category]}
        <span className="min-w-0 flex-1 truncate">{t(`bp.cat.${b.category}` as MessageKey)}</span>
        {b.recommended && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--color-accent)]/15 px-2 font-medium text-[var(--color-accent-text)]" data-recommended="">
            <Sparkles className="size-3" aria-hidden /> {t('bp.recommended')}
          </span>
        )}
      </span>
      <span className="flex flex-1 flex-col gap-1 p-3">
        <span className="font-semibold">{b.name}</span>
        <span className="line-clamp-3 text-sm text-zinc-600 dark:text-zinc-400">{b.summary}</span>
        <span className="mt-auto pt-1 text-xs text-zinc-500">
          {[t(b.tasks === 1 ? 'bp.tasksOne' : 'bp.tasksN', { n: b.tasks }), b.pages ? t(b.pages === 1 ? 'bp.pagesOne' : 'bp.pagesN', { n: b.pages }) : null, b.events ? t(b.events === 1 ? 'bp.eventsOne' : 'bp.eventsN', { n: b.events }) : null].filter(Boolean).join(' · ')}
        </span>
        <span className="text-xs text-zinc-500">{b.forWhom}</span>
      </span>
    </button>
  );
}

function EmptyStart({ workspaceId, onDone }: { workspaceId: string; onDone: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opId = useRef(newOpId());
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api.post<ProjectDto>(`/api/workspaces/${workspaceId}/projects`, { opId: opId.current, name: name.trim() });
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(workspaceId) });
      onDone();
      await navigate({ to: '/p/$projectId', params: { projectId: p.id } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('error.generic'));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="mx-auto max-w-lg space-y-4 p-4 sm:p-8" data-empty-start="">
      <h3 className="text-xl font-semibold">{t('bp.empty')}</h3>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('bp.emptyText')}</p>
      <label className="block text-sm font-medium">
        {t('bp.name')}
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required className="mt-1" placeholder={t('bp.emptyPlaceholder')} />
      </label>
      {error && <Notice kind="error">{error}</Notice>}
      <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
        <Plus className="size-4" aria-hidden /> {t('bp.emptyCreate')}
      </Button>
    </form>
  );
}

/** ADR 0345: „15. März“, „1. Jan, Apr, Jul, Okt“ or „monatlich am 1.“ */
function onDateText(o: { months: number[]; day: number }) {
  if (o.months.length === 12) return t('bp.onDateMonthly', { day: o.day });
  const f = new Intl.DateTimeFormat(document.documentElement.lang || 'de', { month: o.months.length > 1 ? 'short' : 'long', timeZone: 'UTC' });
  return t('bp.onDate', { day: o.day, months: o.months.map((m) => f.format(new Date(Date.UTC(2026, m - 1, 15)))).join(', ') });
}

/** Vorschau des Arbeitszusammenhangs aus dem Manifest: Listen mit Aufgaben, Notizen, Termine, Ablage */
function Preview({ b }: { b: BlueprintDto }) {
  const lists = b.lists.length ? b.lists : [{ key: '', name: t('bp.previewTasks'), sections: undefined }];
  // ohne Liste landet eine Aufgabe in der ersten
  const tasksOf = (key: string, i: number) => b.tasks.filter((x) => (b.lists.length ? (x.list ? x.list === key : i === 0) : true));
  const role = (k?: string) => (k ? b.roles.find((r) => r.key === k)?.name : undefined);
  const label = (k: string) => b.labels.find((l) => l.key === k);
  const item = (x: BlueprintDto['tasks'][number]) => (
    <li key={x.key} className="flex items-start gap-2 text-sm">
      {x.milestone ? <Diamond className="mt-1 size-3 shrink-0 text-[var(--color-accent-text)]" aria-hidden /> : <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full border border-zinc-400" />}
      <span className="min-w-0 flex-1">
        {x.title}
        {x.repeat && <Repeat className="ml-1 inline size-3 text-zinc-400" aria-label={t('bp.previewRepeat')} />}
        {/* ADR 0345: fixed calendar dates („jedes Jahr am 15. März“) */}
        {x.onDate && <span className="ml-1 text-[11px] text-zinc-500" data-preview-ondate="">{onDateText(x.onDate)}</span>}
        {role(x.role) && <span className="ml-1 rounded bg-zinc-100 px-1 text-[11px] text-zinc-500 dark:bg-zinc-800">{role(x.role)}</span>}
        {(x.labels ?? []).map((k) => {
          const l = label(k);
          return l ? (
            <span key={k} className={`ml-1 rounded-full px-2 text-[11px] ${chipStyle(l.color).className}`} style={chipStyle(l.color).style} data-preview-label="">
              {l.name}
            </span>
          ) : null;
        })}
      </span>
    </li>
  );
  const fieldText = (f: BlueprintDto['fields'][number]) => `${f.name} · ${t(`bp.fieldKind.${f.kind}` as MessageKey)}${f.options?.length ? `: ${f.options.map((o) => o.name).join(', ')}` : ''}`;
  return (
    <section aria-label={t('bp.preview')} className="space-y-3" data-blueprint-preview="">
      <h4 className="text-sm font-semibold">{t('bp.preview')}</h4>
      <div className="space-y-3 rounded-xl bg-[var(--color-accent)]/[0.06] p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {lists.map((l, i) => {
            const ts = tasksOf(l.key, i);
            if (!ts.length && b.lists.length) return null;
            const sections = l.sections ?? [];
            const loose = ts.filter((x) => !x.section || !sections.some((s) => s.key === x.section));
            return (
              <div key={l.key || 'main'} className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
                <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  <ListChecks className="size-3.5" aria-hidden /> {l.name} <span className="font-normal text-zinc-400">{ts.length}</span>
                </p>
                {loose.length > 0 && <ul className="space-y-1">{loose.map(item)}</ul>}
                {sections.map((s) => (
                  <div key={s.key} className="mt-2" data-preview-section="">
                    <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">{s.name}</p>
                    <ul className="mt-0.5 space-y-1">{ts.filter((x) => x.section === s.key).map(item)}</ul>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
        {(b.pages.length > 0 || b.folders.length > 0 || b.events.length > 0) && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {b.pages.length > 0 && <PreviewGroup icon={<FileText className="size-3.5" aria-hidden />} title={t('bp.previewPages')} items={b.pages.map((p) => p.title)} />}
            {b.events.length > 0 && <PreviewGroup icon={<CalendarDays className="size-3.5" aria-hidden />} title={t('bp.previewEvents')} items={b.events.map((e) => e.title)} />}
            {b.folders.length > 0 && <PreviewGroup icon={<FolderOpen className="size-3.5" aria-hidden />} title={t('bp.previewFolders')} items={b.folders.map((f) => f.name)} />}
          </div>
        )}
        {(b.labels.length > 0 || b.fields.length > 0 || b.views.length > 0 || b.topics.length > 0) && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-preview-order="">
            {b.labels.length > 0 && (
              <div className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
                <p className="mb-1 flex items-center gap-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  <Tag className="size-3.5" aria-hidden /> {t('bp.previewLabels')}
                </p>
                <p className="flex flex-wrap gap-1">
                  {b.labels.map((l) => (
                    <span key={l.key} className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${chipStyle(l.color).className}`} style={chipStyle(l.color).style}>
                      {l.name}
                    </span>
                  ))}
                </p>
              </div>
            )}
            {b.fields.length > 0 && <PreviewGroup icon={<TextCursorInput className="size-3.5" aria-hidden />} title={t('bp.previewFields')} items={b.fields.map(fieldText)} />}
            {b.views.length > 0 && <PreviewGroup icon={<Filter className="size-3.5" aria-hidden />} title={t('bp.previewViews')} items={b.views.map((v) => v.name)} />}
            {b.topics.length > 0 && <PreviewGroup icon={<MessagesSquare className="size-3.5" aria-hidden />} title={t('bp.previewTopics')} hint={t('bp.previewTopicsHint')} items={b.topics.map((x) => x.title)} />}
          </div>
        )}
      </div>
    </section>
  );
}

function PreviewGroup({ icon, title, items, hint }: { icon: ReactNode; title: string; items: string[]; hint?: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
      <p className="mb-1 flex items-center gap-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
        {icon} {title}
      </p>
      {hint && <p className="mb-1 text-[11px] text-zinc-500">{hint}</p>}
      <ul className="space-y-0.5 text-sm">
        {items.map((x) => (
          <li key={x} className="truncate">
            {x}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col-reverse items-center rounded-lg bg-zinc-100 px-1 py-2 text-center dark:bg-zinc-900">
      <dt className="text-[11px] text-zinc-500">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function BlueprintSetup({ workspaceId, bpKey, summary, onDone }: { workspaceId: string; bpKey: string; summary: BlueprintSummaryDto | undefined; onDone: () => void }) {
  const lively = useLively();
  const navigate = useNavigate();
  const bp = useQuery({ queryKey: ['blueprints', workspaceId, bpKey], queryFn: () => api.get<BlueprintDto>(`/api/workspaces/${workspaceId}/blueprints/${bpKey}`), staleTime: 60 * 60_000 });
  const members = useMembers(workspaceId);
  const [name, setName] = useState('');
  const [anchors, setAnchors] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [modules, setModules] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // eine opId je geöffneter Einrichtung: Doppelklick oder Wiederholung legt kein zweites Projekt an
  const opId = useRef(newOpId());
  const b = bp.data;
  useEffect(() => {
    if (b && modules === null) setModules(b.modules.filter((m) => m.defaultOn).map((m) => m.key));
    if (b && !name) setName(b.name);
  }, [b]); // eslint-disable-line react-hooks/exhaustive-deps
  // ADR 0103: Fachrolle → Person oder Team („team:<id>“)
  const teams = useTeamNames(workspaceId);
  const setup = {
    anchors: Object.fromEntries(Object.entries(anchors).filter(([, v]) => v)),
    roles: Object.fromEntries(Object.entries(roles).filter(([, v]) => v && !v.startsWith('team:'))),
    roleTeams: Object.fromEntries(Object.entries(roles).filter(([, v]) => v?.startsWith('team:')).map(([k, v]) => [k, v.slice(5)])),
    modules: modules ?? [],
  };
  const plan = useQuery({
    queryKey: ['blueprints', workspaceId, bpKey, 'plan', setup],
    queryFn: () => api.post<BlueprintPlanDto>(`/api/workspaces/${workspaceId}/blueprints/${bpKey}/plan`, setup),
    enabled: !!b && modules !== null,
    placeholderData: (prev) => prev,
  });
  const people = (members.data?.items ?? []).filter((m) => !m.suspended && m.role !== 'guest');

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const p = await api.post<ProjectDto>(`/api/workspaces/${workspaceId}/blueprints/${bpKey}/install`, { opId: opId.current, name: name.trim(), ...setup });
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(workspaceId) });
      onDone();
      await navigate({ to: homeRoute(p), params: { projectId: p.id } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('error.generic'));
      setBusy(false);
    }
  }

  if (!b) return <p className="p-4 text-sm text-zinc-500">{t('common.loading')}</p>;
  const pl = plan.data;
  return (
    <div className="grid grid-cols-1 gap-6 p-4 sm:p-4 lg:grid-cols-[minmax(0,1fr)_22rem]" data-blueprint-setup={b.key}>
      {lively && b.coverUrl && <img src={b.coverUrl} alt="" width={2048} height={682} decoding="async" data-blueprint-cover="" className="order-first h-28 w-full rounded-xl object-cover sm:h-36 lg:col-span-2 lg:h-40" />}
      {/* Handy: erst Erklärung und Einrichten, dann die Vorschau; ab Desktop Vorschau links */}
      <div className="order-2 min-w-0 space-y-6 lg:order-1">
        <Preview b={b} />
      </div>
      <div className="order-1 min-w-0 space-y-6 lg:order-2">
      <header className="space-y-2">
        <span className="inline-flex w-fit items-center gap-2 rounded-full bg-zinc-100 px-3 py-0.5 text-xs dark:bg-zinc-800">
          {CAT_ICON[b.category]} {t(`bp.cat.${b.category}` as MessageKey)}
          {summary?.recommended && <span className="font-medium text-[var(--color-accent-text)]">· {t('bp.recommended')}</span>}
        </span>
        {/* an industry named like the category (e.g. „Bildung“) would only repeat it */}
        {(summary?.industries ?? []).some((i) => t(`bp.ind.${i}` as MessageKey) !== t(`bp.cat.${b.category}` as MessageKey)) && (
          <span className="flex flex-wrap gap-1" data-blueprint-industries="">
            {summary!.industries.filter((i) => t(`bp.ind.${i}` as MessageKey) !== t(`bp.cat.${b.category}` as MessageKey)).map((i) => (
              <span key={i} className="inline-flex items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                <Briefcase className="size-3" aria-hidden /> {t(`bp.ind.${i}` as MessageKey)}
              </span>
            ))}
          </span>
        )}
        <h3 className="text-xl font-semibold">{b.name}</h3>
        <p className="text-sm leading-relaxed">{b.purpose}</p>
        <p className="text-xs text-zinc-500">
          {b.forWhom} · {t('bp.result')}: {b.result}
        </p>
      </header>
      <dl className="grid grid-cols-3 gap-2">
        <Stat label={t('bp.statTasks')} value={b.tasks.length} />
        <Stat label={t('bp.statPages')} value={b.pages.length} />
        <Stat label={t('bp.statEvents')} value={b.events.length} />
      </dl>
      <ol className="flex flex-wrap items-center gap-1 text-xs" aria-label={t('bp.flow')}>
        {b.flow.map((f, i) => (
          <li key={f} className="flex items-center gap-1">
            <span className="rounded-full bg-zinc-100 px-2 py-1 dark:bg-zinc-800">{f}</span>
            {i < b.flow.length - 1 && <span aria-hidden className="text-zinc-400">→</span>}
          </li>
        ))}
      </ol>
      <section aria-label={t('bp.creates')} className="rounded-xl bg-zinc-100 p-3 text-sm dark:bg-zinc-800">
        <h4 className="mb-1 font-medium">{t('bp.creates')}</h4>
        {pl && (
          <p data-plan-counts="">
            {t('bp.counts', { tasks: pl.counts.tasks, pages: pl.counts.pages, folders: pl.counts.folders, areas: pl.counts.areas, milestones: pl.counts.milestones })}
            {pl.counts.forms > 0 && ` · ${t('bp.countForms', { n: pl.counts.forms })}`}
            {pl.counts.rules > 0 && ` · ${t('bp.countRules', { n: pl.counts.rules })}`}
            {pl.counts.events > 0 && ` · ${t('bp.countEvents', { n: pl.counts.events })}`}
            {(pl.counts.budget ?? 0) > 0 && ` · ${t('bp.countBudget', { n: pl.counts.budget })}`}
            {(pl.counts.resources ?? 0) > 0 && ` · ${t('bp.countResources', { n: pl.counts.resources })}`}
            {(pl.counts.runSheets ?? 0) > 0 && ` · ${t(pl.counts.runSheets === 1 ? 'bp.countRunSheet1' : 'bp.countRunSheets', { n: pl.counts.runSheets ?? 0 })}`}
            {(pl.counts.guestLists ?? 0) > 0 && ` · ${t('bp.countGuestLists', { n: pl.counts.guestLists ?? 0 })}`}
            {(pl.counts.materialLists ?? 0) > 0 && ` · ${t(pl.counts.materialLists === 1 ? 'bp.countMaterialList1' : 'bp.countMaterialLists', { n: pl.counts.materialLists ?? 0 })}`}
            {(pl.counts.goals ?? 0) + (pl.counts.risks ?? 0) > 0 && ` · ${t('bp.countGoals', { g: pl.counts.goals ?? 0, r: pl.counts.risks ?? 0 })}`}
            {(pl.counts.labels ?? 0) > 0 && ` · ${t('bp.countLabels', { n: pl.counts.labels })}`}
            {(pl.counts.fields ?? 0) > 0 && ` · ${t('bp.countFields', { n: pl.counts.fields })}`}
            {(pl.counts.views ?? 0) > 0 && ` · ${t('bp.countViews', { n: pl.counts.views })}`}
            {(pl.counts.topics ?? 0) > 0 && ` · ${t('bp.countTopics', { n: pl.counts.topics })}`}
          </p>
        )}
        <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400" data-plan-tools="">
          {/* F03: Werkzeuge aus Grundpaket UND gewählten Bausteinen – dieselbe Auflösung wie die Installation */}
          {t('bp.tools')}: {[t('tools.tasks'), ...(pl?.tools ?? b.tools).filter((x) => x !== 'overview').map((x) => t(`tools.${x}` as MessageKey)), ...((pl?.tools ?? b.tools).includes('overview') ? [t('tools.overview')] : [])].join(', ')}
        </p>
        {pl && (
          <ul className="mt-2 space-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
            {pl.notCreated.map((x) => (
              <li key={x}>– {x}</li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label={t('bp.rights')} className="flex gap-2 text-sm">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden />
        <p>
          {/* Rechtetext beginnt oft schon mit dem Profilnamen – nicht doppelt nennen */}
          {b.rightsText.startsWith(t(`bp.rights.${b.rights}` as MessageKey)) ? (
            b.rightsText
          ) : (
            <>
              <span className="font-medium">{t(`bp.rights.${b.rights}` as MessageKey)}:</span> {b.rightsText}
            </>
          )}
        </p>
      </section>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void create();
        }}
      >
        <label className="block text-sm font-medium">
          {t('bp.name')}
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required className="mt-1" />
        </label>
        {b.anchors.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="flex items-center gap-2 text-sm font-medium">
              <CalendarDays className="size-4" aria-hidden /> {t('bp.anchors')}
            </legend>
            <p className="text-xs text-zinc-500">{t('bp.anchorsHint')}</p>
            {b.anchors.map((a) => (
              <label key={a.key} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-40">{a.name}</span>
                <Input type="date" value={anchors[a.key] ?? ''} onChange={(e) => setAnchors((x) => ({ ...x, [a.key]: e.target.value }))} className="w-auto" aria-label={a.name} />
              </label>
            ))}
          </fieldset>
        )}
        {b.roles.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="flex items-center gap-2 text-sm font-medium">
              <Users className="size-4" aria-hidden /> {t('bp.roles')}
            </legend>
            <p className="text-xs text-zinc-500">{t('bp.rolesHint')}</p>
            {b.roles.map((r) => (
              <label key={r.key} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-40">{r.name}</span>
                <Select value={roles[r.key] ?? ''} onChange={(e) => setRoles((x) => ({ ...x, [r.key]: e.target.value }))} aria-label={t('bp.roleOf', { name: r.name })}>
                  <option value="">{t('bp.roleOpen')}</option>
                  <RoleOptions people={people.map((m) => ({ id: m.userId, name: m.name }))} teams={teams.data?.items ?? []} />
                </Select>
              </label>
            ))}
          </fieldset>
        )}
        {b.modules.some((m) => !m.onlyFor && !m.repeatable) && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('bp.modules')}</legend>
            {b.modules.filter((m) => !m.onlyFor && !m.repeatable).map((m) => (
              <label key={m.key} className="flex items-start gap-3 text-sm">
                <input type="checkbox" checked={!!modules?.includes(m.key)} onChange={(e) => setModules((x) => (e.target.checked ? [...(x ?? []), m.key] : (x ?? []).filter((k) => k !== m.key)))} className="mt-1 size-4 accent-[var(--color-accent)]" />
                <span>
                  <span className="block font-medium">{m.name}</span>
                  <span className="block text-zinc-600 dark:text-zinc-400">{m.summary}</span>
                  {m.bridge && <span className="block text-xs text-amber-800 dark:text-amber-300">{m.bridge}</span>}
                  {(m.tools.length > 0 || m.forms.length > 0 || m.rules.length > 0 || m.events.length > 0) && <span className="block text-xs text-zinc-500">{moduleExtras(m.tools, m.forms.length, m.rules.length, m.events.length)}</span>}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {/* ADR 0338: repeatable modules come after creation, once per run */}
        {b.modules.some((m) => m.repeatable) && (
          <div className="space-y-1 text-sm" data-repeatable-modules="">
            <p className="font-medium">{t('bp.repeatable')}</p>
            {b.modules.filter((m) => m.repeatable).map((m) => (
              <p key={m.key} className="text-zinc-600 dark:text-zinc-400">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">{m.name}</span> – {m.summary}
              </p>
            ))}
            <p className="text-xs text-zinc-500">{t('bp.repeatableHint')}</p>
          </div>
        )}
        {pl && (
          <section aria-label={t('bp.summary')} data-plan-summary="" className="space-y-2 rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800">
            <h4 className="font-medium">{t('bp.summary')}</h4>
            {pl.dated.length > 0 ? (
              <ul className="space-y-0.5">
                {pl.dated.slice(0, 6).map((d) => (
                  <li key={d.title} className="flex gap-2">
                    <span className="w-20 shrink-0 text-zinc-500">{formatDue(d.date)}</span>
                    <span className={d.milestone ? 'font-medium' : ''}>{d.title}</span>
                  </li>
                ))}
                {pl.dated.length > 6 && <li className="text-xs text-zinc-500">{t('bp.moreDates', { n: pl.dated.length - 6 })}</li>}
              </ul>
            ) : null}
            {pl.planned > 0 && <p className="text-xs text-zinc-500">{t('bp.planned', { n: pl.planned })}</p>}
            {pl.past.length > 0 && <p className="text-xs text-amber-800 dark:text-amber-300">{t('bp.past', { n: pl.past.length })}</p>}
            {pl.members.length > 0 && <p className="text-xs">{t('bp.members', { names: pl.members.map((m) => `${m.name} (${m.roles.join(', ')})`).join(', ') })}</p>}
            {pl.openRoles.length > 0 && <p className="text-xs text-zinc-500">{t('bp.openRoles', { roles: pl.openRoles.join(', ') })}</p>}
          </section>
        )}
        {/* Ergänzungsbericht: Fähigkeiten – vorhandene genutzt, geplante nur als geplant (nie als fertige Funktion) */}
        {b.capabilities.length > 0 && (
          <section aria-label={t('bp.capabilities')} className="space-y-1 text-xs" data-capabilities="">
            {b.capabilities.filter((c) => c.state === 'available').length > 0 && (
              <ul className="space-y-0.5">
                {b.capabilities
                  .filter((c) => c.state === 'available')
                  .map((c) => (
                    <li key={c.key} data-capability={c.key}>
                      <span className="font-medium">{t(`bp.cap.${c.key}` as MessageKey)}</span> – {c.note}
                    </li>
                  ))}
              </ul>
            )}
            {b.capabilities.some((c) => c.state === 'planned') && (
              <ul className="space-y-0.5 text-zinc-500" aria-label={t('bp.plannedCaps')}>
                {b.capabilities
                  .filter((c) => c.state === 'planned')
                  .map((c) => (
                    <li key={c.key} data-capability-planned={c.key}>
                      {t('bp.plannedCap', { name: t(`bp.cap.${c.key}` as MessageKey) })} {c.note}
                    </li>
                  ))}
              </ul>
            )}
          </section>
        )}
        {b.manual.length > 0 && (
          <ul className="space-y-1 text-xs text-zinc-500" aria-label={t('bp.manual')}>
            {b.manual.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
          <Check className="size-4" aria-hidden /> {t('bp.create')}
        </Button>
      </form>
      </div>
    </div>
  );
}

