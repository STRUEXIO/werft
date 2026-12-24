import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { FilePlus2, Send, Sparkles, Trash2 } from 'lucide-react';
import type { AssistantDto, AssistantMessageDto, AssistantSourceDto } from '@werft/contracts';
import { locale, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Notice } from '../../ui/ui.js';
import { resultHref } from '../search/resultLinks.js';
import { AnswerBody } from '../ai/AnswerBody.js';

const KEY = ['assistant'] as const;
const here = () => {
  const project = /^\/p\/([0-9a-f-]{36})/.exec(location.pathname)?.[1];
  const workspace = new URLSearchParams(location.search).get('w') ?? undefined;
  return { ...(project ? { projectId: project } : {}), ...(!project && workspace && /^[0-9a-f-]{36}$/.test(workspace) ? { workspaceId: workspace } : {}) };
};

/**
 * ADR 0319: the personal assistant thread in the chat – searches Werft with the reader's rights across projects and
 * workspaces (current project first) and answers with numbered sources that open the item.
 */
export function AssistantChat({ onNavigate }: { onNavigate: () => void }) {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<AssistantDto>('/api/assistant'), gcTime: 0 });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const navigate = useNavigate();
  const scroller = useRef<HTMLDivElement>(null);
  const items = q.data?.items ?? [];
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, pending]);
  async function ask() {
    const question = text.trim();
    if (!question || busy) return;
    setBusy(true);
    setError('');
    setPending(question);
    setText('');
    try {
      const r = await api.post<{ items: AssistantMessageDto[] }>('/api/assistant', { opId: newOpId(), text: question, ...here() });
      queryClient.setQueryData<AssistantDto>(KEY, (old) => (old ? { ...old, items: [...old.items, ...r.items] } : old));
    } catch (x) {
      setText(question);
      setError(x instanceof ApiError ? x.message : t('error.generic'));
    } finally {
      setPending(null);
      setBusy(false);
    }
  }
  async function clear() {
    if (!window.confirm(t('assistant.clearConfirm'))) return;
    await api.del('/api/assistant', {}).catch(() => {});
    queryClient.setQueryData<AssistantDto>(KEY, (old) => (old ? { ...old, items: [] } : old));
  }
  const open = (s: AssistantSourceDto) => {
    onNavigate();
    void navigate({ href: resultHref(s.hit) });
  };
  return (
    <>
      <header className="flex shrink-0 items-start gap-2 border-b border-zinc-200 p-3 dark:border-zinc-800">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 font-semibold">
            <Sparkles className="size-4 text-accent" aria-hidden />
            {t('assistant.title')}
          </h2>
          <p className="text-xs text-zinc-500">{q.data ? t('assistant.sub', { host: q.data.host, model: q.data.model }) : ''}</p>
        </div>
        {items.length > 0 && (
          <Button variant="ghost" className="px-3" aria-label={t('assistant.clear')} title={t('assistant.clear')} onClick={() => void clear()} data-assistant-clear="">
            <Trash2 className="size-4" />
          </Button>
        )}
      </header>
      {(error || q.error) && (
        <div className="p-3">
          <Notice kind="error">{error || q.error?.message}</Notice>
        </div>
      )}
      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-zinc-50 p-3 dark:bg-zinc-900" data-assistant-thread="">
        {!items.length && !pending && (
          <div className="mx-auto max-w-sm space-y-2 p-4 text-sm text-zinc-600 dark:text-zinc-400">
            <p>{t('assistant.empty')}</p>
            <ul className="list-disc space-y-1 pl-4">
              {(['assistant.example1', 'assistant.example2', 'assistant.example3'] as MessageKey[]).map((k) => (
                <li key={k}>
                  <button type="button" className="text-left underline decoration-dotted" onClick={() => setText(t(k))}>
                    {t(k)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {items.map((m, i) => (
          <Bubble key={m.id} m={m} onOpen={open} question={items[i - 1]?.role === 'user' ? items[i - 1]!.text : undefined} onSaved={(href) => { onNavigate(); void navigate({ href }); }} />
        ))}
        {pending && (
          <>
            <Bubble m={{ id: 'pending', role: 'user', text: pending, sources: [], createdAt: new Date().toISOString() }} onOpen={open} />
            <p className="text-sm text-zinc-500" aria-live="polite" data-assistant-busy="">
              {t('assistant.thinking')}
            </p>
          </>
        )}
      </div>
      <form
        className="shrink-0 space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask();
            }
          }}
          rows={2}
          maxLength={2000}
          aria-label={t('assistant.ask')}
          placeholder={t('assistant.ask')}
          className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
          data-assistant-input=""
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 text-[11px] text-zinc-500">{q.data ? t('assistant.privacy', { host: q.data.host }) : ''}</p>
          <Button type="submit" variant="primary" busy={busy} disabled={!text.trim()} data-assistant-send="">
            <Send className="size-4" />
            {t('assistant.send')}
          </Button>
        </div>
      </form>
    </>
  );
}

/** Title of a saved answer: its first heading, else the question, else a dated default */
export function answerNoteTitle(text: string, question: string | undefined, when: Date): string {
  const heading = /^#{1,3}\s+(.+)$/m.exec(text)?.[1]?.replace(/[*_`]/g, '').trim();
  const q = question?.replace(/\s+/g, ' ').trim();
  const title = heading || (q ? (q.length > 80 ? `${q.slice(0, 79).trimEnd()}…` : q) : t('assistant.noteTitle', { date: when.toLocaleDateString(locale) }));
  return title.slice(0, 200);
}

/** The answer as note text (Markdown): cited sources listed at the end, so [1] stays readable in the note */
export function answerNoteText(m: AssistantMessageDto): string {
  const cited = new Set([...m.text.matchAll(/\[(\d{1,3})\]/g)].map((x) => Number(x[1])));
  const list = m.sources.filter((s) => cited.has(s.n)).map((s) => `- [${s.n}] ${s.hit.title}`);
  const body = list.length ? `${m.text.trim()}\n\n**${t('assistant.noteSources')}**\n\n${list.join('\n')}` : m.text.trim();
  return body.slice(0, 20_000);
}

function Bubble({ m, onOpen, question, onSaved }: { m: AssistantMessageDto; onOpen: (s: AssistantSourceDto) => void; question?: string; onSaved?: (href: string) => void }) {
  const own = m.role === 'user';
  const projectId = here().projectId;
  const [saving, setSaving] = useState(false);
  // 0.371.6: keep an answer as a note in the current project (only inside a project; the server checks the rights)
  async function save() {
    if (!projectId || saving) return;
    setSaving(true);
    const id = newUuid();
    try {
      await api.post(`/api/projects/${projectId}/pages`, { opId: newOpId(), id, title: answerNoteTitle(m.text, question, new Date(m.createdAt)), text: answerNoteText(m) });
      toast(t('assistant.noteSaved'), { kind: 'success', action: onSaved ? { label: t('assistant.noteOpen'), run: () => onSaved(`/p/${projectId}/notizen?seite=${id}`) } : undefined });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setSaving(false);
    }
  }
  return (
    <article className={`flex ${own ? 'justify-end' : ''}`} data-assistant-message={m.role}>
      <div className={`min-w-0 max-w-[88%] rounded-xl border p-3 text-sm ${own ? 'border-teal-200 bg-teal-50 dark:border-teal-900 dark:bg-teal-950' : 'border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-950'}`}>
        <AnswerBody text={m.text} sources={m.sources} onOpen={onOpen} />
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <time className="block text-[11px] text-zinc-500" dateTime={m.createdAt}>
            {new Date(m.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
          </time>
          {!own && projectId && m.id !== 'pending' && (
            <button type="button" onClick={() => void save()} disabled={saving} className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-60 dark:text-zinc-300 dark:hover:bg-zinc-800" data-assistant-save-note="">
              <FilePlus2 className="size-3.5" aria-hidden />
              {t(saving ? 'assistant.noteSaving' : 'assistant.saveNote')}
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

