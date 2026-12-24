import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { CheckSquare, FileText, Gavel, History, NotebookText } from 'lucide-react';
import type { DecisionDto, ProjectSnapshotDto, TopicDto } from '@werft/contracts';
import { DECISION_MAX } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { nameOr } from '../../platform/names.js';
import { useSearch } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { useLinkedItems } from '../project/Linked.js';
import { recordDecision, setDecisionNeeded } from './talkActions.js';

/**
 * Audit 0.36 F09: Entscheidungen mit auffindbarem Ergebnis. Ein Thema kann „Entscheidung nötig“ sein; festgehalten
 * werden Text, wer, wann, der Bezug (Notiz oder Datei mit Fassung) und optional eine Folgeaufgabe. Frühere
 * Entscheidungen bleiben sichtbar („abgelöst“) – nichts wird überschrieben.
 */
export function DecisionPanel({
  snapshot,
  tp,
  decisions,
  names,
  onOpenTask,
}: {
  snapshot: ProjectSnapshotDto;
  tp: TopicDto;
  decisions: DecisionDto[];
  names: Map<string, string>;
  onOpenTask: (id: string) => void;
}) {
  const rights = useRights();
  const [deciding, setDeciding] = useState(false);
  const [history, setHistory] = useState(false);
  const current = decisions[0];
  const earlier = decisions.slice(1);
  const canDecide = rights.edit && tp.version > 0;
  if (!current && !tp.decisionNeeded) return null;
  return (
    <section aria-label={t('decision.title')} className="space-y-2">
      {current ? (
        <div className="rounded-xl border border-green-200 bg-green-50 p-4 dark:border-green-900 dark:bg-green-950/40">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-green-900 dark:text-green-200">
            <Gavel className="size-4" aria-hidden /> {t('decision.current')}
          </h3>
          <DecisionBody d={current} names={names} projectId={tp.projectId} onOpenTask={onOpenTask} />
          <div className="mt-2 flex flex-wrap gap-2">
            {canDecide && (
              <Button variant="ghost" onClick={() => setDeciding(true)}>
                {t('decision.new')}
              </Button>
            )}
            {earlier.length > 0 && (
              <Button variant="ghost" aria-expanded={history} onClick={() => setHistory((v) => !v)}>
                <History className="size-4" aria-hidden /> {t('decision.earlier', { n: earlier.length })}
              </Button>
            )}
          </div>
          {history && (
            <ol aria-label={t('decision.earlierLabel')} className="mt-2 space-y-3 border-t border-green-200 pt-3 dark:border-green-900">
              {earlier.map((d) => (
                <li key={d.id} className="text-zinc-600 dark:text-zinc-300">
                  <span className="text-xs font-medium uppercase">{t('decision.superseded')}</span>
                  <DecisionBody d={d} names={names} projectId={tp.projectId} onOpenTask={onOpenTask} />
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/50 dark:text-amber-100">
          <Gavel className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{t('decision.pending')}</span>
          {canDecide && (
            <Button variant="secondary" onClick={() => setDeciding(true)}>
              {t('decision.record')}
            </Button>
          )}
          {rights.comment && tp.version > 0 && (
            <Button variant="ghost" onClick={() => setDecisionNeeded(tp, false)}>
              {t('decision.notNeeded')}
            </Button>
          )}
        </div>
      )}
      {deciding && <DecideSheet snapshot={snapshot} tp={tp} onClose={() => setDeciding(false)} />}
    </section>
  );
}

function DecisionBody({ d, names, projectId, onOpenTask }: { d: DecisionDto; names: Map<string, string>; projectId: string; onOpenTask: (id: string) => void }) {
  const navigate = useNavigate();
  const openRef = () => {
    if (!d.ref?.available) return;
    if (d.ref.kind === 'page') void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: d.ref.id } });
    else void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ...(d.ref.folderId ? { ordner: d.ref.folderId } : {}), datei: d.ref.id } });
  };
  const RefIcon = d.ref?.kind === 'file' ? FileText : NotebookText;
  return (
    <div className="mt-1 space-y-2">
      <p className="text-sm whitespace-pre-wrap break-words">{d.text}</p>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('decision.by', { name: nameOr(names, d.decidedBy), when: formatWhen(d.decidedAt) })}</p>
      {d.ref && (
        <p className="flex flex-wrap items-center gap-1 text-sm">
          <span className="text-xs text-zinc-600 dark:text-zinc-400">{t('decision.refers')}</span>
          {d.ref.available ? (
            <button type="button" onClick={openRef} className="inline-flex min-h-9 items-center gap-1 rounded-lg px-1 font-medium hover:underline">
              <RefIcon className="size-4" aria-hidden /> {d.ref.title}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 text-zinc-500">
              <RefIcon className="size-4" aria-hidden /> {d.ref.title} ({t('decision.refGone')})
            </span>
          )}
          {d.ref.versionNumber !== null && <span className="text-xs text-zinc-600 dark:text-zinc-400">· {t(d.ref.kind === 'file' ? 'decision.fileVersion' : 'decision.pageVersion', { n: d.ref.versionNumber })}</span>}
        </p>
      )}
      {d.taskId && (
        <button type="button" onClick={() => onOpenTask(d.taskId!)} className="inline-flex min-h-9 items-center gap-1 rounded-lg px-1 text-sm hover:underline">
          <CheckSquare className="size-4" aria-hidden /> {t('decision.followUpOpen')}
        </button>
      )}
    </div>
  );
}

type Pick = { kind: 'page' | 'file'; id: string; title: string };

function DecideSheet({ snapshot, tp, onClose }: { snapshot: ProjectSnapshotDto; tp: TopicDto; onClose: () => void }) {
  const tools = snapshot.project.tools;
  const { items: linked } = useLinkedItems(tp.projectId, { kind: 'topic', id: tp.id }, tools);
  const [text, setText] = useState('');
  const [ref, setRef] = useState<Pick | null>(null);
  const [q, setQ] = useState('');
  const found = useSearch(q.trim(), tp.projectId);
  const [follow, setFollow] = useState(false);
  const [title, setTitle] = useState(() => t('decision.followUpDefault', { title: tp.title }).slice(0, 500));
  const lists = snapshot.lists;
  const [listId, setListId] = useState(lists[0]?.id ?? '');
  const canRef = tools.includes('docs') || tools.includes('files');
  const options: Pick[] = [
    ...linked.filter((x): x is typeof x & { kind: 'page' | 'file' } => x.kind === 'page' || x.kind === 'file').map((x) => ({ kind: x.kind, id: x.id, title: x.title })),
    ...(q.trim().length >= 2
      ? [
          ...(tools.includes('docs') ? (found.data?.pages ?? []).map((x) => ({ kind: 'page' as const, id: x.id, title: x.title })) : []),
          ...(tools.includes('files') ? (found.data?.files ?? []).map((x) => ({ kind: 'file' as const, id: x.id, title: x.name })) : []),
        ]
      : []),
  ].filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i);
  const submit = () => {
    if (!text.trim()) return;
    recordDecision(tp, { text: text.trim(), ref: ref ? { kind: ref.kind, id: ref.id } : null, ...(follow && title.trim() ? { followUp: { title: title.trim(), ...(lists.length > 1 ? { listId } : {}) } } : {}) });
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={t('decision.record')}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="block space-y-2">
          <span className="text-sm font-medium">{t('decision.text')}</span>
          <textarea
            autoFocus
            value={text}
            rows={4}
            maxLength={DECISION_MAX}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('decision.textPlaceholder')}
            className="w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
        </label>
        {canRef && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('decision.ref')}</legend>
            <p className="text-xs text-zinc-500">{t('decision.refHint')}</p>
            <div role="radiogroup" aria-label={t('decision.ref')} className="space-y-1">
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="radio" name="ref" checked={!ref} onChange={() => setRef(null)} className="size-4 accent-[var(--color-accent)]" /> {t('decision.noRef')}
              </label>
              {options.map((x) => {
                const Icon = x.kind === 'file' ? FileText : NotebookText;
                return (
                  <label key={x.id} className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="radio" name="ref" checked={ref?.id === x.id} onChange={() => setRef(x)} className="size-4 accent-[var(--color-accent)]" />
                    <Icon className="size-4 shrink-0 text-zinc-500" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{x.title}</span>
                  </label>
                );
              })}
              {ref && !options.some((x) => x.id === ref.id) && (
                <label className="flex min-h-10 items-center gap-2 text-sm">
                  <input type="radio" name="ref" checked readOnly className="size-4 accent-[var(--color-accent)]" /> {ref.title}
                </label>
              )}
            </div>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('decision.refSearch')} aria-label={t('decision.refSearch')} />
          </fieldset>
        )}
        <div className="space-y-2">
          <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="size-4 accent-[var(--color-accent)]" /> {t('decision.followUp')}
          </label>
          {follow && (
            <div className="space-y-2 pl-6">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} aria-label={t('talk.taskTitle')} />
              {lists.length > 1 && (
                <Select value={listId} onChange={(e) => setListId(e.target.value)} aria-label={t('talk.taskList')} className="w-full">
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          )}
        </div>
        <p className="text-xs text-zinc-500">{t('decision.keeps')}</p>
        <Button type="submit" variant="primary" disabled={!text.trim()}>
          {t('decision.save')}
        </Button>
      </form>
    </Sheet>
  );
}
