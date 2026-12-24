import { useNavigate } from '@tanstack/react-router';
import { Sparkles, Trash2 } from 'lucide-react';
import type { ChatMessageDto, PostDto, ProjectMemberDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { AnswerBody } from '../ai/AnswerBody.js';
import { AiSuggestions } from '../ai/AiSuggestions.js';
import { resultHref } from '../search/resultLinks.js';
import { deleteMessage, deletePost } from './talkActions.js';

/** ADR 0327: answer of the AI assistant in the project chat or under a topic */
export function BotEntry({ kind, x, members, names, askedBy, canDelete, canApply }: { kind: 'post' | 'message'; x: PostDto | ChatMessageDto; members: ProjectMemberDto[]; names: Map<string, string>; askedBy: string; canDelete: boolean; canApply: boolean }) {
  const navigate = useNavigate();
  const text = x.body.replace(/<@([^>]{1,100})>/g, (_, id: string) => `@${members.find((m) => m.userId === id)?.name ?? '?'}`);
  return (
    <div id={`talk-${x.id}`} data-ki-answer="" className="my-2 rounded-xl border border-violet-200 bg-gradient-to-br from-violet-50/70 to-white p-3 sm:p-4 dark:border-violet-900/70 dark:from-violet-950/40 dark:to-zinc-950" aria-label={`${t('assistant.botName')}, ${formatWhen(x.createdAt)}`}>
      <div className="mb-2 flex items-center gap-2">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-sm" aria-hidden>
          <Sparkles className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium">{t('assistant.botName')}</span>
            <span className="text-xs text-zinc-500">
              {t('assistant.askedBy', { name: askedBy })} · {formatWhen(x.createdAt)}
            </span>
          </div>
          <p className="text-[11px] text-zinc-500">{t(kind === 'message' ? 'assistant.talkNote' : 'assistant.topicNote')}</p>
        </div>
        {canDelete && (
          <Button variant="ghost" className="px-2" aria-label={t('comment.delete')} title={t('comment.delete')} onClick={() => (kind === 'post' ? deletePost(x as PostDto) : deleteMessage(x as ChatMessageDto))}>
            <Trash2 className="size-4" />
          </Button>
        )}
      </div>
      <div className="text-sm">
        <AnswerBody text={text} sources={x.sources ?? []} onOpen={(src) => void navigate({ href: resultHref(src.hit) })} />
      </div>
      <AiSuggestions actions={x.actions} target={kind === 'post' ? { projectId: x.projectId, anchor: { kind: 'topic', id: (x as PostDto).topicId }, settlePath: `/api/talk-posts/${x.id}/actions` } : { projectId: x.projectId, anchor: null, settlePath: `/api/talk-messages/${x.id}/actions` }} canApply={canApply} names={names} />
    </div>
  );
}

export function KiThinking() {
  return (
    <p className="flex items-center gap-2 px-1 py-2 text-sm text-zinc-500" aria-live="polite" data-ki-thinking="">
      <Sparkles className="size-4 animate-pulse text-violet-600 motion-reduce:animate-none" aria-hidden />
      {t('assistant.talkThinking')}
    </p>
  );
}
