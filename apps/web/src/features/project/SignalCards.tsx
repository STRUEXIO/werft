import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, CalendarDays, Clock, Goal, Library, SlidersHorizontal, UserRoundSearch, Wallet, X } from 'lucide-react';
import type { OverviewCard, ProjectDto, ProjectSignalsDto, SignalCardDto, SignalItemDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { formatDue, t, today, type MessageKey } from '../../i18n/index.js';
import { queryClient, useMe, useSignals } from '../../platform/queries.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { snoozeStep, useSnoozedSteps } from './NextSteps.js';
import { updateProject } from './projectActions.js';

/**
 * 0.155 (ADR 0157): Signale der Werkzeuge – gemeinsame Karten für alle im Projekt (getrennt vom persönlichen „Jetzt
 * wichtig“). Nur gefüllte Karten; jede Zahl klappt zu genau den betroffenen Inhalten auf, jede Zeile öffnet ihren Inhalt.
 * Zurückstellen ist persönlich (wie bei „Jetzt wichtig“) und ändert nichts am Projekt.
 */
const ICON: Record<OverviewCard, typeof Clock> = { schedule: CalendarDays, budget: Wallet, time: Clock, docs: Library, goals: Goal, people: UserRoundSearch };
const SHOWN = 3;

const keyOf = (c: OverviewCard, x: SignalItemDto) => `signal:${c}:${x.kind}:${x.id}:${x.reasons.map((r) => `${r.reason}${r.n ?? ''}`).join(',')}`;

/** Einzahl über einen eigenen Schlüssel `…1` (falls vorhanden): „1 Zusage offen“ statt „1 Zusagen offen“ */
const tn = (key: string, n: number, vars: Record<string, string | number> = {}) => {
  const one = `${key}1` as MessageKey;
  return n === 1 && t(one) !== one ? t(one, { n, ...vars }) : t(key as MessageKey, { n, ...vars });
};

export function reasonText(x: SignalItemDto): string {
  return x.reasons.map((r) => tn(`signals.reason.${r.reason}`, r.n ?? 0, { time: x.time ?? '' }).trim()).join(' · ');
}

export function SignalCards({ project, area, onOpenTask }: { project: ProjectDto; area: string; onOpenTask: (id: string) => void }) {
  const day = today();
  const q = useSignals(project.id, day, area);
  const me = useMe().data?.user.id ?? '';
  const snoozed = useSnoozedSteps(me, project.id);
  const [edit, setEdit] = useState(false);
  const navigate = useNavigate();
  const d = q.data;
  if (!d) return null;
  const lead = project.role === 'lead';
  const hidden = (c: OverviewCard) => (x: SignalItemDto) => snoozed.has(keyOf(c, x));
  // eine Karte bleibt, solange (nach dem Zurückstellen) etwas sichtbar ist oder weitere Teile nachzuladen sind
  const cards = d.signals.filter((c) => c.items.some((x) => !hidden(c.card)(x)) || c.total > c.items.length);
  // Kleines Projekt: keine Karte, kein Rahmen. Die Leitung findet „Übersicht anpassen“, sobald es etwas zu wählen gibt.
  if (!cards.length && !(lead && d.available.length)) return null;
  const pid = project.id;
  const open = (x: SignalItemDto) => {
    if (x.kind === 'role' && x.target?.kind === 'task') return onOpenTask(x.target.id);
    rememberReturn(pid);
    const params = { projectId: pid };
    if (x.kind === 'event' || x.kind === 'role') void navigate({ to: '/p/$projectId/termine', params, search: { termin: x.target?.id ?? x.id } });
    else if (x.kind === 'shift') void navigate({ to: '/p/$projectId/einsaetze', params, search: { einsatz: x.id } });
    else if (x.kind === 'line') void navigate({ to: '/p/$projectId/budget', params, search: { position: x.id } });
    else if (x.kind === 'report') void navigate({ to: '/p/$projectId/zeit', params, search: { bereich: 'nachweise' } });
    else if (x.kind === 'page') void navigate({ to: '/p/$projectId/notizen', params, search: { seite: x.id } });
    else if (x.kind === 'goal') void navigate({ to: '/p/$projectId/ziele', params, search: { ziel: x.id } });
    else if (x.kind === 'risk') void navigate({ to: '/p/$projectId/ziele', params, search: { risiko: x.id } });
  };
  // ADR 0168 (W2): Handlung zum Signal – öffnet den bestehenden Weg (mit Vorschau), bucht oder ändert nichts selbst
  const act = (x: SignalItemDto) => {
    if (x.action === 'costs') {
      rememberReturn(pid);
      void navigate({ to: '/p/$projectId/zeit', params: { projectId: pid }, search: { bereich: 'nachweise', kosten: x.id } });
    } else open(x);
  };
  return (
    <section aria-label={t('signals.title')} data-signals="" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-zinc-600 dark:text-zinc-400">{t('signals.title')}</h2>
        {/* gemeinsame Projektkarte ≠ persönliche Empfehlung („Jetzt wichtig“ ist „Für dich“) */}
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300" data-signals-shared="">
          {t('signals.shared')}
        </span>
        {lead && d.available.length > 0 && (
          <button type="button" onClick={() => setEdit(true)} className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-signals-customize="">
            <SlidersHorizontal className="size-4" aria-hidden /> {t('signals.customize')}
          </button>
        )}
      </div>
      {!cards.length ? (
        <p className="text-sm text-zinc-500" data-signals-empty="">
          {d.cards.length ? t('signals.empty') : t('signals.noneChosen')}
        </p>
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
          {cards.map((c) => (
            <SignalCard key={`${c.card}:${c.total}`} c={c} hidden={hidden(c.card)} more={(offset) => api.get<ProjectSignalsDto>(`/api/projects/${pid}/signals?today=${day}&card=${c.card}&offset=${offset}${area !== 'alle' ? `&area=${encodeURIComponent(area)}` : ''}`)} open={open} act={act} snooze={(x) => snoozeStep(me, pid, keyOf(c.card, x))} />
          ))}
        </div>
      )}
      {edit && <CustomizeSheet project={project} available={d.available} cards={d.cards} configured={d.configured} onClose={() => setEdit(false)} />}
    </section>
  );
}

function SignalCard({ c, hidden, more, open, act, snooze }: { c: SignalCardDto; hidden: (x: SignalItemDto) => boolean; more: (offset: number) => Promise<ProjectSignalsDto>; open: (x: SignalItemDto) => void; act: (x: SignalItemDto) => void; snooze: (x: SignalItemDto) => void }) {
  const [all, setAll] = useState(false);
  // G156-01: weitere Teile desselben Bestands nachladen – die ganze Arbeit bleibt aus der Karte erreichbar
  const [extra, setExtra] = useState<SignalItemDto[]>([]);
  const [busy, setBusy] = useState(false);
  // W2: Bestand hat sich zwischen Zahl und Nachladen geändert – erklären statt eine alte Zahl zu erzwingen
  const [changed, setChanged] = useState<{ was: number; now: number } | null>(null);
  const loaded = [...c.items, ...extra.filter((x) => !c.items.some((y) => y.kind === x.kind && y.id === x.id))];
  const items = loaded.filter((x) => !hidden(x));
  const Icon = ICON[c.card];
  const shown = all ? items : items.slice(0, SHOWN);
  const rest = Math.max(0, c.total - loaded.length);
  const n = items.length + rest;
  const loadMore = () => {
    setBusy(true);
    void more(loaded.length).then(
      (r) => {
        const part = r.signals.find((x) => x.card === c.card);
        setExtra((e) => [...e, ...(part?.items ?? [])]);
        if ((part?.total ?? 0) !== c.total) setChanged({ was: c.total, now: part?.total ?? 0 });
        setAll(true);
        setBusy(false);
      },
      () => setBusy(false),
    );
  };
  return (
    <section aria-label={t(`signals.card.${c.card}` as MessageKey)} data-signal-card={c.card} className="rounded-2xl border border-zinc-200 p-3 dark:border-zinc-800">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <Icon className="size-4 shrink-0 text-zinc-500" aria-hidden />
        <span className="min-w-0 flex-1">{t(`signals.card.${c.card}` as MessageKey)}</span>
        <span className="text-xs font-normal text-zinc-500 tabular-nums" data-signal-count={n}>
          {tn(`signals.count.${c.card}`, n)}
        </span>
      </h3>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {shown.map((x) => (
          <li key={`${x.kind}:${x.id}`} data-signal-item={x.kind} className="flex items-start gap-1 py-1">
            <button type="button" onClick={() => open(x)} className="min-h-10 min-w-0 flex-1 py-1 text-left text-sm hover:underline">
              <span className="font-medium">{x.title}</span>
              {x.target && <span className="text-zinc-500"> · {x.target.title}</span>}
              <span className="mt-0.5 block text-xs text-zinc-600 dark:text-zinc-400" data-signal-reasons="">
                {[x.day && !x.reasons.some((r) => r.reason === 'today' || r.reason === 'tomorrow') ? formatDue(x.day) : '', reasonText(x)].filter(Boolean).join(' · ')}
              </span>
            </button>
            {x.action && (
              <button type="button" onClick={() => act(x)} className="min-h-10 shrink-0 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-signal-action={x.action}>
                {t(`signals.action.${x.action}` as MessageKey)}
              </button>
            )}
            <button
              type="button"
              onClick={() => snooze(x)}
              aria-label={t('steps.later', { title: x.title })}
              title={t('steps.laterHint')}
              className="grid size-10 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
            >
              <X className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {changed && (
        <p role="status" className="mt-1 text-xs text-amber-800 dark:text-amber-300" data-signal-changed="">
          {t('signals.changed', { was: changed.was, now: changed.now })}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {items.length > SHOWN && (
          <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="mt-1 min-h-10 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-signal-all="">
            {all ? t('steps.less') : t('steps.all', { n: items.length })}
          </button>
        )}
        {rest > 0 && (all || items.length <= SHOWN) && (
          <button type="button" disabled={busy} onClick={loadMore} className="mt-1 min-h-10 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800" data-signal-more="">
            {t('signals.loadMore', { n: rest })}
          </button>
        )}
      </div>
    </section>
  );
}

/** „Übersicht anpassen“ (nur Leitung): Karten ein/aus, Reihenfolge, zurücksetzen. Ändert weder Werkzeug noch Rechte. */
function CustomizeSheet({ project, available, cards, configured, onClose }: { project: ProjectDto; available: OverviewCard[]; cards: OverviewCard[]; configured: boolean; onClose: () => void }) {
  const [order, setOrder] = useState<OverviewCard[]>(() => [...cards, ...available.filter((c) => !cards.includes(c))]);
  const [on, setOn] = useState<Set<OverviewCard>>(() => new Set(cards));
  const move = (i: number, d: -1 | 1) => setOrder((o) => {
    const n = [...o];
    [n[i], n[i + d]] = [n[i + d]!, n[i]!];
    return n;
  });
  const save = (value: OverviewCard[] | null) => {
    updateProject(project, { overviewCards: value }, { overviewCards: value });
    window.setTimeout(() => void queryClient.invalidateQueries({ queryKey: ['p', project.id, 'signals'] }), 400);
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={t('signals.customize')}>
      <div className="space-y-3 text-sm" data-signals-sheet="">
        <p className="text-zinc-600 dark:text-zinc-400">{t('signals.customizeHint')}</p>
        <ul className="space-y-1">
          {order.map((c, i) => {
            const Icon = ICON[c];
            return (
              <li key={c} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2 dark:border-zinc-800" data-signal-choice={c}>
                <label className="flex min-h-11 flex-1 items-center gap-2">
                  <input type="checkbox" className="size-5" checked={on.has(c)} onChange={(e) => setOn((s) => { const n = new Set(s); if (e.target.checked) n.add(c); else n.delete(c); return n; })} />
                  <Icon className="size-4 text-zinc-500" aria-hidden />
                  {t(`signals.card.${c}` as MessageKey)}
                </label>
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('signals.up', { name: t(`signals.card.${c}` as MessageKey) })} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">
                  <ArrowUp className="size-4" aria-hidden />
                </button>
                <button type="button" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={t('signals.down', { name: t(`signals.card.${c}` as MessageKey) })} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">
                  <ArrowDown className="size-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => save(order.filter((c) => on.has(c)))} data-signals-save="">
            {t('common.save')}
          </Button>
          {configured && (
            <Button variant="ghost" onClick={() => save(null)} data-signals-reset="">
              {t('signals.reset')}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
