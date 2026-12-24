import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, LayoutList, Link2, Paperclip, Printer, Search, Sparkles } from 'lucide-react';
import { JOURNAL_ORIGINS, type JournalKind, type PublicJournalEntry, type PublicJournalInfo, type PublicJournalLink, type PublicJournalPage } from '@werft/contracts';
import { formatDue, formatWhen, t, type MessageKey, locale } from '../../i18n/index.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { MediaHtml } from '../files/MediaHtml.js';
import { kindAccent, kindColors, kindIcons, linkIcon } from '../journal/kinds.js';

/**
 * ADR 0214: Project journal via a share link - timeline with search and filters. The server determines the
 * scope; the filters here only narrow within it. The same representation is used for the receiver preview.
 */
export type JournalFilters = { q?: string; kind?: string; from?: string; until?: string; area?: string; origin?: string };
export type JournalLoader = (filters: JournalFilters, after?: string) => Promise<PublicJournalPage>;

type View = PublicJournalInfo['view'];
const TEASER = 280;
const kindLabel = (k: JournalKind) => t(`journal.kind.${k}` as MessageKey);

export function journalPeriod(from: string | null, until: string | null): string | null {
  if (!from && !until) return null;
  return [from && t('jshare.scope.from', { date: formatDue(from) }), until && t('jshare.scope.until', { date: formatDue(until) })].filter(Boolean).join(' ');
}

export function SharedJournal({ info, load, preview = false }: { info: PublicJournalInfo; load: JournalLoader; preview?: boolean }) {
  const [search, setSearch] = useState(''), [q, setQ] = useState('');
  const [kind, setKind] = useState(''), [origin, setOrigin] = useState(''), [from, setFrom] = useState(''), [until, setUntil] = useState(''), [area, setArea] = useState('');
  const [items, setItems] = useState<PublicJournalEntry[]>([]), [next, setNext] = useState<string | null>(null), [total, setTotal] = useState(0);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading'), [more, setMore] = useState(false);
  const [view, setView] = useState<View>(info.view ?? 'visual');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [allOpen, setAllOpen] = useState(false);
  const toggle = (key: string) => setOpen((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const run = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const filters: JournalFilters = { ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(from ? { from } : {}), ...(until ? { until } : {}), ...(area ? { area } : {}), ...(origin ? { origin } : {}) };
  const key = JSON.stringify(filters);

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  useEffect(() => {
    const mine = ++run.current;
    setState('loading');
    loadRef.current(JSON.parse(key) as JournalFilters).then((page) => {
      if (mine !== run.current) return;
      setItems(page.items); setNext(page.next); setTotal(page.total); setState('ok');
    }).catch(() => mine === run.current && setState('error'));
  }, [key, info]);

  async function loadMore() {
    if (!next) return;
    setMore(true);
    const mine = run.current;
    try {
      const page = await loadRef.current(filters, next);
      if (mine !== run.current) return;
      setItems((x) => [...x, ...page.items]); setNext(page.next);
    } catch {
      setState('error');
    } finally {
      setMore(false);
    }
  }

  const filtered = !!(q || kind || from || until || area || origin);
  const period = journalPeriod(info.from, info.until);
  return (
    <section className="space-y-6" data-shared-journal="">
      {(info.area || period) && (
        <p className="text-sm text-zinc-500">{[info.area && t('sjournal.area', { name: info.area }), period && t('sjournal.period', { range: period })].filter(Boolean).join(' · ')}</p>
      )}
      <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-3 print:hidden dark:border-zinc-700 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-48">
            <Search className="absolute left-3 top-3.5 size-4 text-zinc-400" aria-hidden />
            <Input className="pl-8" type="search" aria-label={t('journal.search')} placeholder={t('journal.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {info.kinds.length > 1 && (
            <Select aria-label={t('journal.kind')} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">{t('journal.allKinds')}</option>
              {info.kinds.map((k) => <option key={k} value={k}>{kindLabel(k)}</option>)}
            </Select>
          )}
          {info.links && (
            <Select aria-label={t('jorigin.label')} className="min-w-0 max-w-full" value={origin} onChange={(e) => setOrigin(e.target.value)}>
              <option value="">{t('jorigin.all')}</option>
              {JOURNAL_ORIGINS.map((o) => <option key={o} value={o}>{t(`jorigin.filter.${o}` as MessageKey)}</option>)}
            </Select>
          )}
          {info.areas && info.areas.length > 0 && (
            <Select aria-label={t('areas.title')} value={area} onChange={(e) => setArea(e.target.value)}>
              <option value="">{t('sjournal.allAreas')}</option>
              {!info.area && <option value="allgemein">{t('sjournal.general')}</option>}
              {info.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">{t('journal.from')}<Input type="date" value={from} min={info.from ?? undefined} max={info.until ?? undefined} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">{t('journal.until')}<Input type="date" value={until} min={info.from ?? undefined} max={info.until ?? undefined} onChange={(e) => setUntil(e.target.value)} /></label>
          {filtered && <Button variant="ghost" onClick={() => { setSearch(''); setQ(''); setKind(''); setOrigin(''); setFrom(''); setUntil(''); setArea(''); }}>{t('journal.resetFilters')}</Button>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div role="group" aria-label={t('sjournal.view')} className="inline-flex rounded-lg border border-zinc-200 p-0.5 dark:border-zinc-700" data-journal-view={view}>
              {(['visual', 'simple'] as const).map((v) => {
                const Icon = v === 'visual' ? Sparkles : LayoutList;
                return <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`inline-flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-medium ${view === v ? 'bg-accent text-on-accent' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}><Icon className="size-4" aria-hidden />{t(`sjournal.view.${v}`)}</button>;
              })}
            </div>
            {!preview && <Button variant="ghost" onClick={() => window.print()}><Printer className="size-4" aria-hidden />{t('sjournal.print')}</Button>}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-zinc-500" role="status">{state === 'loading' ? t('common.loading') : state === 'ok' ? (total === 1 ? t('sjournal.count1') : t('sjournal.count', { n: total })) : ''}</p>
        {view === 'visual' && items.length > 0 && <Button variant="ghost" className="print:hidden" onClick={() => { setAllOpen(!allOpen); setOpen(new Set()); }}>{allOpen ? <ChevronUp className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}{t(allOpen ? 'sjournal.collapseAll' : 'sjournal.expandAll')}</Button>}
      </div>
      {state === 'error' && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{t('error.generic')}</p>}
      {state === 'ok' && !items.length && (
        <div className="rounded-2xl border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">{filtered ? t('journal.noResults') : t('sjournal.empty')}</div>
      )}
      {view === 'visual' ? (
        <ol aria-label={t('journal.timeline')} data-journal-layout="visual">
          {items.map((x, i) => (
            <li key={x.key} data-shared-entry="">
              {monthOf(items, i) && <h2 className="mb-4 mt-2 text-sm font-semibold capitalize text-[var(--color-accent-text)] dark:text-zinc-400">{monthOf(items, i)}</h2>}
              <VisualEntry x={x} open={allOpen !== open.has(x.key)} onToggle={() => toggle(x.key)} />
            </li>
          ))}
        </ol>
      ) : (
        <div className="space-y-6" data-journal-layout="simple">
          {groups(items).map(([month, list]) => (
            <section key={month} aria-label={month}>
              <h2 className="mb-2 text-sm font-semibold capitalize text-[var(--color-accent-text)] dark:text-zinc-400">{month}</h2>
              <ol className="divide-y divide-zinc-200 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-700 dark:bg-zinc-900">
                {list.map((x) => <li key={x.key} data-shared-entry=""><SimpleEntry x={x} /></li>)}
              </ol>
            </section>
          ))}
        </div>
      )}
      {next && state === 'ok' && <Button busy={more} className="print:hidden" onClick={() => void loadMore()}>{t('journal.more')}</Button>}
    </section>
  );
}

const monthName = (day: string) => new Date(`${day.slice(0, 7)}-01T12:00:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
const monthOf = (items: PublicJournalEntry[], i: number) => (i === 0 || items[i]!.occurredOn.slice(0, 7) !== items[i - 1]!.occurredOn.slice(0, 7) ? monthName(items[i]!.occurredOn) : null);
function groups(items: PublicJournalEntry[]): [string, PublicJournalEntry[]][] {
  const out: [string, PublicJournalEntry[]][] = [];
  for (const x of items) {
    const m = monthName(x.occurredOn);
    if (out.at(-1)?.[0] === m) out.at(-1)![1].push(x);
    else out.push([m, [x]]);
  }
  return out;
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/** plain text from the server-rendered HTML – only for the rip-off, never used as HTML */
function usePlain(html: string) {
  return useMemo(() => (html ? (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim() : ''), [html]);
}

function Body({ x }: { x: PublicJournalEntry }) {
  return (
    <>
      {x.html && <MediaHtml className="werft-doc journal-text break-words" html={x.html} />}
      {!!x.files?.length && (
        <div className="space-y-1">
          <p className="flex items-center gap-1 text-xs font-medium text-zinc-500"><Paperclip className="size-3" aria-hidden />{t('sjournal.files')}</p>
          <ul className="flex flex-wrap gap-2">
            {x.files.map((f, i) => (
              <li key={i} className="max-w-full"><a href={f.downloadUrl} className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"><Download className="size-4 shrink-0" aria-hidden /><span className="truncate">{f.name}</span></a></li>
            ))}
          </ul>
        </div>
      )}
      {!!x.links?.length && (
        <div className="space-y-1">
          <p className="flex items-center gap-1 text-xs font-medium text-zinc-500"><Link2 className="size-3" aria-hidden />{t('sjournal.links')}</p>
          <ul className="flex flex-wrap gap-2">
            {x.links.map((l, i) => { const Icon = linkIcon(l.kind); return <li key={i} title={t(`link.kind.${l.kind}` as MessageKey)} className={`inline-flex max-w-full items-center gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 ${l.done ? 'line-through decoration-zinc-400' : ''}`}><Icon className="size-3.5 shrink-0 text-zinc-500" aria-label={t(`link.kind.${l.kind}` as MessageKey)} role="img" /><span className="truncate">{linkText(l)}</span></li>; })}
          </ul>
        </div>
      )}
      {x.updatedAt && <p className="text-xs text-zinc-500">{t('sjournal.edited', { when: formatWhen(x.updatedAt) })}</p>}
    </>
  );
}

const linkText = (l: PublicJournalLink) => (l.kind === 'comment' ? t('jorigin.commentOf', { title: l.taskTitle ?? l.title }) : l.key ? `${l.key} · ${l.title}` : l.title);

/** ADR 0216: Origin (“From task...”) – only text, without jumping into the project */
function Origin({ o }: { o?: PublicJournalLink | null }) {
  if (!o) return null;
  const Icon = linkIcon(o.kind);
  return (
    <p className="flex min-w-0 items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300" data-shared-origin={o.kind}>
      <Icon className="size-3.5 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
      <span className="shrink-0 font-medium">{t(`jorigin.from.${o.kind}` as MessageKey)}</span>
      <span className={`min-w-0 truncate ${o.done ? 'line-through decoration-zinc-400' : ''}`}>{linkText(o)}</span>
    </p>
  );
}

/** Graphical: colored timeline as internal, incline with “Continue reading”; printing always shows the full text */
function VisualEntry({ x, open, onToggle }: { x: PublicJournalEntry; open: boolean; onToggle: () => void }) {
  const Icon = kindIcons[x.kind];
  const plain = usePlain(x.html);
  const long = plain.length > TEASER || x.html.includes('<img') || !!x.files?.length || !!x.links?.length;
  const teaser = plain.length > TEASER ? `${plain.slice(0, TEASER).replace(/\s+\S*$/, '')} …` : plain;
  return (
    <div className="relative grid grid-cols-[2.75rem_minmax(0,1fr)] gap-3 pb-6 sm:grid-cols-[5.5rem_2.75rem_minmax(0,1fr)]">
      <time className="hidden pt-3 text-right text-sm font-medium text-zinc-500 sm:block" dateTime={x.occurredOn}>{formatDue(x.occurredOn)}</time>
      <div className="relative flex justify-center">
        <span className="absolute bottom-[-1.5rem] top-10 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden />
        <span className={`relative grid size-11 shrink-0 place-items-center rounded-full border-4 border-zinc-50 shadow-sm dark:border-zinc-950 ${kindColors[x.kind]}`}><Icon className="size-4" aria-hidden /></span>
      </div>
      <article className={`min-w-0 overflow-hidden rounded-2xl border border-l-4 border-y-zinc-200 border-r-zinc-200 bg-white shadow-sm break-inside-avoid dark:border-y-zinc-700 dark:border-r-zinc-700 dark:bg-zinc-900 ${kindAccent[x.kind]}`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-4 py-2 text-xs text-zinc-500 dark:border-zinc-800">
          <span className={`rounded-full px-2 py-1 font-medium ${kindColors[x.kind]}`}>{kindLabel(x.kind)}</span>
          <time className="sm:hidden" dateTime={x.occurredOn}>{formatDue(x.occurredOn)}</time>
          {x.area !== undefined && <span className="min-w-0 truncate">{x.area ?? t('sjournal.general')}</span>}
          {x.author && <span className="ml-auto flex items-center gap-2"><span className="grid size-6 place-items-center rounded-full bg-zinc-200 text-[0.625rem] font-semibold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200" aria-hidden>{initials(x.author)}</span><span className="hidden sm:inline">{x.author}</span></span>}
        </div>
        <div className="space-y-3 p-4">
          <h3 className="break-words text-lg font-semibold leading-snug">{x.title}</h3>
          <Origin o={x.origin} />
          {open ? <div className="space-y-3" data-entry-full=""><Body x={x} /></div> : (
            <>
              {teaser && <p className="text-sm leading-relaxed text-zinc-600 print:hidden dark:text-zinc-400">{teaser}</p>}
              <div className="hidden space-y-3 print:block"><Body x={x} /></div>
            </>
          )}
          {long && (
            <div className="flex flex-wrap items-center gap-3 print:hidden">
              <button type="button" aria-expanded={open} onClick={onToggle} className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-[var(--color-accent-text)] hover:underline">
                {open ? <ChevronUp className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}{t(open ? 'sjournal.readLess' : 'sjournal.readMore')}
              </button>
              {!open && !!x.files?.length && <span className="inline-flex items-center gap-1 text-xs text-zinc-500"><Paperclip className="size-3" aria-hidden />{t('sjournal.filesN', { n: x.files.length })}</span>}
              {!open && !!x.links?.length && <span className="inline-flex items-center gap-1 text-xs text-zinc-500"><Link2 className="size-3" aria-hidden />{t('sjournal.linksN', { n: x.links.length })}</span>}
            </div>
          )}
        </div>
      </article>
    </div>
  );
}

/** Simple: quiet list with full text, date and type left, clear dividing lines */
function SimpleEntry({ x }: { x: PublicJournalEntry }) {
  return (
    <article className="grid gap-x-6 gap-y-2 p-4 break-inside-avoid sm:grid-cols-[7rem_minmax(0,1fr)]">
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm sm:block">
        <time className="font-semibold text-zinc-800 sm:block dark:text-zinc-200" dateTime={x.occurredOn}>{formatDue(x.occurredOn)}</time>
        <span className="text-zinc-500 sm:block">{kindLabel(x.kind)}</span>
      </div>
      <div className="min-w-0 space-y-2">
        <h3 className="break-words text-base font-semibold">{x.title}</h3>
        <Origin o={x.origin} />
        {(x.area !== undefined || x.author) && <p className="text-xs text-zinc-500">{[x.area !== undefined ? x.area ?? t('sjournal.general') : null, x.author ? t('sjournal.by', { name: x.author }) : null].filter(Boolean).join(' · ')}</p>}
        <Body x={x} />
      </div>
    </article>
  );
}
