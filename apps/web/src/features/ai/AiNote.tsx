import '../../i18n/deLazy.js';
import { useRef, useState } from 'react';
import type { Editor, JSONContent } from '@tiptap/react';
import { ListChecks, Sparkles, Text } from 'lucide-react';
import type { AiNoteSummaryDto, AiStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice } from '../../ui/ui.js';
import { AiExtract } from './AiExtract.js';
import { docText } from './docText.js';
import { modelOf } from './aiModel.js';

/** about 25 pages – the limit is Werft's, not the model's */
const NOTE_MAX = 75_000;

/** The whole note as text for the AI – tables as Markdown tables, lists and headings kept (0.371.4) */
export function noteText(editor: Editor): string {
  return docText(editor.state.doc);
}

/** Summary text → blocks: lines starting with „- “ become a bullet list, the rest paragraphs */
export function summaryBlocks(text: string): JSONContent[] {
  const blocks: JSONContent[] = [];
  let items: JSONContent[] = [];
  const flush = () => {
    if (items.length) blocks.push({ type: 'bulletList', content: items });
    items = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const bullet = line.match(/^[-•*]\s+(.*)$/);
    if (bullet) items.push({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: bullet[1]! }] }] });
    else {
      flush();
      blocks.push({ type: 'paragraph', content: [{ type: 'text', text: line }] });
    }
  }
  flush();
  return blocks;
}

/**
 * ADR 0369: AI for the whole note (nothing selected) – summarise it, or read tasks out of it. Both are previews:
 * the summary is inserted or copied by the person, tasks are created only when ticked.
 */
export function AiNote({ editor, projectId, pageId, status, canTasks, onClose }: { editor: Editor; projectId: string; pageId: string; status: AiStatusDto; /** may create tasks */ canTasks: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<'pick' | 'summary' | 'tasks'>('pick');
  const text = useRef(noteText(editor)).current;
  const [r, setR] = useState<AiNoteSummaryDto | null>(null);
  const [busy, setBusy] = useState(false);
  const tooShort = text.length < 40;

  async function summarize() {
    setMode('summary');
    setBusy(true);
    try {
      setR(await api.post<AiNoteSummaryDto>(`/api/projects/${projectId}/ai/note-summary`, { text: text.slice(0, NOTE_MAX) }));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
      setMode('pick');
    } finally {
      setBusy(false);
    }
  }
  // the editor can change while the sheet is open (shared editing) – insert at the current start/end
  function insert(where: 'top' | 'end') {
    if (!r) return;
    const node: JSONContent = { type: 'werftCallout', attrs: { kind: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'bold' }], text: t('aiNote.heading') }] }, ...summaryBlocks(r.text)] };
    const ok = editor.chain().focus().insertContentAt(where === 'top' ? 0 : editor.state.doc.content.size, node).run();
    if (!ok) {
      toast(t('error.generic'), { kind: 'error' });
      return;
    }
    toast(t('aiNote.inserted'));
    onClose();
  }
  return (
    <Sheet open onClose={onClose} title={t(mode === 'tasks' ? 'aiNote.tasksTitle' : mode === 'summary' ? 'aiNote.summaryTitle' : 'aiNote.title')}>
      {mode === 'tasks' ? (
        <div className="space-y-3">
          {text.length > NOTE_MAX && <Notice kind="info"><span data-ai-note-truncated="">{t('aiNote.truncated')}</span></Notice>}
          <AiExtract projectId={projectId} host={status.host ?? ''} initial={text.slice(0, NOTE_MAX)} linkTo={{ kind: 'page', id: pageId }} onDone={onClose} />
        </div>
      ) : (
        <div className="space-y-4" data-ai-note="">
          <Notice kind="info"><span data-ai-host="">{t('aiNote.notice', { host: status.host ?? '', model: modelOf(status, 'reading') })}</span></Notice>
          {tooShort ? (
            <p className="text-sm text-zinc-600 dark:text-zinc-400" data-ai-note-short="">{t('aiNote.tooShort')}</p>
          ) : mode === 'pick' ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <button type="button" onClick={() => void summarize()} className="flex min-h-11 items-start gap-3 rounded-lg border border-zinc-200 bg-white p-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900" data-ai-note-summary="">
                <Text className="mt-0.5 size-5 shrink-0" aria-hidden />
                <span>
                  <span className="block font-medium">{t('aiNote.summarize')}</span>
                  <span className="block text-sm text-zinc-600 dark:text-zinc-400">{t('aiNote.summarizeHint')}</span>
                </span>
              </button>
              {canTasks && <button type="button" onClick={() => setMode('tasks')} className="flex min-h-11 items-start gap-3 rounded-lg border border-zinc-200 bg-white p-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900" data-ai-note-tasks="">
                <ListChecks className="mt-0.5 size-5 shrink-0" aria-hidden />
                <span>
                  <span className="block font-medium">{t('aiNote.tasks')}</span>
                  <span className="block text-sm text-zinc-600 dark:text-zinc-400">{t('aiNote.tasksHint')}</span>
                </span>
              </button>}
            </div>
          ) : busy || !r ? (
            <p className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400" role="status"><Sparkles className="size-4 animate-pulse" aria-hidden />{t('aiNote.working')}</p>
          ) : (
            <div className="space-y-2" data-ai-note-result="">
              {text.length > NOTE_MAX && <Notice kind="info"><span data-ai-note-truncated="">{t('aiNote.truncated')}</span></Notice>}
              <div className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900">{r.text}</div>
              <p className="text-xs text-zinc-500">{t('aiWrite.check', { model: r.model })}</p>
              <div className="flex flex-wrap gap-2">
                {editor.isEditable && (
                  <Button variant="primary" onClick={() => insert('top')} data-ai-note-insert-top="">
                    <Sparkles className="size-4" aria-hidden />
                    {t('aiNote.insertTop')}
                  </Button>
                )}
                {editor.isEditable && (
                  <Button variant="secondary" onClick={() => insert('end')} data-ai-note-insert-end="">
                    {t('aiNote.insertEnd')}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => void copyText(r.text).then((ok) => toast(ok ? t('aiWrite.copied') : t('error.generic')))}>
                  {t('aiWrite.copy')}
                </Button>
                <Button variant="ghost" onClick={() => void summarize()} data-ai-note-again="">
                  {t('aiNote.again')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
