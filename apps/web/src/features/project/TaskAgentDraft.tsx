import { useEffect, useState, type ReactNode } from 'react';
import type { AgentDraftHistory, AgentReviewPreview } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { Button } from '../../ui/ui.js';
import { AgentComparison } from './AgentComparison.js';

type Draft = Pick<AgentReviewPreview, 'body' | 'previousBody'>;
const text = (body: string) => body.replace(/^[^\n]* · (API|Codex|MCP|Mock)\n/, '');

export function TaskAgentDraft({ url, review, children }: { url: string; review: boolean; children?: ReactNode }) {
  const [draft, setDraft] = useState<Draft | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    const request = review ? api.get<AgentReviewPreview>(url) :
      api.get<AgentDraftHistory>(url).then(({ versions }) => ({ body: versions[0]!.body }));
    request.then(value => { if (active) setDraft(value); }, () => { if (active) setDraft(null); });
    return () => { active = false; };
  }, [url, review, attempt]);
  if (draft === undefined) return <p role="status">{t('common.loading')}</p>;
  if (!draft) return (
    <div role="alert">
      <p>{t('agents.draftUnavailable')}</p>
      <Button type="button" onClick={() => { setDraft(undefined); retry(attempt + 1); }}>{t('agents.reloadDraft')}</Button>
    </div>
  );
  return (
    <>
      <AgentComparison body={text(draft.body)} previousBody={draft.previousBody ? text(draft.previousBody) : draft.previousBody} />
      {children}
    </>
  );
}
