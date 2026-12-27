import { useEffect, useState } from 'react';
import type { AgentDraftHistory } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { AgentComparison } from './AgentComparison.js';

export function AgentHistory({ load }: { load: () => Promise<AgentDraftHistory> }) {
  const [open, toggle] = useState(false);
  return (
    <details className="min-w-0 rounded-lg border p-3" onToggle={e => toggle(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t('agents.versionHistory')}</summary>
      {open && <HistoryContent load={load} />}
    </details>
  );
}

function HistoryContent({ load }: { load: () => Promise<AgentDraftHistory> }) {
  const [request] = useState(() => load);
  const [data, setData] = useState<AgentDraftHistory>();
  const [error, fail] = useState(false);
  const [index, select] = useState(0);
  useEffect(() => {
    let active = true;
    request().then(result => { if (active) setData(result); }, () => { if (active) fail(true); });
    return () => { active = false; };
  }, [request]);
  if (error) return <p role="alert">{t('agents.error')}</p>;
  if (!data) return <p role="status">{t('common.loading')}</p>;
  const { versions, incomplete } = data;
  const version = versions[index]!;
  return (
    <div className="mt-3 grid min-w-0 gap-3">
      {incomplete && <p role="status">{t('agents.partialHistory')}</p>}
      <label className="grid min-w-0 gap-1">
        {t('agents.selectVersion')}
        <select className="min-h-11 w-full min-w-0 rounded-lg border bg-transparent px-2"
          value={index} onChange={e => select(Number(e.target.value))}>
          {versions.map((v, i) => (
            <option key={i} value={i}>
              {incomplete ? '#' + (i + 1) : 'V' + (versions.length - i)} · {t(`agents.${v.state}`)} · {new Date(v.created).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
            </option>
          ))}
        </select>
      </label>
      {version.feedback ? (
        <div className="rounded-lg bg-violet-50 p-3 dark:bg-violet-950">
          <strong>{t('agents.changeRequest')}</strong>
          <p className="whitespace-pre-wrap break-words">{version.feedback}</p>
        </div>
      ) : <strong>{t('agents.initialDraft')}</strong>}
      <AgentComparison key={index} body={version.body} previousBody={versions[index + 1]?.body} historical />
      <p className="text-xs opacity-80">{t('agents.readOnlyHistory')}</p>
    </div>
  );
}
