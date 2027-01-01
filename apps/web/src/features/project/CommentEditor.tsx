import '../../i18n/deLazy.js';
import { COMMENT_KINDS, TEST_STATUSES, type CommentProtocol, type CommentDto, type ProjectMemberDto } from '@werft/contracts';
import { COMMENT_MAX, descriptionText, serializeDescription } from '@werft/domain';
import { useDraftText, drafts } from '../../platform/drafts.js';
import { useUploads } from '../../platform/uploads.js';
import { useRights } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { Button, Field, Select } from '../../ui/ui.js';
import { useAgentAssignment } from './AgentPicker.js';
import { mentionName } from './agentMention.js';
import { DescriptionEditor } from './DescriptionEditor.js';
import { commentDraftKey } from './collabActions.js';
import { addComment, editComment } from './commentActions.js';
import { emptyProtocol, emptyQuote, protocolDraft } from './commentProtocol.js';
import { QuoteFields } from './QuoteFields.js';
import { commentDocument, commentDraft } from './commentDocuments.js';

export default function CommentEditor(p: { completionVersion?: number | null; projectId: string; taskId: string; members: ProjectMemberDto[]; me: string; comment?: CommentDto; onDone?: () => void }) {
  const agentName = mentionName(useAgentAssignment({ id: p.taskId }).selected);
  const key = p.comment ? `comment-edit.${p.comment.id}` : commentDraftKey(p.taskId);
  const initial = p.comment ? commentDraft(p.comment.bodyDoc ?? commentDocument(p.comment.body)) : '';
  const [text, setText] = useDraftText(key, initial);
  const [meta, setMeta] = useDraftText(key + ':protocol', JSON.stringify(p.comment?.protocol ?? emptyProtocol));
  const protocol = protocolDraft(meta, p.comment?.protocol);
  const setProtocol = (patch: Partial<CommentProtocol>) => setMeta(JSON.stringify({ ...protocol, ...patch }));
  const { quote: _quote, ...testProtocol } = protocol;
  const quote = protocol.quote ?? emptyQuote;
  const payload = protocol.kind === 'test' ? testProtocol : { ...emptyProtocol, kind: protocol.kind, ...(protocol.kind === 'quote' ? { quote } : {}) };
  const doc = commentDocument(text), body = descriptionText(doc).trim();
  const expectationDoc = protocol.expectationDoc ?? commentDocument(protocol.expectation);
  const resultDoc = protocol.resultDoc ?? commentDocument(protocol.result);
  const tooLong = [body, ...(protocol.kind === 'test' ? [protocol.expectation, protocol.result] : protocol.kind === 'quote' ? [quote.note] : [])].some(value => value.length > COMMENT_MAX);
  const uploads = useUploads(p.taskId);
  const rights = useRights();
  const send = (complete = false) => {
    if (complete && (p.comment || !rights.execute || p.completionVersion == null)) return;
    if (!body || tooLong || uploads.length || !rights.comment) return;
    if (p.comment) {
      if (serializeDescription(doc) !== serializeDescription(p.comment.bodyDoc ?? commentDocument(p.comment.body)) || JSON.stringify(payload) !== JSON.stringify(p.comment.protocol ?? emptyProtocol)) editComment(p.comment, body, doc, payload);
      else { drafts.clear(key); drafts.clear(key + ':protocol'); }
      p.onDone?.();
    } else {
      addComment(p.projectId, p.taskId, p.me, body, doc, payload, complete ? p.completionVersion : null);
      setMeta(JSON.stringify(emptyProtocol));
      setText('');
    }
  };
  return <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-950" data-comment-editor="">
    <div className="flex flex-wrap items-end gap-3">
      <Field label={t('protocol.kind')}><Select aria-label={t('protocol.kind')} className="w-full" value={protocol.kind} onChange={e => setProtocol({ kind: e.target.value as CommentProtocol['kind'] })}>{COMMENT_KINDS.map(kind => <option key={kind} value={kind}>{t(('protocol.kind.' + kind) as 'protocol.kind.comment')}</option>)}</Select></Field>
      {protocol.kind === 'test' && <Field label={t('protocol.status')}><Select aria-label={t('protocol.status')} className="w-full" value={protocol.status} onChange={e => setProtocol({ status: e.target.value as CommentProtocol['status'] })}>{TEST_STATUSES.map(status => <option key={status} value={status}>{t(('protocol.status.' + status) as 'protocol.status.pending')}</option>)}</Select></Field>}
    </div>
    <p className="text-xs text-zinc-500">{t(('protocol.hint.' + protocol.kind) as 'protocol.hint.comment')}</p>
    <div className="space-y-3">
    {protocol.kind === 'quote' && <h4 className="text-sm font-semibold">{t('quote.original')}</h4>}
    {protocol.kind === 'test' && <h4 className="text-sm font-semibold">{t('protocol.steps')}</h4>}
    <DescriptionEditor agentName={agentName} task={{ id: p.taskId, projectId: p.projectId }} members={p.members} value={serializeDescription(doc)} editable={rights.comment} label={t(protocol.kind === 'quote' ? 'quote.original' : p.comment ? 'comment.editLabel' : 'comment.placeholder')} hint={t('comment.richHint')} onChange={value => setText(commentDraft(JSON.parse(value)))} onBlur={() => {}} onSubmit={() => send()} />
    </div>
    {protocol.kind === 'test' && <>{(['expectation', 'result'] as const).map(field => <div key={field} className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-700">
      <h4 className="text-sm font-semibold">{t(`protocol.${field}` as const)}</h4>
      <DescriptionEditor task={{ id: p.taskId, projectId: p.projectId }} members={p.members} value={serializeDescription(field === 'expectation' ? expectationDoc : resultDoc)} editable={rights.comment} label={t(`protocol.${field}` as const)} hint={t('comment.richHint')} onChange={value => { const next = JSON.parse(value); setProtocol({ [field]: descriptionText(next).trim(), [field + 'Doc']: next }); }} onBlur={() => {}} onSubmit={() => send()} />
    </div>)}</>}
    {protocol.kind === 'quote' && <QuoteFields projectId={p.projectId} taskId={p.taskId} members={p.members} quote={quote} onChange={quote => setProtocol({ quote })} onSubmit={() => send()} />}
    {agentName && body.toLowerCase().startsWith('@' + agentName.toLowerCase() + ' ') &&
      <p className="text-sm text-violet-700 dark:text-violet-300">{t('agents.afterComment')}</p>}
    {tooLong && <p role="alert" className="text-sm text-red-600">{t('comment.tooLong')}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {p.comment && <Button type="button" variant="ghost" onClick={() => { drafts.clear(key); drafts.clear(key + ':protocol'); p.onDone?.(); }}>{t('common.cancel')}</Button>}
      {!p.comment && rights.execute && rights.comment && p.completionVersion != null && (
        <Button type="button" variant="ghost" disabled={!body || tooLong || !!uploads.length} onClick={() => send(true)}>
          {t('comment.complete')}
        </Button>
      )}
      <Button type="button" variant="primary" disabled={!body || tooLong || !!uploads.length || !rights.comment} onClick={() => send()}>{t(p.comment ? 'comment.save' : 'comment.send')}</Button>
    </div>
  </div>;
}
