import '../../i18n/deLazy.js';
import { UserRound, MessageSquare, Paperclip } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import type { CommentQuote, ProjectMemberDto } from '@werft/contracts';
import { useAttachments, usePeopleAllowed } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { t, formatDue } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { ContentGroup } from '../../ui/ContentGroup.js';
import { FormattedText } from './FormattedText.js';
import { RichText } from './Collab.js';
const AttachmentPreview = lazy(() => import('./AttachmentPreview.js').then(m => ({ default: m.AttachmentPreview })));

export function QuoteDetails({ quote: q, projectId, taskId, members }: { quote: CommentQuote; projectId: string; taskId: string; members: ProjectMemberDto[] }) {
  const rights = useRights(), allowed = usePeopleAllowed(projectId, !!q.contactId && !rights.guest);
  const files = useAttachments(projectId, taskId), [preview, setPreview] = useState<string | null>(null);
  const selected = files.data?.items.filter(a => q.attachmentIds.includes(a.id)) ?? [], shown = selected.find(a => a.id === preview);
  return <div className="space-y-4">
    {(q.name || q.origin || q.occurredOn) && <ContentGroup title={t('quote.source')} icon={UserRound} level={4}>
      {q.name && <p className="font-medium break-words">{q.name}</p>}
      {(q.origin || q.occurredOn) && <p className="text-sm text-zinc-500 break-words">{[q.origin, q.occurredOn && formatDue(q.occurredOn)].filter(Boolean).join(' · ')}</p>}
      {q.contactId && allowed && !rights.guest && <a className="inline-flex min-h-11 items-center text-sm text-[var(--color-accent-text)] underline" href={`/p/${projectId}/personen?kontakt=${q.contactId}`}>{t('quote.contactOpen')}</a>}
    </ContentGroup>}
    {q.note && <ContentGroup title={t('quote.note')} icon={MessageSquare} level={4}>{q.noteDoc ? <FormattedText doc={q.noteDoc} members={members} /> : <RichText body={q.note} members={members} />}</ContentGroup>}
    {!!q.attachmentIds.length && <ContentGroup title={t('quote.evidence')} icon={Paperclip} level={4}><div className="flex flex-wrap gap-2">{selected.map(a => <Button key={a.id} onClick={() => setPreview(a.id)}>{a.name}</Button>)}</div>{files.isSuccess && selected.length < q.attachmentIds.length && <p className="text-xs text-zinc-500">{t('quote.evidenceUnavailable')}</p>}{files.isError && <Button onClick={() => void files.refetch()}>{t('common.retry')}</Button>}</ContentGroup>}
    {shown && <Suspense fallback={null}><AttachmentPreview attachment={shown} onClose={() => setPreview(null)} /></Suspense>}
  </div>;
}
