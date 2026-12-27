import { targetLabel } from './agentProviders.js';
import { useState, type ReactNode } from 'react';
import { Bot, PenLine, CodeXml, Search, CalendarDays, ChevronRight } from 'lucide-react';
import { agentIcons, agentStates, type AgentIcon, type AgentPanel } from '@werft/contracts';
import { t, formatWhen, locale } from '../../i18n/index.js';

type Profile = AgentPanel['agents'][number];
export type Look = Pick<Profile, 'icon' | 'role' | 'leadOnly' | 'dailyLimit'>;
export const blank: Look = { icon: 'bot', role: '', leadOnly: false, dailyLimit: null };
const icons = { bot: Bot, pen: PenLine, code: CodeXml, search: Search, calendar: CalendarDays };
const colors = {
  bot: 'bg-indigo-100 text-indigo-800',
  pen: 'bg-orange-100 text-orange-800',
  code: 'bg-teal-100 text-teal-800',
  search: 'bg-sky-100 text-sky-800',
  calendar: 'bg-purple-100 text-purple-800',
};
export function Avatar({ icon }: { icon: AgentIcon }) {
  const Icon = icons[icon];
  return (
    <span aria-hidden className={'inline-grid size-10 shrink-0 place-items-center rounded-xl ' + colors[icon]}>
      <Icon size={21} />
    </span>
  );
}
export function ProfileFields({ value, onChange }: { value: Look; onChange: (x: Look) => void }) {
  return (
    <div className="grid gap-3">
      <label>
        {t('agents.role')}
        <input
          className="mt-1 min-h-11 w-full rounded-lg border bg-transparent px-3"
          maxLength={64}
          value={value.role}
          onChange={(e) => onChange({ ...value, role: e.target.value })}
        />
        <span className="mt-1 block text-sm opacity-80">{t('agents.roleHelp')}</span>
      </label>
      <label>
        {t('agents.dailyLimit')}
        <input
          className="mt-1 min-h-11 w-full rounded-lg border bg-transparent px-3"
          inputMode="numeric"
          value={value.dailyLimit ?? ''}
          onChange={(e) => {
            const raw = e.target.value;
            if (/^\d{0,4}$/.test(raw)) onChange({ ...value, dailyLimit: raw === '' ? null : Number(raw) });
          }}
        />
        <span className="text-xs">{t('agents.dailyHint')}</span>
      </label>
      <fieldset>
        <legend>{t('agents.avatar')}</legend>
        <div className="mt-1 flex flex-wrap gap-1">
          {agentIcons.map((icon) => (
            <button
              type="button"
              className={'rounded-xl p-1 ' + (value.icon === icon ? 'ring-2 ring-accent' : '')}
              aria-label={t(`agents.icon.${icon}`)}
              aria-pressed={value.icon === icon}
              key={icon}
              onClick={() => onChange({ ...value, icon })}
            >
              <Avatar icon={icon} />
            </button>
          ))}
        </div>
      </fieldset>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={value.leadOnly} onChange={(e) => onChange({ ...value, leadOnly: e.target.checked })} />
        {t('agents.only')}
      </label>
    </div>
  );
}
export function EditLook({ agent, save }: { agent: Profile; save: (x: Look) => ReactNode }) {
  const [draft, setDraft] = useState<Look>({ dailyLimit: agent.dailyLimit, role: agent.role, icon: agent.icon, leadOnly: agent.leadOnly });
  return (
    <details>
      <summary className="cursor-pointer py-2">{t('agents.edit')}</summary>
      <ProfileFields value={draft} onChange={setDraft} />
      {save(draft)}
    </details>
  );
}
function day(iso: string) {
  const d = new Date(iso);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
export function AgentOverview({
  data,
  manage,
  usage,
  reviews,
  history,
  cancel,
  openTask,
}: {
  data: AgentPanel;
  reviews?: ReactNode;
  cancel?: (row: AgentPanel['runs'][number]) => ReactNode;
  history?: (row: AgentPanel['runs'][number]) => ReactNode;
  usage?: ReactNode;
  manage?: ReactNode;
  openTask: (id: string) => void;
}) {
  const [person, choose] = useState('');
  const [status, filter] = useState('');
  const [date, setDate] = useState('');
  const runs = data.runs.filter((r) => (!person || r.agentId === person) && (!status || r.state === status) && (!date || day(r.created) === date));
  const field = 'min-h-11 min-w-0 rounded-lg border bg-transparent px-2';
  const ids = new Map(data.runs.map((r) => [r.agentId, r.name]));
  for (const a of data.agents) ids.set(a.id, a.name);
  return (
    <section className="grid grid-cols-1 gap-4 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('agents.team')}</h2>
          {data.usage && <p className="text-xs opacity-75">{t('agents.quota', { ...data.usage })}</p>}
        </div>
        {manage}
      </div>
      {reviews}
      {usage}
      {!data.agents.length && <p>{t('agents.empty')}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {data.agents.map((a) => {
          const latest = data.runs.filter((r) => r.agentId === a.id).sort((x, y) => y.created.localeCompare(x.created))[0];
          const connection = a.target
            ? targetLabel(data, a.target)
            : a.expired
              ? t('agents.expired')
              : !a.confirmed
                ? t('agents.pending')
                : (a.mcp ? 'MCP' : a.codex ? 'Codex' : 'Runner') + ' · ' + t(a.online ? 'agents.online' : 'agents.offline');
          return (
            <button
              type="button"
              key={a.id}
              onClick={() => choose(person === a.id ? '' : a.id)}
              aria-pressed={person === a.id}
              className={
                'grid min-w-0 gap-2 rounded-2xl border p-4 text-left hover:shadow-sm ' +
                (person === a.id ? 'border-accent ring-1 ring-accent' : 'border-zinc-200 dark:border-zinc-700')
              }
            >
              <span className="flex items-center gap-3">
                <Avatar icon={a.icon} />
                <span className="min-w-0">
                  <strong className="block truncate">{a.name}</strong>
                  <span className="break-words text-xs opacity-75">
                    {t('agents.ai')} {a.role && ' · ' + a.role}
                  </span>
                </span>
              </span>
              <span className="break-all">{connection}</span>
              <span className="text-xs opacity-75">{t(a.leadOnly ? 'agents.only' : 'agents.editors')}</span>
              <DailyUsage agent={a} />
              {a.startOnAssign && <strong className="text-xs text-amber-800 dark:text-amber-200">{t('agents.autoOn')}</strong>}
              {a.heartbeat && (
                <span className="text-xs">
                  {t('agents.beat')} · {formatWhen(a.heartbeat)}
                </span>
              )}
              {latest && (
                <span className="text-xs">
                  {t('agents.latest')} · {formatWhen(latest.created)}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <h2 className="text-lg font-semibold">{t('agents.jobs')}</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <select aria-label={t('agents.all')} value={person} onChange={(e) => choose(e.target.value)} className={field}>
          <option value="">{t('agents.all')}</option>
          {[...ids].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label={t('agents.states')} value={status} onChange={(e) => filter(e.target.value)} className={field}>
          <option value="">{t('agents.states')}</option>
          {agentStates.map((x) => (
            <option key={x} value={x}>
              {t(`agents.${x}`)}
            </option>
          ))}
        </select>
        <input
          aria-label={t('agents.date')}
          className={field + ' col-span-2 sm:col-span-1'}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      {data.runs.length === 200 && <p>{t('agents.limit')}</p>}
      {!runs.length && <p>{t('agents.none')}</p>}
      <div className="divide-y divide-zinc-200 dark:divide-zinc-700">
        {runs.map((r) => (
          <div key={r.id} className="min-w-0">
            <button type="button" className="flex w-full items-center gap-3 py-3 text-left" onClick={() => openTask(r.taskId)}>
              <span className="min-w-0 flex-1">
                <strong className="block truncate">{r.title}</strong>
                <span className="text-xs opacity-75">
                  {r.scheduled && t('agents.scheduled') + ' · '}
                  {r.automatic && t('agents.autoLabel') + ' · '}
                  {r.name} · {new Date(r.created).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
                </span>
              </span>
              <span
                className={
                  'max-w-[42%] rounded-lg px-2 py-1 text-xs font-medium ' +
                  (['review', 'waiting'].includes(r.state)
                    ? 'bg-amber-100 text-amber-900'
                    : r.state === 'failed'
                      ? 'bg-red-100 text-red-900'
                      : 'bg-zinc-100 text-zinc-800')
                }
              >
                {t(`agents.${r.state}`)}
              </span>
              <ChevronRight size={16} />
            </button>
            {cancel?.(r)}
            {r.mine && ['accepted', 'rejected', 'review'].includes(r.state) && history?.(r)}
          </div>
        ))}
      </div>
    </section>
  );
}

export function DailyUsage({ agent }: { agent: Profile }) {
  if (agent.dailyLimit == null) return null;
  const full = agent.today >= agent.dailyLimit;
  return (
    <span className={'block text-xs ' + (full ? 'font-semibold text-amber-800 dark:text-amber-200' : '')}>
      {t('agents.dailyUsage', { used: agent.today, limit: agent.dailyLimit })}
      {full && ' · ' + t('agents.dailyFull')}
    </span>
  );
}
