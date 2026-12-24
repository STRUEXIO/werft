import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { Editor } from '@tiptap/react';
import { Sparkles } from 'lucide-react';
import { AI_WRITE_ACTIONS, type AiStatusDto, type AiWriteDto } from '@werft/contracts';
import { language, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import type { WriteSel } from './writeSel.js';
import { AiExtract } from './AiExtract.js';
import { fragmentText } from './docText.js';
import { modelOf } from './aiModel.js';

type Action = (typeof AI_WRITE_ACTIONS)[number];

/**
 * ADR 0312: writing help on the selected passage – shorten, rephrase, plain language, correct, translate.
 * Only the passage is sent; the result is a preview. „Ersetzen“ only when the passage is unchanged (shared editing);
 * otherwise „Darunter einfügen“ or copy. Replacing is one editor step (undo works).
 */
export function AiWrite({ editor, sel, projectId, status, pageId, onClose }: { editor: Editor; sel: WriteSel; projectId: string; status: AiStatusDto; /** 0.307: in a note – „Aufgaben herauslesen“, linked to the note */ pageId?: string; onClose: () => void }) {
  const [tasks, setTasks] = useState(false);
  // 0.371.4: for reading out tasks, the selection with its structure (tables, lists) – rewriting keeps plain text
  const [structured] = useState(() => fragmentText(editor.state.doc.slice(sel.from, sel.to).content).slice(0, 75_000) || sel.text);
  const [action, setAction] = useState<Action>('rephrase');
  const [target, setTarget] = useState<'de' | 'en'>(language === 'de' ? 'en' : 'de');
  const [r, setR] = useState<AiWriteDto | null>(null);
  const [busy, setBusy] = useState(false);
  const intact = () => sel.to <= editor.state.doc.content.size && editor.state.doc.textBetween(sel.from, sel.to, '\n\n').trim() === sel.text;
  async function run(a: Action) {
    setAction(a);
    setBusy(true);
    try {
      setR(await api.post<AiWriteDto>(`/api/projects/${projectId}/ai/write`, { text: sel.text, action: a, ...(a === 'translate' ? { target } : {}) }));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const content = (text: string) => {
    const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    return paras.length <= 1 ? text.trim() : paras.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] }));
  };
  function replace() {
    if (!r) return;
    if (!intact()) {
      toast(t('aiWrite.changed'), { kind: 'error' });
      return;
    }
    editor.chain().focus().insertContentAt({ from: sel.from, to: sel.to }, content(r.text)).run();
    onClose();
  }
  function below() {
    if (!r) return;
    const $to = editor.state.doc.resolve(Math.min(sel.to, editor.state.doc.content.size));
    const end = $to.depth >= 1 ? $to.after(1) : $to.pos;
    editor.chain().focus().insertContentAt(end, r.text.split(/\n{2,}/).map((p) => ({ type: 'paragraph', content: p.trim() ? [{ type: 'text', text: p.trim() }] : [] }))).run();
    onClose();
  }
  return (
    <Sheet open onClose={onClose} title={t(tasks ? 'aiExtract.tab' : 'aiWrite.title')}>
      {tasks && pageId ? (
        <AiExtract projectId={projectId} host={status.host ?? ''} initial={structured} linkTo={{ kind: 'page', id: pageId }} onDone={onClose} />
      ) : (
      <div className="space-y-4" data-ai-write="">
        <Notice kind="info"><span data-ai-host="">{t('aiWrite.notice', { host: status.host ?? '', model: modelOf(status, 'writing') })}</span></Notice>
        <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap border-l-2 border-zinc-300 pl-3 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" aria-label={t('docs.selBase')}>
          {sel.text}
        </blockquote>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('aiWrite.actions')}>
          {AI_WRITE_ACTIONS.filter((a) => a !== 'translate').map((a) => (
            <Button key={a} variant={r && action === a ? 'primary' : 'secondary'} busy={busy && action === a} disabled={busy} onClick={() => void run(a)} data-ai-write-action={a}>
              {t(`aiWrite.${a}` as MessageKey)}
            </Button>
          ))}
          <span className="flex items-center gap-1">
            <Button variant={r && action === 'translate' ? 'primary' : 'secondary'} busy={busy && action === 'translate'} disabled={busy} onClick={() => void run('translate')} data-ai-write-action="translate">
              {t('aiWrite.translate')}
            </Button>
            <Select value={target} onChange={(e) => setTarget(e.target.value as 'de' | 'en')} aria-label={t('aiWrite.target')}>
              <option value="en">{t('aiWrite.toEn')}</option>
              <option value="de">{t('aiWrite.toDe')}</option>
            </Select>
          </span>
          {pageId && (
            <Button variant="ghost" disabled={busy} onClick={() => setTasks(true)} data-ai-write-tasks="">
              {t('aiWrite.tasks')}
            </Button>
          )}
        </div>
        {r && (
          <div className="space-y-2" data-ai-write-result="">
            <div className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900">{r.text}</div>
            <p className="text-xs text-zinc-500">{t('aiWrite.check', { model: r.model })}</p>
            <div className="flex flex-wrap gap-2">
              {editor.isEditable && (
                <Button variant="primary" onClick={replace} data-ai-write-replace="">
                  <Sparkles className="size-4" aria-hidden />
                  {t('aiWrite.replace')}
                </Button>
              )}
              {editor.isEditable && (
                <Button variant="secondary" onClick={below} data-ai-write-below="">
                  {t('aiWrite.below')}
                </Button>
              )}
              <Button variant="ghost" onClick={() => void copyText(r.text).then((ok) => toast(ok ? t('aiWrite.copied') : t('error.generic')))}>
                {t('aiWrite.copy')}
              </Button>
            </div>
          </div>
        )}
      </div>
      )}
    </Sheet>
  );
}
