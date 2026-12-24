import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MessageSquare, Trash2 } from 'lucide-react';
import type { JournalCommentDto, ProjectMemberDto } from '@werft/contracts';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { nameOr } from '../../platform/names.js';
import { formatWhen, t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { ContentGroup } from '../../ui/ContentGroup.js';
import { Button } from '../../ui/ui.js';
import { Avatar } from '../project/Pickers.js';
import { MentionArea, RichText, toBody } from '../project/Collab.js';

export const journalCommentsKey = (pid: string, id: string) => ['p', pid, 'journal', 'comments', id] as const;

/** ADR 0220: Kommentare am Journaleintrag – auch Ziel von Antworten per Mail. Nie in Freigabelinks. */
export function JournalComments({ projectId, entryId, archived, members, meId }: { projectId: string; entryId: string; archived: boolean; members: ProjectMemberDto[]; meId: string }) {
  const key = journalCommentsKey(projectId, entryId);
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: JournalCommentDto[] }>(`/api/journal/${entryId}/comments`) });
  const rights = useRights();
  const [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const items = q.data?.items ?? [];
  async function send() {
    const body = toBody(text, members).trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const c = await api.post<JournalCommentDto>(`/api/journal/${entryId}/comments`, { opId: newOpId(), id: newUuid(), body });
      queryClient.setQueryData<{ items: JournalCommentDto[] }>(key, (old) => ({ items: [...(old?.items ?? []).filter((x) => x.id !== c.id), c] }));
      setText('');
    } catch (e) { toast((e as Error).message, { kind: 'error' }); } finally { setBusy(false); }
  }
  async function remove(c: JournalCommentDto) {
    try {
      await api.del(`/api/journal/${entryId}/comments/${c.id}`, { opId: newOpId() });
      queryClient.setQueryData<{ items: JournalCommentDto[] }>(key, (old) => ({ items: (old?.items ?? []).filter((x) => x.id !== c.id) }));
    } catch (e) { toast((e as Error).message, { kind: 'error' }); }
  }
  return <ContentGroup title={t('journal.comments')} icon={MessageSquare} level={3} count={items.length} data-journal-comments="">
    <div className="space-y-3">
      {!items.length && <p className="text-sm text-zinc-500">{t('journal.noComments')}</p>}
      <ul className="space-y-3">{items.map((c) => <li key={c.id} className="flex min-w-0 gap-3 rounded-lg bg-white p-3 dark:bg-zinc-950" data-journal-comment={c.id}>
        <Avatar name={nameOr(names, c.authorId)} image={members.find((m) => m.userId === c.authorId)?.image} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-xs text-zinc-500"><span className="font-medium text-zinc-700 dark:text-zinc-200">{nameOr(names, c.authorId)}</span><time dateTime={c.createdAt}>{formatWhen(c.createdAt)}</time></p>
          <div className="mt-1 min-w-0 whitespace-pre-wrap break-words text-sm"><RichText body={c.body} members={members} /></div>
        </div>
        {(c.authorId === meId || rights.lead) && <Button variant="ghost" aria-label={t('journal.removeComment')} onClick={() => void remove(c)}><Trash2 className="size-4" aria-hidden /></Button>}
      </li>)}</ul>
      {rights.comment && !archived && <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <MentionArea value={text} onChange={setText} members={members} label={t('journal.commentLabel')} placeholder={t('journal.commentLabel')} rows={2} onSubmit={() => void send()} />
        <Button type="submit" variant="primary" busy={busy} disabled={!text.trim()}>{t('journal.sendComment')}</Button>
      </form>}
    </div>
  </ContentGroup>;
}
