import '../../i18n/deLazy.js';
import { Fragment, type ReactNode } from 'react';
import type { AssistantSourceDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';

/** Answer text with [n] as links to the found items, **bold**, and the list of sources (also used for „@KI“ in chats) */
export function AnswerBody({ text, sources, onOpen }: { text: string; sources: AssistantSourceDto[]; onOpen: (s: AssistantSourceDto) => void }) {
  const byN = new Map(sources.map((s) => [s.n, s]));
  // [n] becomes a link to the found item; unknown numbers stay text
  // **bold** from the model becomes bold text (nothing else is interpreted – no HTML from the model)
  const parts: ReactNode[] = text.split(/(\[\d{1,3}\]|\*\*[^*\n]{1,200}\*\*)/g).map((p, i) => {
    if (/^\*\*[^*\n]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
    const n = /^\[(\d{1,3})\]$/.exec(p)?.[1];
    const s = n ? byN.get(Number(n)) : undefined;
    return s ? (
      <button key={i} type="button" className="mx-0.5 rounded bg-accent/10 px-1 text-xs font-medium text-[var(--color-accent-text)] hover:underline" onClick={() => onOpen(s)} title={s.hit.title}>
        {n}
      </button>
    ) : (
      <Fragment key={i}>{p}</Fragment>
    );
  });
  return (
    <>
      <div className="whitespace-pre-wrap break-words">{parts}</div>
      {sources.length > 0 && (
        <ol className="mt-2 space-y-1 border-t border-zinc-100 pt-2 text-xs dark:border-zinc-800" data-assistant-sources="">
          {sources.map((s) => (
            <li key={s.n}>
              <button type="button" className="text-left hover:underline" onClick={() => onOpen(s)}>
                <span className="font-medium">[{s.n}]</span> {t(`fullSearch.kind.${s.hit.kind}` as MessageKey)}
                {s.hit.taskKey ? ` ${s.hit.taskKey}` : ''} „{s.hit.title}“ <span className="text-zinc-500">· {s.hit.projectName}{s.workspaceName ? ` (${s.workspaceName})` : ''}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
