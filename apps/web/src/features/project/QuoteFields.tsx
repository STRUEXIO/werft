import '../../i18n/deLazy.js';
import { UserRound, Paperclip } from 'lucide-react';
import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CommentQuote, ContactDto, ProjectMemberDto } from '@werft/contracts';
import { descriptionText, serializeDescription } from '@werft/domain';
import { api } from '../../platform/api.js';
import { useAttachments, usePeopleAllowed, useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { upload, useUploads, retry, dismiss } from '../../platform/uploads.js';
import { t } from '../../i18n/index.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { ContentGroup } from '../../ui/ContentGroup.js';
import { FileDrop } from '../../ui/FileDrop.js';
import { DescriptionEditor } from './DescriptionEditor.js';
import { commentDocument } from './commentDocuments.js';

export function QuoteFields(p: { projectId: string; taskId: string; members: ProjectMemberDto[]; quote: CommentQuote; onChange: (quote: CommentQuote) => void; onSubmit: () => void }) {
  const rights = useRights(), snapshot = useProjectSnapshot(p.projectId);
  const allowed = usePeopleAllowed(p.projectId, !rights.guest && !!snapshot.data?.project.tools.includes('people'));
  const contacts = useQuery({ queryKey: ['p', p.projectId, 'people', 'list', ''], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${p.projectId}/people`), enabled: allowed && !rights.guest });
  const files = useAttachments(p.projectId, p.taskId), uploads = useUploads(p.taskId);
  const current = useRef(p); current.current = p;
  const patch = (delta: Partial<CommentQuote>) => current.current.onChange({ ...current.current.quote, ...delta });
  const ownFiles = useRef(new WeakSet<File>());
  return <div className="space-y-4">
    <ContentGroup title={t('quote.source')} icon={UserRound} level={4}>
      {allowed && <Field label={t('quote.person')}><Select aria-label={t('quote.person')} className="w-full" value={p.quote.contactId ?? ''} onChange={e => { const c = contacts.data?.items.find(c => c.id === e.target.value); patch({ contactId: c?.id ?? null, name: c?.name ?? p.quote.name }); }}>
        <option value="">{t('quote.free')}</option>
        {p.quote.contactId && !contacts.data?.items.some(c => c.id === p.quote.contactId) && <option value={p.quote.contactId}>{p.quote.name}</option>}
        {contacts.data?.items.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </Select></Field>}
      {contacts.isError && allowed && <Button onClick={() => void contacts.refetch()}>{t('common.retry')}</Button>}
      <Field label={t('quote.name')}><Input aria-label={t('quote.name')} maxLength={200} value={p.quote.name} readOnly={!!p.quote.contactId} onChange={e => patch({ name: e.target.value })} /></Field>
      {p.quote.contactId && !allowed && <Button onClick={() => patch({ contactId: null })}>{t('quote.detach')}</Button>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('quote.date')}><Input aria-label={t('quote.date')} type="date" value={p.quote.occurredOn ?? ''} onChange={e => patch({ occurredOn: e.target.value || null })} /></Field>
        <Field label={t('quote.origin')}><Input aria-label={t('quote.origin')} maxLength={240} placeholder={t('quote.originHint')} value={p.quote.origin} onChange={e => patch({ origin: e.target.value })} /></Field>
      </div>
      <p className="text-xs text-zinc-500">{t('quote.disclosure')}</p>
    </ContentGroup>
    <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-700">
      <h4 className="text-sm font-semibold">{t('quote.note')}</h4>
      <DescriptionEditor task={{ id: p.taskId, projectId: p.projectId }} members={p.members} value={serializeDescription(p.quote.noteDoc ?? commentDocument(p.quote.note))} editable={rights.comment} label={t('quote.note')} hint={t('comment.richHint')} onChange={value => { const noteDoc = JSON.parse(value); patch({ noteDoc, note: descriptionText(noteDoc).trim() }); }} onBlur={() => {}} onSubmit={p.onSubmit} />
    </div>
    <ContentGroup title={t('quote.evidence')} icon={Paperclip} level={4}>
      <p className="text-xs text-zinc-500">{t('quote.evidenceHint')}</p>
      {!!files.data?.items.length && <fieldset className="space-y-1"><legend className="mb-2 text-sm font-medium">{t('quote.chooseEvidence')}</legend>{files.data.items.map(a => <label key={a.id} className="flex min-h-11 items-center gap-2 rounded-lg bg-white px-3 dark:bg-zinc-950"><input type="checkbox" checked={p.quote.attachmentIds.includes(a.id)} disabled={!p.quote.attachmentIds.includes(a.id) && p.quote.attachmentIds.length >= 30} onChange={e => patch({ attachmentIds: e.target.checked ? [...p.quote.attachmentIds, a.id] : p.quote.attachmentIds.filter(id => id !== a.id) })} /><span className="min-w-0 break-words text-sm">{a.name}</span></label>)}</fieldset>}
      {rights.edit && <FileDrop compact multiple label={t('quote.evidenceUpload')} disabled={p.quote.attachmentIds.length >= 30} onFiles={files => { files.forEach(f => ownFiles.current.add(f)); upload(p.projectId, p.taskId, files, a => patch({ attachmentIds: [...new Set([...current.current.quote.attachmentIds, a.id])].slice(0, 30) })); }} />}
      {uploads.filter(x => ownFiles.current.has(x.file)).map(x => <div key={x.key} className="text-sm"><span>{x.file.name} · {x.state === 'failed' ? x.error : `${x.percent}%`}</span>{x.state === 'failed' && <><Button onClick={() => retry(x.key)}>{t('common.retry')}</Button><Button onClick={() => dismiss(x.key)}>{t('common.cancel')}</Button></>}</div>)}
    </ContentGroup>
  </div>;
}
