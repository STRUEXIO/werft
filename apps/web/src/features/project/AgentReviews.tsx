import { AgentComparison } from './AgentComparison.js';
import { useState, type ReactNode } from 'react';
import { RunRevision } from './AgentRevision.js';
import type { AgentAction, AgentPanel, AgentReview, AgentReviewPreview } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';

type Props = {
  data: AgentPanel;
  rows: AgentReview[];
  history: (row: AgentReview) => ReactNode;
  revise: (row: AgentReview, fields: Partial<AgentAction>) => Promise<boolean>;
  openTask: (id: string) => void;
  load: (row: AgentReview) => Promise<AgentReviewPreview>;
  decide: (row: AgentReview, action: 'accept' | 'reject') => Promise<void>;
};

export function AgentReviews({ rows, openTask, load, decide, data, revise, history }: Props) {
  const [mine, filter] = useState(false);
  const [selected, select] = useState('');
  const [open, toggle] = useState(false);
  const [result, setResult] = useState<'accept' | 'reject' | 'revise' | null>(null);
  const own = rows.filter(row => row.mine);
  const visible = mine ? own : rows;
  return (
    <details className="min-w-0 rounded-2xl border p-4" onToggle={e => { toggle(e.currentTarget.open); if (!e.currentTarget.open) select(''); }}>
      <summary className="cursor-pointer font-semibold">{t('agents.pendingReviews')} · {rows.length}</summary>
      {open && (
        <div className="mt-3 grid min-w-0 gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={mine} onChange={e => filter(e.target.checked)} />
            {t('agents.myReviews')} · {own.length}
          </label>
          {result && <p role="status">{t(result === 'revise' ? 'agents.revisionStarted' : result === 'accept' ? 'agents.accepted' : 'agents.rejected')}</p>}
          {!visible.length && <p>{t('agents.noReviews')}</p>}
          {visible.map(row => (
            <article key={row.id} className="grid min-w-0 gap-2 border-t pt-3">
              <button type="button" className="break-words text-left font-semibold underline" onClick={() => openTask(row.taskId)}>
                {row.title}
              </button>
              <span className="break-words text-xs">{row.name} · {formatWhen(row.created)}</span>
              {!row.mine ? <p>{t('agents.otherReview')}</p> : row.stale ? <p>{t('agents.stale')}</p> : (
                <ReviewDraft history={history} data={data} revise={revise} row={row} load={load} decide={decide} expanded={selected === row.id}
                  show={value => { select(value ? row.id : ''); setResult(null); }}
                  done={action => { select(''); setResult(action); }} />
              )}
            </article>
          ))}
        </div>
      )}
    </details>
  );
}

function ReviewDraft({ history, data, revise, row, load, decide, expanded, show, done }: Pick<Props, 'history' | 'load' | 'decide' | 'data' | 'revise'> & {
  row: AgentReview;
  expanded: boolean;
  show: (value: boolean) => void;
  done: (action: 'accept' | 'reject' | 'revise') => void;
}) {
  const [preview, setPreview] = useState<AgentReviewPreview>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [revisionError, setRevisionError] = useState(false);
  async function submit(action?: 'accept' | 'reject') {
    wait(true);
    fail(false);
    setRevisionError(false);
    try {
      if (action) {
        await decide(row, action);
        done(action);
      } else {
        setPreview(undefined);
        show(true);
        setPreview(await load(row));
      }
    } catch {
      setPreview(undefined);
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <Button type="button" disabled={busy} onClick={() => expanded && !error ? show(false) : void submit()}>
        {t(busy ? 'common.loading' : expanded && !error ? 'agents.hideDraft' : 'agents.readDraft')}
      </Button>
      {expanded && error && <p role="alert">{t('agents.error')}</p>}
      {expanded && preview && (
        <>
          <AgentComparison body={preview.body} previousBody={preview.previousBody} />
          {history(row)}
          <RunRevision
            data={data}
            agentId={preview.agentId}
            runId={row.id}
            version={preview.version}
            assignmentRevision={preview.assignmentRevision}
            requireReview
            busy={busy}
            start={async fields => {
              wait(true);
              setRevisionError(false);
              try {
                const started = await revise(row, fields);
                if (started) done('revise');
                else setRevisionError(true);
                return started;
              } finally {
                wait(false);
              }
            }}
          />
          {revisionError && <p role="alert">{t('agents.error')}</p>}
          <div className="flex flex-wrap gap-2">
            <p className="w-full">{t('agents.check')}</p>
            <Button type="button" variant="primary" disabled={busy} onClick={() => void submit('accept')}>{t('agents.accept')}</Button>
            <Button type="button" disabled={busy} onClick={() => void submit('reject')}>{t('agents.reject')}</Button>
          </div>
        </>
      )}
    </>
  );
}
