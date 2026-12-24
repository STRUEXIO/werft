import '../../i18n/deLazy.js';
import { useEffect, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ListTodo } from 'lucide-react';
import type { CommentTaskDefaultsDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api } from '../../platform/api.js';

/**
 * ADR 0215: Bausteine für „Aufgabe aus Kommentar“ – gleich für Aufgabenkommentare, Gesprächsbeiträge, Chat und
 * Datei-Rückmeldungen: markierte Stelle erkennen, Zitat zeigen, Hinweis im Verlauf mit Vorgabe aus den Einstellungen.
 */

/** Markierter Text innerhalb des Elements (leer, wenn nichts oder etwas außerhalb markiert ist) */
export function useSelectionIn(ref: RefObject<HTMLElement | null>): string {
  const [text, setText] = useState('');
  useEffect(() => {
    const read = () => {
      const sel = document.getSelection();
      const el = ref.current;
      if (!sel || sel.isCollapsed || !el || !sel.anchorNode || !sel.focusNode || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return setText('');
      setText(sel.toString().replace(/\s+\n/g, '\n').trim().slice(0, 5000));
    };
    document.addEventListener('selectionchange', read);
    return () => document.removeEventListener('selectionchange', read);
  }, [ref]);
  return text;
}

/** Knopf, der bei einer Markierung erscheint – `mousedown` verhindert, dass die Markierung beim Klick verloren geht */
export function SelectionTaskButton({ text, onTask }: { text: string; onTask: (quote: string) => void }) {
  if (!text) return null;
  return (
    <button
      type="button"
      data-selection-task=""
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onTask(text)}
      className="mt-2 inline-flex min-h-9 items-center gap-2 rounded-full bg-accent px-3 text-xs font-medium text-on-accent shadow-sm hover:bg-accent-hover"
    >
      <ListTodo className="size-4" aria-hidden />
      {t('ctask.fromSelection')}
    </button>
  );
}

/** Erste Zeile/erster Satz als Titelvorschlag */
export function suggestFrom(text: string): string {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const sentence = /^(.{12,}?[.?!])(\s|$)/.exec(line)?.[1] ?? line;
  const cut = sentence.length > 120 ? `${sentence.slice(0, 119)}…` : sentence;
  // Titel beginnen groß – auch wenn mitten im Satz markiert wurde
  return cut.charAt(0).toLocaleUpperCase(locale) + cut.slice(1);
}

export function QuoteBlock({ text, label }: { text: string; label: string }) {
  return (
    <figure className="space-y-1" data-ctask-quote="">
      <figcaption className="text-xs font-medium text-zinc-500">{label}</figcaption>
      <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border-l-4 border-zinc-300 bg-zinc-50 p-3 text-sm text-zinc-700 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-300">{text}</blockquote>
    </figure>
  );
}

export function useReplyDefault(projectId: string) {
  return useQuery({ queryKey: ['p', projectId, 'comment-task'], queryFn: () => api.get<CommentTaskDefaultsDto>(`/api/projects/${projectId}/comment-task`), staleTime: 60_000 });
}

/** Häkchen „Im Verlauf antworten“ – vorbelegt mit der wirksamen Vorgabe, sobald sie geladen ist */
export function ReplyToggle({ projectId, value, onChange, where }: { projectId: string; value: boolean | null; onChange: (v: boolean) => void; where: 'comment' | 'talk' | 'chat' | 'file' }) {
  const d = useReplyDefault(projectId);
  const checked = value ?? d.data?.reply ?? false;
  return (
    <label className="flex items-start gap-3 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-700" data-ctask-reply="">
      <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block font-medium">{t(`ctask.reply.${where}` as MessageKey)}</span>
        <span className="block text-xs text-zinc-500">{t(where === 'file' ? 'ctask.replyHintFile' : 'ctask.replyHint')}</span>
      </span>
    </label>
  );
}

/** Wert für den Server: ausdrückliche Wahl, sonst die Vorgabe */
export const replyValue = (value: boolean | null, d?: CommentTaskDefaultsDto) => value ?? d?.reply ?? false;

/**
 * Einstellung der Vorgabe auf einer Ebene: Projekt und Arbeitsgruppe mit „Übernehmen“ (null), Instanz nur an/aus.
 * `inherited` beschreibt, was „Übernehmen“ gerade bedeutet.
 */
export function ReplySetting({ value, onChange, inherited, busy }: { value: boolean | null; onChange: (v: boolean | null) => void; inherited?: { value: boolean; origin: 'workspace' | 'instance' | 'standard' }; busy?: boolean }) {
  const current = value === null ? 'inherit' : value ? 'on' : 'off';
  return (
    <div className="space-y-1" data-ctask-setting="">
      <label className="block text-sm font-medium">
        {t('ctask.setting.label')}
        <select
          className="mt-1 min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          value={current}
          disabled={busy}
          onChange={(e) => onChange(e.target.value === 'inherit' ? null : e.target.value === 'on')}
        >
          {inherited && <option value="inherit">{t('ctask.setting.inherit', { value: t(inherited.value ? 'ctask.setting.on' : 'ctask.setting.off'), origin: t(`ctask.origin.${inherited.origin}` as MessageKey) })}</option>}
          <option value="on">{t('ctask.setting.on')}</option>
          <option value="off">{t('ctask.setting.off')}</option>
        </select>
      </label>
      <p className="text-xs text-zinc-500">{t('ctask.setting.hint')}</p>
    </div>
  );
}
