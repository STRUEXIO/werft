import { AgentMarkdown } from './AgentMarkdown.js';
import { useMemo, useState } from 'react';
import { t } from '../../i18n/index.js';
import { agentDiff } from './agentDiff.js';

function Changes({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => agentDiff(before, after), [before, after]);
  return (
    <div className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-3">
      {parts.map(({ kind, text }, index) => {
        if (kind === 'same') return text;
        return kind === 'del' ? (
          <del key={index} className="bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200">
            <span className="sr-only">{t('agents.removedText')} </span>{text}
          </del>
        ) : (
          <ins key={index} className="bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
            <span className="sr-only">{t('agents.addedText')} </span>{text}
          </ins>
        );
      })}
    </div>
  );
}

export function AgentComparison({ body, previousBody, historical }: { body: string; previousBody?: string | null; historical?: boolean }) {
  const [compare, setCompare] = useState(false);
  const changed = previousBody != null && previousBody !== body;
  return (
    <>
      {previousBody === null && <p role="status">{t('agents.sourceMissing')}</p>}
      {previousBody === body && <p role="status">{t('agents.sameDraft')}</p>}
      {changed && (
        <div className="flex flex-wrap gap-1">
          <button type="button" className="min-h-10 rounded-lg border px-3 aria-pressed:bg-violet-700 aria-pressed:text-white"
            aria-pressed={!compare} onClick={() => setCompare(false)}>{t(historical ? 'agents.selectedDraft' : 'agents.currentDraft')}</button>
          <button type="button" className="min-h-10 rounded-lg border px-3 aria-pressed:bg-violet-700 aria-pressed:text-white"
            aria-pressed={compare} onClick={() => setCompare(true)}>{t('agents.compareDraft')}</button>
        </div>
      )}
      {changed && compare ? (
        <>
          <div className="flex flex-wrap gap-3 text-xs">
            <span className="text-red-800 line-through dark:text-red-200">{t('agents.removedText')}</span>
            <span className="text-emerald-800 underline dark:text-emerald-200">{t('agents.addedText')}</span>
          </div>
          <Changes before={previousBody} after={body} />
          <details>
            <summary className="cursor-pointer font-medium">{t('agents.previousDraft')}</summary>
            <AgentMarkdown body={previousBody} />
          </details>
        </>
      ) : (
        <AgentMarkdown body={body} />
      )}
    </>
  );
}
