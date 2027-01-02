import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CapacityRequestDto, DemandPlansDto, capacityActionInput } from '@werft/contracts';
import { addDays } from '@werft/domain';
import { locale, t } from '../../i18n/index.js';
import { ApiError, api, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { LoadError } from '../../ui/Skeleton.js';

type People = { userId: string; name: string }[];
type Action = typeof capacityActionInput._output['action'];
const states = {
  allocated: 'capacity.allocated', reserved: 'capacity.reserved', pending: 'capacity.reqPending', approved: 'capacity.reqApproved', alternative: 'capacity.reqAlternative',
  declined: 'capacity.reqDeclined', withdrawn: 'capacity.reqWithdrawn', private: 'capacity.reqPrivate',
} as const;

export function RequestActions({ ws, item, targets, projectId, people }: {
  ws: string; item: CapacityRequestDto; targets?: DemandPlansDto['targets']; projectId?: string; people?: People;
}) {
  const [teamId, setTeamId] = useState('');
  const [allowTasks, setAllowTasks] = useState(false);
  const [personId, setPersonId] = useState('');
  const [week, setWeek] = useState(addDays(item.week, 7));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function act(action: Action) {
    if (busy) return;
    const opId = newOpId();
    setBusy(true);
    setError(undefined);
    try {
      await outbox.enqueue({
        opId, projectId: projectId ?? 'settings', kind: 'capacity.request', method: 'POST',
        url: `/api/workspaces/${ws}/capacity/requests`,
        body: { opId, id: item.id, revision: item.revision, action,
          ...(action === 'reserve' ? { personId, allowTasks } : {}),
          ...(action === 'send' ? { teamId } : {}), ...(action === 'suggest' ? { week } : {}) },
      });
    } catch (err) {
      setError(action === 'reserve' && err instanceof ApiError && err.status === 409
        ? t('capacity.reserveConflict') : t('capacity.reqError'));
    }
    finally { setBusy(false); }
  }
  const actionButton = (action: Action, label: string, disabled = false) => (
    <Button type="button" disabled={busy || disabled} onClick={() => void act(action)}>{label}</Button>
  );
  return <div className="w-full space-y-2 text-sm" data-request-state={item.state}>
    {item.state === 'private' ? <details>
      <summary className="cursor-pointer py-2">{t('capacity.reqStart')}</summary>
      {!targets?.length ? <p>{t('capacity.reqNone')}</p> : <>
        <p>{t('capacity.reqPrivacy')}</p>
        <Field label={t('capacity.team')}>
          <Select value={teamId} onChange={e => setTeamId(e.target.value)}>
            <option value="">—</option>
            {targets.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
          </Select>
        </Field>
        {actionButton('send', t('capacity.reqSend'), !targets.some(team => team.id === teamId))}
      </>}
    </details> : <p role="status">{t(states[item.state])}{item.state !== 'withdrawn' && item.alternative && ' · ' + item.alternative}</p>}
    {item.converted > 0 && <p>{t('capacity.converted')} {item.converted} min · {t('capacity.remainder')} {item.minutes - item.converted} min</p>}
    {projectId && item.transfer && <Transfer key={item.revision} item={item} projectId={projectId} transfer={item.transfer} />}
    {projectId && <div className="flex flex-wrap gap-2">
      {item.state === 'alternative' && actionButton('accept', t('capacity.reqAccept'))}
      {['pending','alternative','approved','reserved'].includes(item.state) && actionButton('withdraw', t('capacity.reqWithdraw'))}
    </div>}
    {people && item.state === 'approved' && <>
      <Field label={t('capacity.reservePerson')}>
        <Select value={personId} onChange={e => { setPersonId(e.target.value); setAllowTasks(false); }}>
          <option value="">—</option>
          {people.map(p => <option key={p.userId} value={p.userId}>{p.name}</option>)}
        </Select>
      </Field>
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={allowTasks} onChange={e => setAllowTasks(e.target.checked)} />
        {t('capacity.allowTasks')}
      </label>
      {actionButton('reserve', t('capacity.reserve'), !people.some(p => p.userId === personId))}
    </>}
    {people && item.state === 'reserved' && <div>
      {people.find(p => p.userId === item.bookedUser)?.name} {actionButton('release', t('capacity.release'))}
    </div>}
    {!projectId && item.state === 'pending' && <>
      <div className="flex flex-wrap gap-2">
        {actionButton('approve', t('capacity.reqApprove'))}
        {actionButton('decline', t('capacity.reqDecline'))}
      </div>
      <details>
        <summary className="cursor-pointer py-2">{t('capacity.reqOther')}</summary>
        <Field label={t('capacity.demandWeek')}>
          <Select value={week} onChange={e => setWeek(e.target.value)}>
            {Array.from({ length: 12 }, (_, i) => addDays(item.week, (i + 1) * 7)).map(day => <option key={day}>{day}</option>)}
          </Select>
        </Field>
        {actionButton('suggest', t('capacity.reqSuggest'))}
      </details>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function TeamRequests({ ws, teamId, people }: { people: People; ws: string; teamId: string }) {
  const q = useQuery({ queryKey: ['capacity', ws, 'led', 'requests', teamId],
    queryFn: ({signal}) => api.get<{ items: CapacityRequestDto[] }>(`/api/workspaces/${ws}/capacity/requests/${teamId}`, {signal}),
    refetchInterval: 30000, retry: false, gcTime: 0 });
  if (q.isError) return <LoadError onRetry={() => void q.refetch()} />;
  if (!q.data?.items.length) return null;
  return <section className="space-y-2" data-team-requests="">
    <h3 className="font-semibold">{t('capacity.reqTitle')}</h3>
    <p className="text-sm">{t('capacity.reqHint')}</p>
    {q.data.items.map(item => <article key={item.id} className="rounded-lg border p-3">
      <b className="break-words">{item.role}</b> · {item.week} · {(item.minutes / 60).toLocaleString(locale)} h
      <RequestActions key={item.revision} ws={ws} item={item} people={people} />
    </article>)}
  </section>;
}

function Transfer({ item, projectId, transfer }: {
  item: CapacityRequestDto; projectId: string; transfer: NonNullable<CapacityRequestDto['transfer']>;
}) {
  const days = Object.keys(transfer.days).sort();
  const [day, setDay] = useState(days[0] ?? '');
  const [title, setTitle] = useState('');
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const amount = Number(minutes);
  const limit = transfer.days[day] ?? 0;
  const valid = title.trim() && Number.isInteger(amount) && amount > 0 && amount <= limit;
  async function create() {
    if (busy || !valid) return;
    const opId = newOpId();
    setBusy(true);
    setError(false);
    try {
      await outbox.enqueue({
        opId, projectId, kind: 'capacity.task', method: 'POST', url: `/api/projects/${projectId}/capacity/tasks`,
        body: { opId, id: item.id, revision: item.revision, title: title.trim(), day, minutes: amount },
      });
      setTitle('');
      setMinutes('');
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <details data-capacity-transfer="">
    <summary className="cursor-pointer py-2">{t('capacity.toTask')} · {transfer.name}</summary>
    <fieldset disabled={busy} className="grid min-w-0 gap-2">
      <Field label={t('capacity.taskTitle')}><Input value={title} onChange={e => setTitle(e.target.value)} /></Field>
      <Field label={t('capacity.taskDay')}>
        <Select value={day} onChange={e => setDay(e.target.value)}>
          {days.map(d => <option key={d} value={d}>{d} · {transfer.days[d]} min</option>)}
        </Select>
      </Field>
      <Field label={t('capacity.taskMinutes')}>
        <Input type="number" min={1} max={limit} step={1} value={minutes} onChange={e => setMinutes(e.target.value)} />
      </Field>
      {valid && <p role="status">{t('capacity.afterTransfer')} {item.minutes - item.converted - amount} min</p>}
      <Button type="button" disabled={!valid || busy} onClick={() => void create()}>{t('capacity.createTask')}</Button>
      {error && <p role="alert">{t('capacity.taskConflict')}</p>}
    </fieldset>
  </details>;
}
