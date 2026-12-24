import '../../i18n/deLazy.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { ApprovalInsights } from './ApprovalInsights.js';
import { todayIn } from '@werft/domain';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { ApprovalReferenceSheet } from './ApprovalReferenceSheet.js';
import { BadgeCheck, CircleDashed, FilePen, Gavel, Plus, Undo2, XCircle } from 'lucide-react';
import { APPROVAL_TEXT_MAX, type ApprovalDto, type AreaDto, type ProjectSnapshotDto, type RegisterDto, type RegisterFilter, type RegisterItemDto } from '@werft/contracts';
import { formatDate, formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import { nameOr } from '../../platform/names.js';
import { useRights } from '../../platform/rights.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { Button, Notice } from '../../ui/ui.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Sheet } from '../../ui/Sheet.js';
import { DecisionForm, DecisionSheet } from '../decisions/DecisionSheet.js';
import { newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { decideApproval, withdrawApproval } from './approvalActions.js';

const FILTERS: RegisterFilter[] = ['mine', 'open', 'decided'];

/**
 * Freigaben-Register (W4, ADR 0071): alle Abnahmen und festgehaltenen Entscheidungen des Projekts an einem Ort – ohne
 * eigenes Datenmodell. „Wartet auf mich“, „Im Projekt offen“, „Entschieden“; jede Zeile führt zur Quelle (mit Rückweg).
 * Abnehmen und Zurückziehen gehen direkt hier, mit denselben Wegen wie am Inhalt. „Jetzt wichtig“ bleibt die
 * Handlungsfläche der Übersicht – das Register ist die vollständige Liste. ADR 0077: Entscheidungsanfragen stellen,
 * entscheiden und nachlesen (Seitenblatt `entscheidung`).
 */
export function RegisterView({
  snapshot,
  filter,
  decisionId,
  create,
  topicId,
  areas = [],
  areaFilter,
  onOpenTask,
}: {
  snapshot: ProjectSnapshotDto;
  filter?: RegisterFilter;
  decisionId?: string;
  create?: boolean;
  topicId?: string;
  areas?: AreaDto[];
  areaFilter?: AreaFilter;
  onOpenTask: (id: string) => void;
}) {
  const pid = snapshot.project.id;
  const navigate = useNavigate();
  const hash = useLocation({ select: l => l.hash });
  const approvalId = /^abnahme-([0-9a-f-]{36})$/.exec(hash)?.[1];
  const rights = useRights();
  const canAsk = rights.edit && !rights.guest && !snapshot.project.limits;
  const [asking, setAsking] = useState(false);
  const showDecision = (id?: string) => void navigate({ to: '/p/$projectId/freigaben', params: { projectId: pid }, search: { ...(filter ? { filter } : {}), ...(id ? { entscheidung: id } : {}) } });
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const area = areaFilter && areaFilter !== 'alle' ? `&area=${areaFilter}` : '';
  const q = useQuery({ queryKey: ['p', pid, 'register', filter ?? 'auto', area], queryFn: () => api.get<RegisterDto>(`/api/projects/${pid}/register?filter=${filter ?? 'mine'}${area}`) });
  // Ohne gewählten Filter: „Wartet auf mich“, wenn dort etwas liegt, sonst „Im Projekt offen“
  const auto = !filter && q.data && q.data.counts.mine === 0 && q.data.filter === 'mine';
  const fallback = useQuery({ queryKey: ['p', pid, 'register', 'open', area], queryFn: () => api.get<RegisterDto>(`/api/projects/${pid}/register?filter=open${area}`), enabled: !!auto });
  const data = auto ? fallback.data : q.data;
  const current: RegisterFilter = filter ?? (auto ? 'open' : 'mine');
  const go = (f: RegisterFilter) => void navigate({ to: '/p/$projectId/freigaben', params: { projectId: pid }, search: { filter: f } });
  const open = (x: RegisterItemDto) => {
    if (x.target.kind === 'task') return onOpenTask(x.target.id);
    if (x.target.kind === 'decision') return showDecision(x.target.id);
    rememberReturn(pid, 'approvals');
    if (x.target.kind === 'page') void navigate({ to: '/p/$projectId/notizen', params: { projectId: pid }, search: { seite: x.target.id } });
    else if (x.target.kind === 'file') void navigate({ to: '/p/$projectId/dateien', params: { projectId: pid }, search: { ...(x.target.folderId ? { ordner: x.target.folderId } : {}), datei: x.target.id } });
    else void navigate({ to: '/p/$projectId/gespraeche', params: { projectId: pid }, search: { thema: x.target.id } });
  };

  return (
    <div className="space-y-4" data-register="">
      {approvalId && <ApprovalReferenceSheet projectId={pid} id={approvalId} onClose={() => void navigate({ to: '.', hash: '', search: (prev: Record<string, unknown>) => prev } as never)} />}
      {canAsk && (
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => setAsking(true)} data-decision-new="">
            <Plus className="size-4" aria-hidden /> {t('dreq.new')}
          </Button>
        </div>
      )}
      {(asking || (create && canAsk)) && (
        <Sheet open onClose={() => (setAsking(false), create && showDecision())} title={t('dreq.new')}>
          <DecisionForm snapshot={snapshot} areas={areas} topicId={topicId} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={(id) => (setAsking(false), showDecision(id))} />
        </Sheet>
      )}
      {decisionId && <DecisionSheet snapshot={snapshot} areas={areas} decisionId={decisionId} onClose={() => showDecision()} onOpen={(id) => showDecision(id)} onOpenTask={onOpenTask} />}
      {/* ADR 0246: approvals at a glance – hideable */}
      {data && <ApprovalInsights pid={pid} area={area} today={todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone)} counts={data.counts} onFilter={go} />}
      <nav aria-label={t('register.filter')} className="flex flex-wrap gap-1">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => go(f)}
            aria-pressed={current === f}
            data-register-filter={f}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-zinc-200 px-3 text-sm aria-pressed:border-[var(--color-accent)] aria-pressed:font-medium sm:min-h-9 dark:border-zinc-700"
          >
            {t(`register.f.${f}` as MessageKey)}
            <span className="text-xs text-zinc-500">{data?.counts[f] ?? '–'}</span>
          </button>
        ))}
      </nav>
      {q.isError ? (
        <Notice kind="error">{(q.error as Error).message}</Notice>
      ) : !data ? (
        <ViewSkeleton kind="table" />
      ) : data.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" data-register-empty="">
          {t(`register.empty.${current}` as MessageKey)}
        </div>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {data.items.map((x) => (
            <Row key={x.key} item={x} projectId={pid} names={names} onOpen={() => open(x)} />
          ))}
        </ul>
      )}
      <p className="text-xs text-zinc-500">{t('register.hint')}</p>
    </div>
  );
}

function Row({ item: x, projectId, names, onOpen }: { item: RegisterItemDto; projectId: string; names: Map<string, string>; onOpen: () => void }) {
  const rights = useRights();
  const meId = useMe().data?.user.id ?? null;
  const [changes, setChanges] = useState(false);
  const [comment, setComment] = useState('');
  const request = x.target.kind === 'decision';
  const Icon = x.state === 'draft' ? FilePen : x.type === 'decision' ? (x.state === 'withdrawn' ? Undo2 : Gavel) : x.state === 'approved' ? BadgeCheck : x.state === 'changes' ? XCircle : x.state === 'withdrawn' ? Undo2 : CircleDashed;
  const asDto = { id: x.id, projectId, kind: x.target.kind, targetId: x.target.id } as ApprovalDto;
  const mine = x.type === 'approval' && x.state === 'pending' && x.responsibleId === meId;
  const canWithdraw = x.type === 'approval' && x.state === 'pending' && !mine && (x.requestedBy === meId || rights.lead);
  const overdue = (x.state === 'pending' || x.state === 'open') && !!x.dueDate && x.dueDate < new Date().toISOString().slice(0, 10);
  const who = x.responsibleId ? nameOr(names, x.responsibleId) : null;
  const meta = [
    t(`register.type.${x.type}` as MessageKey),
    x.versionNumber ? t(x.target.kind === 'file' ? 'approval.fileVersion' : 'approval.pageVersion', { n: x.versionNumber }) : null,
    x.type === 'approval'
      ? x.state === 'pending'
        ? mine
          ? t('register.waitsForYou')
          : who
            ? t('register.waitsFor', { name: who })
            : null
        : who
          ? t(`register.by.${x.state}` as MessageKey, { name: who })
          : null
      : request && x.state === 'open'
        ? x.responsibleId === meId
          ? t('register.waitsForYou')
          : who
            ? t('register.waitsFor', { name: who })
            : null
        : x.state === 'decided' && who
          ? t('register.decidedBy', { name: who })
          : null,
    x.dueDate && (x.state === 'pending' || x.state === 'open') ? t('approval.until', { date: formatDate(x.dueDate) }) : null,
    formatWhen(x.at),
  ].filter(Boolean);
  return (
    <li className="space-y-2 px-3 py-3" data-register-item={x.key} data-register-state={x.state}>
      <div className="flex min-w-0 items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-label={t(`register.state.${x.state}` as MessageKey)} role="img" />
        <div className="min-w-0 flex-1">
          {x.target.gone ? (
            <span className="block break-words font-medium">{x.title}</span>
          ) : (
            <button type="button" onClick={onOpen} className="block min-h-11 max-w-full break-words text-left font-medium hover:underline sm:min-h-0" data-register-open="" {...(request ? stepAttrs('decision', x.target.id) : {})}>
              {x.title}
            </button>
          )}
          <p className="text-xs text-zinc-500">
            <span className={overdue ? 'font-medium text-red-700 dark:text-red-400' : ''}>{meta.join(' · ')}</span>
            {' · '}
            <span data-register-state-text="">{t(`register.state.${x.state}` as MessageKey)}</span>
          </p>
          {x.text && <p className="mt-1 break-words text-sm text-zinc-700 dark:text-zinc-300">„{x.text}“</p>}
          {x.earlier > 0 && <p className="text-xs text-zinc-500">{t(request ? 'register.earlierHere' : 'register.earlier', { n: x.earlier })}</p>}
          {x.changedSince && x.state !== 'withdrawn' && <p className="text-xs text-amber-800 dark:text-amber-300">{t(x.state === 'pending' ? 'approval.changedPending' : 'approval.changed')}</p>}
          {x.target.gone && <p className="text-xs text-zinc-500">{t('register.gone')}</p>}
        </div>
      </div>
      {mine && !changes && (
        <div className="flex flex-wrap gap-2 pl-8">
          <Button variant="primary" onClick={() => decideApproval(asDto, 'approved')}>
            {t('approval.approve')}
          </Button>
          <Button variant="secondary" onClick={() => setChanges(true)}>
            {t('approval.requestChanges')}
          </Button>
        </div>
      )}
      {mine && changes && (
        <form
          className="space-y-2 pl-8"
          onSubmit={(e) => {
            e.preventDefault();
            if (comment.trim()) decideApproval(asDto, 'changes', comment.trim());
          }}
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">{t('approval.changesWhat')}</span>
            <textarea autoFocus value={comment} rows={3} maxLength={APPROVAL_TEXT_MAX} onChange={(e) => setComment(e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={!comment.trim()}>
              {t('approval.sendChanges')}
            </Button>
            <Button variant="ghost" onClick={() => setChanges(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      )}
      {request && x.state === 'open' && x.responsibleId === meId && (
        <div className="pl-8">
          <Button variant="primary" onClick={onOpen} data-register-decide="">
            {t('dreq.decide')}
          </Button>
        </div>
      )}
      {canWithdraw && (
        <div className="pl-8">
          <Button variant="ghost" onClick={() => withdrawApproval(asDto)}>
            {t('approval.withdraw')}
          </Button>
        </div>
      )}
    </li>
  );
}

