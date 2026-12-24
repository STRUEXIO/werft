import '../../i18n/deLazy.js';
import { createContext, lazy, Suspense, useContext, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, FolderOpen, Link2, Mail, Maximize2, Phone, Timer, Vote } from 'lucide-react';
import { addDays } from '@werft/domain';
import type { BudgetDto, ContactDto, FileDto, FileQueryResultDto, GoalsDto, IntakePageDto, OverviewWidget, PollsDto, ProjectDto, ProjectMemberDto, ResourcesDto, TimeOverviewDto } from '@werft/contracts';
import { formatAt, formatDue, formatWhen, locale, t, today as todayLocal, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { useRights } from '../../platform/rights.js';
import { Avatar } from '../../ui/ViewSwitch.js';
import { ACCENT_FROM, ACCENT_SOFT, ACCENT_TO, DANGER, Meter } from '../../ui/charts.js';
import { WidgetShell } from '../lobby/widgets/LobbyWidgets.js';

const Preview = lazy(() => import('../files/FilePreview.js').then((m) => ({ default: m.Preview })));
const FilePreview = lazy(() => import('../files/FilePreview.js').then((m) => ({ default: m.FilePreview })));

/**
 * ADR 0335: Widgets aus den Werkzeugen des Projekts (Stufe 2). Jedes Widget lädt über die bestehenden Schnittstellen –
 * mit den Rechten der lesenden Person. Ohne Werkzeug oder ohne Zugriff (403/404) bleibt das Widget unsichtbar.
 */
export const OverviewCtx = createContext<{ members: ProjectMemberDto[]; meId: string }>({ members: [], meId: '' });

type Kind = 'file' | 'files' | 'links' | 'team' | 'contacts' | 'shifts' | 'intake' | 'budget' | 'goals' | 'polls' | 'time';
type W<K extends Kind> = Extract<OverviewWidget, { kind: K }>;
type Props<K extends Kind> = { project: ProjectDto; w: W<K>; title: string; icon: typeof FileText };

const denied = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404);
const LIST = 'divide-y divide-zinc-100 dark:divide-zinc-800';
const ROW = 'flex min-h-11 w-full items-center gap-3 rounded-lg py-2 text-left text-sm hover:text-[var(--color-accent-text)]';

function Shell({ w, title, icon, children }: { w: OverviewWidget; title: string; icon: typeof FileText; children: ReactNode }) {
  return (
    <WidgetShell widget={{ ...w, width: 'full' }} title={title} icon={icon}>
      {children}
    </WidgetShell>
  );
}

/** Laden, Fehler und „kein Zugriff“ einheitlich */
function State({ q, children }: { q: { isLoading: boolean; isError: boolean }; children: () => ReactNode }) {
  if (q.isLoading) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  if (q.isError) return <p className="text-sm text-zinc-500">{t('lw.error')}</p>;
  return <>{children()}</>;
}

function More({ to, children }: { to: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={to} className="-ml-2 mt-2 inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
      {children}
    </button>
  );
}

const Empty = ({ k }: { k: MessageKey }) => <p className="text-sm text-zinc-500">{t(k)}</p>;

/* ---------- Datei (eingebettet) ---------- */

export function FileWidget({ project, w, title, icon }: Props<'file'>) {
  const rights = useRights();
  const { members } = useContext(OverviewCtx);
  const navigate = useNavigate();
  const [big, setBig] = useState(false);
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'file', w.fileId], queryFn: () => api.get<FileDto>(`/api/files/${w.fileId}`), enabled: !!w.fileId, retry: false });
  if (!w.fileId) return rights.lead ? <Shell w={w} title={title} icon={icon}><Empty k="pw.file.choose" /></Shell> : null;
  if (q.isError && denied(q.error)) return null;
  const f = q.data;
  const where = () => f && void navigate({ to: '/p/$projectId/dateien', params: { projectId: project.id }, search: { ...(f.folderId ? { ordner: f.folderId } : {}), datei: f.id } });
  return (
    <Shell w={w} title={w.title?.trim() || f?.name || title} icon={icon}>
      <State q={q}>
        {() =>
          f && (
            <div data-pw-file="">
              {f.link ? (
                <a href={f.link} target="_blank" rel="noopener noreferrer" className={ROW}>
                  <Link2 className="size-4 shrink-0" aria-hidden />
                  <span className="min-w-0 truncate">{f.link}</span>
                  <ExternalLink className="ml-auto size-4 shrink-0" aria-hidden />
                </a>
              ) : (
                <button type="button" onClick={() => setBig(true)} className="block max-h-96 w-full overflow-hidden rounded-lg text-left" aria-label={t('pw.file.enlarge')}>
                  <Suspense fallback={<p className="text-sm text-zinc-500">{t('lw.loading')}</p>}>
                    <Preview file={f} />
                  </Suspense>
                </button>
              )}
              <div className="mt-2 flex flex-wrap gap-x-2">
                {!f.link && (
                  <More to={() => setBig(true)}>
                    <Maximize2 className="size-4" aria-hidden /> {t('pw.file.enlarge')}
                  </More>
                )}
                <More to={where}>
                  <FolderOpen className="size-4" aria-hidden /> {t('pw.file.where')}
                </More>
              </div>
              {big && (
                <Suspense fallback={null}>
                  <FilePreview file={f} members={members} onClose={() => setBig(false)} />
                </Suspense>
              )}
            </div>
          )
        }
      </State>
    </Shell>
  );
}

/* ---------- Dateiliste ---------- */

export function FilesWidget({ project, w, title, icon }: Props<'files'>) {
  const navigate = useNavigate();
  const qs = w.folderId ? `scope=folder&folder=${w.folderId}` : 'scope=project';
  const sort = w.sort === 'updated' ? 'sort=updated&dir=desc' : 'sort=name&dir=asc';
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'files', w.folderId, w.sort, w.limit], queryFn: () => api.get<FileQueryResultDto>(`/api/projects/${project.id}/files/query?${qs}&${sort}&limit=${w.limit}`), retry: false });
  if (q.isError && denied(q.error)) return null;
  const open = (f?: FileDto) => void navigate({ to: '/p/$projectId/dateien', params: { projectId: project.id }, search: f ? { ...(f.folderId ? { ordner: f.folderId } : {}), datei: f.id } : w.folderId ? { ordner: w.folderId } : {} });
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-files="">
            {!q.data?.files.length ? (
              <Empty k="pw.files.empty" />
            ) : (
              <ul className={LIST}>
                {q.data.files.map((f) => (
                  <li key={f.id}>
                    <button type="button" className={ROW} onClick={() => (f.link ? window.open(f.link, '_blank', 'noopener') : open(f))}>
                      {f.link ? <Link2 className="size-4 shrink-0 text-zinc-500" aria-hidden /> : <FileText className="size-4 shrink-0 text-zinc-500" aria-hidden />}
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      <span className="shrink-0 text-xs text-zinc-500">{formatWhen(f.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <More to={() => open()}>{t('pw.files.open')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Links (aus der Ablage) ---------- */

const host = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return u;
  }
};

export function LinksWidget({ project, w, title, icon }: Props<'links'>) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'links', w.limit], queryFn: () => api.get<FileQueryResultDto>(`/api/projects/${project.id}/files/query?scope=project&link=1&sort=name&dir=asc&limit=${w.limit}`), retry: false });
  if (q.isError && denied(q.error)) return null;
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-links="">
            {!q.data?.files.length ? (
              <Empty k="pw.links.empty" />
            ) : (
              <ul className={LIST}>
                {q.data.files.map((f) => (
                  <li key={f.id}>
                    <a href={f.link ?? '#'} target="_blank" rel="noopener noreferrer" className={ROW}>
                      <Link2 className="size-4 shrink-0 text-zinc-500" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{f.name.replace(/\.url$/i, '')}</span>
                        <span className="block truncate text-xs text-zinc-500">{f.link ? host(f.link) : ''}</span>
                      </span>
                      <ExternalLink className="size-4 shrink-0 text-zinc-400" aria-hidden />
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <More to={() => void navigate({ to: '/p/$projectId/dateien', params: { projectId: project.id } })}>{t('pw.links.manage')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Team ---------- */

export function TeamWidget({ w, title, icon }: Props<'team'>) {
  const { members } = useContext(OverviewCtx);
  const order = { lead: 0, member: 1, guest: 2 } as Record<string, number>;
  const list = [...members].sort((a, b) => (order[a.role] ?? 3) - (order[b.role] ?? 3) || a.name.localeCompare(b.name, locale));
  return (
    <Shell w={w} title={title} icon={icon}>
      {!list.length ? (
        <Empty k="pw.team.empty" />
      ) : (
        <ul className="grid gap-x-4 gap-y-2 sm:grid-cols-2" data-pw-team="">
          {list.slice(0, 24).map((m) => (
            <li key={m.userId} className="flex min-w-0 items-center gap-3 py-1">
              <Avatar name={m.name} src={m.image} size="sm" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{m.name}</span>
                <span className="block truncate text-xs text-zinc-500">{t(`pw.role.${m.role}` as MessageKey)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

/* ---------- Kontakte ---------- */

export function ContactsWidget({ project, w, title, icon }: Props<'contacts'>) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['p', project.id, 'people', 'list', ''], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${project.id}/people`), retry: false });
  if (q.isError && denied(q.error)) return null;
  const all = q.data?.items ?? [];
  const list = w.contactIds.length ? w.contactIds.map((id) => all.find((c) => c.id === id)).filter((c): c is ContactDto => !!c) : all.slice(0, 6);
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-contacts="">
            {!list.length ? (
              <Empty k="pw.contacts.empty" />
            ) : (
              <ul className={LIST}>
                {list.map((c) => (
                  <li key={c.id} className="flex min-w-0 items-center gap-3 py-2">
                    <Avatar name={c.name} src={c.photoUrl} size="md" />
                    <button type="button" className="min-w-0 flex-1 text-left hover:text-[var(--color-accent-text)]" onClick={() => void navigate({ to: '/p/$projectId/personen', params: { projectId: project.id }, search: { kontakt: c.id } })}>
                      <span className="block truncate text-sm font-medium">{c.name}</span>
                      <span className="block truncate text-xs text-zinc-500">{[c.functionLabel, c.organization].filter(Boolean).join(' · ')}</span>
                    </button>
                    {(c.phone || c.mobile) && (
                      <a href={`tel:${(c.mobile || c.phone)!.replace(/\s/g, '')}`} className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('pw.contacts.call', { name: c.name })}>
                        <Phone className="size-4" aria-hidden />
                      </a>
                    )}
                    {c.email && (
                      <a href={`mailto:${c.email}`} className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('pw.contacts.mail', { name: c.name })}>
                        <Mail className="size-4" aria-hidden />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <More to={() => void navigate({ to: '/p/$projectId/personen', params: { projectId: project.id } })}>{t('pw.contacts.all')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Einsatzplan ---------- */

export function ShiftsWidget({ project, w, title, icon }: Props<'shifts'>) {
  const navigate = useNavigate();
  const { meId } = useContext(OverviewCtx);
  const from = todayLocal();
  const to = addDays(from, w.days);
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'shifts', from, w.days], queryFn: () => api.get<ResourcesDto>(`/api/projects/${project.id}/resources?from=${from}&to=${to}`), retry: false, refetchInterval: 60_000 });
  if (q.isError && denied(q.error)) return null;
  const now = Date.now();
  const list = (q.data?.shifts ?? [])
    .filter((s) => s.state !== 'declined' && Date.parse(s.endAt) > now && (!w.mine || s.userId === meId))
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const live = list.find((s) => Date.parse(s.startAt) <= now);
  const focus = live ?? list[0];
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-shifts="">
            {!list.length ? (
              <Empty k={w.mine ? 'pw.shifts.emptyMine' : 'pw.shifts.empty'} />
            ) : (
              <ul className="space-y-2">
                {list.slice(0, 8).map((s) => {
                  const hot = s.id === focus?.id;
                  return (
                    <li key={s.id}>
                      <button type="button" onClick={() => void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: project.id }, search: { einsatz: s.id } })} className={`block w-full rounded-xl border p-3 text-left text-sm ${hot ? 'border-[var(--color-accent-text)] bg-zinc-50 dark:bg-zinc-800' : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800'}`} data-pw-shift={hot ? (live ? 'live' : 'next') : ''}>
                        {hot && <span className="mb-1 inline-block rounded-full bg-[var(--color-accent-text)] px-2 text-xs font-semibold text-white">{t(live ? 'pw.shifts.live' : 'pw.shifts.next')}</span>}
                        <span className="block font-medium">{s.title}</span>
                        <span className="block text-xs text-zinc-500">
                          {formatAt(s.startAt)} – {s.endTime}
                          {s.location ? ` · ${s.location}` : ''}
                        </span>
                        <span className="block text-xs text-zinc-500">{s.userName ?? t('pw.shifts.open')}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <More to={() => void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: project.id } })}>{t('pw.shifts.all')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Eingang ---------- */

export function IntakeWidget({ project, w, title, icon }: Props<'intake'>) {
  const navigate = useNavigate();
  const { meId } = useContext(OverviewCtx);
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'intake', w.filter], queryFn: () => api.get<IntakePageDto>(`/api/projects/${project.id}/intake${w.filter === 'new' ? '?state=new' : ''}`), retry: false, refetchInterval: 60_000 });
  if (q.isError && denied(q.error)) return null;
  const done = (s: string) => s === 'closed' || s === 'spam';
  const items = (q.data?.items ?? []).filter((x) => (w.filter === 'all' ? x.state !== 'spam' : w.filter === 'mine' ? x.assigneeId === meId && !done(x.state) : !done(x.state))).slice(0, w.limit);
  const c = q.data?.counts;
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-intake="">
            {c && (
              <p className="mb-2 flex flex-wrap gap-2 text-xs">
                {(['new', 'clarify', 'assigned'] as const).map((s) => (
                  <span key={s} className="rounded-full bg-zinc-100 px-2 py-0.5 dark:bg-zinc-800">
                    {t(`pw.intake.${s}` as MessageKey)} <b>{c[s]}</b>
                  </span>
                ))}
              </p>
            )}
            {!items.length ? (
              <Empty k="pw.intake.empty" />
            ) : (
              <ul className={LIST}>
                {items.map((x) => (
                  <li key={x.id}>
                    <button type="button" className={ROW} onClick={() => void navigate({ to: '/p/$projectId/eingang', params: { projectId: project.id }, search: { vorgang: x.id } })}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{x.subject || t('pw.intake.noSubject')}</span>
                        <span className="block truncate text-xs text-zinc-500">
                          {[x.senderName ?? x.formTitle, formatWhen(x.receivedAt)].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {x.state === 'new' && <span className="size-2 shrink-0 rounded-full bg-[var(--color-accent-text)]" aria-label={t('pw.intake.new')} />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <More to={() => void navigate({ to: '/p/$projectId/eingang', params: { projectId: project.id } })}>{t('pw.intake.all')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Budget ---------- */

export function BudgetWidget({ project, w, title, icon }: Props<'budget'>) {
  const rights = useRights();
  const navigate = useNavigate();
  const allowed = rights.edit && !rights.guest;
  const q = useQuery({ queryKey: ['p', project.id, 'budget', 'overview'], queryFn: () => api.get<BudgetDto>(`/api/projects/${project.id}/budget`), enabled: allowed, retry: false });
  if (!allowed || (q.isError && denied(q.error))) return null;
  const s = q.data?.totals;
  const cur = new Intl.NumberFormat(locale, { style: 'currency', currency: q.data?.currency || 'EUR', maximumFractionDigits: 0 });
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() =>
          s && (
            <div data-pw-budget="">
              {!s.planCents && !s.actualCents ? (
                <Empty k="pw.budget.empty" />
              ) : (
                <>
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className={`text-2xl font-semibold ${s.availableCents < 0 ? 'text-red-700 dark:text-red-400' : ''}`}>{cur.format(s.actualCents / 100)}</span>
                    <span className="text-sm text-zinc-500">{t('glance.budgetOf', { plan: cur.format(s.planCents / 100) })}</span>
                  </p>
                  <Meter className="mt-2" height="h-2.5" max={Math.max(s.planCents, s.actualCents + s.openCommittedCents)} parts={[{ key: 'actual', value: s.actualCents, color: s.availableCents < 0 ? `linear-gradient(90deg, ${DANGER}, #f87171)` : `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})`, label: t('budget.actual') }, { key: 'open', value: s.openCommittedCents, color: ACCENT_SOFT, label: t('budget.open') }]} />
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <dt className="text-xs text-zinc-500">{t('pw.budget.open')}</dt>
                      <dd className="font-medium">{cur.format(s.openCommittedCents / 100)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-zinc-500">{t('pw.budget.available')}</dt>
                      <dd className={`font-medium ${s.availableCents < 0 ? 'text-red-700 dark:text-red-400' : ''}`}>{cur.format(s.availableCents / 100)}</dd>
                    </div>
                  </dl>
                </>
              )}
              <More to={() => void navigate({ to: '/p/$projectId/budget', params: { projectId: project.id } })}>{t('pw.budget.all')}</More>
            </div>
          )
        }
      </State>
    </Shell>
  );
}

/* ---------- Ziele und Risiken ---------- */

export function GoalsWidget({ project, w, title, icon }: Props<'goals'>) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['p', project.id, 'goals'], queryFn: () => api.get<GoalsDto>(`/api/projects/${project.id}/goals`), retry: false });
  if (q.isError && denied(q.error)) return null;
  const goals = (q.data?.goals ?? []).filter((g) => g.state === 'open').slice(0, 5);
  const risks = (q.data?.risks ?? []).filter((r) => r.state !== 'closed').sort((a, b) => b.probability * b.severity - a.probability * a.severity).slice(0, 5);
  const go = (search: { ziel?: string; risiko?: string }) => void navigate({ to: '/p/$projectId/ziele', params: { projectId: project.id }, search });
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div className="space-y-4" data-pw-goals="">
            {w.show !== 'risks' && (
              <div>
                <h3 className="mb-1 text-xs font-semibold text-zinc-500">{t('pw.goals.goals')}</h3>
                {!goals.length ? (
                  <Empty k="pw.goals.noGoals" />
                ) : (
                  <ul className="space-y-2">
                    {goals.map((g) => {
                      const has = g.target !== null && g.current !== null;
                      const base = g.baseline ?? 0;
                      const pct = has && g.target !== base ? Math.max(0, Math.min(100, Math.round(((g.current!.value - base) / (g.target! - base)) * 100))) : null;
                      return (
                        <li key={g.id}>
                          <button type="button" className="block w-full rounded-lg py-1 text-left text-sm hover:text-[var(--color-accent-text)]" onClick={() => go({ ziel: g.id })}>
                            <span className="flex items-baseline gap-2">
                              <span className="min-w-0 flex-1 truncate font-medium">{g.title}</span>
                              {has && <span className="shrink-0 text-xs text-zinc-500">{g.current!.value} / {g.target} {g.unit ?? ''}</span>}
                            </span>
                            {pct !== null && <Meter className="mt-1" height="h-2" max={100} parts={[{ key: 'p', value: pct, color: `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})`, label: `${pct} %` }]} />}
                            {g.dueDate && <span className="block text-xs text-zinc-500">{formatDue(g.dueDate)}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            {w.show !== 'goals' && (
              <div>
                <h3 className="mb-1 text-xs font-semibold text-zinc-500">{t('pw.goals.risks')}</h3>
                {!risks.length ? (
                  <Empty k="pw.goals.noRisks" />
                ) : (
                  <ul className={LIST}>
                    {risks.map((r) => {
                      const score = r.probability * r.severity;
                      const tone = score >= 6 ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300' : score >= 3 ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
                      return (
                        <li key={r.id}>
                          <button type="button" className={ROW} onClick={() => go({ risiko: r.id })}>
                            <span className={`grid h-6 min-w-8 shrink-0 place-items-center rounded-full px-2 text-xs font-semibold ${tone}`} title={t('pw.goals.score')}>{score}</span>
                            <span className="min-w-0 flex-1 truncate">{r.title}</span>
                            {r.reviewDue && <span className="shrink-0 text-xs text-red-700 dark:text-red-400">{t('pw.goals.review')}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            <More to={() => go({})}>{t('pw.goals.all')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Abstimmungen ---------- */

export function PollsWidget({ project, w, title, icon }: Props<'polls'>) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['p', project.id, 'polls'], queryFn: () => api.get<PollsDto>(`/api/projects/${project.id}/polls`), retry: false });
  if (q.isError && denied(q.error)) return null;
  const open = (q.data?.items ?? []).filter((p) => p.state === 'open').slice(0, 6);
  const go = (id?: string) => void navigate({ to: '/p/$projectId/abstimmungen', params: { projectId: project.id }, search: id ? { abstimmung: id } : {} });
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-polls="">
            {!open.length ? (
              <Empty k="pw.polls.empty" />
            ) : (
              <ul className={LIST}>
                {open.map((p) => (
                  <li key={p.id}>
                    <button type="button" className={ROW} onClick={() => go(p.id)}>
                      <Vote className="size-4 shrink-0 text-zinc-500" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{p.title}</span>
                        <span className="block truncate text-xs text-zinc-500">
                          {t('pw.polls.voters', { n: p.voters })}
                          {p.deadline ? ` · ${t('pw.polls.until', { when: formatAt(p.deadline) })}` : ''}
                        </span>
                      </span>
                      {p.canVote && (p.mine ? <span className="shrink-0 text-xs text-zinc-500">{t('pw.polls.voted')}</span> : <span className="shrink-0 rounded-full bg-[var(--color-accent-text)] px-2 py-0.5 text-xs font-semibold text-white">{t('pw.polls.vote')}</span>)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <More to={() => go()}>{t('pw.polls.all')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

/* ---------- Zeit ---------- */

const hours = (min: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(min / 60);

export function TimeWidget({ project, w, title, icon }: Props<'time'>) {
  const navigate = useNavigate();
  const day = todayLocal();
  const d = new Date(`${day}T12:00:00`);
  const from = w.period === 'week' ? addDays(day, -((d.getDay() + 6) % 7)) : `${day.slice(0, 8)}01`;
  const to = w.period === 'week' ? addDays(from, 6) : addDays(addDays(`${day.slice(0, 8)}01`, 32).slice(0, 8) + '01', -1);
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'time', from, to], queryFn: () => api.get<TimeOverviewDto>(`/api/projects/${project.id}/time?from=${from}&to=${to}`), retry: false });
  if (q.isError && denied(q.error)) return null;
  const rows = (q.data?.byPerson ?? []).map((r) => ({ ...r, total: r.draftMinutes + r.submittedMinutes })).sort((a, b) => b.total - a.total);
  const total = rows.reduce((n, r) => n + r.total, 0);
  const timer = q.data?.timer?.projectId === project.id ? q.data.timer : null;
  return (
    <Shell w={w} title={title} icon={icon}>
      <State q={q}>
        {() => (
          <div data-pw-time="">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-2xl font-semibold">{t('pw.time.hours', { h: hours(total) })}</span>
              <span className="text-sm text-zinc-500">{t(w.period === 'week' ? 'pw.time.week' : 'pw.time.month')}</span>
            </p>
            {timer && (
              <p className="mt-2 flex items-center gap-2 text-sm">
                <Timer className="size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
                <span className="min-w-0 truncate">{t('pw.time.running', { what: timer.taskTitle ?? timer.activity ?? '', since: formatAt(timer.startedAt) })}</span>
              </p>
            )}
            {rows.length > 1 && (
              <ul className="mt-3 space-y-1">
                {rows.slice(0, 5).map((r) => (
                  <li key={r.key} className="text-sm">
                    <span className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate">{r.label}</span>
                      <span className="shrink-0 text-xs text-zinc-500">{t('pw.time.hours', { h: hours(r.total) })}</span>
                    </span>
                    <Meter className="mt-1" height="h-2" max={rows[0]!.total || 1} parts={[{ key: r.key, value: r.total, color: `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})`, label: r.label }]} />
                  </li>
                ))}
              </ul>
            )}
            <More to={() => void navigate({ to: '/p/$projectId/zeit', params: { projectId: project.id } })}>{t('pw.time.track')}</More>
          </div>
        )}
      </State>
    </Shell>
  );
}

export const TOOL_WIDGETS = { file: FileWidget, files: FilesWidget, links: LinksWidget, team: TeamWidget, contacts: ContactsWidget, shifts: ShiftsWidget, intake: IntakeWidget, budget: BudgetWidget, goals: GoalsWidget, polls: PollsWidget, time: TimeWidget } as const;
