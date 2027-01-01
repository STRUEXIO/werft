import { lazy, Suspense, useState } from 'react';
import { BadgeCheck, CircleDashed, Undo2, Workflow, XCircle } from 'lucide-react';
import type { ApprovalDto, ApprovalKind } from '@werft/contracts';
import { APPROVAL_TEXT_MAX } from '@werft/contracts';
import { formatDue, formatWhen, locale, t } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { nameOr } from '../../platform/names.js';
import { useApprovals, useMe, useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Select } from '../../ui/ui.js';
import { ShareSummary } from '../share/ShareDialog.js';
import { decideApproval, requestApproval, withdrawApproval } from './approvalActions.js';

const ApprovalRuns = lazy(() => import('./ApprovalRuns.js').then((m) => ({ default: m.ApprovalRuns })));

/**
 * Approval (Audit 0.36 Stage C, ADR 0035) – same building block of task, note and file. Without approvals and
 * without right to request one: nothing (Rule R2). No legal signature – a proof of who accepted which version
 * when.
 */
export function ApprovalPanel({ projectId, kind, targetId, title, currentVersion, startAsking, bare }: { projectId: string; kind: ApprovalKind; targetId: string; title: string; currentVersion?: number | null; /** Open via “Add”: same request */ startAsking?: boolean; /** in its own section (ADR 0175): no second heading */ bare?: boolean }) {
  const rights = useRights();
  const me = useMe().data?.user.id ?? '';
  const snap = useProjectSnapshot(projectId).data;
  const q = useApprovals(projectId, kind, targetId, !targetId.startsWith('tmp-'));
  const [asking, setAsking] = useState(!!startAsking);
  const [starting, setStarting] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const items = q.data?.items ?? [];
  const hasRun = !!q.data?.hasRun || items.some(a => a.runId);
  const canAsk = rights.edit && !rights.guest && (snap?.members.length ?? 0) > 1;
  // Alone in the project: not disappear silently, but say what is missing
  const alone = rights.edit && !rights.guest && !!snap && snap.members.length <= 1;
  if (!items.length && !hasRun && !canAsk && !alone) return null;
  if (!items.length && !hasRun && alone)
    return (
      <section aria-label={t('approval.title')} className="space-y-1" data-approval-alone="">
        {!bare && <h3 className="text-sm font-medium">{t('approval.title')}</h3>}
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('approval.alone')}</p>
      </section>
    );
  const names = new Map((snap?.members ?? []).map((m) => [m.userId, m.name]));
  const lead = snap?.project.role === 'lead';
  // open first, then the most recent decision; older on request
  const open = items.filter((a) => a.state === 'pending');
  const done = items.filter((a) => a.state !== 'pending');
  const shown = [...open, ...(showAll ? done : done.slice(0, 1))];
  return (
    <section aria-label={t('approval.title')} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {bare ? <span className="flex-1" /> : <h3 className="flex-1 text-sm font-medium">{t('approval.title')}</h3>}
        {canAsk && (
          <Button variant="ghost" onClick={() => setAsking(true)}>
            <BadgeCheck className="size-4" aria-hidden /> {t('approval.ask')}
          </Button>
        )}
        {canAsk && (
          <Button variant="ghost" onClick={() => setStarting(true)} data-run-open="">
            <Workflow className="size-4" aria-hidden /> {t('run.open')}
          </Button>
        )}
      </div>
      {/* ADR 0086: Approval procedure (loaded separately) */}
      {(starting || hasRun) && (
        <Suspense fallback={null}>
          <ApprovalRuns projectId={projectId} kind={kind} targetId={targetId} title={title} startOpen={starting} onStartClose={() => setStarting(false)} />
        </Suspense>
      )}
      {shown.length > 0 && (
        <ul className="space-y-2">
          {shown.map((a) => (
            <ApprovalItem key={a.id} a={a} names={names} me={me} lead={lead} />
          ))}
        </ul>
      )}
      {done.length > 1 && (
        <Button variant="ghost" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          {showAll ? t('approval.less') : t('approval.history', { n: done.length - 1 })}
        </Button>
      )}
      {asking && snap && <AskSheet projectId={projectId} kind={kind} targetId={targetId} title={title} currentVersion={currentVersion} me={me} onClose={() => setAsking(false)} />}
    </section>
  );
}

const versionText = (a: Pick<ApprovalDto, 'kind' | 'versionNumber' | 'createdAt'>) =>
  a.kind === 'file' && a.versionNumber !== null
    ? t('approval.fileVersion', { n: a.versionNumber })
    : a.kind === 'page' && a.versionNumber !== null
      ? t('approval.pageVersion', { n: a.versionNumber })
      : t('approval.stateOf', { when: new Date(a.createdAt).toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) });

export function ApprovalItem({ a, names, me, lead }: { a: ApprovalDto; names: Map<string, string>; me: string; lead: boolean }) {
  const [changes, setChanges] = useState(false);
  const [comment, setComment] = useState('');
  const mine = a.approverId === me && a.state === 'pending';
  const tone =
    a.state === 'approved'
      ? 'border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40'
      : a.state === 'changes'
        ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40'
        : a.state === 'pending' && mine
          ? 'border-[var(--color-accent)]'
          : 'border-zinc-200 dark:border-zinc-800';
  const Icon = a.state === 'approved' ? BadgeCheck : a.state === 'changes' ? XCircle : a.state === 'withdrawn' ? Undo2 : CircleDashed;
  const who = nameOr(names, a.approverId);
  return (
    <li className={`space-y-2 rounded-xl border p-3 text-sm ${tone}`} data-approval={a.state}>
      <p className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            {a.state === 'approved'
              ? t('approval.approvedBy', { name: who })
              : a.state === 'changes'
                ? t('approval.changesBy', { name: who })
                : a.state === 'withdrawn'
                  ? t('approval.withdrawn')
                  : mine
                    ? t('approval.forYou', { name: nameOr(names, a.requestedBy) })
                    : t('approval.waitingFor', { name: who })}
          </span>
          <span className="block text-xs text-zinc-600 dark:text-zinc-400">
            {versionText(a)}
            {a.decidedAt && a.state !== 'withdrawn' ? ` · ${formatWhen(a.decidedAt)}` : ''}
            {a.state === 'pending' && a.dueDate ? ` · ${t('approval.until', { date: formatDue(a.dueDate) })}` : ''}
          </span>
        </span>
      </p>
      {a.message && a.state === 'pending' && <p className="pl-6 whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{a.message}</p>}
      {a.comment && <p className="pl-6 whitespace-pre-wrap">„{a.comment}“</p>}
      {a.changedSince && a.state !== 'withdrawn' && <p className="pl-6 text-xs text-amber-800 dark:text-amber-300">{t(a.state === 'pending' ? 'approval.changedPending' : 'approval.changed')}</p>}
      {mine && !changes && (
        <div className="flex flex-wrap gap-2 pl-6">
          <Button variant="primary" onClick={() => decideApproval(a, 'approved', comment.trim() || undefined)}>
            {t('approval.approve')}
          </Button>
          <Button variant="secondary" onClick={() => setChanges(true)}>
            {t('approval.requestChanges')}
          </Button>
        </div>
      )}
      {mine && changes && (
        <form
          className="space-y-2 pl-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (comment.trim()) decideApproval(a, 'changes', comment.trim());
          }}
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">{t('approval.changesWhat')}</span>
            <textarea
              autoFocus
              value={comment}
              rows={3}
              maxLength={APPROVAL_TEXT_MAX}
              onChange={(e) => setComment(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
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
      {a.state === 'pending' && !mine && !a.runId && (a.requestedBy === me || lead) && (
        <div className="pl-6">
          <Button variant="ghost" onClick={() => withdrawApproval(a)}>
            {t('approval.withdraw')}
          </Button>
        </div>
      )}
    </li>
  );
}

function AskSheet({ projectId, kind, targetId, title, currentVersion, me, onClose }: { projectId: string; kind: ApprovalKind; targetId: string; title: string; currentVersion?: number | null; me: string; onClose: () => void }) {
  const snap = useProjectSnapshot(projectId).data;
  // N01: Link guests (name self-indicated) do not accept binding
  const people = (snap?.members ?? []).filter((m) => m.userId !== me && !m.viaLink);
  const [approverId, setApproverId] = useState('');
  const [message, setMessage] = useState('');
  const [due, setDue] = useState('');
  const who = people.find((m) => m.userId === approverId);
  const what =
    kind === 'file' && currentVersion
      ? t('approval.sum.file', { title, n: currentVersion })
      : kind === 'page'
        ? t('approval.sum.page', { title })
        : t('approval.sum.task', { title });
  return (
    <Sheet open onClose={onClose} title={t('approval.askTitle', { title })}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!approverId) return;
          requestApproval(projectId, { kind, targetId, approverId, ...(message.trim() ? { message: message.trim() } : {}), dueDate: due || null });
          onClose();
        }}
      >
        <label className="block space-y-2">
          <span className="text-sm font-medium">{t('approval.who')}</span>
          <Select value={approverId} onChange={(e) => setApproverId(e.target.value)} className="w-full">
            <option value="">{t('approval.whoPick')}</option>
            {people.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
                {m.role === 'guest' ? ` (${t('approval.guest')})` : ''}
              </option>
            ))}
          </Select>
        </label>
        <label className="block space-y-2">
          <span className="text-sm font-medium">{t('approval.message')}</span>
          <textarea
            value={message}
            rows={3}
            maxLength={APPROVAL_TEXT_MAX}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t('approval.messagePlaceholder')}
            className="w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
        </label>
        <label className="block space-y-2">
          <span className="text-sm font-medium">{t('approval.due')}</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="min-h-11 rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900" />
        </label>
        {who && (
          <ShareSummary
            rows={[
              [t('approval.sum.who'), who.role === 'guest' ? t('approval.sum.whoGuest', { name: who.name }) : who.name],
              [t('approval.sum.what'), what],
              [t('approval.sum.how'), t('approval.sum.howText')],
            ]}
          />
        )}
        <p className="text-xs text-zinc-500">{t('approval.legal')}</p>
        <Button type="submit" variant="primary" disabled={!approverId}>
          {t('approval.send')}
        </Button>
      </form>
    </Sheet>
  );
}
