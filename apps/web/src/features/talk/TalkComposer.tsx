import { ContentGroup } from '../../ui/ContentGroup.js';
import { FileDrop } from '../../ui/FileDrop.js';
import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import type { ProjectMemberDto, TalkAttachmentDto } from '@werft/contracts';
import { serializeDescription } from '@werft/domain';
import { X, FileText, Paperclip } from 'lucide-react';
import { newOpId } from '../../platform/api.js';
import { preview } from '../../platform/preview.js';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { DescriptionEditor } from '../project/DescriptionEditor.js';
import { AttachmentPreview } from '../project/AttachmentPreview.js';
import { MentionArea, RichText, toEditable } from '../project/Collab.js';
import { FormattedText } from '../project/FormattedText.js';
import { encodeTalkDraft, talkDraft } from './talkDrafts.js';

export function TalkFiles({ files, onRemove }: { files: TalkAttachmentDto[]; onRemove?: (id: string) => void }) {
  const [open, setOpen] = useState<TalkAttachmentDto | null>(null);
  return <><div className="flex flex-wrap gap-2">{files.map(a => <div key={a.id} className="flex max-w-full items-center rounded-lg border border-zinc-200 dark:border-zinc-700"><button type="button" onClick={() => setOpen(a)} className="flex min-h-11 min-w-0 items-center gap-2 p-2 text-left text-sm"><FileText className="size-4 shrink-0" /><span className="truncate">{a.name}</span></button>{onRemove && <button type="button" className="grid size-11 shrink-0 place-items-center" aria-label={t('talk.removeFile', { name: a.name })} onClick={() => onRemove(a.id)}><X className="size-4" /></button>}</div>)}</div>{open && <AttachmentPreview attachment={open} baseUrl={`/api/talk-attachments/${open.id}`} onClose={() => setOpen(null)} />}</>;
}

export function TalkBody({ x, members, showFiles = true, groupFiles = false }: { showFiles?: boolean; groupFiles?: boolean; x: { body: string; bodyDoc?: import('@werft/domain').DescriptionNode | null; attachments?: TalkAttachmentDto[] }; members: ProjectMemberDto[] }) {
  const [image, setImage] = useState<TalkAttachmentDto | null>(null);
  return <div className="space-y-2">{x.bodyDoc ? <FormattedText doc={x.bodyDoc} members={members} onImage={id => setImage(x.attachments?.find(a => a.id === id) ?? null)} /> : <RichText body={x.body} members={members} />}<>{showFiles && !!x.attachments?.length && (groupFiles ? <ContentGroup title={t('detail.material.files')} icon={Paperclip} level={3} data-material-files=""><div className="rounded-lg bg-white p-3 dark:bg-zinc-950"><TalkFiles files={x.attachments} /></div></ContentGroup> : <TalkFiles files={x.attachments} />)}</>{image && <AttachmentPreview attachment={image} baseUrl={`/api/talk-attachments/${image.id}`} onClose={() => setImage(null)} />}</div>;
}

export function TalkComposer(p: { projectId: string; draftId: string; rich?: boolean; value: string; onChange: (value: string) => void; members: ProjectMemberDto[]; label: string; onSubmit: () => void; onBusy: (busy: boolean) => void }) {
  const rich = p.rich !== false, current = useRef(p); current.current = p;
  const active = useRef(0);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<{ file: File; opId: string }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { current.current.onBusy(busy || failed.length > 0); }, [busy, failed.length]);
  const d = talkDraft(p.value, p.members, rich);
  const change = (patch: Partial<typeof d>) => current.current.onChange(encodeTalkDraft({ ...talkDraft(current.current.value, current.current.members, rich), ...patch }));
  const upload = async (items: { file: File; opId: string }[]) => {
    if (talkDraft(current.current.value, current.current.members, rich).attachments.length + items.length > 30) { setError(t('talk.fileLimit')); return []; }
    active.current++; setBusy(true); current.current.onBusy(true); setError('');
    const added: TalkAttachmentDto[] = [];
    try {
      for (const item of items) {
        try {
          const headers: Record<string, string> = { 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(item.file.name || 'Bild.png'), 'content-type': item.file.type || 'application/octet-stream' };
          const as = preview(); if (as) headers['x-werft-als'] = as.userId;
          const res = await fetch(`/api/projects/${p.projectId}/talk-attachments?opId=${item.opId}`, { method: 'POST', headers, body: item.file });
          const data = await res.json(); if (!res.ok) throw new Error(data.message ?? t('error.generic'));
          added.push(data); const latest = talkDraft(current.current.value, current.current.members, rich);
          const next = encodeTalkDraft({ ...latest, attachments: [...latest.attachments, data] });
          current.current = { ...current.current, value: next }; current.current.onChange(next);
        } catch (e) { setError(e instanceof Error ? e.message : t('error.generic')); setFailed(old => [...old, item]); }
      }
    } finally { if (--active.current === 0) setBusy(false); }
    return added;
  };
  const add = (files: File[]) => upload(files.map(file => ({ file, opId: newOpId() })));
  const submit = () => { if (!active.current && !failed.length) current.current.onSubmit(); };
  return <div className="min-w-0 space-y-2" onPaste={e => { if (!rich && e.clipboardData.files.length) { e.preventDefault(); void add([...e.clipboardData.files]); } }} onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); void add([...e.dataTransfer.files]); } }}>
    {rich ? <DescriptionEditor task={{ id: p.draftId, projectId: p.projectId }} editable label={p.label} hint={t('talk.editorHint')} value={serializeDescription(d.doc!)} onChange={value => change({ doc: JSON.parse(value) })} onBlur={() => {}} onSubmit={submit} members={p.members} uploadImages={async files => (await add(files)).map(a => ({ src: `/api/talk-attachments/${a.id}?inline=1`, name: a.name }))} /> : <MentionArea value={toEditable(d.text, p.members)} onChange={text => change({ text })} members={p.members} label={p.label} placeholder={p.label} rows={1} enterSends onSubmit={submit} />}
    <TalkFiles files={d.attachments} onRemove={id => change({ attachments: d.attachments.filter(a => a.id !== id), ...(d.doc ? { doc: removeImage(d.doc, id) } : {}) })} />
    <FileDrop label={t('talk.attachFiles')} multiple compact disabled={busy || d.attachments.length >= 30} onFiles={files => { void add(files); }} />
    {busy && <span role="status" className="text-sm text-zinc-500">{t('talk.uploading')}</span>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    {!!failed.length && <div className="flex gap-2"><Button type="button" onClick={() => { const list = failed; setFailed([]); void upload(list); }}>{t('desc.retry')}</Button><Button type="button" variant="ghost" onClick={() => { setFailed([]); setError(''); }}>{t('common.cancel')}</Button></div>}
  </div>;
}
function removeImage(n: import('@werft/domain').DescriptionNode, id: string): import('@werft/domain').DescriptionNode { return { ...n, ...(n.content ? { content: n.content.filter(c => c.type !== 'image' || c.attrs?.src !== `/api/talk-attachments/${id}?inline=1`).map(c => removeImage(c, id)) } : {}) }; }
